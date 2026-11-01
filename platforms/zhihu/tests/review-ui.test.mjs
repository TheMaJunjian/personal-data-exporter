import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { startReview, validateArchive, validateRelations } from '../review.mjs';
import { createOverrides, getRelations, applyRelation, resetRelation, applyRelationBatch, undoRelationBatch } from '../src/relations.mjs';

const html = await readFile(new URL('../review.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../review.css', import.meta.url), 'utf8');
// Empty structural fixtures exercise the editor; no discussion content is fabricated.
function fixture() {
  return {
    archive: { format: 'gonglun-zhihu-archive', version: 1, provenance: { method: 'local-browser-capture' },
      items: [{ id: '10', type: 'answer', text: '', title: '', author: { name: '' }, url: 'https://www.zhihu.com/answer/10' }],
      comments: [{ id: '1', sourceId: '1', threadId: 'answer:10', text: '', rootCommentId: '2', author: { name: '' }, issues: [{ code: 'direct-parent-unknown', message: '' }] }, { id: '2', sourceId: '2', threadId: 'answer:10', text: '', rootCommentId: '2', author: { name: '' }, issues: [] }],
    },
    relations: { csrfToken: 'structural-test-token', relations: [{ threadId: 'answer:10', commentId: '1', originalParentCommentId: null, effectiveParentCommentId: null, source: 'unknown', needsReview: true }, { threadId: 'answer:10', commentId: '2', originalParentCommentId: null, effectiveParentCommentId: null, source: 'original', needsReview: false }] },
    overrides: { format: 'gonglun-zhihu-overrides', version: 1, revisions: [] },
  };
}
function harness(data = fixture(), failure = false, warning = '') {
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:7431/' });
  const calls = [];
  const fetch = async (path, options = {}) => {
    calls.push({ path, options });
    if (path === '/api/relations' && ['POST', 'DELETE'].includes(options.method)) {
      if (failure) return { ok: false, json: async () => ({ error: '关系调整形成循环，请重新选择。' }) };
      const body = JSON.parse(options.body);
      const row = data.relations.relations.find(value => value.commentId === body.commentId && value.threadId === body.threadId);
      if (options.method === 'POST') {
        row.source = 'manual'; row.effectiveParentCommentId = body.parentCommentId; row.needsReview = false; row.revisionId = 'revision-1';
        data.overrides.revisions.push({ id: 'revision-1', threadId: body.threadId, commentId: body.commentId, parentCommentId: body.parentCommentId, note: body.note, action: 'set', createdAt: '2026-11-01T01:00:00Z' });
      } else {
        row.source = 'unknown'; row.effectiveParentCommentId = row.originalParentCommentId; row.needsReview = true; row.revisionId = 'revision-2';
        data.overrides.revisions.push({ id: 'revision-2', threadId: body.threadId, commentId: body.commentId, action: 'reset', createdAt: '2026-11-01T01:01:00Z' });
      }
      return { ok: true, json: async () => ({ ...structuredClone(data.relations), ...(warning ? { warning } : {}) }) };
    }
    return { ok: true, json: async () => structuredClone(data[path === '/api/archive' ? 'archive' : path === '/api/relations' ? 'relations' : 'overrides']) };
  };
  const app = startReview(dom.window.document, { fetch });
  return { dom, doc: dom.window.document, calls, app, data };
}
async function settle(predicate) {
  for (let count = 0; count < 30; count++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('UI did not finish the requested operation');
}

test('editor renders source and current relations, scopes parent choices, and distinguishes historical browser observations', async () => {
  const { doc, app } = harness();
  assert.equal(await app.ready, true);
  assert.equal(doc.querySelectorAll('.work-button').length, 1);
  assert.equal(doc.querySelectorAll('.comment-card').length, 2);
  assert.match(doc.getElementById('effective-parent').textContent, /待确认/);
  const values = [...doc.getElementById('parent-select').options].map(value => value.value);
  assert.ok(values.includes('parent:2'));
  assert.ok(values.includes('__top__'));
  assert.ok(values.includes('__original__'));
  assert.ok(!values.includes('parent:1'));
  assert.match(doc.getElementById('provenance').textContent, /此前保存的浏览器页面观察/);
  assert.equal(doc.querySelector('[href="/api/export"]').getAttribute('download'), 'zhihu-reviewed.json');
  assert.ok(css.length > 0);
});

test('clicking save and reset sends same-origin requests with CSRF and keeps original relationships', async () => {
  const { doc, app, calls, dom } = harness();
  await app.ready;
  doc.getElementById('parent-select').value = 'parent:2';
  doc.getElementById('relation-note').value = '';
  doc.getElementById('relation-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await settle(() => doc.getElementById('save-status').textContent.includes('关系已保存'));
  const posted = calls.find(value => value.options.method === 'POST');
  assert.deepEqual(JSON.parse(posted.options.body), { threadId: 'answer:10', commentId: '1', parentCommentId: '2', note: '' });
  assert.equal(posted.options.headers['X-Review-Token'], 'structural-test-token');
  assert.equal(posted.options.credentials, 'same-origin');
  assert.match(doc.getElementById('effective-parent').textContent, /第2条.*手动确认/);
  assert.match(doc.getElementById('original-parent').textContent, /未明确/);
  doc.getElementById('reset-relation').click();
  await settle(() => doc.getElementById('save-status').textContent.includes('已恢复原始关系'));
  const reset = calls.find(value => value.options.method === 'DELETE');
  assert.deepEqual(JSON.parse(reset.options.body), { threadId: 'answer:10', commentId: '1' });
  assert.match(doc.getElementById('effective-parent').textContent, /待确认/);
  assert.match(doc.getElementById('history-title').textContent, /2/);
});

test('top-level confirmation posts explicit null and pending filter reflects saved results', async () => {
  const { doc, app, calls, dom } = harness();
  await app.ready;
  doc.getElementById('only-pending').checked = true;
  doc.getElementById('only-pending').dispatchEvent(new dom.window.Event('change'));
  assert.equal(doc.querySelectorAll('.comment-card').length, 1);
  doc.getElementById('parent-select').value = '__top__';
  doc.getElementById('relation-form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle(() => doc.getElementById('save-status').textContent.includes('关系已保存'));
  assert.equal(JSON.parse(calls.find(value => value.options.method === 'POST').options.body).parentCommentId, null);
  assert.equal(doc.querySelectorAll('.comment-card').length, 0);
  assert.match(doc.getElementById('effective-parent').textContent, /直接回复作品.*手动确认/);
});

test('save errors preserve the editable selection and show the validation message', async () => {
  const { doc, app, dom } = harness(fixture(), true);
  await app.ready;
  doc.getElementById('parent-select').value = 'parent:2';
  doc.getElementById('relation-note').value = 'x';
  doc.getElementById('relation-form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle(() => doc.getElementById('save-status').classList.contains('is-error'));
  assert.match(doc.getElementById('save-status').textContent, /形成循环/);
  assert.equal(doc.getElementById('relation-note').value, 'x');
  assert.equal(doc.getElementById('parent-select').value, 'parent:2');
  assert.equal(doc.getElementById('save-relation').disabled, false);
});

test('successful saves still display derived-export warnings without claiming that the adjustment failed', async () => {
  const warning = '调整已保存，但整理结果文件暂未更新，请重新下载。';
  const { doc, app, dom } = harness(fixture(), false, warning);
  await app.ready;
  doc.getElementById('parent-select').value = '__top__';
  doc.getElementById('relation-form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle(() => doc.getElementById('save-status').textContent.includes(warning));
  assert.match(doc.getElementById('save-status').textContent, /关系已保存/);
  assert.match(doc.getElementById('effective-parent').textContent, /手动确认/);
});

test('source HTML, names, titles, notes and source URLs cannot inject markup or external images', async () => {
  const data = fixture();
  const attack = '<img src="https://example.com/a.png" onerror="alert(1)"><script>alert(1)</script>';
  data.archive.items[0].title = attack;
  data.archive.items[0].text = attack;
  data.archive.items[0].url = 'javascript:alert(1)';
  data.archive.comments[0].text = attack;
  data.archive.comments[0].html = attack;
  data.archive.comments[0].author.name = attack;
  const { doc, app } = harness(data);
  await app.ready;
  assert.equal(doc.querySelectorAll('img,iframe,[onerror]').length, 0);
  assert.equal(doc.querySelectorAll('script').length, 1);
  assert.equal(doc.getElementById('source-link').hidden, true);
  assert.equal(doc.getElementById('selected-text').textContent, attack);
  assert.match(doc.getElementById('work-list').textContent, /<img/);
  assert.equal(doc.querySelectorAll('[style],script:not([src])').length, 0);
});

test('invalid payloads fail visibly and do not enable relation editing', async () => {
  assert.throws(() => validateArchive({ items: [], comments: [] }), /格式/);
  assert.throws(() => validateRelations({ relations: [] }), /保存凭据/);
  const data = fixture(); data.relations.relations[0].needsReview = 'yes';
  const { doc, app } = harness(data);
  assert.equal(await app.ready, false);
  assert.equal(doc.getElementById('error').hidden, false);
  assert.match(doc.getElementById('error').textContent, /格式不完整/);
  assert.equal(doc.getElementById('relation-form').hidden, true);
});

function batchFixture({ unknown = false, secondThread = false } = {}) {
  const archive = { format: 'gonglun-zhihu-archive', version: 1, provenance: { method: 'authenticated-api-crawl' }, items: [{ id: '10', type: 'answer', text: '', title: '' }], comments: [] };
  for (let index = 1; index <= 4; index++) {
    const id = `900719925474099300${index}`;
    const uncertain = unknown && [1, 3].includes(index);
    archive.comments.push({ id, sourceId: id, threadId: 'answer:10', text: '', author: { name: '' }, rootCommentId: uncertain ? '9007199254740993002' : id, parentCommentId: null, replyToAuthor: null, issues: uncertain ? [{ code: 'direct-parent-unknown', message: '' }] : [] });
  }
  if (secondThread) {
    archive.items.push({ id: '20', type: 'article', title: '', text: '' });
    archive.comments.push({ id: '21', sourceId: '21', threadId: 'article:20', text: '', author: { name: '' }, rootCommentId: '21', parentCommentId: null, replyToAuthor: null, issues: [] });
  }
  return archive;
}
function batchHarness(archive = batchFixture(), initial = createOverrides()) {
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:7431/' });
  const calls = [];
  let overrides = initial;
  const fetch = async (path, options = {}) => {
    calls.push({ path, options });
    try {
      let result;
      if (options.method === 'POST' || options.method === 'DELETE') {
        const body = JSON.parse(options.body);
        const previousCount = overrides.revisions.length;
        overrides = path.endsWith('/undo-batch') ? undoRelationBatch(archive, overrides, body)
          : path.endsWith('/batch') ? applyRelationBatch(archive, overrides, body)
            : options.method === 'DELETE' ? resetRelation(archive, overrides, body) : applyRelation(archive, overrides, body);
        result = { relations: getRelations(archive, overrides), csrfToken: 'structural-test-token', ...(path.endsWith('batch') ? { batchId: overrides.revisions.length > previousCount ? overrides.revisions.at(-1).batchId : null } : {}) };
      } else result = path === '/api/archive' ? archive : path === '/api/overrides' ? overrides : { relations: getRelations(archive, overrides), csrfToken: 'structural-test-token' };
      return { ok: true, json: async () => structuredClone(result) };
    } catch (error) { return { ok: false, json: async () => ({ error: error.message }) }; }
  };
  const doc = dom.window.document;
  const app = startReview(doc, { fetch });
  const select = index => {
    const checkbox = doc.querySelectorAll('.comment-checkbox')[index];
    checkbox.checked = true; checkbox.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  return { doc, dom, calls, app, select, archive, current: () => ({ overrides, relations: getRelations(archive, overrides) }) };
}

test('display numbers follow full thread order, remain stable under filtering, and restart for another thread', async () => {
  const { doc, dom, app, calls } = batchHarness(batchFixture({ unknown: true, secondThread: true }));
  await app.ready;
  assert.deepEqual([...doc.querySelectorAll('.comment-number')].map(node => node.textContent), ['1', '2', '3', '4']);
  assert.doesNotMatch(doc.querySelector('.comment-select').textContent, /900719925474099/);
  assert.match(doc.querySelector('.comment-card .source-details').textContent, /9007199254740993001/);
  assert.match(doc.getElementById('parent-select').options[2].textContent, /第2条/);
  doc.getElementById('only-pending').checked = true;
  doc.getElementById('only-pending').dispatchEvent(new dom.window.Event('change'));
  assert.deepEqual([...doc.querySelectorAll('.comment-number')].map(node => node.textContent), ['1', '3']);
  doc.querySelectorAll('.work-button')[1].click();
  doc.getElementById('only-pending').checked = false;
  doc.getElementById('only-pending').dispatchEvent(new dom.window.Event('change'));
  assert.deepEqual([...doc.querySelectorAll('.comment-number')].map(node => node.textContent), ['1']);
  assert.equal(calls.filter(value => value.options.method).length, 0);
});

test('explicit sequence action uses full order despite pending filter and preserves known/manual relationships', async () => {
  const archive = batchFixture({ unknown: true });
  const original = structuredClone(archive);
  const manual = applyRelation(archive, createOverrides(), { threadId: 'answer:10', commentId: '9007199254740993004', parentCommentId: '9007199254740993002' });
  const { doc, dom, app, calls, current } = batchHarness(archive, manual);
  await app.ready;
  doc.getElementById('only-pending').checked = true;
  doc.getElementById('only-pending').dispatchEvent(new dom.window.Event('change'));
  doc.getElementById('build-sequence').click();
  await settle(() => doc.getElementById('batch-status').textContent.includes('补齐未知关系'));
  const request = calls.find(value => value.path === '/api/relations/batch');
  assert.deepEqual(JSON.parse(request.options.body), { threadId: 'answer:10', mode: 'sequence' });
  assert.equal(request.options.headers['X-Review-Token'], 'structural-test-token');
  const rows = current().relations;
  assert.deepEqual(rows[0].effectiveParentCommentIds, []);
  assert.equal(rows[0].method, 'sequence');
  assert.equal(rows[1].source, 'original');
  assert.deepEqual(rows[2].effectiveParentCommentIds, ['9007199254740993002']);
  assert.equal(rows[3].method, 'manual');
  assert.deepEqual(rows[3].effectiveParentCommentIds, ['9007199254740993002']);
  assert.equal(doc.getElementById('build-sequence').disabled, true);
  assert.match(doc.getElementById('sequence-help').textContent, /没有待补齐/);
  assert.equal(doc.getElementById('undo-batch').disabled, false);
  assert.deepEqual(archive, original);
});

test('source and target collections save every cross-set relation in one batch and undo restores original records', async () => {
  const { doc, app, calls, select, current, archive } = batchHarness();
  const original = structuredClone(archive);
  await app.ready;
  select(2); select(3); doc.getElementById('add-sources').click();
  select(0); select(1); doc.getElementById('add-targets').click();
  assert.equal(doc.querySelectorAll('#source-set .relation-chip').length, 2);
  assert.equal(doc.querySelectorAll('#target-set .relation-chip').length, 2);
  assert.match(doc.getElementById('set-summary').textContent, /共 4 个回复关系/);
  assert.equal(calls.filter(value => value.options.method).length, 0);
  doc.getElementById('save-sets').click();
  await settle(() => doc.getElementById('batch-status').textContent.includes('全部回复关系已保存'));
  const posts = calls.filter(value => value.path === '/api/relations/batch');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].options.body), { threadId: 'answer:10', mode: 'sets', sourceCommentIds: ['9007199254740993003', '9007199254740993004'], targetCommentIds: ['9007199254740993001', '9007199254740993002'] });
  assert.deepEqual(current().relations[2].effectiveParentCommentIds, ['9007199254740993001', '9007199254740993002']);
  doc.querySelectorAll('.comment-select')[2].click();
  assert.match(doc.getElementById('effective-parent').textContent, /第1条.*第2条/);
  assert.doesNotMatch(doc.getElementById('effective-parent').textContent, /直接回复作品/);
  assert.equal(doc.getElementById('parent-select').value, '__multiple__');
  assert.equal(doc.getElementById('save-relation').disabled, true);
  assert.equal(doc.getElementById('undo-batch').disabled, false);
  doc.getElementById('undo-batch').click();
  await settle(() => doc.getElementById('batch-status').textContent.includes('已撤销本次批量'));
  assert.ok(current().relations.every(row => row.source === 'original'));
  assert.equal(doc.getElementById('undo-batch').disabled, true);
  assert.deepEqual(archive, original);
});

test('comments already in endpoint sets cannot be staged again and changing thread clears all collections', async () => {
  const { doc, app, calls, select } = batchHarness(batchFixture({ secondThread: true }));
  await app.ready;
  select(0); doc.getElementById('add-sources').click();
  select(0);
  assert.equal(doc.querySelectorAll('#staged-set .relation-chip').length, 0);
  assert.equal(doc.querySelector('.comment-checkbox').checked, false);
  assert.match(doc.getElementById('batch-status').textContent, /先从集合移除/);
  select(1); doc.getElementById('add-targets').click();
  assert.equal(doc.querySelectorAll('#target-set .relation-chip').length, 1);
  assert.equal(doc.getElementById('save-sets').disabled, false);
  doc.querySelector('#target-set .chip-remove').click();
  assert.equal(doc.getElementById('save-sets').disabled, true);
  select(2);
  doc.querySelectorAll('.work-button')[1].click();
  assert.equal(doc.querySelectorAll('.relation-chip').length, 0);
  assert.match(doc.getElementById('selection-count').textContent, /0/);
  assert.equal(calls.filter(value => value.options.method).length, 0);
});

test('later manual edits disable whole-batch undo instead of overwriting them', async () => {
  const { doc, dom, app, select } = batchHarness();
  await app.ready;
  select(2); select(3); doc.getElementById('add-sources').click();
  select(0); doc.getElementById('add-targets').click();
  doc.getElementById('save-sets').click();
  await settle(() => doc.getElementById('batch-status').textContent.includes('全部回复关系已保存'));
  doc.querySelectorAll('.comment-select')[2].click();
  doc.getElementById('parent-select').value = '__top__';
  doc.getElementById('parent-select').dispatchEvent(new dom.window.Event('change'));
  doc.getElementById('relation-form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle(() => doc.getElementById('save-status').textContent.includes('关系已保存'));
  assert.equal(doc.getElementById('undo-batch').disabled, true);
  assert.match(doc.getElementById('undo-help').textContent, /后续调整/);
});

test('right workbench shows removable staged comments and transfers them into endpoint sets before saving', async () => {
  const { doc, app, calls } = batchHarness();
  await app.ready;
  assert.equal(doc.querySelector('.comments-panel .set-builder'), null);
  assert.ok(doc.querySelector('.editor-panel .set-builder #staged-set'));
  assert.equal(doc.querySelector('.relation-type').textContent, '回复');
  assert.ok(doc.querySelector('.set-builder').compareDocumentPosition(doc.querySelector('#relation-form')) & 4);
  const author = doc.querySelector('.comment-select');
  author.click();
  assert.match(doc.querySelector('#staged-set .relation-chip').textContent, /第1条/);
  assert.equal(doc.querySelector('.comment-checkbox').checked, true);
  assert.equal(doc.querySelector('.comment-select'), author);
  author.click();
  assert.equal(doc.querySelectorAll('#staged-set .relation-chip').length, 0);
  author.click();
  doc.querySelector('#staged-set .chip-remove').click();
  assert.equal(doc.querySelector('.comment-checkbox').checked, false);
  doc.querySelectorAll('.comment-select')[1].click();
  doc.getElementById('add-targets').click();
  assert.equal(doc.querySelectorAll('#staged-set .relation-chip').length, 0);
  assert.match(doc.querySelector('#target-set .relation-chip').textContent, /第2条/);
  assert.equal(calls.filter(value => value.options.method).length, 0);
});

test('a real two-click sequence keeps reading nodes stable and double click clears all unsaved sets only', async () => {
  const { doc, dom, app, calls, select, current } = batchHarness();
  await app.ready;
  select(0); doc.getElementById('add-sources').click();
  select(1); doc.getElementById('add-targets').click();
  const body = doc.querySelectorAll('.comment-card > .source-text')[2];
  body.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 1 }));
  assert.equal(doc.querySelectorAll('#staged-set .relation-chip').length, 1);
  assert.equal(doc.querySelectorAll('.comment-card > .source-text')[2], body);
  body.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 2 }));
  body.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, detail: 2 }));
  assert.equal(doc.querySelectorAll('.relation-chip').length, 0);
  assert.ok([...doc.querySelectorAll('.comment-checkbox')].every(input => !input.checked));
  assert.match(doc.getElementById('batch-status').textContent, /已保存的回复关系未变/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(doc.querySelectorAll('.relation-chip').length, 0);
  assert.ok(current().relations.every(row => row.source === 'original'));
  assert.equal(calls.filter(value => value.options.method).length, 0);
});

test('double click ignores reading controls and original details, while blank reading space clears sets', async () => {
  const { doc, dom, app, calls, select } = batchHarness();
  await app.ready;
  select(0); doc.getElementById('add-sources').click(); select(1);
  for (const node of [doc.querySelector('.comment-checkbox'), doc.querySelector('.comment-select'), doc.querySelector('.source-details summary'), doc.querySelector('#item-text'), doc.querySelector('#build-sequence')]) {
    node.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    assert.equal(doc.querySelectorAll('.relation-chip').length, 2);
  }
  doc.querySelector('.comment-list').dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, detail: 2 }));
  assert.equal(doc.querySelectorAll('.relation-chip').length, 0);
  assert.equal(calls.filter(value => value.options.method).length, 0);
});

test('selecting reading text and following relation jumps never adds a candidate', async () => {
  const archive = batchFixture();
  archive.comments[2].parentCommentId = archive.comments[0].id;
  const { doc, dom, app, calls } = batchHarness(archive);
  await app.ready;
  const text = doc.querySelector('.comment-card > .source-text');
  const range = doc.createRange(); range.selectNodeContents(text);
  dom.window.getSelection().addRange(range);
  text.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 1 }));
  assert.equal(doc.querySelectorAll('#staged-set .relation-chip').length, 0);
  dom.window.getSelection().removeAllRanges();
  doc.querySelector('.relation-jump').click();
  assert.equal(doc.querySelectorAll('#staged-set .relation-chip').length, 0);
  assert.match(doc.getElementById('selected-author').textContent, /第1条/);
  assert.equal(calls.filter(value => value.options.method).length, 0);
});
