import test from 'node:test';
import assert from 'node:assert/strict';
import { createActivityCrawlState, crawlActivity } from '../src/activity-crawler.mjs';
import { foldersUrl, folderItemsUrl, activitiesUrl } from '../src/activity-api.mjs';
import { memberUrl, detailUrl, rootCommentsUrl, childCommentsUrl } from '../src/api.mjs';
import { summarizeArchive } from '../src/archive.mjs';

const owner = { id: 'owner-id', name: 'STRUCTURAL OWNER', url_token: 'owner' };
const other = { id: 'other-id', name: 'STRUCTURAL OTHER', url_token: 'other' };
const item = (id = '20', extra = {}) => ({ id, type: 'answer', author: other, content: '', comment_count: 0, ...extra });
const summary = () => ({ id: '20', type: 'answer', author: other, excerpt: '', comment_count: 0 });
const event = (id = '100', target = summary()) => ({ id, type: 'feed', verb: 'UNKNOWN_SOURCE_VERB', actor: owner, created_time: 1700000000, target });
const page = (data, next = null) => ({ data, paging: { is_end: next === null, ...(next ? { next } : {}) } });
const transport = map => ({ calls: [], async request(url) { this.calls.push(url); if (!map.has(url)) throw new Error('Unexpected structural request'); const value = map.get(url); if (value instanceof Error) throw value; return structuredClone(value); } });
function feedMap(scope = 'activities', entries = [event()]) {
  const map = new Map([[memberUrl('owner'), owner], [detailUrl('answer', '20'), item()], [rootCommentsUrl('answer', '20'), page([])]]);
  if (scope === 'activities') map.set(activitiesUrl('owner'), page(entries));
  else { map.set(foldersUrl('owner'), page([{ id: '10', creator: owner, item_count: 1 }])); map.set(folderItemsUrl('10'), page([{ content: summary() }])); }
  return map;
}

test('an ended folder list cannot conceal a missing folder from its reported total', async () => {
  const map = feedMap('collections');
  map.set(foldersUrl('owner'), { data: [{ id: '10', creator: owner, item_count: 1 }], paging: { is_end: true, totals: 2 } });
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'collections' }), { transport: transport(map) });
  assert.equal(state.list.isEnd, true); assert.equal(state.list.expected, 2);
  assert.equal(state.coverage.pagesComplete, false); assert.equal(state.result, 'partial');
  assert.ok(state.list.issues.some(value => value.code === 'source-count-mismatch'));
  assert.equal(state.events.length, 1);
});

test('referenced answer questions enter the canonical archive with unknown and known-empty descriptions distinct', async () => {
  for (const scope of ['collections', 'activities']) {
    const unknown = item('20', { question: { id: '40', title: 'STRUCTURAL UNKNOWN DESCRIPTION' } });
    const empty = item('21', { question: { id: '41', title: '', detail: '' } });
    const duplicate = item('22', { question: { id: '40', title: 'STRUCTURAL UNKNOWN DESCRIPTION' } });
    const map = feedMap(scope);
    if (scope === 'activities') map.set(activitiesUrl('owner'), page([event('100', unknown), event('101', empty), event('102', duplicate)]));
    else {
      map.set(foldersUrl('owner'), page([{ id: '10', creator: owner, item_count: 3 }]));
      map.set(folderItemsUrl('10'), page([unknown, empty, duplicate].map(content => ({ content }))));
    }
    const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope, includeComments: false }), { transport: transport(map) });
    assert.equal(state.status, 'complete'); assert.equal(state.archive.questions.length, 2);
    const missing = state.archive.questions.find(question => question.id === '40');
    const knownEmpty = state.archive.questions.find(question => question.id === '41');
    assert.equal(missing.text, null); assert.equal(missing.completeness.body, 'unknown');
    assert.equal(knownEmpty.text, ''); assert.equal(knownEmpty.completeness.body, 'complete');
    assert.equal(summarizeArchive(state.archive).unknownQuestionDescriptions, 1);
    assert.equal(summarizeArchive(state.archive).completeQuestionDescriptions, 1);
    assert.ok(state.archive.captures.some(capture => capture.questionIds.includes('40')));
    assert.ok(missing.versions.every(version => version.text === null));
  }
});

test('activities preserve the source actor/verb and foreign target author without broadening the owned crawler', async () => {
  const input = createActivityCrawlState({ token: 'owner', scope: 'activities' }), checkpoints = [];
  const network = transport(feedMap());
  const state = await crawlActivity(input, { transport: network, onCheckpoint: async value => checkpoints.push(value) });
  assert.equal(input.archive, null); assert.equal(input.status, 'ready');
  assert.equal(state.status, 'complete'); assert.equal(state.result, 'complete');
  assert.equal(state.archive.owner.id, owner.id); assert.equal(state.archive.items[0].author.id, other.id);
  assert.equal(state.events[0].actor.id, owner.id); assert.equal(state.events[0].verb, 'UNKNOWN_SOURCE_VERB');
  assert.equal(state.coverage.pagesComplete, true); assert.equal(state.coverage.allHistoryComplete, false);
  assert.deepEqual(state.archive.activitySource.events, state.events);
  assert.equal(state.archive.items[0].completeness.comments, 'complete');
  assert.ok(checkpoints.length >= network.calls.length);
  assert.ok(network.calls.every(url => !url.includes('/members/other')));
});
test('owned folders paginate exact cursors, deduplicate referenced works, and retain both folder memberships', async () => {
  const map = feedMap('collections'), next = `${foldersUrl('owner')}&cursor=second`;
  map.set(foldersUrl('owner'), page([{ id: '10', creator: owner, item_count: 1 }], next));
  map.set(next, page([{ id: '11', creator: owner, item_count: 1 }]));
  map.set(folderItemsUrl('11'), page([{ content: summary() }]));
  const network = transport(map), state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'collections' }), { transport: network });
  assert.equal(state.result, 'complete'); assert.equal(state.folders.length, 2); assert.equal(state.events.length, 2);
  assert.equal(state.archive.items.length, 1); assert.equal(network.calls.filter(url => url === detailUrl('answer', '20')).length, 1);
  assert.ok(network.calls.includes(next));
});
test('budget pauses retain the page queue and resume without re-requesting successful pages', async () => {
  const network = transport(feedMap()), saved = [];
  const first = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: network, maxRequests: 2, onCheckpoint: async state => saved.push(state) });
  assert.equal(first.status, 'paused'); assert.equal(first.pauseReason, 'request-budget'); assert.equal(first.queue[0].kind, 'detail');
  assert.equal(first.archive.items[0].completeness.comments, 'unknown'); assert.equal(first.coverage.contentsComplete, false);
  const resumed = await crawlActivity(first, { transport: network });
  assert.equal(resumed.status, 'complete'); assert.equal(network.calls.filter(url => url === activitiesUrl('owner')).length, 1);
  assert.equal(saved.at(-1).status, 'paused');
});
test('403 retains prior evidence and the failing task, with no credential exception text', async () => {
  const map = feedMap(); map.set(detailUrl('answer', '20'), Object.assign(new Error('Cookie PRIVATE'), { status: 403 }));
  const network = transport(map), result = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: network });
  assert.equal(result.status, 'paused'); assert.equal(result.queue[0].kind, 'detail'); assert.equal(result.events.length, 1);
  assert.equal(result.lastError.status, 403); assert.doesNotMatch(JSON.stringify(result.lastError), /PRIVATE/);
  assert.equal(result.pauseReason, 'error');
  assert.equal(network.calls.length, 3);
});
test('unknown types and malformed records stay as evidence and never invent a target or vote relation', async () => {
  const map = feedMap('activities', [event('100', { id: '33', type: 'future-kind', title: '' }), { id: '101', type: 'feed_group', targets: [{ id: '20', type: 'answer' }] }]);
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(state.status, 'complete'); assert.equal(state.result, 'partial'); assert.equal(state.events.length, 2);
  assert.equal(state.archive.items.length, 0); assert.equal(state.unparsedRecords.length, 2);
  assert.equal(state.events[1].evidence.targets[0].id, '20');
});
test('explicit foreign folder creators or dynamic actors cannot schedule their contents', async () => {
  for (const scope of ['collections', 'activities']) {
    const map = feedMap(scope);
    if (scope === 'collections') map.set(foldersUrl('owner'), page([{ id: '10', creator: other }]));
    else map.set(activitiesUrl('owner'), page([{ ...event(), actor: other }]));
    const network = transport(map), state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope }), { transport: network });
    assert.equal(state.archive.items.length, 0); assert.equal(state.result, 'partial');
    assert.equal(network.calls.length, 2);
  }
});
test('incremental enumeration keeps missing old events and source versions; changed same-ID events gain versions', async () => {
  const original = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(feedMap()) });
  const baseline = structuredClone(original);
  const secondMap = feedMap('activities', [event('101')]);
  const updated = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities', baseline }), { transport: transport(secondMap) });
  assert.deepEqual(original, baseline); assert.deepEqual(updated.events.map(value => value.sourceId), ['100', '101']);
  assert.deepEqual(updated.coverage.currentEventIds, [updated.events[1].id]);
  assert.equal(updated.coverage.observedEvents, 1); assert.equal(updated.coverage.historicalEvents, 1); assert.equal(updated.coverage.totalEvents, 2);
  assert.equal(updated.events[0].current, undefined); assert.equal(updated.events[0].active, undefined);
  const thirdMap = feedMap('activities', [{ ...event('101'), action_text: 'SOURCE UPDATED LABEL' }]);
  const third = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities', baseline: updated }), { transport: transport(thirdMap) });
  assert.equal(third.events.find(value => value.sourceId === '101').versions.length, 2);
  assert.throws(() => createActivityCrawlState({ token: 'another', scope: 'activities', baseline }), /同账号/);
  assert.throws(() => createActivityCrawlState({ token: 'owner', scope: 'collections', baseline }), /同账号/);
});
test('root and child comment pagination preserve explicit reply-to-child and count evidence', async () => {
  const map = feedMap(), target = item('20', { comment_count: 3 });
  map.set(detailUrl('answer', '20'), target);
  map.set(rootCommentsUrl('answer', '20'), page([{ id: '30', content: '', child_comment_count: '2' }]));
  const next = `${childCommentsUrl('30')}&cursor=second`;
  map.set(childCommentsUrl('30'), page([{ id: '31', content: '', reply_comment_id: '30', root_comment_id: '30' }], next));
  map.set(next, page([{ id: '32', content: '', reply_comment_id: '31', root_comment_id: '30' }]));
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(state.result, 'complete'); assert.equal(state.archive.comments.length, 3);
  assert.equal(state.archive.comments.find(comment => comment.id === '32').parentCommentId, '31');
  assert.equal(state.archive.items[0].completeness.comments, 'complete');
  map.set(next, page([]));
  const incomplete = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(incomplete.result, 'partial'); assert.equal(incomplete.archive.items[0].completeness.comments, 'partial');
});
test('unknown child counts still fetch their endpoint and unresolved direct parents remain partial', async () => {
  const map = feedMap(); map.set(detailUrl('answer', '20'), item('20', { comment_count: 2 }));
  map.set(rootCommentsUrl('answer', '20'), page([{ id: '30', content: '' }]));
  map.set(childCommentsUrl('30'), page([{ id: '31', content: '', root_comment_id: '30' }]));
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(state.result, 'partial'); assert.equal(state.archive.comments.find(value => value.id === '31').parentCommentId, null);
});
test('missing pagination rolls back the page; repeated cursor terminates with partial coverage', async () => {
  for (const repeat of [false, true]) {
    const map = feedMap(); map.set(activitiesUrl('owner'), repeat ? page([event()], activitiesUrl('owner')) : { data: [event()] });
    const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
    assert.equal(state.coverage.pagesComplete, false);
    if (repeat) { assert.equal(state.status, 'complete'); assert.equal(state.result, 'partial'); assert.equal(state.events.length, 1); }
    else { assert.equal(state.status, 'paused'); assert.equal(state.events.length, 0); assert.equal(state.queue[0].kind, 'activities'); }
  }
});
test('tampered task and other account next cursor pause before out-of-scope data is requested', async () => {
  const map = feedMap(); map.set(activitiesUrl('owner'), page([event()], activitiesUrl('other')));
  const network = transport(map), state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: network });
  assert.equal(state.status, 'paused'); assert.equal(state.events.length, 0); assert.equal(network.calls.length, 2);
  state.queue[0] = { kind: 'detail', threadId: 'answer:999', url: detailUrl('answer', '999') };
  const next = await crawlActivity(state, { transport: network });
  assert.equal(next.status, 'paused'); assert.equal(network.calls.length, 2);
});
test('explicit comment exclusion keeps comments unknown; 404 target preserves the event and summary', async () => {
  const network = transport(feedMap());
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities', includeComments: false }), { transport: network });
  assert.equal(state.archive.items[0].completeness.comments, 'unknown'); assert.match(state.archive.items[0].completeness.reason, /未请求/);
  assert.equal(network.calls.length, 3);
  const map = feedMap(); map.set(detailUrl('answer', '20'), Object.assign(new Error('gone'), { status: 404 }));
  const unavailable = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(unavailable.status, 'complete'); assert.equal(unavailable.result, 'partial'); assert.equal(unavailable.events.length, 1);
  assert.equal(unavailable.archive.items.length, 1); assert.ok(unavailable.archive.issues.some(value => value.code === 'target-unavailable'));
});
test('zero budget and pre-aborted runs cannot claim completion or send requests', async () => {
  for (const options of [{ maxRequests: 0 }, { signal: AbortSignal.abort() }]) {
    const network = transport(feedMap());
    const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: network, ...options });
    assert.equal(state.status, 'paused'); assert.equal(state.coverage.pagesComplete, false); assert.equal(network.calls.length, 0);
  }
});
test('checkpoint persistence failure propagates instead of reporting unsaved success', async () => {
  await assert.rejects(crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), {
    transport: transport(feedMap()), onCheckpoint: async () => { throw new Error('disk failed'); },
  }), /disk failed/);
});

test('full bodies with known comment counts use feed evidence directly, while excerpts still need detail', async () => {
  for (const scope of ['collections', 'activities']) {
    const map = feedMap(scope);
    if (scope === 'collections') map.set(folderItemsUrl('10'), page([{ content: item() }]));
    else map.set(activitiesUrl('owner'), page([event('100', item())]));
    map.delete(detailUrl('answer', '20'));
    const network = transport(map), state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope }), { transport: network });
    assert.equal(state.result, 'complete'); assert.equal(network.calls.includes(detailUrl('answer', '20')), false);
    assert.equal(state.archive.items[0].completeness.body, 'complete'); assert.equal(state.archive.items[0].text, '');
    assert.equal(state.archive.items[0].versions[0].completeness.body, 'complete');
    assert.ok(state.archive.captures.some(capture => capture.pageUrl === (scope === 'collections' ? folderItemsUrl('10') : activitiesUrl('owner'))));
  }
  const map = feedMap(), network = transport(map);
  await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: network });
  assert.equal(network.calls.includes(detailUrl('answer', '20')), true);
  map.set(activitiesUrl('owner'), page([event('100', item('20', { comment_count: undefined }))]));
  const unknownCount = transport(map);
  await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: unknownCount });
  assert.equal(unknownCount.calls.includes(detailUrl('answer', '20')), true);
});

test('cross-root parents, repeated root-as-child and explicit mismatched roots cannot be complete', async () => {
  for (const child of [
    { id: '31', content: '', root_comment_id: '30', reply_comment_id: '40' },
    { id: '30', content: '', root_comment_id: '30' },
    { id: '31', content: '', root_comment_id: '40', reply_comment_id: '40' },
  ]) {
    const map = feedMap(); map.set(detailUrl('answer', '20'), item('20', { comment_count: 3 }));
    map.set(rootCommentsUrl('answer', '20'), page([{ id: '30', content: '', child_comment_count: 1 }, { id: '40', content: '', child_comment_count: 0 }]));
    map.set(childCommentsUrl('30'), page([child]));
    const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
    assert.equal(state.result, 'partial'); assert.equal(state.archive.items[0].completeness.comments, 'partial');
  }
});

test('old archived parents cannot satisfy a same-count but incomplete current comment observation', async () => {
  const map = feedMap(); map.set(detailUrl('answer', '20'), item('20', { comment_count: 3 }));
  map.set(rootCommentsUrl('answer', '20'), page([{ id: '30', content: '', child_comment_count: 2 }]));
  map.set(childCommentsUrl('30'), page([{ id: '31', content: '', reply_comment_id: '30' }, { id: '32', content: '', reply_comment_id: '31' }]));
  const baseline = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(baseline.result, 'complete');
  map.set(childCommentsUrl('30'), page([{ id: '33', content: '', reply_comment_id: '30' }, { id: '32', content: '', reply_comment_id: '31' }]));
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities', baseline }), { transport: transport(map) });
  assert.equal(state.result, 'partial'); assert.equal(state.archive.comments.length, 4);
  assert.equal(state.archive.items[0].completeness.comments, 'partial');
});

test('a retained historical parent cannot make a new child observation without parent complete', async () => {
  const map = feedMap(); map.set(detailUrl('answer', '20'), item('20', { comment_count: 2 }));
  map.set(rootCommentsUrl('answer', '20'), page([{ id: '30', content: '', child_comment_count: 1 }]));
  map.set(childCommentsUrl('30'), page([{ id: '31', content: '', reply_comment_id: '30' }]));
  const baseline = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(baseline.result, 'complete');
  map.set(childCommentsUrl('30'), page([{ id: '31', content: '' }]));
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities', baseline }), { transport: transport(map) });
  assert.equal(state.archive.comments.find(value => value.id === '31').parentCommentId, '30', 'old source evidence is still preserved');
  assert.equal(state.references['answer:20'].commentRelations['31'].parentCommentId, null, 'current evidence remains unknown');
  assert.equal(state.result, 'partial'); assert.equal(state.archive.items[0].completeness.comments, 'partial');
  assert.ok(state.archive.issues.some(value => value.code === 'direct-parent-unknown'));
});

test('a root-page record with reply evidence is not treated as an established top-level root', async () => {
  const map = feedMap(); map.set(detailUrl('answer', '20'), item('20', { comment_count: 2 }));
  map.set(rootCommentsUrl('answer', '20'), page([{ id: '30', content: '', child_comment_count: 1, reply_to_author: { id: 'unknown-author' } }]));
  map.set(childCommentsUrl('30'), page([{ id: '31', content: '', reply_comment_id: '30' }]));
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(state.result, 'partial'); assert.equal(state.archive.items[0].completeness.comments, 'partial');
});

test('zero reported children with a nonempty preview still fetches the child endpoint and records the conflict', async () => {
  const map = feedMap(); map.set(detailUrl('answer', '20'), item('20', { comment_count: 2 }));
  map.set(rootCommentsUrl('answer', '20'), page([{ id: '30', content: '', child_comment_count: 0, child_comments: [{ id: '31' }] }]));
  map.set(childCommentsUrl('30'), page([{ id: '31', content: '', reply_comment_id: '30' }]));
  const network = transport(map), state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: network });
  assert.ok(network.calls.includes(childCommentsUrl('30'))); assert.equal(state.archive.comments.length, 2);
  assert.equal(state.result, 'partial'); assert.ok(state.archive.issues.some(value => value.code === 'child-count-inconsistent'));
});

test('ended comment pages with no source total are partial rather than claiming that count was verified', async () => {
  const map = feedMap(); map.set(detailUrl('answer', '20'), item('20', { comment_count: undefined }));
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map) });
  assert.equal(state.status, 'complete'); assert.equal(state.result, 'partial'); assert.equal(state.references['answer:20'].commentsComplete, false);
  assert.ok(state.archive.issues.some(value => value.code === 'comment-count-unknown'));
});

test('folder histories distinguish current observation from preserved membership, with count mismatches reported', async () => {
  const baseline = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'collections' }), { transport: transport(feedMap('collections')) });
  const map = feedMap('collections'); map.set(foldersUrl('owner'), page([]));
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'collections', baseline }), { transport: transport(map) });
  assert.equal(state.events.length, 1); assert.equal(state.folders.length, 1);
  assert.deepEqual(state.currentEventIds, []); assert.deepEqual(state.currentFolderIds, []);
  assert.equal(state.coverage.historicalFolders, 1); assert.equal(state.coverage.historicalEvents, 1);
  map.set(foldersUrl('owner'), { data: [], paging: { is_end: true, totals: 2 } });
  const mismatch = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'collections' }), { transport: transport(map) });
  assert.equal(mismatch.result, 'partial'); assert.equal(mismatch.coverage.pagesComplete, false);
});

test('progress display failures do not retry or discard durably checkpointed pages', async () => {
  const network = transport(feedMap()), snapshots = [];
  const state = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), {
    transport: network, onCheckpoint: async value => snapshots.push(value), onProgress: async () => { throw new Error('display unavailable'); },
  });
  assert.equal(state.result, 'complete'); assert.equal(snapshots.at(-1).status, 'complete');
  assert.equal(network.calls.filter(url => url === activitiesUrl('owner')).length, 1);
});

test('published page snapshots remain unchanged through later comments, versions, completion and resume', async () => {
  const freeze = value => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value); for (const child of Object.values(value)) freeze(child);
    }
    return value;
  };
  const map = feedMap();
  map.set(detailUrl('answer', '20'), item('20', { comment_count: 2 }));
  map.set(rootCommentsUrl('answer', '20'), page([{ id: '30', content: '', child_comment_count: 1 }]));
  map.set(childCommentsUrl('30'), page([{ id: '31', content: '', reply_comment_id: '30' }]));
  const saved = [], bytes = [];
  const checkpoint = async state => { saved.push(freeze(state)); bytes.push(JSON.stringify(state)); };
  const first = await crawlActivity(freeze(createActivityCrawlState({ token: 'owner', scope: 'activities' })), {
    transport: transport(map), maxRequests: 4, onCheckpoint: checkpoint,
  });
  assert.equal(first.queue[0].kind, 'child-comments');
  const done = await crawlActivity(first, { transport: transport(map), onCheckpoint: checkpoint });
  assert.equal(done.result, 'complete'); assert.equal(done.archive.comments.length, 2);
  saved.forEach((state, i) => assert.equal(JSON.stringify(state), bytes[i]));
  assert.equal(first.archive.comments.length, 1);
});

test('aborting an in-flight request retains its task without marking cancellation as a collection error', async () => {
  const map = feedMap(), controller = new AbortController();
  const first = await crawlActivity(createActivityCrawlState({ token: 'owner', scope: 'activities' }), { transport: transport(map), maxRequests: 2 });
  const before = JSON.stringify(first);
  const stopped = await crawlActivity(first, { signal: controller.signal, transport: { request: async () => {
    controller.abort(); throw new Error('STRUCTURAL CANCELLED REQUEST');
  } } });
  assert.equal(stopped.status, 'paused'); assert.equal(stopped.pauseReason, 'aborted'); assert.equal(stopped.lastError, null);
  assert.deepEqual(stopped.queue, first.queue); assert.deepEqual(stopped.archive.items, first.archive.items);
  assert.equal(JSON.stringify(first), before);
});
