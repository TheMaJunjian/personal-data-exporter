import { createInterface } from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
export const menu = [
  ['1', '登录／更新当前登录', ['login']],
  ['2', '切换到另一个知乎账号', ['login', '--switch-account']],
  ['3', '导出全部本人内容／继续上次任务', ['crawl']],
  ['4', '查看各范围采集进度和缺失情况', ['status', '--all-scopes']],
  ['5', '补采已记录的缺失问题资料', ['crawl', '--retry-missing']],
  ['6', '离线生成公论阅览文件', ['export']],
  ['7', '增量更新本人作品／继续增量任务', ['crawl', '--update']],
  ['8', '导出／更新本人收藏夹及收藏内容', ['collections', '--update']],
  ['9', '导出／更新本人可见动态及关联内容', ['activities', '--update']],
];

/** Read display metadata only; never return credentials or raw parse/read errors. */
export async function readSavedAccount(root = packageRoot) {
  try {
    const saved = JSON.parse(await readFile(join(root, 'data', 'auth', 'session.json'), 'utf8'));
    if (saved?.format !== 'gonglun-zhihu-session' || saved.version !== 1 || !saved.owner
      || typeof saved.owner !== 'object' || Array.isArray(saved.owner)) throw new Error('invalid metadata');
    const name = typeof saved.owner.name === 'string' ? saved.owner.name
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    const token = typeof saved.owner.token === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(saved.owner.token) ? saved.owner.token : '';
    if (!name && !token) throw new Error('missing metadata');
    const timestamp = typeof saved.updatedAt === 'string' ? Date.parse(saved.updatedAt) : NaN;
    return { status: 'saved', name: name || null, token: token || null,
      updatedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
      message: `已保存账号：${name || token}${name && token ? `（${token}）` : ''}。导出时会重新验证登录状态。` };
  } catch (error) {
    return error?.code === 'ENOENT'
      ? { status: 'missing', message: '尚未保存登录账号，请先选择 1 登录。' }
      : { status: 'invalid', message: '本地登录信息无法读取或已损坏，请选择 1 重新登录。' };
  }
}

export async function inspectInstallation(root = packageRoot) {
  const required = ['package.json', 'package-lock.json', 'src/cli.mjs', 'lib/gonglun-view-adapter.mjs'];
  for (const name of required) {
    try { await access(join(root, name)); }
    catch { return { ready: false, incomplete: true, message: `程序文件不完整：缺少 ${name}。请完整解压 ZIP 后，从解压目录启动。` }; }
  }
  let manifest;
  try { manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')); }
  catch { return { ready: false, incomplete: true, message: '程序配置文件损坏，请重新完整解压。' }; }
  const missing = [];
  for (const name of Object.keys(manifest.dependencies || {})) {
    try { await access(join(root, 'node_modules', ...name.split('/'), 'package.json')); }
    catch { missing.push(name); }
  }
  return { ready: missing.length === 0, incomplete: false, missing,
    message: missing.length ? '首次使用需要安装程序依赖；需要联网，通常只需安装一次。' : '程序已准备好。' };
}

export function runProcess(executable, args, { root = packageRoot, spawnProcess = spawn } = {}) {
  return new Promise(resolve => {
    let child;
    try { child = spawnProcess(executable, args, { cwd: root, stdio: 'inherit', windowsHide: false }); }
    catch { resolve({ code: 1, message: '无法启动所需程序，请确认 Node.js 和 npm 已安装。' }); return; }
    child.once('error', () => resolve({ code: 1, message: '无法启动所需程序，请确认 Node.js 和 npm 已安装。' }));
    child.once('exit', (code, signal) => {
      const interrupted = ['SIGINT', 'SIGTERM'].includes(signal) || [0xC000013A, -1073741510].includes(code);
      resolve({ code: interrupted ? 130 : code ?? 1, message: interrupted || signal ? '操作已中断。已写入的检查点仍可用于继续任务。' : '' });
    });
  });
}

async function prompt(label) {
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await reader.question(label)).trim(); }
  finally { reader.close(); }
}
async function installDependencies() {
  console.log('\n正在安装依赖，请等待安装结果。不会打开登录网页或开始采集。');
  const result = process.platform === 'win32'
    ? await runProcess(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd ci --no-fund --no-audit'])
    : await runProcess('npm', ['ci', '--no-fund', '--no-audit']);
  if (result.code !== 0) console.error(result.message || `依赖安装失败（退出码 ${result.code}）。请检查网络和上方错误信息，稍后重新打开程序。`);
  return result.code;
}

export async function main(args = process.argv.slice(2)) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('需要 Node.js 24 或更新版本，请安装后重新打开程序。');
  const installation = await inspectInstallation();
  if (args[0] === '--check') { console.log(installation.message); return installation.ready ? 0 : 3; }
  if (installation.incomplete) throw new Error(installation.message);
  if (!installation.ready) {
    console.log(installation.message);
    if (args.length) { console.error('请先双击启动器选择安装，或在此目录运行 npm ci。'); return 3; }
    const answer = await prompt('输入 1 开始安装，或输入 0 退出：');
    if (answer !== '1') return 0;
    if (await installDependencies() !== 0) return 3;
    const checked = await inspectInstallation();
    if (!checked.ready) throw new Error(checked.message);
  }
  if (args.length) return (await runProcess(process.execPath, [join(packageRoot, 'src', 'cli.mjs'), ...args])).code;
  process.title = 'Zhihu Personal Exporter';
  // The CLI handles Ctrl+C by checkpointing. Keep the menu process alive until
  // that child returns; each prompt closes its reader before handing over stdin.
  const keepMenu = () => {};
  process.on('SIGINT', keepMenu);
  try {
    while (true) {
      console.log('\n知乎个人数据导出');
      console.log((await readSavedAccount()).message);
      console.log(`程序目录：${packageRoot}`);
      console.log('导出位置会在每次操作后显示；不会自动发布到公论。');
      for (const [key, label] of menu) console.log(`${key}. ${label}`);
      console.log('0. 退出');
      const selected = await prompt('请选择：');
      if (selected === '0') return 0;
      const action = menu.find(([key]) => key === selected);
      if (!action) { console.log('请输入菜单中的编号。'); continue; }
      let args = action[2];
      if (selected === '6') {
        const source = await prompt('生成哪份文件？1 本人作品，2 收藏夹，3 可见动态，0 返回：');
        if (!['1', '2', '3'].includes(source)) continue;
        args = source === '1' ? action[2] : [...action[2], '--scope', source === '2' ? 'collections' : 'activities'];
      }
      const result = await runProcess(process.execPath, [join(packageRoot, 'src', 'cli.mjs'), ...args]);
      if (result.message) console.log(result.message);
      if (result.code === 2) console.log('本轮已暂停或仍有待确认内容，请查看上方说明；已有资料不会被清空。');
      else if (result.code !== 0 && result.code !== 130) console.log(`操作未完成（退出码 ${result.code}），请查看上方原因。窗口会保持打开。`);
    }
  } finally { process.removeListener('SIGINT', keepMenu); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    console.error(`\n启动未完成：${error.message}\n请保留上方提示，关闭窗口后可重新启动。`);
    process.exitCode = 1;
  });
}
