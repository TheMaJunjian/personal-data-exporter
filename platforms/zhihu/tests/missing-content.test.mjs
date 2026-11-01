import test from 'node:test';
import assert from 'node:assert/strict';
import { createArchive, mergeCapture, summarizeArchive } from '../src/archive.mjs';
import { buildMissingContentReport } from '../src/missing-content.mjs';
import { normalizeComment } from '../src/api.mjs';

// Structural fixtures only: no invented discussion corpus is exported.
const first = '2026-11-01T00:00:00.000Z', second = '2026-11-01T00:01:00.000Z';
const question = { id: '9007199254740993999', title: '', text: '', completeness: { title: 'complete', body: 'complete' } };
const item = { id: '20', type: 'answer', question, url: 'https://www.zhihu.com/question/9007199254740993999/answer/20', text: '', completeness: { body: 'complete', comments: 'complete' } };
const comment = { id: '30', sourceId: '30', identity: 'source', threadId: 'answer:20', rootCommentId: '30', text: '', completeness: { body: 'complete' } };
const archive = (extra = {}) => mergeCapture(createArchive({ capturedAt: first }), { capturedAt: first, items: [item], comments: [comment], questions: [question], ...extra });

test('unavailable activity targets remain in the missing checklist without inventing a message body', () => {
  const original = archive();
  original.activitySource = { scope: 'activities', events: [{ id: 'event:missing', sourceId: 'source-event-1', folderId: null,
    target: { type: 'unknown-target', id: '40', url: null }, sourceUrl: 'https://www.zhihu.com/people/fixture' }],
    folders: [], coverage: { pagesComplete: true, allHistoryComplete: false }, unparsedRecords: [{ source: { id: '40' } }] };
  const before = structuredClone(original), report = buildMissingContentReport(original);
  const entry = report.entries.find(value => value.kind === 'source-event');
  assert.equal(entry.sourceId, 'source-event-1'); assert.equal(entry.targetId, '40');
  assert.deepEqual(entry.fields.map(value => [value.field, value.state]), [['target', 'unknown']]);
  assert.equal('text' in entry, false);
  assert.equal(report.sourceContext.unparsedRecords, 1);
  assert.deepEqual(original, before);
});

test('explicit empty complete bodies and titles are not reported as missing', () => {
  const value = buildMissingContentReport(archive());
  assert.equal(value.entries.length, 0);
  assert.equal(value.summary.completeCommentBodies, 1);
  assert.equal(value.counts.unknownFields, 0);
});

test('canonical questions override nested snapshots and checklist keeps exact IDs and target fields', () => {
  const value = buildMissingContentReport(archive({
    questions: [{ ...question, title: '', text: null, completeness: { title: 'partial', body: 'unknown' } }],
    items: [{ ...item, completeness: { body: 'partial', comments: 'unknown', reportedCount: 3 } }],
    comments: [{ ...comment, id: '31', sourceId: '31', parentCommentId: '30', completeness: { body: 'partial' } }],
  }));
  assert.equal(value.entries.filter(entry => entry.kind === 'question').length, 1);
  const q = value.entries.find(entry => entry.kind === 'question');
  assert.equal(q.id, '9007199254740993999');
  assert.deepEqual(q.itemKeys, ['answer:20']);
  assert.deepEqual(q.fields.map(field => [field.field, field.state]), [['title', 'partial'], ['body', 'unknown']]);
  const c = value.entries.find(entry => entry.kind === 'comment');
  assert.equal(c.sourceId, '31');
  assert.equal(c.parentCommentId, '30');
  assert.equal(c.rootCommentId, '30');
  assert.equal(c.threadId, 'answer:20');
  assert.deepEqual(c.fields.map(field => field.field), ['body', 'parentCommentId']);
  assert.deepEqual(c.itemUrls, [item.url]);
  assert.equal(value.counts.partialFields, 3);
  assert.equal(value.counts.unknownFields, 3);
});

test('retained historical full text is visible as provenance and cannot mask latest uncertainty', () => {
  let original = archive({ comments: [{ ...comment, text: 'STRUCTURAL FIXTURE' }] });
  original = mergeCapture(original, { capturedAt: second, items: [], comments: [{ ...comment, text: '', completeness: { body: 'unknown', reason: 'Not returned in structural fixture.' } }], questions: [] });
  assert.equal(original.comments[0].text, 'STRUCTURAL FIXTURE');
  assert.equal(original.comments[0].versions.at(-1).text, '');
  const value = buildMissingContentReport(original).entries.find(entry => entry.kind === 'comment');
  assert.equal(value.fields[0].state, 'unknown');
  assert.equal(value.bodyCapturedAt, first);
  assert.equal(value.retainedFields[0].field, 'text');
  assert.equal('text' in value, false, 'checklist must not manufacture replacement text');
});

test('legacy comments remain unknown without inventing source IDs or mutating the archive', () => {
  const original = archive();
  delete original.comments[0].completeness;
  original.comments[0].identity = 'local'; original.comments[0].sourceId = null;
  const before = structuredClone(original);
  const value = buildMissingContentReport(original);
  assert.equal(value.entries[0].sourceId, null);
  assert.equal(value.entries[0].fields[0].state, 'unknown');
  assert.equal(value.summary.unknownCommentBodies, 1);
  assert.deepEqual(original, before);
});

test('issues-only records remain distinguishable from missing fields and archive issues are preserved', () => {
  const original = archive({ comments: [{ ...comment, issues: [{ code: 'source-note', message: 'STRUCTURAL NOTE' }] }], issues: [{ code: 'fetch-failed', message: 'STRUCTURAL FAILURE', recordId: '40' }] });
  const value = buildMissingContentReport(original);
  assert.equal(value.counts.issueOnlyEntries, 2);
  assert.equal(value.counts.unknownFields, 0);
  assert.equal(value.entries.find(entry => entry.kind === 'archive').issues[0].recordId, '40');
  assert.equal(value.entries.find(entry => entry.kind === 'comment').issues[0].code, 'source-note');
  assert.throws(() => buildMissingContentReport({}), /有效/);
});

test('API comments distinguish absent, truncated, deleted and explicit empty content', () => {
  const read = raw => normalizeComment({ id: '30', ...raw }, { threadId: 'answer:20' });
  assert.equal(read({ content: '' }).completeness.body, 'complete');
  assert.equal(read({}).completeness.body, 'unknown');
  assert.equal(read({ content: '', is_truncated: true }).completeness.body, 'partial');
  assert.equal(read({ content: '', has_more: true }).completeness.body, 'partial');
  assert.equal(read({ content: '', is_deleted: true }).completeness.body, 'partial');
  assert.ok(read({ content: '', is_truncated: true }).issues.some(value => value.code === 'comment-content-truncated'));
});

test('unknown comment body prevents declaring a complete account backup', () => {
  const original = archive({ coverage: { scope: 'account', complete: true, hasMore: false } });
  assert.equal(summarizeArchive(original).isComplete, true);
  delete original.comments[0].completeness;
  assert.equal(summarizeArchive(original).isComplete, false);
});

test('known root ancestry without a direct parent stays unresolved in both summary and checklist', () => {
  const original = archive({ comments: [comment, { ...comment, id: '31', sourceId: '31', parentCommentId: null }] });
  const value = buildMissingContentReport(original);
  assert.equal(value.summary.unresolvedReplies, 1);
  assert.equal(value.entries[0].id, '31');
  assert.equal(value.entries[0].parentCommentId, null);
  assert.equal(value.entries[0].rootCommentId, '30');
  assert.deepEqual(value.entries[0].fields.map(field => field.field), ['parentCommentId']);
});
