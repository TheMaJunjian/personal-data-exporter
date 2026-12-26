#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve, dirname, join, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, realpath } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { normalizeMember } from './api.mjs';
import { createCrawlState, crawl, pendingQuestionBackfill } from './crawler.mjs';
import { summarizeArchive } from './archive.mjs';
import { buildMissingContentReport } from './missing-content.mjs';
import { createApiTransport } from './transport.mjs';
import { readJSON, writeJSON, writeAtomic, lockDirectory } from './storage.mjs';
import { readCheckpoint, openCheckpointStore } from './checkpoint-store.mjs';
import { loadViewAdapter, prepareCrawlView, writeCrawlExports, serializeCrawlView } from './crawl-export.mjs';
import { compactZhihuView, isCompactZhihuView } from './gonglun-compact.mjs';
import { createHttpSession, isZhihuCookieDomain } from './http-session.mjs';
import { createQuestionBrowserReader } from './question-browser.mjs';
import { adoptBrowserSession } from './browser-session.mjs';
import { browserChannel, browserProfilePath, defaultOutputPath, loginOutputScope, saveRefreshedSession } from './session-management.mjs';

const dataRoot = fileURLToPath(new URL('../data/', import.meta.url));
const help = `知乎账号本地导出（Node 24+）

  npm run login
  npm run crawl
  npm run crawl -- --update
  npm run collections
  npm run activities
  npm run status
  npm run report
  npm run export -- --out <导出目录> [--input <已整理的文件>]
  npm run review

login 仅打开独立浏览器供本人登录；crawl 使用 HTTP 接口自动采集，不操作阅读界面。
review 打开本地整理服务，可以人工指定回复对象并撤销；原始档案保持不变。
report 离线生成 missing-content.json；export 离线生成公论 gonglun.json 和缺失清单，均不需要登录。
collections 导出本人的收藏夹及其中原文；activities 导出本人可见动态及关联原文，保留原作者和原始动作，不表示全部赞同历史。
参数：
  --account <标识或个人主页URL>   默认使用已登录账号；显式指定必须与登录账号一致
  --url <作品URL>                只测试这篇回答、文章或想法及全部评论
  --types answer,article,pin     首次导出的作品类型（默认全部）
  --max-requests <正整数>         本轮采集请求上限（另有登录验证），达到后保存并暂停
  --interval <毫秒>              请求间隔，最低1000，默认2000
  --out <目录>                   导出目录，默认按登录账号分别保存；旧任务沿用原目录
  --input <文件>                 export 读取此文件，保留原资料和本地调整；不覆写输入文件
  --session <文件>               本地登录文件，默认本程序 data/auth/session.json
  --browser chrome|msedge        登录及问题网页读取使用的浏览器，默认chrome
  --question-source api|page|browser 问题描述来源；默认api，403后单次读取网页
  --reuse-login                  仅验证独立浏览器里已完成的登录，不重复打开登录步骤
  --switch-account              login 使用新的专用登录窗口切换账号，保留原账号导出资料
  --refresh                     重新遍历已完成的账号，保留旧内容版本
  --update                      增量更新；首次先采集，未完成时继续断点，已结束时重新检查列表
  --scope own|collections|activities status/report/export/review 的默认资料目录，默认own
  --all-scopes                  status 同时查看本人、收藏和动态的进度
  --no-comments                 收藏/动态只采集原文和动作，本轮不获取评论
  --retry-missing               仅重试已记录的缺失问题资料，不重抓作品或评论；与 --refresh 互斥
  --port <端口>                  整理页面端口，默认7431

采集完成或暂停都会生成 gonglun.json，直接在公论“阅览”中打开即可。
采集目录还包含 archive.json、archive.md、checkpoint.json、missing-content.json。登录文件不在导出目录内。
`;

function accountToken(value) {
  if (!value) return null;
  if (typeof value !== 'string') throw new Error('个人主页标识无效');
  if (value.startsWith('https://')) {
    const url = new URL(value);
    if (url.origin !== 'https://www.zhihu.com') throw new Error('请输入知乎个人主页地址');
    value = /^\/people\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  }
  if (!value || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error('个人主页标识无效');
  return value;
}
function sourceTarget(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { throw new Error('--url 需要完整的知乎作品链接'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('--url 需要 HTTPS 知乎作品链接');
  let match;
  if (url.hostname === 'www.zhihu.com') {
    if ((match = /^\/(?:question\/\d+\/)?answer\/(\d+)\/?$/.exec(url.pathname))) return { type: 'answer', id: match[1] };
    if ((match = /^\/pin\/(\d+)\/?$/.exec(url.pathname))) return { type: 'pin', id: match[1] };
  }
  if (url.hostname === 'zhuanlan.zhihu.com' && (match = /^\/p\/(\d+)\/?$/.exec(url.pathname))) return { type: 'article', id: match[1] };
  throw new Error('--url 只接受知乎回答、文章或想法的详情链接');
}
function positiveInteger(value, label, minimum = 1) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new Error(`${label}应为不小于${minimum}的整数`);
  return parsed;
}
function sessionState(value) {
  if (value?.format !== 'gonglun-zhihu-session' || !Array.isArray(value?.storageState?.cookies)) throw new Error('登录文件格式不正确，请重新运行 login');
  return {
    cookies: value.storageState.cookies.filter(cookie => isZhihuCookieDomain(cookie?.domain)),
    origins: [],
  };
}
async function readSession(path) {
  try { return await readJSON(path, null); }
  catch { throw new Error('本地登录文件无法读取，请重新运行 login；登录内容不会输出到终端'); }
}
async function loadPlaywright() {
  try { return await import('playwright-core'); }
  catch { throw new Error('请先在 platforms/zhihu 目录运行 npm ci 安装导出工具依赖'); }
}

async function physicalPath(path) {
  try { return await realpath(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await physicalPath(parent), relative(parent, path));
  }
}
function within(parent, child) {
  const part = relative(parent, child);
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
}

async function login(values, sessionPath) {
  if (values['switch-account'] && values['reuse-login']) throw new Error('切换账号时需要本人登录，不能同时使用 --reuse-login');
  let previous;
  try { previous = await readSession(sessionPath); }
  catch {
    console.log('原登录文件无法读取，请重新登录；成功验证前不会覆盖原文件。');
    previous = null;
  }
  const channel = browserChannel(previous, values.browser);
  const { chromium } = await loadPlaywright();
  // This profile belongs only to this exporter. Never read the user's existing
  // browser cookie database or send session material to the Gonglun server.
  const profilePath = browserProfilePath(sessionPath, channel, previous, !!values['switch-account']);
  await mkdir(profilePath, { recursive: true });
  const release = await lockDirectory(dirname(sessionPath));
  let context;
  let httpSession;
  let prompt;
  try {
    context = await chromium.launchPersistentContext(profilePath, { channel, headless: !!values['reuse-login'] });
    const page = context.pages()[0] || await context.newPage();
    if (!values['reuse-login']) {
      await page.goto('https://www.zhihu.com/signin', { waitUntil: 'domcontentloaded', timeout: 60000 });
      prompt = createInterface({ input: process.stdin, output: process.stdout });
      await prompt.question('请在打开的知乎窗口完成登录或验证，再回到这里按回车。密码和验证码只在知乎页面填写。\n');
    }
    const userAgent = await page.evaluate(() => navigator.userAgent);
    httpSession = createHttpSession({ storageState: await context.storageState(), userAgent });
    const transport = createApiTransport({ requestContext: httpSession });
    const owner = normalizeMember(await transport.request('https://www.zhihu.com/api/v4/me'));
    if (!owner.id || !owner.token) throw new Error('未能确认登录账号，请完成登录后重试');
    const stored = await httpSession.storageState();
    const legacy = await readJSON(join(dataRoot, 'crawl', 'checkpoint.json'), null).catch(() => null);
    const value = {
      format: 'gonglun-zhihu-session', version: 1, updatedAt: new Date().toISOString(),
      owner, userAgent, browserChannel: channel, profileDirectory: profilePath.slice(dirname(sessionPath).length + 1),
      outputScope: loginOutputScope(previous, owner.id, legacy?.archive?.owner?.id),
      storageState: { cookies: stored.cookies.filter(cookie => isZhihuCookieDomain(cookie.domain)), origins: [] },
    };
    await writeJSON(sessionPath, value);
    console.log(`已保存 ${owner.name || owner.token} 的本地登录状态，可以运行 crawl。`);
    console.log(`此账号默认导出目录：${defaultOutputPath(dataRoot, value)}`);
  } finally {
    prompt?.close();
    await httpSession?.dispose().catch(() => {});
    await context?.close().catch(() => {});
    await release();
  }
}

function showStatus(state) {
  if (!state) { console.log('此目录尚无采集记录。'); return; }
  const summary = state.archive ? summarizeArchive(state.archive) : null;
  const labels = { ready: '准备采集', running: '采集中', paused: '已暂停', complete: '队列已结束' };
  console.log(`状态：${labels[state.status] || state.status}；待处理请求：${state.queue?.length ?? 0}`);
  if (state.pauseReason === 'request-budget') console.log('本轮请求额度已用完，采集尚未结束；再次运行同一采集操作会从断点继续。');
  if (state.sync?.mode === 'incremental') console.log(`增量更新：新增讨论 ${state.sync.newThreadIds?.length || 0}；重新采集 ${state.sync.refreshedThreadIds?.length || 0}；复用历史评论 ${state.sync.reusedThreadIds?.length || 0}。复用的评论未重新逐条核验。`);
  if (state.format === 'gonglun-zhihu-activity-crawl') {
    console.log(`资料范围：${state.scope === 'collections' ? '本人收藏夹' : '本人可见动态'}；来源事件 ${state.events?.length || 0}；收藏夹 ${state.folders?.length || 0}。`);
    if (state.scope === 'activities') console.log('动态分页结束仅表示本次可见记录已读完，不代表全部历史赞同，也不推断撤赞或取消收藏。');
  }
  if (state.result) console.log(`完整性：${state.result === 'complete' ? state.sync?.mode === 'incremental' ? '本轮增量条件已通过检查' : '本轮范围已通过检查' : '存在缺失或待确认内容，请查看档案说明'}`);
  if (summary) {
    console.log(`已保存作品：${summary.items}；评论：${summary.comments}；正文历史版本：${summary.itemVersions}`);
    console.log(`待核对问题标题：${summary.unknownQuestionTitles}；问题描述：${summary.partialQuestionDescriptions + summary.unknownQuestionDescriptions}；未取得关联问题编号：${summary.missingQuestionReferences}`);
    console.log(`待核对作品正文：${summary.partialBodies + summary.unknownBodies}；评论正文：${summary.partialCommentBodies + summary.unknownCommentBodies}；评论区：${summary.partialCommentThreads + summary.unknownCommentThreads}`);
    console.log(`未确定回复目标：${summary.unresolvedReplies}；记录问题：${summary.issues}；逐条清单可用 report 离线生成。`);
  }
  if (state.lastError) console.log(`暂停原因：${typeof state.lastError === 'string' ? state.lastError : state.lastError.message || state.lastError.code || '请查看 checkpoint.json'}`);
}

async function runCrawl(values, outputPath, sessionPath) {
  const checkpointPath = join(outputPath, 'checkpoint.json');
  const release = await lockDirectory(outputPath);
  let context;
  let questionBrowser;
  let savedState = null;
  let recoveredArchive = null;
  let canExportSaved = false;
  let attemptedExport = false;
  const exportSaved = async archive => { attemptedExport = true; return writeCrawlExports(outputPath, archive); };
  const controller = new AbortController();
  const abort = () => { if (controller.signal.aborted) return; controller.abort(); void context?.dispose().catch(() => {}); console.log('正在保存进度并退出…'); };
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  try {
    let state = await readJSON(checkpointPath, null);
    if (state && state.format !== 'gonglun-zhihu-crawl') throw new Error('此目录不是本人作品采集，请使用对应的 collections 或 activities 操作，或选择其他目录。');
    savedState = state;
    const maxRequests = values['max-requests'] !== undefined ? positiveInteger(values['max-requests'], '请求上限') : Infinity;
    const delayMs = values.interval !== undefined ? positiveInteger(values.interval, '间隔', 1000) : 2000;
    if ([values.refresh, values.update, values['retry-missing']].filter(Boolean).length > 1) throw new Error('--refresh、--update 与 --retry-missing 不能同时使用。');
    if (values.update && (values.url || state?.targets?.length)) throw new Error('增量更新用于本人作品列表，不与指定作品 --url 同时使用。');
    if (values['retry-missing'] && !state) throw new Error('缺少可补采的检查点，请先运行 crawl。');
    const requestedToken = accountToken(values.account);
    let token = requestedToken || state?.token;
    const explicitTarget = sourceTarget(values.url);
    const targets = explicitTarget ? [explicitTarget] : state?.targets || null;
    const types = values.types !== undefined ? values.types.split(',') : explicitTarget ? [explicitTarget.type] : state?.types || ['answer', 'article', 'pin'];
    if (!types.length || types.some(type => !['answer', 'article', 'pin'].includes(type))) throw new Error('--types 只能包含 answer,article,pin');
    if (state && (state.token !== token || [...state.types].sort().join() !== [...new Set(types)].sort().join())) {
      throw new Error('现有导出目录的账号或作品类型不同，请使用另一个 --out 目录');
    }
    if (state && JSON.stringify(state.targets || null) !== JSON.stringify(targets)) throw new Error('此目录的作品范围不同，请使用另一个 --out 目录');
    if (targets && targets.some(target => !types.includes(target.type))) throw new Error('--types 必须包含所选作品类型');
    if (values.refresh && state?.status !== 'complete') throw new Error('请先完成现有任务，再用 --refresh 复查；或选择新的 --out 目录');
    canExportSaved = true;
    if (state?.status === 'complete' && !values.refresh && !values.update && !values['retry-missing'] && !pendingQuestionBackfill(state)) {
      if (!state.archive) throw new Error('已完成检查点缺少原始资料，未生成阅览文件；请核对导出目录。');
      await exportSaved(state.archive);
      showStatus(state); console.log('已生成 gonglun.json，可直接阅览；增量检查请添加 --update，逐条复查请添加 --refresh。');
      if (state.result === 'partial') process.exitCode = 2;
      return;
    }
    if (!state) {
      recoveredArchive = await readJSON(join(outputPath, 'archive.json'), null);
      if (!recoveredArchive) {
        const document = await readJSON(join(outputPath, 'reviewed.json'), null) || await readJSON(join(outputPath, 'gonglun.json'), null);
        if (isCompactZhihuView(document)) throw new Error('精简阅览文件不含采集检查点，请保留 checkpoint.json 或 archive.json 以继续采集。');
        if (document) recoveredArchive = (await loadViewAdapter()).prepareZhihuForViewing(document).zhihu.archive;
      }
      if (recoveredArchive) {
        (await loadViewAdapter()).prepareZhihuForViewing(recoveredArchive);
        console.log('未找到检查点，将保留已有原始资料和历史版本，重新枚举采集范围；不推定旧队列已完成。');
      }
    }
    const session = await readSession(sessionPath);
    if (!session) throw new Error('需要先运行 login 登录本人知乎账号；登录信息只保存在本机');
    token ||= accountToken(session.owner?.token || session.owner?.url || session.owner?.id);
    if (!token) throw new Error('已保存登录缺少账号标识，请重新运行 login 或提供 --account。');
    context = createHttpSession({ storageState: sessionState(session), userAgent: session.userAgent });
    const questionSource = values['question-source'] ?? state?.questionSource ?? 'api';
    if (!['api', 'page', 'browser'].includes(questionSource)) throw new Error('--question-source 只能为 api、page 或 browser');
    let verifiedOwner = null;
    if (questionSource === 'browser' || state?.queue?.some(task => task.kind === 'question-browser')) {
      const channel = browserChannel(session, values.browser);
      questionBrowser = createQuestionBrowserReader({ profilePath: browserProfilePath(sessionPath, channel, session), channel,
        userAgent: session.userAgent, signal: controller.signal,
        getVerifiedStorageState: () => {
          if (!verifiedOwner) throw new Error('尚未确认当前登录账号，不能读取问题网页');
          return context.storageState();
        },
        onStorageState: storageState => adoptBrowserSession({ storageState, currentContext: context, expectedOwner: verifiedOwner,
          userAgent: session.userAgent, signal: controller.signal, delayMs }),
      });
    }
    const transport = createApiTransport({ requestContext: context, questionBrowser, delayMs, signal: controller.signal });
    const me = normalizeMember(await transport.request('https://www.zhihu.com/api/v4/me'));
    const previousArchive = state?.archive || recoveredArchive;
    if (!me.id || (me.token !== token && me.id !== token) || (previousArchive?.owner?.id && previousArchive.owner.id !== me.id)
      || (!previousArchive?.owner?.id && previousArchive?.owner?.url && previousArchive.owner.url !== me.url)) {
      throw new Error('目标主页与当前登录账号不一致；此工具只导出登录者本人的作品及对应评论');
    }
    verifiedOwner = me;
    console.log(`当前知乎账号：${me.name || me.token}；导出目录：${outputPath}`);
    console.log('采集中按 Ctrl+C 一次可保存并暂停；再次运行同一操作可继续。');
    if (values.update && state?.status === 'complete') state = createCrawlState({ token, types, archive: previousArchive, questionSource, incrementalFrom: state });
    else if (!state || values.refresh) state = createCrawlState({ token, types, targets, archive: previousArchive, questionSource });
    if (values['retry-missing']) {
      const { retryQuestionBackfill } = await import('./crawler.mjs');
      state = retryQuestionBackfill(state, { questionSource: values['question-source'] });
    }
    const save = async next => { await writeJSON(checkpointPath, next); savedState = structuredClone(next); };
    await save(state);
    let lastReport = 0;
    const result = await crawl(state, {
      transport, onCheckpoint: save, signal: controller.signal, questionSource: values['question-source'],
      maxRequests,
      onProgress: progress => {
        if (Date.now() - lastReport < 10000) return;
        lastReport = Date.now();
        console.log(`正在采集：已保存 ${progress.items} 篇／条作品、${progress.comments} 条评论，待处理 ${progress.pending} 个分页任务。`);
      },
    });
    if (result.archive) await exportSaved(result.archive);
    if (!controller.signal.aborted) {
      const refreshed = await context.storageState();
      const saved = await saveRefreshedSession(sessionPath, session, { ...session, owner: me, updatedAt: new Date().toISOString(), storageState: { cookies: refreshed.cookies, origins: [] } });
      if (!saved) console.log('登录状态正在更新或已切换，本次不会覆盖新的登录；导出资料已保存。');
    }
    showStatus(result);
    if (result.archive) console.log(`导出已写入：${outputPath}；在公论“阅览”中打开 gonglun.json。`);
    else console.log('本轮尚未取得原始资料，尚无阅览文件；采集检查点已保存，可再次运行 crawl 续传。');
    if (result.status !== 'complete') process.exitCode = result.lastError ? 2 : 0;
    else if (result.result === 'partial') process.exitCode = 2;
  } catch (error) {
    const savedArchive = savedState?.archive || recoveredArchive;
    if (canExportSaved && savedArchive && !attemptedExport) {
      try {
        await exportSaved(savedArchive);
        console.log(`已保存数据仍可阅览：${join(outputPath, 'gonglun.json')}；已有原始资料与检查点未被清空。`);
      } catch (exportError) {
        console.error(`采集进度保留在 checkpoint.json；阅览文件尚未更新：${exportError.message}`);
      }
    }
    throw error;
  } finally {
    await questionBrowser?.dispose().catch(() => {});
    await context?.dispose().catch(() => {});
    await release();
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
  }
}

async function report(directory) {
  const release = await lockDirectory(directory);
  try {
    const checkpoint = await readCheckpoint(join(directory, 'checkpoint.json'), null);
    const archive = checkpoint?.archive || await readJSON(join(directory, 'archive.json'), null);
    if (!archive) throw new Error('此目录没有可生成缺失清单的原始归档。');
    const value = buildMissingContentReport(archive);
    await writeJSON(join(directory, 'missing-content.json'), value);
    console.log(`缺失清单已写入：${join(directory, 'missing-content.json')}；${value.counts.entries} 条待核对记录，${value.counts.partialFields} 个不完整字段，${value.counts.unknownFields} 个未确认字段。`);
  } finally { await release(); }
}

async function runActivity(values, outputPath, sessionPath, scope) {
  if (values.refresh || values['retry-missing'] || values.url || values.types || values['question-source']) {
    throw new Error('收藏和动态使用独立采集范围；更新用 --update，不与本人作品的 --refresh、--retry-missing、--url、--types 或 --question-source 混用。');
  }
  const { createActivityCrawlState, crawlActivity } = await import('./activity-crawler.mjs');
  const checkpointPath = join(outputPath, 'checkpoint.json'), release = await lockDirectory(outputPath);
  const controller = new AbortController();
  let context, savedState, checkpointStore, attemptedExport = false, canExportSaved = false;
  const abort = () => { if (controller.signal.aborted) return; controller.abort(); void context?.dispose().catch(() => {}); console.log('正在保存进度并退出…'); };
  const exportSaved = async archive => { attemptedExport = true; return writeCrawlExports(outputPath, archive); };
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  try {
    checkpointStore = await openCheckpointStore(checkpointPath);
    let state = checkpointStore.state;
    if (state && (state.format !== 'gonglun-zhihu-activity-crawl' || state.scope !== scope)) throw new Error('现有目录的采集范围不同，请为本人作品、收藏和动态使用各自的目录。');
    savedState = state;
    const maxRequests = values['max-requests'] !== undefined ? positiveInteger(values['max-requests'], '请求上限') : Infinity;
    const delayMs = values.interval !== undefined ? positiveInteger(values.interval, '间隔', 1000) : 2000;
    const explicitToken = accountToken(values.account);
    if (explicitToken && state?.token && explicitToken !== state.token) throw new Error('现有目录属于另一个账号，请选择其他目录。');
    const includeComments = values['no-comments'] ? false : state?.includeComments ?? true;
    if (state && state.status !== 'complete' && includeComments !== state.includeComments) throw new Error('请先继续当前任务，再改变评论选项；或选择新目录。');
    canExportSaved = true;
    if (state?.status === 'complete' && !values.update) {
      if (!state.archive) throw new Error('已结束的检查点缺少原始资料，未生成阅览文件；请核对导出目录。');
      await exportSaved(state.archive);
      showStatus(state); console.log('已生成 gonglun.json；检查新收藏或新动态请添加 --update。');
      if (state.result === 'partial') process.exitCode = 2;
      return;
    }
    const session = await readSession(sessionPath);
    if (!session) throw new Error('需要先运行 login 登录本人知乎账号；登录信息只保存在本机。');
    const token = explicitToken || state?.token || accountToken(session.owner?.token || session.owner?.id);
    if (!token) throw new Error('登录状态缺少账号标识，请重新登录。');
    context = createHttpSession({ storageState: sessionState(session), userAgent: session.userAgent });
    const transport = createApiTransport({ requestContext: context, delayMs, signal: controller.signal });
    const me = normalizeMember(await transport.request('https://www.zhihu.com/api/v4/me'));
    if (!me.id || ![me.token, me.id].includes(token) || state?.owner?.id && state.owner.id !== me.id
      || state?.archive?.owner?.id && state.archive.owner.id !== me.id) throw new Error('当前登录账号与此目录不一致；只读取本人收藏夹和本人可见动态。');
    console.log(`当前知乎账号：${me.name || me.token}；范围：${scope === 'collections' ? '收藏夹' : '可见动态'}；导出目录：${outputPath}`);
    console.log(`关联作品${includeComments ? '及评论' : '正文'}会保留真实作者；采集中按 Ctrl+C 一次保存并暂停，再次选择同一操作继续。`);
    if (scope === 'activities') console.log('动态记录不是完整赞同清单；原始动作单独保存，不会转成公论赞同或积分。');
    if (!state || values.update && state.status === 'complete') state = createActivityCrawlState({ token, scope, includeComments, ...(state ? { baseline: state } : {}) });
    const save = async next => { await checkpointStore.save(next); savedState = next; };
    await save(state);
    let lastReport = 0;
    const result = await crawlActivity(state, { transport, onCheckpoint: save, signal: controller.signal, maxRequests,
      onProgress: progress => {
        if (controller.signal.aborted || progress.status !== 'running') return;
        if (Date.now() - lastReport < 10000) return; lastReport = Date.now();
        console.log(`正在采集：已保存 ${progress.items} 篇／条作品、${progress.comments} 条评论、${progress.events} 条来源事件，待处理 ${progress.pending} 个任务。`);
      },
    });
    await checkpointStore.save(result, { compact: true });
    savedState = result;
    if (controller.signal.aborted) {
      showStatus(result);
      console.log('进度已保存，采集已暂停；再次选择同一操作即可继续。');
      console.log('阅览文件可稍后选择“离线生成公论阅览文件”更新。');
      return;
    }
    if (result.archive) await exportSaved(result.archive);
    if (!controller.signal.aborted) {
      const refreshed = await context.storageState();
      const saved = await saveRefreshedSession(sessionPath, session, { ...session, owner: me, updatedAt: new Date().toISOString(), storageState: { cookies: refreshed.cookies, origins: [] } });
      if (!saved) console.log('登录状态正在更新或已切换，本次不会覆盖新的登录；导出资料已保存。');
    }
    showStatus(result);
    if (result.archive) console.log(`导出已写入：${join(outputPath, 'gonglun.json')}，可在公论本地阅览。`);
    else console.log('本轮尚未取得来源资料；已保存检查点，之后可继续。');
    if (result.result === 'partial' || result.lastError) process.exitCode = 2;
  } catch (error) {
    savedState = checkpointStore?.state || savedState;
    if (controller.signal.aborted && error.code === 'aborted' && savedState) {
      console.log('采集已停止；已保存的进度可在下次继续。');
      return;
    }
    if (canExportSaved && savedState?.archive && !attemptedExport && !controller.signal.aborted) {
      try { await exportSaved(savedState.archive); console.log(`已保存资料仍可阅览：${join(outputPath, 'gonglun.json')}`); }
      catch (failure) { console.error(`检查点已保留；阅览文件未更新：${failure.message}`); }
    }
    throw error;
  } finally {
    await context?.dispose().catch(() => {});
    await release();
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
  }
}

async function exportGonglun(values, directory) {
  const release = await lockDirectory(directory);
  try {
    let input, currentArchive, existing;
    if (values.input) {
      const inputPath = await physicalPath(resolve(values.input));
      for (const name of ['gonglun.json', 'missing-content.json']) {
        if (relative(inputPath, await physicalPath(join(directory, name))) === '') throw new Error('输入文件与导出文件重合，请使用另一个 --out 目录以保留原文件。');
      }
      input = await readJSON(inputPath);
    } else {
      const storedArchive = await readJSON(join(directory, 'archive.json'), null);
      currentArchive = (await readCheckpoint(join(directory, 'checkpoint.json'), null))?.archive || storedArchive;
      const reviewed = await readJSON(join(directory, 'reviewed.json'), null);
      input = reviewed || currentArchive;
      if (currentArchive) existing = { reviewed, gonglun: await readJSON(join(directory, 'gonglun.json'), null), overrides: await readJSON(join(directory, 'overrides.json'), null), archives: storedArchive ? [storedArchive] : [] };
    }
    if (!input) throw new Error('没有可导出的资料；请提供 --input 文件或包含 reviewed.json、archive.json、checkpoint.json 的目录。');
    if (isCompactZhihuView(input) && !currentArchive) {
      await writeAtomic(join(directory, 'gonglun.json'), `${JSON.stringify(compactZhihuView(input), null, 2)}\n`);
      console.log('精简公论阅览文件已导出；采集完整性需使用原检查点另行核查。');
      return;
    }
    const adapter = await loadViewAdapter();
    const data = currentArchive ? prepareCrawlView(currentArchive, existing, adapter) : adapter.prepareZhihuForViewing(input);
    const content = serializeCrawlView(data);
    const missing = buildMissingContentReport(data.zhihu.archive);
    await writeAtomic(join(directory, 'gonglun.json'), `${content.trimEnd()}\n`);
    await writeJSON(join(directory, 'missing-content.json'), missing);
    console.log(`精简公论阅览文件已写入：${join(directory, 'gonglun.json')}；缺失清单：missing-content.json。检查点可继续用于增量更新，没有发布到服务器。`);
  } finally { await release(); }
}

async function review(values, directory) {
  const { startReviewServer } = await import('./review-server.mjs');
  const port = values.port ? positiveInteger(values.port, '端口') : 7431;
  if (port > 65535) throw new Error('端口不能超过65535');
  const service = await startReviewServer({ directory, port });
  console.log(`请打开 ${service.url} 整理回复关系。调整保存在本地，按 Ctrl+C 关闭。`);
  await new Promise(accept => {
    const stop = () => { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); accept(); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  await service.close();
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      account: { type: 'string' }, url: { type: 'string' }, types: { type: 'string' }, out: { type: 'string' }, input: { type: 'string' }, session: { type: 'string' },
      browser: { type: 'string' }, 'question-source': { type: 'string' }, interval: { type: 'string' }, 'max-requests': { type: 'string' }, port: { type: 'string' },
      refresh: { type: 'boolean' }, update: { type: 'boolean' }, scope: { type: 'string' }, 'all-scopes': { type: 'boolean' }, 'no-comments': { type: 'boolean' },
      'retry-missing': { type: 'boolean' }, 'reuse-login': { type: 'boolean' }, 'switch-account': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (values.help || !command) { console.log(help); return; }
  const activityCommand = ['collections', 'activities'].includes(command);
  const scope = values.scope || (activityCommand ? command : 'own');
  if (!['own', 'collections', 'activities'].includes(scope) || activityCommand && scope !== command) throw new Error('--scope 仅支持 own、collections、activities，采集命令须与范围一致。');
  if (values['all-scopes'] && (command !== 'status' || values.scope)) throw new Error('--all-scopes 仅用于 status，且不与 --scope 混用。');
  if (values.update && !['crawl', 'collections', 'activities'].includes(command)) throw new Error('--update 只用于采集操作。');
  if (values['no-comments'] && !activityCommand) throw new Error('--no-comments 仅用于 collections 或 activities。');
  const sessionPath = resolve(values.session || join(dataRoot, 'auth', 'session.json'));
  const accountOutput = defaultOutputPath(dataRoot, command === 'login' ? null : await readSession(sessionPath));
  const outputPath = resolve(values.out || (scope === 'own' ? accountOutput : join(accountOutput, scope)));
  const [physicalOutput, physicalSession, chromeProfile, edgeProfile] = await Promise.all([
    physicalPath(outputPath), physicalPath(sessionPath),
    physicalPath(join(dirname(sessionPath), 'profile-chrome')), physicalPath(join(dirname(sessionPath), 'profile-msedge')),
  ]);
  if (within(physicalOutput, physicalSession) || [chromeProfile, edgeProfile].some(profile => within(physicalOutput, profile) || within(profile, physicalOutput))) {
    throw new Error('登录文件必须保存在导出目录之外，避免随讨论档案一起分享');
  }
  if (command === 'login') return login(values, sessionPath);
  if (activityCommand) return runActivity(values, outputPath, sessionPath, command);
  if (command === 'crawl' && scope !== 'own') throw new Error('收藏请运行 collections，动态请运行 activities；crawl 只用于本人作品。');
  if (command === 'crawl') return runCrawl(values, outputPath, sessionPath);
  if (command === 'status' && values['all-scopes']) {
    const states = await Promise.all(['own', 'collections', 'activities'].map(value => readCheckpoint(join(value === 'own' ? outputPath : join(outputPath, value), 'checkpoint.json'), null)));
    for (const [index, value] of states.entries()) { console.log(`\n${['本人作品', '收藏夹', '可见动态'][index]}：`); showStatus(value); }
    return;
  }
  if (command === 'status') return showStatus(await readCheckpoint(join(outputPath, 'checkpoint.json'), null));
  if (command === 'report') return report(outputPath);
  if (command === 'export') return exportGonglun(values, outputPath);
  if (command === 'review') return review(values, outputPath);
  throw new Error(`未知操作：${command}，使用 --help 查看用法`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
