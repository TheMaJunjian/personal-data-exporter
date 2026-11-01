import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { browserChannel, browserProfilePath, defaultOutputPath, loginOutputScope, saveRefreshedSession } from '../src/session-management.mjs';
import { readJSON, writeJSON, lockDirectory } from '../src/storage.mjs';

test('fresh account profiles are isolated and saved paths cannot select another browser directory', () => {
  const path = join(tmpdir(), 'exporter', 'auth', 'session.json');
  const first = browserProfilePath(path, 'chrome', null, true), second = browserProfilePath(path, 'chrome', null, true);
  assert.notEqual(first, second);
  const saved = { browserChannel: 'chrome', profileDirectory: basename(first) };
  assert.equal(browserProfilePath(path, 'chrome', saved), first);
  assert.equal(browserChannel(saved), 'chrome');
  assert.equal(browserChannel(saved, 'msedge'), 'msedge');
  assert.throws(() => browserProfilePath(path, 'chrome', { ...saved, profileDirectory: '../daily-browser' }), /专用登录目录/);
  assert.match(basename(browserProfilePath(path, 'chrome', { ...saved, profileDirectory: '../daily-browser' }, true)), /^profile-chrome-[a-f0-9-]{36}$/);
  assert.throws(() => browserChannel({ browserChannel: 'other' }), /仅支持/);
});

test('default exports follow the logged-in identity and preserve an existing legacy account directory', () => {
  const root = join(tmpdir(), 'exporter', 'data');
  assert.equal(defaultOutputPath(root, null), join(root, 'crawl'));
  assert.notEqual(defaultOutputPath(root, { owner: { id: 'one' }, outputScope: 'account' }), defaultOutputPath(root, { owner: { id: 'two' }, outputScope: 'account' }));
  assert.equal(loginOutputScope({ owner: { id: 'one' } }, 'one'), 'legacy');
  assert.equal(loginOutputScope({ owner: { id: 'one' }, outputScope: 'account' }, 'one', 'one'), 'account');
  assert.equal(loginOutputScope({ owner: { id: 'one' } }, 'two', 'one'), 'account');
  assert.equal(loginOutputScope({ owner: { id: 'two' } }, 'one', 'one'), 'legacy');
  assert.throws(() => defaultOutputPath(root, { outputScope: 'account', owner: { id: '../auth' } }), /有效账号编号/);
});

test('an export refresh cannot replace a newly logged-in account or race an active login', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'zhihu-login-test-'));
  const path = join(directory, 'session.json');
  try {
    const baseline = { owner: { id: 'one' }, updatedAt: 'old', storageState: { cookies: [] } };
    const refreshed = { ...baseline, updatedAt: 'refreshed' };
    await writeJSON(path, baseline);
    assert.equal(await saveRefreshedSession(path, baseline, refreshed), true);
    const switched = { owner: { id: 'two' }, updatedAt: 'new', storageState: { cookies: [] } };
    await writeJSON(path, switched);
    assert.equal(await saveRefreshedSession(path, baseline, refreshed), false);
    assert.deepEqual(await readJSON(path), switched);
    const release = await lockDirectory(directory);
    try { assert.equal(await saveRefreshedSession(path, switched, refreshed), false); }
    finally { await release(); }
    assert.deepEqual(await readJSON(path), switched);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
