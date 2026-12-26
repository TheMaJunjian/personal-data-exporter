import { open, readFile, copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readJSON, writeAtomic } from './storage.mjs';

const FORMAT = 'gonglun-zhihu-checkpoint-journal';
const META = '_checkpointStorage';
const journalPath = path => join(dirname(path), 'checkpoint.journal.ndjson');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = () => new Error('采集进度日志校验失败；原文件已保留，未跳过损坏记录或重新开始采集。请保留 checkpoint.json 和 checkpoint.journal.ndjson 一起恢复。');

// Reference equality lets immutable page transactions produce small deltas.
// Array records are replaced atomically, including their complete version history.
export function checkpointDelta(previous, next, path = [], changes = []) {
  if (previous === next) return changes;
  if (next === undefined) { changes.push(['delete', path]); return changes; }
  if (Array.isArray(previous) && Array.isArray(next)) {
    const records = [];
    for (let i = 0; i < next.length; i++) if (previous[i] !== next[i]) records.push([i, next[i]]);
    if (previous.length !== next.length || records.length) changes.push(['array', path, next.length, records]);
  } else if (previous && next && typeof previous === 'object' && typeof next === 'object'
    && !Array.isArray(previous) && !Array.isArray(next)) {
    for (const name of Object.keys(previous)) if (!Object.hasOwn(next, name)) changes.push(['delete', [...path, name]]);
    for (const name of Object.keys(next)) checkpointDelta(previous[name], next[name], [...path, name], changes);
  } else changes.push(['set', path, next]);
  return changes;
}

function applyDelta(state, changes) {
  if (!Array.isArray(changes)) throw invalid();
  for (const entry of changes) {
    if (!Array.isArray(entry)) throw invalid();
    const [operation, path, value, records] = entry;
    if (!Array.isArray(path) || !path.length || path.some(name => typeof name !== 'string'
      || ['__proto__', 'prototype', 'constructor', META].includes(name))) throw invalid();
    let parent = state;
    for (const name of path.slice(0, -1)) {
      if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, name)) throw invalid();
      parent = parent[name];
    }
    if (!parent || typeof parent !== 'object') throw invalid();
    const name = path.at(-1);
    if (operation === 'set') parent[name] = value;
    else if (operation === 'delete') delete parent[name];
    else if (operation === 'array') {
      const array = parent[name];
      if (!Array.isArray(array) || !Number.isSafeInteger(value) || value < 0 || !Array.isArray(records)) throw invalid();
      array.length = value;
      for (const record of records) {
        if (!Array.isArray(record) || record.length !== 2 || !Number.isSafeInteger(record[0]) || record[0] < 0 || record[0] >= value) throw invalid();
        array[record[0]] = record[1];
      }
    } else throw invalid();
  }
  return state;
}

async function load(path, fallback) {
  const state = await readJSON(path, fallback);
  let text;
  try { text = await readFile(journalPath(path), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; text = ''; }
  const metadata = state?.[META];
  if (state) delete state[META];
  if (metadata && (metadata.format !== FORMAT || metadata.version !== 1 || typeof metadata.id !== 'string'
    || !Number.isSafeInteger(metadata.sequence) || metadata.sequence < 0)) throw invalid();
  if (text && (!state || !metadata)) throw invalid();
  let sequence = metadata?.sequence || 0, previousSequence = null;
  const validEnd = text.lastIndexOf('\n') + 1, validText = text.slice(0, validEnd);
  for (const line of validText.split('\n')) {
    if (!line) continue;
    let record;
    try { record = JSON.parse(line); } catch { throw invalid(); }
    const payload = record?.payload;
    if (!payload || payload.id !== metadata.id || !Number.isSafeInteger(payload.sequence) || payload.sequence < 1
      || record.checksum !== digest(payload) || previousSequence !== null && payload.sequence !== previousSequence + 1) throw invalid();
    previousSequence = payload.sequence;
    // A crash after snapshot replacement but before log rotation leaves old
    // committed entries here. They must never be applied a second time.
    if (payload.sequence <= metadata.sequence) continue;
    if (payload.sequence !== sequence + 1) throw invalid();
    applyDelta(state, payload.changes);
    sequence = payload.sequence;
  }
  // JSON snapshots repeat the source evidence inside the archive. Reuse equal
  // records after loading so the first page does not journal that whole copy.
  if (state?.format === 'gonglun-zhihu-activity-crawl' && state.archive?.activitySource) {
    for (const field of ['events', 'folders', 'coverage', 'unparsedRecords']) {
      if (isDeepStrictEqual(state[field], state.archive.activitySource[field])) state.archive.activitySource[field] = state[field];
    }
  }
  return { state, metadata, sequence, validText, incomplete: validEnd !== text.length };
}

/** Read-only entry point used by status, export and resume, including old JSON. */
export async function readCheckpoint(path, fallback = null) {
  return (await load(path, fallback)).state;
}

/** The caller must hold the directory's crawl lock for the writer's lifetime. */
export async function openCheckpointStore(path, { compactEvery = 128, maxJournalBytes = 16 * 1024 * 1024,
  write = writeAtomic, openFile = open, copy = copyFile } = {}) {
  if (!Number.isSafeInteger(compactEvery) || compactEvery < 1 || !Number.isSafeInteger(maxJournalBytes) || maxJournalBytes < 1) throw new TypeError('进度合并间隔无效');
  const loaded = await load(path, null), log = journalPath(path);
  let durable = loaded.state, metadata = loaded.metadata, sequence = loaded.sequence;
  let journalBytes = Buffer.byteLength(loaded.validText), entries = sequence - (metadata?.sequence || 0);
  let busy = false, failed = false;
  if (loaded.incomplete) {
    // Preserve an interrupted append before discarding only its uncommitted
    // trailing bytes. Every complete, checksummed record is replayed above.
    await copy(log, `${log}.interrupted-${randomUUID()}`, constants.COPYFILE_EXCL);
    await write(log, loaded.validText);
  }

  async function compact(state = durable) {
    if (!state) return;
    if (!metadata && loaded.state) {
      try { await copy(path, `${path}.before-journal.json`, constants.COPYFILE_EXCL); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const nextMetadata = { format: FORMAT, version: 1, id: metadata?.id || randomUUID(), sequence };
    // Flush and atomically replace the full snapshot BEFORE rotating the log.
    // writeAtomic retains the old snapshot and complete temporary on failure.
    await write(path, `${JSON.stringify({ ...state, [META]: nextMetadata })}\n`);
    metadata = nextMetadata; durable = state;
    await write(log, '');
    journalBytes = 0; entries = 0;
  }

  return {
    get state() { return durable; },
    async save(next, { compact: forceCompact = false } = {}) {
      if (failed) throw new Error('上次进度保存未完成，已停止后续写入；请保留进度文件后重新运行以恢复。');
      if (busy) throw new Error('进度保存不能同时执行。');
      busy = true;
      try {
        if (!metadata) { await compact(next); return; }
        const changes = checkpointDelta(durable, next);
        if (changes.length) {
          const payload = { id: metadata.id, sequence: sequence + 1, changes };
          const text = `${JSON.stringify({ payload, checksum: digest(payload) })}\n`;
          const handle = await openFile(log, 'a', 0o600);
          try { await handle.writeFile(text, 'utf8'); await handle.sync(); }
          finally { await handle.close(); }
          sequence++; entries++; journalBytes += Buffer.byteLength(text);
          durable = next;
        }
        if (forceCompact || entries >= compactEvery || journalBytes >= maxJournalBytes) await compact();
      } catch (error) { failed = true; throw error; }
      finally { busy = false; }
    },
  };
}
