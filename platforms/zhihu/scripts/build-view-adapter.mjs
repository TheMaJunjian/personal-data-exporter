import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../', import.meta.url));
const snapshotPath = resolve(root, 'adapters/gonglun/view-adapter.snapshot.mjs');
const manifestPath = resolve(root, 'adapters/gonglun/manifest.json');
const outputPath = resolve(root, 'lib/gonglun-view-adapter.mjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const { values } = parseArgs({ options: { 'gonglun-source': { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
if (values.help) {
  console.log('独立重建：npm run build:adapter\n更新快照：npm run build:adapter -- --gonglun-source <公论源码根目录>\n默认从仓库内固定快照重建，不需要公论源码或网络。更新需指定源码目录已安装 esbuild 开发依赖。');
} else {
  let source;
  if (values['gonglun-source']) {
    const sourceRoot = resolve(values['gonglun-source']);
    const files = ['frontend/src/utils/zhihuArchive.ts', 'frontend/src/utils/zhihuGonglunExport.ts'];
    for (const file of files) await readFile(resolve(sourceRoot, file));
    let build;
    try { ({ build } = createRequire(resolve(sourceRoot, 'package.json'))('esbuild')); }
    catch { throw new Error('指定的公论源码目录没有已安装的 esbuild；请先在该目录安装开发依赖。'); }
    const compiled = await build({
      stdin: { contents: `export { prepareZhihuForViewing } from './frontend/src/utils/zhihuArchive.ts';\nexport { serializeGonglunZhihuViewingData as serializeZhihuViewingData } from './frontend/src/utils/zhihuGonglunExport.ts';`,
        resolveDir: sourceRoot, sourcefile: 'gonglun-view-adapter-entry.ts', loader: 'ts' },
      bundle: true, write: false, metafile: true, absWorkingDir: sourceRoot, format: 'esm', platform: 'neutral', target: 'es2022', treeShaking: true,
      banner: { js: '// Generated Gonglun viewer adapter; source and compatibility metadata: adapters/gonglun/manifest.json.' },
    });
    source = Buffer.from(compiled.outputFiles[0].contents);
    await validate(source);
    const inputs = [];
    for (const file of Object.keys(compiled.metafile.inputs).filter(file => !file.startsWith('<') && !file.endsWith('gonglun-view-adapter-entry.ts')).sort()) {
      const absolute = resolve(sourceRoot, file), path = relative(sourceRoot, absolute).split(sep).join('/');
      if (path.startsWith('../')) throw new Error('公论构建引用了指定源码目录之外的文件；未更新快照。');
      inputs.push({ path, sha256: hash(await readFile(absolute)) });
    }
    const manifest = { format: 'personal-data-exporter-gonglun-adapter', version: 1, snapshotSha256: hash(source),
      sourceProject: 'Gonglun', sourceRevision: null, sourceState: 'explicit-source-build', sourceInputs: inputs,
      build: { esbuild: createRequire(resolve(sourceRoot, 'package.json'))('esbuild/package.json').version, platform: 'neutral', target: 'es2022', format: 'esm' },
      exports: ['prepareZhihuForViewing', 'serializeZhihuViewingData'], outputFormat: 'gonglun-view-3', outputFormatVersion: 5,
      notice: '该快照由显式指定源码构建；sourceInputs 是实际输入指纹，不把未提交源码冒充某个发布版本。' };
    await mkdir(dirname(snapshotPath), { recursive: true });
    await writeFile(snapshotPath, source);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  } else {
    source = await readFile(snapshotPath);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.format !== 'personal-data-exporter-gonglun-adapter' || manifest.version !== 1 || manifest.snapshotSha256 !== hash(source)) {
      throw new Error('适配器快照或指纹不匹配；未覆盖运行文件。请核对仓库文件或显式从公论源码重建。');
    }
    await validate(source);
  }
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, source);
  console.log(`公论适配器已${values['gonglun-source'] ? '更新快照并' : '从固定快照'}重建；SHA-256 ${hash(source)}`);
}

async function validate(source) {
  // Importing a data URL proves there are no runtime relative/package imports.
  const adapter = await import(`data:text/javascript;base64,${source.toString('base64')}`);
  if (typeof adapter.prepareZhihuForViewing !== 'function' || typeof adapter.serializeZhihuViewingData !== 'function') throw new Error('适配器缺少约定接口。');
  const raw = { format: 'gonglun-zhihu-archive', version: 1, owner: null, items: [], comments: [] };
  const data = adapter.prepareZhihuForViewing(raw);
  const native = JSON.parse(adapter.serializeZhihuViewingData(data));
  if (native.format !== 'gonglun-view-3' || native.formatVersion !== 5 || native.messages.length || native.zhihu.archive.items.length) throw new Error('适配器格式验证失败。');
}
