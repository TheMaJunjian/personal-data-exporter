import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCrawlState, crawl, pendingQuestionBackfill, retryQuestionBackfill } from '../src/crawler.mjs';
import { memberUrl, collectionUrl, detailUrl, rootCommentsUrl, childCommentsUrl, questionUrl } from '../src/api.mjs';
import { summarizeArchive } from '../src/archive.mjs';

// Synthetic protocol fixtures only. These are never included as real discussion data.
const token = 'technical-fixture';
const author = { id: 'test-owner-id', name: 'TECHNICAL FIXTURE ONLY', url_token: token };
const item = (id = '20', fields = {}) => ({ id, type: 'answer', author, content: '<p>TECHNICAL FIXTURE ONLY</p>', question: { id: '10', title: 'TECHNICAL FIXTURE' }, comment_count: 0, ...fields });
const listSummary = (id = '20') => item(id, { content: undefined, excerpt: 'TECHNICAL SUMMARY ONLY' });
const comment = (id, fields = {}) => ({ id, author, content: 'TECHNICAL FIXTURE ONLY', child_comment_count: 0, ...fields });
const page = (data, { next, end = !next, total } = {}) => ({ data, paging: { is_end: end, ...(next ? { next } : {}), ...(total !== undefined ? { totals: total } : {}) } });
const nextUrl = url => { const value = new URL(url); value.searchParams.set('offset', 'source-cursor-2'); return value.href; };

function fixture({ types = ['answer'], detail = item(), roots = page([]) } = {}) {
  const responses = new Map([
    [memberUrl(token), { ...author, answer_count: 1, articles_count: 0, pins_count: 0 }],
    [collectionUrl(token, 'answer'), page([listSummary()])],
    [collectionUrl(token, 'article'), page([])],
    [collectionUrl(token, 'pin'), page([])],
    [detailUrl('answer', '20'), detail],
    [rootCommentsUrl('answer', '20'), roots],
    [questionUrl('10'), { id: '10', type: 'question', title: 'TECHNICAL FIXTURE', detail: '' }],
  ]);
  const calls = [];
  const saved = [];
  const transport = { async request(url) { calls.push(url); assert.ok(responses.has(url), `unexpected request: ${url}`); const value = responses.get(url); if (value instanceof Error) throw value; return structuredClone(value); } };
  const options = { transport, onCheckpoint: async state => { saved.push(structuredClone(state)); } };
  return { responses, calls, saved, options, state: createCrawlState({ token, types }) };
}

test('automatically crawls every selected collection, root page and child page exactly once', async () => {
  const f = fixture({ types: ['answer', 'article', 'pin'], detail: item('20', { comment_count: 4 }) });
  const list = collectionUrl(token, 'answer');
  const roots = rootCommentsUrl('answer', '20');
  const children = childCommentsUrl('101');
  f.responses.set(list, page([listSummary()], { next: nextUrl(list) }));
  f.responses.set(nextUrl(list), page([listSummary()]));
  f.responses.set(roots, page([comment('101', { child_comment_count: 2 })], { next: nextUrl(roots), total: 999 }));
  f.responses.set(nextUrl(roots), page([comment('102')]));
  f.responses.set(children, page([comment('201', { reply_comment_id: '101' })], { next: nextUrl(children) }));
  f.responses.set(nextUrl(children), page([comment('202', { reply_comment_id: '201' })]));
  const result = await crawl(f.state, f.options);
  assert.equal(result.status, 'complete');
  assert.equal(result.result, 'complete');
  assert.equal(result.archive.items.length, 1);
  assert.equal(result.archive.comments.length, 4);
  assert.equal(result.archive.items[0].completeness.comments, 'complete');
  assert.equal(result.archive.comments.find(value => value.id === '202').parentCommentId, '201');
  assert.ok(result.archive.comments.every(value => value.threadId === 'answer:20'));
  assert.equal(f.calls.length, 11);
  assert.equal(new Set(f.calls).size, f.calls.length);
  assert.equal(f.saved.length, f.calls.length);
  assert.equal(result.queue.length, 0);
  assert.equal(result.archive.provenance.method, 'authenticated-api-crawl');
  assert.equal(f.state.archive, null);
});

test('request budget checkpoints and resumes without repeating completed pages', async () => {
  const f = fixture();
  const paused = await crawl(f.state, { ...f.options, maxRequests: 2 });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pauseReason, 'request-budget');
  assert.equal(paused.requestCount, 2);
  const queueBefore = paused.queue.map(task => task.url);
  const done = await crawl(paused, f.options);
  assert.equal(done.status, 'complete');
  assert.equal(done.requestCount, 5);
  assert.deepEqual(f.calls.slice(2), [queueBefore[0], rootCommentsUrl('answer', '20'), questionUrl('10')]);
  assert.equal(new Set(f.calls).size, 5);
});

test('HTTP failure keeps the exact pending task and succeeds on resume', async () => {
  const f = fixture();
  const failure = Object.assign(new Error('technical rate-limit fixture'), { status: 429 });
  f.responses.set(detailUrl('answer', '20'), failure);
  const paused = await crawl(f.state, f.options);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.queue[0].kind, 'detail');
  assert.equal(paused.lastError.status, 429);
  assert.equal(paused.archive.items.length, 1);
  assert.equal(paused.archive.items[0].completeness.body, 'partial');
  f.responses.set(detailUrl('answer', '20'), item());
  const result = await crawl(paused, f.options);
  assert.equal(result.result, 'complete');
  assert.equal(f.calls.filter(url => url === memberUrl(token)).length, 1);
  assert.equal(f.calls.filter(url => url === detailUrl('answer', '20')).length, 2);
});

test('missing paging and cross-endpoint next URLs pause instead of claiming completeness', async () => {
  for (const badPage of [{ data: [] }, page([], { end: false, next: 'https://www.zhihu.com/api/v4/members/someone-else/answers?offset=20' })]) {
    const f = fixture({ roots: badPage });
    const result = await crawl(f.state, f.options);
    assert.equal(result.status, 'paused');
    assert.equal(result.queue[0].kind, 'root-comments');
    assert.equal(result.archive.items[0].completeness.comments, 'partial');
    assert.equal(f.calls.some(url => url.includes('someone-else')), false);
  }
});

test('a repeated source cursor ends that series as partial without looping', async () => {
  const roots = rootCommentsUrl('answer', '20');
  const f = fixture({ detail: item('20', { comment_count: 1 }), roots: page([comment('101')], { next: roots, end: false }) });
  const result = await crawl(f.state, f.options);
  assert.equal(result.status, 'complete');
  assert.equal(result.result, 'partial');
  assert.equal(result.archive.items[0].completeness.comments, 'partial');
  assert.match(result.archive.items[0].completeness.reason, /重复/);
  assert.equal(f.calls.filter(url => url === roots).length, 1);
});

test('thread and child reported counts are checked against unique downloaded comments', async () => {
  const f = fixture({ detail: item('20', { comment_count: 4 }), roots: page([comment('101', { child_comment_count: 3 })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '101' })]));
  const result = await crawl(f.state, f.options);
  assert.equal(result.result, 'partial');
  assert.equal(result.archive.comments.length, 2);
  assert.match(result.archive.items[0].completeness.reason, /3 条.*1 条/);
  assert.match(result.archive.items[0].completeness.reason, /4 条.*2 条/);
});

test('explicit child_count alias is used for completeness instead of preview length', async () => {
  const f = fixture({ detail: item('20', { comment_count: 3 }), roots: page([comment('101', { child_comment_count: undefined, child_count: 2, child_comments: [] })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '101' })]));
  const result = await crawl(f.state, f.options);
  assert.ok(f.calls.includes(childCommentsUrl('101')));
  assert.equal(result.result, 'partial');
  assert.equal(result.threads['answer:20'].children['101'].expected, 2);
});

test('string child counts retain the normalized total and detect a missing reply', async () => {
  const f = fixture({ detail: item('20', { comment_count: undefined }), roots: page([comment('101', { child_comment_count: '2' })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '101' })]));
  const result = await crawl(f.state, f.options);
  assert.equal(result.threads['answer:20'].children['101'].expected, 2);
  assert.equal(result.result, 'partial');
  assert.match(result.archive.items[0].completeness.reason, /2 条.*1 条/);
});

test('a zero child count cannot hide explicitly returned reply previews', async () => {
  const f = fixture({ detail: item('20', { comment_count: undefined }), roots: page([comment('101', { child_comment_count: 0, child_comments: [comment('201')] })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '101' })]));
  const result = await crawl(f.state, f.options);
  assert.ok(f.calls.includes(childCommentsUrl('101')));
  assert.equal(result.archive.comments.length, 2);
  assert.equal(result.result, 'partial');
});

test('unknown child count still fetches the child endpoint; missing direct parent is not inferred', async () => {
  const f = fixture({ detail: item('20', { comment_count: 2 }), roots: page([comment('101', { child_comment_count: undefined })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { child_comment_count: undefined })]));
  const result = await crawl(f.state, f.options);
  assert.ok(f.calls.includes(childCommentsUrl('101')));
  const child = result.archive.comments.find(value => value.id === '201');
  assert.equal(child.rootCommentId, '101');
  assert.equal(child.parentCommentId, null);
  assert.equal(result.result, 'partial');
});

test('matching page counts do not make a missing explicit parent or root complete', async () => {
  const f = fixture({ types: ['answer', 'article', 'pin'], detail: item('20', { comment_count: 2 }), roots: page([comment('101', { child_comment_count: 1 })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '999' })]));
  const result = await crawl(f.state, f.options);
  assert.equal(result.result, 'partial');
  assert.equal(result.threads['answer:20'].root.status, 'complete');
  assert.equal(result.threads['answer:20'].children['101'].status, 'complete');
  assert.ok(result.threads['answer:20'].issues.some(issue => issue.code === 'comment-parent-missing' && issue.recordId === '201'));
  assert.equal(result.archive.comments.find(value => value.id === '201').parentCommentId, '999');
  assert.equal(result.archive.captures.at(-1).coverage.complete, false);
  assert.equal(result.archive.captures.at(-1).coverage.hasMore, false);
  assert.equal(summarizeArchive(result.archive).isComplete, false);

  const missingRoot = fixture({ detail: item('20', { comment_count: 1 }), roots: page([comment('101', { root_comment_id: '999', reply_comment_id: '999' })]) });
  const absent = await crawl(missingRoot.state, missingRoot.options);
  assert.equal(absent.result, 'partial');
  assert.ok(absent.threads['answer:20'].issues.some(issue => issue.code === 'comment-root-missing'));
});

test('a parent from another root remains source evidence but fails relationship completeness', async () => {
  const f = fixture({ detail: item('20', { comment_count: 3 }), roots: page([comment('101', { child_comment_count: 1 }), comment('102')]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '102' })]));
  const result = await crawl(f.state, f.options);
  assert.equal(result.result, 'partial');
  const saved = result.archive.comments.find(value => value.id === '201');
  assert.equal(saved.parentCommentId, '102'); assert.equal(saved.rootCommentId, '101');
  assert.ok(result.threads['answer:20'].issues.some(issue => issue.code === 'comment-root-inconsistent' && issue.recordId === '201'));
});

test('explicit parent cycles are partial even when every root, page and count is present', async () => {
  const f = fixture({ detail: item('20', { comment_count: 3 }), roots: page([comment('101', { child_comment_count: 2 })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '202' }), comment('202', { reply_comment_id: '201' })]));
  const result = await crawl(f.state, f.options);
  assert.equal(result.result, 'partial');
  assert.deepEqual(result.threads['answer:20'].issues.filter(issue => issue.code === 'comment-parent-cycle').map(issue => issue.recordId).sort(), ['201', '202']);
  assert.equal(result.archive.comments.length, 3);
  assert.equal(result.archive.items[0].completeness.comments, 'partial');
});

test('historical comments cannot fill a missing parent in the current crawl', async () => {
  const f = fixture({ detail: item('20', { comment_count: 3 }), roots: page([comment('101', { child_comment_count: 1 }), comment('999')]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '101' })]));
  const previous = await crawl(f.state, f.options); assert.equal(previous.result, 'complete');
  f.responses.set(detailUrl('answer', '20'), item('20', { comment_count: 2 }));
  f.responses.set(rootCommentsUrl('answer', '20'), page([comment('101', { child_comment_count: 1 })]));
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '999' })]));
  const result = await crawl(createCrawlState({ token, types: ['answer'], archive: previous.archive }), f.options);
  assert.equal(result.archive.comments.length, 3);
  assert.deepEqual(result.threads['answer:20'].commentIds, ['101', '201']);
  assert.equal(result.result, 'partial');
  assert.ok(result.threads['answer:20'].issues.some(issue => issue.code === 'comment-parent-missing' && issue.recordId === '201'));
});

test('a latest unknown parent stays unknown even when the archive retains its earlier explicit value', async () => {
  const f = fixture({ detail: item('20', { comment_count: 2 }), roots: page([comment('101', { child_comment_count: 1 })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '101' })]));
  const previous = await crawl(f.state, f.options);
  f.responses.set(childCommentsUrl('101'), page([comment('201')]));
  const result = await crawl(createCrawlState({ token, types: ['answer'], archive: previous.archive }), f.options);
  const saved = result.archive.comments.find(value => value.id === '201');
  assert.equal(saved.parentCommentId, '101');
  assert.equal(saved.versions.at(-1).parentCommentId, null);
  assert.ok(result.threads['answer:20'].issues.some(issue => issue.code === 'comment-parent-unknown' && issue.recordId === '201'));
  assert.equal(result.result, 'partial');
});

test('legacy completed checkpoints receive a local graph recheck without refetching or rewriting comments', async () => {
  const f = fixture({ types: ['answer', 'article', 'pin'], detail: item('20', { comment_count: 3 }), roots: page([comment('101', { child_comment_count: 2 })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '202' }), comment('202', { reply_comment_id: '201' })]));
  const old = await crawl(f.state, f.options);
  const thread = old.threads['answer:20'];
  delete old.completenessCheckVersion; delete thread.completenessCheckVersion; delete thread.commentRelations;
  thread.issues = []; thread.item.completeness.comments = 'complete'; old.result = 'complete';
  const comments = structuredClone(old.archive.comments);
  f.calls.length = 0; f.saved.length = 0;
  const result = await crawl(old, f.options);
  assert.equal(result.status, 'complete'); assert.equal(result.result, 'partial');
  assert.deepEqual(result.archive.comments, comments);
  assert.equal(result.archive.captures.at(-1).coverage.complete, false);
  assert.equal(f.calls.length, 0); assert.equal(f.saved.length, 1);
  await crawl(result, f.options);
  assert.equal(f.calls.length, 0); assert.equal(f.saved.length, 1);
});

test('complete account lists cannot conceal an unavailable question description', async () => {
  const f = fixture({ types: ['answer', 'article', 'pin'] });
  f.responses.set(questionUrl('10'), { id: '10', title: '' });
  const result = await crawl(f.state, f.options);
  assert.ok(Object.values(result.collections).every(value => value.status === 'complete'));
  assert.equal(result.archive.items[0].completeness.comments, 'complete');
  assert.equal(result.result, 'partial');
  assert.equal(result.archive.captures.at(-1).coverage.scope, 'account');
  assert.equal(result.archive.captures.at(-1).coverage.complete, false);
});

test('malformed records are retained as issues and source fields without invented comments', async () => {
  const f = fixture({ roots: page([{ content: 'MALFORMED TECHNICAL FIXTURE', cookie: 'DO NOT STORE' }]) });
  const result = await crawl(f.state, f.options);
  assert.equal(result.status, 'complete');
  assert.equal(result.result, 'partial');
  assert.equal(result.archive.comments.length, 0);
  assert.equal(result.unparsedRecords[0].source.content, 'MALFORMED TECHNICAL FIXTURE');
  assert.equal(Object.hasOwn(result.unparsedRecords[0].source, 'cookie'), false);
});

test('does not accept a matching display name as account ownership', async () => {
  const f = fixture({ detail: item('20', { author: { ...author, id: 'different-owner', url_token: 'different-owner' } }) });
  const result = await crawl(f.state, f.options);
  assert.equal(result.status, 'paused');
  assert.equal(result.archive.items.length, 1);
  assert.equal(result.archive.items[0].author.id, author.id);
  assert.equal(result.archive.items[0].completeness.body, 'partial');
  assert.equal(f.calls.some(url => url.includes('root_comment')), false);
});

test('404 detail is recorded as missing and other queued work continues', async () => {
  const f = fixture({ detail: Object.assign(new Error('technical missing fixture'), { status: 404 }) });
  const result = await crawl(f.state, f.options);
  assert.equal(result.status, 'complete');
  assert.equal(result.result, 'partial');
  assert.equal(result.missingItems.length, 1);
  assert.equal(result.archive.items.length, 1);
  assert.equal(result.archive.items[0].completeness.body, 'partial');
});

test('abort checkpoints the last successful page and never begins the next request', async () => {
  const f = fixture();
  const controller = new AbortController();
  const original = f.options.transport.request;
  f.options.transport.request = async url => { const raw = await original(url); controller.abort(); return raw; };
  const result = await crawl(f.state, { ...f.options, signal: controller.signal });
  assert.equal(result.status, 'paused');
  assert.equal(result.pauseReason, 'aborted');
  assert.equal(result.requestCount, 1);
  assert.equal(result.completed.length, 1);
  assert.equal(f.calls.length, 1);
});

test('disk checkpoint failure throws instead of reporting an unsaved result', async () => {
  const f = fixture();
  await assert.rejects(crawl(f.state, { ...f.options, onCheckpoint: async () => { throw new Error('disk fixture full'); } }), /disk fixture full/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.state.archive, null);
});

test('refresh accepts an existing archive and preserves earlier text versions', async () => {
  const f = fixture();
  const previous = await crawl(f.state, f.options);
  const refresh = createCrawlState({ token, types: ['answer'], archive: previous.archive });
  f.responses.set(detailUrl('answer', '20'), item('20', { content: '<p>CHANGED TECHNICAL FIXTURE</p>' }));
  const result = await crawl(refresh, f.options);
  assert.equal(result.result, 'complete');
  assert.equal(result.archive.items.length, 1);
  assert.equal(result.archive.items[0].text, 'CHANGED TECHNICAL FIXTURE');
  assert.ok(result.archive.items[0].versions.some(value => value.text === 'TECHNICAL FIXTURE ONLY'));
});

test('selected items bypass account lists but still fetch every reply level', async () => {
  const f = fixture({ detail: item('20', { comment_count: 2 }), roots: page([comment('101', { child_comment_count: 1 })]) });
  f.responses.set(childCommentsUrl('101'), page([comment('201', { reply_comment_id: '101' })]));
  const targets = [{ type: 'answer', id: '20' }, { type: 'answer', id: '20' }];
  const state = createCrawlState({ token, targets });
  assert.deepEqual(state.targets, [{ type: 'answer', id: '20' }]);
  const result = await crawl(state, f.options);
  assert.equal(result.status, 'complete');
  assert.equal(result.result, 'complete');
  assert.deepEqual(f.calls, [memberUrl(token), detailUrl('answer', '20'), rootCommentsUrl('answer', '20'), childCommentsUrl('101'), questionUrl('10')]);
  assert.deepEqual(result.collections, {});
  assert.equal(result.archive.comments.length, 2);
  const finalCoverage = result.archive.captures.at(-1).coverage;
  assert.equal(finalCoverage.scope, 'selected-items');
  assert.equal(finalCoverage.complete, true);
  assert.ok(result.archive.captures.every(capture => capture.coverage.scope !== 'account'));
  assert.equal(summarizeArchive(result.archive).isComplete, false);
});

test('selected-item checkpoints resume their pending comments without listing the account', async () => {
  const f = fixture();
  const state = createCrawlState({ token, targets: [{ type: 'answer', id: '20' }] });
  const paused = await crawl(state, { ...f.options, maxRequests: 2 });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.queue[0].kind, 'root-comments');
  assert.deepEqual(paused.targets, state.targets);
  const finished = await crawl(paused, f.options);
  assert.equal(finished.result, 'complete');
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.every(url => !url.includes(`/members/${token}/`)));
});

test('selected target still requires an exact own-account author', async () => {
  const f = fixture({ detail: item('20', { author: { ...author, id: 'different-owner' } }) });
  const state = createCrawlState({ token, targets: [{ type: 'answer', id: '20' }] });
  const result = await crawl(state, f.options);
  assert.equal(result.status, 'paused');
  assert.equal(result.archive.items.length, 0);
  assert.equal(result.queue[0].kind, 'detail');
  assert.equal(f.calls.length, 2);
});

test('selected targets validate type and string source ID without changing all-account defaults', () => {
  assert.equal(createCrawlState({ token }).targets, null);
  for (const targets of [[], [{ type: 'answer', id: 20 }], [{ type: 'answer', id: '../20' }], [{ type: 'video', id: '20' }]]) {
    assert.throws(() => createCrawlState({ token, targets }), /指定作品/);
  }
  assert.throws(() => createCrawlState({ token, types: ['answer'], targets: [{ type: 'article', id: '20' }] }), /指定作品/);
});

test('shared questions are fetched once after all answer and comment pages, without requesting other answers', async () => {
  const f = fixture();
  f.responses.set(collectionUrl(token, 'answer'), page([item(), item('21')]));
  f.responses.set(detailUrl('answer', '21'), item('21'));
  f.responses.set(rootCommentsUrl('answer', '21'), page([]));
  f.responses.set(questionUrl('10'), { id: '10', title: 'TECHNICAL QUESTION TITLE', detail: '<p>TECHNICAL QUESTION BODY</p>', author: { id: 'question-author', name: '' } });
  const result = await crawl(f.state, f.options);
  assert.equal(f.calls.filter(url => url === questionUrl('10')).length, 1);
  assert.equal(f.calls.at(-1), questionUrl('10'));
  assert.equal(f.calls.some(url => /\/questions\/10\//.test(url)), false);
  assert.equal(result.archive.questions.length, 1);
  assert.equal(result.archive.questions[0].text, 'TECHNICAL QUESTION BODY');
  assert.equal(result.archive.questions[0].title, 'TECHNICAL QUESTION TITLE');
  assert.equal(result.archive.questions[0].author.id, 'question-author');
  assert.ok(result.archive.items.every(value => value.question.text === 'TECHNICAL QUESTION BODY'));
  assert.equal(result.archive.items.length, 2);
});

test('question task checkpoints resume independently after the comment pages are already complete', async () => {
  const f = fixture();
  const paused = await crawl(f.state, { ...f.options, maxRequests: 4 });
  assert.equal(paused.queue[0].kind, 'question-detail');
  assert.equal(paused.archive.items[0].completeness.comments, 'complete');
  assert.equal(paused.archive.questions[0].text, null);
  const originalComments = structuredClone(paused.archive.comments);
  const done = await crawl(paused, f.options);
  assert.equal(done.status, 'complete');
  assert.equal(done.result, 'complete');
  assert.deepEqual(done.archive.comments, originalComments);
  assert.equal(done.archive.questions[0].text, '');
  assert.equal(done.archive.questions[0].completeness.body, 'complete');
});

test('finished legacy checkpoints backfill only question metadata and preserve existing replies and annotations', async () => {
  const f = fixture({ detail: item('20', { comment_count: 1 }), roots: page([comment('101')]) });
  const old = await crawl(f.state, f.options);
  delete old.questions; delete old.archive.questions;
  old.completed = old.completed.filter(value => !value.startsWith('question-detail:'));
  old.archive.localReview = { fixture: 'unchanged' };
  for (const value of old.archive.items) { delete value.question.text; delete value.question.completeness; }
  const comments = structuredClone(old.archive.comments);
  f.calls.length = 0;
  assert.equal(pendingQuestionBackfill(old), true);
  const result = await crawl(old, f.options);
  assert.deepEqual(f.calls, [questionUrl('10')]);
  assert.equal(result.status, 'complete');
  assert.equal(pendingQuestionBackfill(result), false);
  assert.deepEqual(result.archive.comments, comments);
  assert.deepEqual(result.archive.localReview, old.archive.localReview);
  assert.equal(result.archive.items[0].question.completeness.body, 'complete');
  await crawl(result, f.options);
  assert.equal(f.calls.length, 1);
});

test('question permission failure pauses, but source deletion and absent descriptions remain explicit partial results', async () => {
  const f = fixture();
  f.responses.set(questionUrl('10'), Object.assign(new Error('fixture'), { status: 403 }));
  const paused = await crawl(f.state, f.options);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.queue[0].kind, 'question-detail');
  assert.equal(paused.archive.items[0].completeness.comments, 'complete');
  assert.equal(paused.archive.questions[0].text, null);
  f.responses.set(questionUrl('10'), Object.assign(new Error('fixture'), { status: 404 }));
  const missing = await crawl(paused, f.options);
  assert.equal(missing.status, 'complete');
  assert.equal(missing.result, 'partial');
  assert.equal(missing.questions['10'].status, 'unavailable');
  assert.equal(missing.archive.questions[0].text, null);
  assert.equal(missing.archive.items[0].question.text, null);
  f.responses.set(questionUrl('10'), { id: '10', title: 'TECHNICAL TITLE' });
  const absent = await crawl(createCrawlState({ token, types: ['answer'] }), f.options);
  assert.equal(absent.result, 'partial');
  assert.equal(absent.archive.questions[0].completeness.body, 'unknown');
});

test('question response mismatches cannot replace the known question or expand the crawl scope', async () => {
  const f = fixture();
  f.responses.set(questionUrl('10'), { id: '99', title: 'TECHNICAL TITLE', detail: '' });
  const paused = await crawl(f.state, f.options);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.archive.questions[0].id, '10');
  assert.equal(paused.archive.questions[0].text, null);
  paused.queue[0] = { kind: 'question-detail', questionId: '99', url: questionUrl('99') };
  const before = f.calls.length;
  const rejected = await crawl(paused, f.options);
  assert.equal(f.calls.length, before);
  assert.match(rejected.lastError.message, /本人回答引用/);
});

test('question refresh keeps complete historical descriptions if the latest source lacks the field', async () => {
  const f = fixture();
  f.responses.set(questionUrl('10'), { id: '10', title: 'TECHNICAL TITLE', detail: '<p>PREVIOUS TECHNICAL DESCRIPTION</p>' });
  const original = await crawl(f.state, f.options);
  f.responses.set(questionUrl('10'), { id: '10', title: 'TECHNICAL TITLE' });
  const refreshed = await crawl(createCrawlState({ token, types: ['answer'], archive: original.archive }), f.options);
  assert.equal(refreshed.result, 'partial');
  assert.equal(refreshed.archive.questions[0].text, 'PREVIOUS TECHNICAL DESCRIPTION');
  assert.equal(refreshed.archive.questions[0].completeness.body, 'unknown');
  assert.ok(refreshed.archive.questions[0].versions.some(value => value.text === null));
  assert.ok(refreshed.archive.questions[0].versions.some(value => value.text === 'PREVIOUS TECHNICAL DESCRIPTION'));
  assert.equal(refreshed.archive.items[0].question.text, 'PREVIOUS TECHNICAL DESCRIPTION');
});

test('legacy question backfill cannot claim another author by a matching display name', async () => {
  const f = fixture();
  const legacy = await crawl(f.state, f.options);
  delete legacy.questions;
  legacy.completed = legacy.completed.filter(value => !value.startsWith('question-detail:'));
  legacy.archive.items[0].author.id = 'different-owner';
  legacy.archive.items[0].author.url = 'https://www.zhihu.com/people/different-owner';
  assert.equal(pendingQuestionBackfill(legacy), false);
  legacy.status = 'paused';
  legacy.queue = [{ kind: 'question-detail', questionId: '10', url: questionUrl('10') }];
  const before = f.calls.length;
  const result = await crawl(legacy, f.options);
  assert.equal(result.status, 'paused');
  assert.equal(f.calls.length, before);
  assert.match(result.lastError.message, /本人回答引用/);
});

const questionHtml = (id = '10', detail = '') => `<script id="js-initialData">${JSON.stringify({ initialState: { entities: { questions: { [id]: { id, title: 'TECHNICAL TITLE', detail } } } } })}</script>`;

test('API 403 transitions to one independently checkpointed HTML question request with source provenance', async () => {
  const f = fixture({ detail: item('20', { comment_count: 1 }), roots: page([comment('101')]) });
  f.responses.set(questionUrl('10'), Object.assign(new Error('fixture'), { status: 403 }));
  const pages = [];
  f.options.transport.requestQuestionPage = async url => { pages.push(url); return questionHtml('10', '<p>TECHNICAL QUESTION BODY</p>'); };
  const result = await crawl(f.state, f.options);
  assert.equal(result.status, 'complete'); assert.equal(result.result, 'complete');
  assert.deepEqual(pages, ['https://www.zhihu.com/question/10']);
  assert.equal(f.calls.filter(url => url === questionUrl('10')).length, 1);
  assert.equal(result.archive.comments.length, 1);
  assert.equal(result.archive.questions[0].source.kind, 'question-html');
  assert.equal(result.archive.questions[0].text, 'TECHNICAL QUESTION BODY');
  assert.ok(result.archive.captures.some(value => value.method === 'authenticated-html-crawl'));
  assert.ok(f.saved.some(value => value.queue[0]?.kind === 'question-page'));
});

test('old paused API 403 checkpoints resume the page directly and preserve all comments and local data', async () => {
  const f = fixture({ detail: item('20', { comment_count: 1 }), roots: page([comment('101')]) });
  f.responses.set(questionUrl('10'), Object.assign(new Error('fixture'), { status: 403 }));
  const paused = await crawl(f.state, f.options);
  paused.archive.localReview = { marker: 'unchanged' };
  const comments = structuredClone(paused.archive.comments); f.calls.length = 0;
  f.options.transport.requestQuestionPage = async () => questionHtml();
  const result = await crawl(paused, f.options);
  assert.deepEqual(f.calls, []); assert.equal(result.result, 'complete');
  assert.deepEqual(result.archive.comments, comments); assert.deepEqual(result.archive.localReview, paused.archive.localReview);
  assert.equal(result.archive.questions[0].text, ''); assert.equal(result.archive.questions[0].completeness.body, 'complete');
});

test('HTTP denial and challenge each pause the page task without fabricating a body or retrying the API', async () => {
  for (const failure of [Object.assign(new Error('fixture'), { status: 403 }), '<title>安全验证</title>']) {
    const f = fixture();
    f.responses.set(questionUrl('10'), Object.assign(new Error('fixture'), { status: 403 }));
    let calls = 0;
    f.options.transport.requestQuestionPage = async () => { calls++; if (failure instanceof Error) throw failure; return failure; };
    const result = await crawl(f.state, f.options);
    assert.equal(result.status, 'paused'); assert.equal(result.queue[0].kind, 'question-page'); assert.equal(calls, 1);
    assert.equal(result.archive.questions[0].text, null);
    const apiCalls = f.calls.length;
    const resumed = await crawl(result, { ...f.options, maxRequests: 0 });
    assert.equal(resumed.queue[0].kind, 'question-page'); assert.equal(f.calls.length, apiCalls); assert.equal(calls, 1);
  }
});

test('fallback respects request budgets and browser source is explicit and bounded', async () => {
  const f = fixture();
  f.responses.set(questionUrl('10'), Object.assign(new Error('fixture'), { status: 403 }));
  f.options.transport.requestQuestionPage = async () => questionHtml();
  const paused = await crawl(f.state, { ...f.options, maxRequests: 5 });
  assert.equal(paused.queue[0].kind, 'question-page');
  let calls = 0;
  f.options.transport.requestQuestionBrowser = async () => { calls++; return questionHtml(); };
  const done = await crawl(paused, { ...f.options, questionSource: 'browser' });
  assert.equal(calls, 1); assert.equal(done.result, 'complete');
  assert.equal(done.archive.questions[0].source.kind, 'question-browser');
  assert.ok(done.archive.provenance.methods.includes('authenticated-browser-crawl'));
});

test('question webpage checkpoints cannot change IDs, append query routes, or fetch another author by name', async () => {
  const f = fixture();
  const pending = await crawl(f.state, { ...f.options, maxRequests: 4 });
  let calls = 0;
  f.options.transport.requestQuestionPage = async () => { calls++; return questionHtml('99'); };
  const mismatched = await crawl(pending, { ...f.options, questionSource: 'page' });
  assert.equal(mismatched.status, 'paused'); assert.equal(mismatched.archive.questions[0].text, null);
  mismatched.queue[0].url += '?route=other';
  const before = calls; await crawl(mismatched, f.options); assert.equal(calls, before);
  mismatched.queue[0].url = 'https://www.zhihu.com/question/10';
  mismatched.archive.items[0].author.id = 'other-owner';
  const rejected = await crawl(mismatched, f.options);
  assert.equal(calls, before); assert.match(rejected.lastError.message, /本人回答引用/);
});

test('complete owned list observations skip detail requests and reuse embedded complete question context', async () => {
  const f = fixture();
  f.responses.set(collectionUrl(token, 'answer'), page([item('20', { question: { id: '10', title: '', detail: '' } })]));
  f.responses.set(detailUrl('answer', '20'), Object.assign(new Error('must not request detail'), { status: 403 }));
  f.responses.set(questionUrl('10'), Object.assign(new Error('must not request question'), { status: 403 }));
  const result = await crawl(f.state, f.options);
  assert.equal(result.result, 'complete');
  assert.deepEqual(f.calls, [memberUrl(token), collectionUrl(token, 'answer'), rootCommentsUrl('answer', '20')]);
  assert.equal(result.questions['10'].status, 'complete');
  assert.equal(result.archive.questions[0].text, '');
  assert.equal(result.archive.items[0].completeness.comments, 'complete');
  assert.ok(result.archive.captures.some(capture => capture.pageUrl === collectionUrl(token, 'answer') && capture.itemKeys.length === 1));
});

test('complete embedded question in a selected owned detail does not call its separate endpoint', async () => {
  const f = fixture({ detail: item('20', { question: { id: '10', title: '', detail: '<p>STRUCTURAL FIELD</p>' } }) });
  const result = await crawl(createCrawlState({ token, targets: [{ type: 'answer', id: '20' }] }), f.options);
  assert.equal(result.result, 'complete'); assert.equal(result.archive.questions[0].text, 'STRUCTURAL FIELD');
  assert.equal(f.calls.includes(questionUrl('10')), false);
});

test('unverified authors and bodies with missing counts still require exact owned detail', async () => {
  for (const raw of [item('20', { author: null }), item('20', { comment_count: undefined })]) {
    const f = fixture(); f.responses.set(collectionUrl(token, 'answer'), page([raw]));
    const result = await crawl(f.state, f.options);
    assert.equal(result.result, 'complete'); assert.ok(f.calls.includes(detailUrl('answer', '20')));
  }
  const f = fixture();
  f.responses.set(collectionUrl(token, 'answer'), page([item('20', { author: { id: 'other', name: author.name } })]));
  const result = await crawl(f.state, f.options);
  assert.equal(result.archive.items.length, 0); assert.equal(result.archive.comments.length, 0);
  assert.equal(f.calls.includes(detailUrl('answer', '20')), false);
});

test('repeated full list rows initialize each thread only once and preserve completed comments', async () => {
  const f = fixture({ roots: page([comment('101')]) }), url = collectionUrl(token, 'answer');
  const raw = item('20', { comment_count: 1, question: { id: '10', title: '', detail: '' } });
  f.responses.set(url, page([raw], { next: nextUrl(url) })); f.responses.set(nextUrl(url), page([raw]));
  const result = await crawl(f.state, f.options);
  assert.equal(result.result, 'complete'); assert.equal(result.archive.comments.length, 1);
  assert.equal(f.calls.filter(value => value === rootCommentsUrl('answer', '20')).length, 1);
  assert.equal(f.calls.includes(detailUrl('answer', '20')), false);
});

test('selected detail denial searches owned pages and stops at the target without exporting other works', async () => {
  const f = fixture({ detail: Object.assign(new Error('fixture denial'), { status: 403 }) }), url = collectionUrl(token, 'answer');
  f.responses.set(url, page([item('21')], { next: nextUrl(url) }));
  f.responses.set(nextUrl(url), page([item('20', { question: { id: '10', title: '', detail: '' } }), item('22')], { next: `${url}&offset=never` }));
  const state = createCrawlState({ token, targets: [{ type: 'answer', id: '20' }] });
  const paused = await crawl(state, { ...f.options, maxRequests: 3 });
  assert.equal(paused.queue[0].kind, 'item-lookup');
  const result = await crawl(paused, f.options);
  assert.equal(result.result, 'complete'); assert.deepEqual(result.archive.items.map(value => value.id), ['20']);
  assert.equal(result.archive.questions[0].text, '');
  assert.equal(f.calls.filter(value => value === detailUrl('answer', '20')).length, 1);
  assert.equal(f.calls.includes(questionUrl('10')), false); assert.equal(f.calls.some(value => value.includes('never')), false);
});

test('selected lookup reports an absent target and cannot claim another author or change collection scope', async () => {
  const denied = Object.assign(new Error('fixture denial'), { status: 403 });
  const f = fixture({ detail: denied }); f.responses.set(collectionUrl(token, 'answer'), page([item('21')]));
  const state = createCrawlState({ token, targets: [{ type: 'answer', id: '20' }] });
  const missing = await crawl(state, f.options);
  assert.equal(missing.result, 'partial'); assert.equal(missing.archive.items.length, 0);
  assert.equal(missing.missingItems[0].issue.code, 'selected-item-not-found-in-list');
  const g = fixture({ detail: denied }); g.responses.set(collectionUrl(token, 'answer'), page([item('20', { author: { id: 'other', name: author.name } })]));
  const rejected = await crawl(state, g.options);
  assert.equal(rejected.status, 'paused'); assert.equal(rejected.archive.items.length, 0);
  rejected.queue[0].url = collectionUrl('other-owner', 'answer');
  const before = g.calls.length; await crawl(rejected, g.options); assert.equal(g.calls.length, before);
});

test('question-only retry scans owner answers until existing missing IDs are complete and keeps all original works and comments', async () => {
  const f = fixture({ detail: item('20', { comment_count: 1 }), roots: page([comment('101')]) });
  f.responses.set(questionUrl('10'), { id: '10', title: '' });
  const previous = await crawl(f.state, f.options);
  assert.equal(previous.result, 'partial');
  const original = structuredClone(previous), url = collectionUrl(token, 'answer');
  previous.archive.localReview = { fixture: 'unchanged' };
  const retry = retryQuestionBackfill(previous);
  assert.equal(retry.queue[0].kind, 'question-lookup');
  f.calls.length = 0;
  f.responses.set(url, page([item('21', { question: { id: '11', title: '', detail: 'OTHER' } })], { next: nextUrl(url) }));
  f.responses.set(nextUrl(url), page([item('20', { question: { id: '10', title: '', detail: 'STRUCTURAL CONTEXT' } })], { next: `${url}&offset=never` }));
  const result = await crawl(retry, f.options);
  assert.deepEqual(f.calls, [url, nextUrl(url)]); assert.equal(result.result, 'complete');
  assert.deepEqual(result.archive.comments, original.archive.comments);
  assert.deepEqual(result.archive.items.map(value => [value.id, value.text, value.completeness]), original.archive.items.map(value => [value.id, value.text, value.completeness]));
  assert.equal(result.archive.questions.length, 1); assert.equal(result.archive.questions[0].text, 'STRUCTURAL CONTEXT');
  assert.deepEqual(result.archive.localReview, previous.archive.localReview);
  assert.equal(previous.questions['10'].status, 'partial');
  assert.deepEqual(retryQuestionBackfill(result).queue, []);
});

test('question-only retry preserves explicit missing status when the answers feed ends without context', async () => {
  const f = fixture(); f.responses.set(questionUrl('10'), { id: '10', title: '' });
  const previous = await crawl(f.state, f.options);
  f.responses.set(collectionUrl(token, 'answer'), page([])); f.calls.length = 0;
  const result = await crawl(retryQuestionBackfill(previous), f.options);
  assert.equal(result.result, 'partial'); assert.equal(result.archive.questions[0].text, null);
  assert.equal(result.archive.questions[0].issues.some(issue => issue.code === 'question-context-not-found'), true);
  assert.deepEqual(f.calls, [collectionUrl(token, 'answer')]);
});

test('a malformed legacy collection cannot manufacture completion after question retry', async () => {
  const f = fixture(); f.responses.set(questionUrl('10'), { id: '10', title: '' });
  const previous = await crawl(f.state, f.options);
  delete previous.collections.answer.ids;
  f.responses.set(collectionUrl(token, 'answer'), page([item('20', { question: { id: '10', title: '', detail: '' } })]));
  const result = await crawl(retryQuestionBackfill(previous), f.options);
  assert.equal(result.status, 'paused');
  assert.match(result.lastError.message, /检查点缺少作品列表的分页编号记录/);
  assert.doesNotMatch(result.lastError.message, /undefined|reading/);
  assert.equal(result.queue[0].kind, 'question-lookup');
  assert.deepEqual(result.archive.comments, previous.archive.comments);
});

test('question retry does not discard pending works and rejects forged question references', async () => {
  const f = fixture(); const pending = await crawl(f.state, { ...f.options, maxRequests: 2 });
  assert.throws(() => retryQuestionBackfill(pending), /作品或评论仍有待办/);
  f.responses.set(questionUrl('10'), { id: '10', title: '' });
  const done = await crawl(pending, f.options), retry = retryQuestionBackfill(done);
  retry.queue[0].questionIds = ['99']; const before = f.calls.length;
  const result = await crawl(retry, f.options);
  assert.equal(result.status, 'paused'); assert.equal(f.calls.length, before);
});

test('old selected detail-denied checkpoint goes directly to list lookup and legacy article tasks migrate only their scoped path', async () => {
  const f = fixture();
  const state = await crawl(createCrawlState({ token, targets: [{ type: 'answer', id: '20' }] }), { ...f.options, maxRequests: 1 });
  state.lastError = { status: 403, url: detailUrl('answer', '20') }; state.status = 'paused';
  f.responses.set(collectionUrl(token, 'answer'), page([item('20', { question: { id: '10', title: '', detail: '' } })])); f.calls.length = 0;
  const result = await crawl(state, f.options);
  assert.equal(result.result, 'complete'); assert.equal(f.calls.includes(detailUrl('answer', '20')), false);
  const article = createCrawlState({ token, targets: [{ type: 'article', id: '30' }] });
  article.owner = { id: author.id, token, url: `https://www.zhihu.com/people/${token}` };
  article.queue = [{ kind: 'detail', type: 'article', itemId: '30', url: 'https://www.zhihu.com/api/v4/articles/30?include=content' }];
  f.responses.set(detailUrl('article', '30'), { id: '30', type: 'article', author, content: '', comment_count: 0 });
  f.responses.set(rootCommentsUrl('article', '30'), page([]));
  article.archive = structuredClone(result.archive); article.archive.items = []; article.archive.questions = [];
  const migrated = await crawl(article, f.options);
  assert.equal(migrated.result, 'complete'); assert.ok(f.calls.includes(detailUrl('article', '30')));
  assert.equal(f.calls.includes('https://www.zhihu.com/api/v4/articles/30?include=content'), false);
});

test('a budget-paused refresh does not retain the previous round account-complete claim', async () => {
  const f = fixture({ types: ['answer', 'article', 'pin'] });
  const previous = await crawl(f.state, f.options); assert.equal(summarizeArchive(previous.archive).isComplete, true);
  const paused = await crawl(createCrawlState({ token, archive: previous.archive }), { ...f.options, maxRequests: 1 });
  assert.equal(paused.status, 'paused'); assert.equal(summarizeArchive(paused.archive).isComplete, false);
  assert.equal(paused.archive.captures.filter(capture => capture.coverage.scope === 'account').at(-1).coverage.complete, false);
});

async function incrementalFixture({ count = 2, roots, children } = {}) {
  const source = item('20', { updated_time: 1700000000, comment_count: count, question: { id: '10', title: '', detail: '' } });
  const f = fixture({ types: ['answer', 'article', 'pin'], detail: source,
    roots: roots || page([comment('101', { child_comment_count: 1 })]) });
  f.responses.set(collectionUrl(token, 'answer'), page([source]));
  f.responses.set(childCommentsUrl('101'), children || page([comment('201', { reply_comment_id: '101', reply_root_comment_id: '101' })]));
  const baseline = await crawl(f.state, f.options);
  f.calls.length = 0; f.saved.length = 0;
  return { ...f, source, baseline, update: () => createCrawlState({ token, incrementalFrom: baseline }) };
}

test('incremental scan enumerates every page after old IDs, reuses verified comments and crawls a later new work', async () => {
  const f = await incrementalFixture(); assert.equal(f.baseline.result, 'complete');
  const before = JSON.stringify(f.baseline), list = collectionUrl(token, 'answer');
  f.responses.set(memberUrl(token), { ...author, answer_count: 2, articles_count: 0, pins_count: 0 });
  f.responses.set(list, page([f.source], { next: nextUrl(list) }));
  f.responses.set(nextUrl(list), page([item('21', { question: { id: '10', title: '', detail: '' } })]));
  f.responses.set(rootCommentsUrl('answer', '21'), page([]));
  const done = await crawl(f.update(), f.options);
  assert.equal(done.result, 'complete', JSON.stringify(done.lastError));
  assert.deepEqual(done.sync.reusedThreadIds, ['answer:20']); assert.deepEqual(done.sync.newThreadIds, ['answer:21']);
  assert.deepEqual(done.sync.refreshedThreadIds, []); assert.equal(done.sync.freshCommentVerification, false);
  assert.ok(f.calls.includes(nextUrl(list))); assert.ok(f.calls.includes(rootCommentsUrl('answer', '21')));
  assert.equal(f.calls.includes(rootCommentsUrl('answer', '20')), false); assert.equal(f.calls.includes(childCommentsUrl('101')), false);
  assert.equal(f.calls.includes(detailUrl('answer', '20')), false);
  assert.deepEqual(done.archive.comments, f.baseline.archive.comments);
  assert.equal(done.threads['answer:20'].reusedFrom.commentsVerifiedAt, f.baseline.threads['answer:20'].commentsVerifiedAt);
  assert.equal(summarizeArchive(done.archive).isComplete, false, 'historical comment reuse is not fresh account verification');
  assert.equal(done.archive.captures.filter(value => value.coverage.scope === 'sync').at(-1).coverage.complete, true);
  assert.equal(done.archive.captures.filter(value => value.coverage.scope === 'thread-reuse').at(-1).coverage.comments, 'reused');
  assert.equal(JSON.stringify(f.baseline), before);
});

for (const [label, change] of [
  ['updated timestamp', source => ({ ...source, updated_time: 1700000001 })],
  ['body without timestamp change', source => ({ ...source, content: '<p>STRUCTURAL CHANGE</p>' })],
  ['comment count', source => ({ ...source, comment_count: 3 })],
]) test(`incremental refreshes a work when ${label} changes`, async () => {
  const f = await incrementalFixture(); const changed = change(f.source);
  f.responses.set(collectionUrl(token, 'answer'), page([changed]));
  if (changed.comment_count === 3) f.responses.set(rootCommentsUrl('answer', '20'), page([comment('101', { child_comment_count: 1 }), comment('102')]));
  const done = await crawl(f.update(), f.options);
  assert.equal(done.result, 'complete'); assert.deepEqual(done.sync.reusedThreadIds, []);
  assert.deepEqual(done.sync.refreshedThreadIds, ['answer:20']); assert.ok(f.calls.includes(childCommentsUrl('101')));
  assert.equal(done.sync.freshCommentVerification, true);
  assert.ok(done.archive.comments.every(record => record.versions.length >= 1));
});

test('partial or unverified baseline evidence always refetches the entire discussion', async () => {
  for (const mutate of [
    state => { state.threads['answer:20'].item.completeness.comments = 'partial'; },
    state => { state.threads['answer:20'].commentRelations['201'].parentCommentId = '999'; },
    state => { state.threads['answer:20'].children['101'].ids = []; },
    state => { state.archive.comments[1].versions.at(-1).completeness.body = 'unknown'; },
    state => { state.threads['answer:20'].item.completeness.reportedCount = null; },
  ]) {
    const f = await incrementalFixture(); mutate(f.baseline); f.baseline.result = 'partial';
    const done = await crawl(f.update(), f.options);
    assert.equal(done.result, 'complete'); assert.deepEqual(done.sync.reusedThreadIds, []);
    assert.ok(f.calls.includes(rootCommentsUrl('answer', '20'))); assert.ok(f.calls.includes(childCommentsUrl('101')));
  }
});

test('incremental detail fallback compares full body, and resuming preserves completed list and reuse decisions', async () => {
  const f = await incrementalFixture();
  f.responses.set(collectionUrl(token, 'answer'), page([listSummary()]));
  const paused = await crawl(f.update(), { ...f.options, maxRequests: 3 });
  assert.equal(paused.status, 'paused');
  const done = await crawl(paused, f.options);
  assert.equal(done.result, 'complete'); assert.deepEqual(done.sync.reusedThreadIds, ['answer:20']);
  assert.ok(f.calls.includes(detailUrl('answer', '20'))); assert.equal(f.calls.includes(rootCommentsUrl('answer', '20')), false);
  assert.equal(f.calls.filter(url => url === collectionUrl(token, 'answer')).length, 1);
  assert.equal(f.calls.filter(url => url === memberUrl(token)).length, 1);
});

test('incremental unknown count cannot reuse and does not infer zero comments', async () => {
  const f = await incrementalFixture();
  const unknown = { ...f.source, comment_count: undefined };
  f.responses.set(collectionUrl(token, 'answer'), page([unknown]));
  f.responses.set(detailUrl('answer', '20'), unknown);
  const done = await crawl(f.update(), f.options);
  assert.deepEqual(done.sync.reusedThreadIds, []); assert.ok(f.calls.includes(rootCommentsUrl('answer', '20')));
  assert.equal(done.threads['answer:20'].reportedCount, null); assert.equal(done.archive.comments.length, 2);
  assert.equal(done.result, 'partial'); assert.ok(done.threads['answer:20'].issues.some(issue => issue.code === 'thread-count-unknown'));
});

test('incremental keeps unlisted historical works and local archive extensions without declaring them deleted', async () => {
  const f = await incrementalFixture();
  f.baseline.archive.localReview = { retained: 'STRUCTURAL LOCAL METADATA' };
  f.responses.set(memberUrl(token), { ...author, answer_count: 0, articles_count: 0, pins_count: 0 });
  f.responses.set(collectionUrl(token, 'answer'), page([]));
  const done = await crawl(f.update(), f.options);
  assert.equal(done.result, 'complete'); assert.deepEqual(done.sync.notSeenThreadIds, ['answer:20']);
  assert.equal(done.archive.items.length, 1); assert.deepEqual(done.archive.comments, f.baseline.archive.comments);
  assert.deepEqual(done.archive.localReview, f.baseline.archive.localReview); assert.equal(done.questions['10'], undefined);
  assert.equal(f.calls.length, 4);
});

test('a later conflicting duplicate invalidates earlier reuse and rechecks comments once', async () => {
  const f = await incrementalFixture(), url = collectionUrl(token, 'answer');
  f.responses.set(url, page([f.source], { next: nextUrl(url) }));
  f.responses.set(nextUrl(url), page([{ ...f.source, content: '<p>LATER STRUCTURAL OBSERVATION</p>' }]));
  const done = await crawl(f.update(), f.options);
  assert.equal(done.result, 'complete'); assert.deepEqual(done.sync.reusedThreadIds, []);
  assert.deepEqual(done.sync.refreshedThreadIds, ['answer:20']); assert.equal(done.archive.items[0].text, 'LATER STRUCTURAL OBSERVATION');
  assert.equal(f.calls.filter(url => url === rootCommentsUrl('answer', '20')).length, 1);
});

test('successive incremental updates retain the original comment verification time and do not nest checkpoints', async () => {
  const f = await incrementalFixture();
  const first = await crawl(f.update(), f.options);
  const second = await crawl(createCrawlState({ token, incrementalFrom: first }), f.options);
  assert.equal(second.result, 'complete'); assert.deepEqual(second.sync.reusedThreadIds, ['answer:20']);
  assert.equal(second.threads['answer:20'].reusedFrom.commentsVerifiedAt, f.baseline.threads['answer:20'].commentsVerifiedAt);
  assert.equal(second.incrementalBaseline.incrementalBaseline, undefined);
});

test('incremental baseline rejects unfinished checkpoints, owner or scope changes and divergent source archives', async () => {
  const f = await incrementalFixture();
  assert.throws(() => createCrawlState({ token, incrementalFrom: { ...f.baseline, status: 'paused' } }), /未结束/);
  assert.throws(() => createCrawlState({ token: 'different-owner', incrementalFrom: f.baseline }), /同一账号/);
  assert.throws(() => createCrawlState({ token, types: ['answer'], incrementalFrom: f.baseline }), /作品类型/);
  assert.throws(() => createCrawlState({ token, targets: [{ type: 'answer', id: '20' }], incrementalFrom: f.baseline }), /指定单篇/);
  assert.throws(() => createCrawlState({ token, archive: { ...f.baseline.archive, updatedAt: 'different' }, incrementalFrom: f.baseline }), /不一致/);
  const other = structuredClone(f.baseline); other.owner.id = 'other';
  assert.throws(() => createCrawlState({ token, incrementalFrom: other }), /账号已核实/);
});

test('incremental zero-request pause withdraws the earlier fresh-complete claim without authenticating or mutating the baseline', async () => {
  const f = await incrementalFixture(); assert.equal(summarizeArchive(f.baseline.archive).isComplete, true);
  const paused = await crawl(f.update(), { ...f.options, maxRequests: 0 });
  assert.equal(paused.owner, null); assert.equal(paused.status, 'paused'); assert.equal(f.calls.length, 0);
  assert.equal(summarizeArchive(paused.archive).isComplete, false);
  assert.equal(summarizeArchive(f.baseline.archive).isComplete, true);
});
