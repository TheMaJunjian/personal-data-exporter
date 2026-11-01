import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { lockDirectory, readJSON, writeJSON } from '../src/storage.mjs';

test('checkpoint replacement remains parseable and cannot be concurrently overwritten by a second task', async () => {
  const temporaryRoot = fileURLToPath(new URL('../data/test-tmp/', import.meta.url));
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
  } finally { await rm(directory, { recursive: true, force: true }); }
});
