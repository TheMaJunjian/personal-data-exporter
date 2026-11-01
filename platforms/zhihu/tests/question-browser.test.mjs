import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuestionBrowserReader } from '../src/question-browser.mjs';

const url = 'https://www.zhihu.com/question/10';
const savedCookie = { name: 'saved-session', value: 'TECHNICAL_CURRENT', domain: '.zhihu.com', path: '/', expires: -1, secure: true, httpOnly: true, sameSite: 'Lax' };
const savedState = { cookies: [savedCookie], origins: [] };
function fixture(status = 200, options = {}) {
  const log = { launches: 0, navigation: [], closed: 0, released: 0, steps: [], cookies: [{ ...savedCookie, name: 'stale-session' }, { ...savedCookie, name: 'unrelated', domain: '.other.example' }] }; let routeHandler;
  const frame = {};
  const page = { route: async (_pattern, handler) => { routeHandler = handler; }, mainFrame: () => frame,
    goto: async value => { log.steps.push('navigate'); log.navigation.push(value); assert.ok(log.cookies.some(cookie => cookie.name === 'saved-session')); assert.ok(!log.cookies.some(cookie => cookie.name === 'stale-session')); return { status: () => status, headers: () => ({ 'content-type': 'text/html' }), text: async () => '<html></html>' }; }, url: () => url };
  const reader = createQuestionBrowserReader({ profilePath: 'DEDICATED_FIXTURE_PROFILE',
    userAgent: 'TECHNICAL SAVED LOGIN UA', getVerifiedStorageState: async () => { log.steps.push('get-verified'); return savedState; },
    onStorageState: async state => { log.steps.push('verify-returned'); return state; },
    acquireLock: async () => async () => { log.released++; },
    launchContext: async (_path, options) => {
      log.launches++; assert.deepEqual(options, { channel: 'chrome', headless: true, userAgent: 'TECHNICAL SAVED LOGIN UA', javaScriptEnabled: false, serviceWorkers: 'block' });
      return { pages: () => [page], close: async () => { log.closed++; },
        clearCookies: async ({ domain }) => { log.steps.push('clear-zhihu'); log.cookies = log.cookies.filter(cookie => !domain.test(cookie.domain)); },
        addCookies: async cookies => { log.steps.push('import-verified'); log.cookies.push(...structuredClone(cookies)); },
        storageState: async () => ({ cookies: structuredClone(log.cookies), origins: [] }) };
    }, ...options });
  return { reader, log, request: async (value, { navigation = true, redirect = false, sameFrame = true } = {}) => {
    let result;
    await routeHandler({ request: () => ({ isNavigationRequest: () => navigation, frame: () => sameFrame ? frame : {}, url: () => value, redirectedFrom: () => redirect ? {} : null }), abort: async () => { result = 'abort'; }, continue: async () => { result = 'continue'; } });
    return result;
  } };
}

test('ordinary browser loader only requests one allowed document and blocks scripts, subframes and redirects', async () => {
  const f = fixture(); assert.equal(await f.reader.request(url), '<html></html>');
  assert.deepEqual(f.log.navigation, [url]); assert.equal(f.log.closed, 1); assert.equal(f.log.released, 1);
  assert.deepEqual(f.log.steps.slice(0, 4), ['get-verified', 'clear-zhihu', 'import-verified', 'navigate']);
  assert.ok(f.log.cookies.some(cookie => cookie.name === 'unrelated'));
  assert.equal(await f.request(url), 'continue');
  for (const [value, options] of [[url, { redirect: true }], [url, { sameFrame: false }], [url, { navigation: false }], ['https://evil.example/question/10', {}], [url + '?x=1', {}]]) assert.equal(await f.request(value, options), 'abort');
});

test('failed returned-session validation rolls the dedicated profile back without hiding the original page denial', async () => {
  const f = fixture(403, { onStorageState: async () => { throw new Error('PRIVATE candidate headers'); } });
  await assert.rejects(f.reader.request(url), error => error.code === 'question-page-forbidden' && error.status === 403 && /原登录状态已保留/.test(error.message) && !error.message.includes('PRIVATE'));
  assert.deepEqual(f.log.cookies.find(cookie => cookie.name === savedCookie.name), savedCookie);
  assert.equal(f.log.closed, 1); assert.equal(f.log.released, 1);
  assert.equal(f.log.steps.filter(step => step === 'import-verified').length, 2);
});

test('invalid supplied state cannot clear or launch a profile, and a reader cannot silently fall back to stale profile login', async () => {
  const f = fixture(200, { getVerifiedStorageState: async () => ({ cookies: [{ ...savedCookie, value: 'PRIVATE\r\ninvalid' }] }) });
  await assert.rejects(f.reader.request(url), error => !error.message.includes('PRIVATE'));
  assert.equal(f.log.launches, 0); assert.equal(f.log.steps.length, 0); assert.equal(f.log.released, 1);
  assert.throws(() => createQuestionBrowserReader({ profilePath: 'TEST', userAgent: 'ACTUAL LOGIN UA' }), /已验证/);
});

test('a denied browser page stops once and cleans up the dedicated profile lock', async () => {
  const f = fixture(403);
  await assert.rejects(f.reader.request(url), error => error.status === 403);
  assert.equal(f.log.launches, 1); assert.equal(f.log.closed, 1); assert.equal(f.log.released, 1);
  await assert.rejects(f.reader.request('https://www.zhihu.com/settings'));
  assert.equal(f.log.launches, 1);
});
