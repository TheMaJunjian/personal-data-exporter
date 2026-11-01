import { JSDOM } from 'jsdom';

// Public endpoint shapes cross-checked against the original implementations below.
// This module performs no requests, authentication, signature generation, or CAPTCHA handling.
// https://github.com/NanmiCoder/MediaCrawler/blob/main/media_platform/zhihu/client.py
// https://github.com/NanmiCoder/MediaCrawler/blob/main/media_platform/zhihu/help.py
// https://github.com/jackwener/OpenCLI/blob/main/clis/zhihu/pins.js
// https://github.com/zly2006/zhurl/blob/main/docs/apis/content.md
// https://github.com/p1lab/zhihu-webbridge-research/blob/main/scripts/fetch_zhihu_content.py
const API = 'https://www.zhihu.com/api/v4';
const TYPES = new Set(['answer', 'article', 'pin']);
const text = value => typeof value === 'string' ? value : '';
const issue = (code, message) => ({ code, message });
const cleanText = value => String(value || '').replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** Node 24 exposes the original number token before precision is lost. */
export function parseSourceJSON(source) {
  if (typeof source !== 'string') throw new TypeError('接口响应必须以原始 JSON 文本传入，不能先调用 response.json()。');
  try {
    return JSON.parse(source, (_key, value, context) => {
      if (typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) {
        if (!context || typeof context.source !== 'string') throw new Error('当前 Node 不支持无损 JSON 数字解析，请使用 Node 24 或更新版本。');
        return context.source;
      }
      return value;
    });
  } catch (error) {
    if (error instanceof SyntaxError) throw new SyntaxError('接口响应不是有效 JSON，未继续采集。');
    throw error;
  }
}

function sourceId(value, field = '原站编号', required = true) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new TypeError(`${field} 缺失`);
    return null;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${field} 已失去整数精度，必须从原始 JSON 文本重新解析`);
    return String(value);
  }
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new TypeError(`${field} 无效`);
  return value;
}
function optionalReference(value) {
  return value === 0 || value === '0' ? null : sourceId(value, '引用编号', false);
}
function token(value) {
  const result = sourceId(value, '路径标识');
  if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new TypeError('路径标识只能包含字母、数字、下划线和连字符');
  return result;
}
function typeName(value) {
  if (!TYPES.has(value)) throw new TypeError('不支持的作品类型');
  return value;
}
function endpoint(path, params = {}) {
  const result = new URL(`${API}${path}`);
  for (const [key, value] of Object.entries(params)) result.searchParams.set(key, String(value));
  return result.href;
}

export function memberUrl(memberToken) {
  const value = token(memberToken);
  return endpoint(value === 'me' ? '/me' : `/members/${value}`, { include: 'answer_count,articles_count,pins_count,url_token' });
}
export function collectionUrl(memberToken, type) {
  typeName(type);
  const params = { offset: 0, limit: 20 };
  if (type !== 'pin') {
    params.order_by = 'created';
    params.include = type === 'answer'
      ? 'data[*].content,comment_count,created_time,updated_time,annotation_detail,label_info,question.detail,question.title,author'
      : 'data[*].content,comment_count,created,updated,annotation_detail,label_info,author';
  }
  return endpoint(`/members/${token(memberToken)}/${type}s`, params);
}
export function detailUrl(type, id) {
  typeName(type);
  if (type === 'article') {
    const value = sourceId(id, '文章编号');
    if (!/^\d+$/.test(value)) throw new TypeError('文章编号必须为十进制数字');
    return `https://zhuanlan.zhihu.com/api/articles/${value}`;
  }
  const include = type === 'pin' ? 'content,content_html,author,like_count,comment_count,created,updated,excerpt_title,topics'
    : 'content,comment_count,created_time,updated_time,created,updated,paid_info,annotation_detail,label_info,author,question.detail,question.title';
  return endpoint(`/${type}s/${token(id)}`, { include });
}
export function questionUrl(id) {
  // Only question metadata; this endpoint is not the question's answers/feed list.
  return endpoint(`/questions/${token(id)}`, { include: 'title,detail,excerpt,author,created,updated_time,annotation_detail,label_info' });
}
export function questionPageUrl(id) {
  const value = sourceId(id, '问题编号');
  if (!/^\d+$/.test(value)) throw new TypeError('问题编号必须为十进制数字');
  return `https://www.zhihu.com/question/${value}`;
}
export function rootCommentsUrl(type, id) {
  return endpoint(`/comment_v5/${typeName(type)}s/${token(id)}/root_comment`, { order_by: 'ts', limit: 20, offset: '' });
}
export function childCommentsUrl(rootId) {
  return endpoint(`/comment_v5/comment/${token(rootId)}/child_comment`, { limit: 20, offset: '' });
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} 响应结构无效`);
  if (value.error) throw new Error('知乎接口返回错误；已停止解析，未将错误响应视为空数据。');
  return value;
}
function count(value) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}
function publicUrl(value, base = 'https://www.zhihu.com') {
  if (typeof value !== 'string' || !value) return null;
  try {
    const result = new URL(value, base);
    if (!['https:', 'http:'].includes(result.protocol) || result.username || result.password) return null;
    const sensitive = key => {
      const folded = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      return /token|cookie|password|passwd|secret|session|csrf|xsrf|credential/.test(folded)
        || /^(?:auth|authorization|authentication|apikey|sid|utm.+|share.+)$/.test(folded) || /signature$/.test(folded);
    };
    for (const key of [...result.searchParams.keys()]) if (sensitive(key)) result.searchParams.delete(key);
    let fragment = result.hash.slice(1);
    try { fragment = decodeURIComponent(fragment); } catch { /* Keep malformed fragments inert. */ }
    if ([...new URLSearchParams(fragment.replace(/^.*\?/, '')).keys()].some(sensitive)) result.hash = '';
    return result.href;
  } catch { return null; }
}
function person(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw.member && typeof raw.member === 'object' ? raw.member : raw;
  const id = optionalReference(value.id);
  const urlToken = text(value.url_token) || text(value.urlToken);
  const safeToken = /^[a-zA-Z0-9_-]+$/.test(urlToken) ? urlToken : null;
  const providedUrl = publicUrl(value.url);
  const profile = providedUrl && /^https?:\/\/www\.zhihu\.com\/people\/[^/?#]+\/?$/.test(providedUrl) ? providedUrl : null;
  if (!id && !safeToken && !profile && !text(value.name)) return null;
  return { id, name: text(value.name), url: safeToken ? `https://www.zhihu.com/people/${safeToken}` : profile || (id && /^[a-zA-Z0-9_-]+$/.test(id) ? `https://www.zhihu.com/people/${id}` : null), token: safeToken || profile?.match(/\/people\/([^/]+)\/?$/)?.[1] || null };
}
export function normalizeMember(raw) {
  object(raw, '账号');
  const member = person(raw);
  if (!member?.id || !member.token) throw new TypeError('账号响应缺少可核对的 id 或 url_token');
  return { ...member, counts: { answer: count(raw.answer_count), article: count(raw.articles_count), pin: count(raw.pins_count) } };
}
function timestamp(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number <= 0) return null;
    const result = new Date(number < 1e12 ? number * 1000 : number);
    return Number.isFinite(result.getTime()) ? result.toISOString() : null;
  }
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}
function sourceLabels(raw) {
  const found = new Set();
  const displayFields = new Set(['text', 'title', 'label', 'description', 'label_text', 'content', 'name', 'annotation', 'message']);
  function visit(value, depth = 0) {
    if (depth > 5 || !value) return;
    if (typeof value === 'string') { if (value.trim() && !/^https?:\/\//.test(value)) found.add(value); return; }
    if (Array.isArray(value)) { value.forEach(entry => visit(entry, depth + 1)); return; }
    if (typeof value === 'object') for (const [key, entry] of Object.entries(value)) {
      if (displayFields.has(key) && typeof entry === 'string') visit(entry, depth + 1);
      else if (entry && typeof entry === 'object') visit(entry, depth + 1);
    }
  }
  for (const field of ['annotation_detail', 'label_info', 'labels', 'source_labels']) visit(raw[field]);
  return [...found];
}
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

/** Parse inert fragments only. jsdom is not configured to fetch resources or run scripts. */
function htmlBody(html, base) {
  const fragment = JSDOM.fragment(html);
  fragment.querySelectorAll('script,style,noscript,svg,template').forEach(node => node.remove());
  const media = [];
  const replacements = new Map();
  const linkLabels = new Map();
  const blockTags = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'PRE', 'FIGURE', 'FIGCAPTION', 'TR', 'TABLE']);
  for (const node of fragment.querySelectorAll('*')) {
    const tag = node.tagName.toLowerCase();
    const src = publicUrl(node.getAttribute('data-original') || node.getAttribute('data-actualsrc') || node.getAttribute('data-src') || node.getAttribute('src') || node.querySelector('source')?.getAttribute('src'), base);
    const href = publicUrl(node.getAttribute('href'), base);
    const alt = node.getAttribute('alt') || node.getAttribute('title') || '';
    const formula = node.getAttribute('data-tex') || node.getAttribute('data-formula');
    if (tag === 'a' && node.getAttribute('data-text')) linkLabels.set(node, node.getAttribute('data-text'));
    if (['img', 'video', 'audio', 'iframe', 'object', 'embed'].includes(tag)) {
      const type = tag === 'img' ? 'image' : ['video', 'audio'].includes(tag) ? tag : 'embed';
      const label = { image: '图片', video: '视频', audio: '音频', embed: '嵌入内容' }[type];
      media.push({ type, url: src, alt });
      replacements.set(node, `[${label}${alt ? `：${alt}` : ''}]${src ? ` ${src}` : '（原接口未提供地址）'}`);
    } else if (formula) replacements.set(node, `[公式：${formula}]`);
    for (const attribute of [...node.attributes]) node.removeAttribute(attribute.name);
    if (tag === 'a' && href) node.setAttribute('href', href);
    if (tag === 'img' && src) node.setAttribute('src', src);
    if (tag === 'img' && alt) node.setAttribute('alt', alt);
    if (['video', 'audio', 'iframe', 'object', 'embed'].includes(tag)) node.replaceWith(fragment.ownerDocument.createTextNode(replacements.get(node)));
  }
  function render(node) {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType !== 1) return '';
    if (replacements.has(node)) return replacements.get(node);
    if (node.tagName === 'BR') return '\n';
    let result = [...node.childNodes].map(render).join('');
    if (node.tagName === 'A') {
      const label = linkLabels.get(node);
      if (label && !result.includes(label)) result = `${label}${result.trim() ? ` ${result}` : ''}`;
      const href = node.getAttribute('href');
      if (href && result.trim() !== href) result = `${result || '[链接]'} (${href})`;
    }
    return blockTags.has(node.tagName) ? `\n${result}\n` : result;
  }
  const wrapper = fragment.ownerDocument.createElement('div');
  wrapper.append(fragment.cloneNode(true));
  return { text: cleanText([...fragment.childNodes].map(render).join('')), html: wrapper.innerHTML, media };
}

function bodyFrom(raw, type, url) {
  const issues = [];
  let html = '';
  let state = 'complete';
  // Some pin responses provide the rendered body only as content_html. An empty
  // rendered field must not conceal actual content blocks returned alongside it.
  const pinHtml = type === 'pin' && typeof raw.content_html === 'string' ? raw.content_html : null;
  if (pinHtml && pinHtml.trim()) html = pinHtml;
  else if (typeof raw.content === 'string') html = raw.content;
  else if (type === 'pin' && Array.isArray(raw.content)) {
    const blocks = [];
    for (const block of raw.content) {
      if (!block || typeof block !== 'object') { state = 'partial'; issues.push(issue('pin-block-invalid', '想法包含无法解析的原始内容块。')); continue; }
      if (block.type === 'text' && typeof block.content === 'string') blocks.push(block.content);
      else if (block.type === 'text' && typeof block.text === 'string') blocks.push(escapeHtml(block.text));
      else if (block.type === 'image') {
        const source = publicUrl(block.original_url || block.watermark_url || block.url, url);
        blocks.push(`<p><img${source ? ` src="${escapeHtml(source)}"` : ''} alt="${escapeHtml(text(block.alt) || text(block.title))}"></p>`);
      } else if (['video', 'audio'].includes(block.type)) {
        const source = publicUrl(block.url || block.play_url, url);
        blocks.push(`<${block.type}${source ? ` src="${escapeHtml(source)}"` : ''}></${block.type}>`);
      } else if (block.type === 'link' && publicUrl(block.url, url)) {
        blocks.push(`<p><a href="${escapeHtml(publicUrl(block.url, url))}">${escapeHtml(text(block.title) || text(block.name))}</a></p>`);
      } else {
        state = 'partial';
        const label = text(block.type) || 'unknown';
        const source = publicUrl(block.url, url);
        blocks.push(`<p>${escapeHtml(`[未转换的原站组件：${label}]${source ? ` ${source}` : ''}`)}</p>`);
        issues.push(issue('pin-component-unconverted', `想法包含 ${label} 组件；仅保留类型及已有链接，未生成互动或讨论数据。`));
      }
    }
    html = blocks.join('\n');
  } else if (pinHtml !== null) html = pinHtml;
  else {
    state = typeof raw.excerpt === 'string' ? 'partial' : 'unknown';
    html = text(raw.excerpt);
    issues.push(issue('content-missing', state === 'partial' ? '接口仅返回摘要，未取得完整正文。' : '接口未返回可识别的正文。'));
  }
  if (raw.is_truncated === true || raw.has_more === true) { state = 'partial'; issues.push(issue('content-truncated', '接口明确标记内容尚未完整返回。')); }
  // The activity API also returns this exact empty placeholder on ordinary free
  // answers. Its presence alone is not evidence of a paid or shortened body.
  const paid = raw.paid_info;
  const emptyPaidPlaceholder = paid && typeof paid === 'object' && !Array.isArray(paid)
    && Object.keys(paid).length === 3 && paid.type === '' && paid.content === '' && paid.has_purchased === false;
  const hasPaidMetadata = raw.is_paid === true || paid && typeof paid === 'object' && Object.keys(paid).length > 0 && !emptyPaidPlaceholder;
  if (hasPaidMetadata && state === 'complete') {
    state = 'unknown';
    issues.push(issue('paid-content-unverified', '接口返回付费相关状态，尚未验证所返回正文是否完整；未尝试解锁或补写。'));
  }
  if (raw.origin_pin && (!raw.content || Array.isArray(raw.content) && raw.content.length === 0) && !pinHtml?.trim()) { state = 'partial'; issues.push(issue('repin-context-missing', '转发想法未返回完整来源内容；未补写原作者正文。')); }
  return { ...htmlBody(html, url), state, issues };
}

export function normalizeQuestion(raw) {
  object(raw, '问题');
  if (raw.type && raw.type !== 'question') throw new TypeError('问题详情类型与请求不一致');
  const id = sourceId(raw.id, '问题编号');
  const url = `https://www.zhihu.com/question/${encodeURIComponent(id)}`;
  const body = bodyFrom({ ...raw, content: raw.detail }, 'question', url);
  const hasBody = typeof raw.detail === 'string' || typeof raw.excerpt === 'string';
  return {
    id, url, title: text(raw.title), text: hasBody ? body.text : null,
    ...(hasBody ? { html: body.html } : {}), media: body.media,
    author: person(raw.author), createdAt: timestamp(raw.created_time ?? raw.created), updatedAt: timestamp(raw.updated_time ?? raw.updated),
    createdAtText: typeof (raw.created_time ?? raw.created) === 'string' && !timestamp(raw.created_time ?? raw.created) ? raw.created_time ?? raw.created : null,
    updatedAtText: typeof (raw.updated_time ?? raw.updated) === 'string' && !timestamp(raw.updated_time ?? raw.updated) ? raw.updated_time ?? raw.updated : null,
    sourceLabels: sourceLabels(raw), issues: body.issues,
    completeness: { title: typeof raw.title === 'string' ? 'complete' : 'unknown', body: body.state,
      reason: body.issues.map(value => value.message).join('；') || '接口明确返回问题描述（描述可以为空）。' },
  };
}

export function normalizeItem(raw, type) {
  object(raw, '作品'); typeName(type);
  if (raw.type && raw.type !== type) throw new TypeError('作品类型与所请求的接口不一致');
  const id = sourceId(raw.id, '作品编号');
  const questionId = sourceId(raw.question?.id, '问题编号', false);
  const url = type === 'answer' ? questionId ? `https://www.zhihu.com/question/${encodeURIComponent(questionId)}/answer/${encodeURIComponent(id)}` : `https://www.zhihu.com/answer/${encodeURIComponent(id)}`
    : type === 'article' ? `https://zhuanlan.zhihu.com/p/${encodeURIComponent(id)}` : `https://www.zhihu.com/pin/${encodeURIComponent(id)}`;
  const body = bodyFrom(raw, type, url);
  const question = type === 'answer' && raw.question ? questionId ? normalizeQuestion(raw.question) : {
    id: null, url: null, title: text(raw.question.title), text: typeof raw.question.detail === 'string' ? htmlBody(raw.question.detail, url).text : null,
    completeness: { title: typeof raw.question.title === 'string' ? 'complete' : 'unknown', body: typeof raw.question.detail === 'string' ? 'complete' : 'unknown', reason: '未取得问题编号，无法请求问题详情。' },
  } : null;
  const reportedCount = count(raw.comment_count);
  return {
    id, type, url, author: person(raw.author), title: text(raw.title) || question?.title || (type === 'pin' ? text(raw.excerpt_title) : ''),
    text: body.text, html: body.html, media: body.media, question,
    createdAt: timestamp(raw.created_time ?? raw.created), updatedAt: timestamp(raw.updated_time ?? raw.updated),
    createdAtText: typeof (raw.created_time ?? raw.created) === 'string' && !timestamp(raw.created_time ?? raw.created) ? raw.created_time ?? raw.created : null,
    updatedAtText: typeof (raw.updated_time ?? raw.updated) === 'string' && !timestamp(raw.updated_time ?? raw.updated) ? raw.updated_time ?? raw.updated : null,
    sourceLabels: sourceLabels(raw), issues: body.issues,
    completeness: { body: body.state, comments: 'unknown', reportedCount, reason: body.issues.map(value => value.message).join('；') || '评论分页尚未采集完成' },
  };
}

export function normalizeComment(raw, { threadId, rootCommentId } = {}) {
  object(raw, '评论');
  const id = sourceId(raw.id, '评论编号');
  const thread = sourceId(threadId, '所属作品编号');
  const explicitRoots = [raw.reply_root_comment_id, raw.root_comment_id, raw.root_id].map(optionalReference).filter(Boolean);
  if (new Set(explicitRoots).size > 1) throw new TypeError('接口评论的多个根编号字段不一致');
  const explicitRoot = explicitRoots[0] || null;
  const knownRoot = optionalReference(rootCommentId);
  if (explicitRoot && knownRoot && explicitRoot !== knownRoot) throw new TypeError('接口评论根编号与当前子评论任务不一致');
  const parent = optionalReference(raw.reply_comment_id ?? raw.reply_to_comment_id ?? raw.parent_comment_id);
  if (parent === id) throw new TypeError('评论不能以自身作为直接回复对象');
  const replyToAuthor = person(raw.reply_to_author);
  const root = knownRoot || explicitRoot || (!parent && !replyToAuthor ? id : null);
  const body = htmlBody(text(raw.content), `https://www.zhihu.com`);
  const issues = [];
  if (typeof raw.content !== 'string') issues.push(issue('comment-content-missing', '原接口未返回评论正文，未补写内容。'));
  const truncated = raw.is_truncated === true || raw.has_more === true;
  if (truncated) issues.push(issue('comment-content-truncated', '原接口明确标记评论正文尚未完整返回。'));
  if (!parent && (replyToAuthor || root && root !== id)) issues.push(issue('direct-parent-unknown', '原接口未给出直接父评论编号；未按被回复作者或根评论推断父级。'));
  if (!root) issues.push(issue('root-comment-unknown', '原接口及采集上下文未提供根评论编号。'));
  if (raw.is_deleted === true) issues.push(issue('source-comment-deleted', '原接口将此评论标记为已删除。'));
  return {
    id, sourceId: id, identity: 'source', threadId: thread, rootCommentId: root, parentCommentId: parent,
    replyToAuthor, author: person(raw.author), ...body, createdAt: timestamp(raw.created_time ?? raw.created),
    createdAtText: typeof (raw.created_time ?? raw.created) === 'string' && !timestamp(raw.created_time ?? raw.created) ? raw.created_time ?? raw.created : null,
    sourceLabels: sourceLabels(raw), reportedChildCount: count(raw.child_comment_count ?? raw.child_count), issues,
    completeness: { body: typeof raw.content !== 'string' ? 'unknown' : truncated || raw.is_deleted === true ? 'partial' : 'complete',
      reason: typeof raw.content !== 'string' ? '原接口未返回评论正文。' : truncated ? '原接口明确标记评论正文截断。'
        : raw.is_deleted === true ? '原接口标记评论已删除，所返回文字不能证明原正文完整。' : '原接口明确返回评论正文（可以为空）。' },
  };
}

export function pageInfo(raw) {
  object(raw, '分页');
  if (!Array.isArray(raw.data) || !raw.paging || typeof raw.paging !== 'object' || typeof raw.paging.is_end !== 'boolean') {
    throw new TypeError('分页响应缺少 data 数组或明确的 paging.is_end；不能将缺页视为结束。');
  }
  let next = null;
  if (!raw.paging.is_end) {
    if (typeof raw.paging.next !== 'string' || !raw.paging.next) throw new TypeError('分页尚未结束，但响应缺少下一页地址。');
    let parsed;
    try { parsed = new URL(raw.paging.next, `${API}/`); } catch { throw new TypeError('下一页地址无效'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.hostname !== 'www.zhihu.com' || parsed.port || parsed.username || parsed.password || !parsed.pathname.startsWith('/api/v4/')) throw new TypeError('下一页地址不在知乎接口范围内');
    // Zhihu may return an HTTP next URL even for an HTTPS collection request.
    // Upgrade only after verifying the fixed API origin; never request HTTP.
    parsed.protocol = 'https:';
    parsed.hash = '';
    next = parsed.href;
  }
  // totals is the upstream total; in comment APIs it is not a proven root-comment count.
  return { data: raw.data, next, isEnd: raw.paging.is_end, total: count(raw.paging.totals) };
}
