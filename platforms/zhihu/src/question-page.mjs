import { JSDOM } from 'jsdom';
import { normalizeQuestion, parseSourceJSON, questionPageUrl } from './api.mjs';

export class QuestionPageError extends Error {
  constructor(code, message) { super(message); this.name = 'QuestionPageError'; this.code = code; }
}

function recordFor(state, id) {
  // These are explicit question stores, not arbitrary matching text elsewhere on
  // the page (which can include answers, recommendations or meta summaries).
  const roots = [state?.initialState, state, state?.props?.pageProps?.initialState, state?.props?.pageProps];
  let fallback = null;
  for (const root of roots) {
    const records = [root?.entities?.questions?.[id], root?.questions?.[id], root?.question];
    for (const value of records) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const knownId = value.id ?? (value === root?.question ? null : id);
      if (String(knownId) !== id || value.type && value.type !== 'question') continue;
      const record = { ...value, id };
      if (typeof record.detail === 'string') return record;
      fallback ||= record;
    }
  }
  return fallback;
}

/** Pure, inert HTML parsing: no scripts, resource loading, or browser execution. */
export function parseQuestionPage(html, { id, url = questionPageUrl(id), sourceKind = 'question-html' } = {}) {
  if (url !== questionPageUrl(id)) throw new QuestionPageError('question-url-mismatch', '问题网页地址与请求编号不一致');
  if (typeof html !== 'string' || html.length > 25_000_000) throw new QuestionPageError('invalid-question-html', '问题网页为空或超出单页解析大小限制');
  const dom = new JSDOM(html, { url });
  try {
    const doc = dom.window.document;
    if (/安全验证|访问异常|验证中心|验证码|Just a moment|Access Denied|Attention Required/i.test(doc.title)
      || doc.querySelector('form[action*="unhuman"],iframe[src*="captcha"],#captcha,.Unhuman')) {
      throw new QuestionPageError('question-page-challenge', '问题网页要求人工验证，已暂停；未执行验证或尝试绕过');
    }
    const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href');
    if (canonical) {
      let actual;
      try { actual = new URL(canonical, url); } catch { /* Invalid identity cannot confirm a page. */ }
      if (!actual || actual.origin !== 'https://www.zhihu.com' || actual.pathname !== `/question/${id}`) {
        throw new QuestionPageError('question-id-mismatch', '问题网页的原站编号与请求不一致');
      }
    }
    let observed = null;
    let locator = null;
    let domDescription = false;
    for (const script of doc.querySelectorAll('script#js-initialData,script#__NEXT_DATA__,script[type="application/json"]')) {
      let state;
      try { state = parseSourceJSON(script.textContent || ''); } catch { continue; }
      const record = recordFor(state, id);
      if (!record) continue;
      // Explicit detail can be an empty string. Missing detail remains unknown;
      // an excerpt or document meta description is never treated as full text.
      const { excerpt: _summary, ...withoutSummary } = record;
      observed = withoutSummary;
      locator = script.id === 'js-initialData' ? 'initialState' : 'ssr-json';
      if (typeof record.detail === 'string') break;
    }
    const heading = doc.querySelector('.QuestionHeader-title');
    const detail = doc.querySelector('.QuestionHeader-detail .RichText, .QuestionHeader-detail [itemprop="text"], .QuestionHeader-detail [itemprop="description"]');
    if ((!observed || typeof observed.detail !== 'string') && detail && (canonical || observed)) {
      observed = { ...observed, id, ...(heading ? { title: heading.textContent?.trim() || '' } : {}), detail: detail.innerHTML };
      locator = 'question-header-dom';
      domDescription = true;
      const container = detail.closest('.QuestionHeader-detail');
      if (container?.matches('[data-collapsed="true"],.is-collapsed,.isCollapsed')
        || container?.querySelector('[aria-expanded="false"],.QuestionRichText-more')
        || [...(container?.querySelectorAll('button') || [])].some(button => /展开|阅读全文|显示全部/.test(button.textContent || ''))) {
        observed.is_truncated = true;
      }
    }
    if (!observed && heading && canonical) { observed = { id, title: heading.textContent?.trim() || '' }; locator = 'question-header-dom'; }
    if (!observed) throw new QuestionPageError('question-html-unrecognized', '网页未提供可核实的问题详情，可能需要登录或人工验证；已暂停，未把摘要当作描述');
    const question = normalizeQuestion(observed);
    if (domDescription) {
      // A rendered node can be a server excerpt or an empty hydration placeholder.
      // Only an explicit JSON detail field establishes complete/known-empty text.
      question.completeness.body = question.text === '' ? 'unknown' : 'partial';
      if (question.text === '') question.text = null;
      question.issues.push({ code: 'question-dom-description-unverified', message: '仅取得网页描述节点，未取得明确 detail 字段；节点可能尚未完整呈现，不能据空节点判断原描述为空。' });
    }
    question.source = { kind: sourceKind, url, locator };
    question.completeness.reason = question.completeness.body === 'complete'
      ? '问题网页明确提供描述字段或完整描述节点（描述可以为空）。'
      : question.completeness.body === 'partial' ? '仅取得网页描述节点或截断字段，不能确认全文。' : '问题网页未提供明确描述，未采用页面摘要或回答正文补写。';
    return question;
  } finally { dom.window.close(); }
}
