import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiTransport, validateApiUrl, validateQuestionPageUrl, validateReadUrl } from '../src/transport.mjs';

function response(status = 200, data = '{"data":[],"paging":{"is_end":true}}', contentType = 'application/json') {
  return { status: () => status, headers: () => ({ 'content-type': contentType }), text: async () => data, dispose: async () => {} };
}
const allowed = 'https://www.zhihu.com/api/v4/members/test/answers?offset=0&limit=20';

test('collection and activity authentication is confined to three explicit read paths', () => {
  for (const path of ['/api/v4/people/my-account/collections?limit=20', '/api/v4/collections/9007199254740993999/items?offset=20', '/api/v3/moments/my-account/activities?after_id=123']) {
    assert.equal(validateApiUrl(path), `https://www.zhihu.com${path}`);
    assert.equal(validateReadUrl(`https://www.zhihu.com${path}`), `https://www.zhihu.com${path}`);
  }
  for (const path of ['/api/v3/moments', '/api/v3/moments/owner', '/api/v3/moments/owner/activities/recommended', '/api/v4/people/owner/following_collections', '/api/v4/collections', '/api/v4/collections/abc/items', '/api/v4/collections/1/items/2', '/api/v4/collections/1', '/api/v4/people/own%2fer/collections']) assert.throws(() => validateApiUrl(path));
});

test('only recognized HTTPS read endpoints can receive the authenticated request', () => {
  assert.equal(validateApiUrl(allowed), allowed);
  assert.equal(validateApiUrl('/api/v4/comment_v5/comment/123/child_comment'), 'https://www.zhihu.com/api/v4/comment_v5/comment/123/child_comment');
  assert.equal(validateApiUrl('/api/v4/questions/123?include=detail'), 'https://www.zhihu.com/api/v4/questions/123?include=detail');
  for (const value of ['/api/v4/questions/123/answers', '/api/v4/questions/123/feeds', '/api/v4/questions/123/followers']) assert.throws(() => validateApiUrl(value), /范围/);
  for (const value of ['http://www.zhihu.com/api/v4/me', 'https://evil.test/api/v4/me', 'https://www.zhihu.com@evil.test/api/v4/me', '//evil.test/api/v4/me', 'https://www.zhihu.com/api/v4/messages', '/api/v4/members/test%2fanswers', '/api/v4/me#x']) {
    assert.throws(() => validateApiUrl(value), /范围|地址/);
  }
});

test('column-host access is limited to one numeric article detail route with no alternate paths', async () => {
  const article = 'https://zhuanlan.zhihu.com/api/articles/9007199254740993999';
  assert.equal(validateApiUrl(article), article);
  assert.equal(validateReadUrl(article), article);
  for (const value of [article + '/', article + '?include=content', article + '#x', article.replace('https:', 'http:'), article.replace('/api/articles/', '/api/answers/'), article.replace('/api/articles/', '/p/'), article.replace('/9007199254740993999', '/99/../10'), article.replace('/9007199254740993999', '/%31'), article.replace('zhuanlan.', 'other.'), article.replace('zhuanlan.zhihu.com', 'zhuanlan.zhihu.com.evil.test')]) assert.throws(() => validateApiUrl(value), /范围/);
  const urls = [];
  const transport = createApiTransport({ requestContext: { get: async (url, options) => { urls.push(url); assert.equal(options.maxRedirects, 0); return response(200, '{"id":9007199254740993999,"content":""}'); } } });
  assert.equal((await transport.request(article)).id, '9007199254740993999');
  assert.deepEqual(urls, [article]);
});

test('authentication, throttling and redirects stop immediately, without retries or response disclosure', async () => {
  for (const status of [401, 403, 429, 302]) {
    let calls = 0;
    const transport = createApiTransport({ requestContext: { get: async (_url, options) => {
      calls += 1;
      assert.equal(options.maxRedirects, 0);
      return response(status, 'SECRET');
    } }, sleep: async () => {} });
    await assert.rejects(transport.request(allowed), error => error.status === status && !error.message.includes('SECRET'));
    assert.equal(calls, 1);
  }
});

test('HTML challenge and API error envelopes never become empty successful pages', async () => {
  for (const reply of [response(200, '<html>verify</html>', 'text/html'), response(200, '{"error":{"message":"SECRET"}}'), response(200, 'invalid json')]) {
    const transport = createApiTransport({ requestContext: { get: async () => reply } });
    await assert.rejects(transport.request(allowed), error => !error.message.includes('SECRET'));
  }
});

test('bounded retries for transient server errors and a minimum gap between requests', async () => {
  const waits = [];
  let calls = 0;
  const transport = createApiTransport({
    requestContext: { get: async () => response(++calls === 1 ? 503 : 200) },
    delayMs: 2000, now: () => 0, sleep: async delay => { waits.push(delay); },
  });
  const result = await transport.request(allowed);
  assert.deepEqual(result.data, []);
  await transport.request(allowed);
  assert.equal(calls, 3);
  assert.ok(waits.includes(1000));
  assert.equal(waits.filter(delay => delay === 2000).length, 2);
});

test('network failures cannot expose library headers or credentials', async () => {
  let calls = 0;
  const transport = createApiTransport({ requestContext: { get: async () => { calls += 1; throw new Error('Cookie: SECRET'); } }, sleep: async () => {} });
  await assert.rejects(transport.request(allowed), error => error.code === 'network-error' && !error.message.includes('SECRET'));
  assert.equal(calls, 3);
});

test('large source identifiers retain exact digits through HTTP JSON parsing', async () => {
  const transport = createApiTransport({ requestContext: { get: async () => response(200, '{"id":9007199254740993555}') } });
  assert.equal((await transport.request(allowed)).id, '9007199254740993555');
});

test('HTML fallback permits only exact HTTPS question pages and makes one request without redirects or retries', async () => {
  const url = 'https://www.zhihu.com/question/9007199254740993999';
  assert.equal(validateQuestionPageUrl(url), url); assert.equal(validateReadUrl(url), url);
  for (const value of [url + '/', url + '?x=1', url + '#x', url + '/answers', url.replace('www.', ''), url.replace('https:', 'http:'), url.replace('/question/', '/question/%31'), 'https://www.zhihu.com/settings', '/question/10', 'https://www.zhihu.com/question/99/../10', 'https://www.zhihu.com/question/99/%2e%2e/10']) assert.throws(() => validateQuestionPageUrl(value));
  let calls = 0;
  const transport = createApiTransport({ retries: 9, requestContext: { get: async (_url, options) => {
    calls++; assert.match(options.headers.Accept, /text\/html/); assert.equal(options.maxRedirects, 0);
    return response(403, 'SECRET', 'application/json');
  } } });
  await assert.rejects(transport.requestQuestionPage(url), error => error.status === 403 && !error.message.includes('SECRET'));
  assert.equal(calls, 1);
});

test('HTML transport returns only actual HTML and shares the API request interval', async () => {
  const waits = [];
  const transport = createApiTransport({ requestContext: { get: async () => response(200, '<html></html>', 'text/html; charset=utf-8') }, sleep: async ms => waits.push(ms), now: () => 0 });
  assert.equal(await transport.requestQuestionPage('https://www.zhihu.com/question/10'), '<html></html>');
  await transport.requestQuestionPage('https://www.zhihu.com/question/10');
  assert.deepEqual(waits, [2000]);
  const json = createApiTransport({ requestContext: { get: async () => response() } });
  await assert.rejects(json.requestQuestionPage('https://www.zhihu.com/question/10'), error => error.code === 'unexpected-response');
});

test('a stopped task cannot send another request or retry a disposed connection', async () => {
  const stopped = new AbortController();
  stopped.abort();
  let calls = 0;
  const transport = createApiTransport({ signal: stopped.signal, requestContext: { get: async () => { calls++; return response(); } } });
  await assert.rejects(transport.request(allowed), error => error.code === 'aborted');
  assert.equal(calls, 0);
  const active = new AbortController();
  const cancelling = createApiTransport({ signal: active.signal, requestContext: { get: async () => { calls++; active.abort(); throw new Error('disposed'); } } });
  await assert.rejects(cancelling.request(allowed), error => error.code === 'aborted');
  assert.equal(calls, 1);
});
