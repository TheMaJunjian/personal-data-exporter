import { prepareZhihuForViewing } from '../lib/gonglun-view-adapter.mjs';

export function isCompactZhihuView(value) {
  return value?.format === 'gonglun-view-3' && value.formatVersion === 5 && !value.zhihu && value.source?.provider === 'zhihu';
}

function compactRecord(record) {
  if (!record || typeof record.id !== 'string' || !Number.isSafeInteger(record.revision) || !Array.isArray(record.parts)) throw new Error('消息缺少最新版 parts 部件或编号，未转换文件。');
  const partIds = new Set();
  for (const part of record.parts) {
    if (!part || typeof part.id !== 'string' || partIds.has(part.id) || !['text', 'code', 'web', 'relation', 'display', 'data'].includes(part.type)
      || part.type === 'text' && typeof part.text !== 'string' || part.type === 'code' && typeof part.source !== 'string'
      || part.type === 'web' && typeof part.url !== 'string') throw new Error('消息部件格式无效，未转换文件。');
    partIds.add(part.id);
  }
  const text = record.parts.flatMap(part => part.type === 'text' ? [part.text]
    : part.type === 'code' ? [part.source] : part.type === 'web' ? [part.excerpt || part.url] : []).join('\n');
  if (record.content !== text) return record;
  const { content: _content, ...compact } = record;
  return compact;
}

/** Keep native messages; discard source envelopes and obsolete local edit logs. */
export function compactZhihuView(input) {
  // Existing v5 exports already contain native records: do not rebuild their
  // entire source archive just to discard it (large collections can be >100 MB).
  const data = input?.format === 'gonglun-view-3' && input.formatVersion === 5 ? input : prepareZhihuForViewing(input);
  if (data?.format !== 'gonglun-view-3' || data.formatVersion !== 5 || typeof data.scope?.title !== 'string'
    || !Array.isArray(data.messages) || !Array.isArray(data.relations)) throw new Error('只支持知乎归档、整理文件或最新版公论阅览文件。');
  if ('changes' in data || 'journal' in data) throw new Error('不转换含完整执行记录的公论文档。');
  const archive = data.zhihu?.archive;
  const source = archive ? { provider: 'zhihu', version: 1, scope: archive.activitySource?.scope || 'own',
    ownerId: archive.owner?.id || null, ownerUrl: archive.owner?.url || null } : data.source;
  const { zhihu: _zhihu, localOperations: _operations, overrides: _overrides, archive: _archive, ...native } = data;
  const compact = { ...native, ...(source ? { source } : {}), messages: data.messages.map(compactRecord),
    relations: data.relations.map(record => Array.isArray(record.parts) ? compactRecord(record) : record) };
  if (new Set(compact.messages.map(record => record.id)).size !== compact.messages.length) throw new Error('消息编号重复，未转换文件。');
  return compact;
}

export function validateCompactZhihuView(input) {
  if (!isCompactZhihuView(input)) throw new Error('不是精简的知乎公论阅览文件。');
  const data = compactZhihuView(input), ids = new Set(data.messages.map(message => message.id));
  for (const message of data.messages) for (const part of message.parts) if (part.type === 'relation') {
    if (!part.roles || typeof part.roles !== 'object') throw new Error('消息关系缺少角色。');
    for (const role of Object.values(part.roles)) {
      if (!Array.isArray(role) || role.some(binding => !ids.has(binding?.reference?.messageId))) throw new Error('消息关系目标不存在。');
    }
  }
  for (const relation of data.relations) if (!ids.has(relation.id)) throw new Error('关系列表缺少对应消息。');
  return data;
}
