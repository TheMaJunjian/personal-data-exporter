import { readdir, readFile, mkdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeAtomic } from '../src/storage.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directories = ['src', 'lib', 'scripts', 'tests', 'adapters'];
const files = ['.gitattributes', '.gitignore', 'package.json', 'package-lock.json', 'README.md', '开始使用.txt', '启动.cmd', 'start.cmd', 'review.html', 'review.css', 'review.mjs'];
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(data) {
  let crc = 0xffffffff;
  for (const value of data) crc = crcTable[(crc ^ value) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export async function distributionEntries(directory = root) {
  const paths = [...files];
  const visit = async relative => {
    for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
      const next = `${relative}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error(`打包目录不能包含链接：${next}`);
      if (entry.isDirectory()) await visit(next);
      else if (entry.isFile()) paths.push(next);
    }
  };
  for (const path of directories) await visit(path);
  return Promise.all(paths.sort().map(async name => {
    let data = await readFile(join(directory, name));
    if (name.endsWith('.cmd')) {
      if ([...data].some(value => value > 127)) throw new Error(`启动脚本必须使用纯 ASCII：${name}`);
      data = Buffer.from(data.toString('ascii').replace(/\r?\n/g, '\r\n'), 'ascii');
    }
    return { name, data };
  }));
}

/** Store-only ZIP uses UTF-8 names and fixed metadata; no extra build dependency. */
export function createDistributionZip(entries) {
  if (entries.length > 65535) throw new Error('发布文件数量超出 ZIP 限制');
  const local = [], central = []; let offset = 0;
  for (const { name, data } of entries) {
    if (/^(?:data|node_modules|dist)\//i.test(name) || name.includes('..') || name.startsWith('/') || name.includes('\\')) throw new Error(`禁止打包此路径：${name}`);
    const filename = Buffer.from(name, 'utf8'), crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6);
    head.writeUInt16LE(0x2821, 12); head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(filename.length, 26);
    local.push(head, filename, data);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50); index.writeUInt16LE(20, 4); index.writeUInt16LE(20, 6); index.writeUInt16LE(0x800, 8);
    index.writeUInt16LE(0x2821, 14); index.writeUInt32LE(crc, 16); index.writeUInt32LE(data.length, 20); index.writeUInt32LE(data.length, 24);
    index.writeUInt16LE(filename.length, 28); index.writeUInt32LE(offset, 42);
    central.push(index, filename); offset += head.length + filename.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export async function buildDistribution({ directory = root, output = join(root, 'dist', 'zhihu-personal-exporter.zip') } = {}) {
  const entries = await distributionEntries(directory), bytes = createDistributionZip(entries);
  await mkdir(dirname(output), { recursive: true });
  await writeAtomic(output, bytes);
  return { output, files: entries.length, bytes: bytes.length };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  buildDistribution().then(value => console.log(`已生成 ${value.output}（${value.files} 个程序文件；不包含登录状态、采集资料或 node_modules）`))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
