import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { createArchive, mergeCapture } from '../src/archive.mjs';
import { startReviewServer } from '../src/review-server.mjs';
import { writeJSON, readJSON } from '../src/storage.mjs';
import { materializeRelations } from '../src/relations.mjs';

// Structural fixtures only: intentionally no invented discussion text.
function archiveFixture() {
  return mergeCapture(createArchive({ owner: { id: 'owner', name: '', url: 'https://www.zhihu.com/people/owner' } }), {
    pageUrl: 'https://www.zhihu.com/answer/1', capturedAt: '2026-11-01T00:00:00Z',
    items: [{ id: '1', type: 'answer', text: '', author: { id: 'owner' } }],
    comments: [
      { id: '10', sourceId: '10', identity: 'source', threadId: 'answer:1', text: '', rootCommentId: '10', parentCommentId: null },
      { id: '11', sourceId: '11', identity: 'source', threadId: 'answer:1', text: '', rootCommentId: '10', parentCommentId: null },
    ],
  });
}

function batchArchiveFixture() {
  return mergeCapture(archiveFixture(), {
    pageUrl: 'https://www.zhihu.com/answer/1', capturedAt: '2026-11-01T00:01:00Z', items: [],
    comments: [
      { id: '12', sourceId: '12', identity: 'source', threadId: 'answer:1', text: '', rootCommentId: '12', parentCommentId: null },
      { id: '13', sourceId: '13', identity: 'source', threadId: 'answer:1', text: '', rootCommentId: '10', parentCommentId: null },
    ],
  });
}

async function batchService(t) {
  const base = fileURLToPath(new URL('../data/test-tmp/', import.meta.url));
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'review-batch-'));
  const original = batchArchiveFixture();
  await writeJSON(join(directory, 'archive.json'), original);
  const service = await startReviewServer({ directory, port: 0 });
  t.after(async () => {
    await service.close();
    const contained = relative(resolve(base), resolve(directory));
    assert.ok(contained && !isAbsolute(contained) && contained !== '..' && !contained.startsWith(`..${sep}`));
    await rm(directory, { recursive: true, force: true });
  });
  const { csrfToken } = await fetch(`${service.url}/api/relations`).then(value => value.json());
  const post = (path, body, { token = csrfToken, origin = service.url, padding = '' } = {}) => fetch(`${service.url}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review-Token': token, Origin: origin },
    body: padding + JSON.stringify(body),
  });
  return { directory, original, service, post };
}

test('local review saves a correction separately, survives reload, exports provenance, and can reset', async () => {
  const base = fileURLToPath(new URL('../data/test-tmp/', import.meta.url));
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'review-'));
  const original = archiveFixture();
  await writeJSON(join(directory, 'archive.json'), original);
  let service;
  try {
    service = await startReviewServer({ directory, port: 0 });
    const state = await fetch(`${service.url}/api/relations`).then(value => value.json());
    const row = state.relations.find(value => value.commentId === '11');
    assert.equal(row.needsReview, true);
    const body = { threadId: 'answer:1', commentId: '11', parentCommentId: '10', note: '' };
    const post = (token, origin = service.url, method = 'POST') => fetch(`${service.url}/api/relations`, {
      method, headers: { 'Content-Type': 'application/json', 'X-Review-Token': token, Origin: origin }, body: JSON.stringify(body),
    });
    assert.equal((await post('wrong')).status, 403);
    assert.equal((await post(state.csrfToken, 'https://other.test')).status, 403);
    assert.equal((await post(state.csrfToken)).status, 200);
    assert.deepEqual(await readJSON(join(directory, 'archive.json')), original);
    assert.equal((await readJSON(join(directory, 'overrides.json'))).revisions.length, 1);
    await service.close();
    service = await startReviewServer({ directory, port: 0 });
    const reloaded = await fetch(`${service.url}/api/relations`).then(value => value.json());
    const fixed = reloaded.relations.find(value => value.commentId === '11');
    assert.equal(fixed.effectiveParentCommentId, '10');
    assert.equal(fixed.source, 'manual');
    const download = await fetch(`${service.url}/api/export`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-disposition'), 'attachment; filename="zhihu-reviewed.json"');
    assert.match(download.headers.get('content-type'), /^application\/json/);
    const downloadedText = await download.text();
    assert.match(downloadedText, /^\{\n  "format":/);
    assert.match(downloadedText, /\n    "format":/);
    assert.ok(downloadedText.endsWith('\n'));
    const exported = JSON.parse(downloadedText);
    assert.equal(downloadedText, `${JSON.stringify(exported, null, 2)}\n`);
    assert.deepEqual(exported, materializeRelations(original, await readJSON(join(directory, 'overrides.json'))));
    assert.equal(exported.format, 'gonglun-zhihu-reviewed');
    assert.deepEqual(exported.archive, original);
    assert.equal((await post(reloaded.csrfToken, service.url, 'DELETE')).status, 200);
    const reset = await fetch(`${service.url}/api/relations`).then(value => value.json());
    assert.equal(reset.relations.find(value => value.commentId === '11').source, 'unknown');
    assert.equal((await readJSON(join(directory, 'overrides.json'))).revisions.length, 2);
  } finally {
    await service?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('unknown replies can be set to top level, cycles are rejected, and recapture preserves the edit log', async () => {
  const base = fileURLToPath(new URL('../data/test-tmp/', import.meta.url));
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'review-refresh-'));
  const original = archiveFixture();
  await writeJSON(join(directory, 'archive.json'), original);
  let service;
  try {
    service = await startReviewServer({ directory, port: 0 });
    const state = await fetch(`${service.url}/api/relations`).then(value => value.json());
    const post = body => fetch(`${service.url}/api/relations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review-Token': state.csrfToken, Origin: service.url }, body: JSON.stringify(body),
    });
    // The unknown direct parent still has a proven root, so moving its root below
    // it must fail until the user explicitly moves the unknown reply to top level.
    const cycle = await post({ threadId: 'answer:1', commentId: '10', parentCommentId: '11' });
    assert.equal(cycle.status, 400);
    assert.match((await cycle.json()).error, /循环/);
    assert.equal(await readJSON(join(directory, 'overrides.json'), null), null);
    const detached = await post({ threadId: 'answer:1', commentId: '11', parentCommentId: null });
    assert.equal(detached.status, 200);
    const detachedRow = (await detached.json()).relations.find(value => value.commentId === '11');
    assert.equal(detachedRow.source, 'manual');
    assert.equal(detachedRow.effectiveParentCommentId, null);
    assert.equal(detachedRow.needsReview, false);
    const saved = await readJSON(join(directory, 'overrides.json'));
    const refreshed = mergeCapture(original, {
      method: 'authenticated-api-crawl', pageUrl: 'https://www.zhihu.com/api/v4/comment_v5/answers/1/root_comment', capturedAt: '2026-11-02T00:00:00Z', items: [],
      comments: [{ id: '11', sourceId: '11', identity: 'source', threadId: 'answer:1', text: '', rootCommentId: '10', parentCommentId: '10' }],
    });
    await writeJSON(join(directory, 'checkpoint.json'), { archive: refreshed });
    const exported = await fetch(`${service.url}/api/export`).then(value => value.json());
    const reviewed = exported.relations.find(value => value.commentId === '11');
    assert.equal(reviewed.originalParentCommentId, '10');
    assert.equal(reviewed.effectiveParentCommentId, null);
    assert.equal(reviewed.source, 'manual');
    assert.deepEqual(exported.overrides, saved);
    assert.deepEqual(exported.archive, refreshed);
    assert.deepEqual(await readJSON(join(directory, 'archive.json')), original);
  } finally {
    await service?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('batch sets save all source-target links atomically and undo appends restorations', async t => {
  const { directory, original, service, post } = await batchService(t);
  const input = { threadId: 'answer:1', mode: 'sets', sourceCommentIds: ['11', '13'], targetCommentIds: ['10', '12'], note: '' };
  assert.equal((await post('/api/relations/batch', input, { token: 'wrong' })).status, 403);
  assert.equal((await post('/api/relations/batch', input, { origin: 'https://other.test' })).status, 403);
  assert.equal(await readJSON(join(directory, 'overrides.json'), null), null);
  // Batch inputs can exceed the single-edit 16 KiB limit without changing meaning.
  const response = await post('/api/relations/batch', input, { padding: ' '.repeat(20000) });
  assert.equal(response.status, 200);
  const applied = await response.json();
  assert.equal(typeof applied.batchId, 'string');
  for (const id of ['11', '13']) {
    const row = applied.relations.find(value => value.commentId === id);
    assert.deepEqual(row.effectiveParentCommentIds, ['10', '12']);
    assert.equal(row.source, 'manual');
    assert.equal(row.method, 'manual');
  }
  const saved = await readJSON(join(directory, 'overrides.json'));
  assert.equal(saved.version, 2);
  assert.equal(saved.revisions.length, 2);
  assert.ok(saved.revisions.every(revision => revision.batchId === applied.batchId));
  assert.deepEqual(await readJSON(join(directory, 'archive.json')), original);
  const reviewed = await readJSON(join(directory, 'reviewed.json'));
  assert.deepEqual(reviewed.relations, applied.relations);

  const cyclic = await post('/api/relations/batch', { threadId: 'answer:1', mode: 'sets', sourceCommentIds: ['10'], targetCommentIds: ['11'] });
  assert.equal(cyclic.status, 400);
  assert.match((await cyclic.json()).error, /循环/);
  assert.deepEqual(await readJSON(join(directory, 'overrides.json')), saved);
  assert.deepEqual(await readJSON(join(directory, 'reviewed.json')), reviewed);

  const undoneResponse = await post('/api/relations/undo-batch', { threadId: 'answer:1', batchId: applied.batchId });
  assert.equal(undoneResponse.status, 200);
  const undone = await undoneResponse.json();
  assert.equal(typeof undone.batchId, 'string');
  for (const id of ['11', '13']) assert.equal(undone.relations.find(value => value.commentId === id).source, 'unknown');
  const restoredLog = await readJSON(join(directory, 'overrides.json'));
  assert.equal(restoredLog.revisions.length, 4);
  assert.deepEqual(restoredLog.revisions.slice(0, 2), saved.revisions);
  assert.ok(restoredLog.revisions.slice(2).every(revision => revision.undoOfBatchId === applied.batchId));
  const download = await fetch(`${service.url}/api/export`);
  const text = await download.text();
  const exported = JSON.parse(text);
  assert.equal(text, `${JSON.stringify(exported, null, 2)}\n`);
  assert.deepEqual(exported.archive, original);
  assert.deepEqual(exported.overrides, restoredLog);
});

test('sequence batch fills unknown replies only, keeps manual links, and no-op has null batchId', async t => {
  const { directory, original, post } = await batchService(t);
  const manual = await post('/api/relations', { threadId: 'answer:1', commentId: '13', parentCommentId: '10' });
  assert.equal(manual.status, 200);
  const response = await post('/api/relations/batch', { threadId: 'answer:1', mode: 'sequence' });
  assert.equal(response.status, 200);
  const applied = await response.json();
  assert.equal(typeof applied.batchId, 'string');
  const added = applied.relations.find(value => value.commentId === '11');
  assert.deepEqual(added.effectiveParentCommentIds, ['10']);
  assert.equal(added.method, 'sequence');
  const retained = applied.relations.find(value => value.commentId === '13');
  assert.deepEqual(retained.effectiveParentCommentIds, ['10']);
  assert.equal(retained.method, 'manual');
  assert.equal(applied.relations.find(value => value.commentId === '12').source, 'original');
  const saved = await readJSON(join(directory, 'overrides.json'));
  assert.equal(saved.revisions.length, 2);
  const noOp = await post('/api/relations/batch', { threadId: 'answer:1', mode: 'sequence' });
  assert.equal(noOp.status, 200);
  assert.equal((await noOp.json()).batchId, null);
  assert.deepEqual(await readJSON(join(directory, 'overrides.json')), saved);
  const undo = await post('/api/relations/undo-batch', { threadId: 'answer:1', batchId: applied.batchId });
  assert.equal(undo.status, 200);
  const restored = (await undo.json()).relations;
  assert.equal(restored.find(value => value.commentId === '11').source, 'unknown');
  assert.equal(restored.find(value => value.commentId === '13').source, 'manual');
  assert.deepEqual(await readJSON(join(directory, 'archive.json')), original);
});
