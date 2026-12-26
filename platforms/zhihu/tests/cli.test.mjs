import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile, readFile, access, readdir } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createArchive, mergeCapture } from '../src/archive.mjs';
import { createCrawlState, crawl } from '../src/crawler.mjs';
import { createOverrides, applyRelation, materializeRelations } from '../src/relations.mjs';
import { memberUrl, collectionUrl, detailUrl, rootCommentsUrl, questionUrl } from '../src/api.mjs';
import { activitiesUrl, foldersUrl, folderItemsUrl } from '../src/activity-api.mjs';
import { compactZhihuView } from '../src/gonglun-compact.mjs';

function assertCompactSource(native, archive) {
  const expected = compactZhihuView(archive);
  assert.equal(native.zhihu, undefined);
  assert.deepEqual(native.source, expected.source);
  const byId = new Map(native.messages.map(message => [message.id, message]));
  const bodyParts = message => message.parts.filter(part => !['relation', 'display'].includes(part.type));
  for (const message of expected.messages) if (/^zhihu:(item|comment|question):/.test(message.id)) assert.deepEqual(bodyParts(byId.get(message.id)), bodyParts(message));
}

const runFile = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const executable = join(packageRoot, 'src', 'cli.mjs');
const temporaryRoot = join(packageRoot, 'data', 'test-tmp');

async function sandbox(t) {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'cli-'));
  t.after(async () => {
    const local = relative(resolve(temporaryRoot), resolve(directory));
    assert.ok(local && !isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`), 'test cleanup must remain in exporter test-tmp');
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  return { directory, out: join(directory, 'out'), session: join(directory, 'missing-session.json') };
}

async function cli(args, cwd = packageRoot, nodeArgs = []) {
  try {
    const result = await runFile(process.execPath, [...nodeArgs, executable, ...args], { cwd, timeout: 20000, encoding: 'utf8', maxBuffer: 512000, windowsHide: true });
    return { code: 0, ...result, text: `${result.stdout}\n${result.stderr}` };
  } catch (error) {
    if (error.killed || !Number.isInteger(error.code)) throw error;
    return { code: error.code, stdout: error.stdout, stderr: error.stderr, text: `${error.stdout}\n${error.stderr}` };
  }
}

test('standalone CLI help works from an unrelated working directory without login', async t => {
  const { directory } = await sandbox(t);
  const result = await cli(['--help'], directory);
  assert.equal(result.code, 0);
  assert.match(result.text, /login/);
  assert.match(result.text, /crawl/);
  assert.match(result.text, /status/);
  assert.match(result.text, /report/);
  assert.match(result.text, /export/);
});

test('empty status requires no session and does not create a checkpoint', async t => {
  const { out, session } = await sandbox(t);
  const result = await cli(['status', '--out', out, '--session', session]);
  assert.equal(result.code, 0);
  assert.match(result.text, /尚无采集记录/);
  await assert.rejects(access(join(out, 'checkpoint.json')), { code: 'ENOENT' });
});

test('crawl without session gives an actionable login message and releases its lock', async t => {
  const { out, session } = await sandbox(t);
  const result = await cli(['crawl', '--account', 'technical-fixture', '--out', out, '--session', session]);
  assert.equal(result.code, 1);
  assert.match(result.text, /login/);
  await assert.rejects(access(join(out, 'crawl.lock')), { code: 'ENOENT' });
  await assert.rejects(access(join(out, 'checkpoint.json')), { code: 'ENOENT' });
});

test('session files cannot sit inside output, including names beginning with two dots', async t => {
  const { out } = await sandbox(t);
  for (const file of ['session.json', '..session.json']) {
    const result = await cli(['crawl', '--account', 'technical-fixture', '--out', out, '--session', join(out, file)]);
    assert.equal(result.code, 1);
    assert.match(result.text, /登录文件必须保存在导出目录之外/);
  }
});

test('finished but incomplete scope is visibly reported as partial', async t => {
  const { out, session } = await sandbox(t);
  await mkdir(out, { recursive: true });
  const owner = { id: 'technical-owner', name: 'TECHNICAL FIXTURE ONLY', url: 'https://www.zhihu.com/people/technical-fixture' };
  const state = createCrawlState({ token: 'technical-fixture' });
  state.status = 'complete'; state.result = 'partial'; state.queue = [];
  state.archive = createArchive({ owner, method: 'authenticated-api-crawl' });
  state.missingItems = [{ id: '20', type: 'answer', issue: { message: 'TECHNICAL MISSING FIXTURE' } }];
  await writeFile(join(out, 'checkpoint.json'), JSON.stringify(state));
  const result = await cli(['status', '--out', out, '--session', session]);
  assert.equal(result.code, 0);
  assert.match(result.text, /不完整|缺失|部分/);
});

test('resume refuses another account before reading any session', async t => {
  const { out, session } = await sandbox(t);
  await mkdir(out, { recursive: true });
  const state = createCrawlState({ token: 'technical-fixture' });
  await writeFile(join(out, 'checkpoint.json'), JSON.stringify(state));
  const result = await cli(['crawl', '--account', 'another-technical-fixture', '--out', out, '--session', session]);
  assert.equal(result.code, 1);
  assert.match(result.text, /账号或作品类型不同/);
  assert.deepEqual(JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8')), state);
  await assert.rejects(access(join(out, 'crawl.lock')), { code: 'ENOENT' });
});

test('selected source URLs validate scope before opening a session and cannot replace a resumed target', async t => {
  const { out, session } = await sandbox(t);
  const bad = await cli(['crawl', '--account', 'technical-fixture', '--url', 'https://example.com/answer/123', '--out', out, '--session', session]);
  assert.equal(bad.code, 1);
  assert.match(bad.text, /只接受知乎/);
  const valid = await cli(['crawl', '--account', 'technical-fixture', '--url', 'https://www.zhihu.com/question/123/answer/9007199254740993555', '--out', out, '--session', session]);
  assert.match(valid.text, /login/);
  const state = createCrawlState({ token: 'technical-fixture', types: ['answer'], targets: [{ type: 'answer', id: '123' }] });
  await writeFile(join(out, 'checkpoint.json'), JSON.stringify(state));
  const conflicting = await cli(['crawl', '--url', 'https://www.zhihu.com/question/123/answer/456', '--out', out, '--session', session]);
  assert.match(conflicting.text, /作品范围不同/);
  assert.deepEqual(JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8')), state);
});

test('runtime packages resolve within the independent exporter package', async () => {
  const require = createRequire(join(packageRoot, 'package.json'));
  for (const name of ['jsdom', 'playwright-core', 'tough-cookie']) {
    const dependency = relative(resolve(packageRoot), require.resolve(name));
    assert.ok(dependency.startsWith(`node_modules${sep}`), `${name} must be installed in the standalone package`);
  }
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  assert.ok(Object.values(manifest.dependencies).every(version => !/^(?:workspace:|file:)/.test(version)));
});

test('completed legacy checkpoints reach authentication for question backfill instead of silently returning', async t => {
  const { out, session } = await sandbox(t);
  await mkdir(out, { recursive: true });
  const owner = { id: 'technical-owner', name: '', token: 'technical-fixture', url: 'https://www.zhihu.com/people/technical-fixture' };
  const state = createCrawlState({ token: 'technical-fixture', types: ['answer'] });
  state.owner = owner; state.status = 'complete'; state.result = 'complete'; state.queue = [];
  delete state.questions;
  state.archive = createArchive({ owner, method: 'authenticated-api-crawl' });
  state.archive.items.push({ id: '20', type: 'answer', author: owner, text: '', question: { id: '10', title: 'TECHNICAL TITLE' } });
  await writeFile(join(out, 'checkpoint.json'), JSON.stringify(state));
  const result = await cli(['crawl', '--out', out, '--session', session]);
  assert.equal(result.code, 1);
  assert.match(result.text, /login/);
  assert.doesNotMatch(result.text, /如需重新采集更新内容/);
  assert.deepEqual(JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8')), state);
  await assert.rejects(access(join(out, 'crawl.lock')), { code: 'ENOENT' });
});

function reportFixture() {
  const owner = { id: 'technical-owner', name: 'STRUCTURAL FIXTURE', url: 'https://www.zhihu.com/people/technical-fixture' };
  const capturedAt = '2026-11-01T00:00:00.000Z';
  const question = { id: '10', title: 'STRUCTURAL TITLE', text: null, completeness: { title: 'complete', body: 'unknown' } };
  return mergeCapture(createArchive({ owner, capturedAt }), { owner, capturedAt,
    items: [{ id: '20', type: 'answer', text: '', question, author: owner, completeness: { body: 'complete', comments: 'complete' } }],
    questions: [question], comments: ['30', '31'].map(id => ({ id, sourceId: id, identity: 'source', threadId: 'answer:20', rootCommentId: id, text: '', author: owner, completeness: { body: 'complete' } })),
  });
}

test('offline report uses latest checkpoint, writes a pretty checklist and leaves sources unchanged', async t => {
  const { out, session } = await sandbox(t);
  await mkdir(out, { recursive: true });
  const original = reportFixture();
  const archiveText = JSON.stringify(createArchive()), checkpointText = JSON.stringify({ status: 'paused', queue: [{}], archive: original });
  await writeFile(join(out, 'archive.json'), archiveText);
  await writeFile(join(out, 'checkpoint.json'), checkpointText);
  const result = await cli(['report', '--out', out, '--session', session]);
  assert.equal(result.code, 0, result.text);
  const content = await readFile(join(out, 'missing-content.json'), 'utf8');
  assert.match(content, /\n  "format":/);
  assert.ok(content.endsWith('\n'));
  const report = JSON.parse(content);
  assert.equal(report.entries.length, 1);
  assert.equal(report.entries[0].id, '10');
  assert.equal(report.entries[0].fields[0].field, 'body');
  assert.equal(await readFile(join(out, 'archive.json'), 'utf8'), archiveText);
  assert.equal(await readFile(join(out, 'checkpoint.json'), 'utf8'), checkpointText);
  await assert.rejects(access(session), { code: 'ENOENT' });
  await assert.rejects(access(join(out, 'crawl.lock')), { code: 'ENOENT' });
  const status = await cli(['status', '--out', out, '--session', session]);
  assert.match(status.text, /问题描述：1/);
  assert.match(status.text, /评论正文：0/);
});

test('offline export prefers reviewed history and preserves it through native-file re-export', async t => {
  const { out, directory, session } = await sandbox(t);
  await mkdir(out, { recursive: true });
  const original = reportFixture();
  const overrides = applyRelation(original, createOverrides(), { threadId: 'answer:20', commentId: '31', parentCommentIds: ['30'], note: 'STRUCTURAL OVERRIDE' }, '2026-11-01T01:00:00.000Z');
  const reviewed = materializeRelations(original, overrides);
  const reviewedText = JSON.stringify(reviewed), archiveText = JSON.stringify(original);
  await writeFile(join(out, 'reviewed.json'), reviewedText);
  await writeFile(join(out, 'archive.json'), archiveText);
  const result = await cli(['export', '--out', out, '--session', session]);
  assert.equal(result.code, 0, result.text);
  const content = await readFile(join(out, 'gonglun.json'), 'utf8'), data = JSON.parse(content);
  assert.equal(data.format, 'gonglun-view-3');
  assertCompactSource(data, original);
  assert.deepEqual(data.messages.map(message => message.parts), compactZhihuView(reviewed).messages.map(message => message.parts));
  assert.match(content, /\n  "format":/);
  assert.ok(content.endsWith('\n'));
  assert.equal(JSON.parse(await readFile(join(out, 'missing-content.json'), 'utf8')).entries[0].id, '10');
  assert.equal(await readFile(join(out, 'reviewed.json'), 'utf8'), reviewedText);
  assert.equal(await readFile(join(out, 'archive.json'), 'utf8'), archiveText);
  const another = join(directory, 'another');
  const again = await cli(['export', '--out', another, '--input', join(out, 'gonglun.json'), '--session', session]);
  assert.equal(again.code, 0, again.text);
  const reopened = JSON.parse(await readFile(join(another, 'gonglun.json'), 'utf8'));
  assert.deepEqual(reopened.source, data.source);
  assert.equal(reopened.zhihu, undefined);
  assert.deepEqual(reopened.messages, data.messages);
  assert.equal(await readFile(join(out, 'gonglun.json'), 'utf8'), content);
  await assert.rejects(access(session), { code: 'ENOENT' });
});

test('offline export rejects overwriting its explicit input and missing or invalid inputs', async t => {
  const { out, session } = await sandbox(t);
  await mkdir(out, { recursive: true });
  const input = JSON.stringify(reportFixture());
  await writeFile(join(out, 'gonglun.json'), input);
  const conflict = await cli(['export', '--out', out, '--input', join(out, 'gonglun.json'), '--session', session]);
  assert.equal(conflict.code, 1);
  assert.match(conflict.text, /重合/);
  assert.equal(await readFile(join(out, 'gonglun.json'), 'utf8'), input);
  const missing = await cli(['export', '--out', out, '--session', session]);
  assert.equal(missing.code, 1);
  assert.match(missing.text, /没有可导出/);
  await writeFile(join(out, 'reviewed.json'), '{"format":"invalid"}');
  const bad = await cli(['export', '--out', out, '--session', session]);
  assert.equal(bad.code, 1);
  assert.equal(await readFile(join(out, 'gonglun.json'), 'utf8'), input);
  await assert.rejects(access(join(out, 'missing-content.json')), { code: 'ENOENT' });
  await assert.rejects(access(join(out, 'crawl.lock')), { code: 'ENOENT' });
});

const crawlToken = 'technical-fixture';
const crawlOwner = { id: 'technical-owner', token: crawlToken, name: 'STRUCTURAL FIXTURE', url: `https://www.zhihu.com/people/${crawlToken}` };
function articleArchive() {
  const capturedAt = '2026-11-01T00:00:00.000Z';
  return mergeCapture(createArchive({ owner: crawlOwner, capturedAt }), { capturedAt,
    items: [{ id: '20', type: 'article', text: 'OLD STRUCTURAL FIXTURE', author: crawlOwner, completeness: { body: 'complete', comments: 'complete' } }], comments: [],
    coverage: { scope: 'selected-items', complete: true, hasMore: false },
  });
}
async function mockNetwork(directory, session, { authStatus = 200, extra = {} } = {}) {
  const member = { id: crawlOwner.id, url_token: crawlToken, name: crawlOwner.name, answer_count: 0, articles_count: 1, pins_count: 0 };
  await writeFile(session, JSON.stringify({ format: 'gonglun-zhihu-session', version: 1, owner: crawlOwner, userAgent: 'STRUCTURAL TEST AGENT', storageState: { cookies: [], origins: [] } }));
  const fixtures = {
    'https://www.zhihu.com/api/v4/me': { status: authStatus, body: member },
    [memberUrl(crawlToken)]: { body: member },
    [detailUrl('article', '20')]: { body: { id: '20', type: 'article', author: member, content: 'NEW STRUCTURAL FIXTURE', comment_count: 0 } },
    [rootCommentsUrl('article', '20')]: { body: { data: [], paging: { is_end: true } } },
    ...extra,
  };
  const calls = join(directory, 'mock-calls.jsonl'), preload = join(directory, 'mock-network.mjs');
  await writeFile(preload, `import { appendFile } from 'node:fs/promises';\nconst fixtures = ${JSON.stringify(fixtures)};\nglobalThis.fetch = async url => {\n await appendFile(${JSON.stringify(calls)}, JSON.stringify(String(url)) + '\\n');\n const fixture = fixtures[String(url)];\n if (!fixture) throw new Error('Unexpected structural fixture request; real networking is disabled.');\n return new Response(JSON.stringify(fixture.body), { status: fixture.status || 200, headers: { 'content-type': 'application/json' } });\n};\n`);
  return { nodeArgs: ['--import', pathToFileURL(preload).href], calls: async () => (await readFile(calls, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) };
}

test('crawl infers the saved account and automatically exports paused and completed native views', async t => {
  const { directory, out, session } = await sandbox(t), network = await mockNetwork(directory, session);
  const first = await cli(['crawl', '--url', 'https://zhuanlan.zhihu.com/p/20', '--max-requests', '2', '--interval', '1000', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(first.code, 0, first.text);
  assert.match(first.text, /额度已用完/);
  assert.doesNotMatch(first.text, /本轮范围已通过检查/);
  const paused = JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8'));
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pauseReason, 'request-budget');
  assert.equal(paused.archive.items.length, 1);
  assert.equal(paused.queue.length, 1);
  assert.equal(JSON.parse(await readFile(join(out, 'gonglun.json'), 'utf8')).messages.filter(message => message.id.startsWith('zhihu:item:')).length, 1);
  const resumed = await cli(['crawl', '--interval', '1000', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(resumed.code, 0, resumed.text);
  const done = JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8'));
  assert.equal(done.status, 'complete'); assert.equal(done.result, 'complete');
  assertCompactSource(JSON.parse(await readFile(join(out, 'gonglun.json'), 'utf8')), done.archive);
  const requests = await network.calls();
  assert.equal(requests.filter(url => url === memberUrl(crawlToken)).length, 1);
  assert.equal(requests.filter(url => url === detailUrl('article', '20')).length, 1);
  assert.equal(requests.filter(url => url === rootCommentsUrl('article', '20')).length, 1);
});

test('authentication failure still exposes the saved checkpoint in a native view without changing the checkpoint', async t => {
  const { directory, out, session } = await sandbox(t), network = await mockNetwork(directory, session, { authStatus: 403 });
  await mkdir(out, { recursive: true });
  const state = createCrawlState({ token: crawlToken, types: ['article'] });
  state.owner = crawlOwner; state.archive = articleArchive(); state.status = 'paused';
  const source = JSON.stringify(state);
  await writeFile(join(out, 'checkpoint.json'), source);
  await writeFile(join(out, 'archive.json'), JSON.stringify(createArchive({ owner: crawlOwner })));
  const result = await cli(['crawl', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(result.code, 1, result.text);
  assert.match(result.text, /403/); assert.match(result.text, /仍可阅览/);
  assert.equal(await readFile(join(out, 'checkpoint.json'), 'utf8'), source);
  assertCompactSource(JSON.parse(await readFile(join(out, 'gonglun.json'), 'utf8')), state.archive);
  assert.deepEqual(await network.calls(), ['https://www.zhihu.com/api/v4/me']);
});

test('a checkpoint replacement failure exits visibly, retains the durable checkpoint and complete recovery bytes, and releases the task lock', async t => {
  const { directory, out, session } = await sandbox(t), network = await mockNetwork(directory, session);
  await mkdir(out, { recursive: true });
  const state = createCrawlState({ token: crawlToken, types: ['article'] });
  state.owner = crawlOwner; state.archive = articleArchive(); state.status = 'paused';
  const checkpoint = join(out, 'checkpoint.json'), original = JSON.stringify(state);
  await writeFile(checkpoint, original);
  const preload = join(directory, 'fail-checkpoint-replacement.mjs');
  await writeFile(preload, `import fs from 'node:fs/promises';\nimport { syncBuiltinESMExports } from 'node:module';\nimport { resolve } from 'node:path';\nconst original = fs.rename;\nfs.rename = async (from, to) => { if (resolve(String(to)) === ${JSON.stringify(resolve(checkpoint))}) throw Object.assign(new Error('INJECTED CHECKPOINT SHARING FAILURE'), { code: 'EPERM' }); return original(from, to); };\nsyncBuiltinESMExports();\n`);
  const result = await cli(['crawl', '--out', out, '--session', session], packageRoot, [...network.nodeArgs, '--import', pathToFileURL(preload).href]);
  assert.equal(result.code, 1, result.text); assert.match(result.text, /EPERM/); assert.match(result.text, /完整临时文件已保留/);
  assert.match(result.text, /没有删除或清空旧文件/);
  assert.equal(await readFile(checkpoint, 'utf8'), original);
  const temporary = (await readdir(out)).filter(name => name.startsWith('checkpoint.json.') && name.endsWith('.tmp'));
  assert.equal(temporary.length, 1);
  assert.deepEqual(JSON.parse(await readFile(join(out, temporary[0]), 'utf8')), state);
  await assert.rejects(access(join(out, 'crawl.lock')), { code: 'ENOENT' });
  assert.deepEqual(await network.calls(), ['https://www.zhihu.com/api/v4/me']);
});

test('a missing checkpoint never clears previously captured source versions', async t => {
  const { directory, out, session } = await sandbox(t), network = await mockNetwork(directory, session);
  await mkdir(out, { recursive: true });
  const original = articleArchive();
  await writeFile(join(out, 'archive.json'), JSON.stringify(original));
  const result = await cli(['crawl', '--url', 'https://zhuanlan.zhihu.com/p/20', '--max-requests', '2', '--interval', '1000', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(result.code, 0, result.text);
  assert.match(result.text, /未找到检查点/);
  const current = JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8'));
  assert.equal(current.status, 'paused');
  assert.deepEqual(current.archive.items[0].versions.map(value => value.text), ['OLD STRUCTURAL FIXTURE', 'NEW STRUCTURAL FIXTURE']);
  assertCompactSource(JSON.parse(await readFile(join(out, 'gonglun.json'), 'utf8')), current.archive);
});

test('completed checkpoints regenerate native files without login and invalid budgets do not change saved state', async t => {
  const { out, session } = await sandbox(t);
  await mkdir(out, { recursive: true });
  const state = createCrawlState({ token: crawlToken, types: ['article'] });
  state.owner = crawlOwner; state.archive = articleArchive(); state.status = 'complete'; state.result = 'complete'; state.queue = [];
  const source = JSON.stringify(state);
  await writeFile(join(out, 'checkpoint.json'), source);
  const invalid = await cli(['crawl', '--max-requests', '0', '--out', out, '--session', session]);
  assert.equal(invalid.code, 1); assert.match(invalid.text, /请求上限/);
  await assert.rejects(access(join(out, 'gonglun.json')), { code: 'ENOENT' });
  const complete = await cli(['crawl', '--out', out, '--session', session]);
  assert.equal(complete.code, 0, complete.text);
  assert.equal(JSON.parse(await readFile(join(out, 'gonglun.json'), 'utf8')).format, 'gonglun-view-3');
  assert.equal(await readFile(join(out, 'checkpoint.json'), 'utf8'), source);
  await assert.rejects(access(session), { code: 'ENOENT' });
  state.result = 'partial';
  await writeFile(join(out, 'checkpoint.json'), JSON.stringify(state));
  const partial = await cli(['crawl', '--out', out, '--session', session]);
  assert.equal(partial.code, 2, partial.text);
  assert.match(partial.text, /存在缺失或待确认/);
});

test('retry-missing refreshes only question context through the owner answers list and exports the result', async t => {
  const { directory, out, session } = await sandbox(t);
  const lookup = collectionUrl(crawlToken, 'answer');
  const network = await mockNetwork(directory, session, { extra: {
    [lookup]: { body: { data: [{ id: '20', type: 'answer', author: { id: crawlOwner.id, url_token: crawlToken }, question: { id: '10', title: 'STRUCTURAL TITLE', detail: 'OBSERVED QUESTION FIXTURE' } }], paging: { is_end: true } } },
  } });
  await mkdir(out, { recursive: true });
  // Use the real crawler to produce the prerequisite checkpoint. A status-only
  // collection object is not a legacy series: it discards its pagination proof.
  const sourceOwner = { id: crawlOwner.id, url_token: crawlToken, name: crawlOwner.name, answer_count: 1, articles_count: 0, pins_count: 0 };
  const answer = { id: '20', type: 'answer', author: sourceOwner, content: '', comment_count: 2, question: { id: '10', title: 'STRUCTURAL TITLE' } };
  const initial = new Map([
    [memberUrl(crawlToken), sourceOwner],
    [collectionUrl(crawlToken, 'answer'), { data: [answer], paging: { is_end: true } }],
    [detailUrl('answer', '20'), answer],
    [rootCommentsUrl('answer', '20'), { data: ['30', '31'].map(id => ({ id, author: sourceOwner, content: '', child_comment_count: 0 })), paging: { is_end: true } }],
    [questionUrl('10'), { id: '10', title: 'STRUCTURAL TITLE' }],
  ]);
  const state = await crawl(createCrawlState({ token: crawlToken, types: ['answer'] }), { transport: { request: async url => {
    assert.ok(initial.has(url), 'initial checkpoint setup must remain a bounded offline fixture');
    return structuredClone(initial.get(url));
  } } });
  assert.equal(state.status, 'complete'); assert.equal(state.result, 'partial');
  const beforeComments = structuredClone(state.archive.comments);
  await writeFile(join(out, 'checkpoint.json'), JSON.stringify(state));
  const result = await cli(['crawl', '--retry-missing', '--interval', '1000', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(result.code, 0, result.text);
  const next = JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8'));
  assert.equal(next.archive.questions[0].text, 'OBSERVED QUESTION FIXTURE');
  assert.deepEqual(next.archive.comments, beforeComments);
  assert.deepEqual(await network.calls(), ['https://www.zhihu.com/api/v4/me', lookup]);
  assertCompactSource(JSON.parse(await readFile(join(out, 'gonglun.json'), 'utf8')), next.archive);
  const conflict = await cli(['crawl', '--retry-missing', '--refresh', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(conflict.code, 1); assert.match(conflict.text, /不能同时/);
  assert.equal((await network.calls()).length, 2, 'invalid combinations must not trigger authentication or requests');
});

test('a first-page failure saves a resumable checkpoint without claiming a nonexistent native file', async t => {
  const { directory, out, session } = await sandbox(t);
  const network = await mockNetwork(directory, session, { extra: { [memberUrl(crawlToken)]: { status: 403, body: {} } } });
  const result = await cli(['crawl', '--interval', '1000', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(result.code, 2, result.text);
  assert.match(result.text, /尚无阅览文件/);
  assert.doesNotMatch(result.text, /在公论“阅览”中打开/);
  const state = JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8'));
  assert.equal(state.status, 'paused'); assert.equal(state.queue[0].kind, 'member');
  await assert.rejects(access(join(out, 'gonglun.json')), { code: 'ENOENT' });
});

test('incremental CLI checks complete lists without reloading unchanged comments and preserves local organization', async t => {
  const { directory, out, session } = await sandbox(t);
  const member = { id: crawlOwner.id, url_token: crawlToken, name: crawlOwner.name, answer_count: 0, articles_count: 1, pins_count: 0 };
  const article = { id: '20', type: 'article', author: member, content: '', title: '', comment_count: 0, updated: 1700000000 };
  const source = new Map([[memberUrl(crawlToken), member],
    [collectionUrl(crawlToken, 'article'), { data: [article], paging: { is_end: true } }],
    [rootCommentsUrl('article', '20'), { data: [], paging: { is_end: true } }]]);
  const original = await crawl(createCrawlState({ token: crawlToken, types: ['article'] }), { transport: { request: async url => {
    assert.ok(source.has(url), 'baseline fixture has no real networking'); return structuredClone(source.get(url));
  } } });
  assert.equal(original.result, 'complete');
  const { loadViewAdapter } = await import('../src/crawl-export.mjs'), adapter = await loadViewAdapter();
  const editable = adapter.prepareZhihuForViewing(original.archive), operationId = 'structural-incremental-group', messageId = 'zhihu:added:structural-incremental-group:0';
  editable.zhihu.localOperations.operations.push({ id: operationId, type: 'CLASSIFY', createdAt: '2026-11-01T01:00:00.000Z',
    sourceMessageIds: [], targetRelationIds: [messageId], note: '', mode: 'create', createdMessageIds: [messageId],
    memberMessageIds: ['zhihu:item:article:20'], currentClassificationId: null });
  editable.zhihu.localOperations.messages.push({ id: messageId, operationId, kind: 'relation', relationType: 'CLASSIFY',
    createdAt: '2026-11-01T01:00:00.000Z', sourceMessageId: null, targetMessageIds: ['zhihu:item:article:20'], content: '', title: 'STRUCTURAL ORGANIZATION' });
  const reviewed = adapter.prepareZhihuForViewing(editable);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'checkpoint.json'), JSON.stringify(original));
  await writeFile(join(out, 'gonglun.json'), adapter.serializeZhihuViewingData(reviewed));
  const network = await mockNetwork(directory, session, { extra: {
    [collectionUrl(crawlToken, 'article')]: { body: { data: [article], paging: { is_end: true } } },
  } });
  const result = await cli(['crawl', '--update', '--interval', '1000', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(result.code, 0, result.text); assert.match(result.text, /增量/);
  const next = JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8'));
  assert.deepEqual(next.sync.reusedThreadIds, ['article:20']);
  assert.deepEqual(next.archive.comments, original.archive.comments);
  assert.deepEqual((await network.calls()), ['https://www.zhihu.com/api/v4/me', memberUrl(crawlToken), collectionUrl(crawlToken, 'article')]);
  const native = JSON.parse(await readFile(join(out, 'gonglun.json'), 'utf8'));
  assert.equal(native.zhihu, undefined);
  for (const message of reviewed.messages) if (message.id.startsWith('zhihu:added:')) assert.deepEqual(native.messages.find(value => value.id === message.id)?.parts, message.parts);
  assert.equal(next.archive.captures.at(-1).coverage.complete, false, 'reused comments are not freshly verified');
});

test('activity and collection commands preserve foreign authors, source events and scoped offline output', async t => {
  const { directory, out, session } = await sandbox(t);
  const actor = { id: crawlOwner.id, url_token: crawlToken, name: crawlOwner.name };
  const target = { id: '88', type: 'article', author: { id: 'another-source-author', name: 'STRUCTURAL TARGET AUTHOR' }, title: '', content: '', comment_count: 0 };
  const page = data => ({ data, paging: { is_end: true } });
  const network = await mockNetwork(directory, session, { extra: {
    [activitiesUrl(crawlToken)]: { body: page([{ id: '100', type: 'feed', actor, verb: 'UNKNOWN_SOURCE_VERB', created_time: 1700000000, target }]) },
    [foldersUrl(crawlToken)]: { body: page([{ id: '10', title: 'STRUCTURAL FOLDER', creator: actor, item_count: 1 }]) },
    [folderItemsUrl('10')]: { body: page([{ content: target }]) },
    [detailUrl('article', '88')]: { body: target },
    [rootCommentsUrl('article', '88')]: { body: page([]) },
  } });
  for (const scope of ['activities', 'collections']) {
    const targetDirectory = join(out, scope);
    const result = await cli([scope, '--interval', '1000', '--out', targetDirectory, '--session', session], packageRoot, network.nodeArgs);
    assert.equal(result.code, 0, result.text);
    const state = JSON.parse(await readFile(join(targetDirectory, 'checkpoint.json'), 'utf8'));
    assert.equal(state.scope, scope); assert.equal(state.archive.items[0].author.id, target.author.id);
    assert.equal(state.archive.activitySource.events.length, 1);
    const native = JSON.parse(await readFile(join(targetDirectory, 'gonglun.json'), 'utf8'));
    assert.equal(native.source.scope, scope);
    assert.equal(native.messages.some(message => message.relationType === 'AGREE'), false);
    const offline = await cli(['export', '--out', targetDirectory, '--session', join(directory, 'no-offline-login.json')]);
    assert.equal(offline.code, 0, offline.text);
    assert.equal(JSON.parse(await readFile(join(targetDirectory, 'gonglun.json'), 'utf8')).messages.filter(message => message.id.startsWith('zhihu:event:')).length, 1);
  }
  const conflict = await cli(['crawl', '--out', join(out, 'activities'), '--session', session]);
  assert.equal(conflict.code, 1); assert.match(conflict.text, /不是本人作品/);
});

test('new menu flags reject unsafe scope changes before touching sessions or checkpoints', async t => {
  const { out, session } = await sandbox(t);
  for (const args of [['crawl', '--update', '--refresh'], ['crawl', '--update', '--url', 'https://www.zhihu.com/answer/20'],
    ['activities', '--scope', 'collections'], ['collections', '--types', 'article'], ['export', '--update']]) {
    const result = await cli([...args, '--out', out, '--session', session]);
    assert.equal(result.code, 1, result.text);
    await assert.rejects(access(join(out, 'checkpoint.json')), { code: 'ENOENT' });
  }
});

test('activity status, reports and offline export include committed journal pages before snapshot compaction', async t => {
  const { out, session } = await sandbox(t);
  const { createActivityCrawlState, crawlActivity } = await import('../src/activity-crawler.mjs');
  const { openCheckpointStore } = await import('../src/checkpoint-store.mjs');
  const actor = { id: crawlOwner.id, url_token: crawlToken, name: crawlOwner.name };
  const page = data => ({ data, paging: { is_end: true } });
  const source = new Map([[memberUrl(crawlToken), actor], [activitiesUrl(crawlToken), page([{ id: '100', actor, verb: 'SOURCE',
    target: { id: '88', type: 'article', author: actor, content: '', comment_count: 1 } }])],
    [rootCommentsUrl('article', '88'), page([{ id: '90', content: '', child_comment_count: 0 }])]]);
  const transport = { request: async url => { assert.ok(source.has(url)); return source.get(url); } };
  const legacy = await crawlActivity(createActivityCrawlState({ token: crawlToken, scope: 'activities' }), { transport, maxRequests: 2 });
  await mkdir(out, { recursive: true }); await writeFile(join(out, 'checkpoint.json'), JSON.stringify(legacy));
  const store = await openCheckpointStore(join(out, 'checkpoint.json')); await store.save(store.state);
  await crawlActivity(store.state, { transport, onCheckpoint: next => store.save(next) });
  assert.equal(JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8')).archive.comments.length, 0);
  const log = await readFile(join(out, 'checkpoint.journal.ndjson'), 'utf8'); assert.ok(log.length);
  const status = await cli(['status', '--out', out, '--session', session]);
  assert.equal(status.code, 0, status.text); assert.match(status.text, /评论.*1/);
  const report = await cli(['report', '--out', out, '--session', session]); assert.equal(report.code, 0, report.text);
  const exported = await cli(['export', '--out', out, '--session', session]); assert.equal(exported.code, 0, exported.text);
  const native = JSON.parse(await readFile(join(out, 'gonglun.json'), 'utf8'));
  assert.equal(native.messages.filter(message => message.id.startsWith('zhihu:comment:')).length, 1);
  assert.equal(await readFile(join(out, 'checkpoint.journal.ndjson'), 'utf8'), log);
});

test('Ctrl+C reports a durable pause, ignores repeated signals during cleanup and resumes the retained task', async t => {
  const { directory, out, session } = await sandbox(t);
  const actor = { id: crawlOwner.id, url_token: crawlToken, name: crawlOwner.name };
  const page = data => ({ data, paging: { is_end: true } });
  const extra = {
    [activitiesUrl(crawlToken)]: { body: page([{ id: '100', actor, verb: 'SOURCE',
      target: { id: '88', type: 'article', author: actor, content: '', comment_count: 1 } }]) },
    [rootCommentsUrl('article', '88')]: { body: page([{ id: '90', content: '', child_comment_count: 0 }]) },
  };
  let network = await mockNetwork(directory, session, { extra });
  const preload = join(directory, 'mock-network.mjs'), original = await readFile(preload, 'utf8');
  await writeFile(preload, original.replace(' const fixture = fixtures[String(url)];',
    ` if (String(url) === ${JSON.stringify(rootCommentsUrl('article', '88'))}) { process.emit('SIGINT'); if (!process.listenerCount('SIGINT')) process.exit(77); process.emit('SIGINT'); throw new Error('STRUCTURAL CANCELLED REQUEST'); }\n const fixture = fixtures[String(url)];`));
  const stopped = await cli(['activities', '--interval', '1000', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(stopped.code, 0, stopped.text);
  assert.match(stopped.text, /正在保存进度并退出/); assert.match(stopped.text, /进度已保存，采集已暂停/);
  assert.equal(stopped.text.match(/正在保存进度并退出/g).length, 1);
  assert.doesNotMatch(stopped.text.slice(stopped.text.indexOf('正在保存进度并退出')), /正在采集/);
  const paused = JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8'));
  assert.equal(paused.status, 'paused'); assert.equal(paused.pauseReason, 'aborted'); assert.equal(paused.lastError, null);
  assert.equal(paused.queue[0].kind, 'root-comments');
  await assert.rejects(access(join(out, 'crawl.lock')), { code: 'ENOENT' });
  await assert.rejects(access(join(out, 'gonglun.json')), { code: 'ENOENT' });
  network = await mockNetwork(directory, session, { extra });
  const resumed = await cli(['activities', '--interval', '1000', '--out', out, '--session', session], packageRoot, network.nodeArgs);
  assert.equal(resumed.code, 0, resumed.text);
  const done = JSON.parse(await readFile(join(out, 'checkpoint.json'), 'utf8'));
  assert.equal(done.archive.comments.length, 1); assert.equal(done.result, 'complete');
  assert.equal((await network.calls()).filter(url => url === activitiesUrl(crawlToken)).length, 1);
});
