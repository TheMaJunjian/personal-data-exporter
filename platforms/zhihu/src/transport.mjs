import { setTimeout as sleepTimer } from 'node:timers/promises';
import { parseSourceJSON } from './api.mjs';

export class CrawlRequestError extends Error {
  constructor(code, message, status = null) {
    super(message);
    this.name = 'CrawlRequestError';
    this.code = code;
    this.status = status;
  }
}

// Pagination comes from the remote response. Never send the session to another
// origin, to an arbitrary endpoint, or through an automatic redirect.
export function validateApiUrl(value) {
  let url;
  try { url = new URL(value, 'https://www.zhihu.com'); }
  catch { throw new CrawlRequestError('invalid-url', '接口地址无效'); }
  // Article details use the fixed column host. Do not expand this to other
  // column endpoints, page URLs, query strings, or normalized traversal paths.
  if (typeof value === 'string' && /^https:\/\/zhuanlan\.zhihu\.com\/api\/articles\/\d+$/.test(value)) return url.href;
  const path = url.pathname;
  const allowed = /^\/api\/v4\/(?:me|members\/[^/]+(?:\/(?:answers|articles|pins))?|(?:answers|articles|pins|questions)\/\d+|comment_v5\/(?:(?:answers|articles|pins)\/\d+\/root_comment|comment\/\d+\/child_comment))$/.test(path)
    || /^\/api\/v4\/(?:people\/[a-zA-Z0-9_-]+\/collections|collections\/\d+\/items)$/.test(path)
    || /^\/api\/v3\/moments\/[a-zA-Z0-9_-]+\/activities$/.test(path);
  if (url.origin !== 'https://www.zhihu.com' || url.username || url.password || url.hash || !allowed || /%|\\/.test(path)) {
    throw new CrawlRequestError('invalid-url', '分页地址超出知乎只读采集范围，已停止');
  }
  return url.href;
}

/** The only readable web page is an exact question detail URL, without queries. */
export function validateQuestionPageUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\/www\.zhihu\.com\/question\/\d+$/.test(value)) {
    throw new CrawlRequestError('invalid-url', '网页地址超出知乎问题详情范围，已停止');
  }
  let url;
  try { url = new URL(value); } catch { throw new CrawlRequestError('invalid-url', '问题网页地址无效'); }
  if (url.origin !== 'https://www.zhihu.com' || url.username || url.password || url.hash || url.search
    || !/^\/question\/\d+$/.test(url.pathname)) {
    throw new CrawlRequestError('invalid-url', '网页地址超出知乎问题详情范围，已停止');
  }
  return url.href;
}

export function validateReadUrl(value) {
  try { return validateApiUrl(value); }
  catch { return validateQuestionPageUrl(value); }
}

/** Pure HTTP transport; does not open, scroll, or read browser pages. */
export function createApiTransport({ requestContext, questionBrowser, delayMs = 2000, retries = 2, sleep = (ms, signal) => sleepTimer(ms, undefined, { signal }), now = Date.now, signal }) {
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new TypeError('请求间隔无效');
  let lastRequestAt = null;
  const waitForRequest = async () => {
    if (signal?.aborted) throw new CrawlRequestError('aborted', '已停止采集，进度可以恢复');
    if (lastRequestAt !== null) await sleep(Math.max(0, delayMs - (now() - lastRequestAt)), signal);
    lastRequestAt = now();
  };
  return {
    ...(questionBrowser ? { async requestQuestionBrowser(value) {
      const url = validateQuestionPageUrl(value);
      await waitForRequest();
      return questionBrowser.request(url);
    } } : {}),
    async requestQuestionPage(value) {
      const url = validateQuestionPageUrl(value);
      await waitForRequest();
      let response;
      try {
        response = await requestContext.get(url, { timeout: 30000, maxRedirects: 0, maxRetries: 0,
          headers: { Accept: 'text/html,application/xhtml+xml', Referer: 'https://www.zhihu.com/' } });
      } catch {
        throw new CrawlRequestError(signal?.aborted ? 'aborted' : 'network-error', '问题网页连接未完成，已暂停并保存进度；不会重复请求或输出登录信息');
      }
      try {
        const status = response.status();
        if (status < 200 || status >= 300) throw new CrawlRequestError(
          status === 403 ? 'question-page-forbidden' : status === 429 ? 'rate-limited' : status >= 300 && status < 400 ? 'redirect' : 'http-error',
          `问题网页返回 HTTP ${status}，未跟随跳转或绕过访问限制`, status);
        if (!/\b(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers()['content-type'] || '')) {
          throw new CrawlRequestError('unexpected-response', '问题网页未返回 HTML，已暂停；响应未作为问题描述');
        }
        const html = await response.text();
        if (html.length > 25_000_000) throw new CrawlRequestError('response-too-large', '问题网页超出单页大小限制，已暂停');
        return html;
      } finally { await response.dispose?.(); }
    },
    async request(value) {
      const url = validateApiUrl(value);
      for (let attempt = 0; ; attempt += 1) {
        await waitForRequest();
        let response;
        try {
          response = await requestContext.get(url, {
            timeout: 30000, maxRedirects: 0, maxRetries: 0,
            headers: { Accept: 'application/json', Referer: 'https://www.zhihu.com/' },
          });
        } catch {
          if (signal?.aborted) throw new CrawlRequestError('aborted', '已停止采集，进度可以恢复');
          if (attempt < retries) { await sleep(1000 * (2 ** attempt), signal); continue; }
          // Do not copy library error messages: they may contain request headers.
          throw new CrawlRequestError('network-error', '连接失败，进度已保留；网络恢复后可续传');
        }
        try {
          const status = response.status();
          if ([401, 403, 429].includes(status)) {
            throw new CrawlRequestError(status === 429 ? 'rate-limited' : 'authentication-required',
              status === 429 ? '知乎要求降低访问频率，已暂停；稍后再续传'
                : status === 403 ? '知乎拒绝访问此接口（403），已暂停并保留进度；这不一定表示登录失效'
                  : '知乎需要登录，已暂停；重新登录后可续传', status);
          }
          if (status >= 300 && status < 400) throw new CrawlRequestError('redirect', '接口返回了跳转，可能需要重新登录；已暂停', status);
          if (status >= 500 && attempt < retries) { await sleep(1000 * (2 ** attempt), signal); continue; }
          if (status < 200 || status >= 300) throw new CrawlRequestError('http-error', `知乎接口返回 HTTP ${status}，已保留进度`, status);
          const contentType = response.headers()['content-type'] || '';
          if (!/\bapplication\/(?:[\w.+-]+\+)?json\b/i.test(contentType)) {
            throw new CrawlRequestError('unexpected-response', '接口没有返回数据，可能需要人工验证；已暂停');
          }
          let raw;
          try { raw = parseSourceJSON(await response.text()); }
          catch { throw new CrawlRequestError('invalid-json', '接口数据无法解析，已暂停'); }
          if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.error) {
            throw new CrawlRequestError('api-error', '知乎接口报告错误，已暂停；错误响应不会当作空列表');
          }
          return raw;
        } finally { await response.dispose?.(); }
      }
    },
  };
}
