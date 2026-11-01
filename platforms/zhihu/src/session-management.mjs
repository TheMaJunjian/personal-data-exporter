import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJSON, writeJSON, lockDirectory } from './storage.mjs';

export function browserChannel(session, explicit) {
  const channel = explicit || session?.browserChannel || 'chrome';
  if (!['chrome', 'msedge'].includes(channel)) throw new Error('--browser 仅支持 chrome 或 msedge');
  return channel;
}

export function browserProfilePath(sessionPath, channel, session, fresh = false) {
  const stored = !fresh && session?.browserChannel === channel ? session.profileDirectory : null;
  if (stored && (typeof stored !== 'string' || !new RegExp(`^profile-${channel}(?:-[a-f0-9-]{36})?$`).test(stored))) {
    throw new Error('专用登录目录格式无效，请重新登录；不会读取其他浏览器目录');
  }
  const name = fresh ? `profile-${channel}-${randomUUID()}` : stored || `profile-${channel}`;
  return join(dirname(sessionPath), name);
}

export function defaultOutputPath(dataRoot, session) {
  if (session?.outputScope !== 'account') return join(dataRoot, 'crawl');
  if (typeof session.owner?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(session.owner.id)) throw new Error('登录状态缺少有效账号编号，请重新登录');
  return join(dataRoot, 'accounts', session.owner.id);
}

export function loginOutputScope(previous, ownerId, legacyOwnerId) {
  if (previous?.owner?.id === ownerId) return previous.outputScope === 'account' ? 'account' : 'legacy';
  return legacyOwnerId === ownerId ? 'legacy' : 'account';
}

/** A running export must never replace a login saved or switched by the user. */
export async function saveRefreshedSession(path, baseline, updated) {
  let release;
  try { release = await lockDirectory(dirname(path)); }
  catch { return false; }
  try {
    const latest = await readJSON(path, null);
    if (!latest || JSON.stringify(latest) !== JSON.stringify(baseline)) return false;
    await writeJSON(path, updated);
    return true;
  } finally { await release(); }
}
