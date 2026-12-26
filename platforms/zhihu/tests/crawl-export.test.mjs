import test from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createArchive, mergeCapture } from '../src/archive.mjs';
import { createOverrides, applyRelation, materializeRelations } from '../src/relations.mjs';
import { loadViewAdapter, prepareCrawlView, writeCrawlExports } from '../src/crawl-export.mjs';

const adapter = await loadViewAdapter();
const at = '2026-11-01T00:00:00.000Z', later = '2026-11-01T01:00:00.000Z';
const owner = { id: 'fixture-owner', name: '', url: 'https://www.zhihu.com/people/fixture' };
function fixture() {
  return mergeCapture(createArchive({ owner, capturedAt: at }), { capturedAt: at,
    items: [{ id: '20', type: 'article', text: '', author: owner, completeness: { body: 'complete', comments: 'complete' } }],
    comments: ['30', '31'].map(id => ({ id, sourceId: id, identity: 'source', threadId: 'article:20', rootCommentId: id, text: '', author: owner, completeness: { body: 'complete' } })),
  });
}
function localReply(archive, id = 'fixture-operation') {
  const data = adapter.prepareZhihuForViewing(archive), messageId = `zhihu:added:${id}:0`;
  const source = 'zhihu:comment:article%3A20:31', target = 'zhihu:comment:article%3A20:30';
  data.zhihu.localOperations.operations.push({ id, type: 'REPLY', createdAt: later, sourceMessageIds: [source], targetRelationIds: [messageId], note: '', mode: 'create', createdMessageIds: [messageId], memberMessageIds: [target], currentClassificationId: null });
  data.zhihu.localOperations.messages.push({ id: messageId, operationId: id, kind: 'relation', relationType: 'REPLY', createdAt: later, sourceMessageId: source, targetMessageIds: [target], content: '' });
  return adapter.prepareZhihuForViewing(data);
}

test('the shipped adapter runs without frontend files, browser globals or package resolution', async () => {
  const source = await readFile(new URL('../lib/gonglun-view-adapter.mjs', import.meta.url), 'utf8');
  const isolated = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const original = fixture();
  const output = JSON.parse(isolated.serializeZhihuViewingData(isolated.prepareZhihuForViewing(original)));
  assert.equal(output.format, 'gonglun-view-3');
  assert.deepEqual(output.zhihu.archive, original);
});

test('automatic export preserves native local operations and legacy manual revisions when works are added', () => {
  const original = fixture();
  const reviewed = materializeRelations(original, applyRelation(original, createOverrides(), { threadId: 'article:20', commentId: '31', parentCommentIds: ['30'] }, later));
  const gonglun = localReply(original);
  const next = mergeCapture(original, { capturedAt: later, items: [{ id: '21', type: 'article', text: '', author: owner }], comments: [] });
  const result = prepareCrawlView(next, { reviewed, gonglun }, adapter);
  assert.notEqual(adapter.prepareZhihuForViewing(original).zhihu.archiveId, result.zhihu.archiveId, 'adding a work changes the viewer grouping key');
  assert.deepEqual(result.zhihu.archive, next);
  assert.deepEqual(result.zhihu.overrides.revisions, reviewed.overrides.revisions);
  assert.deepEqual(result.zhihu.localOperations, gonglun.zhihu.localOperations);
  assert.equal(result.messages.filter(value => value.id.startsWith('zhihu:added:')).length, 1);
});

test('divergent edit histories fail without picking an arbitrary branch', () => {
  const original = fixture(), one = localReply(original, 'branch-one'), two = localReply(original, 'branch-two');
  assert.throws(() => prepareCrawlView(original, { reviewed: one, gonglun: two }, adapter), /分叉/);
  const a = applyRelation(original, createOverrides(), { threadId: 'article:20', commentId: '31', parentCommentIds: ['30'], note: 'BRANCH ONE' }, later);
  const b = applyRelation(original, createOverrides(), { threadId: 'article:20', commentId: '31', parentCommentIds: [], note: 'BRANCH TWO' }, later);
  assert.throws(() => prepareCrawlView(original, { reviewed: materializeRelations(original, a), overrides: b }, adapter), /分叉/);
});

test('another account or checkpoint missing previously saved records cannot overwrite the viewer', () => {
  const original = fixture(), gonglun = adapter.prepareZhihuForViewing(original);
  const foreign = structuredClone(original); foreign.owner.id = 'other-owner';
  assert.throws(() => prepareCrawlView(foreign, { gonglun }, adapter), /另一份/);
  const truncated = structuredClone(original); truncated.comments = truncated.comments.slice(0, 1);
  assert.throws(() => prepareCrawlView(truncated, { gonglun }, adapter), /缺少.*原始记录/);
});

test('same record IDs cannot conceal source history rollback from an older checkpoint', async () => {
  const old = fixture();
  const fresh = mergeCapture(old, { capturedAt: later, items: [{ ...old.items[0], text: 'NEW STRUCTURAL SOURCE' }], comments: [] });
  const gonglun = adapter.prepareZhihuForViewing(fresh), writes = [];
  assert.throws(() => prepareCrawlView(old, { gonglun }, adapter), /历史版本/);
  await assert.rejects(writeCrawlExports('fixture-output', old, { adapter,
    readJSON: async path => basename(path) === 'archive.json' ? fresh : null,
    writeJSON: async (...args) => writes.push(args), writeAtomic: async (...args) => writes.push(args),
  }), /历史版本/);
  assert.deepEqual(writes, [], 'neither archive.json nor native view may lose evidence');
  assert.deepEqual(prepareCrawlView(fresh, { gonglun: adapter.prepareZhihuForViewing(old) }, adapter).zhihu.archive, fresh);
});

test('derived output generation writes native Gonglun automatically and never replaces edit sources or checkpoint', async () => {
  const original = fixture(), gonglun = localReply(original);
  const files = new Map([['gonglun.json', gonglun], ['reviewed.json', materializeRelations(original, createOverrides())], ['checkpoint.json', { archive: original }]]);
  const writes = [];
  await writeCrawlExports('fixture-output', original, { adapter,
    readJSON: async (path, fallback) => files.get(basename(path)) || fallback,
    writeJSON: async (path, value) => writes.push([basename(path), JSON.stringify(value)]),
    writeAtomic: async (path, value) => writes.push([basename(path), value]),
  });
  assert.deepEqual(writes.map(([name]) => name), ['archive.json', 'archive.md', 'missing-content.json', 'gonglun.json']);
  const saved = JSON.parse(writes.at(-1)[1]);
  assert.equal(saved.format, 'gonglun-view-3');
  assert.equal(saved.zhihu, undefined);
  assert.deepEqual(saved.messages.map(message => message.parts), gonglun.messages.map(message => message.parts));
  assert.equal(files.get('checkpoint.json').archive, original);
});

test('invalid edit files are detected before any derived export is overwritten', async () => {
  const writes = [];
  await assert.rejects(writeCrawlExports('fixture-output', fixture(), { adapter,
    readJSON: async path => basename(path) === 'reviewed.json' ? { format: 'invalid' } : null,
    writeJSON: async (...args) => writes.push(args), writeAtomic: async (...args) => writes.push(args),
  }));
  assert.deepEqual(writes, []);
});

function activityArchive(scope = 'activities') {
  const archive = fixture();
  const event = { id: `${scope}:100`, sourceId: '100', identity: 'source', kind: scope === 'collections' ? 'collection-item' : 'activity',
    actor: owner, verb: 'UNKNOWN_STRUCTURAL_VERB', actionText: null, type: 'feed',
    target: { type: 'article', id: '20', url: 'https://zhuanlan.zhihu.com/p/20', author: owner },
    folderId: null, createdAt: null, createdAtText: null, sourceUrl: owner.url, capturedAt: at };
  archive.activitySource = { version: 1, scope, events: [{ ...event, firstCapturedAt: at, lastCapturedAt: at, versions: [structuredClone(event)] }], folders: [],
    coverage: { scope, status: 'complete', pagesComplete: true, allHistoryComplete: false, reason: 'STRUCTURAL COVERAGE' }, unparsedRecords: [] };
  return archive;
}

test('owned, collection and activity evidence cannot silently replace one another', () => {
  const activity = activityArchive(), collection = activityArchive('collections'), owned = fixture();
  assert.throws(() => prepareCrawlView(activity, { gonglun: adapter.prepareZhihuForViewing(owned) }, adapter), /不同资料范围/);
  assert.throws(() => prepareCrawlView(collection, { gonglun: adapter.prepareZhihuForViewing(activity) }, adapter), /不同资料范围/);
});

test('incremental source updates must retain event identities, raw observations and unparsed evidence', () => {
  const old = activityArchive(), next = structuredClone(old);
  const record = next.activitySource.events[0];
  const updated = { ...record.versions[0], actionText: 'NEW STRUCTURAL OBSERVATION', capturedAt: later };
  Object.assign(record, updated, { lastCapturedAt: later }); record.versions.push(updated);
  next.activitySource.unparsedRecords.push({ source: { id: 'unknown' }, issue: { code: 'STRUCTURAL UNSUPPORTED' } });
  const original = adapter.prepareZhihuForViewing(old);
  const result = prepareCrawlView(next, { gonglun: original }, adapter);
  assert.deepEqual(result.zhihu.archive.activitySource, next.activitySource);
  assert.throws(() => prepareCrawlView(old, { gonglun: adapter.prepareZhihuForViewing(next) }, adapter), /来源或观察历史/);
  const missing = structuredClone(next); missing.activitySource.events = [];
  assert.throws(() => prepareCrawlView(missing, { gonglun: original }, adapter), /来源或观察历史/);
  const noUnparsed = structuredClone(next); noUnparsed.activitySource.unparsedRecords = [];
  assert.throws(() => prepareCrawlView(noUnparsed, { gonglun: result }, adapter), /未转换/);
});
