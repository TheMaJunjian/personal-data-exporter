/**
 * Local, versioned source archive. This module never fetches data or executes it.
 * Captures are observations, not proof of authorship or platform authentication.
 */
export const ARCHIVE_FORMAT = 'gonglun-zhihu-archive';
export const ARCHIVE_VERSION = 1;

const STATES = new Set(['complete', 'partial', 'unknown']);
const TYPES = new Set(['answer', 'article', 'pin']);
const METHODS = new Set(['local-browser-capture', 'authenticated-api-crawl', 'authenticated-html-crawl', 'authenticated-browser-crawl']);
const PROVENANCE = Object.freeze({
  platformVerified: false,
  notice: '本文件记录实际获取的知乎内容，未经知乎认证。采集方式见采集记录。采集者不等于原作者；缺失内容没有补写，原站互动不属于公论表态或账本。',
});

function text(value, fallback = '') { return typeof value === 'string' ? value : fallback; }
function labels(value) { return Array.isArray(value) ? [...new Set(value.filter(entry => typeof entry === 'string' && entry.trim()))] : []; }
function id(value, field, required = false) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new TypeError(`${field} 缺失`);
    return null;
  }
  if (typeof value !== 'string') throw new TypeError(`${field} 必须是字符串，避免原站大整数编号丢失精度`);
  return value;
}
function date(value) {
  const result = new Date(value ?? Date.now());
  if (!Number.isFinite(result.getTime())) throw new TypeError('采集时间无效');
  return result.toISOString();
}
function method(value, fallback = 'local-browser-capture') {
  const selected = value ?? fallback;
  if (!METHODS.has(selected)) throw new TypeError('不支持的采集方式');
  return selected;
}
function provenance(methods) {
  const observed = [...new Set(methods.filter(value => METHODS.has(value)))];
  return { ...PROVENANCE, method: observed.length === 1 ? observed[0] : 'mixed', methods: observed };
}
function privateOrTrackingParameter(key) {
  const compact = key.toLowerCase().replace(/[-_]/g, '');
  return /^(?:utm|share)/i.test(key)
    || /(?:token|secret|cookie|cookies|password|passwd|apikey)$/i.test(compact)
    || /^(?:access|refresh|id)?token$|^(?:auth|authorization|password|passwd|cookie|session|sessionid|sid|secret|credential|credentials|csrf|csrftoken|xsrf|xsrftoken|ticket|jwt|apikey|signature|sig)$/i.test(compact)
    || /^(?:x-amz-|x-goog-)/i.test(key)
    || /^(?:spm|from|ref|referrer|fbclid|gclid|msclkid|dclid|igshid|search_source)$/i.test(key);
}
function cleanParameters(parameters) {
  for (const key of [...parameters.keys()]) if (privateOrTrackingParameter(key)) parameters.delete(key);
}
function url(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = new URL(value);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    // Keep content-selecting/media parameters; drop credentials and tracking only.
    cleanParameters(parsed.searchParams);
    if (parsed.hash.includes('=')) {
      const fragment = new URLSearchParams(parsed.hash.slice(1));
      cleanParameters(fragment);
      parsed.hash = fragment.size ? fragment.toString() : '';
    }
    return parsed.href;
  } catch { return null; }
}
function person(value) {
  if (!value || typeof value !== 'object') return null;
  return { id: id(value.id, '作者编号'), name: text(value.name), url: url(value.url) };
}
function ownerKey(value) {
  return value?.id || value?.url || null;
}
function mergeOwner(previous, incoming) {
  const next = person(incoming);
  if (!next) return previous;
  if (previous?.id && next.id && previous.id !== next.id) throw new Error('采集账号与现有归档不一致，请新建归档');
  if ((!previous?.id || !next.id) && previous?.url && next.url && previous.url !== next.url) {
    throw new Error('采集账号与现有归档不一致，请新建归档');
  }
  // An unnamed observation cannot erase a known source account.
  return previous ? { id: next.id || previous.id, name: next.name || previous.name, url: next.url || previous.url } : next;
}
function media(values) {
  if (!Array.isArray(values)) return [];
  return values.map(value => typeof value === 'string'
    ? { type: 'unknown', url: url(value), alt: '' }
    : { type: text(value?.type, 'unknown'), url: url(value?.url || value?.src), alt: text(value?.alt), text: text(value?.text) });
}
function issues(values) {
  if (!Array.isArray(values)) return [];
  return values.map(value => typeof value === 'string' ? { code: 'capture-note', message: value } : {
    code: text(value?.code, 'capture-note'), message: text(value?.message || value?.reason),
    ...(typeof value?.recordId === 'string' ? { recordId: value.recordId } : {}),
    ...(url(value?.url) ? { url: url(value.url) } : {}),
  });
}
function nonnegative(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }
function completeness(value) {
  return {
    body: STATES.has(value?.body) ? value.body : 'unknown',
    comments: STATES.has(value?.comments) ? value.comments : 'unknown',
    reportedCount: nonnegative(value?.reportedCount),
    reason: text(value?.reason),
  };
}
function normalizeQuestion(value, required = true) {
  if (!value || typeof value !== 'object') throw new TypeError('问题记录无效');
  return {
    id: id(value.id, '问题编号', required), url: url(value.url), title: text(value.title),
    text: typeof value.text === 'string' ? value.text : null,
    ...(typeof value.html === 'string' ? { html: value.html } : {}), media: media(value.media),
    author: person(value.author), createdAt: text(value.createdAt) || null, updatedAt: text(value.updatedAt) || null,
    createdAtText: text(value.createdAtText) || null, updatedAtText: text(value.updatedAtText) || null,
    sourceLabels: labels(value.sourceLabels),
    ...(value.source && ['question-html', 'question-browser'].includes(value.source.kind) ? { source: {
      kind: value.source.kind, url: url(value.source.url),
      locator: ['initialState', 'ssr-json', 'question-header-dom'].includes(value.source.locator) ? value.source.locator : null,
    } } : {}),
    completeness: { title: STATES.has(value.completeness?.title) ? value.completeness.title : typeof value.title === 'string' ? 'complete' : 'unknown',
      body: STATES.has(value.completeness?.body) ? value.completeness.body : 'unknown', reason: text(value.completeness?.reason) },
    issues: issues(value.issues),
  };
}
function normalizeItem(value) {
  if (!value || !TYPES.has(value.type)) throw new TypeError('不支持的知乎内容类型');
  return {
    id: id(value.id, '内容编号', true), type: value.type, url: url(value.url),
    author: person(value.author), title: text(value.title), text: text(value.text),
    // HTML is retained as inert source data only; the readable export never renders it.
    ...(typeof value.html === 'string' ? { html: value.html } : {}),
    createdAt: text(value.createdAt) || null, updatedAt: text(value.updatedAt) || null,
    createdAtText: text(value.createdAtText) || null, updatedAtText: text(value.updatedAtText) || null,
    sourceLabels: labels(value.sourceLabels),
    question: value.question ? normalizeQuestion(value.question, false) : null,
    media: media(value.media), completeness: completeness(value.completeness), issues: issues(value.issues),
  };
}
function normalizeComment(value) {
  if (!value || typeof value !== 'object') throw new TypeError('评论记录无效');
  const sourceId = id(value.sourceId, '评论原站编号');
  const recordId = id(value.id, '评论编号', true);
  const identity = value.identity === 'source' && sourceId ? 'source' : 'local';
  return {
    id: recordId, sourceId, identity, threadId: id(value.threadId, '评论所属内容编号', true),
    rootCommentId: id(value.rootCommentId, '根评论编号'), parentCommentId: id(value.parentCommentId, '父评论编号'),
    replyToAuthor: person(value.replyToAuthor), author: person(value.author), text: text(value.text),
    ...(typeof value.html === 'string' ? { html: value.html } : {}),
    createdAt: text(value.createdAt) || null, createdAtText: text(value.createdAtText) || null,
    sourceLabels: labels(value.sourceLabels), media: media(value.media), issues: issues(value.issues),
    completeness: { body: STATES.has(value.completeness?.body) ? value.completeness.body : 'unknown',
      reason: text(value.completeness?.reason) },
  };
}
function coverage(value) {
  if (!value || typeof value !== 'object') return {};
  const allowed = ['scope', 'state', 'body', 'comments', 'profile', 'type', 'reason', 'hasMore', 'complete',
    'reportedCount', 'collectedCount', 'loadedCount', 'pagesVisited', 'expectedCount', 'pendingCount', 'discoveredCount', 'missingCount'];
  return Object.fromEntries(allowed.flatMap(key => {
    const entry = value[key];
    return ['string', 'boolean'].includes(typeof entry) || typeof entry === 'number' && Number.isFinite(entry) ? [[key, entry]] : [];
  }));
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function itemKey(value) { return `${value.type}:${value.id}`; }
function commentKey(value) { return `${value.threadId}:${value.identity === 'source' ? `source:${value.sourceId}` : `local:${value.id}`}`; }
function stripVersion(value) {
  const { capturedAt, ...record } = value;
  return record;
}
function bestObservedRecord(versions) {
  const newest = versions.at(-1);
  const record = structuredClone(stripVersion(newest));
  const retainedFields = [];
  const retain = (field, version, reason) => {
    if (!version || stable(record[field]) === stable(version[field])) return;
    record[field] = structuredClone(version[field]);
    retainedFields.push({ field, capturedAt: version.capturedAt, reason });
  };
  if (record.completeness && record.completeness.body !== 'complete') {
    const complete = [...versions].reverse().find(version => version.completeness?.body === 'complete' && typeof version.text === 'string');
    if (complete) {
      for (const field of ['text', 'html', 'media']) {
        if (complete[field] !== undefined) retain(field, complete, '最新观察未确认全文，保留此前完整正文；原始观察均见 versions');
      }
      record.bodyCapturedAt = complete.capturedAt;
    }
  }
  // A later answer payload may contain only its question's title. Keep earlier
  // observed question fields separate from the latest incomplete observation.
  if (record.question && record.question.completeness?.body !== 'complete') {
    const complete = [...versions].reverse().find(version => version.question?.id === record.question.id
      && version.question?.completeness?.body === 'complete' && typeof version.question.text === 'string');
    if (complete) {
      for (const field of ['text', 'html', 'media']) if (complete.question[field] !== undefined) {
        record.question[field] = structuredClone(complete.question[field]);
      }
      record.question.bodyCapturedAt = complete.capturedAt;
      retainedFields.push({ field: 'question.text', capturedAt: complete.capturedAt, reason: '最新观察未取得问题描述，保留此前明确观察；完整性仍以最新观察为准' });
    }
  }
  if ('title' in record && !record.title && record.completeness?.title !== 'complete') retain('title', [...versions].reverse().find(version => version.title), '最新观察未取得标题，保留此前明确观察到的标题');
  for (const field of ['parentCommentId', 'rootCommentId', 'replyToAuthor', 'createdAt', 'createdAtText', 'updatedAt', 'updatedAtText', 'url']) {
    if (field in record && !record[field]) {
      retain(field, [...versions].reverse().find(version => version[field]), '最新观察未取得该字段，保留此前明确观察到的值');
    }
  }
  const observedLabels = [...new Set(versions.flatMap(version => version.sourceLabels ?? []))];
  if (stable(record.sourceLabels) !== stable(observedLabels)) {
    record.sourceLabels = observedLabels;
    retainedFields.push({ field: 'sourceLabels', capturedAt: null, reason: '保留历史观察到的原站标签；当前标签状态以最新快照为准' });
  }
  record.retainedFields = retainedFields;
  return record;
}
function mergeRecords(previous, incoming, at, keyOf, normalize) {
  // Records are immutable observations. Copy the array and only rebuild records
  // actually seen on this page, retaining all earlier versions unchanged.
  if (!incoming.length) return previous;
  const result = previous.slice();
  const positions = new Map(result.map((record, index) => [keyOf(record), index]));
  for (const raw of incoming) {
    const record = normalize(raw);
    const key = keyOf(record);
    const position = positions.get(key);
    if (position === undefined) {
      positions.set(key, result.length);
      const versions = [{ capturedAt: at, ...record }];
      result.push({ ...bestObservedRecord(versions), firstCapturedAt: at, lastCapturedAt: at, versions });
      continue;
    }
    const existing = result[position];
    const versions = existing.versions?.length ? existing.versions.slice() : [{ capturedAt: existing.lastCapturedAt || existing.firstCapturedAt || at, ...normalize(existing) }];
    const before = [...versions].reverse().find(version => version.capturedAt <= at);
    if (!before || stable(stripVersion(before)) !== stable(record)) {
      if (!versions.some(version => version.capturedAt === at && stable(stripVersion(version)) === stable(record))) {
        versions.push({ capturedAt: at, ...record });
        versions.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
      }
    }
    const latest = bestObservedRecord(versions);
    result[position] = {
      ...latest, firstCapturedAt: existing.firstCapturedAt < at ? existing.firstCapturedAt : at,
      lastCapturedAt: existing.lastCapturedAt > at ? existing.lastCapturedAt : at, versions,
    };
  }
  return result;
}

/** Create an empty local archive. No source records are synthesized. */
export function createArchive({ owner = null, capturedAt, method: selectedMethod } = {}) {
  const at = date(capturedAt);
  return {
    format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION, platform: 'zhihu',
    createdAt: at, updatedAt: at, owner: person(owner), provenance: provenance([method(selectedMethod)]),
    items: [], comments: [], questions: [], captures: [], issues: [],
  };
}

const captureIndexes = new WeakMap();
function appendCapture(previous, observation) {
  let keys = captureIndexes.get(previous);
  if (!keys) {
    keys = new Set(previous.map(stable));
    captureIndexes.set(previous, keys);
  }
  const key = stable(observation);
  if (keys.has(key)) return previous;
  const next = [...previous, observation];
  if (previous.length && previous.at(-1).capturedAt > observation.capturedAt) next.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
  captureIndexes.set(next, new Set([...keys, key]));
  return next;
}

/** Merge an observation into a new archive; unchanged records are deduplicated. */
export function mergeCapture(archive, capture) {
  if (archive?.format !== ARCHIVE_FORMAT || archive.version !== ARCHIVE_VERSION) throw new TypeError('不支持的归档格式或版本');
  if (!Array.isArray(archive.items) || !Array.isArray(archive.comments) || !Array.isArray(archive.captures)) throw new TypeError('归档记录无效');
  if (!capture || !Array.isArray(capture.items) || !Array.isArray(capture.comments)) throw new TypeError('采集结果必须包含内容和评论列表');
  if (archive.questions !== undefined && !Array.isArray(archive.questions) || capture.questions !== undefined && !Array.isArray(capture.questions)) throw new TypeError('问题列表无效');
  const at = date(capture.capturedAt);
  const selectedMethod = method(capture.method, METHODS.has(archive.provenance?.method) ? archive.provenance.method : 'local-browser-capture');
  const previousMethods = archive.provenance?.methods ?? [archive.provenance?.method];
  const next = {
    ...archive, owner: mergeOwner(archive.owner, capture.owner),
    updatedAt: archive.updatedAt > at ? archive.updatedAt : at,
    items: mergeRecords(archive.items, capture.items, at, itemKey, normalizeItem),
    comments: mergeRecords(archive.comments, capture.comments, at, commentKey, normalizeComment),
    questions: mergeRecords(archive.questions ?? [], capture.questions ?? [], at, value => value.id, normalizeQuestion),
    provenance: provenance([...previousMethods, selectedMethod]),
  };
  const observation = {
    pageUrl: url(capture.pageUrl), capturedAt: at, owner: person(capture.owner), method: selectedMethod,
    itemKeys: capture.items.map(normalizeItem).map(itemKey),
    commentKeys: capture.comments.map(normalizeComment).map(commentKey),
    questionIds: (capture.questions ?? []).map(value => normalizeQuestion(value).id),
    coverage: coverage(capture.coverage), issues: issues(capture.issues),
  };
  next.captures = appendCapture(archive.captures, observation);
  if (observation.issues.length) {
    const allIssues = [...issues(archive.issues), ...observation.issues];
    next.issues = [...new Map(allIssues.map(value => [stable(value), value])).values()];
  }
  return next;
}

/** A conservative report: a loaded subset never proves a complete account export. */
export function summarizeArchive(archive) {
  const itemList = archive.items ?? [];
  const commentList = archive.comments ?? [];
  const questionList = archive.questions ?? [];
  const referencedQuestions = new Map(itemList.filter(item => item.type === 'answer' && item.question?.id).map(item => [item.question.id, item.question]));
  const questionRecords = new Map([...referencedQuestions, ...questionList.map(question => [question.id, question])]);
  const counts = {
    items: itemList.length, comments: commentList.length, captures: (archive.captures ?? []).length,
    questions: questionRecords.size, questionVersions: questionList.reduce((sum, value) => sum + (value.versions?.length ?? 1), 0),
    completeQuestionDescriptions: 0, partialQuestionDescriptions: 0, unknownQuestionDescriptions: 0,
    unknownQuestionTitles: 0,
    missingQuestionReferences: itemList.filter(item => item.type === 'answer' && !item.question?.id).length,
    itemVersions: itemList.reduce((sum, value) => sum + (value.versions?.length ?? 1), 0),
    commentVersions: commentList.reduce((sum, value) => sum + (value.versions?.length ?? 1), 0),
    completeBodies: 0, partialBodies: 0, unknownBodies: 0,
    completeCommentBodies: 0, partialCommentBodies: 0, unknownCommentBodies: 0,
    completeCommentThreads: 0, partialCommentThreads: 0, unknownCommentThreads: 0,
    unresolvedReplies: 0, issues: (archive.issues ?? []).length,
  };
  const warnings = [];
  for (const question of questionRecords.values()) {
    counts[`${STATES.has(question.completeness?.body) ? question.completeness.body : 'unknown'}QuestionDescriptions`]++;
    if (question.completeness?.title !== 'complete') counts.unknownQuestionTitles++;
    counts.issues += question.issues?.length ?? 0;
    if (question.completeness?.reason && question.completeness.body !== 'complete') warnings.push(question.completeness.reason);
  }
  if (counts.partialQuestionDescriptions || counts.unknownQuestionDescriptions || counts.missingQuestionReferences) warnings.push('部分回答的问题描述尚未完整取得；未知描述与原站明确返回的空描述分开记录。');
  if (counts.unknownQuestionTitles) warnings.push('部分问题标题尚未取得或未确认完整。');
  const commentsByThread = new Map();
  for (const comment of commentList) {
    if (!commentsByThread.has(comment.threadId)) commentsByThread.set(comment.threadId, new Set());
    commentsByThread.get(comment.threadId).add(comment.id);
    if (comment.sourceId) commentsByThread.get(comment.threadId).add(comment.sourceId);
  }
  for (const item of itemList) {
    counts[`${STATES.has(item.completeness?.body) ? item.completeness.body : 'unknown'}Bodies`]++;
    counts[`${STATES.has(item.completeness?.comments) ? item.completeness.comments : 'unknown'}CommentThreads`]++;
    counts.issues += item.issues?.length ?? 0;
    if (item.completeness?.reason) warnings.push(item.completeness.reason);
    if (item.retainedFields?.length) warnings.push('部分当前记录保留了此前观察到的字段；各次原始快照及字段来源均已保存。');
  }
  for (const comment of commentList) {
    counts[`${STATES.has(comment.completeness?.body) ? comment.completeness.body : 'unknown'}CommentBodies`]++;
    counts.issues += comment.issues?.length ?? 0;
    if (comment.parentCommentId && !commentsByThread.get(comment.threadId)?.has(comment.parentCommentId)) {
      counts.unresolvedReplies++;
    } else if (!comment.parentCommentId && (comment.replyToAuthor
      || comment.rootCommentId && ![comment.id, comment.sourceId].includes(comment.rootCommentId))) counts.unresolvedReplies++;
  }
  if (counts.partialBodies || counts.unknownBodies) warnings.push('部分正文未确认完整，需回原页核对。');
  if (counts.partialCommentBodies || counts.unknownCommentBodies) warnings.push('部分评论正文未确认完整；旧归档没有完整性标记时，不凭已保存文字推定全文。');
  if (counts.partialCommentThreads || counts.unknownCommentThreads) warnings.push('部分评论区未确认完整，已保存条数不代表原站全部评论。');
  if (counts.unresolvedReplies) warnings.push('部分回复的目标评论缺失或未确定，未按作者或时间猜测连接。');
  if (commentList.some(value => value.identity !== 'source')) warnings.push('部分评论没有取得原站编号，使用本地标识；跨次采集去重存在限制。');
  const latestScopeCapture = [...(archive.captures ?? [])].reverse().find(value => ['account', 'selected-items'].includes(value.coverage?.scope));
  const accountComplete = latestScopeCapture?.coverage.scope === 'account' && latestScopeCapture.coverage.complete === true && latestScopeCapture.coverage.hasMore === false;
  if (latestScopeCapture?.coverage.scope === 'selected-items') warnings.push('本轮仅采集选定作品，不声明整个账号已完成最新采集。');
  if (!accountComplete) warnings.push('尚未确认账号内容列表已遍历完毕，本文件不声明为整个账号的完整备份。');
  if (!ownerKey(archive.owner)) warnings.push('尚未记录可区分账号的原站编号或主页链接。');
  return {
    ...counts, warnings: [...new Set(warnings)],
    isComplete: itemList.length > 0 && accountComplete && counts.completeBodies === itemList.length
      && counts.completeCommentThreads === itemList.length && !counts.unresolvedReplies && !counts.issues
      && counts.completeCommentBodies === commentList.length
      && !counts.partialQuestionDescriptions && !counts.unknownQuestionDescriptions && !counts.missingQuestionReferences && !counts.unknownQuestionTitles,
  };
}

// Keep source text as visible text, including potentially hostile HTML/Markdown.
function escapeText(value) {
  return text(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/([\\`*_{}\[\]()#+.!|~-])/g, '\\$1');
}
function line(value) { return escapeText(value).replace(/\r?\n/g, ' '); }
function displayPerson(value) { return line(value?.name || '作者未取得') + (value?.id ? `（编号：${line(value.id)}）` : ''); }
function sourceUrl(value) { const safe = url(value); return safe ? `<${safe}>` : '原链接未取得'; }
const STATE_LABELS = { complete: '已确认完整', partial: '不完整', unknown: '完整性未确认' };

function renderMedia(entries) {
  if (!entries?.length) return [];
  return ['', '原文非文字内容（未在文字版中补写）：', ...entries.map(entry => `- ${line(entry.type || 'unknown')}：${line(entry.alt || entry.text || '未提供文字说明')}；${sourceUrl(entry.url)}`)];
}
function renderIssues(entries) {
  return entries?.length ? ['', ...entries.map(entry => `- 采集说明：${line(entry.message || entry.code)}`)] : [];
}
function renderItem(item) {
  const output = [
    `### ${line(item.title || ({ answer: '回答', article: '文章', pin: '想法' }[item.type]))}`,
    '', `记录：${line(item.type)} / ${line(item.id)}`, '',
    `原作者：${displayPerson(item.author)}`, '', `原链接：${sourceUrl(item.url)}`, '',
    `原发布时间：${line(item.createdAt || item.createdAtText || '未取得')}；原修改时间：${line(item.updatedAt || item.updatedAtText || '未取得')}`,
  ];
  if (item.sourceLabels?.length) output.push('', `原站标签：${item.sourceLabels.map(line).join('；')}`);
  if (item.question) output.push('', `所属问题：${line(item.question.title || '标题未取得')}；${sourceUrl(item.question.url)}`);
  if (item.question) output.push('', `问题描述：${STATE_LABELS[item.question.completeness?.body] || STATE_LABELS.unknown}`, '',
    item.question.text === null || item.question.text === undefined ? '描述未取得。' : item.question.text === '' && item.question.completeness?.body === 'complete' ? '原站明确返回空描述。' : escapeText(item.question.text));
  output.push('', `正文：${STATE_LABELS[item.completeness?.body] || STATE_LABELS.unknown}；评论：${STATE_LABELS[item.completeness?.comments] || STATE_LABELS.unknown}`);
  if (item.completeness?.reportedCount !== null && item.completeness?.reportedCount !== undefined) output.push('', `页面报告评论数：${item.completeness.reportedCount}（仅为采集时页面数字）`);
  if (item.completeness?.reason) output.push('', `完整性说明：${line(item.completeness.reason)}`);
  output.push('', '正文原文：', '', escapeText(item.text), ...renderMedia(item.media), ...renderIssues(item.issues));
  return output;
}
function renderQuestion(question) {
  return [
    `### ${line(question.title || '问题标题未取得')}`, '', `问题编号：${line(question.id)}；原链接：${sourceUrl(question.url)}`, '',
    `原提问者：${displayPerson(question.author)}`, '', `原发布时间：${line(question.createdAt || question.createdAtText || '未取得')}；原修改时间：${line(question.updatedAt || question.updatedAtText || '未取得')}`, '',
    `问题描述：${STATE_LABELS[question.completeness?.body] || STATE_LABELS.unknown}`, '',
    ...(question.source ? [`描述取得方式：${question.source.kind === 'question-browser' ? '普通浏览器读取问题 HTML' : 'HTTPS 读取问题 HTML'}；位置：${line(question.source.locator || '未取得')}；${sourceUrl(question.source.url)}`, ''] : []),
    question.text === null || question.text === undefined ? '描述未取得。' : question.text === '' && question.completeness?.body === 'complete' ? '原站明确返回空描述。' : escapeText(question.text),
    ...renderMedia(question.media), ...renderIssues(question.issues),
  ];
}
function renderComment(comment) {
  const output = [
    `### 评论 ${line(comment.id)}`, '', `原作者：${displayPerson(comment.author)}`, '',
    `所属内容：${line(comment.threadId)}；原站编号：${line(comment.sourceId || '未取得，使用本地标识')}`, '',
    `原发布时间：${line(comment.createdAt || comment.createdAtText || '未取得')}`, '',
    `父评论：${line(comment.parentCommentId || '未取得／原页未明确')}`,
  ];
  if (comment.sourceLabels?.length) output.push('', `原站标签：${comment.sourceLabels.map(line).join('；')}`);
  if (comment.rootCommentId) output.push('', `根评论：${line(comment.rootCommentId)}`);
  if (comment.replyToAuthor) output.push('', `页面标明回复对象：${displayPerson(comment.replyToAuthor)}（不据此推断目标评论）`);
  output.push('', '评论原文：', '', escapeText(comment.text), ...renderMedia(comment.media), ...renderIssues(comment.issues));
  return output;
}
function renderVersions(record, render) {
  const versions = record.versions?.length ? record.versions : [{ capturedAt: record.firstCapturedAt, ...record }];
  const result = [];
  versions.forEach((version, index) => {
    result.push('', `## ${versions.length > 1 ? `快照 ${index + 1}/${versions.length}` : '采集记录'} · ${line(version.capturedAt || '时间未取得')}`, '', ...render(version));
  });
  return result;
}

/** Readable text companion. HTML bodies are never embedded as active markup. */
export function toMarkdown(archive) {
  const report = summarizeArchive(archive);
  const output = [
    '# 知乎讨论本地归档', '', PROVENANCE.notice, '',
    `采集账号：${displayPerson(archive.owner)}；${sourceUrl(archive.owner?.url)}`, '',
    `归档创建：${line(archive.createdAt)}；最近采集：${line(archive.updatedAt)}`, '',
    `内容 ${report.items} 条，问题 ${report.questions} 条，评论 ${report.comments} 条，采集记录 ${report.captures} 次。`, '',
    '## 完整性说明', '', ...(report.warnings.length ? report.warnings.map(value => `- ${line(value)}`) : ['- 当前记录的完整性检查通过；该结果不是知乎认证。']),
    ...renderIssues(archive.issues), '', '## 问题与历史快照',
  ];
  for (const question of archive.questions ?? []) output.push(...renderVersions(question, renderQuestion));
  output.push('', '## 内容与历史快照');
  for (const item of archive.items) output.push(...renderVersions(item, renderItem));
  output.push('', '## 评论与历史快照', '', '评论保持独立原始记录。明确的父子编号见各条记录；未知关系没有补写。');
  for (const comment of archive.comments) output.push(...renderVersions(comment, renderComment));
  if (archive.activitySource) {
    const source = archive.activitySource;
    output.push('', '## 收藏与动态来源记录', '', `范围：${source.scope === 'collections' ? '本人收藏夹' : '本人可见动态'}。原站行为不是公论表态。`, '',
      line(source.coverage?.reason || '未记录全部历史覆盖范围。'));
    const currentEvents = Array.isArray(source.coverage?.currentEventIds) ? new Set(source.coverage.currentEventIds) : null;
    for (const folder of source.folders || []) output.push(...renderVersions(folder, value => [
      `### 收藏夹 ${line(value.id)}`, '', `名称：${line(value.title || '未取得')}`, '', `创建者：${displayPerson(value.creator)}`,
      '', `来源：${sourceUrl(value.url || value.sourceUrl)}`, '', escapeText(value.description || ''),
    ]));
    for (const event of source.events || []) {
      const observation = currentEvents ? currentEvents.has(event.id) ? '本轮返回' : '历史保留；本轮未返回，不推断撤赞或取消收藏' : '旧档未记录本轮是否返回';
      output.push('', `本轮状态：${observation}`, ...renderVersions(event, value => [
        `### 来源事件 ${line(value.id)}`, '', `行为人：${displayPerson(value.actor)}`, '',
        `原始行为：${line(value.actionText || '未提供')}；原始标识：${line(value.verb || '未提供')}`, '',
        `行为时间：${line(value.createdAt || value.createdAtText || '未取得，不以目标作品时间代替')}`, '',
        `目标：${line(value.target?.type || '未知类型')} / ${line(value.target?.id || '未取得编号')}；原作者：${displayPerson(value.target?.author)}`, '',
        `目标来源：${sourceUrl(value.target?.url)}；采集来源：${sourceUrl(value.sourceUrl)}`,
        ...(value.folderId ? ['', `收藏夹编号：${line(value.folderId)}`] : []),
      ]));
    }
    if (source.unparsedRecords?.length) output.push('', `仍有 ${source.unparsedRecords.length} 条未转换来源记录，原始证据保存在 archive.json，不补写内容。`);
  }
  output.push('', '## 采集页面', '');
  const methodLabels = { 'authenticated-api-crawl': '登录账号接口采集', 'authenticated-html-crawl': 'HTTPS 问题网页采集', 'authenticated-browser-crawl': '普通浏览器问题网页采集', 'local-browser-capture': '浏览器页面采集' };
  for (const capture of archive.captures) output.push(`- ${line(capture.capturedAt)}：${sourceUrl(capture.pageUrl)}；${methodLabels[capture.method] || '未知方式'}；取得内容 ${capture.itemKeys.length} 条、评论 ${capture.commentKeys.length} 条。`, ...renderIssues(capture.issues));
  return `${output.join('\n')}\n`;
}
