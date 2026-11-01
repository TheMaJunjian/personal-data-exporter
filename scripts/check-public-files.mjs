import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const forbiddenSegments = /(?:^|\/)(?:data|auth|node_modules|dist|coverage|\.git|profile-(?:chrome|msedge)[^/]*|browser-profile[^/]*)(?:\/|$)/i;
const forbiddenNames = /(?:^|\/)(?:session\.json|storage[-_]?state\.json|checkpoint\.json|archive\.json|archive\.md|gonglun\.json|missing-content\.json|overrides\.json|reviewed\.json|Cookies|Login Data|Web Data|Local State|.*\.(?:sqlite3?|db|pem|key|p12|pfx|zip|dump|log))$/i;
const tokenPattern = new RegExp('(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})');

/** Inspect exactly the staged bytes. Findings name files, never credential values. */
export function inspectPublicFiles(entries) {
  const findings = [];
  for (const { path, mode = '100644', data } of entries) {
    const invalidPath = typeof path !== 'string' || path.startsWith('/') || path.includes('\\')
      || path.split('/').some(segment => !segment || segment === '.' || segment === '..');
    if (invalidPath || forbiddenSegments.test(path) || forbiddenNames.test(path)
      || /(?:^|\/)\.env(?:\..+)?$/i.test(path) && !path.endsWith('.env.example')) {
      findings.push({ path, reason: '禁止发布本地资料、认证文件或生成文件' });
      continue;
    }
    if (!['100644', '100755'].includes(mode)) {
      findings.push({ path, reason: '禁止发布符号链接或子模块' });
      continue;
    }
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (bytes.length > 5 * 1024 * 1024 || bytes.includes(0)) {
      findings.push({ path, reason: '需要人工核对的二进制或大型文件' });
      continue;
    }
    const text = bytes.toString('utf8');
    if (tokenPattern.test(text) || /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/.test(text)) {
      findings.push({ path, reason: '疑似认证令牌或私钥' });
      continue;
    }
    if (path.endsWith('.json')) {
      let value;
      try { value = JSON.parse(text); }
      catch { findings.push({ path, reason: 'JSON 无法解析' }); continue; }
      if (value && typeof value === 'object' && (
        /^gonglun-zhihu-(?:session|archive|crawl|activity-crawl|reviewed|overrides)$/.test(value.format)
        || value.format === 'gonglun-view-3' || Array.isArray(value.cookies) || value.storageState?.cookies
      )) findings.push({ path, reason: '疑似真实登录状态或导出文档' });
    }
  }
  return findings;
}

export function readStagedFiles(root) {
  const run = args => {
    const result = spawnSync('git', args, { cwd: root, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    if (result.status !== 0 || result.error) throw new Error('无法读取 Git 待发布文件清单');
    return result.stdout;
  };
  return run(['ls-files', '--stage', '-z']).toString('utf8').split('\0').filter(Boolean).map(record => {
    const match = /^(\d{6}) ([a-f0-9]{40,64}) ([0-3])\t([\s\S]+)$/.exec(record);
    if (!match || match[3] !== '0') throw new Error('Git 清单包含未解决的冲突');
    return { path: match[4], mode: match[1], data: run(['cat-file', 'blob', match[2]]) };
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const entries = readStagedFiles(root);
    if (!entries.length) throw new Error('Git 清单为空，请先加入准备发布的程序文件');
    const findings = inspectPublicFiles(entries);
    if (findings.length) {
      for (const finding of findings) console.error(`${finding.path}: ${finding.reason}`);
      process.exitCode = 1;
    } else console.log(`已核对 ${entries.length} 个 Git 文件：未发现受禁止的本地资料、认证文件、真实导出文档或常见密钥。`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
