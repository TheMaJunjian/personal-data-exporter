const TYPE_LABELS = { answer: '回答', article: '文章', pin: '想法' };
const ORIGINAL = '__original__';
const TOP = '__top__';
const MULTIPLE = '__multiple__';
const asText = value => typeof value === 'string' ? value : '';
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && value.length > 0;
const commentId = value => validId(value.sourceId) ? value.sourceId : value.id;
const keyOf = (thread, id) => JSON.stringify([thread, id]);
const shorten = (value, length = 70) => value.length > length ? `${value.slice(0, length)}…` : value;

export function validateArchive(value) {
  if (!isObject(value) || value.format !== 'gonglun-zhihu-archive' || value.version !== 1 || !Array.isArray(value.items) || !Array.isArray(value.comments)) throw new Error('本地档案格式无法识别，请确认打开的是知乎导出档案。');
  const items = new Set();
  for (const item of value.items) {
    if (!isObject(item) || !validId(item.id) || !TYPE_LABELS[item.type] || typeof item.text !== 'string') throw new Error('作品记录缺少有效编号、类型或正文。');
    const key = `${item.type}:${item.id}`;
    if (items.has(key)) throw new Error('档案包含重复作品编号，暂不能校对关系。');
    items.add(key);
  }
  const comments = new Set();
  for (const comment of value.comments) {
    if (!isObject(comment) || !validId(comment.id) || !validId(comment.threadId) || !validId(commentId(comment)) || typeof comment.text !== 'string') throw new Error('评论记录缺少有效编号、所属作品或正文。');
    const key = keyOf(comment.threadId, commentId(comment));
    if (comments.has(key)) throw new Error('档案包含重复评论编号，暂不能校对关系。');
    comments.add(key);
  }
  return value;
}
export function validateRelations(value) {
  if (!isObject(value) || !Array.isArray(value.relations) || !validId(value.csrfToken)) throw new Error('未取得有效关系数据或保存凭据，请刷新后重试。');
  const keys = new Set();
  for (const row of value.relations) {
    if (!isObject(row) || !validId(row.threadId) || !validId(row.commentId) || !['original', 'manual', 'unknown'].includes(row.source)
      || typeof row.needsReview !== 'boolean' || !(row.originalParentCommentId === null || validId(row.originalParentCommentId))
      || !(row.effectiveParentCommentId === null || validId(row.effectiveParentCommentId))
      || row.effectiveParentCommentIds !== undefined && (!Array.isArray(row.effectiveParentCommentIds) || !row.effectiveParentCommentIds.every(validId))) throw new Error('本地回复关系记录格式不完整。');
    const key = keyOf(row.threadId, row.commentId);
    if (keys.has(key)) throw new Error('本地回复关系出现重复记录。');
    keys.add(key);
  }
  return value;
}
function validateOverrides(value) {
  if (!isObject(value) || value.format !== 'gonglun-zhihu-overrides' || ![1, 2].includes(value.version) || !Array.isArray(value.revisions)) throw new Error('本地调整记录格式无法识别。');
  for (const revision of value.revisions) {
    if (!isObject(revision) || !validId(revision.id) || !validId(revision.threadId) || !validId(revision.commentId)) throw new Error('本地调整历史缺少有效编号。');
  }
  return value;
}
function readableDate(value) {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}
function safeSourceUrl(value) {
  try {
    const parsed = new URL(value);
    return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
}

/** Source content is always inserted as text; original HTML and media are never rendered. */
export function startReview(doc, { fetch: fetcher = globalThis.fetch } = {}) {
  const byId = id => doc.getElementById(id);
  const state = { archive: null, revisions: [], relations: new Map(), groups: [], groupMap: new Map(), commentMap: new Map(), aliases: new Map(), numbers: new Map(), thread: null, selected: null, staged: new Set(), sources: new Set(), targets: new Set(), csrf: null, busy: false, loading: false, loadId: 0 };
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function showError(message) { byId('error').textContent = message; byId('error').hidden = !message; }
  function status(message) { byId('status').textContent = message; }
  function formStatus(message, error = false) { byId('save-status').textContent = message; byId('save-status').classList.toggle('is-error', error); }
  function batchStatus(message, error = false) { byId('batch-status').textContent = message; byId('batch-status').classList.toggle('is-error', error); }
  function authorName(comment) { return asText(comment.author?.name) || '原站未提供作者名称'; }
  function relationFor(comment) { return state.relations.get(keyOf(comment.threadId, commentId(comment))) || null; }
  function needsReview(comment) { return relationFor(comment)?.needsReview ?? true; }
  function currentComment() { return state.commentMap.get(state.selected) || null; }
  function lookup(thread, id) { return state.aliases.get(keyOf(thread, id)) || null; }
  function numberOf(comment) { return state.numbers.get(keyOf(comment.threadId, commentId(comment))); }
  function commentLabel(comment, excerpt = true) {
    return `第${numberOf(comment)}条 · ${authorName(comment)}${excerpt && comment.text ? ` · ${shorten(comment.text.replace(/\s+/g, ' '), 55)}` : ''}`;
  }
  function effectiveParents(relation) { return Array.isArray(relation?.effectiveParentCommentIds) ? relation.effectiveParentCommentIds : validId(relation?.effectiveParentCommentId) ? [relation.effectiveParentCommentId] : []; }
  function parentLabel(thread, id) {
    const parent = lookup(thread, id);
    return parent ? commentLabel(parent) : `当前档案未收录的评论（原站编号 ${id}）`;
  }
  function originalLabel(comment, relation) {
    if (!relation) return '尚未取得原始关系资料';
    if (relation.originalParentCommentId !== null) return parentLabel(comment.threadId, relation.originalParentCommentId);
    const id = commentId(comment);
    const uncertain = Array.isArray(comment.issues) && comment.issues.some(value => /parent|root|relation|reply/.test(asText(value?.code)));
    return (comment.rootCommentId === id || comment.rootCommentId === comment.id) && !comment.replyToAuthor && !uncertain ? '直接回复作品（原站记录）' : '原站未明确提供直接回复对象';
  }
  function effectiveLabel(comment, relation) {
    if (!relation) return '尚未取得关系资料，请刷新';
    if (relation.source === 'unknown') return '回复对象待确认';
    const parents = effectiveParents(relation);
    const label = parents.length ? parents.map(id => parentLabel(comment.threadId, id)).join('；') : '直接回复作品';
    return `${label}${relation.method === 'sequence' ? ' · 按顺序建立，可手动调整' : relation.source === 'manual' ? ' · 手动确认' : ''}`;
  }
  async function request(path, options = {}) {
    let response;
    try { response = await fetcher(path, { credentials: 'same-origin', cache: 'no-store', ...options }); }
    catch { throw new Error('无法连接本机工具，请确认导出程序仍在运行，再重试。'); }
    let value;
    try { value = await response.json(); } catch { throw new Error('本机工具返回了无法识别的响应。'); }
    if (!response.ok || value?.ok === false) throw new Error(asText(value?.error) || asText(value?.error?.message) || '操作未完成，请重试。');
    return value;
  }
  function buildIndexes() {
    state.groups = []; state.groupMap = new Map(); state.commentMap = new Map(); state.aliases = new Map(); state.numbers = new Map();
    for (const item of state.archive.items) {
      const group = { key: `${item.type}:${item.id}`, item, comments: [] };
      state.groups.push(group); state.groupMap.set(group.key, group);
    }
    for (const comment of state.archive.comments) {
      let group = state.groupMap.get(comment.threadId);
      if (!group) {
        group = { key: comment.threadId, item: null, comments: [] };
        state.groups.push(group); state.groupMap.set(group.key, group);
      }
      group.comments.push(comment);
      state.numbers.set(keyOf(comment.threadId, commentId(comment)), group.comments.length);
      state.commentMap.set(keyOf(comment.threadId, commentId(comment)), comment);
      state.aliases.set(keyOf(comment.threadId, commentId(comment)), comment);
      state.aliases.set(keyOf(comment.threadId, comment.id), comment);
    }
    if (!state.groupMap.has(state.thread)) state.thread = state.groups[0]?.key || null;
    for (const values of [state.staged, state.sources, state.targets]) for (const key of values) if (state.commentMap.get(key)?.threadId !== state.thread) values.delete(key);
    if (!state.commentMap.has(state.selected) || currentComment()?.threadId !== state.thread) selectFirst();
  }
  function selectFirst() {
    const comments = state.groupMap.get(state.thread)?.comments || [];
    const first = comments.find(needsReview) || comments[0];
    state.selected = first ? keyOf(first.threadId, commentId(first)) : null;
  }
  function workTitle(group) { return asText(group.item?.title) || shorten(asText(group.item?.text).replace(/\s+/g, ' '), 55) || (group.item ? `无标题的${TYPE_LABELS[group.item.type]}` : '所属作品尚未收录'); }
  function renderWorks() {
    const query = byId('work-search').value.trim().toLocaleLowerCase();
    const fragment = doc.createDocumentFragment();
    let shown = 0;
    for (const group of state.groups) {
      if (query && !`${workTitle(group)} ${asText(group.item?.text)} ${group.key}`.toLocaleLowerCase().includes(query)) continue;
      shown++;
      const button = make('button', `work-button${group.key === state.thread ? ' is-active' : ''}`);
      button.type = 'button'; button.dataset.thread = group.key; button.setAttribute('aria-pressed', String(group.key === state.thread));
      button.append(make('span', 'work-type', group.item ? TYPE_LABELS[group.item.type] : '缺少作品资料'), make('span', 'work-title', workTitle(group)));
      const pending = group.comments.filter(needsReview).length;
      button.append(make('span', `work-count${pending ? ' has-pending' : ''}`, `${group.comments.length} 条评论${pending ? ` · ${pending} 条待确认` : ''}`));
      button.addEventListener('click', () => {
        if (state.busy || state.loading) return;
        if (state.thread !== group.key) { state.staged.clear(); state.sources.clear(); state.targets.clear(); batchStatus(''); }
        state.thread = group.key; selectFirst(); render();
      });
      fragment.append(button);
    }
    if (!shown) fragment.append(make('p', 'empty', state.groups.length ? '没有匹配的作品。' : '当前档案尚未收录作品或评论。完成导出后可刷新查看。'));
    byId('work-list').replaceChildren(fragment);
    byId('works-count').textContent = query ? `${shown} / ${state.groups.length}` : String(state.groups.length);
  }
  function selectComment(comment, reveal = false) {
    if (state.busy || state.loading) return;
    state.thread = comment.threadId; state.selected = keyOf(comment.threadId, commentId(comment));
    if (reveal && byId('only-pending').checked && !needsReview(comment)) byId('only-pending').checked = false;
    render();
    if (reveal) [...byId('comment-list').querySelectorAll('[data-comment]')].find(node => node.dataset.comment === state.selected)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }
  function syncCommentSelections() {
    for (const card of byId('comment-list').querySelectorAll('[data-comment]')) {
      const key = card.dataset.comment;
      card.classList.toggle('is-selected', key === state.selected);
      card.classList.toggle('is-staged', state.staged.has(key));
      card.querySelector('.comment-checkbox').checked = state.staged.has(key);
      card.querySelector('.comment-select').setAttribute('aria-pressed', String(state.staged.has(key)));
    }
  }
  function stageComment(comment, selected = null) {
    if (state.busy || state.loading) return;
    const key = keyOf(comment.threadId, commentId(comment));
    state.selected = key;
    if (state.sources.has(key) || state.targets.has(key)) {
      batchStatus('这条评论已在来源或目标集合中。如需重新选择，请先从集合移除。');
    } else {
      if (selected ?? !state.staged.has(key)) state.staged.add(key); else state.staged.delete(key);
      batchStatus('');
    }
    // Keep reading nodes mounted so a second click can reach the same surface.
    syncCommentSelections(); renderEditor(); renderSets();
  }
  function appendRelationLine(container, prefix, comment, parentId, label) {
    const line = make('span', '', `${prefix}：`);
    const parent = parentId !== null && parentId !== undefined ? lookup(comment.threadId, parentId) : null;
    if (parent) {
      const jump = make('button', 'relation-jump', label); jump.type = 'button';
      jump.addEventListener('click', () => selectComment(parent, true)); line.append(jump);
    } else line.append(doc.createTextNode(label));
    container.append(line);
  }
  function appendEffectiveRelations(container, comment, relation) {
    const parents = effectiveParents(relation);
    if (!parents.length || relation?.source === 'unknown') { appendRelationLine(container, '当前', comment, null, effectiveLabel(comment, relation)); return; }
    const line = make('span', '', '当前：');
    parents.forEach((id, index) => {
      if (index) line.append(doc.createTextNode('；'));
      const parent = lookup(comment.threadId, id);
      if (parent) { const jump = make('button', 'relation-jump', parentLabel(comment.threadId, id)); jump.type = 'button'; jump.addEventListener('click', () => selectComment(parent, true)); line.append(jump); }
      else line.append(doc.createTextNode(parentLabel(comment.threadId, id)));
    });
    if (relation?.method === 'sequence') line.append(doc.createTextNode(' · 按顺序建立，可手动调整'));
    else if (relation?.source === 'manual') line.append(doc.createTextNode(' · 手动确认'));
    container.append(line);
  }
  function renderComments() {
    const group = state.groupMap.get(state.thread);
    const item = group?.item;
    byId('thread-type').textContent = item ? TYPE_LABELS[item.type] : '原始资料';
    byId('thread-title').textContent = group ? workTitle(group) : '选择一篇作品';
    byId('thread-meta').textContent = item ? [asText(item.author?.name), asText(item.createdAtText) || readableDate(item.createdAt)].filter(Boolean).join(' · ') : group ? `评论所属来源：${group.key}` : '';
    const source = safeSourceUrl(item?.url);
    byId('source-link').hidden = !source;
    if (source) byId('source-link').href = source; else byId('source-link').removeAttribute('href');
    byId('item-original').hidden = !item;
    byId('item-text').textContent = item?.text || '原站未返回文字正文。';
    byId('item-source-id').textContent = item ? `原站作品编号：${item.id}` : '';
    byId('item-coverage').textContent = item ? [item.completeness?.body === 'complete' ? '' : '正文完整性尚未确认。', asText(item.completeness?.reason)].filter(Boolean).join(' ') : '';
    const comments = group?.comments || [];
    const filtered = byId('only-pending').checked ? comments.filter(needsReview) : comments;
    byId('comment-count').textContent = `${comments.length} 条评论${byId('only-pending').checked ? ` · 显示 ${filtered.length} 条待确认` : ''}`;
    const fragment = doc.createDocumentFragment();
    for (const comment of filtered) {
      const key = keyOf(comment.threadId, commentId(comment));
      const relation = relationFor(comment);
      const card = make('article', `comment-card${key === state.selected ? ' is-selected' : ''}${state.staged.has(key) ? ' is-staged' : ''}${state.sources.has(key) ? ' in-source-set' : ''}${state.targets.has(key) ? ' in-target-set' : ''}`); card.dataset.comment = key;
      const header = make('header');
      const choice = make('input', 'comment-checkbox'); choice.type = 'checkbox'; choice.checked = state.staged.has(key); choice.dataset.selectComment = key;
      choice.setAttribute('aria-label', `选择第${numberOf(comment)}条，待加入来源或目标集合`);
      choice.addEventListener('change', () => stageComment(comment, choice.checked));
      const select = make('button', 'comment-select'); select.type = 'button'; select.setAttribute('aria-pressed', String(state.staged.has(key)));
      const title = make('span', 'comment-select-title');
      title.append(make('span', 'comment-number', String(numberOf(comment))), make('strong', '', authorName(comment)));
      select.setAttribute('aria-label', `选择${commentLabel(comment, false)}`);
      select.append(title, make('span', 'comment-time', asText(comment.createdAtText) || readableDate(comment.createdAt)));
      header.append(choice, select, make('span', `state-tag${needsReview(comment) ? ' pending' : relation?.source === 'manual' ? ' manual' : ''}`, needsReview(comment) ? '待确认' : relation?.method === 'sequence' ? '按顺序建立' : relation?.source === 'manual' ? '已调整' : '原站关系'));
      card.append(header, make('div', `source-text${comment.text ? '' : ' is-empty'}`, comment.text || '原站未返回文字正文。'));
      const links = make('div', 'comment-relations');
      appendRelationLine(links, '原始', comment, relation?.originalParentCommentId, originalLabel(comment, relation));
      appendEffectiveRelations(links, comment, relation);
      card.append(links);
      const sourceDetails = make('details', 'source-details');
      sourceDetails.append(make('summary', '', '来源编号'), make('span', 'source-id', `原站评论编号：${commentId(comment)}`));
      card.append(sourceDetails);
      if (state.sources.has(key) || state.targets.has(key)) card.append(make('p', 'set-membership', [state.sources.has(key) ? '来源集合' : '', state.targets.has(key) ? '目标集合' : ''].filter(Boolean).join(' · ')));
      if (Array.isArray(comment.sourceLabels) && comment.sourceLabels.some(value => typeof value === 'string')) card.append(make('p', 'comment-labels', comment.sourceLabels.filter(value => typeof value === 'string').join(' · ')));
      fragment.append(card);
    }
    if (!filtered.length) fragment.append(make('p', 'empty', comments.length ? '这篇作品没有待确认的评论关系。可取消筛选查看全部评论。' : '这篇作品尚未收录评论。'));
    byId('comment-list').replaceChildren(fragment);
    updateControls();
  }
  function renderEditor() {
    const comment = currentComment();
    const relation = comment && relationFor(comment);
    byId('relation-form').hidden = !comment; byId('editor-empty').hidden = !!comment;
    if (!comment) return;
    byId('selected-author').textContent = commentLabel(comment, false);
    byId('selected-id').textContent = `原站评论编号：${commentId(comment)}`;
    byId('selected-text').textContent = comment.text || '原站未返回文字正文。';
    byId('original-parent').textContent = originalLabel(comment, relation);
    byId('effective-parent').textContent = effectiveLabel(comment, relation);
    const notes = doc.createDocumentFragment();
    if (comment.replyToAuthor?.name) notes.append(make('p', '', `原站标示被回复作者：${comment.replyToAuthor.name}。姓名本身不能确定具体父评论。`));
    if (comment.rootCommentId && comment.rootCommentId !== commentId(comment)) notes.append(make('p', '', `原站根评论：${parentLabel(comment.threadId, comment.rootCommentId)}。根评论不一定是直接回复对象。`));
    for (const entry of Array.isArray(comment.issues) ? comment.issues : []) {
      const message = typeof entry === 'string' ? entry : asText(entry?.message);
      if (message) notes.append(make('p', '', message));
    }
    if (!relation) notes.append(make('p', '', '尚未取得这条评论的关系资料。请刷新后再保存。'));
    byId('source-context').replaceChildren(notes);
    const options = doc.createDocumentFragment();
    const parents = effectiveParents(relation);
    if (parents.length > 1) { const multiple = make('option', '', '多个回复对象，请使用来源／目标集合调整'); multiple.value = MULTIPLE; multiple.disabled = true; options.append(multiple); }
    const original = make('option', '', '使用原始关系（不作判断／撤销调整）'); original.value = ORIGINAL; options.append(original);
    const top = make('option', '', '直接回复这篇作品（顶层评论）'); top.value = TOP; options.append(top);
    for (const candidate of state.groupMap.get(comment.threadId)?.comments || []) {
      if (commentId(candidate) === commentId(comment)) continue;
      const option = make('option', '', commentLabel(candidate));
      option.value = `parent:${commentId(candidate)}`; options.append(option);
    }
    byId('parent-select').replaceChildren(options);
    if (parents.length > 1) byId('parent-select').value = MULTIPLE;
    else if (relation?.source === 'manual') byId('parent-select').value = parents.length === 0 ? TOP : `parent:${commentId(lookup(comment.threadId, parents[0]) || { id: parents[0] })}`;
    else byId('parent-select').value = ORIGINAL;
    if (!byId('parent-select').value) byId('parent-select').value = ORIGINAL;
    const revisions = state.revisions.filter(value => value.threadId === comment.threadId && (value.commentId === commentId(comment) || value.commentId === comment.id));
    const current = revisions.find(value => value.id === relation?.revisionId);
    byId('relation-note').value = relation?.source === 'manual' ? asText(current?.note) : '';
    byId('save-relation').disabled = !relation || state.busy; byId('reset-relation').disabled = !relation || relation.source !== 'manual' || state.busy;
    byId('parent-select').disabled = !relation || state.busy; byId('relation-note').disabled = !relation || state.busy;
    formStatus('');
    byId('history-title').textContent = `调整记录（${revisions.length}）`;
    const history = doc.createDocumentFragment();
    for (const revision of [...revisions].reverse()) {
      const entry = make('li');
      const historicalParents = Array.isArray(revision.parentCommentIds) ? revision.parentCommentIds : validId(revision.parentCommentId) ? [revision.parentCommentId] : [];
      const label = `${revision.undoOfBatchId ? '撤销批量后：' : ''}${revision.action === 'reset' ? '恢复原始关系' : historicalParents.length ? `设为回复 ${historicalParents.map(id => parentLabel(comment.threadId, id)).join('；')}` : '设为直接回复作品'}${revision.method === 'sequence' ? '（按顺序建立）' : ''}`;
      entry.append(make('span', '', label), make('time', 'history-time', readableDate(revision.createdAt)));
      if (revision.note) entry.append(make('p', 'history-note', asText(revision.note)));
      history.append(entry);
    }
    if (!revisions.length) history.append(make('li', '', '尚无手动调整。'));
    byId('history-list').replaceChildren(history);
    updateControls();
  }
  function latestBatch() {
    const revisions = state.revisions.filter(value => value.threadId === state.thread);
    const initial = [...revisions].reverse().find(value => validId(value.batchId) && !value.undoOfBatchId);
    if (!initial) return null;
    const id = initial.batchId;
    if (revisions.some(value => value.undoOfBatchId === id)) return { id, available: false, reason: '最近一次批量已撤销。' };
    const batch = revisions.filter(value => value.batchId === id && !value.undoOfBatchId);
    const latest = new Map();
    for (const revision of revisions) {
      const subject = lookup(revision.threadId, revision.commentId);
      latest.set(subject ? commentId(subject) : revision.commentId, revision.id);
    }
    const available = batch.every(revision => {
      const subject = lookup(revision.threadId, revision.commentId);
      return latest.get(subject ? commentId(subject) : revision.commentId) === revision.id;
    });
    return { id, available, reason: available ? '' : '最近批量中的评论已有后续调整，不能整体撤销以免覆盖新修改。' };
  }
  function renderSets() {
    const comments = state.groupMap.get(state.thread)?.comments || [];
    byId('selection-count').textContent = `已选择 ${state.staged.size} 条`;
    for (const [name, values, container] of [['选择暂存区', state.staged, 'staged-set'], ['来源集合', state.sources, 'source-set'], ['目标集合', state.targets, 'target-set']]) {
      const fragment = doc.createDocumentFragment();
      for (const comment of comments) {
        const key = keyOf(comment.threadId, commentId(comment));
        if (!values.has(key)) continue;
        const chip = make('span', 'relation-chip');
        chip.title = commentLabel(comment);
        chip.append(make('span', '', commentLabel(comment)));
        const remove = make('button', 'chip-remove', '×'); remove.type = 'button'; remove.setAttribute('aria-label', `从${name}移除第${numberOf(comment)}条`);
        remove.addEventListener('click', () => { if (state.busy || state.loading) return; values.delete(key); renderComments(); renderSets(); });
        chip.append(remove); fragment.append(chip);
      }
      if (!values.size) fragment.append(make('p', 'set-empty', values === state.staged ? '单击评论选择整条，再移入下方集合。' : '暂无。'));
      byId(container).replaceChildren(fragment);
    }
    const overlap = [...state.sources].some(key => state.targets.has(key));
    byId('set-summary').textContent = overlap ? '来源和目标包含同一条评论，会产生自回复。请先从其中一个集合移除。'
      : state.sources.size && state.targets.size ? `${state.sources.size} 条来源回复 ${state.targets.size} 条目标，共 ${state.sources.size * state.targets.size} 个回复关系。保存会将每条来源的回复对象替换为目标集合中的全部评论。`
        : '方向：来源中的每条评论回复目标中的每条评论。加入集合和移除条目不会立即修改关系。';
    byId('set-summary').classList.toggle('is-error', overlap);
    updateControls();
  }
  function addSelection(target) {
    if (state.busy || state.loading) return;
    for (const key of state.staged) if (state.commentMap.get(key)?.threadId === state.thread) target.add(key);
    state.staged.clear(); renderComments(); renderSets();
  }
  async function submitBatch(mode) {
    if (state.busy || state.loading || !state.thread || !state.csrf) return;
    const comments = state.groupMap.get(state.thread)?.comments || [];
    if (mode === 'sequence' && !comments.some(comment => relationFor(comment)?.source === 'unknown')) return;
    if (mode === 'sets' && (!state.sources.size || !state.targets.size || [...state.sources].some(key => state.targets.has(key)))) return;
    const input = { threadId: state.thread, mode };
    if (mode === 'sets') {
      input.sourceCommentIds = comments.filter(comment => state.sources.has(keyOf(comment.threadId, commentId(comment)))).map(commentId);
      input.targetCommentIds = comments.filter(comment => state.targets.has(keyOf(comment.threadId, commentId(comment)))).map(commentId);
    }
    await batchRequest('/api/relations/batch', input, mode === 'sequence' ? '已按完整讨论顺序补齐未知关系，可继续用集合手动调整。' : '来源到目标的全部回复关系已保存。');
  }
  async function batchRequest(path, input, success) {
    if (state.busy || state.loading) return;
    setBusy(true); showError(''); batchStatus('正在保存批量关系…');
    try {
      const result = await request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review-Token': state.csrf }, body: JSON.stringify(input) });
      const warning = asText(result?.warning) || asText(result?.warning?.message);
      const loaded = await load();
      const message = loaded ? result?.batchId === null && path.endsWith('/batch') ? '没有需要补齐的关系，未生成新的调整。' : success : '批量关系已保存，但最新显示未读取成功。请刷新核对。';
      batchStatus(`${message}${warning ? `\n${warning}` : ''}`, !loaded || !!warning);
      if (loaded) status(path.endsWith('/undo-batch') ? '本次批量已撤销' : '批量关系已保存');
    } catch (error) { batchStatus(error.message || '批量操作未完成，请重试。', true); }
    finally { setBusy(false); }
  }
  function render() {
    renderWorks(); renderComments(); renderEditor(); renderSets();
    const pending = state.archive.comments.filter(needsReview).length;
    const manual = [...state.relations.values()].filter(value => value.source === 'manual').length;
    byId('summary').textContent = `${state.archive.items.length} 篇作品 · ${state.archive.comments.length} 条评论 · ${pending} 条关系待确认 · ${manual} 条已调整`;
    const methods = Array.isArray(state.archive.provenance?.methods) ? state.archive.provenance.methods : [state.archive.provenance?.method];
    const labels = [...new Set(methods.map(value => value === 'authenticated-api-crawl' ? '登录后的接口采集' : value === 'local-browser-capture' ? '此前保存的浏览器页面观察' : value ? '其它来源记录' : '未记录采集方式'))];
    byId('provenance').textContent = `采集方式：${labels.join('、')}。这里整理已有档案，不会重新抓取原站。`;
  }
  function setBusy(value) {
    state.busy = value; doc.body.classList.toggle('busy', value);
    updateControls();
  }
  function updateControls() {
    const comment = currentComment();
    const relation = comment && relationFor(comment);
    const locked = state.busy || state.loading;
    const groupComments = state.groupMap.get(state.thread)?.comments || [];
    const unknown = groupComments.filter(value => relationFor(value)?.source === 'unknown').length;
    const undo = latestBatch();
    byId('refresh').disabled = locked;
    byId('only-pending').disabled = locked;
    byId('save-relation').disabled = locked || !relation || byId('parent-select').value === MULTIPLE;
    byId('reset-relation').disabled = locked || relation?.source !== 'manual';
    byId('parent-select').disabled = locked || !relation;
    byId('relation-note').disabled = locked || !relation;
    byId('build-sequence').disabled = locked || !unknown;
    byId('undo-batch').disabled = locked || !undo?.available;
    byId('add-sources').disabled = locked || !state.staged.size; byId('add-targets').disabled = locked || !state.staged.size;
    byId('clear-selection').disabled = locked || !state.staged.size;
    byId('clear-sources').disabled = locked || !state.sources.size; byId('clear-targets').disabled = locked || !state.targets.size;
    byId('save-sets').disabled = locked || !state.sources.size || !state.targets.size || [...state.sources].some(key => state.targets.has(key));
    byId('sequence-help').textContent = unknown ? `将补齐 ${unknown} 条未知关系：第一条设为顶层，其余回复完整顺序中的上一条。已知和人工调整的关系保留。` : '当前没有待补齐的未知关系；已知和人工调整的关系保持不变。';
    byId('undo-help').textContent = undo ? undo.available ? '可撤销最近这次批量，恢复各条评论此前的关系。' : undo.reason : '尚无可撤销的批量操作。';
    for (const button of doc.querySelectorAll('.comment-select,.relation-jump,.work-button,.chip-remove,.comment-checkbox')) button.disabled = locked;
  }
  async function load() {
    const loadId = ++state.loadId; state.loading = true;
    updateControls();
    byId('refresh').disabled = true; status('正在读取档案…'); showError('');
    try {
      const [archive, relations, overrides] = await Promise.all([request('/api/archive'), request('/api/relations'), request('/api/overrides')]);
      const validatedArchive = validateArchive(archive), validatedRelations = validateRelations(relations), validatedOverrides = validateOverrides(overrides);
      if (loadId !== state.loadId) return false;
      state.archive = validatedArchive; state.csrf = validatedRelations.csrfToken;
      state.relations = new Map(validatedRelations.relations.map(value => [keyOf(value.threadId, value.commentId), value]));
      state.revisions = validatedOverrides.revisions; buildIndexes(); render(); status('本地档案已载入');
      return true;
    } catch (error) {
      if (loadId !== state.loadId) return false;
      showError(error.message || '读取档案失败，请重试。'); status('读取未完成');
      if (!state.archive) {
        byId('summary').textContent = '尚未载入可校对的档案';
        byId('work-list').replaceChildren(make('p', 'empty', '暂时无法读取作品。请查看上方提示，修复后刷新。'));
      }
      return false;
    } finally { if (loadId === state.loadId) { state.loading = false; updateControls(); } }
  }
  async function save(reset = false) {
    const comment = currentComment();
    const relation = comment && relationFor(comment);
    if (state.busy || state.loading || !comment || !relation || !state.csrf) return;
    const selected = byId('parent-select').value;
    if (!reset && selected === MULTIPLE) { formStatus('这条评论有多个回复对象，请使用来源／目标集合调整。'); return; }
    const restoring = reset || selected === ORIGINAL;
    if (restoring && relation.source !== 'manual') { formStatus('原始关系已保留，未作新的判断。'); return; }
    const parentCommentId = selected === TOP ? null : selected.startsWith('parent:') ? selected.slice(7) : null;
    if (!restoring && parentCommentId !== null && (!lookup(comment.threadId, parentCommentId) || parentCommentId === commentId(comment))) { formStatus('请选择这篇作品下的另一条评论，或直接回复作品。', true); return; }
    setBusy(true); showError(''); formStatus(restoring ? '正在撤销调整…' : '正在保存…');
    try {
      const body = { threadId: comment.threadId, commentId: commentId(comment), ...(!restoring ? { parentCommentId, note: byId('relation-note').value } : {}) };
      const saved = await request('/api/relations', { method: restoring ? 'DELETE' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Review-Token': state.csrf }, body: JSON.stringify(body) });
      const warning = asText(saved?.warning) || asText(saved?.warning?.message);
      const reloaded = await load();
      const message = reloaded ? restoring ? '已恢复原始关系。原先未知的回复对象仍保持未知。' : '关系已保存。原始记录保持不变。' : '调整已保存，但最新显示未读取成功。请刷新核对。';
      formStatus(`${message}${warning ? `\n${warning}` : ''}`, !reloaded || !!warning);
      if (reloaded) status(restoring ? '调整已撤销' : '关系已保存');
    } catch (error) { formStatus(error.message || '保存未完成，请重试。', true); }
    finally { setBusy(false); }
  }
  byId('refresh').addEventListener('click', () => { if (!state.busy) void load(); });
  byId('comment-list').addEventListener('click', event => {
    if (state.busy || state.loading || event.detail > 1) return;
    const target = event.target.closest?.('*');
    const card = target?.closest('[data-comment]');
    if (!card || target.closest('a,input,select,textarea,details,label') || target.closest('button:not(.comment-select)')) return;
    if (!target.closest('.comment-select') && doc.defaultView?.getSelection()?.toString()) return;
    const comment = state.commentMap.get(card.dataset.comment);
    if (comment) stageComment(comment);
  });
  doc.querySelector('.comments-panel').addEventListener('dblclick', event => {
    if (state.busy || state.loading) return;
    const target = event.target.closest?.('*');
    if (!target || target.closest('button,a,input,select,textarea,details,label,.sequence-tools,.comment-toolbar')) return;
    state.staged.clear(); state.sources.clear(); state.targets.clear();
    renderComments(); renderSets(); batchStatus('已清空选择暂存区、来源集合和目标集合。已保存的回复关系未变。');
  });
  byId('work-search').addEventListener('input', () => { if (state.archive) renderWorks(); });
  byId('only-pending').addEventListener('change', () => { if (state.archive) renderComments(); });
  byId('parent-select').addEventListener('change', updateControls);
  byId('add-sources').addEventListener('click', () => addSelection(state.sources));
  byId('add-targets').addEventListener('click', () => addSelection(state.targets));
  byId('clear-selection').addEventListener('click', () => { if (state.busy || state.loading) return; state.staged.clear(); renderComments(); renderSets(); });
  byId('clear-sources').addEventListener('click', () => { if (state.busy || state.loading) return; state.sources.clear(); renderComments(); renderSets(); });
  byId('clear-targets').addEventListener('click', () => { if (state.busy || state.loading) return; state.targets.clear(); renderComments(); renderSets(); });
  byId('save-sets').addEventListener('click', () => { void submitBatch('sets'); });
  byId('build-sequence').addEventListener('click', () => { void submitBatch('sequence'); });
  byId('undo-batch').addEventListener('click', () => {
    const batch = latestBatch();
    if (batch?.available) void batchRequest('/api/relations/undo-batch', { threadId: state.thread, batchId: batch.id }, '已撤销本次批量，恢复各条评论此前的关系。');
  });
  byId('relation-form').addEventListener('submit', event => { event.preventDefault(); void save(); });
  byId('reset-relation').addEventListener('click', () => { void save(true); });
  return { ready: load(), refresh: load };
}

if (typeof document !== 'undefined') startReview(document);
