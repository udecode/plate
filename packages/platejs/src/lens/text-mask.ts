import {
  type Descendant,
  type ElementNode,
  isSafeObjectKey,
  isTextNode,
  type ProjectedMaskSegment,
  recordProjectedMaskSegments,
  recordProjectedNodeOrigin,
  type TextNode,
} from '../core';
import {
  getProjectedCoalescedLeaves,
  recordProjectedCoalescedLeaves,
} from '../core/clone';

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
  'tfoot',
  'th',
  'thead',
  'toggle',
  'tr',
  'ul',
]);

export function toGlobalRegex(pattern: RegExp): RegExp {
  // Strip sticky 'y' flag so matches past index 0 cannot be missed.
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

export function isInlineFlowNode(node: Descendant): boolean {
  return isTextNode(node) || !BLOCK_ELEMENT_TYPES.has(node.type);
}

export function inlineRunEnd(
  nodes: readonly Descendant[],
  start: number
): number {
  let end = start;
  while (end < nodes.length && isInlineFlowNode(nodes[end])) end += 1;
  return end;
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
  const nextLeaf = out as unknown as TextNode;
  recordProjectedNodeOrigin(nextLeaf, leaf);
  return nextLeaf;
}

function redactElementOwnProps(
  el: ElementNode,
  children: readonly Descendant[],
  propRedactor?: (value: unknown) => unknown
): ElementNode {
  if (!propRedactor) {
    if (children === el.children) return el;
    const nextEl: ElementNode = { ...el, children };
    recordProjectedNodeOrigin(nextEl, el);
    return nextEl;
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
  const result = nextEl as unknown as ElementNode;
  recordProjectedNodeOrigin(result, el);
  return result;
}

function collectRunLeaves(
  nodes: readonly Descendant[],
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
  nodes: readonly Descendant[],
  maskedTexts: readonly string[],
  maskedSegments: ReadonlyArray<readonly ProjectedMaskSegment[] | undefined>,
  cursor: { index: number },
  maskFn: (text: string) => readonly EditorLensTextMask[],
  defaultReplacement: string,
  propRedactor?: (value: unknown) => unknown
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      const idx = cursor.index;
      const nextText = maskedTexts[idx] ?? node.text;
      const leafSegments = maskedSegments[idx];
      cursor.index += 1;
      const base = redactTextNodeProps(node, propRedactor);
      if (nextText === base.text && !leafSegments?.length) {
        out.push(base);
      } else {
        const nextLeaf: TextNode = { ...base, text: nextText };
        recordProjectedNodeOrigin(nextLeaf, node);
        const coalesced = getProjectedCoalescedLeaves(node);
        if (coalesced) recordProjectedCoalescedLeaves(nextLeaf, coalesced);
        if (leafSegments?.length) {
          recordProjectedMaskSegments(nextLeaf, leafSegments, node);
        }
        out.push(nextLeaf);
      }
    } else if (isInlineFlowNode(node)) {
      const nextChildren = rebuildRunNodes(
        node.children,
        maskedTexts,
        maskedSegments,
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
 * nested/custom inline elements) while optionally redacting non-text props and
 * preserving raw-node provenance for stable NodeKeys.
 */
export function maskInlineLeavesInNodes(
  children: readonly Descendant[],
  maskFn: (text: string) => readonly EditorLensTextMask[],
  defaultReplacement: string,
  propRedactor?: (value: unknown) => unknown
): Descendant[] {
  const out: Descendant[] = [];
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
    const maskedSegments: Array<readonly ProjectedMaskSegment[] | undefined> =
      [];
    if (spans.length === 0) {
      for (const leaf of leaves) {
        maskedTexts.push(leaf.text);
        maskedSegments.push(undefined);
      }
    } else {
      let offset = 0;
      for (const leaf of leaves) {
        const leafStart = offset;
        const leafEnd = offset + leaf.text.length;
        offset = leafEnd;
        let nextText = '';
        let pos = leafStart;
        const segments: ProjectedMaskSegment[] = [];
        for (const hit of spans) {
          if (hit.end <= leafStart) continue;
          if (hit.start >= leafEnd) break;
          if (hit.start > pos) {
            nextText += leaf.text.slice(pos - leafStart, hit.start - leafStart);
          }
          const rawStart = Math.max(pos, hit.start) - leafStart;
          const rawEnd = Math.min(leafEnd, hit.end) - leafStart;
          const projStart = nextText.length;
          if (hit.start >= leafStart && hit.start < leafEnd) {
            nextText += hit.replacement;
          }
          const projEnd = nextText.length;
          segments.push({ projEnd, projStart, rawEnd, rawStart });
          pos = Math.max(pos, Math.min(leafEnd, hit.end));
        }
        if (pos < leafEnd) {
          nextText += leaf.text.slice(pos - leafStart);
        }
        maskedTexts.push(nextText);
        maskedSegments.push(segments.length > 0 ? segments : undefined);
      }
    }

    const cursor = { index: 0 };
    const rebuilt = rebuildRunNodes(
      runNodes,
      maskedTexts,
      maskedSegments,
      cursor,
      maskFn,
      defaultReplacement,
      propRedactor
    );
    for (const node of rebuilt) out.push(node);
  }

  return out;
}
