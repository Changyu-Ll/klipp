/**
 * HTML 清洗
 * ---------------------------------------------------------------------------
 * 用途：正文快照在展示前必须清洗脚本、事件属性与危险 URL（spec §10）。
 *
 * 为什么自己写而不引 DOMPurify：
 * 我们只需要清洗 Readability 输出的「文章正文 HTML」，标签集合非常窄
 * （段落、标题、列表、链接、图片、代码、引用、表格）。白名单法在这个范围内
 * 既够用又可完整单测，比引一个通用库更容易说清「到底允许了什么」。
 *
 * 策略是白名单：不在名单里的标签一律拆掉（保留其文本子节点），
 * 不在名单里的属性一律删除。这样新出现的攻击面默认是被拒绝的，
 * 而黑名单法每漏一个标签就是一个漏洞。
 */

import { JSDOM } from 'jsdom';

/** 允许保留的标签。刻意不含 iframe / object / embed / form / style / script。 */
const ALLOWED_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'cite',
  'code',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'samp',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
  'var',
]);

/** 按标签允许的属性。未列出的标签只允许 GLOBAL_ATTRS。 */
const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'title', 'width', 'height']),
  td: new Set(['colspan', 'rowspan']),
  th: new Set(['colspan', 'rowspan', 'scope']),
  time: new Set(['datetime']),
};

const GLOBAL_ATTRS = new Set(['title', 'lang', 'dir']);

/** 只允许这些协议出现在 href / src 上。 */
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** 直接整棵删除的标签（连文本一起丢），因为它们的文本内容本身就是代码。 */
const DROP_ENTIRELY = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'form']);

function isSafeUrl(value: string): boolean {
  const trimmed = value.trim();
  // 相对地址允许，但要排除以 // 开头的协议相对地址里被塞进奇怪协议的情况
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  if (trimmed.startsWith('#')) return true;
  try {
    // 用一个固定 base 解析，只为拿到协议
    const parsed = new URL(trimmed, 'https://example.invalid/');
    return SAFE_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * 清洗一段 HTML，返回只含白名单标签与属性的结果。
 */
export function sanitizeHtml(html: string): string {
  const dom = new JSDOM(`<div id="klipp-root">${html}</div>`);
  const doc = dom.window.document;
  const root = doc.getElementById('klipp-root');
  if (!root) return '';

  const walk = (node: Element): void => {
    // 先复制一份子节点列表 —— 遍历中会改动 DOM
    const children = Array.from(node.children);

    for (const child of children) {
      const tag = child.tagName.toLowerCase();

      if (DROP_ENTIRELY.has(tag)) {
        child.remove();
        continue;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        // 拆掉标签本身，把子节点提升到父级 —— 保留文本，丢弃容器
        const parent = child.parentNode;
        if (parent) {
          while (child.firstChild) parent.insertBefore(child.firstChild, child);
          parent.removeChild(child);
        }
        continue;
      }

      // 属性过滤
      const allowed = ALLOWED_ATTRS[tag];
      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();

        // 事件处理器与 data-*/aria-* 之外的一切默认拒绝
        const permitted = GLOBAL_ATTRS.has(name) || (allowed?.has(name) ?? false);
        if (!permitted) {
          child.removeAttribute(attr.name);
          continue;
        }

        if ((name === 'href' || name === 'src') && !isSafeUrl(attr.value)) {
          child.removeAttribute(attr.name);
        }
      }

      // 外链一律加 noopener，避免 window.opener 劫持
      if (tag === 'a' && child.hasAttribute('href')) {
        child.setAttribute('rel', 'noopener noreferrer nofollow');
        child.setAttribute('target', '_blank');
      }

      walk(child);
    }
  };

  walk(root);
  return root.innerHTML;
}

/**
 * 从 HTML 里取纯文本，用于长度校验等场合。
 */
export function htmlToText(html: string): string {
  const dom = new JSDOM(`<div>${html}</div>`);
  return (dom.window.document.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}
