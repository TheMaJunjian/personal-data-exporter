import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { distributionEntries } from '../scripts/build-distribution.mjs';
import { createArchive, mergeCapture } from '../src/archive.mjs';
import { prepareZhihuForViewing, serializeZhihuViewingData } from '../lib/gonglun-view-adapter.mjs';

const run = promisify(execFile), root = fileURLToPath(new URL('../', import.meta.url));
const temporaryRoot = join(root, 'data', 'test-tmp');
const hash = value => createHash('sha256').update(value).digest('hex');
async function isolated(t) {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'adapter-build-'));
  t.after(async () => {
    const checked = relative(resolve(temporaryRoot), resolve(directory));
    assert.ok(checked && !isAbsolute(checked) && checked !== '..' && !checked.startsWith(`..${sep}`));
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  for (const entry of await distributionEntries()) {
    const path = join(directory, entry.name);
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, entry.data);
  }
  return directory;
}

test('a standalone distribution rebuilds its adapter from a pinned snapshot without Gonglun sources or dependencies', async t => {
  const directory = await isolated(t);
  await assert.rejects(stat(join(directory, 'node_modules')), { code: 'ENOENT' });
  await assert.rejects(stat(join(directory, 'frontend')), { code: 'ENOENT' });
  const manifest = JSON.parse(await readFile(join(directory, 'adapters/gonglun/manifest.json'), 'utf8'));
  const snapshot = await readFile(join(directory, 'adapters/gonglun/view-adapter.snapshot.mjs'));
  assert.equal(hash(snapshot), manifest.snapshotSha256);
  const output = join(directory, 'lib/gonglun-view-adapter.mjs');
  await writeFile(output, '// STRUCTURAL BUILD SENTINEL');
  const result = await run(process.execPath, ['scripts/build-view-adapter.mjs'], { cwd: directory });
  assert.match(result.stdout, /固定快照/); assert.deepEqual(await readFile(output), snapshot);
});

test('an altered snapshot is rejected before the installed adapter can be overwritten', async t => {
  const directory = await isolated(t), snapshot = join(directory, 'adapters/gonglun/view-adapter.snapshot.mjs');
  const original = await readFile(join(directory, 'lib/gonglun-view-adapter.mjs'));
  await writeFile(snapshot, `${await readFile(snapshot, 'utf8')}\n// STRUCTURAL ALTERATION\n`);
  await assert.rejects(run(process.execPath, ['scripts/build-view-adapter.mjs'], { cwd: directory }), error => {
    assert.match(error.stderr, /指纹不匹配/); return true;
  });
  assert.deepEqual(await readFile(join(directory, 'lib/gonglun-view-adapter.mjs')), original);
});

test('standalone file QA checks native evidence and roundtrip without silently claiming workbench checks', async t => {
  const directory = await isolated(t);
  // Technical empty-body protocol fixture; never exported as real discussion data.
  const owner = { id: 'structural-owner', name: '', url: 'https://www.zhihu.com/people/structural-owner' };
  const archive = mergeCapture(createArchive({ owner }), { capturedAt: '2026-11-01T00:00:00.000Z',
    items: [{ id: '20', type: 'article', author: owner, text: '', completeness: { body: 'complete', comments: 'complete', reportedCount: 1 } }],
    comments: [{ id: '30', sourceId: '30', identity: 'source', threadId: 'article:20', author: owner, text: '',
      parentCommentId: null, rootCommentId: '30', completeness: { body: 'complete' } }],
  });
  const native = JSON.parse(serializeZhihuViewingData(prepareZhihuForViewing(archive)));
  const path = join(directory, 'structural-view.json'); await writeFile(path, JSON.stringify(native));
  const result = await run(process.execPath, ['scripts/qa-view-file.mjs', path], { cwd: directory });
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true); assert.equal(report.validationMode, 'bundled-adapter');
  assert.equal(report.checks.roundtripOriginalEvidence, true); assert.equal(report.counts.items, 1); assert.equal(report.counts.comments, 1);
  assert.equal(report.checks.uniqueMessageIds, true); assert.equal(report.checks.originalRecordsHaveOneTypeBranch, true);
  assert.equal(report.counts.edges, null); assert.ok(report.notRun.includes('nativeContainerEffect'));
  assert.equal(report.checks.inactiveConnectionsHidden, undefined);
  const organized = prepareZhihuForViewing(archive), operationId = 'structural-organization', groupId = `zhihu:added:${operationId}:0`;
  const memberId = 'zhihu:comment:article%3A20:30', at = '2026-11-01T01:00:00.000Z';
  organized.zhihu.localOperations.operations.push({ id: operationId, type: 'CLASSIFY', createdAt: at, sourceMessageIds: [],
    targetRelationIds: [groupId], note: '', mode: 'create', currentClassificationId: 'zhihu:type:article',
    createdMessageIds: [groupId], memberMessageIds: [memberId] });
  organized.zhihu.localOperations.messages.push({ id: groupId, operationId, createdAt: at, kind: 'relation', relationType: 'CLASSIFY',
    sourceMessageId: null, targetMessageIds: [memberId], content: 'STRUCTURAL GROUP', title: 'STRUCTURAL GROUP' });
  const edited = prepareZhihuForViewing(organized);
  assert.equal(edited.zhihu.membershipParents[memberId], groupId);
  await writeFile(path, serializeZhihuViewingData(edited));
  const organizedResult = JSON.parse((await run(process.execPath, ['scripts/qa-view-file.mjs', path], { cwd: directory })).stdout);
  assert.equal(organizedResult.ok, true); assert.equal(organizedResult.checks.originalRecordsHaveOneTypeBranch, true);
  assert.equal(organizedResult.checks.roundtripLocalHistory, true);
  native.messages.find(message => message.id.startsWith('zhihu:item:')).content = 'STRUCTURAL TAMPERING';
  await writeFile(path, JSON.stringify(native));
  await assert.rejects(run(process.execPath, ['scripts/qa-view-file.mjs', path], { cwd: directory }), error => {
    assert.equal(JSON.parse(error.stdout).ok, false); assert.ok(JSON.parse(error.stdout).errors.includes('savedMessageProjectionMatches')); return true;
  });
});
