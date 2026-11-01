import { dirname } from 'node:path';
import { CrawlRequestError, validateQuestionPageUrl } from './transport.mjs';
import { lockDirectory } from './storage.mjs';
import { createHttpSession } from './http-session.mjs';

const zhihuDomains = /^\.?(?:www\.)?zhihu\.com$/i;
async function checkedState(storageState, userAgent) {
  const checked = createHttpSession({ storageState, userAgent });
  try { return await checked.storageState(); } finally { await checked.dispose(); }
}
async function replaceZhihuCookies(context, state) {
  await context.clearCookies({ domain: zhihuDomains });
  if (state.cookies.length) await context.addCookies(state.cookies);
}

/** Optional ordinary browser HTTPS loader for a single question document.
 * Uses only this exporter's dedicated profile. Scripts, service workers, other
 * resources and redirects are disabled; it never solves or clicks a challenge.
 */
export function createQuestionBrowserReader({ profilePath, channel = 'chrome', userAgent, getVerifiedStorageState, onStorageState,
  signal, launchContext, acquireLock = lockDirectory } = {}) {
  if (!profilePath || !['chrome', 'msedge'].includes(channel)) throw new TypeError('问题网页浏览器配置无效');
  if (typeof userAgent !== 'string' || !userAgent.trim() || /[\r\n]/.test(userAgent)) throw new TypeError('问题网页读取需要登录时保存的浏览器标识');
  if (typeof getVerifiedStorageState !== 'function' || typeof onStorageState !== 'function') throw new TypeError('问题网页读取需要已验证的登录会话和安全同步处理');
  let active = null;
  let closed = false;
  const stop = () => { void active?.close().catch(() => {}); };
  return {
    async request(value) {
      const url = validateQuestionPageUrl(value);
      if (closed || signal?.aborted) throw new CrawlRequestError('aborted', '问题网页采集已停止');
      const release = await acquireLock(dirname(profilePath));
      signal?.addEventListener('abort', stop, { once: true });
      let originalState = null, imported = false, adopted = false;
      try {
        // The provider is supplied only by the already authenticated CLI flow.
        // Validate before clearing any old cookies in this dedicated profile.
        originalState = await checkedState(await getVerifiedStorageState(), userAgent);
        const chromium = launchContext ? null : (await import('playwright-core')).chromium;
        const launch = launchContext || chromium.launchPersistentContext.bind(chromium);
        active = await launch(profilePath, { channel, headless: true, userAgent, javaScriptEnabled: false, serviceWorkers: 'block' });
        if (closed || signal?.aborted) throw new CrawlRequestError('aborted', '问题网页采集已停止');
        imported = true;
        await replaceZhihuCookies(active, originalState);
        const page = active.pages()[0] || await active.newPage();
        await page.route('**/*', async route => {
          const request = route.request();
          if (!request.isNavigationRequest() || request.frame() !== page.mainFrame() || request.url() !== url || request.redirectedFrom()) await route.abort();
          else await route.continue();
        });
        const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        if (!response || page.url() !== url) throw new CrawlRequestError('redirect', '问题网页发生跳转，已暂停');
        const status = response.status();
        const pageError = status < 200 || status >= 300 ? new CrawlRequestError(status === 403 ? 'question-page-forbidden' : 'http-error',
          `浏览器读取问题网页返回 HTTP ${status}，已暂停；未执行验证或继续尝试`, status) : null;
        // This callback verifies /me against the original owner before adopting
        // refreshed cookies. A rejected candidate leaves the HTTP jar intact.
        try {
          const verified = await checkedState(await onStorageState(await active.storageState()), userAgent);
          adopted = true;
          await replaceZhihuCookies(active, verified);
        } catch {
          if (pageError) throw new CrawlRequestError(pageError.code, `${pageError.message}；候选会话未通过同步校验，原登录状态已保留`, status);
          throw new CrawlRequestError('session-not-adopted', '问题网页会话更新未通过同账号校验，原登录状态已保留；未将更新写入采集会话');
        }
        if (pageError) throw pageError;
        const headers = await response.headers();
        if (!/\b(?:text\/html|application\/xhtml\+xml)\b/i.test(headers['content-type'] || '')) throw new CrawlRequestError('unexpected-response', '浏览器未取得问题 HTML，已暂停');
        const html = await response.text();
        if (html.length > 25_000_000) throw new CrawlRequestError('response-too-large', '问题网页超出单页大小限制，已暂停');
        return html;
      } catch (error) {
        if (error instanceof CrawlRequestError) throw error;
        throw new CrawlRequestError(signal?.aborted || closed ? 'aborted' : 'browser-read-failed',
          '普通浏览器未能读取问题网页；请确认专用登录窗口已关闭，进度已保存，未输出登录信息');
      } finally {
        signal?.removeEventListener('abort', stop);
        if (active && imported && !adopted && originalState) await replaceZhihuCookies(active, originalState).catch(() => {});
        await active?.close().catch(() => {}); active = null;
        await release();
      }
    },
    async dispose() { closed = true; await active?.close().catch(() => {}); },
  };
}
