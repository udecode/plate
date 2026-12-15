import {
  definePlugin,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../core';
import { sanitizeInterchangeUrl } from '../interchange';

const TAG_TOKEN_RE = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)/g;
const ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function decodeEntities(raw: string): string {
  return raw
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&');
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_RE.exec(raw)) !== null) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

const MARK_TAGS: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strong: 'bold',
  sub: 'subscript',
  sup: 'superscript',
  u: 'underline',
};

const BLOCK_TAG_TO_TYPE: Readonly<Record<string, string>> = {
  blockquote: 'blockquote',
  div: 'paragraph',
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  h5: 'h5',
  h6: 'h6',
  li: 'li',
  ol: 'numbered-list',
  p: 'paragraph',
  pre: 'code-block',
  table: 'table',
  td: 'td',
  th: 'th',
  tr: 'tr',
  ul: 'bulleted-list',
};

export function compileHtmlToNodes(html: string): Descendant[] {
  const root: ElementNode = { children: [], type: '__root__' };
  const stack: Array<{
    readonly marks: Record<string, unknown>;
    readonly node: ElementNode;
    readonly tag: string;
  }> = [{ marks: {}, node: root, tag: '__root__' }];

  const activeMarks: Record<string, unknown> = {};
  const markStack: string[] = [];

  let skipRawTag: string | null = null;

  TAG_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_TOKEN_RE.exec(html)) !== null) {
    const [full, rawTag, rawAttrs, rawText] = match;
    if (rawText !== undefined) {
      if (skipRawTag !== null) continue;
      const text = decodeEntities(rawText);
      if (text.length === 0) continue;
      const top = stack.at(-1);
      if (!top) continue;
      const leaf: TextNode = { ...activeMarks, text };
      (top.node.children as Descendant[]).push(leaf);
      continue;
    }

    const tag = rawTag.toLowerCase();
    const isClose = full.startsWith('</');
    const isSelfClose =
      full.endsWith('/>') || tag === 'br' || tag === 'hr' || tag === 'img';

    if (tag === 'script' || tag === 'style') {
      if (isClose) {
        if (skipRawTag === tag) skipRawTag = null;
      } else if (!isSelfClose) {
        skipRawTag = tag;
      }
      continue;
    }
    if (skipRawTag !== null) continue;

    if (Object.hasOwn(MARK_TAGS, tag)) {
      const markName = MARK_TAGS[tag];
      if (isClose) {
        const lastIdx = markStack.lastIndexOf(markName);
        if (lastIdx !== -1) markStack.splice(lastIdx, 1);
        if (!markStack.includes(markName)) delete activeMarks[markName];
      } else {
        markStack.push(markName);
        activeMarks[markName] = true;
      }
      continue;
    }

    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const attrs = parseAttrs(rawAttrs ?? '');
    if (tag === 'a') {
      const safeHref = attrs.href ? sanitizeInterchangeUrl(attrs.href) : null;
      const linkEl: ElementNode = {
        children: [],
        type: 'link',
        ...(safeHref ? { url: safeHref } : {}),
      };
      const parentFrame = stack.at(-1);
      if (!parentFrame) continue;
      (parentFrame.node.children as Descendant[]).push(linkEl);
      if (!isSelfClose) {
        stack.push({ marks: { ...activeMarks }, node: linkEl, tag });
      }
      continue;
    }

    if (tag === 'hr') {
      const parentFrame = stack.at(-1);
      if (!parentFrame) continue;
      (parentFrame.node.children as Descendant[]).push({
        children: [{ text: '' }],
        type: 'hr',
      });
      continue;
    }

    if (Object.hasOwn(BLOCK_TAG_TO_TYPE, tag)) {
      const parentFrame = stack.at(-1);
      if (!parentFrame) continue;
      const type = BLOCK_TAG_TO_TYPE[tag];
      const extra: Record<string, unknown> = {};
      if (tag === 'td' || tag === 'th') {
        const cs = Number(attrs.colspan);
        const rs = Number(attrs.rowspan);
        if (Number.isInteger(cs) && cs > 1) extra.colSpan = cs;
        if (Number.isInteger(rs) && rs > 1) extra.rowSpan = rs;
      }
      const el: ElementNode = { children: [], type, ...extra };
      (parentFrame.node.children as Descendant[]).push(el);
      if (!isSelfClose) {
        stack.push({ marks: { ...activeMarks }, node: el, tag });
      }
    }
  }

  const normalize = (nodes: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const n of nodes) {
      if (isTextNode(n)) {
        out.push(n);
      } else if (isElementNode(n)) {
        const kids = normalize(n.children);
        out.push({
          ...n,
          children: kids.length > 0 ? kids : [{ text: '' }],
        });
      }
    }
    return out;
  };

  const result = normalize(root.children);
  if (result.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  if (result.every(isTextNode)) {
    return [{ children: result, type: 'paragraph' }];
  }
  return result;
}

function serializeNode(node: Descendant): string {
  if (isTextNode(node)) {
    let out = escapeHtml(node.text);
    if (node.code) out = `<code>${out}</code>`;
    if (node.bold) out = `<strong>${out}</strong>`;
    if (node.italic) out = `<em>${out}</em>`;
    if (node.underline) out = `<u>${out}</u>`;
    if (node.strikethrough) out = `<s>${out}</s>`;
    if (node.highlight) out = `<mark>${out}</mark>`;
    return out;
  }
  const inner = node.children.map(serializeNode).join('');
  switch (node.type) {
    case 'paragraph': {
      return `<p>${inner}</p>`;
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      return `<${node.type}>${inner}</${node.type}>`;
    }
    case 'blockquote': {
      return `<blockquote>${inner}</blockquote>`;
    }
    case 'code-block': {
      return `<pre>${inner}</pre>`;
    }
    case 'bulleted-list': {
      return `<ul>${inner}</ul>`;
    }
    case 'numbered-list': {
      return `<ol>${inner}</ol>`;
    }
    case 'li': {
      return `<li>${inner}</li>`;
    }
    case 'table': {
      return `<table>${inner}</table>`;
    }
    case 'tr': {
      return `<tr>${inner}</tr>`;
    }
    case 'td': {
      return `<td>${inner}</td>`;
    }
    case 'th': {
      return `<th>${inner}</th>`;
    }
    case 'hr': {
      return '<hr>';
    }
    case 'link': {
      const href =
        typeof node.url === 'string' ? sanitizeInterchangeUrl(node.url) : null;
      return href
        ? `<a href="${escapeHtml(href)}">${inner}</a>`
        : `<a>${inner}</a>`;
    }
    default: {
      return `<div>${inner}</div>`;
    }
  }
}

export function serializeNodesToHtml(
  source: DocumentValue | readonly Descendant[]
): string {
  const nodes = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  return nodes.map(serializeNode).join('');
}

export const HtmlPlugin = definePlugin({
  api: () => ({
    deserialize: (html: string) => compileHtmlToNodes(html),
    serialize: (source: DocumentValue | readonly Descendant[]) =>
      serializeNodesToHtml(source),
  }),
  formats: {
    html: {
      deserialize: (input) =>
        typeof input === 'string' ? compileHtmlToNodes(input) : [],
      serialize: (node) =>
        serializeNodesToHtml(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'html',
});
