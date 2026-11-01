import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuestionPage } from '../src/question-page.mjs';
import { createArchive, mergeCapture } from '../src/archive.mjs';
import { questionPageUrl } from '../src/api.mjs';

// Protocol fixtures only, never exported as real discussion content.
const id = '9007199254740993999';
const url = questionPageUrl(id);
const head = `<link rel="canonical" href="${url}"><h1 class="QuestionHeader-title">TECHNICAL TITLE</h1>`;
const initial = record => `<script id="js-initialData" type="text/json">${JSON.stringify({ initialState: { entities: { questions: { [id]: { id, ...record } } } } }).replace(/</g, '\\u003c')}</script>`;

test('initialState detail is exact and inert, with original large numeric IDs retained', () => {
  const html = initial({ title: 'TECHNICAL TITLE', detail: '<p>TECHNICAL BODY</p><script>globalThis.executed=true</script>', author: { id: 'source-author', name: '' } }).replace(`"id":"${id}"`, `"id":${id}`);
  const value = parseQuestionPage(html, { id });
  assert.equal(value.id, id); assert.equal(value.text, 'TECHNICAL BODY');
  assert.equal(value.author.id, 'source-author'); assert.equal(value.createdAt, null);
  assert.equal(value.completeness.body, 'complete');
  assert.deepEqual(value.source, { kind: 'question-html', url, locator: 'initialState' });
  assert.doesNotMatch(value.html, /script|executed/); assert.equal(globalThis.executed, undefined);
});

test('SSR question detail and explicitly empty descriptions remain distinct from absent descriptions', () => {
  const html = `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { question: { id, title: '', detail: '' } } } })}</script>`;
  const empty = parseQuestionPage(html, { id });
  assert.equal(empty.text, ''); assert.equal(empty.completeness.body, 'complete'); assert.equal(empty.source.locator, 'ssr-json');
  const unknown = parseQuestionPage(initial({ title: '', excerpt: 'TECHNICAL SUMMARY' }), { id });
  assert.equal(unknown.text, null); assert.equal(unknown.completeness.body, 'unknown');
  assert.equal(unknown.author, null); assert.equal(unknown.createdAt, null);
});

test('meta descriptions, answer content and unrelated Question entities cannot become the question body', () => {
  const unknown = parseQuestionPage(`${head}<meta name="description" content="TECHNICAL SUMMARY"><div class="AnswerItem"><div class="RichText">TECHNICAL ANSWER</div></div>`, { id });
  assert.equal(unknown.text, null); assert.equal(unknown.completeness.body, 'unknown');
  assert.throws(() => parseQuestionPage(initial({ id: '99', title: '', detail: 'WRONG' }), { id }), /未提供可核实/);
  assert.throws(() => parseQuestionPage(`<link rel="canonical" href="https://www.zhihu.com/question/99">${initial({ detail: '' })}`, { id }), /编号/);
  assert.throws(() => parseQuestionPage(head, { id, url: 'https://www.zhihu.com/question/99' }), /地址/);
});

test('QuestionHeader description nodes preserve text conservatively and an empty DOM placeholder is not a known-empty description', () => {
  const full = parseQuestionPage(`${head}<div class="QuestionHeader-detail"><span class="RichText"><p>TECHNICAL A</p><p>TECHNICAL B</p></span></div>`, { id });
  assert.equal(full.text, 'TECHNICAL A\n\nTECHNICAL B'); assert.equal(full.source.locator, 'question-header-dom');
  assert.equal(full.completeness.body, 'partial');
  const empty = parseQuestionPage(`${head}<div class="QuestionHeader-detail"><span class="RichText"></span></div>`, { id });
  assert.equal(empty.text, null); assert.equal(empty.completeness.body, 'unknown');
  const partial = parseQuestionPage(`${head}<div class="QuestionHeader-detail isCollapsed"><span class="RichText">TECHNICAL PART</span></div>`, { id });
  assert.equal(partial.completeness.body, 'partial');
});

test('challenge and unrecognizable pages stop instead of being normalized as empty descriptions', () => {
  for (const html of ['<title>知乎安全验证</title>', '<iframe src="/captcha"></iframe>']) assert.throws(() => parseQuestionPage(html, { id }), error => error.code === 'question-page-challenge');
  assert.throws(() => parseQuestionPage('<html><title>请登录</title></html>', { id }), error => error.code === 'question-html-unrecognized');
});

test('question HTML sources and old complete text survive versioned refresh without relabeling old observations', () => {
  const owner = { id: 'owner', name: '' };
  let archive = createArchive({ owner, capturedAt: '2026-01-01T00:00:00Z', method: 'authenticated-api-crawl' });
  archive = mergeCapture(archive, { owner, capturedAt: '2026-01-01T00:00:01Z', method: 'authenticated-html-crawl', pageUrl: url, items: [], comments: [], questions: [parseQuestionPage(initial({ detail: 'TECHNICAL BODY' }), { id })] });
  archive = mergeCapture(archive, { owner, capturedAt: '2026-01-01T00:00:02Z', method: 'authenticated-browser-crawl', pageUrl: url, items: [], comments: [], questions: [parseQuestionPage(initial({ title: '' }), { id, sourceKind: 'question-browser' })] });
  assert.equal(archive.questions[0].text, 'TECHNICAL BODY');
  assert.equal(archive.questions[0].completeness.body, 'unknown');
  assert.equal(archive.questions[0].versions[0].source.kind, 'question-html');
  assert.equal(archive.questions[0].versions[1].source.kind, 'question-browser');
  assert.equal(archive.questions[0].versions[1].text, null);
  assert.ok(archive.provenance.methods.includes('authenticated-html-crawl'));
});
