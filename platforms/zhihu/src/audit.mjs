#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { resolve, join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpath } from 'node:fs/promises';
import { readJSON, writeJSON } from './storage.mjs';
import { readCheckpoint } from './checkpoint-store.mjs';
import { loadViewAdapter } from './crawl-export.mjs';
import { compactZhihuView, isCompactZhihuView, validateCompactZhihuView } from './gonglun-compact.mjs';

const TYPES = ['answer', 'article', 'pin'];
const list = value => Array.isArray(value) ? value : [];
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const id = value => typeof value === 'string' && value.length > 0 ? value : null;
const keyOf = item => `${item.type}:${item.id}`;
const commentId = comment => id(comment.sourceId) || id(comment.id);
const unique = values => [...new Set(values)];
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
const equal = (a, b) => stable(a) === stable(b);
const digest = value => createHash('sha256').update(stable(value)).digest('hex');
function sameOwner(a, b) {
  if (a?.id && b?.id) return a.id === b.id;
  return Boolean(a?.url && b?.url && a.url === b.url);
}

/** Independent, offline audit. It never mutates the checkpoint or source document. */
export async function auditCrawl({ checkpoint, archive = checkpoint?.archive, storedArchive, native, previousNative, overrides, adapter } = {}, { auditedAt = new Date().toISOString() } = {}) {
  if (archive?.format !== 'gonglun-zhihu-archive' || archive.version !== 1 || !Array.isArray(archive.items) || !Array.isArray(archive.comments)) throw new TypeError('审计需要有效的知乎原始归档');
  const findings = [];
  const add = (code, severity, details = {}) => findings.push({ code, severity, ...details });
  const checkpointValid = checkpoint?.format === 'gonglun-zhihu-crawl' && checkpoint.version === 1;
  if (!checkpointValid) add('checkpoint-unavailable', 'warning');
  if (checkpoint?.archive && !equal(checkpoint.archive, archive)) add('checkpoint-archive-mismatch', 'error');
  if (storedArchive && !equal(storedArchive, archive)) add('archive-file-not-current', 'error');
  const scopedTypes = unique(list(checkpoint?.types).filter(type => TYPES.includes(type)));
  const selected = list(checkpoint?.targets).length > 0;
  const incremental = checkpoint?.sync?.mode === 'incremental';
  const currentThreadIds = new Set(scopedTypes.flatMap(type => list(checkpoint?.collections?.[type]?.ids).map(sourceId => `${type}:${sourceId}`)));
  const currentThread = threadId => !incremental || currentThreadIds.has(threadId);
  const active = checkpointValid && (checkpoint.status !== 'complete' || list(checkpoint.queue).length > 0);
  if (active) add('crawl-not-finished', 'warning', { status: checkpoint.status, pendingRequests: list(checkpoint.queue).length });
  if (checkpoint?.status === 'complete' && list(checkpoint.queue).length) add('completed-with-pending-requests', 'error');
  if (checkpoint?.result === 'partial') add('crawler-reported-partial', 'warning');
  if (!sameOwner(archive.owner, checkpoint?.owner || archive.owner)) add('owner-not-confirmed', 'error');
  const owner = checkpoint?.owner || archive.owner;
  const items = new Map(), byThread = new Map();
  for (const item of archive.items) {
    const key = keyOf(item);
    if (!TYPES.includes(item.type) || !id(item.id)) add('invalid-item-identity', 'error', { itemKey: key });
    if (items.has(key)) add('duplicate-item', 'error', { itemKey: key });
    items.set(key, item);
    if (!sameOwner(item.author, owner)) add('item-owner-not-confirmed', 'error', { itemKey: key });
    if (currentThread(key) && item.completeness?.body !== 'complete') add('item-body-incomplete', 'warning', { itemKey: key, state: item.completeness?.body || 'unknown' });
    if (typeof item.text !== 'string') add('item-body-not-text', 'error', { itemKey: key });
    if (currentThread(key) && item.completeness?.comments !== 'complete') add('item-comments-incomplete', 'warning', { itemKey: key, state: item.completeness?.comments || 'unknown' });
  }
  const archivedCommentCounts = new Map();
  const archivedCommentKeys = new Set();
  for (const comment of archive.comments) {
    const threadId = id(comment.threadId), sourceId = commentId(comment);
    if (!threadId || !sourceId || comment.identity !== 'source' || !id(comment.sourceId)) add('comment-identity-unverified', 'warning', { threadId, commentId: sourceId });
    if (!items.has(threadId)) add('comment-thread-missing', 'error', { threadId, commentId: sourceId });
    const archivedKey = JSON.stringify([threadId, sourceId]);
    if (archivedCommentKeys.has(archivedKey)) add('duplicate-comment', 'error', { threadId, commentId: sourceId });
    else { archivedCommentKeys.add(archivedKey); archivedCommentCounts.set(threadId, (archivedCommentCounts.get(threadId) || 0) + 1); }
    if (typeof comment.text !== 'string') add('comment-body-not-text', 'error', { threadId, commentId: sourceId });
    // Retained comments outside the current incremental response are history,
    // never evidence that this round re-fetched a parent or an entire thread.
    if (incremental && (!currentThread(threadId) || !list(checkpoint?.threads?.[threadId]?.commentIds).includes(sourceId))) continue;
    if (!byThread.has(threadId)) byThread.set(threadId, new Map());
    const records = byThread.get(threadId);
    // The archive may retain an older known parent for display. Completeness
    // must use this crawl's observation, not a value retained from past visits.
    const relation = checkpoint?.threads?.[threadId]?.commentRelations?.[sourceId];
    const latest = list(comment.versions).at(-1) || comment;
    records.set(sourceId, { ...comment,
      parentCommentId: relation ? relation.parentCommentId : latest.parentCommentId,
      rootCommentId: relation ? relation.rootCommentId : latest.rootCommentId,
      replyToAuthor: relation ? relation.hasReplyToAuthor ? true : null : latest.replyToAuthor,
    });
    if (comment.completeness?.body !== 'complete') add('comment-body-incomplete', 'warning', { threadId, commentId: sourceId, state: comment.completeness?.body || 'unknown' });
  }
  const questionRecords = new Map(archive.items.filter(item => item.type === 'answer' && id(item.question?.id)).map(item => [item.question.id, item.question]));
  for (const question of list(archive.questions)) questionRecords.set(question.id, question);
  const currentQuestionIds = new Set(archive.items.filter(item => item.type === 'answer' && currentThread(keyOf(item))).map(item => item.question?.id));
  for (const item of archive.items.filter(item => item.type === 'answer' && currentThread(keyOf(item)))) if (!id(item.question?.id)) add('question-reference-missing', 'warning', { itemKey: keyOf(item) });
  for (const [questionId, question] of questionRecords) {
    if (incremental && !currentQuestionIds.has(questionId)) continue;
    for (const field of ['title', 'body']) if (question.completeness?.[field] !== 'complete') add('question-field-incomplete', 'warning', { questionId, field, state: question.completeness?.[field] || 'unknown' });
    if (question.completeness?.body === 'complete' && typeof question.text !== 'string') add('question-complete-without-body', 'error', { questionId });
  }

  const perType = TYPES.map(type => {
    const expected = count(owner?.counts?.[type]), collection = checkpoint?.collections?.[type];
    const ids = unique(list(collection?.ids)), archivedIds = [...items.values()].filter(item => item.type === type).map(item => item.id);
    const currentIds = selected ? list(checkpoint.targets).filter(item => item.type === type).map(item => item.id) : ids;
    const inScope = selected ? currentIds.length > 0 : scopedTypes.includes(type);
    if (inScope && !selected) {
      if (!collection || collection.isEnd !== true) add('collection-not-ended', 'warning', { type });
      else if (collection.status !== 'complete') add('collection-validation-incomplete', 'warning', { type });
      if (expected === null) add('owner-count-unknown', 'warning', { type });
      else if (ids.length !== expected) add('owner-count-mismatch', 'error', { type, reported: expected, collected: ids.length });
      if (list(collection?.ids).length !== ids.length) add('duplicate-collection-id', 'error', { type });
      if (count(collection?.expected) !== null && collection.expected !== ids.length) add('collection-count-mismatch', 'error', { type, reported: collection.expected, collected: ids.length });
      if (list(collection?.issues).length) add('collection-issues', 'warning', { type, count: collection.issues.length });
    }
    for (const sourceId of currentIds) {
      if (!items.has(`${type}:${sourceId}`)) add('listed-item-not-archived', 'error', { itemKey: `${type}:${sourceId}` });
      if (!checkpoint?.threads?.[`${type}:${sourceId}`]) add('listed-item-thread-missing', 'error', { itemKey: `${type}:${sourceId}` });
    }
    const retainedIds = archivedIds.filter(value => !currentIds.includes(value));
    if (retainedIds.length) add('historical-items-outside-current-list', 'info', { type, count: retainedIds.length });
    return { type, inScope, reportedOwnerCount: expected, archivedUnique: archivedIds.length, currentUnique: currentIds.length,
      currentCountMatches: !selected && expected !== null ? currentIds.length === expected : null,
      archivedCountMatches: expected !== null ? archivedIds.length === expected : null,
      collectionEnded: collection?.isEnd === true, collectionStatus: collection?.status || 'unknown', retainedHistoricalItems: retainedIds.length };
  });

  const relationships = { comments: [...byThread.values()].reduce((sum, records) => sum + records.size, 0), roots: 0, replies: 0, unknownParents: 0, danglingParents: 0, danglingRoots: 0, rootMismatches: 0, cycles: 0, maxDepth: 0 };
  for (const [threadId, records] of byThread) {
    const aliases = new Map();
    for (const [sourceId, record] of records) for (const alias of unique([sourceId, id(record.id)].filter(Boolean))) {
      if (aliases.has(alias) && aliases.get(alias) !== sourceId) add('ambiguous-comment-identity', 'error', { threadId, commentId: alias });
      aliases.set(alias, sourceId);
    }
    const parents = new Map(), declaredRoots = new Map();
    for (const [sourceId, record] of records) {
      const parent = id(record.parentCommentId), root = id(record.rootCommentId);
      if (!root) add('root-unverified', 'warning', { threadId, commentId: sourceId });
      parents.set(sourceId, parent ? aliases.get(parent) || parent : null);
      declaredRoots.set(sourceId, root ? aliases.get(root) || root : null);
      if (parent) {
        relationships.replies++;
        if (!aliases.has(parent)) { relationships.danglingParents++; add('dangling-parent', 'error', { threadId, commentId: sourceId, parentCommentId: parent }); }
      } else if (!root || (aliases.get(root) || root) !== sourceId || record.replyToAuthor) {
        relationships.unknownParents++; add('unknown-parent', 'warning', { threadId, commentId: sourceId });
      } else relationships.roots++;
      if (root && !aliases.has(root)) { relationships.danglingRoots++; add('dangling-root', 'error', { threadId, commentId: sourceId, rootCommentId: root }); }
    }
    // Memoized parent walks are linear even for very deep discussions.
    const resolved = new Map();
    for (const start of records.keys()) {
      if (resolved.has(start)) continue;
      const path = [], positions = new Map();
      let current = start, result = null, depth = -1;
      while (current && records.has(current) && !resolved.has(current)) {
        if (positions.has(current)) {
          const cycle = path.slice(positions.get(current));
          relationships.cycles++; add('parent-cycle', 'error', { threadId, commentIds: cycle });
          break;
        }
        positions.set(current, path.length); path.push(current);
        const parent = parents.get(current);
        if (!parent) { if (declaredRoots.get(current) === current && !records.get(current).replyToAuthor) result = current; break; }
        current = parent;
      }
      if (resolved.has(current)) ({ root: result, depth } = resolved.get(current));
      for (const value of path.reverse()) { depth = result ? depth + 1 : -1; resolved.set(value, { root: result, depth }); }
    }
    for (const [sourceId, result] of resolved) {
      relationships.maxDepth = Math.max(relationships.maxDepth, result.depth);
      const declared = declaredRoots.get(sourceId);
      if (result.root && declared && declared !== result.root) { relationships.rootMismatches++; add('root-path-mismatch', 'error', { threadId, commentId: sourceId, declaredRootCommentId: declared, actualRootCommentId: result.root }); }
    }
  }

  const threads = [];
  for (const [threadId, item] of items) {
    const progress = checkpoint?.threads?.[threadId], records = byThread.get(threadId) || new Map();
    if (!currentThread(threadId)) {
      threads.push({ threadId, evidence: 'historical', currentUniqueComments: null, archivedUniqueComments: archivedCommentCounts.get(threadId) || 0,
        notice: '本轮列表未再次列出；原作品和评论作为历史保留，未推断删除，也未宣称本轮已经核验。' });
      continue;
    }
    const currentIds = unique(list(progress?.commentIds)), roots = unique(list(progress?.root?.ids));
    const expected = count(progress?.reportedCount) ?? count(item.completeness?.reportedCount);
    const observed = progress ? currentIds.length : records.size;
    if (expected === null) add('comment-count-unknown', 'warning', { threadId });
    else if (expected !== observed) add('comment-count-mismatch', 'error', { threadId, reported: expected, collected: observed });
    if (progress) {
      if (!progress.finalized) add('thread-not-finalized', 'warning', { threadId });
      if (progress.root?.isEnd !== true) add('root-pagination-incomplete', 'warning', { threadId });
      else if (progress.root?.status !== 'complete') add('root-validation-incomplete', 'warning', { threadId });
      if (list(progress.commentIds).length !== currentIds.length) add('duplicate-thread-comment-id', 'error', { threadId });
      for (const sourceId of currentIds) if (!records.has(sourceId)) add('thread-comment-not-archived', 'error', { threadId, commentId: sourceId });
      const currentSet = new Set(currentIds);
      for (const sourceId of currentIds) {
        const record = records.get(sourceId);
        if (record?.parentCommentId && !currentSet.has(record.parentCommentId)) add('current-parent-not-captured', 'error', { threadId, commentId: sourceId, parentCommentId: record.parentCommentId });
        if (record?.rootCommentId && !currentSet.has(record.rootCommentId)) add('current-root-not-captured', 'error', { threadId, commentId: sourceId, rootCommentId: record.rootCommentId });
      }
      if (list(progress.root?.ids).length !== roots.length) add('duplicate-root-id', 'error', { threadId });
      if (list(progress.issues).length || list(progress.root?.issues).length) add('thread-issues', 'warning', { threadId, count: list(progress.issues).length + list(progress.root?.issues).length });
      const partition = new Map();
      for (const rootId of roots) {
        partition.set(rootId, 'root');
        const root = records.get(rootId), child = progress.children?.[rootId];
        if (!root || root.parentCommentId || root.rootCommentId !== rootId) add('root-scope-inconsistent', 'error', { threadId, rootCommentId: rootId });
        if (!child) add('child-scope-missing', 'error', { threadId, rootCommentId: rootId });
      }
      for (const [rootId, child] of Object.entries(progress.children || {})) {
        const childIds = unique(list(child.ids));
        if (!roots.includes(rootId)) add('child-scope-without-root', 'error', { threadId, rootCommentId: rootId });
        if (child.isEnd !== true) add('child-pagination-incomplete', 'warning', { threadId, rootCommentId: rootId });
        else if (child.status !== 'complete') add('child-validation-incomplete', 'warning', { threadId, rootCommentId: rootId });
        if (count(child.expected) !== null && child.expected !== childIds.length) add('child-count-mismatch', 'error', { threadId, rootCommentId: rootId, reported: child.expected, collected: childIds.length });
        if (childIds.length !== list(child.ids).length) add('duplicate-child-id', 'error', { threadId, rootCommentId: rootId });
        if (list(child.issues).length) add('child-scope-issues', 'warning', { threadId, rootCommentId: rootId, count: child.issues.length });
        for (const sourceId of childIds) {
          if (partition.has(sourceId)) add('comment-in-multiple-scopes', 'error', { threadId, commentId: sourceId, rootCommentId: rootId });
          partition.set(sourceId, rootId);
          const comment = records.get(sourceId);
          if (!comment || comment.rootCommentId !== rootId) add('child-scope-root-mismatch', 'error', { threadId, commentId: sourceId, rootCommentId: rootId });
        }
      }
      for (const sourceId of currentIds) if (!partition.has(sourceId)) add('comment-without-pagination-scope', 'error', { threadId, commentId: sourceId });
      for (const sourceId of partition.keys()) if (!currentIds.includes(sourceId)) add('pagination-comment-not-in-thread', 'error', { threadId, commentId: sourceId });
    } else add('thread-progress-unavailable', 'warning', { threadId });
    threads.push({ threadId, evidence: progress?.reusedFrom ? 'reused' : 'fetched', reusedFrom: progress?.reusedFrom || null,
      commentsVerifiedAt: progress?.reusedFrom?.commentsVerifiedAt || progress?.commentsVerifiedAt || null,
      reportedCommentCount: expected, currentUniqueComments: progress ? currentIds.length : null, archivedUniqueComments: archivedCommentCounts.get(threadId) || 0,
      countMatches: expected === null ? null : expected === observed, rootCount: roots.length, childScopeCount: Object.keys(progress?.children || {}).length,
      rootEnded: progress?.root?.isEnd === true, allChildrenEnded: progress ? Object.values(progress.children || {}).every(child => child.isEnd === true) : false,
      allChildrenValidated: progress ? Object.values(progress.children || {}).every(child => child.status === 'complete') : false,
      root: { status: progress?.root?.status || 'unknown', isEnd: progress?.root?.isEnd === true, uniqueComments: roots.length,
        pagesVisited: list(progress?.root?.seenUrls).length, upstreamTotals: list(progress?.root?.reportedTotals), notice: '根分页的上游 total 不作为根评论数量证明。' },
      children: Object.entries(progress?.children || {}).map(([rootCommentId, child]) => ({ rootCommentId, status: child.status,
        isEnd: child.isEnd === true, reportedChildCount: count(child.expected), uniqueComments: unique(list(child.ids)).length,
        countMatches: count(child.expected) === null ? null : child.expected === unique(list(child.ids)).length, pagesVisited: list(child.seenUrls).length })),
      finalized: progress?.finalized === true, body: item.completeness?.body || 'unknown', comments: item.completeness?.comments || 'unknown' });
  }
  const unparsedCount = list(checkpoint?.unparsedRecords).length, missingItemCount = list(checkpoint?.missingItems).length;
  if (unparsedCount) add('unparsed-records', 'warning', { count: unparsedCount });
  if (missingItemCount) add('unavailable-items', 'warning', { count: missingItemCount });
  const historicalIssues = unique([archive, ...archive.items, ...archive.comments, ...questionRecords.values()].flatMap(record => list(record.issues)).map(value => typeof value === 'string' ? value : value.code || 'unclassified'));
  if (historicalIssues.length) add('source-issue-history', 'info', { codes: historicalIssues });
  const reusedThreads = Object.entries(checkpoint?.threads || {}).filter(([, thread]) => thread.reusedFrom);
  if (reusedThreads.length) add('historical-comment-reuse', 'info', { threads: reusedThreads.length,
    comments: reusedThreads.reduce((sum, [, thread]) => sum + list(thread.commentIds).length, 0),
    notice: '本轮未重新请求这些评论；作品正文、更新时间及数量相同不能排除评论编辑或等量增删。' });
  if (reusedThreads.length && !incremental) add('reuse-outside-incremental-scope', 'error');
  if (incremental) {
    const actual = reusedThreads.map(([threadId]) => threadId).sort();
    if (!equal(actual, list(checkpoint.sync.reusedThreadIds).slice().sort())) add('incremental-reuse-list-mismatch', 'error');
    const tracked = ['reusedThreadIds', 'refreshedThreadIds', 'newThreadIds'].flatMap(field => list(checkpoint.sync[field]));
    if (unique(tracked).length !== tracked.length || tracked.some(threadId => !checkpoint.threads[threadId])
      || Object.keys(checkpoint.threads).some(threadId => !tracked.includes(threadId))) add('incremental-thread-tracking-mismatch', 'error');
    for (const [threadId, thread] of reusedThreads) {
      const baseline = checkpoint.incrementalBaseline?.threads?.[threadId];
      if (!baseline || baseline.item?.completeness?.body !== 'complete' || baseline.item?.completeness?.comments !== 'complete'
        || !['text', 'html', 'title'].every(field => equal(baseline.item[field] || '', thread.item?.[field] || ''))
        || !equal(baseline.item.updatedAt || null, thread.item?.updatedAt || null)
        || !['media', 'sourceLabels'].every(field => equal(baseline.item[field] || [], thread.item?.[field] || []))
        || baseline.reportedCount !== thread.reportedCount || baseline.item.completeness.reportedCount !== thread.item?.completeness?.reportedCount
        || !['root', 'children', 'commentIds', 'commentRelations'].every(field => equal(baseline[field] ?? null, thread[field] ?? null))
        || thread.reusedFrom.baselineUpdatedAt !== checkpoint.sync.baselineUpdatedAt
        || thread.reusedFrom.baselineFinishedAt !== checkpoint.sync.baselineFinishedAt
        || thread.reusedFrom.commentsVerifiedAt !== (baseline.reusedFrom?.commentsVerifiedAt || baseline.commentsVerifiedAt || checkpoint.sync.baselineFinishedAt)) {
        add('incremental-reuse-evidence-mismatch', 'error', { threadId });
      }
    }
  }
  const evidenceComplete = checkpointValid && !active && !findings.some(value => value.severity !== 'info');
  const sourceComplete = evidenceComplete && reusedThreads.length === 0;
  const incrementalComplete = incremental && evidenceComplete && checkpoint.sync.result === 'complete' && checkpoint.result === 'complete';
  if (checkpoint?.result === 'complete' && !active && !evidenceComplete) add('complete-claim-not-verified', 'error');
  const sourceFindings = findings.length;
  const nativeAudit = { status: native ? 'pending' : 'not-provided', messages: 0, sourceMessages: 0, generatedCategories: 0, localOperations: 0, corrections: 0, inactiveCorrections: 0 };
  if (!native) add('native-file-unavailable', 'warning');
  else {
    try {
      adapter ||= await loadViewAdapter();
      if (isCompactZhihuView(native)) {
        const actual = validateCompactZhihuView(native), actualById = new Map(actual.messages.map(message => [message.id, message]));
        const rebuilt = adapter.prepareZhihuForViewing(overrides ? { format: 'gonglun-zhihu-reviewed', version: 2, archive, overrides } : archive);
        const expected = compactZhihuView(rebuilt);
        if (!equal(actual.source, expected.source)) add('native-source-identity-mismatch', 'error');
        const body = message => message && { id: message.id, authorId: message.authorId,
          parts: message.parts.filter(part => !['relation', 'display'].includes(part.type)) };
        for (const message of expected.messages) if (/^zhihu:(item|comment|question):/.test(message.id) && !equal(body(message), body(actualById.get(message.id)))) add('native-message-projection-mismatch', 'error', { messageId: message.id });
        nativeAudit.messages = actual.messages.length;
        nativeAudit.sourceMessages = actual.messages.filter(message => /^zhihu:(item|comment|question):/.test(message.id)).length;
        nativeAudit.generatedCategories = actual.messages.filter(message => message.id.startsWith('zhihu:type:')).length;
        nativeAudit.localOperations = null;
        nativeAudit.status = findings.slice(sourceFindings).some(value => value.severity !== 'info') ? 'invalid' : 'complete';
      } else {
      if (native.format !== 'gonglun-view-3' || !Array.isArray(native.messages) || !native.zhihu) throw new Error('not-native');
      if (!equal(native.zhihu.archive, archive)) add('native-source-archive-mismatch', 'error');
      const rebuilt = adapter.prepareZhihuForViewing(native);
      const expected = new Map(rebuilt.messages.map(message => [message.id, message]));
      const actual = new Map();
      for (const message of native.messages) {
        if (actual.has(message.id)) add('native-duplicate-message', 'error', { messageId: message.id });
        actual.set(message.id, message);
        if (!expected.has(message.id)) add('native-unexpected-message', 'error', { messageId: message.id });
        else if (!equal(message, expected.get(message.id))) add('native-message-projection-mismatch', 'error', { messageId: message.id });
      }
      for (const messageId of expected.keys()) if (!actual.has(messageId)) add('native-message-missing', 'error', { messageId });
      for (const field of ['relations', 'byMessageId', 'inactiveRelationIds', 'membershipParents']) if (!equal(native.zhihu[field], rebuilt.zhihu[field])) add('native-derived-metadata-mismatch', 'error', { field });
      if (!equal(native.zhihu.localOperations, rebuilt.zhihu.localOperations)) add('native-local-history-mismatch', 'error');
      if (overrides) {
        const revisions = rebuilt.zhihu.overrides.revisions;
        if (!list(overrides.revisions).every((value, index) => equal(value, revisions[index]))) add('native-override-history-not-preserved', 'error');
      }
      if (previousNative) {
        const previous = adapter.prepareZhihuForViewing(previousNative);
        for (const field of ['operations', 'messages', 'replyDefinitions']) {
          const older = previous.zhihu.localOperations[field], newer = rebuilt.zhihu.localOperations[field];
          if (!older.every((value, index) => equal(value, newer[index]))) add('native-local-history-not-preserved', 'error', { field });
        }
        if (!previous.zhihu.overrides.revisions.every((value, index) => equal(value, rebuilt.zhihu.overrides.revisions[index]))) add('native-override-history-not-preserved', 'error');
      }
      nativeAudit.messages = actual.size;
      nativeAudit.sourceMessages = Object.values(rebuilt.zhihu.byMessageId).filter(value => ['item', 'comment', 'question'].includes(value.kind)).length;
      nativeAudit.generatedCategories = Object.values(rebuilt.zhihu.byMessageId).filter(value => value.kind === 'type-category').length;
      nativeAudit.localOperations = rebuilt.zhihu.localOperations.operations.length;
      nativeAudit.corrections = rebuilt.zhihu.localOperations.messages.filter(value => value.relationType === 'CORRECT').length;
      nativeAudit.inactiveCorrections = Object.values(rebuilt.zhihu.byMessageId).filter(value => value.kind === 'local-correction' && value.active === false).length;
      nativeAudit.status = findings.slice(sourceFindings).some(value => value.severity !== 'info') ? 'invalid' : 'complete';
      }
    } catch { nativeAudit.status = 'invalid'; add('native-validation-failed', 'error'); }
  }
  const nativeComplete = nativeAudit.status === 'complete';
  const wholeAccount = !selected && TYPES.every(type => scopedTypes.includes(type));
  return {
    format: 'gonglun-zhihu-audit', version: 1, auditedAt, archiveUpdatedAt: archive.updatedAt || null, archiveSha256: digest(archive),
    notice: '本审计只核对已保存的原站响应、分页、关系及本地阅览投影；不访问网络，不保证原站接口公开了所有内容，不把本地更正视为原站补采。历史问题与当前完整性分开记录。',
    scope: selected ? 'selected-items' : wholeAccount ? 'account' : 'selected-types',
    status: active ? 'in-progress' : (sourceComplete || incrementalComplete) && nativeComplete ? 'complete' : 'partial',
    sourceComplete, incrementalComplete, nativeComplete, accountComplete: wholeAccount && sourceComplete && nativeComplete,
    sync: incremental ? { mode: 'incremental', baselineUpdatedAt: checkpoint.sync.baselineUpdatedAt, baselineFinishedAt: checkpoint.sync.baselineFinishedAt,
      freshCommentVerification: reusedThreads.length === 0, reusedThreads: reusedThreads.length,
      reusedComments: reusedThreads.reduce((sum, [, thread]) => sum + list(thread.commentIds).length, 0),
      refreshedThreads: list(checkpoint.sync.refreshedThreadIds).length, newThreads: list(checkpoint.sync.newThreadIds).length,
      retainedUnlistedThreads: threads.filter(thread => thread.evidence === 'historical').length } : null,
    checkpoint: { status: checkpoint?.status || null, result: checkpoint?.result || null, pendingRequests: list(checkpoint?.queue).length, requestCount: count(checkpoint?.requestCount) },
    counts: { items: items.size, comments: archive.comments.length, questions: questionRecords.size, unparsedRecords: unparsedCount, missingItems: missingItemCount,
      errors: findings.filter(value => value.severity === 'error').length, warnings: findings.filter(value => value.severity === 'warning').length },
    perType, relationships, threads, native: nativeAudit, findings,
  };
}

async function physical(path) {
  try { return await realpath(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; const parent = dirname(path); if (parent === path) throw error; return join(await physical(parent), basename(path)); }
}

async function main() {
  const { values } = parseArgs({ options: { dir: { type: 'string' }, out: { type: 'string' }, previous: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help || !values.dir) { console.log('离线完整性审计：node src/audit.mjs --dir <采集目录> [--previous <先前阅览文件>] [--out <派生审计报告.json>]\n默认只输出报告，不修改采集目录；不会访问网络。'); return; }
  const directory = resolve(values.dir), names = ['checkpoint.json', 'archive.json', 'gonglun.json', 'overrides.json'];
  const [checkpoint, archive, native, overrides] = await Promise.all(names.map(name => (name === 'checkpoint.json' ? readCheckpoint : readJSON)(join(directory, name), null)));
  const previousNative = values.previous ? await readJSON(resolve(values.previous)) : undefined;
  const report = await auditCrawl({ checkpoint, archive: checkpoint?.archive || archive, storedArchive: archive, native, overrides, previousNative });
  if (values.out) {
    const target = await physical(resolve(values.out));
    const protectedNames = [...names, 'checkpoint.journal.ndjson', 'checkpoint.json.before-journal.json', 'reviewed.json', 'archive.md', 'missing-content.json', 'session.json'];
    const protectedPaths = await Promise.all([...protectedNames.map(name => join(directory, name)), ...(values.previous ? [resolve(values.previous)] : [])].map(physical));
    if (protectedPaths.includes(target) || protectedNames.includes(basename(target).toLowerCase())) throw new Error('审计报告不能覆盖原始资料、检查点、登录文件或阅览文件。');
    const existing = await readJSON(target, null);
    if (existing && existing.format !== 'gonglun-zhihu-audit') throw new Error('目标已有其他资料，审计报告不会覆盖。');
    await writeJSON(target, report);
    console.log(`审计报告：${target}\n状态：${report.status}；作品 ${report.counts.items}；评论 ${report.counts.comments}；错误 ${report.counts.errors}；待确认 ${report.counts.warnings}`);
  } else console.log(JSON.stringify(report, null, 2));
  if (!(report.accountComplete || report.incrementalComplete && report.nativeComplete)) process.exitCode = 2;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.code ? `审计文件无法读取或写入（${error.code}），原始资料未修改。` : error.message); process.exitCode = 1; });
