import { open, readFile } from 'node:fs/promises';
import { dirname, extname, basename, resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { lockDirectory, writeAtomic } from '../src/storage.mjs';
import { compactZhihuView as migrateGonglunFile } from '../src/gonglun-compact.mjs';
export { compactZhihuView as migrateGonglunFile } from '../src/gonglun-compact.mjs';

export async function migrateGonglunPath(inputPath, outputPath, { inPlace = false } = {}) {
  const input = resolve(inputPath);
  const output = outputPath ? resolve(outputPath) : inPlace ? input
    : join(dirname(input), `${basename(input, extname(input))}.compact.json`);
  if (inPlace && output !== input || !inPlace && output === input) throw new Error('覆盖原文件必须单独使用 --in-place。');
  const release = inPlace ? await lockDirectory(dirname(input)) : null;
  try {
  const original = await readFile(input, 'utf8'), parsed = JSON.parse(original);
  if (inPlace && parsed.format !== 'gonglun-view-3') throw new Error('原始归档请指定新的输出文件；不能替换采集器使用的原始档案。');
  const data = migrateGonglunFile(parsed), text = `${JSON.stringify(data, null, 2)}\n`;
  if (inPlace) await writeAtomic(output, text);
  else {
    const handle = await open(output, 'wx', 0o600);
    try { await handle.writeFile(text, 'utf8'); await handle.sync(); }
    finally { await handle.close(); }
  }
  return { input, output, beforeBytes: Buffer.byteLength(original), afterBytes: Buffer.byteLength(text), messages: data.messages.length };
  } finally { await release?.(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'in-place': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
    if (values.help || !positionals.length) console.log('用法：npm run migrate:view -- 输入.json [输出.json]\n覆盖导出文件：npm run migrate:view -- gonglun.json --in-place\n删除原始知乎封装、旧整理日志和重复 content；只在本机运行，不登录、不联网。');
    else {
      if (positionals.length > 2 || values['in-place'] && positionals.length !== 1) throw new Error('请指定一个输入文件和可选输出文件，或单独使用 --in-place。');
      const result = await migrateGonglunPath(positionals[0], positionals[1], { inPlace: values['in-place'] === true });
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) { console.error(`转换未完成：${error.message}`); process.exitCode = 1; }
}
