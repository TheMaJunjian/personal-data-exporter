import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, appendFile, readdir, rm, open } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { openCheckpointStore, readCheckpoint } from '../src/checkpoint-store.mjs';
import { writeAtomic } from '../src/storage.mjs';
import { createActivityCrawlState, crawlActivity } from '../src/activity-crawler.mjs';
import { memberUrl, rootCommentsUrl } from '../src/api.mjs';
import { activitiesUrl } from '../src/activity-api.mjs';

const temporaryRoot = fileURLToPath(new URL('../data/test-tmp/', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
async function fixture(t) {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'checkpoint-'));
  t.after(async () => {
    const local = relative(resolve(temporaryRoot), resolve(directory));
    assert.ok(local && !isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`));
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  const path = join(directory, 'checkpoint.json'), log = join(directory, 'checkpoint.journal.ndjson');
  const state = { status: 'paused', queue: ['page-one', 'page-two'], completed: [], archive: {
    comments: Array.from({ length: 1000 }, (_, i) => ({ id: String(9007199254740993000n + BigInt(i)), text: 'STRUCTURAL FIXTURE '.repeat(10), versions: [{ text: 'STRUCTURAL OLD VERSION' }] })),
  } };
  const original = JSON.stringify(state, null, 2);
  await writeFile(path, original);
  const next = { ...state, status: 'running', queue: ['page-two'], completed: ['page-one'], archive: { ...state.archive,
    comments: [...state.archive.comments, { id: '9007199254740999999', text: '', versions: [{ text: '' }] }],
  } };
  return { directory, path, log, state, original, next };
}

test('legacy checkpoints retain an exact backup; every small delta is flushed before acknowledgement and recovered', async t => {
  const f = await fixture(t), events = [];
  const store = await openCheckpointStore(f.path, { openFile: async (...args) => {
    const handle = await open(...args);
    return { writeFile: async (...values) => { events.push('write'); await handle.writeFile(...values); },
      sync: async () => { await handle.sync(); events.push('sync'); }, close: () => handle.close() };
  } });
  await store.save(store.state);
  assert.equal(await readFile(`${f.path}.before-journal.json`, 'utf8'), f.original);
  const snapshot = await readFile(f.path, 'utf8');
  const next = { ...store.state, ...f.next, archive: { ...store.state.archive,
    comments: [...store.state.archive.comments, f.next.archive.comments.at(-1)] } };
  await store.save(next);
  assert.deepEqual(events, ['write', 'sync']);
  assert.equal(await readFile(f.path, 'utf8'), snapshot, 'one page must not rewrite the full snapshot');
  assert.ok((await readFile(f.log)).length < Buffer.byteLength(f.original) / 10);
  assert.deepEqual(await readCheckpoint(f.path), f.next);
  assert.deepEqual((await openCheckpointStore(f.path)).state, f.next);
  await store.save(f.next, { compact: true });
  assert.equal(await readFile(f.log, 'utf8'), '');
  assert.deepEqual(await readCheckpoint(f.path), f.next);
});

test('an interrupted append is ignored read-only, preserved on reopen, and never loses complete preceding pages', async t => {
  const f = await fixture(t), store = await openCheckpointStore(f.path);
  await store.save(store.state); await store.save(f.next);
  await appendFile(f.log, '{"payload":{"sequence":');
  const interrupted = await readFile(f.log), before = hash(interrupted);
  assert.deepEqual(await readCheckpoint(f.path), f.next);
  assert.equal(hash(await readFile(f.log)), before, 'read-only status cannot repair files');
  const reopened = await openCheckpointStore(f.path);
  const recovery = (await readdir(f.directory)).find(name => name.startsWith('checkpoint.journal.ndjson.interrupted-'));
  assert.ok(recovery); assert.equal(hash(await readFile(join(f.directory, recovery))), before);
  const final = { ...reopened.state, status: 'paused', queue: [], completed: ['page-one', 'page-two'] };
  await reopened.save(final);
  assert.deepEqual(await readCheckpoint(f.path), final);
});

for (const failure of ['checksum', 'sequence', 'identity', 'malformed']) test(`complete ${failure} corruption stops recovery without changing files`, async t => {
  const f = await fixture(t), store = await openCheckpointStore(f.path);
  await store.save(store.state); await store.save(f.next);
  const record = JSON.parse((await readFile(f.log, 'utf8')).trim());
  if (failure === 'checksum') record.checksum = 'bad';
  if (failure === 'sequence') { record.payload.sequence += 2; record.checksum = hash(JSON.stringify(record.payload)); }
  if (failure === 'identity') { record.payload.id = 'another-snapshot'; record.checksum = hash(JSON.stringify(record.payload)); }
  await writeFile(f.log, failure === 'malformed' ? 'not-json\n' : `${JSON.stringify(record)}\n`);
  const before = hash(await readFile(f.log));
  await assert.rejects(readCheckpoint(f.path), /校验失败/);
  await assert.rejects(openCheckpointStore(f.path), /校验失败/);
  assert.equal(hash(await readFile(f.log)), before);
});

test('a crash after snapshot replacement and before journal rotation cannot apply committed changes twice', async t => {
  const f = await fixture(t); let failRotation = false;
  const store = await openCheckpointStore(f.path, { write: async (path, text) => {
    if (path === f.log && failRotation) throw Object.assign(new Error('STRUCTURAL ROTATION FAILURE'), { code: 'ENOSPC' });
    await writeAtomic(path, text);
  } });
  await store.save(store.state); failRotation = true;
  await assert.rejects(store.save(f.next, { compact: true }), { code: 'ENOSPC' });
  assert.deepEqual(await readCheckpoint(f.path), f.next);
  const resumed = await openCheckpointStore(f.path);
  const final = { ...resumed.state, completed: ['page-one', 'page-two'], queue: [] };
  await resumed.save(final);
  assert.deepEqual(await readCheckpoint(f.path), final);
  assert.equal((await readCheckpoint(f.path)).archive.comments.length, 1001);
});

test('a failed snapshot replacement leaves every acknowledged page recoverable in the journal', async t => {
  const f = await fixture(t); let failSnapshot = false;
  const store = await openCheckpointStore(f.path, { write: async (path, text) => {
    if (path === f.path && failSnapshot) throw Object.assign(new Error('STRUCTURAL SNAPSHOT FAILURE'), { code: 'ENOSPC' });
    await writeAtomic(path, text);
  } });
  await store.save(store.state); const snapshot = await readFile(f.path, 'utf8');
  failSnapshot = true;
  await assert.rejects(store.save(f.next, { compact: true }), { code: 'ENOSPC' });
  assert.equal(await readFile(f.path, 'utf8'), snapshot);
  assert.deepEqual(await readCheckpoint(f.path), f.next);
});

test('a partial disk write does not acknowledge the page or allow appending after the failed record', async t => {
  const f = await fixture(t);
  const store = await openCheckpointStore(f.path, { openFile: async (...args) => {
    const handle = await open(...args);
    return { writeFile: async text => { await handle.writeFile(text.slice(0, 20)); throw Object.assign(new Error('STRUCTURAL DISK FAILURE'), { code: 'ENOSPC' }); },
      sync: () => assert.fail('a partial write cannot be acknowledged'), close: () => handle.close() };
  } });
  await store.save(store.state);
  await assert.rejects(store.save(f.next), { code: 'ENOSPC' });
  assert.deepEqual(store.state, f.state);
  assert.deepEqual(await readCheckpoint(f.path), f.state);
  await assert.rejects(store.save(f.next), /停止后续写入/);
});

test('record replacements retain earlier versions, array truncation and deleted optional fields across replay', async t => {
  const f = await fixture(t), store = await openCheckpointStore(f.path);
  await store.save(store.state);
  const old = store.state;
  const changed = { ...old, extra: { values: [1, 2, 3], obsolete: true }, archive: { ...old.archive,
    comments: old.archive.comments.map((comment, i) => i ? comment : { ...comment, text: 'STRUCTURAL NEW VERSION', versions: [...comment.versions, { text: 'STRUCTURAL NEW VERSION' }] }),
  } };
  await store.save(changed);
  const final = { ...changed, extra: { values: [1] } };
  await store.save(final);
  assert.deepEqual(await readCheckpoint(f.path), final);
  assert.equal(old.archive.comments[0].versions.length, 1);
});

test('a legacy activity crawl resumes from a committed journal without re-requesting successful pages', async t => {
  const f = await fixture(t), owner = { id: 'structural-owner', url_token: 'owner' };
  const page = data => ({ data, paging: { is_end: true } });
  const data = new Map([[memberUrl('owner'), owner], [activitiesUrl('owner'), page([{ id: '100', actor: owner, verb: 'SOURCE',
    target: { id: '20', type: 'answer', author: owner, content: '', comment_count: 1 } }])],
    [rootCommentsUrl('answer', '20'), page([{ id: '30', content: '', child_comment_count: 0 }])]]);
  const calls = [], transport = { request: async url => { calls.push(url); assert.ok(data.has(url)); return data.get(url); } };
  const legacy = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport, maxRequests: 1 });
  await writeFile(f.path, JSON.stringify(legacy));
  const store = await openCheckpointStore(f.path); await store.save(store.state);
  const first = await crawlActivity(store.state, { transport, maxRequests: 1, onCheckpoint: next => store.save(next) });
  assert.equal(first.queue[0].kind, 'root-comments');
  const recovered = (await openCheckpointStore(f.path)).state;
  assert.deepEqual(recovered, first);
  const done = await crawlActivity(recovered, { transport });
  assert.equal(done.result, 'complete'); assert.equal(done.archive.comments.length, 1);
  assert.deepEqual(calls, [memberUrl('owner'), activitiesUrl('owner'), rootCommentsUrl('answer', '20')]);
});

test('periodic compaction flushes the snapshot and clears only journal entries already included', async t => {
  const f = await fixture(t), store = await openCheckpointStore(f.path, { compactEvery: 2 });
  await store.save(store.state);
  await store.save({ ...store.state, status: 'running' });
  assert.ok((await readFile(f.log)).length);
  const final = { ...store.state, status: 'paused' };
  await store.save(final);
  assert.equal(await readFile(f.log, 'utf8'), '');
  assert.deepEqual(await readCheckpoint(f.path), final);
});
