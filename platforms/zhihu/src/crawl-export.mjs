import { join } from 'node:path';
import { toMarkdown } from './archive.mjs';
import { buildMissingContentReport } from './missing-content.mjs';
import { readJSON, writeJSON, writeAtomic } from './storage.mjs';
import { compactZhihuView, isCompactZhihuView } from './gonglun-compact.mjs';

export function serializeCrawlView(data) {
  return JSON.stringify({ ...compactZhihuView(data), exportedAt: new Date().toISOString() }, null, 2);
}

export async function loadViewAdapter() {
  try { return await import('../lib/gonglun-view-adapter.mjs'); }
  catch { throw new Error('公论格式适配器未安装，请使用包含 lib/gonglun-view-adapter.mjs 的完整导出工具。'); }
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function prefix(older, newer) {
  return older.length <= newer.length && older.every((value, index) => stable(value) === stable(newer[index]));
}
function containsEvidence(previous, current) {
  if (Array.isArray(previous)) return Array.isArray(current) && previous.length === current.length && previous.every((value, index) => containsEvidence(value, current[index]));
  if (previous && typeof previous === 'object') return current && typeof current === 'object'
    && Object.entries(previous).every(([key, value]) => containsEvidence(value, current[key]));
  return previous === current;
}
function observations(record) {
  if (Array.isArray(record.versions) && record.versions.length) return record.versions;
  const { versions, firstCapturedAt, lastCapturedAt, retainedFields, bodyCapturedAt, ...source } = record;
  return [source];
}
function containsAll(previous, current) {
  const exact = new Set(current.map(stable));
  return previous.every(value => exact.has(stable(value)) || current.some(candidate => containsEvidence(value, candidate)));
}
function newestHistory(values, fields, label) {
  let latest = values[0];
  for (const candidate of values.slice(1)) {
    if (fields.every(field => prefix(candidate[field] || [], latest[field] || []))) continue;
    if (fields.every(field => prefix(latest[field] || [], candidate[field] || []))) latest = candidate;
    else throw new Error(`${label}存在分叉，未覆盖任何整理文件；请用 export --input 明确选择要阅览的文件。`);
  }
  return latest;
}

/** Rebase compatible append-only edits on new source evidence without rewriting edit files. */
export function prepareCrawlView(archive, { reviewed, gonglun, overrides, archives = [] } = {}, adapter) {
  const base = adapter.prepareZhihuForViewing(archive);
  const compactDocuments = [reviewed, gonglun, ...archives].filter(isCompactZhihuView);
  for (const document of compactDocuments) {
    const source = document.source, owner = base.zhihu.archive.owner;
    const sameOwner = source.ownerId && owner?.id ? source.ownerId === owner.id : source.ownerUrl && owner?.url && source.ownerUrl === owner.url;
    if (!sameOwner || source.scope !== (base.zhihu.archive.activitySource?.scope || 'own')) throw new Error('已有精简阅览文件属于不同用户或资料范围，未覆盖。');
    const ids = new Set(base.messages.map(message => message.id));
    if (document.messages.some(message => /^zhihu:(item|comment|question):/.test(message.id) && !ids.has(message.id))) throw new Error('最新采集缺少已有精简文件中的原文消息，未覆盖。');
  }
  const documents = [reviewed, gonglun, ...archives].filter(value => value && !isCompactZhihuView(value)).map(value => adapter.prepareZhihuForViewing(value));
  for (const document of documents) {
    const previous = document.zhihu.archive, current = base.zhihu.archive;
    const sameOwner = previous.owner?.id && current.owner?.id ? previous.owner.id === current.owner.id
      : previous.owner?.url && current.owner?.url ? previous.owner.url === current.owner.url : document.zhihu.archiveId === base.zhihu.archiveId;
    if (!sameOwner) throw new Error('已有阅览文件属于另一份资料，未覆盖；请为这次采集选择新目录。');
    if ((previous.activitySource?.scope || 'own') !== (current.activitySource?.scope || 'own')) {
      throw new Error('本人作品、收藏和动态属于不同资料范围，未覆盖；请使用各自的导出目录。');
    }
    for (const [field, key] of [['items', value => `${value.type}:${value.id}`], ['comments', value => `${value.threadId}:${value.sourceId || value.id}`], ['questions', value => value.id]]) {
      const currentRecords = new Map((current[field] || []).map(value => [key(value), value]));
      for (const record of previous[field] || []) {
        const next = currentRecords.get(key(record));
        if (!next) throw new Error('最新检查点缺少已有阅览文件中的原始记录，未覆盖；请保留旧文件并核对采集目录。');
        if (!containsAll(observations(record), observations(next))) {
          throw new Error('最新检查点缺少已有文件的原始内容历史版本，未覆盖；请保留旧文件并用 export --input 明确选择完整资料。');
        }
      }
    }
    for (const field of ['captures', 'issues']) if (!containsAll(previous[field] || [], current[field] || [])) {
      throw new Error('最新检查点缺少已有文件的采集历史，未覆盖；请保留旧文件并核对采集目录。');
    }
    if (previous.activitySource) {
      for (const field of ['events', 'folders']) {
        const records = new Map((current.activitySource[field] || []).map(value => [value.id, value]));
        for (const record of previous.activitySource[field] || []) {
          const next = records.get(record.id);
          if (!next || !containsAll(observations(record), observations(next))) {
            throw new Error('最新检查点缺少已有文件的收藏／动态来源或观察历史，未覆盖；请保留原文件并核对采集目录。');
          }
        }
      }
      if (!containsAll(previous.activitySource.unparsedRecords || [], current.activitySource.unparsedRecords || [])) {
        throw new Error('最新检查点缺少未转换的收藏／动态证据，未覆盖原文件。');
      }
    }
  }
  const choices = [base, ...documents];
  const chosenOverrides = newestHistory([...choices.map(value => value.zhihu.overrides), ...(overrides ? [overrides] : [])], ['revisions'], '回复调整历史');
  const local = newestHistory(choices.map(value => value.zhihu.localOperations), ['operations', 'messages', 'replyDefinitions'], '本地内容调整历史');
  const view = documents.find(value => value.zhihu.localOperations === local)?.view || documents.find(value => value.view)?.view || compactDocuments.find(value => value.view)?.view;
  return adapter.prepareZhihuForViewing({ ...base, ...(view ? { view } : {}),
    zhihu: { ...base.zhihu, overrides: chosenOverrides, localOperations: local },
  });
}

/** Checkpoint remains authoritative even if a derived file cannot be regenerated. */
export async function writeCrawlExports(directory, archive, dependencies = {}) {
  const read = dependencies.readJSON || readJSON, json = dependencies.writeJSON || writeJSON, write = dependencies.writeAtomic || writeAtomic;
  const adapter = dependencies.adapter || await loadViewAdapter();
  const [reviewed, gonglun, overrides, storedArchive] = await Promise.all(['reviewed.json', 'gonglun.json', 'overrides.json', 'archive.json'].map(name => read(join(directory, name), null)));
  const data = prepareCrawlView(archive, { reviewed, gonglun, overrides, archives: storedArchive ? [storedArchive] : [] }, adapter);
  const content = serializeCrawlView(data);
  const missing = buildMissingContentReport(archive), markdown = toMarkdown(archive);
  await json(join(directory, 'archive.json'), archive);
  await write(join(directory, 'archive.md'), markdown);
  await json(join(directory, 'missing-content.json'), missing);
  await write(join(directory, 'gonglun.json'), `${content.trimEnd()}\n`);
  return data;
}
