import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { prepareZhihuForViewing } from '../lib/gonglun-view-adapter.mjs';
import { migrateGonglunFile, migrateGonglunPath } from '../scripts/migrate-gonglun-file.mjs';
import { loadViewAdapter, prepareCrawlView, serializeCrawlView } from '../src/crawl-export.mjs';

const raw = (extra = false) => ({ format: 'gonglun-zhihu-archive', version: 1, owner: { id: 'fixture-owner' },
  items: [{ id: '1', type: 'article', text: '技术字段' }, ...(extra ? [{ id: '2', type: 'article', text: '新增技术字段' }] : [])], comments: [] });
async function isolated(t) {
  const directory = await mkdtemp(join(tmpdir(), 'gonglun-compact-'));
  t.after(async () => {
    const checked = relative(resolve(tmpdir()), resolve(directory));
    assert.ok(checked.startsWith('gonglun-compact-') && !isAbsolute(checked) && !checked.includes('..'));
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test('discards source/archive logs and repeated content while keeping every canonical message part', () => {
  const native = prepareZhihuForViewing(raw()), original = structuredClone(native);
  const compact = migrateGonglunFile(native);
  assert.equal(compact.formatVersion, 5);
  assert.equal(compact.zhihu, undefined);
  assert.equal(compact.localOperations, undefined);
  assert.deepEqual(compact.source, { provider: 'zhihu', version: 1, scope: 'own', ownerId: 'fixture-owner', ownerUrl: null });
  assert.deepEqual(compact.messages.map(message => message.parts), native.messages.map(message => message.parts));
  assert.ok(compact.messages.every(message => !Object.hasOwn(message, 'content')));
  assert.deepEqual(native, original);
  assert.deepEqual(migrateGonglunFile(compact), compact);
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < Buffer.byteLength(JSON.stringify(native)));
});

test('keeps differing display content and nested data fields instead of deleting every content key', () => {
  const native = prepareZhihuForViewing(raw());
  native.messages[0].content = '独立显示字段';
  native.messages[0].parts.push({ id: 'data', type: 'data', value: { content: '部件数据字段' } });
  const compact = migrateGonglunFile(native);
  assert.equal(compact.messages[0].content, '独立显示字段');
  assert.equal(compact.messages[0].parts.at(-1).value.content, '部件数据字段');
  assert.ok(migrateGonglunFile(raw()).messages.length > 0);
});

test('converts in place once and refuses to overwrite a different output or a task checkpoint', async t => {
  const directory = await isolated(t), path = join(directory, 'gonglun.json');
  await writeFile(path, JSON.stringify(prepareZhihuForViewing(raw()), null, 2));
  const result = await migrateGonglunPath(path, undefined, { inPlace: true });
  assert.ok(result.afterBytes < result.beforeBytes);
  const first = await readFile(path, 'utf8');
  await migrateGonglunPath(path, undefined, { inPlace: true });
  assert.equal(await readFile(path, 'utf8'), first);
  await assert.rejects(migrateGonglunPath(path, path), /in-place/);
  const destination = join(directory, 'existing.json'); await writeFile(destination, 'sentinel');
  await assert.rejects(migrateGonglunPath(path, destination), { code: 'EEXIST' });
  assert.equal(await readFile(destination, 'utf8'), 'sentinel');
  const archive = join(directory, 'archive.json'); await writeFile(archive, JSON.stringify(raw()));
  await assert.rejects(migrateGonglunPath(archive, undefined, { inPlace: true }), /原始归档/);
  assert.equal(JSON.parse(await readFile(archive, 'utf8')).format, 'gonglun-zhihu-archive');
});

test('a running crawl or malformed native record prevents in-place conversion without changing the file', async t => {
  const directory = await isolated(t), path = join(directory, 'gonglun.json');
  const invalid = { format: 'gonglun-view-3', formatVersion: 5, scope: { title: '' }, messages: [{ id: 'bad' }], relations: [] };
  const original = JSON.stringify(invalid); await writeFile(path, original);
  await assert.rejects(migrateGonglunPath(path, undefined, { inPlace: true }), /部件或编号/);
  assert.equal(await readFile(path, 'utf8'), original);
  await writeFile(join(directory, 'crawl.lock'), 'fixture');
  await assert.rejects(migrateGonglunPath(path, undefined, { inPlace: true }), /任务锁/);
  assert.equal(await readFile(path, 'utf8'), original);
});

test('later exports retain compact mode, reject another owner and retain previous source IDs', async () => {
  const adapter = await loadViewAdapter(), original = raw(), compact = migrateGonglunFile(prepareZhihuForViewing(original));
  const next = prepareCrawlView(raw(true), { gonglun: compact, archives: [original] }, adapter);
  const serialized = JSON.parse(serializeCrawlView(next, compact, adapter));
  assert.equal(serialized.zhihu, undefined);
  assert.equal(serialized.source.ownerId, 'fixture-owner');
  assert.ok(serialized.messages.some(message => message.id === 'zhihu:item:article:2'));
  const another = raw(); another.owner.id = 'another-owner';
  assert.throws(() => prepareCrawlView(another, { gonglun: compact }, adapter), /不同用户/);
  const missing = raw(); missing.items = [];
  assert.throws(() => prepareCrawlView(missing, { gonglun: compact }, adapter), /缺少已有/);
});
