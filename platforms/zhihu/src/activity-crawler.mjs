import { createArchive, mergeCapture } from './archive.mjs';
import { memberUrl, normalizeMember, normalizeItem, normalizeComment, detailUrl, rootCommentsUrl, childCommentsUrl } from './api.mjs';
import { foldersUrl, folderItemsUrl, activitiesUrl, normalizeFolder, normalizeActivityEvent, activityPageInfo,
  sameActivityOwner, activityEvidence, evidenceKey, activityCount, safeSourceUrl } from './activity-api.mjs';

const FORMAT = 'gonglun-zhihu-activity-crawl';
const TYPES = ['answer', 'article', 'pin'];
const now = () => new Date().toISOString();
const key = task => `${task.kind}:${task.threadId || ''}:${task.url}`;
const unique = values => [...new Set(values)];
const series = (expected = null) => ({ isEnd: false, seenUrls: [], ids: [], expected, reportedTotals: [], issues: [] });
const issue = (code, message, url) => ({ code, message, ...(url ? { url: safeSourceUrl(url) } : {}) });

// Page size is not part of a child-comment cursor's identity. Old checkpoints
// retain their original URLs and completed keys even when a request uses 50.
const taskPageKeys = new WeakMap(), completedIndexes = new WeakMap();
function pageKey(taskOrKey) {
  const value = typeof taskOrKey === 'string' ? taskOrKey : key(taskOrKey);
  if (!value.startsWith('child-comments:')) return value;
  const cached = typeof taskOrKey === 'object' && taskPageKeys.get(taskOrKey);
  if (cached?.value === value) return cached.key;
  let start = value.indexOf('https://');
  if (start < 0) start = value.indexOf('http://');
  if (start < 0) return value;
  const url = new URL(value.slice(start));
  url.searchParams.delete('limit'); url.searchParams.sort();
  const result = value.slice(0, start) + url.href;
  if (typeof taskOrKey === 'object') taskPageKeys.set(taskOrKey, { value, key: result });
  return result;
}
function completedPages(completed) {
  let index = completedIndexes.get(completed);
  if (!index || index.length !== completed.length) {
    index = { length: completed.length, keys: new Set(completed.map(pageKey)) };
    completedIndexes.set(completed, index);
  }
  return index.keys;
}
function completeTask(state, task) {
  const index = completedPages(state.completed);
  state.completed.push(key(task)); index.add(pageKey(task));
  completedIndexes.set(state.completed, { length: state.completed.length, keys: index });
}
function childTaskWithSize(task, size) {
  const url = new URL(task.url);
  if (url.searchParams.get('limit') === String(size)) return task;
  url.searchParams.set('limit', String(size));
  return { ...task, url: url.href };
}
async function requestPage(state, task, transport) {
  if (task.kind !== 'child-comments') return { task, raw: await transport.request(task.url) };
  const progress = state.references[task.threadId].children[task.rootId];
  const small = childTaskWithSize(task, 20);
  const large = Number.isSafeInteger(progress.expected) && progress.expected - progress.ids.length > 20 && progress.pageSize !== 20;
  if (!large) return { task: small, raw: await transport.request(small.url) };
  const preferred = childTaskWithSize(task, 50);
  let raw;
  try { raw = await transport.request(preferred.url); }
  catch (error) {
    // Permission and throttling responses still pause immediately. Only a
    // rejected page-size parameter can fall back to the already supported size.
    if (![400, 422].includes(error?.status)) throw error;
  }
  if (raw && activityPageInfo(raw, preferred.url).data.length) return { task: preferred, raw };
  // An unexpectedly empty larger page must never mark an unfinished thread
  // complete. Confirm with 20, and remember that choice for this child series.
  return { task: small, raw: await transport.request(small.url), smallPagesOnly: true };
}

function sync(state) {
  if (state.archive) state.archive = { ...state.archive, activitySource: { version: 1, scope: state.scope,
    events: state.events, folders: state.folders, coverage: state.coverage, unparsedRecords: state.unparsedRecords } };
  return state;
}

// Each page is a transaction. Unchanged records are shared between immutable
// checkpoints; only the lists and references this page may modify are copied.
const origins = new WeakMap();
function copySeries(value) {
  return { ...value, seenUrls: [...value.seenUrls], ids: [...value.ids],
    reportedTotals: [...(value.reportedTotals || [])], issues: [...value.issues] };
}
function forkState(state) {
  const next = { ...state, queue: [...state.queue], completed: [...state.completed],
    references: { ...state.references }, folderProgress: { ...state.folderProgress }, list: copySeries(state.list),
    events: [...state.events], folders: [...state.folders], currentEventIds: state.currentEventIds ? [...state.currentEventIds] : undefined,
    currentFolderIds: state.currentFolderIds ? [...state.currentFolderIds] : undefined, unparsedRecords: [...state.unparsedRecords] };
  completedIndexes.set(next.completed, { length: next.completed.length, keys: new Set(completedPages(state.completed)) });
  origins.set(next, state);
  return next;
}
function writableReference(state, threadId) {
  const reference = state.references[threadId];
  if (reference && reference === origins.get(state)?.references[threadId]) {
    state.references[threadId] = { ...reference, eventIds: [...reference.eventIds], root: copySeries(reference.root),
      children: { ...reference.children }, commentRelations: { ...reference.commentRelations }, issues: [...reference.issues] };
  }
  return state.references[threadId];
}
function enqueue(state, task) {
  const identity = pageKey(task);
  if (!completedPages(state.completed).has(identity) && !state.queue.some(entry => pageKey(entry) === identity)) state.queue.push(task);
}
function observe(state, task, { items = [], comments = [], issues = [] } = {}) {
  const questions = items.filter(item => item.type === 'answer' && typeof item.question?.id === 'string' && item.question.id)
    .map(item => item.question);
  state.archive = mergeCapture(state.archive, { owner: state.owner, method: 'authenticated-api-crawl', capturedAt: now(),
    pageUrl: task.url, items, comments, questions, issues, coverage: { scope: state.scope, complete: false,
      reason: '仅由本人收藏夹或动态响应引用的资料；不声明全账号或全部历史。' } });
}
function saveRecord(records, incoming) {
  const position = records.findIndex(record => record.id === incoming.id), previous = records[position];
  if (!previous) {
    records.push({ ...incoming, firstCapturedAt: incoming.capturedAt, lastCapturedAt: incoming.capturedAt, versions: [structuredClone(incoming)] });
    return;
  }
  const comparable = value => { const { capturedAt, firstCapturedAt, lastCapturedAt, versions, ...source } = value; return source; };
  const versions = previous.versions ? [...previous.versions] : [comparable(previous)];
  if (!versions.some(value => evidenceKey(comparable(value)) === evidenceKey(comparable(incoming)))) versions.push(structuredClone(incoming));
  records[position] = { ...previous, ...incoming, versions, lastCapturedAt: incoming.capturedAt };
}
function unparsed(state, task, raw, code, message) {
  const entry = { task: task.kind, sourceUrl: safeSourceUrl(task.url), source: activityEvidence(raw), issue: issue(code, message, task.url) };
  if (!state.unparsedRecords.some(value => evidenceKey(value) === evidenceKey(entry))) state.unparsedRecords.push(entry);
  return entry.issue;
}
function advance(state, task, progress, page) {
  progress.seenUrls = unique([...progress.seenUrls, task.url]);
  progress.reportedTotals = unique([...(progress.reportedTotals || []), ...(page.total === null ? [] : [page.total])]);
  if (['folders', 'folder-items'].includes(task.kind) && page.total !== null) {
    if (progress.expected === null) progress.expected = page.total;
    else if (progress.expected !== page.total) progress.issues.push(issue('source-count-changed', '收藏列表报告数量与先前观察不一致。', task.url));
  }
  if (page.isEnd) {
    progress.isEnd = true;
    if (progress.expected !== null && progress.ids.length !== progress.expected) progress.issues.push(issue('source-count-mismatch',
      `原站报告 ${progress.expected} 条，本轮取得 ${progress.ids.length} 条。`, task.url));
    return;
  }
  const next = { ...task, url: page.next };
  const identity = pageKey(next);
  if (progress.seenUrls.some(url => pageKey({ ...task, url }) === identity) || completedPages(state.completed).has(identity)
    || state.queue.some(entry => pageKey(entry) === identity)) {
    progress.issues.push(issue('repeated-pagination-cursor', '原站返回重复游标，已停止此分页，未标为完整。', task.url));
    return;
  }
  enqueue(state, next);
}
function expectedUrl(state, task) {
  if (task.kind === 'member') return memberUrl(state.token);
  if (!state.owner?.id || !state.owner?.token) throw new Error('尚未核实采集账号');
  if (task.kind === 'folders' && state.scope === 'collections') return foldersUrl(state.owner.token);
  if (task.kind === 'activities' && state.scope === 'activities') return activitiesUrl(state.owner.token);
  if (task.kind === 'folder-items' && state.scope === 'collections' && state.folderProgress[task.folderId]) return folderItemsUrl(task.folderId);
  const reference = state.references[task.threadId];
  if (!reference || !TYPES.includes(reference.type) || !/^\d+$/.test(reference.id)) throw new Error('作品任务缺少已取得的本人收藏或动态引用');
  if (task.kind === 'detail') return detailUrl(reference.type, reference.id);
  if (task.kind === 'root-comments') return rootCommentsUrl(reference.type, reference.id);
  if (task.kind === 'child-comments' && reference.children[task.rootId]) return childCommentsUrl(task.rootId);
  throw new Error('采集任务超出本次范围');
}
function validateTask(state, task) {
  const actual = new URL(task.url), expected = new URL(expectedUrl(state, task));
  if (actual.origin !== expected.origin || actual.pathname !== expected.pathname || actual.username || actual.password || actual.hash) throw new Error('任务地址超出本人收藏或动态范围');
}
function registerTarget(state, task, event, raw, pageIssues) {
  const { type, id } = event.target;
  if (!TYPES.includes(type) || !id || !/^\d+$/.test(id)) {
    pageIssues.push(unparsed(state, task, raw, 'unsupported-activity-target', '目标类型或编号尚不能转换；原动态/收藏证据保留，未猜测作品。'));
    return;
  }
  const threadId = `${type}:${id}`;
  let item = null;
  try { item = normalizeItem(raw, type); observe(state, task, { items: [item] }); }
  catch { pageIssues.push(unparsed(state, task, raw, 'malformed-activity-target', '目标摘要无法完整转换，保留原记录并尝试明确编号的作品详情。')); }
  if (!state.references[threadId]) {
    state.references[threadId] = { type, id, eventIds: [], detailComplete: false, expected: null,
      root: series(), children: {}, commentRelations: {}, issues: [], finished: false };
  }
  const reference = writableReference(state, threadId);
  reference.finished = false;
  reference.eventIds = unique([...reference.eventIds, event.id]);
  // Full source content from this exact owned feed is already a valid observation.
  // Do not re-request a detail endpoint merely because the content was in a feed.
  if (item?.completeness.body === 'complete' && activityCount(item.completeness.reportedCount) !== null) {
    reference.detailComplete = true; reference.expected = activityCount(item.completeness.reportedCount);
    state.queue = state.queue.filter(entry => !(entry.kind === 'detail' && entry.threadId === threadId));
    if (state.includeComments) enqueue(state, { kind: 'root-comments', threadId, url: rootCommentsUrl(type, id) });
  } else if (!reference.detailComplete) enqueue(state, { kind: 'detail', threadId, url: detailUrl(type, id) });
}
function processMember(state, task, raw) {
  const owner = normalizeMember(raw);
  if (state.token !== 'me' && ![owner.id, owner.token].includes(state.token)) throw new Error('账号响应与指定账号不一致');
  if (state.owner && sameActivityOwner(owner, state.owner) !== true || state.archive?.owner && sameActivityOwner(owner, state.archive.owner) !== true) throw new Error('检查点属于另一账号，不能混合');
  state.owner = owner;
  state.archive ||= createArchive({ owner, method: 'authenticated-api-crawl' });
  observe(state, task);
  enqueue(state, state.scope === 'collections' ? { kind: 'folders', url: foldersUrl(owner.token) } : { kind: 'activities', url: activitiesUrl(owner.token) });
}
function processFeed(state, task, raw) {
  const page = activityPageInfo(raw, task.url), pageIssues = [];
  if (task.kind === 'folder-items') state.folderProgress[task.folderId] = copySeries(state.folderProgress[task.folderId]);
  const progress = task.kind === 'folder-items' ? state.folderProgress[task.folderId] : state.list;
  // Collection counts describe these folders/items. Dynamic totals have no
  // documented all-history meaning, so do not turn them into a history claim.
  if (task.kind !== 'activities' && progress.expected === null && page.total !== null) progress.expected = page.total;
  for (const entry of page.data) {
    try {
      if (task.kind === 'folders') {
        const folder = normalizeFolder(entry, { sourceUrl: task.url, capturedAt: now() });
        if (sameActivityOwner(folder.creator, state.owner) === false) {
          pageIssues.push(unparsed(state, task, entry, 'foreign-folder', '收藏夹创建者与已核实账号不同，未抓取该收藏夹。')); continue;
        }
        saveRecord(state.folders, folder);
        state.currentFolderIds = unique([...state.currentFolderIds, folder.id]);
        progress.ids = unique([...progress.ids, folder.id]);
        if (!state.folderProgress[folder.id]) {
          state.folderProgress[folder.id] = series(folder.itemCount);
          enqueue(state, { kind: 'folder-items', folderId: folder.id, url: folderItemsUrl(folder.id) });
        }
        continue;
      }
      const event = normalizeActivityEvent(entry, { scope: state.scope, folderId: task.folderId || null, sourceUrl: task.url, capturedAt: now() });
      saveRecord(state.events, event);
      state.currentEventIds = unique([...state.currentEventIds, event.id]);
      progress.ids = unique([...progress.ids, task.kind === 'folder-items' && event.target.id ? `${event.target.type}:${event.target.id}` : event.id]);
      if (sameActivityOwner(event.actor, state.owner) === false || !event.actor && event.actors.length && event.actors.every(actor => sameActivityOwner(actor, state.owner) === false)) {
        pageIssues.push(unparsed(state, task, entry, 'foreign-activity-actor', '动态行为人与已核实账号不同，保留来源证据但未抓取目标。')); continue;
      }
      registerTarget(state, task, event, state.scope === 'collections' ? entry.content : entry.target, pageIssues);
    } catch { pageIssues.push(unparsed(state, task, entry, 'malformed-activity-record', '原站记录无法规范化，已保留未转换证据。')); }
  }
  progress.issues.push(...pageIssues);
  advance(state, task, progress, page);
  observe(state, task, { issues: [...pageIssues, ...progress.issues] });
}
function processDetail(state, task, raw) {
  const reference = writableReference(state, task.threadId), item = normalizeItem(raw, reference.type);
  if (item.id !== reference.id || raw.type && raw.type !== reference.type) throw new Error('详情编号或类型与已取得引用不同');
  reference.detailComplete = item.completeness?.body === 'complete';
  reference.expected = activityCount(item.completeness?.reportedCount);
  observe(state, task, { items: [item] });
  if (state.includeComments) enqueue(state, { kind: 'root-comments', threadId: task.threadId, url: rootCommentsUrl(reference.type, reference.id) });
}
function processComments(state, task, raw) {
  const reference = writableReference(state, task.threadId), page = activityPageInfo(raw, task.url);
  if (task.rootId) reference.children[task.rootId] = copySeries(reference.children[task.rootId]);
  const progress = task.kind === 'root-comments' ? reference.root : reference.children[task.rootId];
  const comments = [], pageIssues = [];
  for (const entry of page.data) {
    try {
      const comment = normalizeComment(entry, { threadId: task.threadId, rootCommentId: task.rootId || String(entry.id ?? '') });
      if (!/^\d+$/.test(comment.id)) throw new Error('无效评论编号');
      if (task.rootId && comment.rootCommentId !== task.rootId) throw new Error('评论原站根编号与请求楼层不一致');
      if (task.rootId && comment.id === task.rootId) throw new Error('子评论接口重复返回根评论自身');
      reference.commentRelations ||= {};
      const previous = reference.commentRelations[comment.id];
      if (previous?.rootCommentId && previous.rootCommentId !== comment.rootCommentId) pageIssues.push(issue('source-root-conflict', '同一评论的原站根楼证据发生冲突，未假定关系完整。', task.url));
      reference.commentRelations[comment.id] = { id: comment.id, rootCommentId: comment.rootCommentId, parentCommentId: comment.parentCommentId,
        replyToAuthor: comment.replyToAuthor, bodyComplete: comment.completeness?.body === 'complete', from: task.kind, issues: comment.issues };
      pageIssues.push(...comment.issues);
      comments.push(comment); progress.ids = unique([...progress.ids, comment.id]);
      if (task.kind === 'root-comments') {
        const expected = activityCount(comment.reportedChildCount);
        const contradictoryPreview = expected === 0 && Array.isArray(entry.child_comments) && entry.child_comments.length > 0;
        if (contradictoryPreview) pageIssues.push(unparsed(state, task, entry, 'child-count-inconsistent', '原站报告没有子评论却返回子评论预览；继续请求子评论，未忽略冲突。'));
        if ((expected !== 0 || contradictoryPreview) && !reference.children[comment.id]) {
          reference.children[comment.id] = series(expected);
          enqueue(state, { kind: 'child-comments', threadId: task.threadId, rootId: comment.id, url: childCommentsUrl(comment.id) });
        }
      }
    } catch { pageIssues.push(unparsed(state, task, entry, 'malformed-source-comment', '评论无法规范化，已保留原记录；未推断父子关系。')); }
  }
  progress.issues.push(...pageIssues); advance(state, task, progress, page);
  observe(state, task, { comments, issues: [...pageIssues, ...progress.issues] });
}
function finishReferences(state) {
  const queuedThreads = new Set(state.queue.map(task => task.threadId));
  for (const [threadId, previous] of Object.entries(state.references)) {
    if (previous.finished || queuedThreads.has(threadId)) continue;
    const reference = writableReference(state, threadId);
    reference.finished = true;
    const item = state.archive.items.find(value => `${value.type}:${value.id}` === threadId);
    if (!item) { reference.issues.push(issue('target-not-retrieved', '未取得引用作品的可转换正文。')); continue; }
    const pages = [reference.root, ...Object.values(reference.children)];
    const ids = unique(pages.flatMap(value => value.ids));
    let complete = state.includeComments && pages.every(value => value.isEnd && !value.issues.length);
    if (state.includeComments && reference.expected === null) {
      complete = false; reference.issues.push(issue('comment-count-unknown', '作品未返回明确评论总数；已读取分页，但无法核对数量完整。'));
    }
    if (reference.expected !== null && ids.length !== reference.expected) {
      complete = false; reference.issues.push(issue('comment-count-mismatch', `作品报告 ${reference.expected} 条评论，本轮取得 ${ids.length} 条。`));
    }
    // Archive fields can retain an older known parent/body when this page omitted it.
    // Completeness must use only this run's direct observations, never retained fields.
    const comments = ids.map(id => reference.commentRelations?.[id]).filter(Boolean);
    if (comments.length !== ids.length) complete = false;
    const rootIds = new Set(reference.root.ids);
    const commentById = new Map(comments.map(comment => [comment.id, comment]));
    const commentIds = new Set(ids);
    for (const comment of comments) {
      const parent = commentById.get(comment.parentCommentId);
      const root = reference.commentRelations?.[comment.rootCommentId];
      if (!comment.bodyComplete || !comment.rootCommentId || !rootIds.has(comment.rootCommentId)
        || !root || root.from !== 'root-comments' || root.parentCommentId || root.replyToAuthor || root.rootCommentId !== root.id
        || comment.from === 'root-comments' && (comment.id !== comment.rootCommentId || comment.parentCommentId || comment.replyToAuthor)
        || comment.parentCommentId && !commentIds.has(comment.parentCommentId)
        || parent && parent.rootCommentId !== comment.rootCommentId
        || comment.id === comment.rootCommentId && comment.parentCommentId
        || comment.rootCommentId !== comment.id && !comment.parentCommentId) complete = false;
      const seen = new Set([comment.id]); let cursor = comment;
      while (cursor?.parentCommentId) {
        if (seen.has(cursor.parentCommentId)) { complete = false; reference.issues.push(issue('reply-cycle', '评论来源关系存在循环，未改写。')); break; }
        seen.add(cursor.parentCommentId); cursor = commentById.get(cursor.parentCommentId);
      }
    }
    observe(state, { url: item.url || state.owner.url }, { items: [{ ...item, completeness: { ...item.completeness,
      comments: state.includeComments ? complete ? 'complete' : 'partial' : 'unknown', loadedCount: ids.length,
      reason: state.includeComments ? complete ? '引用作品根评论和楼中楼全部分页结束，数量及直接父级已核对。' : '评论分页、数量或直接父级仍有缺失。' : '本范围未请求评论。' } }], issues: reference.issues });
    reference.commentsComplete = complete;
  }
}
function updateCoverage(state) {
  const pages = [state.list, ...Object.values(state.folderProgress)];
  const pagesComplete = pages.every(value => value.isEnd && !value.issues.length);
  const references = Object.values(state.references);
  const contentsComplete = references.every(value => value.finished && value.detailComplete && (!state.includeComments || value.commentsComplete) && !value.issues.length);
  state.coverage = { scope: state.scope, status: state.status, includeComments: state.includeComments, pagesComplete, contentsComplete, allHistoryComplete: false,
    reason: state.scope === 'activities' ? '仅记录接口本轮可见的本人动态，不代表全部赞同历史；未出现的旧事件保留，不推断撤赞。'
      : '仅记录本人收藏夹本轮可见内容；旧收藏证据保留，不因本轮未出现推断取消收藏。',
    pending: state.queue.length, currentEventIds: state.currentEventIds, currentFolderIds: state.currentFolderIds,
    observedEvents: state.currentEventIds.length, observedFolders: state.currentFolderIds.length,
    totalEvents: state.events.length, totalFolders: state.folders.length,
    historicalEvents: state.events.filter(value => !state.currentEventIds.includes(value.id)).length,
    historicalFolders: state.folders.filter(value => !state.currentFolderIds.includes(value.id)).length };
  if (state.status === 'complete') state.result = pagesComplete && contentsComplete && !state.unparsedRecords.length ? 'complete' : 'partial';
  sync(state);
}

export function createActivityCrawlState({ token, scope, baseline, includeComments = true } = {}) {
  memberUrl(token);
  if (!['collections', 'activities'].includes(scope)) throw new TypeError('仅支持 collections 或 activities 范围');
  if (typeof includeComments !== 'boolean') throw new TypeError('评论范围必须明确');
  if (baseline && (baseline.format !== FORMAT || baseline.version !== 1 || baseline.scope !== scope || baseline.token !== token
    || baseline.status !== 'complete' || baseline.queue?.length || baseline.includeComments !== includeComments)) throw new TypeError('增量基线必须是同账号同范围且队列已结束的检查点');
  const previous = baseline ? structuredClone(baseline) : null;
  const state = { format: FORMAT, version: 1, token, scope, includeComments, owner: previous?.owner || null,
    archive: previous?.archive || null, events: previous?.events || [], folders: previous?.folders || [], currentEventIds: [], currentFolderIds: [],
    queue: [{ kind: 'member', url: memberUrl(token) }], completed: [], list: series(), folderProgress: {}, references: {},
    unparsedRecords: previous?.unparsedRecords || [], requestCount: previous?.requestCount || 0,
    status: 'ready', result: null, lastError: null, createdAt: previous?.createdAt || now(), updatedAt: now(), coverage: {} };
  updateCoverage(state);
  return state;
}

/** The caller verifies /me before using this independent, explicitly scoped crawler. */
export async function crawlActivity(input, { transport, onCheckpoint = async () => {}, onProgress = () => {}, maxRequests = Infinity, signal } = {}) {
  if (input?.format !== FORMAT || input.version !== 1 || !['collections', 'activities'].includes(input.scope)
    || !Array.isArray(input.queue) || !Array.isArray(input.completed) || !input.list || !input.references || !input.folderProgress) throw new TypeError('收藏/动态检查点结构无效');
  if (!(maxRequests === Infinity || Number.isSafeInteger(maxRequests) && maxRequests >= 0)) throw new TypeError('请求预算无效');
  if (typeof transport?.request !== 'function') throw new TypeError('缺少请求传输器');
  let state = forkState(input), attempts = 0;
  state.currentEventIds ||= state.events.filter(value => state.scope === 'activities' ? state.list.ids.includes(value.id)
    : state.folderProgress[value.folderId]?.ids.includes(`${value.target.type}:${value.target.id}`)).map(value => value.id);
  state.currentFolderIds ||= [...state.list.ids].filter(id => state.folders.some(folder => folder.id === id));
  state.status = 'running'; state.result = null; state.lastError = null; state.pauseReason = null;
  // Callbacks receive stable snapshots. Neither the crawler nor the checkpoint
  // writer mutates an already published snapshot.
  const save = async () => { state = { ...state, updatedAt: now() }; updateCoverage(state); await onCheckpoint(state);
    // Display failures cannot undo a durable page or turn it into a request retry.
    try { await onProgress({ scope: state.scope, status: state.status,
    requestCount: state.requestCount, pending: state.queue.length, items: state.archive?.items.length || 0, comments: state.archive?.comments.length || 0,
    events: state.events.length, folders: state.folders.length, lastError: state.lastError }); } catch { /* Progress is informational. */ } };
  while (state.queue.length && attempts < maxRequests && !signal?.aborted) {
    const task = state.queue[0];
    let candidate = forkState(state);
    const requestCount = state.requestCount + 1;
    try {
      validateTask(state, task);
      attempts++; candidate.requestCount = requestCount;
      const page = await requestPage(state, task, transport), requestedTask = page.task;
      if (task.kind === 'member') processMember(candidate, requestedTask, page.raw);
      else if (['folders', 'folder-items', 'activities'].includes(task.kind)) processFeed(candidate, requestedTask, page.raw);
      else if (task.kind === 'detail') processDetail(candidate, requestedTask, page.raw);
      else {
        processComments(candidate, requestedTask, page.raw);
        if (page.smallPagesOnly) candidate.references[task.threadId].children[task.rootId].pageSize = 20;
      }
    } catch (error) {
      if (error?.status === 404 && task.kind === 'detail') {
        candidate = forkState(state); candidate.requestCount = requestCount;
        writableReference(candidate, task.threadId).issues.push(issue('target-unavailable', '已引用作品详情返回 404，保留摘要和来源事件。', task.url));
      } else {
        state = { ...state, requestCount: candidate.requestCount, status: 'paused', pauseReason: signal?.aborted ? 'aborted' : 'error' };
        if (signal?.aborted) { state.lastError = null; await save(); return state; }
        state.lastError = { code: error?.status ? 'http-error' : 'activity-request-or-data-error', status: error?.status || null,
          message: error?.status ? `接口返回 HTTP ${error.status}，已暂停并保留当前任务；未绕过限制。` : '请求或响应结构无法继续，当前任务已保留；请检查网络、账号及分页数据。',
          task: task.kind, sourceUrl: safeSourceUrl(task.url) };
        await save(); return state;
      }
    }
    candidate.queue.shift(); completeTask(candidate, task); state = candidate;
    finishReferences(state);
    state.status = state.queue.length ? 'running' : 'complete';
    await save();
  }
  state = { ...state, status: state.queue.length ? 'paused' : 'complete',
    pauseReason: state.queue.length ? signal?.aborted ? 'aborted' : 'request-budget' : null };
  await save();
  return state;
}
