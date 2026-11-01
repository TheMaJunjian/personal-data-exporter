import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export async function readJSON(path, fallback = undefined) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    if (error instanceof SyntaxError) throw new Error('本地 JSON 文件损坏，无法读取；原文不会输出到日志');
    throw error;
  }
}

export async function writeAtomic(path, content) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporary, path);
  } finally {
    await handle?.close();
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export function writeJSON(path, value) { return writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`); }

export async function lockDirectory(directory, lockName = 'crawl.lock') {
  await mkdir(directory, { recursive: true });
  if (!['crawl.lock', 'review.lock'].includes(lockName)) throw new TypeError('任务锁名称无效');
  const path = join(directory, lockName);
  let handle;
  try { handle = await open(path, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error(`此导出目录已有任务锁。请先关闭正在运行的任务；若上次被强制结束，确认没有相关进程后删除该目录的 ${lockName}`);
    throw error;
  }
  await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
  await handle.close();
  return () => unlink(path);
}
