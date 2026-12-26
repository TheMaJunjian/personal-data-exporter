import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { inspectInstallation, readSavedAccount, runProcess, menu } from '../scripts/launcher.mjs';
import { distributionEntries, createDistributionZip } from '../scripts/build-distribution.mjs';

const root = fileURLToPath(new URL('../', import.meta.url)), temporaryRoot = join(root, 'data', 'test-tmp');
async function temporary(t) {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'launcher-'));
  t.after(async () => {
    const path = relative(resolve(temporaryRoot), resolve(directory));
    assert.ok(path && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  return directory;
}
async function fixture(directory, { dependencies = true } = {}) {
  await mkdir(join(directory, 'scripts'), { recursive: true });
  await mkdir(join(directory, 'src'), { recursive: true });
  await mkdir(join(directory, 'lib'), { recursive: true });
  await copyFile(join(root, 'scripts', 'launcher.mjs'), join(directory, 'scripts', 'launcher.mjs'));
  await copyFile(join(root, 'start.cmd'), join(directory, 'start.cmd'));
  await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'module', dependencies: { 'technical-fixture': '*' } }));
  await writeFile(join(directory, 'package-lock.json'), '{}');
  await writeFile(join(directory, 'src', 'cli.mjs'), 'throw new Error("STRUCTURAL STARTUP FAILURE");');
  await writeFile(join(directory, 'lib', 'gonglun-view-adapter.mjs'), '');
  if (dependencies) {
    await mkdir(join(directory, 'node_modules', 'technical-fixture'), { recursive: true });
    await writeFile(join(directory, 'node_modules', 'technical-fixture', 'package.json'), '{}');
  }
}

test('both Windows entrypoints are ASCII CRLF with a persistent error-visible console', async () => {
  const [a, b, attributes] = await Promise.all(['启动.cmd', 'start.cmd', '.gitattributes'].map(name => readFile(join(root, name))));
  assert.deepEqual(a, b);
  assert.ok([...a].every(value => value < 128));
  assert.doesNotMatch(a.toString(), /(?<!\r)\n/);
  assert.match(a.toString(), /\/d \/k/);
  assert.match(a.toString(), /DisableDelayedExpansion/);
  assert.match(attributes.toString(), /\*\.cmd text eol=crlf/);
});

test('packaging is deterministic, encodes Chinese filenames, normalizes launchers and excludes private folders', async () => {
  const entries = await distributionEntries();
  assert.ok(entries.some(value => value.name === '启动.cmd'));
  assert.ok(entries.some(value => value.name === 'scripts/launcher.mjs'));
  assert.ok(entries.some(value => value.name === 'adapters/gonglun/view-adapter.snapshot.mjs'));
  assert.ok(entries.some(value => value.name === 'adapters/gonglun/manifest.json'));
  assert.ok(entries.every(value => !/^(?:data|node_modules|dist)\//.test(value.name)));
  const archive = createDistributionZip(entries);
  assert.deepEqual(createDistributionZip(entries), archive);
  let cursor = 0;
  const found = [];
  while (archive.readUInt32LE(cursor) === 0x04034b50) {
    assert.equal(archive.readUInt16LE(cursor + 6) & 0x800, 0x800);
    const length = archive.readUInt32LE(cursor + 18), nameLength = archive.readUInt16LE(cursor + 26);
    const name = archive.subarray(cursor + 30, cursor + 30 + nameLength).toString('utf8');
    const body = archive.subarray(cursor + 30 + nameLength, cursor + 30 + nameLength + length);
    if (name.endsWith('.cmd')) assert.doesNotMatch(body.toString(), /(?<!\r)\n/);
    found.push(name); cursor += 30 + nameLength + length;
  }
  assert.deepEqual(found, entries.map(value => value.name));
  assert.throws(() => createDistributionZip([{ name: 'data/auth/session.json', data: Buffer.from('{}') }]), /禁止/);
});

test('incomplete extraction and missing dependencies have separate actionable diagnostics', async t => {
  const directory = await temporary(t);
  assert.equal((await inspectInstallation(directory)).incomplete, true);
  await fixture(directory, { dependencies: false });
  const missing = await inspectInstallation(directory);
  assert.equal(missing.incomplete, false); assert.equal(missing.ready, false);
  assert.deepEqual(missing.missing, ['technical-fixture']);
  await mkdir(join(directory, 'node_modules', 'technical-fixture'), { recursive: true });
  await writeFile(join(directory, 'node_modules', 'technical-fixture', 'package.json'), '{}');
  assert.equal((await inspectInstallation(directory)).ready, true);
});

test('menu account actions are separate and child failures preserve an actionable result', async () => {
  assert.deepEqual(menu.find(value => value[0] === '1')[2], ['login']);
  assert.deepEqual(menu.find(value => value[0] === '2')[2], ['login', '--switch-account']);
  assert.deepEqual(menu.find(value => value[0] === '7')[2], ['crawl', '--update']);
  assert.deepEqual(menu.find(value => value[0] === '8')[2], ['collections', '--update']);
  assert.deepEqual(menu.find(value => value[0] === '9')[2], ['activities', '--update']);
  const failed = await runProcess('missing-program', [], { spawnProcess: () => { const process = new EventEmitter(); queueMicrotask(() => process.emit('error', new Error('do not expose private error context'))); return process; } });
  assert.equal(failed.code, 1); assert.match(failed.message, /无法启动/); assert.doesNotMatch(failed.message, /private/);
  const partial = await runProcess('node', [], { spawnProcess: () => { const process = new EventEmitter(); queueMicrotask(() => process.emit('exit', 2, null)); return process; } });
  assert.equal(partial.code, 2);
});

test('Windows control-C exit codes and interrupt signals are reported as interruption instead of an unexplained failure', async () => {
  for (const [code, signal] of [[3221225786, null], [-1073741510, null], [null, 'SIGINT']]) {
    const result = await runProcess('node', [], { spawnProcess: () => {
      const child = new EventEmitter(); queueMicrotask(() => child.emit('exit', code, signal)); return child;
    } });
    assert.equal(result.code, 130); assert.match(result.message, /操作已中断/);
    assert.doesNotMatch(result.message, /已保存成功/);
  }
});

test('saved account display is allowlisted, refreshed each time and never claims the login is valid', async t => {
  const directory = await temporary(t);
  const missing = await readSavedAccount(directory);
  assert.equal(missing.status, 'missing'); assert.match(missing.message, /先选择 1/);
  const auth = join(directory, 'data', 'auth'); await mkdir(auth, { recursive: true });
  const path = join(auth, 'session.json');
  const saved = { format: 'gonglun-zhihu-session', version: 1,
    owner: { name: 'STRUCTURAL\nNAME\u001b', token: 'structural-token', cookie: 'PRIVATE OWNER FIELD' },
    updatedAt: '2026-11-01T00:00:00Z', storageState: { cookies: [{ name: 'z_c0', value: 'PRIVATE COOKIE' }] }, secret: 'PRIVATE EXTRA FIELD' };
  await writeFile(path, JSON.stringify(saved));
  const current = await readSavedAccount(directory);
  assert.equal(current.name, 'STRUCTURAL NAME'); assert.equal(current.token, 'structural-token');
  assert.equal(current.updatedAt, '2026-11-01T00:00:00.000Z');
  assert.match(current.message, /已保存账号/); assert.match(current.message, /重新验证登录状态/);
  assert.doesNotMatch(JSON.stringify(current), /PRIVATE|storageState|cookies|z_c0/);
  assert.doesNotMatch(current.message, /[\u0000-\u001f]/);
  saved.owner = { token: 'another-structural-account' }; saved.updatedAt = 'PRIVATE INVALID TIME';
  await writeFile(path, JSON.stringify(saved));
  const changed = await readSavedAccount(directory);
  assert.equal(changed.name, null); assert.equal(changed.updatedAt, null);
  assert.match(changed.message, /another-structural-account/);
  assert.doesNotMatch(JSON.stringify(changed), /PRIVATE|STRUCTURAL NAME/);
});

test('damaged account files expose only the relogin instruction, never JSON or exception text', async t => {
  const directory = await temporary(t), auth = join(directory, 'data', 'auth');
  await mkdir(auth, { recursive: true });
  for (const content of ['{"PRIVATE COOKIE":', '{"format":"invalid","owner":{"name":"PRIVATE NAME"}}', '{"format":"gonglun-zhihu-session","version":1,"owner":{}}']) {
    await writeFile(join(auth, 'session.json'), content);
    const value = await readSavedAccount(directory);
    assert.equal(value.status, 'invalid'); assert.match(value.message, /选择 1 重新登录/);
    assert.doesNotMatch(JSON.stringify(value), /PRIVATE|SyntaxError|Unexpected|JSON/);
  }
});

function batch(path, env = process.env, input = '0\r\n') {
  // Spreading process.env into a plain object loses Windows' case-insensitive lookup.
  // Resolve the command interpreter before the missing-Node fixture empties PATH.
  const shell = process.env.ComSpec || join(process.env.SystemRoot, 'System32', 'cmd.exe');
  return new Promise((accept, reject) => {
    const process = spawn(shell, ['/d', '/s', '/c', `""${path}" --window"`], { env, windowsHide: true, windowsVerbatimArguments: true });
    let text = '';
    const timer = setTimeout(() => { process.kill(); reject(new Error('Launcher worker did not finish its structural test')); }, 10000);
    process.stdout.on('data', value => { text += value.toString(); }); process.stderr.on('data', value => { text += value.toString(); });
    process.once('error', error => { clearTimeout(timer); reject(error); });
    process.once('exit', code => { clearTimeout(timer); accept({ code, text }); });
    process.stdin.on('error', () => {}); process.stdin.end(input);
  });
}

test('Windows worker accepts a Chinese spaced path and reports missing Node or ZIP-only launch', { skip: process.platform !== 'win32' }, async t => {
  const directory = await temporary(t), target = join(directory, '中文路径 带空格');
  await fixture(target);
  const normal = await batch(join(target, 'start.cmd'));
  assert.equal(normal.code, 0, normal.text); assert.match(normal.text, /知乎个人数据导出/);
  const noNode = await batch(join(target, 'start.cmd'), { ...process.env, Path: '', PATH: '' });
  assert.equal(noNode.code, 2, noNode.text); assert.match(noNode.text, /Node.js 24/);
  const unextracted = join(directory, 'ZIP临时目录'); await mkdir(unextracted);
  await copyFile(join(root, '启动.cmd'), join(unextracted, '启动.cmd'));
  const onlyFile = await batch(join(unextracted, '启动.cmd'));
  assert.equal(onlyFile.code, 3, onlyFile.text); assert.match(onlyFile.text, /Extract All/);
});

test('Windows startup keeps dependency and unexpected runtime failures visible', { skip: process.platform !== 'win32' }, async t => {
  const directory = await temporary(t);
  await fixture(directory, { dependencies: false });
  const missing = await batch(join(directory, 'start.cmd'));
  assert.match(missing.text, /首次使用需要安装程序依赖/);
  assert.match(missing.text, /This window stays open/);
  await writeFile(join(directory, 'scripts', 'launcher.mjs'), 'throw new Error("STRUCTURAL LAUNCHER FAILURE");');
  const failure = await batch(join(directory, 'start.cmd'));
  assert.match(failure.text, /STRUCTURAL LAUNCHER FAILURE/);
  assert.match(failure.text, /This window stays open/);
});
