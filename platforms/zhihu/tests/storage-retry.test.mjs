import test from 'node:test';
import assert from 'node:assert/strict';
import { AtomicWriteError, createAtomicWriter } from '../src/storage.mjs';

const oldText = '{"queue":["pending"],"archive":{"items":[]}}';
const nextText = '{"queue":[],"archive":{"items":[{"id":"9007199254740993555"}]}}';
function fixture({ code = 'EPERM', failures = 2, platform = 'win32', failAt } = {}) {
  const target = 'checkpoint.json', files = new Map([[target, oldText], ['older-checkpoint.tmp', 'KEEP PREVIOUS RECOVERY FILE']]);
  const calls = [], waits = []; let attempts = 0, temporary, closed = false;
  const failure = () => Object.assign(new Error('INJECTED FILE OPERATION FAILURE'), { code });
  const writer = createAtomicWriter({ platform, mkdir: async () => {},
    open: async (name, flags, mode) => {
      assert.equal(flags, 'wx'); assert.equal(mode, 0o600);
      if (failAt === 'open') throw failure();
      temporary = name; files.set(name, ''); calls.push('open');
      return {
        writeFile: async content => { calls.push('write'); files.set(name, failAt === 'write' ? content.slice(0, 5) : content); if (failAt === 'write') throw failure(); },
        sync: async () => { calls.push('sync'); if (failAt === 'sync') throw failure(); },
        close: async () => { calls.push('close'); closed = true; },
      };
    },
    rename: async (from, to) => {
      attempts++; calls.push('rename');
      assert.equal(closed, true, 'the flushed temporary handle must close before replacement');
      assert.equal(files.get(to), oldText, 'every failed attempt must leave the old checkpoint intact');
      assert.equal(files.get(from), nextText);
      if (attempts <= failures) throw failure();
      files.set(to, files.get(from)); files.delete(from);
    },
    wait: async milliseconds => {
      waits.push(milliseconds);
      assert.equal(files.get(target), oldText); assert.equal(files.get(temporary), nextText);
    },
  });
  return { target, files, calls, waits, writer, attempts: () => attempts, temporary: () => temporary };
}

for (const code of ['EPERM', 'EACCES', 'EBUSY']) test(`retries transient Windows ${code} without deleting the old checkpoint or rewriting the temporary bytes`, async () => {
  const state = fixture({ code });
  await state.writer(state.target, nextText);
  assert.equal(state.attempts(), 3); assert.equal(state.waits.length, 2);
  assert.deepEqual(state.calls.slice(0, 4), ['open', 'write', 'sync', 'close']);
  assert.equal(state.calls.filter(call => call === 'write').length, 1);
  assert.equal(state.files.get(state.target), nextText); assert.equal(state.files.has(state.temporary()), false);
  assert.equal(state.files.get('older-checkpoint.tmp'), 'KEEP PREVIOUS RECOVERY FILE');
});

test('persistent Windows sharing failure is bounded and exposes a complete recoverable temporary file without claiming success', async () => {
  const state = fixture({ failures: Infinity });
  await assert.rejects(state.writer(state.target, nextText), error => {
    assert.ok(error instanceof AtomicWriteError);
    assert.equal(error.code, 'EPERM'); assert.equal(error.temporaryPath, state.temporary());
    assert.equal(error.temporaryComplete, true); assert.equal(error.renameAttempts, 8);
    assert.match(error.message, /完整临时文件已保留/); assert.match(error.message, /没有删除或清空旧文件/);
    assert.doesNotMatch(error.message, /9007199254740993555/);
    return true;
  });
  assert.equal(state.attempts(), 8); assert.equal(state.waits.length, 7);
  assert.ok(state.waits.every(value => value > 0) && state.waits.reduce((sum, value) => sum + value, 0) <= 4000);
  assert.equal(state.files.get(state.target), oldText); assert.equal(state.files.get(state.temporary()), nextText);
  assert.deepEqual(JSON.parse(state.files.get(state.temporary())).queue, []);
  assert.equal(state.files.get('older-checkpoint.tmp'), 'KEEP PREVIOUS RECOVERY FILE');
});

for (const options of [{ platform: 'linux', code: 'EPERM' }, { platform: 'win32', code: 'ENOSPC' }]) test(`does not retry ${options.platform} ${options.code}, while retaining the complete temporary file`, async () => {
  const state = fixture({ ...options, failures: Infinity });
  await assert.rejects(state.writer(state.target, nextText), { code: options.code, temporaryComplete: true, renameAttempts: 1 });
  assert.equal(state.waits.length, 0); assert.equal(state.files.get(state.target), oldText); assert.equal(state.files.get(state.temporary()), nextText);
});

for (const failAt of ['write', 'sync']) test(`a ${failAt} failure preserves the old file and never labels the temporary file as complete`, async () => {
  const state = fixture({ failAt, code: 'ENOSPC' });
  await assert.rejects(state.writer(state.target, nextText), error => {
    assert.equal(error.temporaryComplete, false); assert.equal(error.renameAttempts, 0);
    assert.match(error.message, /完整性尚未确认/); return true;
  });
  assert.equal(state.files.get(state.target), oldText); assert.equal(state.files.has(state.temporary()), true);
  assert.equal(state.calls.at(-1), 'close'); assert.equal(state.waits.length, 0);
});

test('failure to create the unique temporary file cannot remove another recovery file', async () => {
  const state = fixture({ failAt: 'open', code: 'EACCES' });
  await assert.rejects(state.writer(state.target, nextText), error => error.code === 'EACCES' && !(error instanceof AtomicWriteError));
  assert.equal(state.files.size, 2); assert.equal(state.files.get(state.target), oldText);
});
