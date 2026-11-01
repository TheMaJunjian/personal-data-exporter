import test from 'node:test';
import assert from 'node:assert/strict';
import { createArchive, mergeCapture, summarizeArchive, toMarkdown } from '../src/archive.mjs';

// Technical synthetic fixtures only. These placeholders are not discussion corpus.
const first = '2026-11-01T00:00:00.000Z';
const second = '2026-11-01T00:01:00.000Z';
const owner = { id: 'fixture-owner', name: '技术测试占位账号', url: 'https://www.zhihu.com/people/fixture-owner' };
const item = (extra = {}) => ({ id: '9007199254740993123', type: 'answer', url: 'https://www.zhihu.com/question/1/answer/9007199254740993123', author: owner, text: '技术测试占位文本', media: [], completeness: { body: 'complete', comments: 'unknown' }, ...extra });
const comment = (extra = {}) => ({ id: '9007199254740993999', sourceId: '9007199254740993999', threadId: '9007199254740993123', identity: 'source', author: owner, text: '技术测试占位评论', media: [], issues: [], ...extra });
const capture = (extra = {}) => ({ pageUrl: item().url, capturedAt: first, owner, items: [item()], comments: [comment()], issues: [], coverage: { scope: 'thread' }, ...extra });

test('readable activity export keeps behavior, original author, unknown time and retained history distinct', () => {
  const original = createArchive({ owner, capturedAt: first });
  original.activitySource = { scope: 'activities', coverage: { reason: 'VISIBLE SOURCE ONLY', currentEventIds: [] }, folders: [], unparsedRecords: [],
    events: [{ id: 'event:1', actor: owner, actionText: '<script>STRUCTURAL ACTION</script>', verb: 'UNMAPPED', createdAt: null,
      target: { type: 'answer', id: '20', author: { id: 'other', name: 'STRUCTURAL ORIGINAL AUTHOR' }, url: 'https://www.zhihu.com/answer/20' }, sourceUrl: owner.url, capturedAt: first }],
  };
  const output = toMarkdown(original);
  assert.match(output, /STRUCTURAL ORIGINAL AUTHOR/);
  assert.match(output, /历史保留；本轮未返回，不推断撤赞或取消收藏/);
  assert.match(output, /未取得，不以目标作品时间代替/);
  assert.match(output, /原站行为不是公论表态/);
  assert.doesNotMatch(output, /<script>/);
  assert.equal(original.activitySource.events[0].createdAt, null);
});

test('empty archive contains no synthesized content; merges are immutable and idempotent', () => {
  const empty = createArchive({ owner, capturedAt: first });
  const archive = mergeCapture(empty, capture());
  assert.equal(empty.items.length, 0);
  assert.equal(archive.items.length, 1);
  assert.equal(archive.comments.length, 1);
  assert.deepEqual(mergeCapture(archive, capture()), archive);
  assert.equal(archive.items[0].id, '9007199254740993123');
});

test('changed and reverted source text retains all historical snapshots', () => {
  let archive = mergeCapture(createArchive({ owner, capturedAt: first }), capture());
  archive = mergeCapture(archive, capture({ capturedAt: second, items: [item({ text: '技术测试修改占位文本' })] }));
  archive = mergeCapture(archive, capture({ capturedAt: '2026-11-01T00:02:00Z' }));
  assert.deepEqual(archive.items[0].versions.map(value => value.text), ['技术测试占位文本', '技术测试修改占位文本', '技术测试占位文本']);
  assert.equal(archive.comments[0].versions.length, 1);
  assert.equal(archive.comments[0].lastCapturedAt, '2026-11-01T00:02:00.000Z');
});

test('older capture does not replace a newer observed source', () => {
  let archive = mergeCapture(createArchive({ owner, capturedAt: first }), capture({ capturedAt: second, items: [item({ text: '较新技术测试文本' })] }));
  archive = mergeCapture(archive, capture());
  assert.equal(archive.items[0].text, '较新技术测试文本');
  assert.equal(archive.items[0].versions.length, 2);
  assert.equal(archive.items[0].firstCapturedAt, first);
  assert.equal(archive.items[0].lastCapturedAt, second);
});

test('different thread comments and content types never merge by numeric id alone', () => {
  const archive = mergeCapture(createArchive({ capturedAt: first }), capture({
    items: [item(), item({ type: 'article' })], comments: [
      comment({ threadId: `answer:${item().id}` }), comment({ threadId: `article:${item().id}` }),
    ],
  }));
  assert.equal(archive.items.length, 2);
  assert.equal(archive.comments.length, 2);
});

test('source IDs reject rounded numeric values and owner changes reject mixing', () => {
  const empty = createArchive({ owner, capturedAt: first });
  assert.throws(() => mergeCapture(empty, capture({ comments: [comment({ sourceId: 9007199254740993123 })] })), /字符串/);
  assert.throws(() => mergeCapture(empty, capture({ owner: { ...owner, id: 'other-account' } })), /账号.*不一致/);
  assert.throws(() => mergeCapture(empty, capture({ owner: { name: owner.name, url: 'https://www.zhihu.com/people/other' } })), /账号.*不一致/);
});

test('unknown reply targets remain unknown; orphan replies are reported without guessing', () => {
  const archive = mergeCapture(createArchive({ capturedAt: first }), capture({ comments: [
    comment({ parentCommentId: 'missing-parent' }),
    comment({ id: 'local-1', sourceId: null, identity: 'local', replyToAuthor: owner }),
  ] }));
  assert.equal(archive.comments[1].parentCommentId, null);
  assert.equal(summarizeArchive(archive).unresolvedReplies, 2);
  assert.match(summarizeArchive(archive).warnings.join('\n'), /本地标识/);
});

test('a fully captured selected thread is not declared a complete account export', () => {
  const archive = mergeCapture(createArchive({ capturedAt: first }), capture({ items: [item({ completeness: { body: 'complete', comments: 'complete', reportedCount: 1 } })] }));
  const report = summarizeArchive(archive);
  assert.equal(report.completeBodies, 1);
  assert.equal(report.completeCommentThreads, 1);
  assert.equal(report.isComplete, false);
  assert.match(report.warnings.join('\n'), /整个账号/);
});

test('capture metadata is allowlisted and safe readable export displays inert source text', () => {
  const archive = mergeCapture(createArchive({ owner: { ...owner, cookie: 'secret-one' }, capturedAt: first }), capture({
    cookie: 'secret-two', token: 'secret-three', coverage: { scope: 'thread', cookie: 'secret-four' },
    pageUrl: `${item().url}?access_token=secret-five`,
    items: [item({ text: '<script>alert(1)</script>\n[click](javascript:alert(2))', html: '<b>inert source</b>', cookie: 'secret-six', media: [{ type: 'image', url: 'javascript:alert(3)', alt: '<img>' }] })],
  }));
  const serialized = JSON.stringify(archive);
  assert.doesNotMatch(serialized, /secret-/);
  assert.equal(archive.items[0].html, '<b>inert source</b>');
  const markdown = toMarkdown(archive);
  assert.doesNotMatch(markdown, /<script>|<img>|<b>|\[click\]\(javascript:/);
  assert.match(markdown, /&lt;script&gt;/);
  assert.match(markdown, /原文非文字内容/);
});

test('readable export retains changed snapshots, timestamps and source identity', () => {
  let archive = mergeCapture(createArchive({ owner, capturedAt: first }), capture());
  archive = mergeCapture(archive, capture({ capturedAt: second, comments: [comment({ text: '技术测试评论修改' })] }));
  const markdown = toMarkdown(archive);
  assert.match(markdown, /技术测试占位评论/);
  assert.match(markdown, /技术测试评论修改/);
  assert.match(markdown, /快照 1\/2/);
  assert.match(markdown, /未经知乎认证/);
  assert.match(markdown, /9007199254740993999/);
});

test('partial later observations preserve complete text and known reply targets with explicit provenance', () => {
  let archive = mergeCapture(createArchive({ owner, capturedAt: first }), capture({
    items: [item({ sourceLabels: ['包含AI生成内容'] })],
    comments: [comment({ parentCommentId: 'known-parent', rootCommentId: 'known-root', createdAtText: '10-28' })],
  }));
  archive = mergeCapture(archive, capture({ capturedAt: second,
    items: [item({ text: '截断占位', completeness: { body: 'partial', comments: 'partial' } })],
    comments: [comment()],
  }));
  assert.equal(archive.items[0].text, '技术测试占位文本');
  assert.equal(archive.items[0].bodyCapturedAt, first);
  assert.equal(archive.items[0].completeness.body, 'partial');
  assert.equal(archive.items[0].versions.at(-1).text, '截断占位');
  assert.ok(archive.items[0].retainedFields.some(value => value.field === 'text'));
  assert.equal(archive.comments[0].parentCommentId, 'known-parent');
  assert.equal(archive.comments[0].rootCommentId, 'known-root');
  assert.equal(archive.comments[0].createdAt, null);
  assert.equal(archive.comments[0].createdAtText, '10-28');
  assert.equal(archive.comments[0].versions.at(-1).parentCommentId, null);
  assert.match(toMarkdown(archive), /包含AI生成内容/);
  assert.match(toMarkdown(archive), /10\\-28/);
});

test('API crawl provenance is allowlisted, inherited, and retained alongside browser observations', () => {
  let archive = createArchive({ owner, capturedAt: first, method: 'authenticated-api-crawl' });
  archive = mergeCapture(archive, capture());
  assert.equal(archive.provenance.method, 'authenticated-api-crawl');
  assert.equal(archive.captures[0].method, 'authenticated-api-crawl');
  archive = mergeCapture(archive, capture({ capturedAt: second, method: 'local-browser-capture' }));
  assert.equal(archive.provenance.method, 'mixed');
  assert.deepEqual(archive.provenance.methods, ['authenticated-api-crawl', 'local-browser-capture']);
  assert.equal(archive.captures[1].method, 'local-browser-capture');
  assert.equal(archive.provenance.platformVerified, false);
  assert.throws(() => createArchive({ method: 'untrusted-method' }), /采集方式/);
  assert.throws(() => mergeCapture(archive, capture({ method: 'untrusted-method' })), /采集方式/);
});

test('meaningful URL parameters and anchors survive, while auth and tracking parameters are removed', () => {
  const archive = mergeCapture(createArchive({ capturedAt: first }), capture({
    pageUrl: `${item().url}?page=2&sort=created&utm_source=secret-one&access_token=secret-two#comment-12`,
    items: [item({ media: [{ type: 'image', url: 'https://picx.zhimg.com/file.png?width=1200&format=webp&Cookie=secret-three&shareId=secret-four#figure-2' }] })],
    comments: [comment({ author: { ...owner, url: `${owner.url}?tab=answers&api_key=secret-five#access_token=secret-six&section=about` } })],
  }));
  assert.equal(archive.captures[0].pageUrl, `${item().url}?page=2&sort=created#comment-12`);
  assert.equal(archive.items[0].media[0].url, 'https://picx.zhimg.com/file.png?width=1200&format=webp#figure-2');
  assert.equal(archive.comments[0].author.url, `${owner.url}?tab=answers#section=about`);
  assert.doesNotMatch(JSON.stringify(archive), /secret-/);
});

test('selected-item refresh never inherits a historical account-complete declaration', () => {
  const complete = item({ completeness: { body: 'complete', comments: 'complete' }, question: { id: '1', title: '技术测试标题', text: '', completeness: { title: 'complete', body: 'complete' } } });
  let archive = mergeCapture(createArchive({ owner, capturedAt: first }), capture({ items: [complete], comments: [comment({ completeness: { body: 'complete' } })], coverage: { scope: 'account', complete: true, hasMore: false } }));
  assert.equal(summarizeArchive(archive).isComplete, true);
  archive = mergeCapture(archive, capture({ capturedAt: second, items: [complete], comments: [comment({ completeness: { body: 'complete' } })], coverage: { scope: 'selected-items', complete: true, hasMore: false } }));
  assert.equal(summarizeArchive(archive).isComplete, false);
  assert.match(summarizeArchive(archive).warnings.join('\n'), /本轮仅采集选定作品/);
});

test('question records merge immutably, distinguish empty from unknown, and retain past observations', () => {
  const question = { id: '1', url: 'https://www.zhihu.com/question/1', title: 'TECHNICAL TITLE', text: '', completeness: { title: 'complete', body: 'complete' } };
  const original = createArchive({ owner, capturedAt: first });
  delete original.questions; // Archives made before independent question capture remain readable.
  const firstCapture = capture({ items: [item({ question })], comments: [], questions: [question] });
  let archive = mergeCapture(original, firstCapture);
  assert.equal(original.questions, undefined);
  assert.equal(archive.questions.length, 1);
  assert.equal(archive.questions[0].text, '');
  assert.equal(archive.questions[0].author, null);
  assert.deepEqual(mergeCapture(archive, firstCapture), archive);
  archive = mergeCapture(archive, capture({ capturedAt: second, items: [], comments: [], questions: [{ id: '1', title: 'TECHNICAL TITLE', text: null, completeness: { title: 'complete', body: 'unknown' } }] }));
  assert.equal(archive.questions[0].text, '');
  assert.equal(archive.questions[0].completeness.body, 'unknown');
  assert.equal(archive.questions[0].bodyCapturedAt, first);
  assert.deepEqual(archive.questions[0].versions.map(value => value.text), ['', null]);
  assert.equal(summarizeArchive(archive).unknownQuestionDescriptions, 1);
  assert.match(toMarkdown(archive), /原站明确返回空描述/);
  assert.match(toMarkdown(archive), /描述未取得/);
});

test('question metadata never copies private fields and source refresh preserves unrelated user annotations', () => {
  const archive = { ...createArchive({ owner, capturedAt: first }), localReview: { immutableFixture: true } };
  const updated = mergeCapture(archive, capture({ items: [], comments: [], questions: [{ id: '1', title: 'TECHNICAL TITLE', text: null, cookie: 'SECRET', author: { id: 'question-author', name: '', cookie: 'SECRET' } }] }));
  assert.deepEqual(updated.localReview, archive.localReview);
  assert.doesNotMatch(JSON.stringify(updated), /SECRET/);
  assert.equal(updated.questions[0].author.id, 'question-author');
  assert.equal(updated.questions[0].createdAt, null);
  assert.equal(updated.questions[0].text, null);
});

test('a known question description cannot hide an unknown question title in completeness reporting', () => {
  const question = { id: '1', title: '', text: '', completeness: { title: 'unknown', body: 'complete' } };
  const complete = item({ question, completeness: { body: 'complete', comments: 'complete' } });
  const archive = mergeCapture(createArchive({ owner, capturedAt: first }), capture({ items: [complete], questions: [question], comments: [], coverage: { scope: 'account', complete: true, hasMore: false } }));
  assert.equal(summarizeArchive(archive).unknownQuestionTitles, 1);
  assert.equal(summarizeArchive(archive).isComplete, false);
});
