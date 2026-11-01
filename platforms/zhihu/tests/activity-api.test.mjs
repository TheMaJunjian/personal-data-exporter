import test from 'node:test';
import assert from 'node:assert/strict';
import { foldersUrl, folderItemsUrl, activitiesUrl, activityPageInfo, normalizeFolder, normalizeActivityEvent, activityEvidence, sameActivityOwner } from '../src/activity-api.mjs';
import { parseSourceJSON } from '../src/api.mjs';

test('activity endpoints identify only the requested account or numeric observed folder', () => {
  assert.equal(new URL(foldersUrl('technical-owner')).pathname, '/api/v4/people/technical-owner/collections');
  assert.equal(new URL(folderItemsUrl('9007199254740993999')).pathname, '/api/v4/collections/9007199254740993999/items');
  assert.equal(new URL(activitiesUrl('technical-owner')).pathname, '/api/v3/moments/technical-owner/activities');
  for (const value of ['../other', 'x/y', 'a%2fb']) assert.throws(() => foldersUrl(value));
  assert.throws(() => folderItemsUrl('abc'));
  assert.throws(() => folderItemsUrl(9007199254740993999));
});
test('activities follow exact upstream pagination for v3 as well as collection v4', () => {
  for (const url of [activitiesUrl('owner'), folderItemsUrl('10')]) {
    const next = `${new URL(url).origin}${new URL(url).pathname}?after_id=123&limit=7`;
    assert.equal(activityPageInfo({ data: [], paging: { is_end: false, next: next.replace('https:', 'http:') } }, url).next, next);
    assert.equal(activityPageInfo({ data: [], paging: { is_end: true } }, url).isEnd, true);
    for (const bad of [{ data: [] }, { data: [], paging: { is_end: false } }, { data: [], paging: { is_end: 'true' } },
      { data: [], paging: { is_end: false, next: next.replace('www.zhihu.com', 'other.test') } },
      { data: [], paging: { is_end: false, next: next.replace('/owner/', '/another/') === next ? activitiesUrl('another') : next.replace('/owner/', '/another/') } }]) {
      assert.throws(() => activityPageInfo(bad, url));
    }
  }
});
test('event fields and target author remain source facts, without inferring vote semantics or actor', () => {
  const raw = parseSourceJSON('{"id":9007199254740993999,"verb":"UNRECOGNIZED_VERB","action_text":"STRUCTURAL ACTION","actor":{"id":"owner","name":"same"},"created_time":1700000000,"target":{"id":9007199254740993998,"type":"answer","author":{"id":"other","name":"same"},"content":""}}');
  const event = normalizeActivityEvent(raw, { scope: 'activities', sourceUrl: activitiesUrl('owner'), capturedAt: '2026-11-01T00:00:00Z' });
  assert.equal(event.sourceId, '9007199254740993999'); assert.equal(event.target.id, '9007199254740993998');
  assert.equal(event.actor.id, 'owner'); assert.equal(event.target.author.id, 'other'); assert.equal(event.verb, 'UNRECOGNIZED_VERB');
  assert.equal(event.createdAt, '2023-11-14T22:13:20.000Z'); assert.equal(event.actionText, 'STRUCTURAL ACTION');
  assert.equal(sameActivityOwner(event.target.author, event.actor), false);
  assert.equal(sameActivityOwner({ name: 'same' }, { name: 'same' }), null);
  const unknown = normalizeActivityEvent({ type: 'feed_group', target: { type: 'future-kind', id: '10' } }, { scope: 'activities' });
  assert.equal(unknown.actor, null); assert.equal(unknown.verb, null); assert.equal(unknown.createdAt, null);
  assert.equal(unknown.target.type, 'future-kind'); assert.equal(unknown.identity, 'observation'); assert.equal(unknown.sourceId, null);
});
test('collection identity without original event ID is stable per folder and target, not invented time', () => {
  const raw = { content: { type: 'article', id: '20', content: '' } };
  const a = normalizeActivityEvent(raw, { scope: 'collections', folderId: '10', capturedAt: 'one' });
  const b = normalizeActivityEvent({ content: { ...raw.content, title: 'changed' } }, { scope: 'collections', folderId: '10', capturedAt: 'two' });
  assert.equal(a.id, b.id); assert.notEqual(a.id, normalizeActivityEvent(raw, { scope: 'collections', folderId: '11' }).id);
  assert.equal(a.createdAt, null); assert.equal(a.actor, null); assert.equal(a.verb, null);
  const updateOnly = normalizeActivityEvent({ updated_time: 1700000000, created: 1700000000, target: { ...raw.content, created_time: 1700000000 } }, { scope: 'activities' });
  assert.equal(updateOnly.createdAt, null); assert.equal(updateOnly.evidence.updated_time, 1700000000);
});
test('folder metadata distinguishes unknown counts and disclosure, while raw evidence excludes credentials', () => {
  const folder = normalizeFolder({ id: '10', title: '', description: '', is_public: false, item_count: '2', creator: { id: 'owner' } });
  assert.equal(folder.title, ''); assert.equal(folder.isPublic, false); assert.equal(folder.itemCount, 2);
  assert.equal(normalizeFolder({ id: '11' }).itemCount, null);
  const evidence = activityEvidence({ cookie: 'PRIVATE', target: { content: '', secret: 'PRIVATE', url: 'https://www.zhihu.com/answer/10?token=PRIVATE&x=1' }, url_token: 'owner' });
  assert.doesNotMatch(JSON.stringify(evidence), /PRIVATE/); assert.equal(evidence.url_token, 'owner');
  assert.equal(evidence.target.url, 'https://www.zhihu.com/answer/10?x=1');
});
