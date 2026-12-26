import test from 'node:test';
import assert from 'node:assert/strict';
import { classificationDescendants, indexGlobalSourceTypes } from '../scripts/view-hierarchy.mjs';

// Empty technical membership fixtures, never generated discussion/source records.
function fixture() {
  const classify = (id, targets) => ({ id, relationType: 'CLASSIFY', payload: { sourceNavigation: true }, targetRefs: targets.map(messageId => ({ kind: 'message', messageId })) });
  return { relations: [
    classify('type-answer', ['question']), classify('question', ['answer', 'answer-comment']),
    classify('type-article', ['article-leaf']), classify('article-leaf', ['article', 'article-comment', 'source-reference']),
    classify('folder-a', ['author-a']), classify('author-a', ['folder-type-a']), classify('folder-type-a', ['article-leaf']),
    classify('folder-b', ['author-b']), classify('author-b', ['folder-type-b']), classify('folder-type-b', ['article-leaf']),
    // This non-membership edge must not make the answer belong to the article branch.
    { id: 'source-reference', relationType: 'REFERENCE', targetRefs: [{ kind: 'message', messageId: 'answer' }] },
  ], zhihu: { archive: { items: [{ id: 'same', type: 'answer', question: { id: 'q' } }, { id: 'same', type: 'article' }], comments: [] },
    byMessageId: {
      'type-answer': { kind: 'type-category', sourceId: 'answer' }, 'type-article': { kind: 'type-category', sourceId: 'article' },
      question: { kind: 'question', sourceId: 'q' }, 'article-leaf': { kind: 'source-category' },
      'folder-type-a': { kind: 'source-category', sourceId: 'article' }, 'folder-type-b': { kind: 'source-category', sourceId: 'article' },
      answer: { kind: 'item', threadId: 'answer:same' }, 'answer-comment': { kind: 'comment', threadId: 'answer:same' },
      article: { kind: 'item', threadId: 'article:same' }, 'article-comment': { kind: 'comment', threadId: 'article:same' },
    } } };
}

test('traces nested global classifications and permits shared folder paths without traversing references', () => {
  const view = fixture(), index = indexGlobalSourceTypes(view);
  assert.equal(index.originalRecordsHaveOneTypeBranch, true);
  assert.deepEqual([...index.membersByType.keys()], ['answer', 'article']);
  assert.equal(index.membersByType.get('article').has('article-comment'), true);
  assert.equal(index.membersByType.get('article').has('answer'), false);
  assert.equal(classificationDescendants(view.relations, 'folder-a').has('article'), true);
  assert.equal(classificationDescendants(view.relations, 'folder-b').has('article'), true);
  assert.equal(index.typeByThread.has('same'), false);
  assert.equal(index.questionByThread.has('same'), false);
});

test('rejects missing and incorrect global branches, including an original reachable from two global types', () => {
  const missing = fixture(); missing.relations.find(relation => relation.id === 'type-article').targetRefs = [];
  assert.equal(indexGlobalSourceTypes(missing).originalRecordsHaveOneTypeBranch, false);
  const shared = fixture(); shared.relations.find(relation => relation.id === 'type-answer').targetRefs.push({ kind: 'message', messageId: 'article-leaf' });
  assert.equal(indexGlobalSourceTypes(shared).originalRecordsHaveOneTypeBranch, false);
  const wrong = fixture(); wrong.relations.find(relation => relation.id === 'type-article').targetRefs = [];
  wrong.relations.find(relation => relation.id === 'type-answer').targetRefs.push({ kind: 'message', messageId: 'article-leaf' });
  assert.equal(indexGlobalSourceTypes(wrong).originalRecordsHaveOneTypeBranch, false);
});

test('handles relation references and cyclic classification declarations without recursive overflow', () => {
  const view = fixture();
  view.relations.find(relation => relation.id === 'type-article').targetRefs = [{ kind: 'relation', relationId: 'article-leaf' }];
  view.relations.find(relation => relation.id === 'article-leaf').targetRefs.push({ kind: 'relation', relationId: 'type-article' });
  assert.equal(classificationDescendants(view.relations, 'type-article').has('article-comment'), true);
  assert.equal(classificationDescendants(view.relations, 'type-article').has('type-article'), false);
});

test('keeps legacy unambiguous thread IDs while leaving orphan comments without an inferred type', () => {
  const view = fixture(); view.zhihu.archive.items[1].id = 'article-only';
  view.zhihu.byMessageId.article.threadId = 'article-only'; view.zhihu.byMessageId['article-comment'].threadId = 'article-only';
  view.zhihu.byMessageId.orphan = { kind: 'comment', threadId: 'unknown' };
  assert.equal(indexGlobalSourceTypes(view).originalRecordsHaveOneTypeBranch, true);
  assert.equal(indexGlobalSourceTypes(view).typeByThread.get('same'), 'answer');
  view.relations.find(relation => relation.id === 'type-answer').targetRefs.push({ kind: 'message', messageId: 'orphan' });
  assert.equal(indexGlobalSourceTypes(view).originalRecordsHaveOneTypeBranch, false);
});
