import { setTimeout as wait } from 'node:timers/promises';
import { normalizeMember } from './api.mjs';
import { createHttpSession } from './http-session.mjs';
import { createApiTransport } from './transport.mjs';

/** A browser update must prove the same account before replacing the live jar.
 * No candidate cookie or response body is ever included in diagnostics.
 */
export async function adoptBrowserSession({ storageState, currentContext, expectedOwner, userAgent, signal,
  delayMs = 2000, sleep = (ms, signal) => wait(ms, undefined, { signal }), createSession = createHttpSession } = {}) {
  if (!expectedOwner?.id || typeof currentContext?.replaceStorageState !== 'function') throw new Error('尚未确认当前登录账号，不能同步浏览器会话');
  const candidate = createSession({ storageState, userAgent });
  try {
    await sleep(delayMs, signal);
    const transport = createApiTransport({ requestContext: candidate, retries: 0, signal });
    const owner = normalizeMember(await transport.request('https://www.zhihu.com/api/v4/me'));
    if (owner.id !== expectedOwner.id) throw new Error('浏览器返回的登录账号与当前采集账号不一致；原登录状态已保留');
    const verified = await candidate.storageState();
    currentContext.replaceStorageState(verified);
    return verified;
  } finally { await candidate.dispose(); }
}
