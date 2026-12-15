import {
  type Descendant,
  type ElementNode,
  isSafeObjectKey,
  isTextNode,
  type TextNode,
} from '../core';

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

const INLINE_ELEMENT_TYPES = new Set([
  'a',
  'abbr',
  'badge',
  'cite',
  'code',
  'comment',
  'comment_anchor',
  'date',
  'em',
  'footnote',
  'inline_equation',
  'kbd',
  'link',
  'mark',
  'mention',
  'span',
  'strong',
  'sub',
  'sup',
  'tag',
]);

export function toGlobalRegex(pattern: RegExp): RegExp {
  const flags = pattern.flags.includes('g')
    ? pattern.flags
    : `${pattern.flags}g`;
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
  replacement: string,
  seen = new WeakSet<object>()
): unknown {
  if (typeof value === 'string') {
    re.lastIndex = 0;
    return value.replace(re, () => replacement);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return replacement;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    const out = value.map((item) =>
      redactUnknownValue(item, re, replacement, seen)
    );
    seen.delete(value);
    return out;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) {
    if (!isSafeObjectKey(k)) continue;
    out[k] = redactUnknownValue(src[k], re, replacement, seen);
  }
  seen.delete(value);
  return out;
}

function mergeDisjointSpans(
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

const BLOCK_ELEMENT_TYPES = new Set([
  'blockquote',
  'callout',
  'code_block',
  'column',
  'column_group',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
  'hr',
  'li',
  'list_item',
  'ol',
  'p',
  'paragraph',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'toggle',
  'tr',
  'ul',
]);

function isInlineFlowElement(node: ElementNode): boolean {
  if (INLINE_ELEMENT_TYPES.has(node.type)) return true;
  if (BLOCK_ELEMENT_TYPES.has(node.type)) return false;
  return node.children.length > 0 && node.children.every(isTextNode);
}

function isInlineRun(children: readonly Descendant[]): boolean {
  for (const child of children) {
    if (isTextNode(child)) return true;
    if (INLINE_ELEMENT_TYPES.has(child.type)) return true;
  }
  return false;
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
  return changed ? (out as unknown as TextNode) : leaf;
}

function redactElementOwnProps(
  el: ElementNode,
  children: readonly Descendant[],
  propRedactor?: (value: unknown) => unknown
): ElementNode {
  if (!propRedactor) {
    return children === el.children ? el : { ...el, children };
  }
  const nextEl: Record<string, unknown> = {};
  for (const k of Object.keys(el)) {
    if (!isSafeObjectKey(k)) continue;
    if (k === 'children' || k === 'type') {
      nextEl[k] = el[k];
    } else {
      nextEl[k] = propRedactor((el as unknown as Record<string, unknown>)[k]);
    }
  }
  nextEl.children = children;
  return nextEl as unknown as ElementNode;
}

function collectRunLeaves(
  nodes: readonly Descendant[],
  leaves: TextNode[]
): void {
  for (const node of nodes) {
    if (isTextNode(node)) {
      leaves.push(node);
    } else if (isInlineFlowElement(node)) {
      collectRunLeaves(node.children, leaves);
    }
  }
}

function rebuildRunNodes(
  nodes: readonly Descendant[],
  maskedTexts: readonly string[],
  cursor: { index: number },
  maskFn: (text: string) => readonly EditorLensTextMask[],
  defaultReplacement: string,
  propRedactor?: (value: unknown) => unknown
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      const nextText = maskedTexts[cursor.index] ?? node.text;
      cursor.index += 1;
      const base = redactTextNodeProps(node, propRedactor);
      out.push(nextText === base.text ? base : { ...base, text: nextText });
    } else if (isInlineFlowElement(node)) {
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
 * Masks text across contiguous inline leaf runs (including split leaves across
 * inline elements like links) while optionally redacting non-text props on both
 * element and text nodes.
 */
export function maskInlineLeavesInNodes(
  children: readonly Descendant[],
  maskFn: (text: string) => readonly EditorLensTextMask[],
  defaultReplacement: string,
  propRedactor?: (value: unknown) => unknown
): Descendant[] {
  if (!isInlineRun(children)) {
    return children.map((child) => {
      if (isTextNode(child)) {
        return redactTextNodeProps(child, propRedactor);
      }
      const nextChildren = maskInlineLeavesInNodes(
        child.children,
        maskFn,
        defaultReplacement,
        propRedactor
      );
      return redactElementOwnProps(child, nextChildren, propRedactor);
    });
  }

  const out: Descendant[] = [];
  let i = 0;
  while (i < children.length) {
    const child = children[i];
    if (!isTextNode(child) && !isInlineFlowElement(child)) {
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

    const runNodes: Descendant[] = [];
    while (
      i < children.length &&
      (isTextNode(children[i]) ||
        isInlineFlowElement(children[i] as ElementNode))
    ) {
      runNodes.push(children[i]);
      i += 1;
    }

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
