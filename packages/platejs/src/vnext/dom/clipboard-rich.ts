import {
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../core';
import { sanitizeUrl } from '../core/html';

const FRAGMENT_ATTR_RE = /data-editor-fragment="([^"]+)"/i;
const WORD_FRAGMENT_RE = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i;
const BLOCK_TAGS = new Set([
  'article',
  'blockquote',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'li',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'td',
  'th',
  'tr',
  'ul',
]);

function validateFragmentNodes(
  raw: readonly unknown[],
  depth = 0
): Descendant[] {
  if (depth > 32) return [];
  const out: Descendant[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.text === 'string') {
      const leaf: Record<string, unknown> = { text: rec.text };
      for (const [k, v] of Object.entries(rec)) {
        if (k === 'text' || !isSafeObjectKey(k)) continue;
        if (
          typeof v === 'boolean' ||
          typeof v === 'string' ||
          typeof v === 'number'
        ) {
          leaf[k] = v;
        }
      }
      out.push(leaf as unknown as TextNode);
    } else if (typeof rec.type === 'string' && Array.isArray(rec.children)) {
      const kids = validateFragmentNodes(rec.children, depth + 1);
      const el: Record<string, unknown> = {
        children: kids.length > 0 ? kids : [{ text: '' }],
        type: rec.type,
      };
      for (const [k, v] of Object.entries(rec)) {
        if (k === 'type' || k === 'children' || !isSafeObjectKey(k)) continue;
        if (k === 'url' || k === 'href') {
          const safe = typeof v === 'string' ? sanitizeUrl(v) : null;
          if (safe) el[k] = safe;
        } else if (
          typeof v === 'boolean' ||
          typeof v === 'string' ||
          typeof v === 'number'
        ) {
          el[k] = v;
        }
      }
      out.push(el as unknown as ElementNode);
    }
  }
  return out;
}

function decodeFragmentJson(encoded: string): Descendant[] | null {
  try {
    let json: string;
    if (typeof atob === 'function') {
      const bin = atob(encoded);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      json = new TextDecoder().decode(bytes);
    } else {
      json = decodeURIComponent(encoded);
    }
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return null;
    return validateFragmentNodes(parsed);
  } catch {
    return null;
  }
}

function extractInlineFromDom(
  node: Node,
  marks: Readonly<Record<string, unknown>>,
  out: Descendant[]
): void {
  if (node.nodeType === 3) {
    const text = (node as globalThis.Text).data;
    if (text.length > 0) {
      out.push({ ...marks, text });
    }
    return;
  }
  if (node.nodeType !== 1) return;
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'link') {
    return;
  }
  if (tag === 'br') {
    out.push({ ...marks, text: '\n' });
    return;
  }
  const nextMarks: Record<string, unknown> = { ...marks };
  const styleWeight = el.style?.fontWeight?.toLowerCase() ?? '';
  if (
    (tag === 'strong' || tag === 'b') &&
    styleWeight !== 'normal' &&
    styleWeight !== '400'
  ) {
    nextMarks.bold = true;
  }
  if (tag === 'em' || tag === 'i' || el.style?.fontStyle === 'italic') {
    nextMarks.italic = true;
  }
  if (tag === 'u' || el.style?.textDecoration?.includes('underline')) {
    nextMarks.underline = true;
  }
  if (
    tag === 's' ||
    tag === 'del' ||
    tag === 'strike' ||
    el.style?.textDecoration?.includes('line-through')
  ) {
    nextMarks.strikethrough = true;
  }
  if (tag === 'code') nextMarks.code = true;
  if (tag === 'a') {
    const safeUrl = sanitizeUrl(el.getAttribute('href') ?? '');
    if (safeUrl) {
      const linkKids: Descendant[] = [];
      for (const child of el.childNodes as unknown as Iterable<Node>) {
        extractInlineFromDom(child, nextMarks, linkKids);
      }
      out.push({
        children: linkKids.length > 0 ? linkKids : [{ text: safeUrl }],
        type: 'link',
        url: safeUrl,
      });
      return;
    }
  }
  for (const child of el.childNodes as unknown as Iterable<Node>) {
    extractInlineFromDom(child, nextMarks, out);
  }
}

function parseRichHtmlToBlocks(html: string, doc: Document): ElementNode[] {
  const fragMatch = FRAGMENT_ATTR_RE.exec(html);
  if (fragMatch?.[1]) {
    const decoded = decodeFragmentJson(fragMatch[1]);
    if (decoded && decoded.length > 0) {
      const asBlocks: ElementNode[] = [];
      for (const n of decoded) {
        if (isElementNode(n)) asBlocks.push(n);
        else asBlocks.push({ children: [n], type: 'paragraph' });
      }
      return asBlocks;
    }
  }

  const wordInner = WORD_FRAGMENT_RE.exec(html)?.[1] ?? html;
  const tpl = doc.createElement('template');
  tpl.innerHTML = wordInner;
  const blocks: ElementNode[] = [];
  let pendingInline: Descendant[] = [];

  const flushInline = () => {
    if (pendingInline.length === 0) return;
    blocks.push({ children: pendingInline, type: 'paragraph' });
    pendingInline = [];
  };

  const walk = (parent: Node) => {
    for (const child of parent.childNodes as unknown as Iterable<Node>) {
      if (child.nodeType === 3) {
        const text = (child as globalThis.Text).data;
        if (text.trim().length > 0 || pendingInline.length > 0) {
          pendingInline.push({ text });
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (
        tag === 'script' ||
        tag === 'style' ||
        tag === 'meta' ||
        tag === 'title'
      ) {
        continue;
      }
      if (!BLOCK_TAGS.has(tag)) {
        extractInlineFromDom(el, {}, pendingInline);
        continue;
      }
      flushInline();
      if (/^h[1-6]$/.test(tag)) {
        const kids: Descendant[] = [];
        extractInlineFromDom(el, {}, kids);
        blocks.push({
          children: kids.length > 0 ? kids : [{ text: '' }],
          level: Number(tag.slice(1)),
          type: tag,
        });
      } else if (tag === 'hr') {
        blocks.push({ children: [{ text: '' }], type: 'hr' });
      } else if (tag === 'pre') {
        blocks.push({
          children: [{ text: el.textContent ?? '' }],
          type: 'code-block',
        });
      } else if (tag === 'blockquote') {
        const inner = parseRichHtmlToBlocks(el.innerHTML, doc);
        blocks.push({
          children:
            inner.length > 0
              ? inner
              : [
                  {
                    children: [{ text: el.textContent ?? '' }],
                    type: 'paragraph',
                  },
                ],
          type: 'blockquote',
        });
      } else if (
        tag === 'ul' ||
        tag === 'ol' ||
        tag === 'div' ||
        tag === 'article' ||
        tag === 'section'
      ) {
        walk(el);
      } else {
        const kids: Descendant[] = [];
        extractInlineFromDom(el, {}, kids);
        if (kids.length > 0) {
          blocks.push({
            children: kids,
            type: tag === 'li' ? 'list-item' : 'paragraph',
          });
        }
      }
    }
  };

  walk(tpl.content);
  flushInline();
  return blocks;
}

function findLastTextEnd(node: Descendant, prefix: Path): Point {
  if (isTextNode(node)) return { offset: node.text.length, path: prefix };
  if (node.children.length === 0) return { offset: 0, path: [...prefix, 0] };
  const idx = node.children.length - 1;
  return findLastTextEnd(node.children[idx], [...prefix, idx]);
}

function isPlainSameMarks(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

/**
 * Applies rich HTML paste in-place over any active selection (replacing the selected range),
 * guarded by session identity + epoch so session swaps before lazy load cancel cleanly.
 */
export function applyRichHtmlPasteInPlace(params: {
  readonly boundEpoch: number;
  readonly boundSession: object;
  readonly deleteRange: (
    tx: Transaction,
    sel: TextSelection,
    root?: string
  ) => Point;
  readonly doc: Document;
  readonly editor: Editor;
  readonly fallbackPoint: Point;
  readonly html: string;
  readonly root?: string;
}): boolean {
  const {
    boundEpoch,
    boundSession,
    deleteRange,
    doc,
    editor,
    fallbackPoint,
    html,
    root,
  } = params;
  const curSession = editor.getSession();
  if (curSession !== boundSession || curSession.epoch !== boundEpoch) {
    return false;
  }

  const blocks = parseRichHtmlToBlocks(html, doc);
  if (blocks.length === 0) return false;

  const committed = editor.tx(
    (tx) => {
      const sel = editor.read.selection();
      const textSel =
        sel && sel.kind === 'text' && sel.root === root ? sel : null;
      const isExpanded =
        textSel !== null &&
        (textSel.anchor.offset !== textSel.focus.offset ||
          !pathEquals(textSel.anchor.path, textSel.focus.path));
      const pt = isExpanded
        ? deleteRange(tx, textSel, root)
        : (textSel?.anchor ?? fallbackPoint);

      // Single paragraph paste: insert inline nodes in-place inside current block
      if (blocks.length === 1 && blocks[0].type === 'paragraph') {
        const inlineNodes = blocks[0].children;
        const parentPath = pt.path.slice(0, -1);
        const leafIdx = pt.path.at(-1) ?? 0;
        const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
        if (
          inlineNodes.length === 1 &&
          isTextNode(inlineNodes[0]) &&
          leaf &&
          isTextNode(leaf) &&
          isPlainSameMarks(leaf, inlineNodes[0])
        ) {
          tx.insertText(pt.path, pt.offset, inlineNodes[0].text, root);
          const nextPt: Point = {
            offset: pt.offset + inlineNodes[0].text.length,
            path: pt.path,
          };
          tx.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          });
          return;
        }
        let insertIdx = leafIdx;
        if (leaf && isTextNode(leaf)) {
          if (leaf.text.length === 0) {
            tx.removeNodes(parentPath, leafIdx, 1, root);
            insertIdx = leafIdx;
          } else if (pt.offset === 0) {
            insertIdx = leafIdx;
          } else if (pt.offset >= leaf.text.length) {
            insertIdx = leafIdx + 1;
          } else {
            tx.splitLeaf(pt.path, pt.offset, root);
            insertIdx = leafIdx + 1;
          }
        }
        tx.insertNodes(parentPath, insertIdx, inlineNodes, root);
        const lastInsertedIdx = insertIdx + inlineNodes.length - 1;
        const lastInserted = inlineNodes.at(-1);
        if (!lastInserted) return;
        const endPt = findLastTextEnd(lastInserted, [
          ...parentPath,
          lastInsertedIdx,
        ]);
        tx.setSelection({
          anchor: endPt,
          focus: endPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
        return;
      }

      // Multi-block or non-paragraph block paste: split current block at caret and splice blocks
      const blockIdx = pt.path[0] ?? 0;
      const curBlock = getNodeAtDoc(tx.getValue(), [blockIdx], root);
      const isEmptyBlock =
        curBlock &&
        isElementNode(curBlock) &&
        curBlock.children.length === 1 &&
        isTextNode(curBlock.children[0]) &&
        curBlock.children[0].text.length === 0;
      if (isEmptyBlock) {
        tx.removeNodes([], blockIdx, 1, root);
        tx.insertNodes([], blockIdx, blocks, root);
        const lastBlock = blocks.at(-1);
        if (!lastBlock) return;
        const endBlockIdx = blockIdx + blocks.length - 1;
        const endPt = findLastTextEnd(lastBlock, [endBlockIdx]);
        tx.setSelection({
          anchor: endPt,
          focus: endPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
        return;
      }

      tx.splitNode(pt.path, pt.offset, undefined, root);
      tx.insertNodes([], blockIdx + 1, blocks, root);
      const lastBlock = blocks.at(-1);
      if (!lastBlock) return;
      const endBlockIdx = blockIdx + blocks.length;
      const endPt = findLastTextEnd(lastBlock, [endBlockIdx]);
      tx.setSelection({
        anchor: endPt,
        focus: endPt,
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      });
    },
    { merge: false, origin: 'dom:paste-html' }
  );
  return committed !== null;
}
