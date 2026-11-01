import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectPublicFiles } from '../scripts/check-public-files.mjs';

test('rejects private paths even when force-added to Git', () => {
  const paths = ['platforms/zhihu/data/auth/session.json', 'data/export/gonglun.json', '.env.production', 'platforms/zhihu/profile-chrome/Default/Cookies', 'backup/session.json', 'sample/checkpoint.json', 'archive.zip', 'node_modules/test/index.js'];
  assert.equal(inspectPublicFiles(paths.map(path => ({ path, data: '{}' }))).length, paths.length);
});

test('rejects renamed source exports, authentication state and credentials without echoing values', () => {
  const secret = ['gh', 'p_', 'A'.repeat(36)].join('');
  const cases = [
    { path: 'renamed.json', data: JSON.stringify({ format: 'gonglun-zhihu-session', storageState: { cookies: [] } }) },
    { path: 'notes.json', data: JSON.stringify({ format: 'gonglun-view-3' }) },
    { path: 'config.mjs', data: `export const token='${secret}';` },
    { path: 'keys.txt', data: ['-----BEGIN ', 'PRIVATE KEY-----'].join('') },
  ];
  const findings = inspectPublicFiles(cases);
  assert.equal(findings.length, cases.length);
  assert.ok(!JSON.stringify(findings).includes(secret));
});

test('allows program manifests, documentation and synthesized test code', () => {
  assert.deepEqual(inspectPublicFiles([
    { path: 'platforms/zhihu/package-lock.json', data: '{"lockfileVersion":3,"packages":{}}' },
    { path: 'platforms/zhihu/src/cli.mjs', data: "const format='gonglun-zhihu-session';" },
    { path: '.env.example', data: 'EXAMPLE=replace-me' },
    { path: 'README.md', data: '# 工具\n登录状态不上传。' },
  ]), []);
});

test('rejects links, path escapes and binary payloads', () => {
  assert.equal(inspectPublicFiles([
    { path: '../private.txt', data: 'x' },
    { path: 'linked', mode: '120000', data: '../../auth' },
    { path: 'sample.bin', data: Buffer.from([0, 1]) },
  ]).length, 3);
});
