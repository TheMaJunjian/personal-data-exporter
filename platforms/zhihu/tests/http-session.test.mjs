import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHttpSession } from '../src/http-session.mjs';

const me = 'https://www.zhihu.com/api/v4/me';
const cookie = (name, overrides = {}) => ({ name, value: 'TECHNICAL_TEST_VALUE', domain: '.zhihu.com', path: '/', expires: -1, secure: true, httpOnly: true, sameSite: 'Lax', ...overrides });
const jsonResponse = (value = {}, options = {}) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json', ...options.headers }, ...options });

test('native HTTP context imports only Zhihu cookies and applies path and expiry rules', async () => {
  const calls = [];
  const context = createHttpSession({
    userAgent: 'TECHNICAL TEST USER AGENT',
    storageState: { cookies: [cookie('session'), cookie('host', { domain: 'www.zhihu.com' }), cookie('path_only', { path: '/api/v4/members' }), cookie('expired', { expires: 1 }), cookie('unrelated', { domain: '.other.test' })], origins: [{ origin: 'https://other.test', localStorage: [] }] },
    fetchImpl: async (url, options) => { calls.push({ url, options }); return jsonResponse(); },
  });
  const response = await context.get(me, { timeout: 100, maxRedirects: 0, headers: { Accept: 'application/json' } });
  assert.equal(response.status(), 200);
  assert.equal(response.headers()['content-type'], 'application/json');
  assert.equal(await response.text(), '{}');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.headers.get('user-agent'), 'TECHNICAL TEST USER AGENT');
  const sent = calls[0].options.headers.get('cookie');
  assert.match(sent, /session=TECHNICAL_TEST_VALUE/);
  assert.match(sent, /host=TECHNICAL_TEST_VALUE/);
  assert.doesNotMatch(sent, /path_only|expired|unrelated/);
  const state = await context.storageState();
  assert.deepEqual(state.origins, []);
  assert.ok(state.cookies.every(value => !['expired', 'unrelated'].includes(value.name)));
  assert.equal(state.cookies.find(value => value.name === 'host').domain, 'www.zhihu.com');
  assert.equal(state.cookies.find(value => value.name === 'session').domain, '.zhihu.com');
  await context.dispose();
});

test('native HTTP can read one exact question page without expanding cookie scope or accepting other web routes', async () => {
  const calls = [];
  const context = createHttpSession({ storageState: { cookies: [cookie('session'), cookie('api_only', { path: '/api/v4' })] },
    fetchImpl: async (url, options) => { calls.push(url); assert.match(options.headers.get('cookie'), /session=/); assert.doesNotMatch(options.headers.get('cookie'), /api_only/); return new Response('<html></html>', { headers: { 'content-type': 'text/html' } }); } });
  const reply = await context.get('https://www.zhihu.com/question/10');
  assert.equal(await reply.text(), '<html></html>');
  for (const url of ['https://evil.example/question/10', 'https://www.zhihu.com/question/10?next=other', 'https://www.zhihu.com/settings']) await assert.rejects(context.get(url));
  assert.deepEqual(calls, ['https://www.zhihu.com/question/10']); await context.dispose();
});

test('column article details receive shared and column-host cookies without leaking www-only credentials', async () => {
  const sent = [];
  const article = 'https://zhuanlan.zhihu.com/api/articles/10';
  const context = createHttpSession({ storageState: { cookies: [cookie('shared'), cookie('www_only', { domain: 'www.zhihu.com' }), cookie('column_only', { domain: 'zhuanlan.zhihu.com' }), cookie('other_host', { domain: 'other.zhihu.com' })] },
    fetchImpl: async (url, options) => { sent.push({ url, cookie: options.headers.get('cookie') }); return jsonResponse({}, { headers: { 'Set-Cookie': 'column_refresh=TECHNICAL; Path=/api/articles; Secure; HttpOnly' } }); } });
  await (await context.get(article)).text();
  assert.match(sent[0].cookie, /shared=/);
  assert.match(sent[0].cookie, /column_only=/);
  assert.doesNotMatch(sent[0].cookie, /www_only|other_host/);
  await (await context.get(me)).text();
  assert.match(sent[1].cookie, /www_only=/);
  assert.doesNotMatch(sent[1].cookie, /column_only|column_refresh|other_host/);
  const state = await context.storageState();
  assert.ok(state.cookies.some(value => value.name === 'column_refresh' && value.domain === 'zhuanlan.zhihu.com'));
  for (const url of ['https://zhuanlan.zhihu.com/api/me', 'https://zhuanlan.zhihu.com/p/10', 'https://other.zhihu.com/api/articles/10']) await assert.rejects(context.get(url));
  assert.equal(sent.length, 2);
  await context.dispose();
});

test('Set-Cookie refreshes the private jar, preserves flags and deletes expired entries', async () => {
  const sent = [];
  let first = true;
  const context = createHttpSession({ storageState: { cookies: [cookie('remove_me')] }, fetchImpl: async (_url, options) => {
    sent.push(options.headers.get('cookie'));
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (first) {
      headers.append('Set-Cookie', 'fresh=UPDATED_TEST_VALUE; Domain=zhihu.com; Path=/api/v4; Max-Age=3600; Secure; HttpOnly; SameSite=Strict');
      headers.append('Set-Cookie', 'remove_me=; Domain=zhihu.com; Path=/; Max-Age=0; Secure');
      headers.append('Set-Cookie', 'wrong_domain=DO_NOT_SEND; Domain=other.test; Path=/');
      headers.append('Set-Cookie', '__Host-invalid=DO_NOT_SEND; Domain=zhihu.com; Path=/; Secure');
    }
    first = false;
    return new Response('{}', { headers });
  } });
  const firstResponse = await context.get(me);
  assert.equal(Object.hasOwn(firstResponse.headers(), 'set-cookie'), false);
  await firstResponse.text();
  await (await context.get(me)).text();
  assert.match(sent[1], /fresh=UPDATED_TEST_VALUE/);
  assert.doesNotMatch(sent[1], /remove_me|wrong_domain|__Host-invalid/);
  const state = await context.storageState();
  const refreshed = state.cookies.find(value => value.name === 'fresh');
  assert.equal(refreshed.path, '/api/v4');
  assert.equal(refreshed.httpOnly, true);
  assert.equal(refreshed.secure, true);
  assert.equal(refreshed.sameSite, 'Strict');
  assert.ok(refreshed.expires > Date.now() / 1000);
  assert.equal(state.cookies.length, 1);
  await context.dispose();
});

test('redirects are returned without following or sending the session elsewhere', async () => {
  const calls = [];
  const context = createHttpSession({ storageState: { cookies: [cookie('session')] }, fetchImpl: async (url, options) => { calls.push([url, options]); return new Response('', { status: 302, headers: { Location: 'https://other.test/' } }); } });
  const response = await context.get(me, { maxRedirects: 0 });
  assert.equal(response.status(), 302);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].redirect, 'manual');
  await response.dispose();
  for (const url of ['https://other.test/api/v4/me', 'http://www.zhihu.com/api/v4/me', 'https://www.zhihu.com/api/v4/other']) await assert.rejects(context.get(url));
  await assert.rejects(context.get(me, { maxRedirects: 1 }), /不允许自动跟随/);
  assert.equal(calls.length, 1);
  await context.dispose();
});

test('caller cannot override authentication or routing headers', async () => {
  let calls = 0;
  const context = createHttpSession({ fetchImpl: async () => { calls++; return jsonResponse(); } });
  for (const headers of [{ Cookie: 'x=y' }, { Authorization: 'Bearer TEST' }, { Host: 'other.test' }]) {
    await assert.rejects(context.get(me, { headers }), /不能外部覆盖/);
  }
  assert.equal(calls, 0);
  await context.dispose();
});

test('timeout interrupts an in-flight request and sanitized errors do not leak values', async () => {
  const context = createHttpSession({ fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('UNSAFE_TEST_HEADER')), { once: true })) });
  await assert.rejects(context.get(me, { timeout: 5 }), error => error.code === 'request-timeout' && !error.message.includes('UNSAFE_TEST_HEADER'));
  await context.dispose();
  const failure = createHttpSession({ fetchImpl: async () => { throw new Error('Cookie: UNSAFE_TEST_HEADER'); } });
  await assert.rejects(failure.get(me), error => error.code === 'network-error' && !error.message.includes('UNSAFE_TEST_HEADER'));
  await failure.dispose();
});

test('timeout remains active while the response body is being read', async () => {
  const context = createHttpSession({ fetchImpl: async (_url, { signal }) => ({
    status: 200, url: me, redirected: false, headers: new Headers(), body: { async cancel() {} },
    text: () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('body interrupted')), { once: true })),
  }) });
  const response = await context.get(me, { timeout: 5 });
  await assert.rejects(response.text(), error => error.code === 'request-timeout');
  await context.dispose();
});

test('disposing the session interrupts pending requests and clears access to the jar', async () => {
  let began;
  const started = new Promise(resolve => { began = resolve; });
  const context = createHttpSession({ fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => { began(); signal.addEventListener('abort', () => reject(new Error('interrupted')), { once: true }); }) });
  const pending = context.get(me);
  const checked = assert.rejects(pending, error => error.code === 'session-closed');
  await started;
  await context.dispose();
  await checked;
  await assert.rejects(context.storageState(), /已关闭/);
  await assert.rejects(context.get(me), /已关闭/);
});

test('TLS failures remain failures and invalid input never prints credential material', async () => {
  const context = createHttpSession({ fetchImpl: async () => { throw Object.assign(new Error('PRIVATE TEST DETAIL'), { cause: { code: 'CERT_HAS_EXPIRED' } }); } });
  await assert.rejects(context.get(me), error => error.code === 'tls-error' && !error.message.includes('PRIVATE TEST DETAIL'));
  await context.dispose();
  for (const invalid of [
    cookie('invalid\r\nPRIVATE'),
    cookie('name', { value: 'PRIVATE\r\nvalue' }),
    cookie('name', { path: '/PRIVATE\u0000path' }),
    cookie('name', { value: 'PRIVATE\u007fvalue' }),
  ]) {
    assert.throws(() => createHttpSession({ storageState: { cookies: [invalid] } }), error => error.code === 'invalid-session' && !error.message.includes('PRIVATE'));
  }
});
