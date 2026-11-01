import { createHash } from 'node:crypto';

// Read-only endpoint/field references, not copied authentication or signing code:
// https://github.com/zly2006/zhurl/blob/main/docs/apis/people.md
// https://github.com/zly2006/zhurl/blob/main/docs/apis/interactions.md
// https://github.com/DIYgod/RSSHub/blob/master/lib/routes/zhihu/activities.ts
const ORIGIN = 'https://www.zhihu.com';
const scalar = value => typeof value === 'string' ? value : null;
export const activityCount = value => {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
};
export function activityId(value, required = true) {
  if (value === null || value === undefined || value === '') {
    if (!required) return null;
    throw new TypeError('原站编号缺失');
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw new TypeError('原站编号无效或整数精度丢失');
  return value;
}
function pathToken(value, numeric = false) {
  const id = activityId(value);
  if (!(numeric ? /^\d+$/ : /^[a-zA-Z0-9_-]+$/).test(id)) throw new TypeError('接口路径编号无效');
  return id;
}
export function foldersUrl(token) { return `${ORIGIN}/api/v4/people/${pathToken(token)}/collections?offset=0&limit=20`; }
export function folderItemsUrl(id) { return `${ORIGIN}/api/v4/collections/${pathToken(id, true)}/items?offset=0&limit=20`; }
export function activitiesUrl(token) { return `${ORIGIN}/api/v3/moments/${pathToken(token)}/activities?limit=20&desktop=true`; }

const privateKey = key => /token|cookie|password|passwd|secret|session|csrf|xsrf|credential|authorization|signature|^(?:auth|authentication|api_?key|sid)$/i.test(key)
  && !['url_token', 'urlToken'].includes(key);
export function safeSourceUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    for (const key of [...url.searchParams.keys()]) if (privateKey(key)) url.searchParams.delete(key);
    url.hash = '';
    return url.href;
  } catch { return null; }
}
/** Source data only. Credentials, including unexpected response fields, are removed. */
export function activityEvidence(value) {
  if (Array.isArray(value)) return value.map(activityEvidence);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !privateKey(key)).map(([key, item]) => [key, activityEvidence(item)]));
  if (typeof value === 'string' && /^https?:\/\//.test(value)) return safeSourceUrl(value);
  return value;
}
export function activityPerson(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = activityId(raw.id, false);
  const token = typeof raw.url_token === 'string' && /^[a-zA-Z0-9_-]+$/.test(raw.url_token) ? raw.url_token : null;
  const url = token ? `${ORIGIN}/people/${token}` : safeSourceUrl(raw.url);
  return id || token || scalar(raw.name) || url ? { id, name: scalar(raw.name), token, url } : null;
}
export function sameActivityOwner(person, owner) {
  if (!person || !owner) return null;
  if (person.id && owner.id) return person.id === owner.id;
  const profileToken = value => value?.token || value?.url?.match(/^https?:\/\/www\.zhihu\.com\/people\/([^/?#]+)\/?$/)?.[1];
  const a = profileToken(person), b = profileToken(owner);
  return a && b ? a === b : null;
}
function timestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = activityCount(value);
  if (number !== null && number > 0) {
    const date = new Date(number < 1e12 ? number * 1000 : number);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export function evidenceKey(value) { return createHash('sha256').update(stable(value)).digest('hex'); }
export function normalizeFolder(raw, { sourceUrl, capturedAt } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('收藏夹记录无效');
  const id = pathToken(raw.id, true);
  return { id, title: scalar(raw.title), description: scalar(raw.description), creator: activityPerson(raw.creator),
    createdAt: timestamp(raw.created_time ?? raw.created), updatedAt: timestamp(raw.updated_time ?? raw.updated),
    isPublic: typeof raw.is_public === 'boolean' ? raw.is_public : null, itemCount: activityCount(raw.item_count),
    url: `${ORIGIN}/collection/${id}`, sourceUrl: safeSourceUrl(sourceUrl), capturedAt };
}
export function activityTarget(raw) {
  const type = scalar(raw?.type), id = activityId(raw?.id, false);
  let url = safeSourceUrl(raw?.url);
  if (id && /^\d+$/.test(id)) {
    if (type === 'answer') url = `${ORIGIN}/answer/${id}`;
    if (type === 'article') url = `https://zhuanlan.zhihu.com/p/${id}`;
    if (['pin', 'question', 'collection'].includes(type)) url = `${ORIGIN}/${type}/${id}`;
  }
  return { type, id, url, author: activityPerson(raw?.author) };
}
export function normalizeActivityEvent(raw, { scope, folderId = null, sourceUrl, capturedAt } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('动态或收藏内容记录无效');
  const source = activityEvidence(raw), target = activityTarget(scope === 'collections' ? raw.content : raw.target);
  const sourceId = activityId(raw.id, false), time = raw.created_time;
  // A collection membership without an event ID has one stable folder+target key.
  // An activity without an ID uses its exact source observation, never a fabricated source ID.
  const key = scope === 'collections' && target.id && target.type ? { folderId, target: { id: target.id, type: target.type } } : source;
  return { id: sourceId ? `${scope}:${folderId ? `${folderId}:` : ''}${sourceId}` : `${scope}:observation:${evidenceKey(key)}`,
    sourceId, identity: sourceId ? 'source' : 'observation', kind: scope === 'collections' ? 'collection-item' : 'activity',
    actor: activityPerson(raw.actor), actors: Array.isArray(raw.actors) ? raw.actors.map(activityPerson).filter(Boolean) : [],
    verb: scalar(raw.verb), actionText: scalar(raw.action_text), type: scalar(raw.type), target, folderId,
    createdAt: timestamp(time), createdAtText: timestamp(time) ? null : scalar(time), sourceUrl: safeSourceUrl(sourceUrl), capturedAt,
    evidence: source };
}

/** Follow exactly the supplied cursor, restricted to this same known endpoint. */
export function activityPageInfo(raw, currentUrl) {
  if (!raw || raw.error || !Array.isArray(raw.data) || typeof raw.paging?.is_end !== 'boolean') throw new TypeError('分页缺少 data 或明确结束标记');
  let next = null;
  if (!raw.paging.is_end) {
    if (typeof raw.paging.next !== 'string' || !raw.paging.next) throw new TypeError('分页未结束但缺少下一页');
    const current = new URL(currentUrl), target = new URL(raw.paging.next, current);
    if (!['http:', 'https:'].includes(target.protocol) || target.hostname !== 'www.zhihu.com' || target.port || target.username || target.password || target.hash
      || target.pathname !== current.pathname) throw new TypeError('下一页改变了本次采集范围');
    target.protocol = 'https:';
    next = target.href;
  }
  return { data: raw.data, next, isEnd: raw.paging.is_end, total: activityCount(raw.paging.totals) };
}
