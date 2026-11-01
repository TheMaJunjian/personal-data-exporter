import { ARCHIVE_FORMAT, ARCHIVE_VERSION, summarizeArchive } from './archive.mjs';

const states = new Set(['complete', 'partial', 'unknown']);
const string = value => typeof value === 'string' ? value : null;
const list = value => Array.isArray(value) ? value : [];

/** A derived checklist, never a reconstruction of missing source words. */
export function buildMissingContentReport(archive) {
  if (archive?.format !== ARCHIVE_FORMAT || archive.version !== ARCHIVE_VERSION
    || !Array.isArray(archive.items) || !Array.isArray(archive.comments)
    || archive.questions !== undefined && !Array.isArray(archive.questions)) throw new TypeError('缺失清单需要有效的知乎原始归档');
  const entries = [];
  const itemsByThread = new Map(), itemsByQuestion = new Map();
  for (const item of archive.items) {
    for (const key of new Set([`${item.type}:${item.id}`, item.id])) {
      if (!itemsByThread.has(key)) itemsByThread.set(key, []);
      itemsByThread.get(key).push(item);
    }
    if (item.question?.id) {
      if (!itemsByQuestion.has(item.question.id)) itemsByQuestion.set(item.question.id, []);
      itemsByQuestion.get(item.question.id).push(`${item.type}:${item.id}`);
    }
  }
  const questions = new Map(archive.items.filter(item => item.type === 'answer' && item.question?.id).map(item => [item.question.id, item.question]));
  for (const question of archive.questions || []) questions.set(question.id, question);
  const field = (name, value, reason = '') => {
    const state = states.has(value) ? value : 'unknown';
    return state === 'complete' ? [] : [{ field: name, state, reason }];
  };
  const add = (kind, record, fields, extra = {}) => {
    const issues = list(record.issues).map(value => typeof value === 'string' ? { code: 'capture-note', message: value } : {
      code: string(value?.code) || 'capture-note', message: string(value?.message || value?.reason) || '',
      ...(typeof value?.recordId === 'string' ? { recordId: value.recordId } : {}),
      ...(typeof value?.url === 'string' ? { url: value.url } : {}),
    });
    if (!fields.length && !issues.length) return;
    entries.push({ kind, id: string(record.id), sourceId: ['comment', 'source-event'].includes(kind) ? string(record.sourceId) : string(record.id), url: string(record.url),
      ...extra, fields, issues, lastCapturedAt: string(record.lastCapturedAt),
      bodyCapturedAt: string(record.bodyCapturedAt),
      retainedFields: list(record.retainedFields).map(value => ({ field: string(value.field), capturedAt: string(value.capturedAt), reason: string(value.reason) })),
    });
  };
  for (const question of questions.values()) {
    add('question', question, [
      ...field('title', question.completeness?.title, question.completeness?.reason),
      ...field('body', question.completeness?.body, question.completeness?.reason),
    ], { itemKeys: itemsByQuestion.get(question.id) || [] });
  }
  for (const item of archive.items) {
    add('item', item, [
      ...field('body', item.completeness?.body, item.completeness?.reason),
      ...field('comments', item.completeness?.comments, item.completeness?.reason),
      ...(item.type === 'answer' && !item.question?.id ? field('question', 'unknown', '未取得关联问题编号，不能定位问题标题或描述。') : []),
    ], { type: item.type, threadId: `${item.type}:${item.id}`, questionId: string(item.question?.id),
      reportedCommentCount: Number.isSafeInteger(item.completeness?.reportedCount) ? item.completeness.reportedCount : null });
  }
  const byThread = new Map();
  for (const comment of archive.comments) {
    if (!byThread.has(comment.threadId)) byThread.set(comment.threadId, new Set());
    for (const id of [comment.id, comment.sourceId]) if (id) byThread.get(comment.threadId).add(id);
  }
  for (const comment of archive.comments) {
    const parentMissing = comment.parentCommentId && !byThread.get(comment.threadId)?.has(comment.parentCommentId);
    const parentUnknown = !comment.parentCommentId && (comment.replyToAuthor || comment.rootCommentId && ![comment.id, comment.sourceId].includes(comment.rootCommentId));
    const items = itemsByThread.get(comment.threadId) || [];
    add('comment', comment, [
      ...field('body', comment.completeness?.body, comment.completeness?.reason || '该评论没有明确的正文完整性标记，不能根据文字非空推断全文。'),
      ...(parentMissing || parentUnknown ? field('parentCommentId', 'unknown', parentMissing ? '原站指向的父评论尚未取得。' : '未取得明确的直接父评论编号；未按作者或顺序猜测。') : []),
    ], { threadId: string(comment.threadId), rootCommentId: string(comment.rootCommentId), parentCommentId: string(comment.parentCommentId),
      identity: string(comment.identity), itemKeys: items.map(item => `${item.type}:${item.id}`),
      itemUrls: items.map(item => string(item.url)).filter(Boolean) });
  }
  if (archive.activitySource) {
    const source = archive.activitySource;
    const known = new Set(archive.items.map(item => `${item.type}:${item.id}`));
    for (const event of source.events || []) {
      const target = event.target || {};
      const unavailable = !['answer', 'article', 'pin'].includes(target.type) || !target.id || !known.has(`${target.type}:${target.id}`);
      if (!unavailable) continue;
      add('source-event', { ...event, url: target.url || event.sourceUrl }, field('target', 'unknown', '来源事件的目标正文未取得或类型尚未适配；原事件与原作者信息保留，不补写内容。'),
        { scope: source.scope, folderId: event.folderId || null, targetType: string(target.type), targetId: string(target.id) });
    }
  }
  add('archive', { issues: archive.issues }, []);
  const fields = entries.flatMap(entry => entry.fields);
  return {
    format: 'gonglun-zhihu-missing-content', version: 1,
    archiveUpdatedAt: string(archive.updatedAt),
    notice: '清单列出原始采集记录中未确认完整的字段与问题，不推测缺失的字句。complete 的空正文不列为缺失；保留旧全文的记录仍按最新观察标注。issues 可能含历史问题，不等于目前仍缺正文。',
    summary: summarizeArchive(archive),
    ...(archive.activitySource ? { sourceContext: { scope: archive.activitySource.scope,
      events: archive.activitySource.events?.length || 0, folders: archive.activitySource.folders?.length || 0,
      coverage: archive.activitySource.coverage, unparsedRecords: archive.activitySource.unparsedRecords?.length || 0 } } : {}),
    counts: { entries: entries.length, questions: entries.filter(entry => entry.kind === 'question').length,
      items: entries.filter(entry => entry.kind === 'item').length, comments: entries.filter(entry => entry.kind === 'comment').length,
      partialFields: fields.filter(value => value.state === 'partial').length, unknownFields: fields.filter(value => value.state === 'unknown').length,
      issueOnlyEntries: entries.filter(entry => !entry.fields.length && entry.issues.length).length },
    entries,
  };
}
