import {
  type ElementNode,
  isTextNode,
  type NodeJSON,
  type TextNode,
} from '../core';

export function isSafeObjectKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

/** Mask span returned by an EditorLensTextSpec mask callback. */
export interface EditorLensTextMask {
  readonly end: number;
  readonly replacement?: string;
  readonly start: number;
}

/** Structured text masking specification applied across contiguous leaf runs. */
export interface EditorLensTextSpec {
  readonly mask?: (text: string) => readonly EditorLensTextMask[];
  readonly replacement?: string;
}

const BLOCK_ELEMENT_TYPES = new Set([
  'aiBlock',
  'blockquote',
  'bulletedList',
  'callout',
  'code_block',
  'codeBlock',
  'codeLine',
  'column',
  'column_group',
  'columnGroup',
  'equation',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
  'horizontalRule',
  'hr',
  'li',
  'list_item',
  'listItem',
  'liveBlock',
  'numberedList',
  'ol',
  'p',
  'paragraph',
  'table',
  'tableCell',
  'tableCellHeader',
  'tableRow',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'todoList',
  'toggle',
  'tr',
  'ul',
]);

export function toGlobalRegex(pattern: RegExp): RegExp {
  const cleanFlags = pattern.flags.replace(/y/g, '');
  const flags = cleanFlags.includes('g') ? cleanFlags : `${cleanFlags}g`;
  return new RegExp(pattern.source, flags);
}

export function createRegexMaskFn(
  pattern: RegExp,
  replacement: string
): (text: string) => readonly EditorLensTextMask[] {
  const globalRe = toGlobalRegex(pattern);
  return (text: string) => {
    const spans: EditorLensTextMask[] = [];
    globalRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = globalRe.exec(text)) !== null) {
      if (m[0].length === 0) {
        globalRe.lastIndex += 1;
        continue;
      }
      spans.push({
        end: m.index + m[0].length,
        replacement,
        start: m.index,
      });
    }
    return spans;
  };
}

export function redactUnknownValue(
  value: unknown,
  re: RegExp,
  replacement: () => string,
  memo = new WeakMap<object, unknown>(),
  active = new WeakSet<object>()
): unknown {
  if (typeof value === 'string') {
    re.lastIndex = 0;
    return value.replace(re, replacement);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value);
  }
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags);
  }
  if (ArrayBuffer.isView(value)) {
    return value;
  }
  if (active.has(value)) {
    return replacement();
  }
  if (memo.has(value)) {
    return memo.get(value);
  }

  active.add(value);
  let result: unknown;
  if (Array.isArray(value)) {
    result = value.map((item) =>
      redactUnknownValue(item, re, replacement, memo, active)
    );
  } else if (value instanceof Map) {
    const nextMap = new Map<unknown, unknown>();
    for (const [k, v] of value.entries()) {
      nextMap.set(
        redactUnknownValue(k, re, replacement, memo, active),
        redactUnknownValue(v, re, replacement, memo, active)
      );
    }
    result = nextMap;
  } else if (value instanceof Set) {
    const nextSet = new Set<unknown>();
    for (const item of value.values()) {
      nextSet.add(redactUnknownValue(item, re, replacement, memo, active));
    }
    result = nextSet;
  } else {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src)) {
      if (!isSafeObjectKey(k)) continue;
      re.lastIndex = 0;
      const redactedKey = k.replace(re, replacement);
      if (!isSafeObjectKey(redactedKey)) continue;
      out[redactedKey] = redactUnknownValue(
        src[k],
        re,
        replacement,
        memo,
        active
      );
    }
    result = out;
  }
  active.delete(value);
  memo.set(value, result);
  return result;
}

export function mergeDisjointSpans(
  rawSpans: readonly EditorLensTextMask[],
  maxLen: number,
  defaultReplacement: string
): Array<{ end: number; replacement: string; start: number }> {
  const normalized = rawSpans
    .filter(
      (s) =>
        Number.isFinite(s.start) &&
        Number.isFinite(s.end) &&
        s.end > s.start &&
        s.start < maxLen &&
        s.end > 0
    )
    .map((s) => ({
      end: Math.min(maxLen, Math.floor(s.end)),
      replacement: s.replacement ?? defaultReplacement,
      start: Math.max(0, Math.floor(s.start)),
    }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const merged: Array<{ end: number; replacement: string; start: number }> = [];
  for (const span of normalized) {
    const prev = merged.at(-1);
    if (prev && span.start < prev.end) {
      if (span.end > prev.end) prev.end = span.end;
    } else {
      merged.push(span);
    }
  }
  return merged;
}

export function isInlineFlowNode(node: NodeJSON): boolean {
  return isTextNode(node) || !BLOCK_ELEMENT_TYPES.has(node.type);
}

export function inlineRunEnd(
  nodes: readonly NodeJSON[],
  start: number
): number {
  let end = start;
  while (end < nodes.length && isInlineFlowNode(nodes[end])) end += 1;
  return end;
}

/** Keeps the symbols of a node that is rebuilt from its string keys. The write check marks blocks with them. */
function copySymbols(from: object, to: object): void {
  for (const key of Object.getOwnPropertySymbols(from)) {
    Reflect.set(to, key, Reflect.get(from, key));
  }
}

function redactTextNodeProps(
  leaf: TextNode,
  propRedactor?: (value: unknown) => unknown
): TextNode {
  if (!propRedactor) return leaf;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(leaf)) {
    if (!isSafeObjectKey(k)) continue;
    if (k === 'text') {
      out.text = leaf.text;
    } else {
      const prev = (leaf as unknown as Record<string, unknown>)[k];
      const next = propRedactor(prev);
      if (next !== prev) changed = true;
      out[k] = next;
    }
  }
  if (!changed) return leaf;
  copySymbols(leaf, out);
  return out as unknown as TextNode;
}

/** Returns the element itself when nothing in it changed, so that a comparison of two projections stays cheap. */
function redactElementOwnProps(
  el: ElementNode,
  children: readonly NodeJSON[],
  propRedactor?: (value: unknown) => unknown
): ElementNode {
  let changed =
    children.length !== el.children.length ||
    children.some((child, i) => child !== el.children[i]);
  if (!propRedactor) return changed ? { ...el, children } : el;
  const nextEl: Record<string, unknown> = {};
  for (const k of Object.keys(el)) {
    if (!isSafeObjectKey(k)) {
      changed = true;
      continue;
    }
    if (k === 'children' || k === 'type') {
      nextEl[k] = el[k];
    } else {
      const prev = (el as unknown as Record<string, unknown>)[k];
      const next = propRedactor(prev);
      if (next !== prev) changed = true;
      nextEl[k] = next;
    }
  }
  if (!changed) return el;
  nextEl.children = children;
  copySymbols(el, nextEl);
  return nextEl as unknown as ElementNode;
}

function collectRunLeaves(
  nodes: readonly NodeJSON[],
  leaves: TextNode[]
): void {
  for (const node of nodes) {
    if (isTextNode(node)) {
      leaves.push(node);
    } else if (isInlineFlowNode(node)) {
      collectRunLeaves(node.children, leaves);
    }
  }
}

function rebuildRunNodes(
  nodes: readonly NodeJSON[],
  maskedTexts: readonly string[],
  cursor: { index: number },
  maskFn: (text: string) => readonly EditorLensTextMask[],
  defaultReplacement: string,
  propRedactor?: (value: unknown) => unknown
): NodeJSON[] {
  const out: NodeJSON[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      const idx = cursor.index;
      const nextText = maskedTexts[idx] ?? node.text;
      cursor.index += 1;
      const base = redactTextNodeProps(node, propRedactor);
      out.push(nextText === base.text ? base : { ...base, text: nextText });
    } else if (isInlineFlowNode(node)) {
      const nextChildren = rebuildRunNodes(
        node.children,
        maskedTexts,
        cursor,
        maskFn,
        defaultReplacement,
        propRedactor
      );
      out.push(redactElementOwnProps(node, nextChildren, propRedactor));
    } else {
      const nextChildren = maskInlineLeavesInNodes(
        node.children,
        maskFn,
        defaultReplacement,
        propRedactor
      );
      out.push(redactElementOwnProps(node, nextChildren, propRedactor));
    }
  }
  return out;
}

/**
 * Masks text across contiguous inline leaf runs while optionally redacting non-text props.
 */
export function maskInlineLeavesInNodes(
  children: readonly NodeJSON[],
  maskFn: (text: string) => readonly EditorLensTextMask[],
  defaultReplacement: string,
  propRedactor?: (value: unknown) => unknown
): NodeJSON[] {
  const out: NodeJSON[] = [];
  let i = 0;
  while (i < children.length) {
    const child = children[i];
    if (!isTextNode(child) && !isInlineFlowNode(child)) {
      const nextChildren = maskInlineLeavesInNodes(
        child.children,
        maskFn,
        defaultReplacement,
        propRedactor
      );
      out.push(redactElementOwnProps(child, nextChildren, propRedactor));
      i += 1;
      continue;
    }

    const end = inlineRunEnd(children, i);
    const runNodes = children.slice(i, end);
    i = end;

    const leaves: TextNode[] = [];
    collectRunLeaves(runNodes, leaves);
    let combined = '';
    for (const leaf of leaves) combined += leaf.text;

    const spans = mergeDisjointSpans(
      maskFn(combined),
      combined.length,
      defaultReplacement
    );

    const maskedTexts: string[] = [];
    if (spans.length === 0) {
      for (const leaf of leaves) maskedTexts.push(leaf.text);
    } else {
      let offset = 0;
      for (const leaf of leaves) {
        const leafStart = offset;
        const leafEnd = offset + leaf.text.length;
        offset = leafEnd;
        let nextText = '';
        let pos = leafStart;
        for (const hit of spans) {
          if (hit.end <= leafStart) continue;
          if (hit.start >= leafEnd) break;
          if (hit.start > pos) {
            nextText += leaf.text.slice(pos - leafStart, hit.start - leafStart);
          }
          if (hit.start >= leafStart && hit.start < leafEnd) {
            nextText += hit.replacement;
          }
          pos = Math.max(pos, Math.min(leafEnd, hit.end));
        }
        if (pos < leafEnd) {
          nextText += leaf.text.slice(pos - leafStart);
        }
        maskedTexts.push(nextText);
      }
    }

    const cursor = { index: 0 };
    const rebuilt = rebuildRunNodes(
      runNodes,
      maskedTexts,
      cursor,
      maskFn,
      defaultReplacement,
      propRedactor
    );
    for (const node of rebuilt) out.push(node);
  }

  return out;
}
