import { createArchive, mergeCapture } from './archive.mjs';
import {
  memberUrl, collectionUrl, detailUrl, rootCommentsUrl, childCommentsUrl, questionUrl, questionPageUrl,
  normalizeMember, normalizeItem, normalizeComment, normalizeQuestion, pageInfo,
} from './api.mjs';
import { parseQuestionPage } from './question-page.mjs';

const TYPES = ['answer', 'article', 'pin'];
const METHOD = 'authenticated-api-crawl';
const COMPLETENESS_CHECK_VERSION = 1;
const now = () => new Date().toISOString();
const taskKey = task => task.kind === 'item-lookup' ? `${task.kind}:${task.itemId}:${task.url}` : `${task.kind}:${task.url}`;
const threadKey = (type, id) => `${type}:${id}`;
const unique = values => [...new Set(values)];
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const note = (code, message, url) => ({ code, message, ...(url ? { url } : {}) });
const isQuestionTask = task => ['question-detail', 'question-page', 'question-browser', 'question-lookup'].includes(task.kind);

function tokenOf(value) {
  if (!value) return null;
  try { return new URL(value).pathname.match(/^\/people\/([^/]+)\/?$/)?.[1] || null; }
  catch { return null; }
}

function sameOwner(author, owner) {
  if (!author || !owner) return false;
  if (author.id && owner.id) return author.id === owner.id;
  const authorToken = author.token || tokenOf(author.url);
  const ownerToken = owner.token || tokenOf(owner.url);
  return Boolean(authorToken && ownerToken && authorToken === ownerToken);
}

function questionInScope(state, id) {
  return state.archive?.items.some(item => item.type === 'answer' && item.question?.id === id && sameOwner(item.author, state.owner)
    && (!state.sync || state.sync.mode !== 'incremental' || state.collections.answer?.ids?.includes(item.id))
    && (!state.targets?.length || state.targets.some(target => target.type === 'answer' && target.id === item.id)));
}

function unchangedWork(previous, current) {
  if (!previous || previous.completeness?.body !== 'complete' || current.completeness?.body !== 'complete'
    || count(previous.completeness?.reportedCount) === null || count(current.completeness?.reportedCount) === null
    || previous.completeness.reportedCount !== current.completeness.reportedCount
    || (previous.updatedAt || null) !== (current.updatedAt || null)) return false;
  return ['text', 'html', 'title'].every(field => (previous[field] || '') === (current[field] || ''))
    && ['media', 'sourceLabels'].every(field => JSON.stringify(previous[field] || []) === JSON.stringify(current[field] || []));
}

function reusableBaseline(state, key) {
  const thread = state.incrementalBaseline?.threads?.[key];
  if (!thread || !thread.finalized || !sameOwner(thread.item?.author, state.owner)
    || thread.item?.completeness?.body !== 'complete' || thread.item?.completeness?.comments !== 'complete'
    || thread.root?.status !== 'complete' || thread.root?.isEnd !== true || !Array.isArray(thread.commentIds) || !Array.isArray(thread.root.ids)
    || !thread.children || typeof thread.children !== 'object'
    || count(thread.reportedCount) === null || thread.reportedCount !== unique(thread.commentIds).length
    || thread.reportedCount !== thread.item.completeness.reportedCount || unique(thread.commentIds).length !== thread.commentIds.length
    || thread.issues?.length || thread.root.issues?.length
    || Object.values(thread.children).some(child => !child || child.status !== 'complete' || child.isEnd !== true || child.issues?.length
      || !Array.isArray(child.ids) || count(child.expected) === null || child.expected !== child.ids.length)) return null;
  const scopeIds = [...thread.root.ids, ...Object.values(thread.children).flatMap(child => child.ids)];
  if (unique(scopeIds).length !== scopeIds.length || scopeIds.length !== thread.commentIds.length
    || scopeIds.some(id => !thread.commentIds.includes(id)) || thread.root.ids.some(id => !thread.children[id])
    || Object.keys(thread.children).some(id => !thread.root.ids.includes(id))) return null;
  const comments = new Map(state.archive.comments.filter(comment => comment.threadId === key).map(comment => [comment.sourceId || comment.id, comment]));
  if (thread.commentIds.some(id => !comments.has(id) || (comments.get(id).versions?.at(-1) || comments.get(id)).completeness?.body !== 'complete')
    || auditCommentRelations(thread, comments).length) return null;
  return thread;
}

function reuseUnchangedThread(state, task, item) {
  if (state.sync?.mode !== 'incremental') return false;
  const key = threadKey(item.type, item.id), previous = reusableBaseline(state, key);
  if (!previous || !unchangedWork(previous.item, item)) return false;
  const commentsVerifiedAt = previous.reusedFrom?.commentsVerifiedAt || previous.commentsVerifiedAt || state.sync.baselineFinishedAt;
  const reason = `本轮作品正文、更新时间及评论数未变化；评论复用 ${commentsVerifiedAt || '此前'} 的已核验记录，未重新请求评论分页，不能排除评论同数编辑或增删抵消。`;
  item.completeness = { ...item.completeness, comments: 'complete', reason };
  state.threads[key] = { ...structuredClone(previous), item, finalized: true, completenessCheckVersion: COMPLETENESS_CHECK_VERSION,
    reusedFrom: { baselineUpdatedAt: state.sync.baselineUpdatedAt, baselineFinishedAt: state.sync.baselineFinishedAt, commentsVerifiedAt } };
  state.sync.reusedThreadIds = unique([...state.sync.reusedThreadIds, key]);
  observeOwnedItem(state, task, item);
  observe(state, task, { coverage: { scope: 'thread-reuse', state: 'incremental', type: item.type, comments: 'reused', complete: false, hasMore: false,
    collectedCount: previous.commentIds.length, expectedCount: previous.reportedCount, reason } });
  return true;
}

function series(expected = null) {
  return { status: 'pending', seenUrls: [], ids: [], expected: count(expected), reportedTotals: [], isEnd: false, issues: [] };
}

function enqueue(state, task) {
  const key = taskKey(task);
  if (state.completed.includes(key) || state.queue.some(value => taskKey(value) === key)) return false;
  // Finish the owned works and every comment page before optional question metadata.
  const questionIndex = state.queue.findIndex(isQuestionTask);
  if (!isQuestionTask(task) && questionIndex >= 0) state.queue.splice(questionIndex, 0, task);
  else state.queue.push(task);
  return true;
}

function expectedPath(state, task) {
  if (task.kind === 'member') return memberUrl(state.token);
  if (task.kind === 'question-lookup') {
    if (task.type !== 'answer' || !Array.isArray(task.questionIds) || !task.questionIds.length || task.questionIds.some(id => typeof id !== 'string' || !/^\d+$/.test(id)
      || !questionInScope(state, id))) throw new Error('问题补采列表缺少已核实的本人回答引用');
    return collectionUrl(state.owner?.token || state.token, 'answer');
  }
  if (isQuestionTask(task)) {
    if (typeof task.questionId !== 'string' || !/^\d+$/.test(task.questionId)
      || !questionInScope(state, task.questionId)) {
      throw new Error('检查点问题任务缺少已核实的本人回答引用');
    }
    return task.kind === 'question-detail' ? questionUrl(task.questionId) : questionPageUrl(task.questionId);
  }
  if (!TYPES.includes(task.type)) throw new Error('检查点含未知内容类型');
  if (task.kind === 'collection') return collectionUrl(state.owner?.token || state.token, task.type);
  if (typeof task.itemId !== 'string' || !/^\d+$/.test(task.itemId)) throw new Error('检查点含无效作品编号');
  if (task.kind === 'item-lookup') {
    if (!state.targets?.some(target => target.type === task.type && target.id === task.itemId)) throw new Error('列表定位任务超出指定作品范围');
    return collectionUrl(state.owner?.token || state.token, task.type);
  }
  if (task.kind === 'detail') return detailUrl(task.type, task.itemId);
  if (task.kind === 'root-comments') return rootCommentsUrl(task.type, task.itemId);
  if (task.kind === 'child-comments') {
    if (typeof task.rootId !== 'string' || !/^\d+$/.test(task.rootId)) throw new Error('检查点含无效根评论编号');
    return childCommentsUrl(task.rootId);
  }
  throw new Error('检查点含未知任务类型');
}

function validateTask(state, task) {
  const actual = new URL(task.url);
  const expected = new URL(expectedPath(state, task));
  if (actual.origin !== expected.origin || actual.pathname !== expected.pathname || actual.username || actual.password || actual.hash
    || ['question-page', 'question-browser'].includes(task.kind) && actual.search) {
    throw new Error('任务地址超出当前账号或讨论的接口范围');
  }
}

function observe(state, task, { items = [], comments = [], questions = [], issues = [], coverage = {} } = {}) {
  const method = task.kind === 'question-page' ? 'authenticated-html-crawl' : task.kind === 'question-browser' ? 'authenticated-browser-crawl' : METHOD;
  const capture = { pageUrl: task.url, capturedAt: now(), owner: state.owner, method, items, comments, questions, issues, coverage };
  state.archive = mergeCapture(state.archive, capture);
}

function markPendingScope(state) {
  if (!state.archive || !state.owner) return;
  const selected = Boolean(state.targets?.length);
  observe(state, { url: state.owner.url }, { coverage: {
    scope: selected ? 'selected-items' : 'account', type: selected ? unique(state.targets.map(target => target.type)).join(',') : state.types.join(','),
    complete: false, hasMore: true, reason: '本轮采集或问题补采尚未结束；已保存的历史数据不代表本轮已经完整。',
  } });
}

function malformed(state, task, raw, error) {
  const issue = note('malformed-source-record', `未转换一条原站记录：${error.message || String(error)}`, task.url);
  // Preserve only source content fields; never copy transport/session credentials.
  const fields = ['id', 'content', 'text', 'reply_to_comment_id', 'reply_comment_id', 'root_comment_id', 'child_comment_count'];
  const source = Object.fromEntries(fields.filter(field => raw && Object.hasOwn(raw, field)).map(field => [field, raw[field]]));
  state.unparsedRecords.push({ task: taskKey(task), issue, source });
  return issue;
}

function advancePage(state, task, target, info) {
  target.seenUrls = unique([...target.seenUrls, task.url]);
  target.reportedTotals = unique([...target.reportedTotals, ...(count(info.total) !== null ? [info.total] : [])]);
  if (typeof info.isEnd !== 'boolean') throw new Error('分页缺少明确的结束标志，无法确认完整性');
  if (info.isEnd) {
    target.isEnd = true;
    target.status = target.issues.length ? 'partial' : 'complete';
    if (target.expected !== null && target.ids.length !== target.expected) {
      target.issues.push(note('source-count-mismatch', `原站报告 ${target.expected} 条，实际取得 ${target.ids.length} 条。`, task.url));
      target.status = 'partial';
    }
    return;
  }
  if (!info.next) throw new Error('分页未结束但没有下一页地址，已暂停并保留当前任务');
  const next = new URL(info.next, task.url);
  const current = new URL(task.url);
  if (next.origin !== current.origin || next.pathname !== current.pathname || next.username || next.password || next.hash) {
    throw new Error('下一页地址改变了当前接口范围，已暂停');
  }
  const nextTask = { ...task, url: next.href };
  if (target.seenUrls.includes(next.href) || state.completed.includes(taskKey(nextTask)) || state.queue.some(value => taskKey(value) === taskKey(nextTask))) {
    target.status = 'partial';
    target.issues.push(note('repeated-pagination-cursor', '原站返回重复的分页地址；停止此分页，未将其标为完整。', task.url));
    return;
  }
  target.status = 'running';
  enqueue(state, nextTask);
}

function processMember(state, task, raw) {
  const member = normalizeMember(raw);
  if (!member?.id || !member?.token) throw new Error('账号响应缺少稳定编号或主页标识');
  if (state.token !== 'me' && ![member.id, member.token, tokenOf(member.url)].includes(state.token)) throw new Error('账号响应与指定的知乎账号不一致');
  if (state.archive?.owner && !sameOwner(member, state.archive.owner)) throw new Error('原档案属于另一个知乎账号，不能合并');
  state.owner = member;
  state.archive ||= createArchive({ owner: member, capturedAt: now(), method: METHOD });
  markPendingScope(state);
  if (state.targets?.length) {
    for (const target of state.targets) enqueue(state, { kind: 'detail', type: target.type, itemId: target.id, url: detailUrl(target.type, target.id) });
    return;
  }
  for (const type of state.types) {
    state.collections[type] = series(member.counts?.[type]);
    enqueue(state, { kind: 'collection', type, url: collectionUrl(member.token, type) });
  }
}

function processCollection(state, task, raw) {
  const info = pageInfo(raw);
  const target = state.collections[task.type];
  const pageIssues = [];
  for (const entry of info.data) {
    try {
      const item = normalizeItem(entry, task.type);
      if (typeof item.id !== 'string' || !/^\d+$/.test(item.id)) throw new Error('作品缺少有效原站编号');
      if (item.author?.id || item.author?.url) {
        if (!sameOwner(item.author, state.owner)) throw new Error('作品列表中出现了非本人作者，未加入下载队列');
      }
      target.ids = unique([...target.ids, item.id]);
      const key = threadKey(task.type, item.id);
      if (sameOwner(item.author, state.owner)) {
        if (state.threads[key]?.reusedFrom && !unchangedWork(state.threads[key].item, item)) {
          delete state.threads[key];
          state.sync.reusedThreadIds = state.sync.reusedThreadIds.filter(value => value !== key);
        }
        if (!state.threads[key]) {
          // A list response is a source observation too. Keep it even if a later
          // detail request fails; only a verified full body can replace that request.
          const complete = item.completeness.body === 'complete' && count(item.completeness.reportedCount) !== null;
          if (complete) {
            if (!reuseUnchangedThread(state, task, item)) startThread(state, task, item);
            state.queue = state.queue.filter(pending => !(pending.kind === 'detail' && pending.type === task.type && pending.itemId === item.id));
          } else observeOwnedItem(state, task, item);
        }
      }
      if (!state.threads[key]) enqueue(state, { kind: 'detail', type: task.type, itemId: item.id, url: detailUrl(task.type, item.id) });
    } catch (error) { pageIssues.push(malformed(state, task, entry, error)); }
  }
  target.issues.push(...pageIssues);
  // Collection totals are meaningful for this content list, unlike root-comment totals.
  if (target.expected === null && count(info.total) !== null) target.expected = info.total;
  advancePage(state, task, target, info);
  observe(state, task, { issues: [...pageIssues, ...target.issues.filter(issue => !pageIssues.includes(issue))], coverage: {
    scope: 'collection', type: task.type, complete: target.status === 'complete', hasMore: !target.isEnd,
    collectedCount: target.ids.length, ...(target.expected !== null ? { expectedCount: target.expected } : {}), pagesVisited: target.seenUrls.length,
  } });
}

function processDetail(state, task, raw) {
  const item = normalizeItem(raw, task.type);
  if (item.id !== task.itemId) throw new Error('作品详情编号与请求不一致');
  if (!sameOwner(item.author, state.owner)) throw new Error('无法核实作品属于当前知乎账号，已暂停；不会按显示名称认领');
  if (!reuseUnchangedThread(state, task, item)) startThread(state, task, item);
}

function completeQuestion(question) {
  return typeof question?.title === 'string' && typeof question?.text === 'string'
    && question.completeness?.title === 'complete' && question.completeness?.body === 'complete';
}

function observeOwnedItem(state, task, item) {
  const question = item.type === 'answer' ? item.question : null;
  const alreadyComplete = question?.id && state.questions[question.id]?.status === 'complete';
  if (alreadyComplete && !completeQuestion(question)) item.question = structuredClone(state.archive.questions.find(value => value.id === question.id) || question);
  observe(state, task, { items: [item], questions: item.question?.id ? [item.question] : [] });
  if (question?.id && completeQuestion(item.question)) {
    saveQuestion(state, task, item.question, 'complete');
    // A later owned answer may already contain the shared question in full.
    state.queue = state.queue.filter(pending => !(isQuestionTask(pending) && pending.questionId === question.id));
  } else if (question?.id) enqueueQuestion(state, question.id);
}

function startThread(state, task, item) {
  const key = threadKey(item.type, item.id);
  if (state.threads[key]) return;
  if (state.sync?.mode === 'incremental') {
    const field = state.incrementalBaseline.threads[key] ? 'refreshedThreadIds' : 'newThreadIds';
    state.sync[field] = unique([...state.sync[field], key]);
    state.sync.reusedThreadIds = state.sync.reusedThreadIds.filter(value => value !== key);
  }
  const bodyReason = item.completeness?.body !== 'complete' ? item.completeness?.reason || '' : '';
  item.completeness = { ...item.completeness, comments: 'partial', reason: '正在自动获取根评论和各楼回复。' };
  state.threads[key] = {
    type: item.type, itemId: item.id, item, bodyReason, reportedCount: count(item.completeness.reportedCount),
    root: series(), children: {}, commentIds: [], issues: [], finalized: false,
  };
  observeOwnedItem(state, task, item);
  enqueue(state, { kind: 'root-comments', type: item.type, itemId: item.id, url: rootCommentsUrl(item.type, item.id) });
}

function enqueueQuestion(state, questionId) {
  if (state.questions[questionId]) return;
  state.questions[questionId] = { id: questionId, status: 'pending' };
  const kind = state.questionSource === 'browser' ? 'question-browser' : state.questionSource === 'page' ? 'question-page' : 'question-detail';
  enqueue(state, { kind, questionId, url: kind === 'question-detail' ? questionUrl(questionId) : questionPageUrl(questionId) });
}

function missingQuestionIds(state) {
  if (!state.owner) return [];
  return unique((state.archive?.items ?? []).filter(item => item.type === 'answer'
    && (!state.targets?.length || state.targets.some(target => target.type === 'answer' && target.id === item.id))
    && (state.sync?.mode !== 'incremental' || state.collections.answer?.ids?.includes(item.id))
    && item.question?.id && /^\d+$/.test(item.question.id) && sameOwner(item.author, state.owner)
    && !state.questions?.[item.question.id]).map(item => item.question.id));
}

/** Explicit question-only retry; never drop or execute pending work/comment tasks. */
export function retryQuestionBackfill(input, { questionSource } = {}) {
  if (input?.format !== 'gonglun-zhihu-crawl' || input.version !== 1 || !input.owner || !input.archive
    || !Array.isArray(input.queue) || !Array.isArray(input.completed)) throw new TypeError('问题补采需要已核实账号的采集检查点');
  if (questionSource !== undefined && !['api', 'page', 'browser'].includes(questionSource)) throw new TypeError('问题来源只能为 api、page 或 browser');
  if (input.queue.some(task => !isQuestionTask(task))) throw new Error('作品或评论仍有待办，请先续传完成；仅补采问题不会丢弃或执行这些任务。');
  const state = structuredClone(input);
  state.questions ||= {};
  state.questionSource = questionSource ?? state.questionSource ?? 'api';
  const candidates = (state.archive.items || []).filter(item => item.type === 'answer' && sameOwner(item.author, state.owner)
    && (state.sync?.mode !== 'incremental' || state.collections.answer?.ids?.includes(item.id))
    && (!state.targets?.length || state.targets.some(target => target.type === 'answer' && target.id === item.id))
    && typeof item.question?.id === 'string' && /^\d+$/.test(item.question.id));
  const ids = unique(candidates.map(item => item.question.id)).filter(id => {
    const question = state.archive.questions?.find(value => value.id === id) || candidates.find(item => item.question.id === id).question;
    return !completeQuestion(question);
  });
  if (!ids.length) return state;
  const selected = new Set(ids);
  state.queue = state.queue.filter(task => task.kind !== 'question-lookup' && !selected.has(task.questionId));
  state.completed = state.completed.filter(key => !ids.some(id => ['question-detail', 'question-page', 'question-browser']
    .some(kind => key === taskKey({ kind, url: kind === 'question-detail' ? questionUrl(id) : questionPageUrl(id) }))));
  for (const id of ids) delete state.questions[id];
  if (questionSource !== undefined) for (const id of ids) enqueueQuestion(state, id);
  else {
    // Reuse the ordinary owner answers feed. Store only the already scoped
    // questions, never the other works returned alongside those contexts.
    state.completed = state.completed.filter(key => !key.startsWith('question-lookup:'));
    state.lookupProgress ||= {};
    state.lookupProgress.questions = series();
    for (const id of ids) state.questions[id] = { id, status: 'pending' };
    enqueue(state, { kind: 'question-lookup', type: 'answer', questionIds: ids, url: collectionUrl(state.owner.token || state.token, 'answer') });
  }
  state.status = 'ready'; state.result = null; state.finishedAt = null; state.lastError = null; state.pauseReason = null;
  markPendingScope(state);
  return state;
}

/** Older finished checkpoints still need the question details added by this version. */
export function pendingQuestionBackfill(state) { return missingQuestionIds(state).length > 0; }

function saveQuestion(state, task, question, status) {
  observe(state, task, { questions: [question], coverage: { scope: 'question', complete: status === 'complete', body: question.completeness.body } });
  const observed = state.archive.questions.find(value => value.id === question.id);
  const items = state.archive.items.filter(item => item.type === 'answer' && item.question?.id === question.id)
    .map(item => ({ ...item, question: observed }));
  for (const thread of Object.values(state.threads)) {
    if (thread.item?.question?.id === question.id) thread.item.question = structuredClone(observed);
  }
  // Synchronize the legacy nested reference without changing comment IDs or relations.
  observe(state, task, { items });
  state.questions[question.id] = { id: question.id, status, completeness: question.completeness };
}

function processQuestion(state, task, raw) {
  const question = task.kind === 'question-detail' ? normalizeQuestion(raw)
    : parseQuestionPage(raw, { id: task.questionId, url: task.url, sourceKind: task.kind === 'question-browser' ? 'question-browser' : 'question-html' });
  if (question.id !== task.questionId) throw new Error('问题详情编号与请求不一致');
  const complete = question.completeness.title === 'complete' && question.completeness.body === 'complete';
  saveQuestion(state, task, question, complete ? 'complete' : 'partial');
}

function fallbackQuestion(state, task, kind) {
  validateTask(state, task);
  const issue = note(kind === 'question-page' ? 'question-api-forbidden' : 'question-http-forbidden',
    kind === 'question-page' ? '问题接口返回 403；保留既有数据，改读该问题网页。' : '普通 HTTP 问题网页返回 403；改用已授权的普通浏览器引擎单次加载该问题。', task.url);
  observe(state, task, { issues: [issue] });
  state.completed.push(taskKey(task));
  state.queue[0] = { kind, questionId: task.questionId, url: questionPageUrl(task.questionId), fallbackFrom: { kind: task.kind, url: task.url, status: 403 } };
  state.questions[task.questionId] = { ...state.questions[task.questionId], status: 'pending', source: kind };
  state.status = 'running'; state.lastError = null; state.pauseReason = null;
}

function fallbackSelectedDetail(state, task) {
  validateTask(state, task);
  const issue = note('detail-forbidden-list-lookup', '作品详情接口未允许访问；改在本人作品列表中定位同一作品，其他作品不会导出。', task.url);
  observe(state, task, { issues: [issue] });
  state.completed.push(taskKey(task));
  state.lookupProgress ||= {};
  state.lookupProgress[threadKey(task.type, task.itemId)] = series();
  state.queue[0] = { kind: 'item-lookup', type: task.type, itemId: task.itemId, url: collectionUrl(state.owner.token || state.token, task.type) };
  state.status = 'running'; state.lastError = null; state.pauseReason = null;
}

function processItemLookup(state, task, raw) {
  const info = pageInfo(raw), key = threadKey(task.type, task.itemId);
  state.lookupProgress ||= {};
  const progress = state.lookupProgress[key] ||= series();
  for (const entry of info.data) {
    if (String(entry?.id) !== task.itemId) continue;
    const item = normalizeItem(entry, task.type);
    if (!sameOwner(item.author, state.owner)) throw new Error('列表目标的作者未通过本人账号校验，已暂停');
    processDetail(state, task, entry);
    progress.status = 'complete'; progress.ids = [item.id];
    progress.seenUrls = unique([...progress.seenUrls, task.url]);
    return;
  }
  advancePage(state, task, progress, { ...info, total: null });
  if (progress.isEnd || progress.status === 'partial') {
    const issue = note('selected-item-not-found-in-list', progress.isEnd ? '本人作品列表已遍历结束，未找到指定作品；未加入其他作品或补写正文。' : '本人作品列表未能完整结束，尚未定位到指定作品。', task.url);
    state.missingItems.push({ type: task.type, id: task.itemId, url: detailUrl(task.type, task.itemId), issue });
    observe(state, task, { issues: [issue] });
  }
}

function processQuestionLookup(state, task, raw) {
  const info = pageInfo(raw);
  state.lookupProgress ||= {};
  const progress = state.lookupProgress.questions ||= series();
  const wanted = new Set(task.questionIds.filter(id => state.questions[id]?.status !== 'complete'));
  for (const entry of info.data) {
    const id = String(entry?.question?.id);
    if (!wanted.has(id)) continue;
    const item = normalizeItem(entry, 'answer');
    if (!sameOwner(item.author, state.owner)) throw new Error('问题上下文的回答作者未通过本人账号校验，已暂停');
    const question = item.question;
    if (!question || question.id !== id) throw new Error('列表问题上下文编号无效');
    const complete = completeQuestion(question);
    saveQuestion(state, task, question, complete ? 'complete' : 'partial');
    if (complete) { wanted.delete(id); progress.ids = unique([...progress.ids, id]); }
  }
  if (!wanted.size) {
    progress.status = 'complete'; progress.seenUrls = unique([...progress.seenUrls, task.url]);
    return;
  }
  advancePage(state, task, progress, { ...info, total: null });
  if (progress.isEnd || progress.status === 'partial') {
    for (const id of wanted) {
      const existing = state.archive.questions?.find(question => question.id === id) || state.archive.items.find(item => item.question?.id === id)?.question;
      const issue = note('question-context-not-found', '本人回答列表未提供完整的问题上下文，缺失内容仍保留为待补充。', task.url);
      saveQuestion(state, task, { ...existing, id, issues: [...(existing?.issues || []), issue] }, 'partial');
    }
  }
}

function processComments(state, task, raw) {
  const info = pageInfo(raw);
  const key = threadKey(task.type, task.itemId);
  const thread = state.threads[key];
  if (!thread) throw new Error('检查点缺少评论所属作品');
  const child = task.kind === 'child-comments';
  const target = child ? thread.children[task.rootId] : thread.root;
  if (!target) throw new Error('检查点缺少子评论任务');
  const comments = [];
  const pageIssues = [];
  for (const entry of info.data) {
    try {
      const comment = normalizeComment(entry, { threadId: key, rootCommentId: child ? task.rootId : null });
      if (comment.identity !== 'source' || typeof comment.sourceId !== 'string' || !/^\d+$/.test(comment.sourceId)) throw new Error('评论缺少稳定原站编号');
      if (comment.threadId !== key) throw new Error('评论所属讨论不一致');
      if (child && comment.sourceId === task.rootId) throw new Error('子评论分页返回了根评论本身，未将其重复计为回复');
      comments.push(comment);
      // Keep this run's explicit relationship fields separate from the archive's
      // retained historical fields. Missing current fields must stay unknown.
      thread.commentRelations ||= {};
      thread.commentRelations[comment.sourceId] = {
        parentCommentId: comment.parentCommentId, rootCommentId: comment.rootCommentId,
        hasReplyToAuthor: Boolean(comment.replyToAuthor),
      };
      target.ids = unique([...target.ids, comment.sourceId]);
      thread.commentIds = unique([...thread.commentIds, comment.sourceId]);
      if (comment.issues?.length) pageIssues.push(...comment.issues.map(issue => typeof issue === 'string' ? note('comment-context', issue, task.url) : issue));
      if (!child && !thread.children[comment.sourceId]) {
        const expected = count(comment.reportedChildCount) ?? count(entry.child_comment_count) ?? count(entry.child_count);
        const childSeries = series(expected);
        thread.children[comment.sourceId] = childSeries;
        const contradictoryPreview = expected === 0 && Array.isArray(entry.child_comments) && entry.child_comments.length > 0;
        if (contradictoryPreview) childSeries.issues.push(note('child-count-inconsistent', '原站报告没有回复，但同时返回了回复预览；继续请求子评论并保留不一致说明。', task.url));
        if (expected === 0 && !contradictoryPreview) { childSeries.status = 'complete'; childSeries.isEnd = true; }
        else enqueue(state, { kind: 'child-comments', type: task.type, itemId: task.itemId, rootId: comment.sourceId, url: childCommentsUrl(comment.sourceId) });
      }
    } catch (error) { pageIssues.push(malformed(state, task, entry, error)); }
  }
  target.issues.push(...pageIssues);
  thread.issues.push(...pageIssues);
  thread.lastCommentsObservedAt = now();
  advancePage(state, task, target, info);
  observe(state, task, { comments, issues: pageIssues, coverage: { scope: child ? 'child-comments' : 'root-comments', complete: target.status === 'complete', hasMore: !target.isEnd, collectedCount: target.ids.length, pagesVisited: target.seenUrls.length } });
}

function auditCommentRelations(thread, archivedComments) {
  const records = new Map();
  const issues = new Map();
  const add = (code, id, message) => issues.set(`${code}:${id}`, { ...note(code, message, thread.item.url), recordId: id });
  for (const id of thread.commentIds) {
    const archived = archivedComments?.get(id);
    if (!archived) { add('comment-record-missing', id, '本轮评论编号缺少对应的原始记录，不能确认关系完整。'); continue; }
    const observed = thread.commentRelations?.[id] || archived?.versions?.at(-1) || archived;
    records.set(id, { parent: observed.parentCommentId || null, root: observed.rootCommentId || null,
      reply: observed.hasReplyToAuthor ?? Boolean(observed.replyToAuthor) });
  }
  const isRoot = (id, record) => record && record.root === id && !record.parent && !record.reply;
  for (const id of thread.root.ids) {
    if (!isRoot(id, records.get(id))) add('comment-root-inconsistent', id, '根评论分页中的记录未能确认为独立根楼，保留原始字段待核对。');
  }
  for (const [rootId, childSeries] of Object.entries(thread.children)) {
    for (const id of childSeries.ids) {
      if (records.get(id)?.root !== rootId) add('comment-root-inconsistent', id, '评论的根楼编号与取得它的回复分页不一致，未自行调整归属。');
    }
  }
  for (const [id, record] of records) {
    if (record.parent && !records.has(record.parent)) add('comment-parent-missing', id, '显式回复对象未在本轮同一讨论中取得，历史记录不能证明本轮评论完整。');
    if (!record.root) add('comment-root-unknown', id, '评论的根楼编号未取得，未推断归属。');
    else if (!records.has(record.root)) add('comment-root-missing', id, '评论指向的根楼未在本轮同一讨论中取得。');
    else if (!isRoot(record.root, records.get(record.root))) add('comment-root-inconsistent', id, '评论指向的根楼不是已确认的顶层评论，保留原始字段待核对。');
    if (!record.parent && !isRoot(id, record)) add('comment-parent-unknown', id, '评论的直接回复对象未明确取得，未根据根楼或作者补写。');
    if (record.parent && records.has(record.parent) && records.get(record.parent).root !== record.root) {
      add('comment-root-inconsistent', id, '评论与其显式回复对象属于不同根楼，未自行调整归属。');
    }
  }
  // Resolve each parent chain once, without recursion or repeated full walks.
  const terminals = new Map();
  for (const start of records.keys()) {
    if (terminals.has(start)) continue;
    const path = [], positions = new Map();
    let cursor = start, terminal = null;
    while (records.has(cursor) && !terminals.has(cursor) && !positions.has(cursor)) {
      positions.set(cursor, path.length); path.push(cursor);
      const record = records.get(cursor);
      if (!record.parent) { terminal = isRoot(cursor, record) ? cursor : null; cursor = null; break; }
      cursor = record.parent;
    }
    if (positions.has(cursor)) {
      for (const id of path.slice(positions.get(cursor))) add('comment-parent-cycle', id, '显式回复关系形成循环，未删除或改写原始关系。');
    } else if (terminals.has(cursor)) terminal = terminals.get(cursor);
    for (const id of path) terminals.set(id, terminal);
  }
  for (const [id, record] of records) {
    const terminal = terminals.get(id);
    if (terminal && terminal !== record.root) add('comment-root-inconsistent', id, '显式回复链没有到达记录声明的根楼，未自行调整归属。');
  }
  return [...issues.values()];
}

function finalizeThreads(state) {
  let archivedByThread = null;
  let changed = false;
  for (const [key, thread] of Object.entries(state.threads)) {
    if ((thread.finalized && thread.completenessCheckVersion === COMPLETENESS_CHECK_VERSION) || ['pending', 'running'].includes(thread.root.status)) continue;
    if (Object.values(thread.children).some(value => ['pending', 'running'].includes(value.status))) continue;
    if (state.queue.some(task => ['root-comments', 'child-comments'].includes(task.kind) && threadKey(task.type, task.itemId) === key)) continue;
    const issues = [...thread.issues, ...thread.root.issues, ...Object.values(thread.children).flatMap(value => value.issues)];
    if (thread.reportedCount === null) issues.push(note('thread-count-unknown', '作品未返回明确评论数量；已抓取分页但不能确认数量完整。', thread.item.url));
    if (thread.reportedCount !== null && thread.commentIds.length !== thread.reportedCount) {
      issues.push(note('thread-count-mismatch', `作品报告 ${thread.reportedCount} 条评论，本轮实际取得 ${thread.commentIds.length} 条。`, thread.item.url));
    }
    if (!archivedByThread) {
      archivedByThread = new Map();
      for (const comment of state.archive.comments) {
        if (!archivedByThread.has(comment.threadId)) archivedByThread.set(comment.threadId, new Map());
        archivedByThread.get(comment.threadId).set(comment.sourceId || comment.id, comment);
      }
    }
    issues.push(...auditCommentRelations(thread, archivedByThread.get(key)));
    const distinctIssues = [...new Map(issues.map(issue => [JSON.stringify([issue.code, issue.recordId, issue.message, issue.url]), issue])).values()];
    const complete = thread.root.status === 'complete' && Object.values(thread.children).every(value => value.status === 'complete') && !issues.length;
    thread.item.completeness = {
      ...thread.item.completeness, comments: complete ? 'complete' : 'partial',
      reason: [thread.bodyReason, complete ? '根评论与每个根楼的回复分页均明确结束；数量、显式回复对象及根楼归属已核验。' : unique(distinctIssues.map(issue => issue.message || issue.code)).join('；') || '评论分页未能明确全部结束。'].filter(Boolean).join('；'),
    };
    thread.finalized = true;
    thread.issues = distinctIssues;
    thread.completenessCheckVersion = COMPLETENESS_CHECK_VERSION;
    // Local migration/re-auditing must not turn an old fetch into a fresh visit.
    thread.commentsVerifiedAt = complete ? thread.lastCommentsObservedAt || thread.commentsVerifiedAt || state.finishedAt || state.updatedAt || null : null;
    changed = true;
    observe(state, { url: thread.item.url }, { items: [thread.item], issues: distinctIssues, coverage: { scope: 'thread', complete, hasMore: !thread.root.isEnd || Object.values(thread.children).some(value => !value.isEnd), collectedCount: thread.commentIds.length, ...(thread.reportedCount !== null ? { expectedCount: thread.reportedCount } : {}) } });
  }
  return changed;
}

function finish(state) {
  finalizeThreads(state);
  const selected = Boolean(state.targets?.length);
  if (!selected && state.types.some(type => !Array.isArray(state.collections[type]?.ids))) {
    throw new Error('检查点缺少作品列表的分页编号记录，无法确认采集范围；原进度已保留，请核对检查点或使用新目录重新采集。');
  }
  const collectionsComplete = selected || state.types.every(type => state.collections[type]?.status === 'complete');
  const threadsComplete = Object.values(state.threads).every(thread => thread.finalized && thread.item.completeness.body === 'complete' && thread.item.completeness.comments === 'complete');
  const selectedFound = !selected || state.targets.every(target => state.threads[threadKey(target.type, target.id)]?.finalized);
  const questionReferencesComplete = Object.values(state.threads).filter(thread => thread.type === 'answer')
    .every(thread => thread.item.question?.id && state.questions[thread.item.question.id]?.status === 'complete');
  const scopeComplete = collectionsComplete && threadsComplete && selectedFound && questionReferencesComplete && !state.missingItems.length && !state.unparsedRecords.length;
  state.status = 'complete';
  state.result = scopeComplete ? 'complete' : 'partial';
  state.completenessCheckVersion = COMPLETENESS_CHECK_VERSION;
  state.finishedAt = now();
  const allTypes = TYPES.every(type => state.types.includes(type));
  const scopeDescription = selected ? `指定的 ${state.targets.length} 篇作品` : allTypes ? '回答、文章、想法' : `选定类型 ${state.types.join('、')}`;
  const incremental = state.sync?.mode === 'incremental';
  const reusedCount = incremental ? state.sync.reusedThreadIds.length : 0;
  if (incremental) {
    state.sync.notSeenThreadIds = Object.keys(state.incrementalBaseline.threads).filter(key => !state.threads[key]);
    state.sync.finishedAt = state.finishedAt;
    state.sync.result = scopeComplete ? 'complete' : 'partial';
    state.sync.freshCommentVerification = reusedCount === 0;
    observe(state, { url: state.owner.url }, { coverage: { scope: 'sync', state: 'incremental', type: state.types.join(','),
      complete: scopeComplete, hasMore: state.types.some(type => !state.collections[type].isEnd),
      collectedCount: state.sync.refreshedThreadIds.length, loadedCount: reusedCount, discoveredCount: state.sync.newThreadIds.length,
      missingCount: state.sync.notSeenThreadIds.length,
      reason: `增量更新已完整枚举所选作品列表；新增 ${state.sync.newThreadIds.length} 篇，重抓 ${state.sync.refreshedThreadIds.length} 篇，复用历史评论 ${reusedCount} 篇；${state.sync.notSeenThreadIds.length} 篇旧记录未再次列出，保留历史，不推断删除。` } });
  }
  observe(state, { url: state.owner.url }, { coverage: {
    scope: selected ? 'selected-items' : 'account', type: selected ? unique(state.targets.map(target => target.type)).join(',') : state.types.join(','),
    complete: (selected ? scopeComplete : allTypes && scopeComplete) && reusedCount === 0, hasMore: selected ? false : state.types.some(type => !state.collections[type].isEnd),
    reason: `${scopeDescription}的任务队列已结束；${scopeComplete ? '本轮请求范围满足完整性检查。' : '存在缺失或完整性问题，请查看报告。'}${selected ? '本次没有遍历整个账号。' : ''}${reusedCount ? `本轮为增量更新，${reusedCount} 个讨论复用旧评论，未重新核验全部评论。` : ''}`,
    discoveredCount: selected ? state.targets.length : state.types.reduce((sum, type) => sum + state.collections[type].ids.length, 0), missingCount: state.missingItems.length,
  } });
}

function errorInfo(error, task) {
  return { message: error.message || String(error), name: error.name || 'Error', status: error.status || error.statusCode || null, url: task?.url || null, task: task?.kind || null, at: now() };
}

export function createCrawlState({ token, types, archive = null, targets = null, questionSource = 'api', incrementalFrom = null } = {}) {
  types ??= incrementalFrom?.types || TYPES;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(token)) throw new TypeError('请输入有效的知乎个人主页标识');
  if (!Array.isArray(types) || !types.length || types.some(type => !TYPES.includes(type))) throw new TypeError('导出类型只能包含 answer、article、pin');
  if (!['api', 'page', 'browser'].includes(questionSource)) throw new TypeError('问题来源只能为 api、page 或 browser');
  if (targets !== null && (!Array.isArray(targets) || !targets.length)) throw new TypeError('指定作品列表必须为非空数组');
  const selected = targets === null ? null : [...new Map(targets.map(target => {
    if (!target || !TYPES.includes(target.type) || !types.includes(target.type) || typeof target.id !== 'string' || !/^\d{1,100}$/.test(target.id)) throw new TypeError('指定作品必须包含已选择的类型与字符串原站编号');
    return [threadKey(target.type, target.id), { type: target.type, id: target.id }];
  })).values()];
  if (incrementalFrom) {
    if (incrementalFrom.format !== 'gonglun-zhihu-crawl' || incrementalFrom.version !== 1 || incrementalFrom.status !== 'complete'
      || !Array.isArray(incrementalFrom.queue) || incrementalFrom.queue.length || !incrementalFrom.archive || !incrementalFrom.owner
      || !incrementalFrom.threads || !sameOwner(incrementalFrom.owner, incrementalFrom.archive.owner)) throw new TypeError('增量更新需要队列已结束且账号已核实的检查点；未结束任务请先续传');
    if (selected || incrementalFrom.targets?.length || token !== incrementalFrom.token
      || [...unique(types)].sort().join(',') !== [...unique(incrementalFrom.types || [])].sort().join(',')) throw new TypeError('增量更新必须沿用同一账号和作品类型范围，不能用于指定单篇或扩大范围');
    if (archive && JSON.stringify(archive) !== JSON.stringify(incrementalFrom.archive)) throw new TypeError('增量基线与原始档案不一致，不能复用另一份评论证据');
    archive = incrementalFrom.archive;
  }
  const state = {
    format: 'gonglun-zhihu-crawl', version: 1, token, types: unique(types), targets: selected, questionSource, owner: null,
    archive: archive ? structuredClone(archive) : null,
    queue: [{ kind: 'member', url: memberUrl(token) }], completed: [], collections: {}, threads: {}, questions: {},
    missingItems: [], unparsedRecords: [], status: 'ready', result: null, lastError: null, requestCount: 0,
    createdAt: now(), updatedAt: now(), finishedAt: null,
    ...(incrementalFrom ? {
      incrementalBaseline: { threads: structuredClone(incrementalFrom.threads) },
      sync: { mode: 'incremental', baselineUpdatedAt: incrementalFrom.updatedAt || null, baselineFinishedAt: incrementalFrom.finishedAt || null,
        reusedThreadIds: [], refreshedThreadIds: [], newThreadIds: [], notSeenThreadIds: [], result: null, freshCommentVerification: false },
    } : {}),
  };
  // Even a zero-request pause belongs to a new, unverified round. Keep the
  // original owner on the evidence record without marking the new session verified.
  if (incrementalFrom) state.archive = mergeCapture(state.archive, { pageUrl: incrementalFrom.owner.url,
    capturedAt: state.createdAt, owner: incrementalFrom.owner, method: METHOD, items: [], comments: [],
    coverage: { scope: 'account', type: state.types.join(','), complete: false, hasMore: true,
      reason: '新的增量更新尚未开始核实账号和列表；旧评论记录仅作为历史基线保留。' } });
  return state;
}

/** Serial crawler. A saved checkpoint contains every task needed to resume. */
export async function crawl(input, { transport, onCheckpoint = async () => {}, onProgress = () => {}, maxRequests = Infinity, signal, questionSource } = {}) {
  if (input?.format !== 'gonglun-zhihu-crawl' || input.version !== 1 || !Array.isArray(input.queue) || !Array.isArray(input.completed)) throw new TypeError('不支持的爬虫检查点');
  if (!transport || typeof transport.request !== 'function') throw new TypeError('缺少已认证的数据请求器');
  if (!(maxRequests === Infinity || Number.isSafeInteger(maxRequests) && maxRequests >= 0)) throw new TypeError('maxRequests 必须是非负整数');
  let state = structuredClone(input);
  // Old checkpoints used the www v4 article route. Migrate only the exact
  // already scoped article detail task; never rewrite arbitrary task URLs.
  state.queue = state.queue.map(task => {
    if (task.kind !== 'detail' || task.type !== 'article' || !/^\d+$/.test(task.itemId || '')) return task;
    let url; try { url = new URL(task.url); } catch { return task; }
    if (url.origin !== 'https://www.zhihu.com' || url.pathname !== `/api/v4/articles/${task.itemId}` || url.username || url.password || url.hash) return task;
    return { ...task, url: detailUrl('article', task.itemId) };
  });
  if (questionSource !== undefined && !['api', 'page', 'browser'].includes(questionSource)) throw new TypeError('问题来源只能为 api、page 或 browser');
  state.questionSource = questionSource ?? state.questionSource ?? 'api';
  if (questionSource !== undefined) state.queue = state.queue.map(task => {
    if (!isQuestionTask(task) || task.kind === 'question-lookup') return task;
    const kind = questionSource === 'browser' ? 'question-browser' : questionSource === 'page' ? 'question-page' : 'question-detail';
    return { ...task, kind, url: kind === 'question-detail' ? questionUrl(task.questionId) : questionPageUrl(task.questionId) };
  });
  state.questions ||= {};
  // A resumed checkpoint may already have explicit question detail embedded in
  // an owned answer. Reuse that observation before scheduling any new request.
  let reusedQuestion = false;
  for (const item of state.archive?.items || []) {
    if (item.type !== 'answer' || !item.question?.id || !questionInScope(state, item.question.id)) continue;
    const question = state.archive.questions?.find(value => value.id === item.question.id) || item.question;
    if (!completeQuestion(question)) continue;
    reusedQuestion ||= state.questions[question.id]?.status !== 'complete' || state.queue.some(task => task.questionId === question.id && isQuestionTask(task));
    state.questions[question.id] = { id: question.id, status: 'complete', completeness: question.completeness };
    state.queue = state.queue.filter(task => !(task.kind !== 'question-lookup' && isQuestionTask(task) && task.questionId === question.id));
  }
  const questionIds = missingQuestionIds(state);
  for (const questionId of questionIds) enqueueQuestion(state, questionId);
  if (questionIds.length && state.status === 'complete') { state.status = 'ready'; state.result = null; state.finishedAt = null; markPendingScope(state); }
  const recheckedThreads = finalizeThreads(state);
  if (state.status === 'complete') {
    const needsCompletionCheck = recheckedThreads || state.completenessCheckVersion !== COMPLETENESS_CHECK_VERSION;
    if (needsCompletionCheck) finish(state);
    if (reusedQuestion || needsCompletionCheck) { state.updatedAt = now(); await onCheckpoint(structuredClone(state)); }
    return state;
  }
  let used = 0;
  const checkpoint = async candidate => {
    candidate.updatedAt = now();
    await onCheckpoint(structuredClone(candidate));
    state = candidate;
    try { await onProgress({ status: state.status, result: state.result, requestCount: state.requestCount, pending: state.queue.length, completed: state.completed.length, items: state.archive?.items.length || 0, comments: state.archive?.comments.length || 0, lastError: state.lastError }); } catch { /* Progress reporting cannot invalidate a saved page. */ }
  };
  // A checkpoint already records the rejected API; do not repeat that request
  // simply to discover the same 403 before trying the explicitly allowed page.
  if (state.lastError?.status === 403 && state.queue[0]?.url === state.lastError.url) {
    const task = state.queue[0];
    if (task.kind === 'detail' && state.targets?.some(target => target.type === task.type && target.id === task.itemId)) {
      const migrated = structuredClone(state);
      try { fallbackSelectedDetail(migrated, task); }
      catch { /* Normal validation below reports a corrupt task without widening scope. */ }
      if (migrated.queue[0]?.kind === 'item-lookup') await checkpoint(migrated);
    }
    const kind = task.kind === 'question-detail' && transport.requestQuestionPage ? 'question-page'
      : task.kind === 'question-page' && transport.requestQuestionBrowser ? 'question-browser' : null;
    if (kind) {
      const migrated = structuredClone(state);
      try { fallbackQuestion(migrated, task, kind); }
      catch { /* Normal task validation below reports a corrupt checkpoint without fetching. */ }
      if (migrated.queue[0].kind === kind) await checkpoint(migrated);
    }
  }
  while (state.queue.length) {
    if (signal?.aborted || used >= maxRequests) {
      const paused = structuredClone(state);
      paused.status = 'paused';
      paused.pauseReason = signal?.aborted ? 'aborted' : 'request-budget';
      paused.lastError = signal?.aborted ? errorInfo(signal.reason instanceof Error ? signal.reason : new Error('已停止，已保存数据可继续'), paused.queue[0]) : null;
      await checkpoint(paused);
      return state;
    }
    const candidate = structuredClone(state);
    const task = candidate.queue[0];
    candidate.status = 'running';
    candidate.lastError = null;
    candidate.pauseReason = null;
    let attempted = false;
    try {
      validateTask(candidate, task);
      used++;
      candidate.requestCount++;
      attempted = true;
      const raw = task.kind === 'question-page' ? await transport.requestQuestionPage(task.url)
        : task.kind === 'question-browser' ? await transport.requestQuestionBrowser(task.url) : await transport.request(task.url);
      if (task.kind === 'member') processMember(candidate, task, raw);
      else if (task.kind === 'collection') processCollection(candidate, task, raw);
      else if (task.kind === 'detail') processDetail(candidate, task, raw);
      else if (task.kind === 'item-lookup') processItemLookup(candidate, task, raw);
      else if (task.kind === 'question-lookup') processQuestionLookup(candidate, task, raw);
      else if (isQuestionTask(task)) processQuestion(candidate, task, raw);
      else processComments(candidate, task, raw);
      candidate.queue.shift();
      candidate.completed.push(taskKey(task));
      finalizeThreads(candidate);
      if (!candidate.queue.length) finish(candidate);
    } catch (error) {
      // Discard an incompletely processed page; retry the exact same task on resume.
      const failed = structuredClone(state);
      failed.requestCount += attempted ? 1 : 0;
      if (attempted && (error.status || error.statusCode) === 403 && task.kind === 'detail'
        && state.targets?.some(target => target.type === task.type && target.id === task.itemId)) {
        fallbackSelectedDetail(failed, task); await checkpoint(failed); continue;
      }
      const fallback = attempted && (error.status || error.statusCode) === 403
        ? task.kind === 'question-detail' && transport.requestQuestionPage ? 'question-page'
          : task.kind === 'question-page' && transport.requestQuestionBrowser ? 'question-browser' : null : null;
      if (fallback) { fallbackQuestion(failed, task, fallback); await checkpoint(failed); continue; }
      if (isQuestionTask(task) && task.kind !== 'question-lookup' && [404, 410].includes(error.status || error.statusCode)) {
        const existing = failed.archive.questions?.find(question => question.id === task.questionId)
          ?? failed.archive.items.find(item => item.question?.id === task.questionId)?.question;
        const issue = note('source-question-unavailable', `原站问题无法获取（${error.status || error.statusCode}），描述未补写。`, task.url);
        const question = { id: task.questionId, url: `https://www.zhihu.com/question/${task.questionId}`, title: existing?.title || '', text: null,
          completeness: { title: existing?.completeness?.title || 'unknown', body: 'unknown', reason: issue.message }, issues: [issue] };
        saveQuestion(failed, task, question, 'unavailable');
        failed.queue.shift(); failed.completed.push(taskKey(task)); failed.status = 'running'; failed.lastError = null;
        if (!failed.queue.length) finish(failed);
        await checkpoint(failed); continue;
      }
      if (task.kind === 'detail' && [404, 410].includes(error.status || error.statusCode)) {
        const issue = note('source-item-unavailable', `原站作品无法获取（${error.status || error.statusCode}），未补写正文。`, task.url);
        failed.missingItems.push({ type: task.type, id: task.itemId, url: task.url, issue });
        failed.queue.shift();
        failed.completed.push(taskKey(task));
        observe(failed, task, { issues: [issue] });
        failed.status = 'running';
        failed.lastError = null;
        if (!failed.queue.length) finish(failed);
        await checkpoint(failed);
        continue;
      }
      failed.status = 'paused';
      failed.pauseReason = signal?.aborted ? 'aborted' : 'error';
      failed.lastError = errorInfo(error, task);
      await checkpoint(failed);
      return state;
    }
    // A failed disk checkpoint throws; it must not be reported as a saved crawl.
    await checkpoint(candidate);
  }
  if (state.status !== 'complete') {
    const finished = structuredClone(state); finished.lastError = null; finished.pauseReason = null; finish(finished); await checkpoint(finished);
  }
  return state;
}
