import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditCrawl } from '../src/audit.mjs';
import { createCrawlState, crawl } from '../src/crawler.mjs';
import { memberUrl, collectionUrl, rootCommentsUrl, childCommentsUrl } from '../src/api.mjs';
import { loadViewAdapter } from '../src/crawl-export.mjs';
import { compactZhihuView } from '../src/gonglun-compact.mjs';

// Empty-body protocol fixtures only. No synthetic discussion is presented as source material.
const adapter = await loadViewAdapter();
const token = 'structural-owner';
const owner = { id: 'structural-owner-id', name: '', url_token: token };
const page = data => ({ data, paging: { is_end: true } });
const rawComment = (id, fields = {}) => ({ id, content: '', author: owner, child_comment_count: 0, ...fields });
async function fixture() {
  const responses = new Map([
    [memberUrl(token), { ...owner, answer_count: 1, articles_count: 0, pins_count: 0 }],
    [collectionUrl(token, 'answer'), page([{ id: '20', type: 'answer', author: owner, content: '', comment_count: 3, question: { id: '10', title: '', detail: '' } }])],
    [collectionUrl(token, 'article'), page([])], [collectionUrl(token, 'pin'), page([])],
    [rootCommentsUrl('answer', '20'), page([rawComment('101', { child_comment_count: 2 })])],
    [childCommentsUrl('101'), page([rawComment('201', { reply_comment_id: '101', reply_root_comment_id: '101' }), rawComment('202', { reply_comment_id: '201', reply_root_comment_id: '101' })])],
  ]);
  const checkpoint = await crawl(createCrawlState({ token }), { transport: { request: async url => { assert.ok(responses.has(url)); return structuredClone(responses.get(url)); } } });
  assert.equal(checkpoint.result, 'complete');
  return checkpoint;
}
const nativeFile = state => JSON.parse(adapter.serializeZhihuViewingData(adapter.prepareZhihuForViewing(state.archive)));
const codes = report => report.findings.map(value => value.code);

test('compact exports can be audited against the separate checkpoint without an embedded archive', async () => {
  const checkpoint = await fixture(), native = compactZhihuView(nativeFile(checkpoint));
  const report = await auditCrawl({ checkpoint, native });
  assert.equal(report.nativeComplete, true, JSON.stringify(report.findings));
  assert.equal(report.accountComplete, true);
  assert.equal(report.native.localOperations, null);
  const item = native.messages.find(message => message.id.startsWith('zhihu:item:'));
  item.parts.find(part => part.type === 'text').text = 'STRUCTURAL TAMPERING';
  assert.equal((await auditCrawl({ checkpoint, native })).nativeComplete, false);
});

test('a fully captured account passes independent counts, scopes, reply paths and native preservation checks', async () => {
  const checkpoint = await fixture(), native = nativeFile(checkpoint), before = JSON.stringify({ checkpoint, native });
  const report = await auditCrawl({ checkpoint, native }, { auditedAt: '2026-11-01T00:00:00.000Z' });
  assert.equal(report.accountComplete, true, JSON.stringify(report.findings));
  assert.equal(report.sourceComplete, true);
  assert.equal(report.nativeComplete, true);
  assert.equal(report.native.sourceMessages, 5, 'generated type categories must never increase the count of original source records');
  assert.equal(report.native.generatedCategories, Object.values(native.zhihu.byMessageId).filter(value => value.kind === 'type-category').length);
  assert.equal(report.relationships.maxDepth, 2);
  assert.equal(report.relationships.roots, 1);
  assert.equal(report.relationships.replies, 2);
  assert.equal(report.perType.find(value => value.type === 'answer').currentUnique, 1);
  assert.equal(report.threads[0].currentUniqueComments, 3);
  assert.equal(JSON.stringify({ checkpoint, native }), before);
  assert.match(report.archiveSha256, /^[a-f0-9]{64}$/);
});

async function incrementalFixture({ omitWork = false, refresh = false } = {}) {
  const baseline = await fixture(), calls = [];
  const source = { id: '20', type: 'answer', author: owner, content: refresh ? 'STRUCTURAL CHANGE' : '', comment_count: 3,
    question: { id: '10', title: '', detail: '' } };
  const responses = new Map([
    [memberUrl(token), { ...owner, answer_count: omitWork ? 0 : 1, articles_count: 0, pins_count: 0 }],
    [collectionUrl(token, 'answer'), page(omitWork ? [] : [source])],
    [collectionUrl(token, 'article'), page([])], [collectionUrl(token, 'pin'), page([])],
    [rootCommentsUrl('answer', '20'), page([rawComment('101', { child_comment_count: 2 })])],
    [childCommentsUrl('101'), page([rawComment('201', { reply_comment_id: '101', reply_root_comment_id: '101' }), rawComment('202', { reply_comment_id: '201', reply_root_comment_id: '101' })])],
  ]);
  const checkpoint = await crawl(createCrawlState({ token, incrementalFrom: baseline }), { transport: { request: async url => {
    calls.push(url); assert.ok(responses.has(url), url); return structuredClone(responses.get(url));
  } } });
  return { checkpoint, baseline, calls };
}

test('incremental audit accepts verified reuse while explicitly withholding fresh-account verification', async () => {
  const { checkpoint, baseline, calls } = await incrementalFixture();
  const report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint), previousNative: nativeFile(baseline) });
  assert.equal(report.incrementalComplete, true, JSON.stringify(report.findings));
  assert.equal(report.status, 'complete'); assert.equal(report.nativeComplete, true);
  assert.equal(report.sourceComplete, false); assert.equal(report.accountComplete, false);
  assert.equal(report.sync.reusedThreads, 1); assert.equal(report.sync.reusedComments, 3);
  assert.equal(report.sync.freshCommentVerification, false); assert.equal(report.threads[0].evidence, 'reused');
  assert.equal(report.threads[0].commentsVerifiedAt, baseline.threads['answer:20'].commentsVerifiedAt);
  assert.equal(calls.some(url => url.includes('/comment_v5/')), false);
  assert.ok(codes(report).includes('historical-comment-reuse'));
  assert.equal(codes(report).includes('complete-claim-not-verified'), false);
});

test('incremental audit rejects forged reuse evidence independently from the crawler success flag', async () => {
  for (const change of [
    state => { state.sync.reusedThreadIds = []; },
    state => { state.threads['answer:20'].reusedFrom.commentsVerifiedAt = '2026-11-02T00:00:00.000Z'; },
    state => { state.incrementalBaseline.threads['answer:20'].item.text = 'CHANGED BASELINE'; },
    state => { state.threads['answer:20'].commentRelations['202'].parentCommentId = '999'; },
  ]) {
    const { checkpoint } = await incrementalFixture(); change(checkpoint);
    const report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint) });
    assert.equal(report.incrementalComplete, false); assert.equal(report.accountComplete, false);
    assert.ok(codes(report).includes('complete-claim-not-verified'));
  }
});

test('incremental audit preserves unlisted source history without treating it as current missing pagination', async () => {
  const { checkpoint } = await incrementalFixture({ omitWork: true });
  const report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint) });
  assert.equal(report.incrementalComplete, true, JSON.stringify(report.findings));
  assert.equal(report.sync.retainedUnlistedThreads, 1);
  assert.equal(report.threads[0].evidence, 'historical'); assert.equal(report.threads[0].currentUniqueComments, null);
  assert.equal(report.relationships.comments, 0); assert.equal(report.counts.comments, 3);
  assert.equal(codes(report).includes('thread-progress-unavailable'), false);
  assert.equal(report.native.sourceMessages, 5);
});

test('incremental changed works that refetch all comments can independently satisfy fresh verification', async () => {
  const { checkpoint, calls } = await incrementalFixture({ refresh: true });
  const report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint) });
  assert.equal(report.incrementalComplete, true, JSON.stringify(report.findings));
  assert.equal(report.sourceComplete, true); assert.equal(report.accountComplete, true);
  assert.equal(report.sync.reusedThreads, 0); assert.equal(report.sync.refreshedThreads, 1);
  assert.equal(report.threads[0].evidence, 'fetched'); assert.ok(calls.includes(childCommentsUrl('101')));
});

test('matching comment counts cannot hide a parent cycle, dangling parent or wrong root path', async () => {
  for (const [change, expected] of [
    [state => { state.threads['answer:20'].commentRelations['201'].parentCommentId = '202'; }, 'parent-cycle'],
    [state => { state.threads['answer:20'].commentRelations['202'].parentCommentId = '999'; }, 'dangling-parent'],
    [state => { state.threads['answer:20'].commentRelations['202'].rootCommentId = '201'; }, 'root-path-mismatch'],
  ]) {
    const checkpoint = await fixture(); change(checkpoint);
    const report = await auditCrawl({ checkpoint });
    assert.equal(report.sourceComplete, false);
    assert.ok(codes(report).includes(expected), expected);
    assert.equal(report.threads[0].countMatches, true);
  }
});

test('current collection counts are checked independently from retained historical records and claimed complete flags', async () => {
  const checkpoint = await fixture();
  checkpoint.owner.counts.answer = 2;
  const report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint) });
  assert.equal(report.accountComplete, false);
  assert.ok(codes(report).includes('owner-count-mismatch'));
  assert.equal(report.perType[0].archivedCountMatches, false);
  checkpoint.owner.counts.answer = 1;
  checkpoint.collections.answer.ids = ['999'];
  const missing = await auditCrawl({ checkpoint });
  assert.ok(codes(missing).includes('listed-item-not-archived'));
  assert.ok(codes(missing).includes('listed-item-thread-missing'));
});

test('unfinished or inconsistent child scopes never pass because total comments happen to match', async () => {
  const checkpoint = await fixture();
  checkpoint.threads['answer:20'].children['101'].isEnd = false;
  let report = await auditCrawl({ checkpoint });
  assert.ok(codes(report).includes('child-pagination-incomplete'));
  checkpoint.threads['answer:20'].children['101'].isEnd = true;
  checkpoint.threads['answer:20'].children['101'].expected = 3;
  report = await auditCrawl({ checkpoint });
  assert.ok(codes(report).includes('child-count-mismatch'));
  checkpoint.threads['answer:20'].children['101'].ids = ['101', '201'];
  report = await auditCrawl({ checkpoint });
  assert.ok(codes(report).includes('comment-in-multiple-scopes'));
  assert.ok(codes(report).includes('comment-without-pagination-scope'));
});

test('ended pages with count conflicts are reported as validation conflicts rather than unfinished pagination', async () => {
  const checkpoint = await fixture();
  checkpoint.result = 'partial';
  checkpoint.owner.counts.answer = 2;
  checkpoint.collections.answer.status = 'partial';
  checkpoint.threads['answer:20'].children['101'].status = 'partial';
  checkpoint.threads['answer:20'].children['101'].expected = 3;
  const report = await auditCrawl({ checkpoint });
  assert.ok(codes(report).includes('collection-validation-incomplete'));
  assert.ok(codes(report).includes('child-validation-incomplete'));
  assert.ok(codes(report).includes('child-count-mismatch'));
  assert.equal(codes(report).includes('collection-not-ended'), false);
  assert.equal(codes(report).includes('child-pagination-incomplete'), false);
  assert.equal(report.threads[0].allChildrenEnded, true);
  assert.equal(report.threads[0].allChildrenValidated, false);
});

test('partial and legacy unknown content remain actionable while historical resolved issues alone do not block', async () => {
  const checkpoint = await fixture();
  checkpoint.archive.issues.push({ code: 'historical-request-failed', message: 'STRUCTURAL ISSUE' });
  let report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint) });
  assert.equal(report.accountComplete, true, JSON.stringify(report.findings));
  delete checkpoint.archive.comments[0].completeness;
  checkpoint.archive.questions[0].completeness.body = 'partial';
  checkpoint.unparsedRecords.push({ task: 'STRUCTURAL', source: { content: 'PRIVATE TEXT NOT FOR REPORT' } });
  report = await auditCrawl({ checkpoint });
  assert.ok(codes(report).includes('comment-body-incomplete'));
  assert.ok(codes(report).includes('question-field-incomplete'));
  assert.ok(codes(report).includes('unparsed-records'));
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE TEXT/);
});

test('native audit detects omitted content and reply messages even when the attached archive is unchanged', async () => {
  const checkpoint = await fixture(), original = nativeFile(checkpoint);
  for (const kind of ['item', 'comment', 'reply']) {
    const native = structuredClone(original);
    const messageId = Object.keys(native.zhihu.byMessageId).find(id => native.zhihu.byMessageId[id].kind === kind);
    native.messages = native.messages.filter(message => message.id !== messageId);
    const report = await auditCrawl({ checkpoint, native });
    assert.equal(report.sourceComplete, true);
    assert.equal(report.nativeComplete, false);
    assert.ok(report.findings.some(value => value.code === 'native-message-missing' && value.messageId === messageId));
  }
  const changed = structuredClone(original);
  changed.messages[0].content = 'CHANGED STRUCTURAL BODY';
  assert.ok(codes(await auditCrawl({ checkpoint, native: changed })).includes('native-message-projection-mismatch'));
});

test('current native files must retain separate manual adjustment history from the disk log', async () => {
  const checkpoint = await fixture(), native = nativeFile(checkpoint);
  const overrides = structuredClone(native.zhihu.overrides);
  overrides.revisions.push({ id: 'technical-missing-revision', action: 'reset', threadId: 'answer:20', commentId: '201', createdAt: '2026-11-01T01:00:00.000Z' });
  const report = await auditCrawl({ checkpoint, native, overrides });
  assert.ok(codes(report).includes('native-override-history-not-preserved'));
  assert.equal(report.nativeComplete, false);
});

test('local corrections retain independent author, time, base fingerprint and operation history on export', async () => {
  const checkpoint = await fixture(), base = adapter.prepareZhihuForViewing(checkpoint.archive);
  const operationId = 'structural-correction', messageId = `zhihu:added:${operationId}:0`, target = 'zhihu:comment:answer%3A20:201';
  const createdAt = '2026-11-01T01:00:00.000Z';
  base.zhihu.localOperations.operations.push({ id: operationId, type: 'CORRECT', mode: 'create', createdAt,
    sourceMessageIds: [], targetRelationIds: [messageId], note: '', currentClassificationId: null, createdMessageIds: [messageId], memberMessageIds: [target] });
  base.zhihu.localOperations.messages.push({ id: messageId, operationId, createdAt, kind: 'relation', relationType: 'CORRECT', sourceMessageId: null,
    targetMessageIds: [target], content: 'STRUCTURAL CORRECTION', authorId: 'zhihu:local-editor', author: '本地整理者',
    correction: { field: 'body', targetMessageId: target, baseContent: '', baseStatus: 'complete', baseFingerprint: 'fnv1a64:6f3ede74d98abcab' } });
  const native = JSON.parse(adapter.serializeZhihuViewingData(base));
  let report = await auditCrawl({ checkpoint, native, previousNative: native });
  assert.equal(report.accountComplete, true, JSON.stringify(report.findings));
  assert.equal(report.native.corrections, 1);
  assert.equal(report.native.localOperations, 1);
  assert.equal(native.zhihu.archive.comments.find(value => value.sourceId === '201').text, '');
  report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint), previousNative: native });
  assert.equal(report.nativeComplete, false);
  assert.ok(codes(report).includes('native-local-history-not-preserved'));
});

test('historical parent records cannot stand in for a missing comment in the current crawl', async () => {
  const checkpoint = await fixture();
  checkpoint.threads['answer:20'].commentIds = ['101', '202'];
  checkpoint.threads['answer:20'].children['101'].ids = ['202'];
  checkpoint.threads['answer:20'].children['101'].expected = 1;
  checkpoint.threads['answer:20'].reportedCount = 2;
  const report = await auditCrawl({ checkpoint });
  assert.equal(report.threads[0].countMatches, true);
  assert.ok(codes(report).includes('current-parent-not-captured'));
  assert.equal(report.sourceComplete, false);
});

test('a retained old parent cannot conceal an unknown current parent in new or legacy checkpoints', async () => {
  const checkpoint = await fixture();
  checkpoint.threads['answer:20'].commentRelations['201'].parentCommentId = null;
  let report = await auditCrawl({ checkpoint });
  assert.ok(report.findings.some(value => value.code === 'unknown-parent' && value.commentId === '201'));
  assert.equal(checkpoint.archive.comments.find(value => value.sourceId === '201').parentCommentId, '101');
  delete checkpoint.threads['answer:20'].commentRelations;
  checkpoint.archive.comments.find(value => value.sourceId === '201').versions.at(-1).parentCommentId = null;
  report = await auditCrawl({ checkpoint });
  assert.ok(report.findings.some(value => value.code === 'unknown-parent' && value.commentId === '201'));
});

test('a selected work or an interrupted complete-looking checkpoint cannot be called a full account backup', async () => {
  const checkpoint = await fixture();
  checkpoint.targets = [{ type: 'answer', id: '20' }];
  let report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint) });
  assert.equal(report.sourceComplete, true);
  assert.equal(report.accountComplete, false);
  assert.equal(report.scope, 'selected-items');
  checkpoint.targets = null;
  checkpoint.status = 'paused'; checkpoint.queue = [{ kind: 'root-comments' }];
  report = await auditCrawl({ checkpoint, native: nativeFile(checkpoint) });
  assert.equal(report.status, 'in-progress');
  assert.equal(report.accountComplete, false);
});

test('audit CLI writes only a derived report and refuses source or unrelated existing file targets', async t => {
  const packageRoot = fileURLToPath(new URL('../', import.meta.url)), temporaryRoot = join(packageRoot, 'data', 'test-tmp');
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'audit-'));
  t.after(async () => {
    const local = relative(resolve(temporaryRoot), resolve(directory));
    assert.ok(local && !isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`));
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  const checkpoint = await fixture(), native = nativeFile(checkpoint);
  const inputs = { 'checkpoint.json': checkpoint, 'archive.json': checkpoint.archive, 'gonglun.json': native, 'existing.json': { keep: true } };
  for (const [name, value] of Object.entries(inputs)) await writeFile(join(directory, name), JSON.stringify(value));
  const run = async output => {
    try { return { code: 0, ...await promisify(execFile)(process.execPath, [join(packageRoot, 'src', 'audit.mjs'), '--dir', directory, '--out', join(directory, output)], { windowsHide: true, timeout: 20000, encoding: 'utf8' }) }; }
    catch (error) { if (!Number.isInteger(error.code)) throw error; return { code: error.code, stdout: error.stdout, stderr: error.stderr }; }
  };
  for (const name of ['checkpoint.json', 'archive.json', 'gonglun.json', 'existing.json']) {
    const result = await run(name);
    assert.equal(result.code, 1, name);
    assert.equal(await readFile(join(directory, name), 'utf8'), JSON.stringify(inputs[name]));
  }
  const result = await run('complete.audit.json');
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(await readFile(join(directory, 'complete.audit.json'), 'utf8')).accountComplete, true);
  for (const [name, value] of Object.entries(inputs)) assert.equal(await readFile(join(directory, name), 'utf8'), JSON.stringify(value));
});
