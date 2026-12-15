import {
  decodeHtmlEntities,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  renderNodeToHtml,
  type TextNode,
} from '../core';
import { sanitizeInterchangeUrl } from '../interchange';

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

const RAW_SKIP_TAGS = new Set([
  'iframe',
  'noscript',
  'object',
  'script',
  'style',
  'template',
  'textarea',
  'title',
  'xmp',
]);

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const MAX_NESTING_DEPTH = 256;
const MAX_TABLE_SPAN = 1000;

function isWsChar(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function isTagNameChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 45
  );
}

function parseAttrsLinear(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && (isWsChar(raw.charCodeAt(i)) || raw.charCodeAt(i) === 47)) {
      i += 1;
    }
    const kStart = i;
    while (i < n) {
      const c = raw.charCodeAt(i);
      if (isWsChar(c) || c === 61 || c === 47 || c === 62) break;
      i += 1;
    }
    if (i === kStart) break;
    const key = raw.slice(kStart, i).toLowerCase();
    while (i < n && isWsChar(raw.charCodeAt(i))) i += 1;
    let val = '';
    if (i < n && raw.charCodeAt(i) === 61) {
      i += 1;
      while (i < n && isWsChar(raw.charCodeAt(i))) i += 1;
      if (i < n && (raw.charCodeAt(i) === 34 || raw.charCodeAt(i) === 39)) {
        const q = raw.charCodeAt(i);
        i += 1;
        const vStart = i;
        while (i < n && raw.charCodeAt(i) !== q) i += 1;
        val = raw.slice(vStart, i);
        if (i < n && raw.charCodeAt(i) === q) i += 1;
      } else {
        const vStart = i;
        while (
          i < n &&
          !isWsChar(raw.charCodeAt(i)) &&
          raw.charCodeAt(i) !== 62
        ) {
          i += 1;
        }
        val = raw.slice(vStart, i);
      }
    }
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

export function compileHtmlToNodes(html: string): Descendant[] {
  const root: ElementNode = { children: [], type: '__root__' };
  const stack: Array<{
    readonly node: ElementNode;
    readonly tag: string;
  }> = [{ node: root, tag: '__root__' }];

  const activeMarks: Record<string, unknown> = {};
  const markStack: string[] = [];

  let skipRawTag: string | null = null;
  let i = 0;
  const n = html.length;

  const pushText = (raw: string) => {
    const text = decodeHtmlEntities(raw);
    if (text.length === 0) return;
    const top = stack.at(-1);
    if (!top) return;
    // Ignore formatting-only whitespace between top-level blocks
    if (top.tag === '__root__' && /^\s+$/.test(text)) return;
    const leaf: TextNode = { ...activeMarks, text };
    (top.node.children as Descendant[]).push(leaf);
  };

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (skipRawTag === null) pushText(html.slice(i));
      break;
    }
    if (lt > i && skipRawTag === null) {
      pushText(html.slice(i, lt));
    }

    // HTML comments
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }

    // Doctype / declarations / processing instructions
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }

    let pos = lt + 1;
    const isClose = pos < n && html.charCodeAt(pos) === 47;
    if (isClose) pos += 1;

    const nameStart = pos;
    if (pos < n) {
      const first = html.charCodeAt(pos);
      if ((first >= 97 && first <= 122) || (first >= 65 && first <= 90)) {
        pos += 1;
        while (pos < n && isTagNameChar(html.charCodeAt(pos))) pos += 1;
      }
    }

    if (pos === nameStart) {
      if (skipRawTag === null) pushText('<');
      i = lt + 1;
      continue;
    }

    const tag = html.slice(nameStart, pos).toLowerCase();

    // Scan to matching '>' respecting quoted attribute values
    const attrStart = pos;
    let quote: number | null = null;
    let gt = -1;
    while (pos < n) {
      const c = html.charCodeAt(pos);
      if (quote !== null) {
        if (c === quote) quote = null;
      } else if (c === 34 || c === 39) {
        quote = c;
      } else if (c === 62) {
        gt = pos;
        break;
      }
      pos += 1;
    }

    if (gt === -1) {
      if (skipRawTag === null) pushText(html.slice(lt));
      break;
    }

    const rawAttrs = html.slice(attrStart, gt);
    const isSelfClose =
      !isClose && (rawAttrs.trimEnd().endsWith('/') || VOID_HTML_TAGS.has(tag));
    i = gt + 1;

    if (RAW_SKIP_TAGS.has(tag)) {
      if (isClose) {
        if (skipRawTag === tag) skipRawTag = null;
      } else if (skipRawTag === null) {
        // HTML5 ignores trailing '/' on raw text tags like <script/>; skip until </script>
        skipRawTag = tag;
      }
      continue;
    }
    if (skipRawTag !== null) continue;

    if (Object.hasOwn(MARK_TAGS, tag)) {
      if (isSelfClose) continue;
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
      for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
        if (stack[idx].tag === tag) {
          stack.length = idx;
          break;
        }
      }
      continue;
    }

    if (tag === 'br') {
      pushText('\n');
      continue;
    }

    const attrs = parseAttrsLinear(rawAttrs);

    if (tag === 'img') {
      const safeSrc = attrs.src ? sanitizeInterchangeUrl(attrs.src) : null;
      if (safeSrc) {
        const parentFrame = stack.at(-1);
        if (parentFrame) {
          (parentFrame.node.children as Descendant[]).push({
            ...(typeof attrs.alt === 'string' && attrs.alt.length > 0
              ? { alt: attrs.alt }
              : {}),
            children: [{ text: '' }],
            type: 'img',
            url: safeSrc,
          });
        }
      }
      continue;
    }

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
      if (!isSelfClose && stack.length < MAX_NESTING_DEPTH) {
        stack.push({ node: linkEl, tag });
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
      // HTML5 optional </p> close when opening another <p>
      if (tag === 'p' && stack.at(-1)?.tag === 'p') {
        stack.pop();
      }
      const parentFrame = stack.at(-1);
      if (!parentFrame) continue;
      const type = BLOCK_TAG_TO_TYPE[tag];
      const extra: Record<string, unknown> = {};
      if (tag === 'td' || tag === 'th') {
        const cs = Number(attrs.colspan);
        const rs = Number(attrs.rowspan);
        if (Number.isInteger(cs) && cs > 1) {
          extra.colSpan = Math.min(MAX_TABLE_SPAN, cs);
        }
        if (Number.isInteger(rs) && rs > 1) {
          extra.rowSpan = Math.min(MAX_TABLE_SPAN, rs);
        }
      }
      const el: ElementNode = { children: [], type, ...extra };
      (parentFrame.node.children as Descendant[]).push(el);
      if (!isSelfClose && stack.length < MAX_NESTING_DEPTH) {
        stack.push({ node: el, tag });
      }
    }
  }

  // Iterative post-order normalization (immune to deep nesting stack overflow)
  const workStack: Array<{ node: ElementNode; visited: boolean }> = [
    { node: root, visited: false },
  ];
  while (workStack.length > 0) {
    const item = workStack.pop();
    if (!item) break;
    if (!item.visited) {
      workStack.push({ node: item.node, visited: true });
      for (const child of item.node.children) {
        if (isElementNode(child)) {
          workStack.push({ node: child, visited: false });
        }
      }
    } else if (item.node !== root && item.node.children.length === 0) {
      (item.node.children as Descendant[]).push({ text: '' });
    }
  }

  const result = root.children as Descendant[];
  if (result.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  if (result.every(isTextNode)) {
    return [{ children: result, type: 'paragraph' }];
  }
  return result;
}

export function serializeNodesToHtml(
  source: DocumentValue | readonly Descendant[]
): string {
  const nodes = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    out += renderNodeToHtml(nodes[i], [i], { includeEditorAttrs: false });
  }
  return out;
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
