import { Cookie, CookieJar } from 'tough-cookie';
import { validateReadUrl } from './transport.mjs';

export const isZhihuCookieDomain = value => ['zhihu.com', 'www.zhihu.com', 'zhuanlan.zhihu.com'].includes(String(value || '').toLowerCase().replace(/^\./, ''));
const allowedDomain = isZhihuCookieDomain;
const sameSiteName = value => value === 'strict' ? 'Strict' : value === 'none' ? 'None' : 'Lax';
const hasControlCharacters = value => /[\u0000-\u001f\u007f]/.test(value);

export class HttpSessionError extends Error {
  constructor(code, message) { super(message); this.name = 'HttpSessionError'; this.code = code; }
}

function importCookies(jar, storageState) {
  if (!storageState) return;
  if (!Array.isArray(storageState.cookies)) throw new HttpSessionError('invalid-session', '本地登录状态格式不正确，请重新登录');
  for (const entry of storageState.cookies) {
    if (!allowedDomain(entry?.domain) || entry.partitionKey) continue;
    if (typeof entry.name !== 'string' || typeof entry.value !== 'string' || typeof entry.path !== 'string' || !entry.path.startsWith('/')
      || [entry.name, entry.value, entry.path].some(hasControlCharacters)) {
      throw new HttpSessionError('invalid-session', '本地登录状态包含无法解析的 Cookie，请重新登录');
    }
    const domain = entry.domain.toLowerCase().replace(/^\./, '');
    const expiration = entry.expires === -1 || entry.expires === undefined ? 'Infinity' : new Date(entry.expires * 1000);
    if (expiration !== 'Infinity' && !Number.isFinite(expiration.getTime())) throw new HttpSessionError('invalid-session', '本地登录状态的有效期无效，请重新登录');
    const cookie = new Cookie({
      key: entry.name, value: entry.value, domain, hostOnly: !entry.domain.startsWith('.'), path: entry.path,
      secure: Boolean(entry.secure), httpOnly: Boolean(entry.httpOnly), expires: expiration,
      sameSite: ['strict', 'lax', 'none'].includes(entry.sameSite?.toLowerCase()) ? entry.sameSite.toLowerCase() : undefined,
    });
    try {
      if (!cookie.validate()) throw new Error('invalid cookie');
      jar.setCookieSync(cookie, `https://${domain}${entry.path}`);
    } catch { throw new HttpSessionError('invalid-session', '本地登录状态包含无法解析的 Cookie，请重新登录'); }
  }
}

function safeFailure(error, controller, closed) {
  if (closed) return new HttpSessionError('session-closed', '本地 HTTP 会话已关闭');
  if (controller.signal.aborted) return new HttpSessionError('request-timeout', '知乎请求已超时，连接已中止');
  const code = String(error?.cause?.code || error?.code || '');
  if (/CERT_|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED/.test(code)) return new HttpSessionError('tls-error', 'HTTPS 证书校验失败；未跳过安全校验');
  return new HttpSessionError('network-error', '无法连接知乎；请求头和登录信息不会写入错误日志');
}

/**
 * Native Node HTTP client with a standard, in-memory cookie jar. The input is
 * storageState from this tool's own login profile; no browser database is read.
 * fetchImpl is injectable for protocol tests, never used to relax URL or TLS rules.
 */
export function createHttpSession({ storageState, userAgent, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('当前 Node 不支持原生 fetch，请使用 Node 24 或更新版本');
  let jar = new CookieJar(undefined, { rejectPublicSuffixes: true, prefixSecurity: 'strict' });
  importCookies(jar, storageState);
  if (userAgent !== undefined && (typeof userAgent !== 'string' || /[\r\n]/.test(userAgent))) throw new HttpSessionError('invalid-user-agent', '登录浏览器标识格式不正确');
  const pending = new Set();
  let closed = false;

  return {
    replaceStorageState(storageState) {
      if (closed) throw new HttpSessionError('session-closed', '本地 HTTP 会话已关闭');
      if (pending.size) throw new HttpSessionError('session-busy', '请求尚未结束，不能替换本地登录状态');
      if (!storageState) throw new HttpSessionError('invalid-session', '本地登录状态格式不正确');
      // Validate the entire candidate before touching the working session.
      const candidate = new CookieJar(undefined, { rejectPublicSuffixes: true, prefixSecurity: 'strict' });
      importCookies(candidate, storageState);
      const previous = jar; jar = candidate; previous.removeAllCookiesSync();
    },
    async get(value, options = {}) {
      if (closed) throw new HttpSessionError('session-closed', '本地 HTTP 会话已关闭');
      const url = validateReadUrl(value);
      if (options.maxRedirects !== undefined && options.maxRedirects !== 0) throw new HttpSessionError('redirect-disallowed', '此采集会话不允许自动跟随跳转');
      const timeout = options.timeout ?? 30000;
      if (!Number.isFinite(timeout) || timeout < 0) throw new TypeError('请求超时设置无效');
      let headers;
      try { headers = new Headers(options.headers || {}); }
      catch { throw new HttpSessionError('invalid-headers', '请求头格式不正确'); }
      for (const header of ['cookie', 'authorization', 'proxy-authorization', 'host', 'connection', 'proxy-connection']) {
        if (headers.has(header)) throw new HttpSessionError('restricted-header', '登录和连接请求头由本地会话管理，不能外部覆盖');
      }
      if (userAgent) headers.set('User-Agent', userAgent);
      const cookieHeader = jar.getCookieStringSync(url, { sameSiteContext: 'strict' });
      if (cookieHeader) headers.set('Cookie', cookieHeader);
      const controller = new AbortController();
      const active = { controller, timer: null };
      const cleanup = () => { clearTimeout(active.timer); pending.delete(active); };
      if (timeout > 0) active.timer = setTimeout(() => controller.abort(), timeout);
      pending.add(active);
      let response;
      try {
        response = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: controller.signal, cache: 'no-store' });
        if (response.redirected || response.url && validateReadUrl(response.url) !== url) throw new HttpSessionError('unexpected-redirect', 'HTTP 客户端意外跟随了跳转，已停止读取');
        const received = response.headers.getSetCookie?.() || [];
        for (const value of received) {
          const cookie = Cookie.parse(value);
          if (!cookie || cookie.domain && !allowedDomain(cookie.domain)) continue;
          // The jar enforces request-origin domain matching, expiry, path and
          // Secure/HttpOnly/prefix rules. Invalid remote cookies are discarded.
          try { jar.setCookieSync(cookie, url); } catch { /* Do not expose cookie values in diagnostics. */ }
        }
      } catch (error) {
        cleanup();
        await response?.body?.cancel().catch(() => {});
        if (error instanceof HttpSessionError) throw error;
        throw safeFailure(error, controller, closed);
      }
      const safeHeaders = Object.fromEntries([...response.headers.entries()].filter(([name]) => name.toLowerCase() !== 'set-cookie'));
      let consumed = false;
      let textPromise;
      return {
        status: () => response.status,
        headers: () => ({ ...safeHeaders }),
        async text() {
          if (consumed && !textPromise) throw new HttpSessionError('response-disposed', '响应已释放');
          if (!textPromise) textPromise = response.text().catch(error => { throw safeFailure(error, controller, closed); }).finally(() => { consumed = true; cleanup(); });
          return textPromise;
        },
        async dispose() {
          if (consumed) return;
          consumed = true;
          controller.abort();
          await response.body?.cancel().catch(() => {});
          cleanup();
        },
      };
    },
    async storageState() {
      if (closed) throw new HttpSessionError('session-closed', '本地 HTTP 会话已关闭');
      const cookies = jar.serializeSync().cookies.flatMap(value => {
        const cookie = Cookie.fromJSON(value);
        if (!cookie || !allowedDomain(cookie.domain)) return [];
        const expires = cookie.expiryTime();
        if (expires !== Infinity && expires <= Date.now()) return [];
        return [{
          name: cookie.key, value: cookie.value, domain: `${cookie.hostOnly ? '' : '.'}${cookie.domain}`, path: cookie.path || '/',
          expires: expires === Infinity || expires === undefined ? -1 : Math.floor(expires / 1000),
          httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: sameSiteName(cookie.sameSite),
        }];
      });
      return { cookies, origins: [] };
    },
    async dispose() {
      if (closed) return;
      closed = true;
      for (const active of pending) { clearTimeout(active.timer); active.controller.abort(); }
      pending.clear();
      jar.removeAllCookiesSync();
    },
  };
}
