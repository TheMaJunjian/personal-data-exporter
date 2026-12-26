import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export async function readJSON(path, fallback = undefined) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    if (error instanceof SyntaxError) throw new Error('本地 JSON 文件损坏，无法读取；原文不会输出到日志');
    throw error;
  }
}

const RENAME_RETRY_DELAYS = [50, 100, 200, 400, 800, 1000, 1000];
const WINDOWS_SHARING_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY']);

export class AtomicWriteError extends Error {
  constructor(cause, path, temporaryPath, temporaryComplete, attempts) {
    const code = typeof cause?.code === 'string' ? cause.code : 'ATOMIC_WRITE_FAILED';
    super(`保存 ${basename(path)} 未完成（${code}）；没有删除或清空旧文件。${temporaryComplete ? '完整临时文件已保留' : '临时文件已保留，完整性尚未确认'}：${basename(temporaryPath)}。请关闭占用该文件的程序后重试；恢复前先核对临时文件，勿用较旧导出覆盖检查点。`, { cause });
    this.name = 'AtomicWriteError';
    this.code = code;
    this.path = path;
    this.temporaryPath = temporaryPath;
    this.temporaryComplete = temporaryComplete;
    this.renameAttempts = attempts;
  }
}

/** Dependencies are injectable for offline failure tests; production never unlinks the destination. */
export function createAtomicWriter({ mkdir: ensureDirectory = mkdir, open: openFile = open, rename: replaceFile = rename,
  wait = delay, platform = process.platform } = {}) {
  return async function write(path, content) {
    await ensureDirectory(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    let handle, created = false, complete = false, attempts = 0;
    try {
      handle = await openFile(temporary, 'wx', 0o600);
      created = true;
      await handle.writeFile(content, 'utf8');
      await handle.sync();
      complete = true;
      await handle.close();
      handle = null;
      for (;;) {
        attempts++;
        try { await replaceFile(temporary, path); return; }
        catch (error) {
          const retry = platform === 'win32' && WINDOWS_SHARING_ERRORS.has(error?.code) && attempts <= RENAME_RETRY_DELAYS.length;
          if (!retry) throw error;
          await wait(RENAME_RETRY_DELAYS[attempts - 1]);
        }
      }
    } catch (error) {
      // Never destroy the last fully written observation merely because Windows
      // temporarily refused replacement. A later write uses another unique name.
      if (created) throw new AtomicWriteError(error, path, temporary, complete, attempts);
      throw error;
    } finally {
      // Closing a failed handle must not hide the original save failure. Keep
      // even an incomplete temporary file for inspection; it is never auto-restored.
      await handle?.close().catch(() => {});
    }
  };
}

export const writeAtomic = createAtomicWriter();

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
