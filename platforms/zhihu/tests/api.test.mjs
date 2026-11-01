import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSourceJSON, memberUrl, collectionUrl, detailUrl, rootCommentsUrl, childCommentsUrl, questionUrl, normalizeMember, normalizeItem, normalizeComment, normalizeQuestion, pageInfo } from '../src/api.mjs';
import { validateApiUrl } from '../src/transport.mjs';

// Structural fixtures only: empty bodies, identifiers, and markup. These are not discussion samples.
const author = { id: 'hash-account', name: '', url_token: 'account-token' };
const emptyItem = (overrides = {}) => ({ id: '9007199254740993999', type: 'answer', content: '', author, question: { id: '20', title: '' }, comment_count: 0, ...overrides });

test('JSON source tokens preserve large IDs before rounding without changing ordinary counts or quoted text', () => {
  const raw = parseSourceJSON('{"id":9007199254740993999,"negative":-9007199254740993999,"count":20,"fraction":0.5,"label":"9007199254740993999","nested":{"id":9007199254740993998}}');
  assert.equal(raw.id, '9007199254740993999');
  assert.equal(raw.nested.id, '9007199254740993998');
  assert.equal(raw.negative, '-9007199254740993999');
  assert.equal(raw.count, 20);
  assert.equal(raw.fraction, 0.5);
  assert.equal(raw.label, '9007199254740993999');
  assert.throws(() => parseSourceJSON({ id: 1 }), /原始 JSON/);
  assert.throws(() => parseSourceJSON('<html></html>'), SyntaxError);
});

test('URL builders cover member, all three collections/details, and separate root/child comments', () => {
  assert.equal(new URL(memberUrl('me')).pathname, '/api/v4/me');
  assert.equal(new URL(memberUrl('account-token')).pathname, '/api/v4/members/account-token');
  for (const type of ['answer', 'article', 'pin']) {
    assert.equal(new URL(collectionUrl('account-token', type)).pathname, `/api/v4/members/account-token/${type}s`);
    assert.equal(new URL(detailUrl(type, '123')).pathname, type === 'article' ? '/api/articles/123' : `/api/v4/${type}s/123`);
    assert.equal(new URL(rootCommentsUrl(type, '123')).pathname, `/api/v4/comment_v5/${type}s/123/root_comment`);
  }
  assert.equal(new URL(childCommentsUrl('9007199254740993999')).pathname, '/api/v4/comment_v5/comment/9007199254740993999/child_comment');
  assert.throws(() => detailUrl('question', '1'), /不支持/);
  assert.throws(() => collectionUrl('../other', 'answer'), /路径标识/);
  assert.equal(detailUrl('article', '9007199254740993999'), 'https://zhuanlan.zhihu.com/api/articles/9007199254740993999');
  assert.throws(() => detailUrl('article', 'article-id'), /十进制/);
  assert.match(new URL(detailUrl('pin', '3')).searchParams.get('include'), /content_html/);
  for (const url of [collectionUrl('account-token', 'answer'), detailUrl('answer', '123')]) {
    const include = new URL(url).searchParams.get('include').split(',');
    assert.ok(include.includes('question.detail'));
    assert.ok(include.includes('question.title'));
  }
});

test('member keeps account hash and public token separately; missing counts are unknown', () => {
  const value = normalizeMember({ ...author, answer_count: 0, articles_count: 2 });
  assert.equal(value.id, 'hash-account');
  assert.equal(value.token, 'account-token');
  assert.equal(value.url, 'https://www.zhihu.com/people/account-token');
  assert.deepEqual(value.counts, { answer: 0, article: 2, pin: null });
  assert.throws(() => normalizeMember({ name: '' }), /缺少/);
});

test('answer retains source IDs, question, timestamps, labels and semantic link parameters', () => {
  const value = normalizeItem(emptyItem({ created_time: 1790000000, updated_time: 1790000100, label_info: { text: '包含AI生成内容' }, content: '<p><a href="https://example.com/view?id=1&amp;utm_source=x">x</a></p>' }), 'answer');
  assert.equal(value.id, '9007199254740993999');
  assert.equal(value.question.id, '20');
  assert.equal(value.url, 'https://www.zhihu.com/question/20/answer/9007199254740993999');
  assert.equal(value.createdAt, new Date(1790000000000).toISOString());
  assert.deepEqual(value.sourceLabels, ['包含AI生成内容']);
  assert.match(value.text, /https:\/\/example.com\/view\?id=1/);
  assert.doesNotMatch(value.text, /utm_source/);
  assert.equal(value.completeness.comments, 'unknown');
});

test('already rounded numeric IDs are rejected and safe numeric IDs become strings', () => {
  assert.throws(() => normalizeItem(emptyItem({ id: 9007199254740994000 }), 'answer'), /精度/);
  assert.equal(normalizeItem(emptyItem({ id: 42 }), 'answer').id, '42');
  assert.throws(() => normalizeComment({ id: 9007199254740994000 }, { threadId: 'answer:42' }), /精度/);
});

test('HTML media and link-card titles survive while active markup and duplicate noscript are removed', () => {
  const value = normalizeItem(emptyItem({ content: '<p><img data-original="https://example.com/a.png" alt="" onerror="run()"><img></p><a href="https://example.com" data-text="x"><span></span></a><script>run()</script><noscript>duplicate</noscript><iframe src="https://example.com/embed"></iframe>' }), 'answer');
  assert.equal(value.media.length, 3);
  assert.match(value.text, /\[图片\] https:\/\/example.com\/a.png/);
  assert.match(value.text, /原接口未提供地址/);
  assert.match(value.text, /x \(https:\/\/example.com\/\)/);
  assert.doesNotMatch(value.html + value.text, /run\(\)|onerror|<script|<iframe|duplicate/);
});

test('article dates and pin content blocks are supported without inventing poll responses', () => {
  const article = normalizeItem({ id: '2', type: 'article', author, content: '', created: 1790000000, updated: 1790000100 }, 'article');
  assert.equal(article.url, 'https://zhuanlan.zhihu.com/p/2');
  assert.ok(article.createdAt);
  const pin = normalizeItem({ id: '3', type: 'pin', author, content: [{ type: 'text', content: '' }, { type: 'image', original_url: 'https://example.com/a.png' }, { type: 'poll', url: 'https://www.zhihu.com/pin/3' }] }, 'pin');
  assert.equal(pin.media.length, 1);
  assert.equal(pin.completeness.body, 'partial');
  assert.match(pin.text, /未转换的原站组件：poll/);
  assert.equal(pin.issues[0].code, 'pin-component-unconverted');
});

test('pin rendered HTML and text-block fallback retain observed bodies without scripts or credentials', () => {
  const rendered = normalizeItem({ id: '3', type: 'pin', author, content_html: '<p>STRUCTURAL HTML</p><img src="https://example.test/p.png?size=2&amp;token=PRIVATE"><script>unsafe()</script>', content: [{ type: 'text', content: 'STRUCTURAL BLOCK' }], comment_count: '0' }, 'pin');
  assert.match(rendered.text, /^STRUCTURAL HTML/);
  assert.doesNotMatch(rendered.text + rendered.html, /STRUCTURAL BLOCK|unsafe|PRIVATE/);
  assert.equal(rendered.media[0].url, 'https://example.test/p.png?size=2');
  assert.equal(rendered.completeness.body, 'complete');
  assert.equal(rendered.completeness.reportedCount, 0);
  const fallback = normalizeItem({ id: '3', type: 'pin', author, content_html: '', content: [{ type: 'text', text: 'STRUCTURAL <TEXT>' }] }, 'pin');
  assert.equal(fallback.text, 'STRUCTURAL <TEXT>');
  assert.match(fallback.html, /&lt;TEXT&gt;/);
  assert.equal(fallback.completeness.body, 'complete');
  assert.equal(normalizeItem({ id: '3', type: 'pin', author, content_html: '' }, 'pin').completeness.body, 'complete');
  assert.equal(normalizeItem({ id: '3', type: 'pin', author }, 'pin').completeness.body, 'unknown');
  assert.equal(normalizeItem({ id: '3', type: 'pin', author, content_html: '<p>STRUCTURAL</p>', is_truncated: true }, 'pin').completeness.body, 'partial');
});

test('excerpt-only content is partial, missing body is unknown, and moderation collapse alone does not truncate API content', () => {
  assert.equal(normalizeItem(emptyItem({ content: undefined, excerpt: '' }), 'answer').completeness.body, 'partial');
  assert.equal(normalizeItem(emptyItem({ content: undefined }), 'answer').completeness.body, 'unknown');
  assert.equal(normalizeItem(emptyItem({ is_collapsed: true }), 'answer').completeness.body, 'complete');
  assert.equal(normalizeItem(emptyItem({ is_truncated: true }), 'answer').completeness.body, 'partial');
  assert.equal(normalizeItem(emptyItem({ is_paid: true }), 'answer').completeness.body, 'unknown');
  assert.equal(normalizeItem(emptyItem({ paid_info: { status: 'unverified' } }), 'answer').completeness.body, 'unknown');
  assert.equal(normalizeItem(emptyItem({ paid_info: {} }), 'answer').completeness.body, 'complete');
  assert.equal(normalizeItem(emptyItem({ paid_info: { type: '', content: '', has_purchased: false } }), 'answer').completeness.body, 'complete');
  assert.equal(normalizeItem(emptyItem({ paid_info: { type: 'paid', content: '', has_purchased: false } }), 'answer').completeness.body, 'unknown');
  assert.equal(normalizeItem(emptyItem({ is_paid: true, paid_info: { type: '', content: '', has_purchased: false } }), 'answer').completeness.body, 'unknown');
});

test('comments preserve explicit reply IDs and nested author.member without importing child previews as complete', () => {
  const raw = parseSourceJSON('{"id":9007199254740993997,"content":"","reply_comment_id":9007199254740993996,"author":{"member":{"id":"hash","name":"","url_token":"token"}},"child_comment_count":2,"child_comments":[{"id":1}]}');
  const value = normalizeComment(raw, { threadId: 'answer:20', rootCommentId: '9007199254740993995' });
  assert.equal(value.sourceId, '9007199254740993997');
  assert.equal(value.parentCommentId, '9007199254740993996');
  assert.equal(value.rootCommentId, '9007199254740993995');
  assert.equal(value.author.id, 'hash');
  assert.equal(value.author.token, 'token');
  assert.equal(value.reportedChildCount, 2);
  assert.equal('child_comments' in value, false);
  assert.equal(normalizeComment({ id: '3', content: '', child_count: 7 }, { threadId: 'answer:20' }).reportedChildCount, 7);
  assert.equal(normalizeComment({ id: '3', content: '', child_comments: [{ id: '4' }] }, { threadId: 'answer:20' }).reportedChildCount, null);
});

test('root context and reply author never fabricate a direct parent; partial date does not acquire a year', () => {
  const value = normalizeComment({ id: '2', content: '', created_time: '10-28', reply_to_author: { member: author } }, { threadId: 'answer:20', rootCommentId: '1' });
  assert.equal(value.parentCommentId, null);
  assert.equal(value.rootCommentId, '1');
  assert.equal(value.createdAt, null);
  assert.equal(value.createdAtText, '10-28');
  assert.equal(value.issues[0].code, 'direct-parent-unknown');
  assert.throws(() => normalizeComment({ id: '2', root_comment_id: '3' }, { threadId: 'answer:20', rootCommentId: '1' }), /不一致/);
});

test('v5 reply_root_comment_id is retained and conflicting root evidence rejects the response', () => {
  const value = normalizeComment({ id: '3', content: '', reply_root_comment_id: '1', reply_comment_id: '2' }, { threadId: 'pin:20' });
  assert.equal(value.rootCommentId, '1');
  assert.equal(value.parentCommentId, '2');
  assert.throws(() => normalizeComment({ id: '3', content: '', reply_root_comment_id: '4' }, { threadId: 'article:20', rootCommentId: '1' }), /不一致/);
  assert.throws(() => normalizeComment({ id: '3', content: '', reply_root_comment_id: '1', root_comment_id: '2' }, { threadId: 'answer:20' }), /不一致/);
  assert.equal(normalizeComment({ id: '3', content: '', reply_root_comment_id: '0' }, { threadId: 'pin:20' }).rootCommentId, '3');
});

test('pagination trusts explicit end flags, preserves opaque next offsets, and never infers end from an empty page', () => {
  const next = 'http://www.zhihu.com/api/v4/comment_v5/answers/1/root_comment?limit=10&offset=abc_123&order_by=ts';
  const page = pageInfo({ data: [], paging: { is_end: false, next, totals: 20 } });
  assert.equal(page.isEnd, false);
  assert.equal(page.next, next.replace('http:', 'https:'));
  assert.equal(page.total, 20);
  assert.deepEqual(pageInfo({ data: [], paging: { is_end: true } }), { data: [], next: null, isEnd: true, total: null });
  for (const raw of [{ data: [] }, { data: [], paging: {} }, { data: [], paging: { is_end: false } }, { data: [], paging: { is_end: 'true' } }]) assert.throws(() => pageInfo(raw), /分页/);
  assert.throws(() => pageInfo({ data: [], paging: { is_end: false, next: 'https://example.com/api/v4/x' } }), /范围/);
});

test('HTTP member and comment next pages become HTTPS before entering the strict transport', () => {
  const paths = [
    '/api/v4/members/account-token/answers', '/api/v4/members/account-token/articles', '/api/v4/members/account-token/pins',
    '/api/v4/comment_v5/answers/123/root_comment', '/api/v4/comment_v5/articles/123/root_comment',
    '/api/v4/comment_v5/pins/123/root_comment', '/api/v4/comment_v5/comment/123/child_comment',
  ];
  for (const path of paths) {
    const next = `http://www.zhihu.com${path}?order_by=created&include=question.detail%2Cquestion.title&limit=20&offset=20`;
    const raw = { data: [], paging: { is_end: false, next } };
    const normalized = pageInfo(raw).next;
    assert.equal(normalized, next.replace(/^http:/, 'https:'));
    assert.equal(validateApiUrl(normalized), normalized);
    assert.equal(raw.paging.next, next, 'the original pagination observation stays unchanged');
  }
  for (const next of [
    'http://other.zhihu.com/api/v4/members/account-token/answers',
    'http://www.zhihu.com.evil.test/api/v4/members/account-token/answers',
    'http://www.zhihu.com:8080/api/v4/members/account-token/answers',
    'http://www.zhihu.com/settings', 'http://www.zhihu.com/api/v3/members/account-token/answers',
    'http://user@www.zhihu.com/api/v4/members/account-token/answers',
  ]) assert.throws(() => pageInfo({ data: [], paging: { is_end: false, next } }), /范围/);
});

test('API errors are surfaced rather than normalized as empty accounts or pages', () => {
  assert.throws(() => normalizeMember({ error: { message: 'secret-source-message' } }), error => /接口返回错误/.test(error.message) && !/secret/.test(error.message));
  assert.throws(() => pageInfo({ error: { message: 'secret-source-message' } }), error => /接口返回错误/.test(error.message) && !/secret/.test(error.message));
  assert.throws(() => parseSourceJSON('<html>secret-source-message</html>'), error => error instanceof SyntaxError && !/secret/.test(error.message));
});

test('empty placeholder reply authors do not fabricate an unknown root or a reply target', () => {
  for (const reply_to_author of [{}, { member: {} }, { id: 0 }, { member: { id: '0' } }]) {
    const value = normalizeComment({ id: '1', content: '', reply_to_author }, { threadId: 'answer:20' });
    assert.equal(value.replyToAuthor, null);
    assert.equal(value.rootCommentId, '1');
    assert.equal(value.issues.length, 0);
  }
});

test('credential-like query parameters and URL fragments do not enter saved text or HTML', () => {
  const value = normalizeItem(emptyItem({ content: '<a href="https://example.com/?id=1&amp;api_key=secret1&amp;csrf_token=secret2&amp;authToken=secret3#access_token=secret4">x</a><img src="https://example.com/a.png?apiKey=secret5#section">' }), 'answer');
  assert.doesNotMatch(JSON.stringify(value), /secret[1-5]/);
  assert.match(value.text, /\?id=1/);
  assert.match(value.media[0].url, /#section$/);
});

test('question title and description are separate; empty detail is known while omitted detail stays unknown', () => {
  assert.equal(new URL(questionUrl('9007199254740993999')).pathname, '/api/v4/questions/9007199254740993999');
  const unknown = normalizeQuestion({ id: '10', title: 'STRUCTURAL FIXTURE' });
  assert.equal(unknown.title, 'STRUCTURAL FIXTURE');
  assert.equal(unknown.text, null);
  assert.equal(unknown.completeness.body, 'unknown');
  assert.equal(unknown.author, null);
  assert.equal(unknown.createdAt, null);
  const empty = normalizeQuestion({ id: '10', title: '', detail: '' });
  assert.equal(empty.text, '');
  assert.equal(empty.completeness.body, 'complete');
  const excerpt = normalizeQuestion({ id: '10', excerpt: '<p>STRUCTURAL FIXTURE</p>' });
  assert.equal(excerpt.text, 'STRUCTURAL FIXTURE');
  assert.equal(excerpt.completeness.body, 'partial');
  assert.equal(excerpt.completeness.title, 'unknown');
  assert.throws(() => normalizeQuestion({ id: '10', type: 'answer', detail: '' }), /类型/);
});

test('question description preserves only observed source metadata and inert rich-text content', () => {
  const question = normalizeQuestion({ id: '9007199254740993999', title: 'STRUCTURAL TITLE', detail: '<p>STRUCTURAL BODY</p><img src="https://picx.zhimg.com/a.png"><script>unsafe()</script>', author: { id: 'different-source-author', name: '' }, created: 1790000000 });
  assert.equal(question.title, 'STRUCTURAL TITLE');
  assert.match(question.text, /^STRUCTURAL BODY/);
  assert.match(question.text, /图片/);
  assert.doesNotMatch(question.html, /script|unsafe/);
  assert.equal(question.author.id, 'different-source-author');
  assert.equal(question.updatedAt, null);
  assert.equal(question.createdAt, new Date(1790000000000).toISOString());
  const answer = normalizeItem(emptyItem({ question: { id: '10', title: 'STRUCTURAL TITLE' } }), 'answer');
  assert.equal(answer.question.text, null);
  assert.equal(answer.question.completeness.body, 'unknown');
  assert.notEqual(answer.text, answer.question.title);
});
