import { decodeHtmlEntities, sanitizeUrl } from './html';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from './html-scan';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from './types';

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

const STRUCTURAL_CONTAINER_TAGS = new Set([
  'ol',
  'table',
  'tbody',
  'tfoot',
  'thead',
  'tr',
  'ul',
]);

const INLINE_ELEMENT_TYPES = new Set(['link']);

const MAX_NESTING_DEPTH = 256;
const MAX_TABLE_SPAN = 1000;

function extractInlineStyleMarks(style: string): string[] {
  const marks: string[] = [];
  if (/font-weight\s*:\s*(?:bold|[6-9]\d\d)/i.test(style)) marks.push('bold');
  if (/font-style\s*:\s*italic/i.test(style)) marks.push('italic');
  if (/text-decoration[^;]*underline/i.test(style)) marks.push('underline');
  if (/text-decoration[^;]*line-through/i.test(style)) {
    marks.push('strikethrough');
  }
  return marks;
}

function isInlineContentNode(node: Descendant): boolean {
  return isTextNode(node) || INLINE_ELEMENT_TYPES.has(node.type);
}

function isWhitespaceOnlyText(node: Descendant): boolean {
  return isTextNode(node) && /^\s+$/.test(node.text);
}

/**
 * Unwraps `paragraph` wrappers created from `<div>` when they contain block children,
 * so `<div><p>A</p><p>B</p></div>` produces sibling paragraphs instead of nested `<p>`.
 */
function flattenWrapperParagraphs(nodes: Descendant[]): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (!isElementNode(node)) {
      out.push(node);
      continue;
    }
    const normalizedChildren = flattenWrapperParagraphs(
      node.children as Descendant[]
    );
    const hasBlockChild = normalizedChildren.some(
      (c) => !isInlineContentNode(c)
    );
    if (node.type === 'paragraph' && hasBlockChild) {
      let inlineRun: Descendant[] = [];
      const flushInlineRun = () => {
        if (inlineRun.length === 0) return;
        if (!inlineRun.every(isWhitespaceOnlyText)) {
          out.push({ children: inlineRun, type: 'paragraph' });
        }
        inlineRun = [];
      };
      for (const child of normalizedChildren) {
        if (isInlineContentNode(child)) {
          inlineRun.push(child);
        } else {
          flushInlineRun();
          out.push(child);
        }
      }
      flushInlineRun();
    } else {
      out.push({ ...node, children: normalizedChildren });
    }
  }
  return out;
}

/**
 * Guarantees valid top-level block elements: wraps orphan `td`/`th` in `tr`,
 * orphan `tr` in `table`, orphan `li` in `bulleted-list`, and inline/text runs
 * in `paragraph` so DOM insertion into `<div contenteditable>` never drops tags.
 */
function normalizeTopLevelBlocks(nodes: Descendant[]): Descendant[] {
  const out: Descendant[] = [];
  let inlineRun: Descendant[] = [];
  let cellRun: ElementNode[] = [];
  let rowRun: ElementNode[] = [];
  let liRun: ElementNode[] = [];

  const flushInline = () => {
    if (inlineRun.length === 0) return;
    if (!inlineRun.every(isWhitespaceOnlyText)) {
      out.push({ children: inlineRun, type: 'paragraph' });
    }
    inlineRun = [];
  };

  const flushCells = () => {
    if (cellRun.length === 0) return;
    rowRun.push({ children: cellRun, type: 'tr' });
    cellRun = [];
  };

  const flushRows = () => {
    flushCells();
    if (rowRun.length === 0) return;
    out.push({ children: rowRun, type: 'table' });
    rowRun = [];
  };

  const flushLis = () => {
    if (liRun.length === 0) return;
    out.push({ children: liRun, type: 'bulleted-list' });
    liRun = [];
  };

  for (const node of nodes) {
    if (!isElementNode(node) || isInlineContentNode(node)) {
      if (
        (rowRun.length > 0 || cellRun.length > 0 || liRun.length > 0) &&
        isWhitespaceOnlyText(node)
      ) {
        continue;
      }
      flushRows();
      flushLis();
      inlineRun.push(node);
      continue;
    }

    flushInline();
    if (node.type === 'td' || node.type === 'th') {
      flushLis();
      cellRun.push(node);
    } else if (node.type === 'tr') {
      flushLis();
      flushCells();
      rowRun.push(node);
    } else if (node.type === 'li') {
      flushRows();
      liRun.push(node);
    } else {
      flushRows();
      flushLis();
      out.push(node);
    }
  }

  flushInline();
  flushRows();
  flushLis();
  return out;
}

/** Parses an arbitrary HTML string into sanitized vNext document nodes in linear O(n) time without DOM. */
export function compileHtmlToNodes(html: string): Descendant[] {
  const root: ElementNode = { children: [], type: '__root__' };
  const stack: Array<{
    readonly node: ElementNode;
    readonly tag: string;
  }> = [{ node: root, tag: '__root__' }];

  const activeMarks: Record<string, unknown> = {};
  const markStack: string[] = [];
  const markTagAppliedStack: Array<string | null> = [];
  const spanStyleMarksStack: string[][] = [];

  const pushText = (raw: string) => {
    const text = decodeHtmlEntities(raw);
    if (text.length === 0) return;
    const top = stack.at(-1);
    if (!top) return;
    if (/^\s+$/.test(text)) {
      if (STRUCTURAL_CONTAINER_TAGS.has(top.tag)) return;
      if (top.tag === '__root__') {
        const prev = top.node.children.at(-1);
        if (!prev || !isInlineContentNode(prev)) return;
      }
    }
    const leaf: TextNode = { ...activeMarks, text };
    (top.node.children as Descendant[]).push(leaf);
  };

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (Object.hasOwn(MARK_TAGS, tag)) {
        if (isSelfClose) return;
        const markName = MARK_TAGS[tag];
        if (isClose) {
          const applied = markTagAppliedStack.pop();
          const targetMark = applied === undefined ? markName : applied;
          if (targetMark !== null) {
            const lastIdx = markStack.lastIndexOf(targetMark);
            if (lastIdx !== -1) markStack.splice(lastIdx, 1);
            if (!markStack.includes(targetMark)) delete activeMarks[targetMark];
          }
        } else {
          // Ignore Google Docs `<b style="font-weight:normal">` document wrapper
          if (tag === 'b' && rawAttrs.length > 0) {
            const bAttrs = parseHtmlAttrs(rawAttrs);
            if (
              bAttrs.style &&
              /font-weight\s*:\s*(?:normal|[1-4]\d\d)\b/i.test(bAttrs.style)
            ) {
              markTagAppliedStack.push(null);
              return;
            }
          }
          markTagAppliedStack.push(markName);
          markStack.push(markName);
          activeMarks[markName] = true;
        }
        return;
      }

      if (tag === 'span') {
        if (isClose) {
          const popped = spanStyleMarksStack.pop();
          if (popped) {
            for (const markName of popped) {
              const lastIdx = markStack.lastIndexOf(markName);
              if (lastIdx !== -1) markStack.splice(lastIdx, 1);
              if (!markStack.includes(markName)) delete activeMarks[markName];
            }
          }
        } else if (!isSelfClose) {
          const spanAttrs = parseHtmlAttrs(rawAttrs);
          const styleMarks = spanAttrs.style
            ? extractInlineStyleMarks(spanAttrs.style)
            : [];
          spanStyleMarksStack.push(styleMarks);
          for (const markName of styleMarks) {
            markStack.push(markName);
            activeMarks[markName] = true;
          }
        }
        return;
      }

      if (isClose) {
        for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
          if (stack[idx].tag === tag) {
            stack.length = idx;
            break;
          }
        }
        return;
      }

      if (tag === 'br') {
        pushText('\n');
        return;
      }

      const attrs = parseHtmlAttrs(rawAttrs);

      if (tag === 'img') {
        const safeSrc = attrs.src ? sanitizeUrl(attrs.src) : null;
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
        return;
      }

      if (tag === 'a') {
        const safeHref = attrs.href ? sanitizeUrl(attrs.href) : null;
        const linkEl: ElementNode = {
          children: [],
          type: 'link',
          ...(safeHref ? { url: safeHref } : {}),
        };
        const parentFrame = stack.at(-1);
        if (!parentFrame) return;
        (parentFrame.node.children as Descendant[]).push(linkEl);
        if (!isSelfClose && stack.length < MAX_NESTING_DEPTH) {
          stack.push({ node: linkEl, tag });
        }
        return;
      }

      if (tag === 'hr') {
        const parentFrame = stack.at(-1);
        if (!parentFrame) return;
        (parentFrame.node.children as Descendant[]).push({
          children: [{ text: '' }],
          type: 'hr',
        });
        return;
      }

      if (Object.hasOwn(BLOCK_TAG_TO_TYPE, tag)) {
        if (tag === 'p' && stack.at(-1)?.tag === 'p') {
          stack.pop();
        }
        const parentFrame = stack.at(-1);
        if (!parentFrame) return;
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
    },
    onText: pushText,
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  const flattened = flattenWrapperParagraphs(root.children as Descendant[]);
  const normalized = normalizeTopLevelBlocks(flattened);

  const workStack: Array<{ node: ElementNode; visited: boolean }> = [];
  for (const top of normalized) {
    if (isElementNode(top)) workStack.push({ node: top, visited: false });
  }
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
    } else if (item.node.children.length === 0) {
      (item.node.children as Descendant[]).push({ text: '' });
    }
  }

  if (normalized.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  return normalized;
}
