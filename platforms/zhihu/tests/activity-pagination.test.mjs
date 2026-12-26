import test from 'node:test';
import assert from 'node:assert/strict';
import { createActivityCrawlState, crawlActivity } from '../src/activity-crawler.mjs';
import { memberUrl, rootCommentsUrl, childCommentsUrl } from '../src/api.mjs';
import { activitiesUrl } from '../src/activity-api.mjs';

const actor = { id: 'structural-owner', url_token: 'owner' };
const page = (data, next = null) => ({ data, paging: { is_end: next === null, ...(next ? { next } : {}) } });
function childUrl(size, cursor = '') {
  const url = new URL(childCommentsUrl('30'));
  url.searchParams.set('limit', String(size)); url.searchParams.set('offset', cursor);
  return url.href;
}
const comment = i => ({ id: String(100 + i), content: `STRUCTURAL COMMENT ${i}`, root_comment_id: '30', reply_comment_id: '30' });
function fixture(count = 81, reported = count) {
  const target = { id: '20', type: 'answer', author: actor, content: '', comment_count: count + 1 };
  const root = { id: '30', content: '', ...(reported === null ? {} : { child_comment_count: reported }) };
  const map = new Map([[memberUrl('owner'), actor], [activitiesUrl('owner'), page([{ id: '1', actor, verb: 'SOURCE', target }])],
    [rootCommentsUrl('answer', '20'), page([root])]]);
  const network = { calls: [], async request(url) {
    this.calls.push(url); assert.ok(map.has(url), 'all requests must match local structural fixtures');
    const raw = map.get(url); if (raw instanceof Error) throw raw; return structuredClone(raw);
  } };
  return { map, network, initial: createActivityCrawlState({ token: 'owner', scope: 'activities' }) };
}

test('known long child threads use 50 while source cursors, reply relations and historical task keys survive resume', async () => {
  const { initial, map, network } = fixture();
  const cursor = 'OPAQUE+/%游标:50';
  map.set(childUrl(50), page(Array.from({ length: 50 }, (_, i) => comment(i)), childUrl(50, cursor)));
  map.set(childUrl(50, cursor), page(Array.from({ length: 31 }, (_, i) => comment(i + 50))));
  const legacy = await crawlActivity(initial, { transport: network, maxRequests: 3 });
  assert.equal(legacy.queue[0].url, childUrl(20));
  const old = JSON.stringify(legacy), snapshots = [], savedBytes = [];
  const first = await crawlActivity(legacy, { transport: network, maxRequests: 1, onCheckpoint: async state => {
    snapshots.push(state); savedBytes.push(JSON.stringify(state));
  } });
  assert.equal(first.archive.comments.length, 51);
  assert.equal(first.queue[0].url, childUrl(50, cursor));
  assert.ok(first.completed.includes(`child-comments:answer:20:${childUrl(20)}`), 'retain the original queued task identity');
  assert.ok(first.archive.captures.some(c => c.pageUrl === childUrl(50)), 'capture records the actual request');
  const done = await crawlActivity(first, { transport: network });
  assert.equal(done.result, 'complete'); assert.equal(done.archive.comments.length, 82);
  assert.ok(done.archive.comments.filter(c => c.id !== '30').every(c => c.parentCommentId === '30' && c.rootCommentId === '30'));
  assert.equal(JSON.stringify(legacy), old);
  snapshots.forEach((state, i) => assert.equal(JSON.stringify(state), savedBytes[i]));
  assert.deepEqual(network.calls.filter(url => url.includes('child_comment')), [childUrl(50), childUrl(50, cursor)]);
});

test('short and unknown-length child threads retain 20 and a short final page preserves the opaque cursor', async () => {
  for (const reported of [2, null]) {
    const { initial, map, network } = fixture(2, reported);
    map.set(childUrl(20), page([comment(0), comment(1)]));
    const done = await crawlActivity(initial, { transport: network });
    assert.equal(done.result, 'complete'); assert.ok(network.calls.includes(childUrl(20)));
    assert.ok(!network.calls.includes(childUrl(50)));
  }
  const { initial, map, network } = fixture(60);
  const cursor = 'OPAQUE_CURSOR_50';
  map.set(childUrl(50), page(Array.from({ length: 50 }, (_, i) => comment(i)), childUrl(50, cursor)));
  map.set(childUrl(20, cursor), page(Array.from({ length: 10 }, (_, i) => comment(i + 50))));
  const done = await crawlActivity(initial, { transport: network });
  assert.equal(done.result, 'complete'); assert.equal(done.archive.comments.length, 61);
  assert.ok(network.calls.includes(childUrl(20, cursor)));
});

for (const failure of ['empty', 400, 422]) test(`a ${failure} large-page response falls back to 20 and remembers that choice across resume`, async () => {
  const { initial, map, network } = fixture();
  map.set(childUrl(50), failure === 'empty' ? { data: [], paging: { is_end: true, totals: 0 } }
    : Object.assign(new Error('STRUCTURAL REJECTED SIZE'), { status: failure }));
  for (let start = 0; start < 81; start += 20) {
    const cursor = start ? `CURSOR_${start}` : '';
    map.set(childUrl(20, cursor), page(Array.from({ length: Math.min(20, 81 - start) }, (_, i) => comment(start + i)),
      start + 20 < 81 ? childUrl(20, `CURSOR_${start + 20}`) : null));
  }
  const first = await crawlActivity(initial, { transport: network, maxRequests: 4 });
  assert.equal(first.status, 'paused'); assert.equal(first.archive.comments.length, 21);
  assert.equal(first.references['answer:20'].children['30'].pageSize, 20);
  const done = await crawlActivity(first, { transport: network });
  assert.equal(done.result, 'complete'); assert.equal(done.archive.comments.length, 82);
  assert.equal(network.calls.filter(url => new URL(url).searchParams.get('limit') === '50').length, 1);
});

for (const status of [401, 403, 429]) test(`HTTP ${status} on a larger page pauses with the original queue and never tries a fallback`, async () => {
  const { initial, map, network } = fixture();
  map.set(childUrl(50), Object.assign(new Error('STRUCTURAL RESTRICTION'), { status }));
  const done = await crawlActivity(initial, { transport: network });
  assert.equal(done.status, 'paused'); assert.equal(done.lastError.status, status);
  assert.equal(done.queue[0].url, childUrl(20)); assert.equal(done.archive.comments.length, 1);
  assert.equal(network.calls.filter(url => url.includes('child_comment')).length, 1);
});

test('a repeated child cursor with only a different limit cannot evade repeat detection', async () => {
  const { initial, map, network } = fixture();
  const repeated = new URL(childUrl(20)); repeated.searchParams.sort();
  map.set(childUrl(50), page(Array.from({ length: 50 }, (_, i) => comment(i)), repeated.href));
  const done = await crawlActivity(initial, { transport: network });
  assert.equal(done.status, 'complete'); assert.equal(done.result, 'partial');
  assert.ok(done.references['answer:20'].children['30'].issues.some(i => i.code === 'repeated-pagination-cursor'));
  assert.equal(network.calls.filter(url => url.includes('child_comment')).length, 1);
});

test('a queued larger-page failure cannot discard already committed child comments or their next cursor', async () => {
  const { initial, map, network } = fixture();
  map.set(childUrl(50), page(Array.from({ length: 50 }, (_, i) => comment(i)), childUrl(50, 'NEXT')));
  const first = await crawlActivity(initial, { transport: network, maxRequests: 4 });
  map.set(childUrl(50, 'NEXT'), Object.assign(new Error('STRUCTURAL DENIAL'), { status: 403 }));
  const paused = await crawlActivity(first, { transport: network });
  assert.equal(paused.archive.comments.length, 51); assert.equal(paused.queue[0].url, childUrl(50, 'NEXT'));
  assert.deepEqual(paused.archive.comments, first.archive.comments);
  map.set(childUrl(50, 'NEXT'), page(Array.from({ length: 31 }, (_, i) => comment(i + 50))));
  const done = await crawlActivity(paused, { transport: network });
  assert.equal(done.result, 'complete'); assert.equal(done.archive.comments.length, 82);
  assert.equal(network.calls.filter(url => url === childUrl(50)).length, 1);
});
