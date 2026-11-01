import test from 'node:test';
import assert from 'node:assert/strict';
import { adoptBrowserSession } from '../src/browser-session.mjs';
import { createHttpSession } from '../src/http-session.mjs';

const cookie = value => ({ name: 'z_c0', value, domain: '.zhihu.com', path: '/', expires: -1, secure: true, httpOnly: true, sameSite: 'Lax' });
const state = value => ({ cookies: [cookie(value)], origins: [] });

test('browser candidate proves the same owner before atomically replacing the current jar', async () => {
  const current = createHttpSession({ storageState: state('TECHNICAL_OLD') }); let verified = false;
  const adopted = await adoptBrowserSession({ currentContext: current, storageState: state('TECHNICAL_BROWSER'), expectedOwner: { id: 'owner' }, userAgent: 'ACTUAL LOGIN UA', sleep: async () => {},
    createSession: options => createHttpSession({ ...options, fetchImpl: async (url, request) => {
      assert.equal(url, 'https://www.zhihu.com/api/v4/me'); assert.equal(request.headers.get('user-agent'), 'ACTUAL LOGIN UA');
      assert.equal((await current.storageState()).cookies[0].value, 'TECHNICAL_OLD');
      assert.match(request.headers.get('cookie'), /TECHNICAL_BROWSER/); verified = true;
      return new Response(JSON.stringify({ id: 'owner', url_token: 'technical-owner', name: '' }), { headers: { 'content-type': 'application/json', 'set-cookie': 'after_me=TECHNICAL_FRESH; Domain=zhihu.com; Path=/; Secure; HttpOnly' } });
    } }) });
  assert.equal(verified, true); assert.equal((await current.storageState()).cookies[0].value, 'TECHNICAL_BROWSER');
  assert.ok(adopted.cookies.some(cookie => cookie.name === 'after_me'));
  await current.dispose();
});

test('wrong owner or failed authentication leaves the original working session untouched', async () => {
  for (const status of [200, 403]) {
    const current = createHttpSession({ storageState: state('TECHNICAL_OLD') }); const before = await current.storageState();
    await assert.rejects(adoptBrowserSession({ currentContext: current, storageState: state('TECHNICAL_CANDIDATE'), expectedOwner: { id: 'owner' }, sleep: async () => {},
      createSession: options => createHttpSession({ ...options, fetchImpl: async () => new Response(JSON.stringify({ id: 'other-owner', url_token: 'other-owner', name: '' }), { status, headers: { 'content-type': 'application/json' } }) }) }));
    assert.deepEqual(await current.storageState(), before); await current.dispose();
  }
});

test('a malformed candidate cannot partially replace a valid working jar', async () => {
  const current = createHttpSession({ storageState: state('TECHNICAL_OLD') }); const before = await current.storageState();
  assert.throws(() => current.replaceStorageState({ cookies: [cookie('TECHNICAL_FIRST'), cookie('PRIVATE\r\ninvalid')] }), error => !error.message.includes('PRIVATE'));
  assert.deepEqual(await current.storageState(), before);
  await assert.rejects(adoptBrowserSession({ currentContext: current, storageState: state('TECHNICAL_CANDIDATE'), expectedOwner: null }), /尚未确认/);
  assert.deepEqual(await current.storageState(), before); await current.dispose();
});
