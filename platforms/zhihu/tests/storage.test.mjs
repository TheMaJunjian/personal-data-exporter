import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { createAtomicWriter, lockDirectory, readJSON, writeJSON } from '../src/storage.mjs';

const temporaryRoot = fileURLToPath(new URL('../data/test-tmp/', import.meta.url));
async function cleanup(directory) {
  const checked = relative(resolve(temporaryRoot), resolve(directory));
  assert.ok(checked && !isAbsolute(checked) && checked !== '..' && !checked.startsWith(`..${sep}`));
  await rm(directory, { recursive: true, force: true });
}

test('checkpoint replacement remains parseable and cannot be concurrently overwritten by a second task', async () => {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'storage-'));
  try {
    const file = join(directory, 'checkpoint.json');
    const release = await lockDirectory(directory);
    await assert.rejects(lockDirectory(directory), /任务锁/);
    await writeJSON(file, { queue: ['a'], archive: { items: [] } });
    await writeJSON(file, { queue: [], archive: { items: [{ id: '9007199254740993555' }] } });
    assert.equal((await readJSON(file)).archive.items[0].id, '9007199254740993555');
    assert.equal((await readdir(directory)).filter(name => name.endsWith('.tmp')).length, 0);
    await release();
    const nextRelease = await lockDirectory(directory);
    await nextRelease();
  } finally { await cleanup(directory); }
});

test('a failed replacement retains actual complete checkpoint bytes and a later successful save leaves recovery files alone', async () => {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'storage-recovery-'));
  try {
    const file = join(directory, 'checkpoint.json'), before = '{"queue":["pending"]}\n', after = '{"queue":[],"records":["structural"]}\n';
    await writeFile(file, before);
    const writer = createAtomicWriter({ platform: 'win32', wait: async () => {}, rename: async () => { throw Object.assign(new Error('injected sharing conflict'), { code: 'EPERM' }); } });
    let recovery;
    await assert.rejects(writer(file, after), error => { recovery = error.temporaryPath; return error.temporaryComplete === true; });
    assert.equal(await readFile(file, 'utf8'), before); assert.equal(await readFile(recovery, 'utf8'), after);
    assert.deepEqual((await readJSON(recovery)).records, ['structural']);
    await writeJSON(file, { queue: [], records: ['later-structural'] });
    assert.equal(await readFile(recovery, 'utf8'), after);
    assert.deepEqual((await readJSON(file)).records, ['later-structural']);
  } finally { await cleanup(directory); }
});
