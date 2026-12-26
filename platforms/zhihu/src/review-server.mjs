import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readJSON, writeJSON, lockDirectory } from './storage.mjs';
import { readCheckpoint } from './checkpoint-store.mjs';
import { createOverrides, getRelations, applyRelation, resetRelation, applyRelationBatch, undoRelationBatch, materializeRelations } from './relations.mjs';

const staticFiles = new Map([
  ['/', ['../review.html', 'text/html; charset=utf-8']],
  ['/review.css', ['../review.css', 'text/css; charset=utf-8']],
  ['/review.mjs', ['../review.mjs', 'text/javascript; charset=utf-8']],
]);

async function loadArchive(directory) {
  const checkpoint = await readCheckpoint(join(directory, 'checkpoint.json'), null);
  const archive = checkpoint?.archive || await readJSON(join(directory, 'archive.json'), null);
  if (archive?.format !== 'gonglun-zhihu-archive' || !Array.isArray(archive.items) || !Array.isArray(archive.comments)) {
    throw new Error('此目录没有可整理的知乎档案，请先采集至少一篇作品及评论');
  }
  return archive;
}

async function readBody(request, maximumBytes = 16384) {
  if (!(request.headers['content-type'] || '').startsWith('application/json')) throw new Error('请提交 JSON 格式');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximumBytes) throw new Error('调整数据过大，请减少本次选择的评论或说明文字');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('调整数据无法解析'); }
}

/** Local-only editor. Original source records are never modified. */
export async function startReviewServer({ directory, port = 7431 } = {}) {
  directory = resolve(directory);
  await loadArchive(directory);
  const release = await lockDirectory(directory, 'review.lock');
  const csrfToken = randomBytes(32).toString('hex');
  const overridesPath = join(directory, 'overrides.json');
  let origin;
  let mutations = Promise.resolve();
  const serial = operation => {
    const next = mutations.then(operation);
    mutations = next.catch(() => {});
    return next;
  };
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const json = (status, body, pretty = false) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(pretty ? `${JSON.stringify(body, null, 2)}\n` : JSON.stringify(body));
    };
    try {
      if (`http://${request.headers.host}` !== origin || (request.headers.origin && request.headers.origin !== origin)) return json(403, { error: '仅允许本机整理页面访问' });
      const path = new URL(request.url, origin).pathname;
      if (request.method === 'GET' && staticFiles.has(path)) {
        const [file, type] = staticFiles.get(path);
        const body = await readFile(new URL(file, import.meta.url));
        response.writeHead(200, { 'Content-Type': type });
        return response.end(body);
      }
      if (request.method === 'GET' && path.startsWith('/api/')) {
        const archive = await loadArchive(directory);
        const overrides = await readJSON(overridesPath, createOverrides());
        if (path === '/api/archive') return json(200, archive);
        if (path === '/api/overrides') return json(200, overrides);
        if (path === '/api/relations') return json(200, { relations: getRelations(archive, overrides), csrfToken });
        if (path === '/api/export') {
          response.setHeader('Content-Disposition', 'attachment; filename="zhihu-reviewed.json"');
          return json(200, materializeRelations(archive, overrides), true);
        }
      }
      const singleRelation = ['POST', 'DELETE'].includes(request.method) && path === '/api/relations';
      const batchRelation = request.method === 'POST' && ['/api/relations/batch', '/api/relations/undo-batch'].includes(path);
      if (singleRelation || batchRelation) {
        if (request.headers.origin !== origin || request.headers['x-review-token'] !== csrfToken) return json(403, { error: '请重新打开本机整理页面后再保存' });
        const input = await readBody(request, batchRelation ? 262144 : 16384);
        return await serial(async () => {
          const archive = await loadArchive(directory);
          const previous = await readJSON(overridesPath, createOverrides());
          const next = path === '/api/relations/batch' ? applyRelationBatch(archive, previous, input)
            : path === '/api/relations/undo-batch' ? undoRelationBatch(archive, previous, input)
              : request.method === 'POST' ? applyRelation(archive, previous, input) : resetRelation(archive, previous, input);
          const materialized = materializeRelations(archive, next);
          await writeJSON(overridesPath, next);
          let warning;
          try { await writeJSON(join(directory, 'reviewed.json'), materialized); }
          catch { warning = '关系调整已保存，但整理结果文件暂时无法写入；可用“下载整理结果”取得最新版本'; }
          const changed = next.revisions.length > previous.revisions.length;
          return json(200, {
            relations: getRelations(archive, next), csrfToken,
            ...(batchRelation ? { batchId: changed ? next.revisions.at(-1)?.batchId || null : null } : {}),
            ...(batchRelation && !changed ? { message: '没有需要更改的回复关系' } : {}),
            ...(warning ? { warning } : {}),
          });
        });
      }
      return json(404, { error: '未找到此页面' });
    } catch (error) {
      // Validation errors are local fixed messages. Filesystem errors must not
      // reveal file contents or paths outside the chosen export directory.
      return json(400, { error: error.code ? '本地档案读写失败，请确认目录可用' : error.message });
    }
  });
  try {
    await new Promise((accept, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', accept);
    });
  } catch (error) { await release(); throw error; }
  origin = `http://127.0.0.1:${server.address().port}`;
  let closed = false;
  return {
    url: origin,
    async close() {
      if (closed) return;
      closed = true;
      await mutations;
      await new Promise((accept, reject) => {
        server.close(error => error ? reject(error) : accept());
        server.closeIdleConnections();
      });
      await release();
    },
  };
}
