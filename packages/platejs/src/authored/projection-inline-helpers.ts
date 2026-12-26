import {
  cloneValue,
  type Descendant,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  recordProjectedNodeOrigin,
  type TextNode,
} from '../core';
import {
  getProjectedLeafSources,
  recordProjectedCoalescedLeaves,
} from '../core/clone';
import { isPlainObj as isPlainRec } from '../core/plugin-utils';
import {
  getAuthoredEntries,
  isEmptyTextBlock,
  isFormatMark,
  isSafePropKey,
  readMarkBeforeValue,
  sameAllLeafProps,
} from './node-helpers';
import type { AuthoredFormatProjection } from './projection-suggestions';
import {
  firstNonEmptyString,
  getAuthoredMarkVerdictOutcome,
  hasOwnInlineAuthoredProps,
  isAuthoredMarkVerdictSettled,
  isReviewMarkKey,
} from './verdict-helpers';

export {
  getAuthoredMarkVerdictOutcome,
  hasOwnInlineAuthoredProps,
  isAuthoredMarkVerdictSettled,
  isPlainRec,
};

export function isTableCell(node: Descendant): boolean {
  return (
    isElementNode(node) &&
    (node.type === 'tableCell' || node.type === 'td' || node.type === 'th')
  );
}

const COUNTED_INLINE_KINDS = new Set<string>([
  'delete',
  'format',
  'insert',
  'join',
  'split',
  'update',
]);

export function collectInlineMarkKinds(
  node: Readonly<Record<string, unknown>>,
  namedPendingIds: Set<string>,
  anonCount: { value: number },
  verdicts?: Readonly<Record<string, unknown>>
): {
  readonly hasDelete: boolean;
  readonly hasInsert: boolean;
  readonly hasJoin: boolean;
  readonly hasSplit: boolean;
  readonly revertEntries: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly settledOmit: boolean;
  readonly settledRevertEntries: ReadonlyArray<
    Readonly<Record<string, unknown>>
  >;
} {
  let hasInsert = false;
  let hasDelete = false;
  let hasJoin = false;
  let hasSplit = false;
  let settledOmit = false;
  const revertEntries: Array<Readonly<Record<string, unknown>>> = [];
  const settledRevertEntries: Array<Readonly<Record<string, unknown>>> = [];

  for (const entry of getAuthoredEntries(node)) {
    const settledOutcome = getAuthoredMarkVerdictOutcome(entry, verdicts);
    if (settledOutcome !== null) {
      if (settledOutcome === 'accepted' && entry.kind === 'delete') {
        settledOmit = true;
      } else if (settledOutcome === 'rejected') {
        if (entry.kind === 'insert') settledOmit = true;
        else if (isFormatMark(entry)) settledRevertEntries.push(entry);
      }
      continue;
    }
    if (isAuthoredMarkVerdictSettled(entry, verdicts)) continue;
    if (entry.kind === 'insert') hasInsert = true;
    else if (entry.kind === 'delete') hasDelete = true;
    else if (entry.kind === 'join') hasJoin = true;
    else if (entry.kind === 'split') hasSplit = true;
    else if (isFormatMark(entry)) revertEntries.push(entry);

    if (
      typeof entry.kind === 'string' &&
      COUNTED_INLINE_KINDS.has(entry.kind)
    ) {
      const rawId = firstNonEmptyString(entry.change, entry.id);
      if (rawId) namedPendingIds.add(`authored:${rawId}`);
      else anonCount.value += 1;
    }
  }

  let hasBareSuggestion = node.suggestion === true;
  let hasExplicitLegacyKey = false;
  for (const key of Object.keys(node)) {
    if (!key.startsWith('suggestion_')) continue;
    const entry = node[key];
    if (entry === true) {
      hasBareSuggestion = true;
      hasExplicitLegacyKey = true;
      namedPendingIds.add(`legacy:${key}`);
    } else if (
      isPlainRec(entry) &&
      (entry.type === 'insert' || entry.type === 'delete')
    ) {
      if (entry.type === 'insert') hasInsert = true;
      else hasDelete = true;
      hasExplicitLegacyKey = true;
      namedPendingIds.add(`legacy:${key}`);
    }
  }
  if (hasBareSuggestion && !hasDelete) {
    hasInsert = true;
    if (node.suggestion === true && !hasExplicitLegacyKey) anonCount.value += 1;
  }
  if (isElementNode(node) && node.type === 'suggestion') {
    hasInsert = true;
    anonCount.value += 1;
  }

  return {
    hasDelete,
    hasInsert,
    hasJoin,
    hasSplit,
    revertEntries,
    settledOmit,
    settledRevertEntries,
  };
}

function applyAcceptedReverts(
  target: Record<string, unknown>,
  revertEntries: ReadonlyArray<Readonly<Record<string, unknown>>>
): void {
  const applyVal = (key: string, val: unknown) => {
    if (val === undefined) delete target[key];
    else target[key] = cloneValue(val);
  };
  for (let i = revertEntries.length - 1; i >= 0; i -= 1) {
    const entry = revertEntries[i];
    if (typeof entry.key === 'string' && isSafePropKey(entry.key)) {
      applyVal(entry.key, readMarkBeforeValue(entry, entry.key).value);
    } else if (isPlainRec(entry.prev)) {
      for (const k of Object.keys(entry.prev)) {
        if (isSafePropKey(k) && Object.hasOwn(entry.prev, k)) {
          applyVal(k, entry.prev[k]);
        }
      }
    }
  }
}

export function applyNodeProjectionReverts(
  cleaned: Record<string, unknown>,
  mode: AuthoredFormatProjection,
  settledRevertEntries: ReadonlyArray<Readonly<Record<string, unknown>>>,
  revertEntries: ReadonlyArray<Readonly<Record<string, unknown>>>
): void {
  if (settledRevertEntries.length > 0) {
    applyAcceptedReverts(cleaned, settledRevertEntries);
  }
  if (mode === 'accepted' && revertEntries.length > 0) {
    applyAcceptedReverts(cleaned, revertEntries);
  }
}

export function countDescendantInlinePending(
  nodes: readonly Descendant[],
  namedPendingIds: Set<string>,
  anonCount: { value: number },
  verdicts?: Readonly<Record<string, unknown>>
): void {
  for (const node of nodes) {
    collectInlineMarkKinds(node, namedPendingIds, anonCount, verdicts);
    if (isElementNode(node)) {
      countDescendantInlinePending(
        node.children,
        namedPendingIds,
        anonCount,
        verdicts
      );
    }
  }
}

export function stripInlineAuthoredProps(
  node: Record<string, unknown>,
  omitChildren = false
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (
      !isSafeObjectKey(key) ||
      (omitChildren && key === 'children') ||
      isReviewMarkKey(key)
    ) {
      continue;
    }
    out[key] = cloneValue(node[key]);
  }
  return out;
}

export const BLOCK_LIKE_TYPES = new Set([
  'blockquote',
  'callout',
  'code_block',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
  'li',
  'list_item',
  'p',
  'paragraph',
  'td',
  'th',
]);

export function coalesceProjectedTextLeaves(nodes: Descendant[]): Descendant[] {
  if (nodes.length <= 1) return nodes;
  let merged: Descendant[] | null = null;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const prev = merged ? merged.at(-1) : i > 0 ? nodes[i - 1] : undefined;
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(node) &&
      sameAllLeafProps(prev, node)
    ) {
      merged ??= nodes.slice(0, i);
      const combined = {
        ...prev,
        text: prev.text + node.text,
      } as unknown as TextNode;
      recordProjectedNodeOrigin(combined, prev);
      recordProjectedCoalescedLeaves(combined, [
        ...getProjectedLeafSources(prev),
        ...getProjectedLeafSources(node),
      ]);
      merged[merged.length - 1] = combined;
      continue;
    }
    if (merged) merged.push(node);
  }
  return merged ?? nodes;
}

const PROJECTED_INLINE_TYPES = new Set([
  'a',
  'comment',
  'date',
  'inline_equation',
  'link',
  'mention',
  'span',
]);

function isProjectedBlockContainer(
  type: string,
  children: readonly Descendant[]
): boolean {
  return (
    children.length > 0 &&
    type !== 'table' &&
    children.every(
      (c) => isElementNode(c) && !PROJECTED_INLINE_TYPES.has(c.type)
    )
  );
}

const NON_VOID_PROJECTED_TYPES = new Set([
  'code',
  'codeBlock',
  'heading',
  'p',
  'paragraph',
  'summary',
]);

function extractFirstProjectedContentBlock(children: readonly Descendant[]): {
  readonly extracted: Descendant[];
  readonly remaining: Descendant[];
} | null {
  if (children.length === 0) return null;
  const first = children[0];
  if (
    !isElementNode(first) ||
    first.type === 'table' ||
    (isEmptyTextBlock(first) && !NON_VOID_PROJECTED_TYPES.has(first.type))
  ) {
    return null;
  }
  if (!isProjectedBlockContainer(first.type, first.children)) {
    return { extracted: [...first.children], remaining: children.slice(1) };
  }
  const nested = extractFirstProjectedContentBlock(first.children);
  if (!nested) return null;
  return {
    extracted: nested.extracted,
    remaining:
      nested.remaining.length > 0
        ? [{ ...first, children: nested.remaining }, ...children.slice(1)]
        : children.slice(1),
  };
}

export function mergeProjectedSiblingIntoPrev(
  out: Descendant[],
  node: ElementNode,
  nextChildren: Descendant[],
  isProposedJoin: boolean
): { readonly consumed: boolean; readonly projectedChildren: Descendant[] } {
  const prevEl = out.at(-1) as ElementNode;
  const prevIsEmpty = isEmptyTextBlock(prevEl);
  const prevIsContainer = isProjectedBlockContainer(
    prevEl.type,
    prevEl.children
  );
  const curIsContainer = isProjectedBlockContainer(node.type, nextChildren);
  if (node.type === 'table' || prevEl.type === 'table') {
    if (
      isProposedJoin &&
      node.type === 'table' &&
      prevEl.type === 'paragraph' &&
      prevIsEmpty
    ) {
      out.pop();
    }
    return { consumed: false, projectedChildren: nextChildren };
  }
  if (
    isProposedJoin &&
    prevIsEmpty &&
    !prevIsContainer &&
    !curIsContainer &&
    prevEl.type !== node.type &&
    prevEl.type !== 'summary'
  ) {
    out.pop();
    return { consumed: false, projectedChildren: nextChildren };
  }
  const mergeChildren = (incoming: readonly Descendant[]) => {
    const mergedEl: ElementNode = {
      ...prevEl,
      children: coalesceProjectedTextLeaves([...prevEl.children, ...incoming]),
    };
    recordProjectedNodeOrigin(mergedEl, prevEl);
    out[out.length - 1] = mergedEl;
  };
  if (!prevIsContainer && curIsContainer) {
    const pulled = extractFirstProjectedContentBlock(nextChildren);
    if (!pulled) return { consumed: false, projectedChildren: nextChildren };
    mergeChildren(pulled.extracted);
    return pulled.remaining.length === 0
      ? { consumed: true, projectedChildren: [] }
      : { consumed: false, projectedChildren: pulled.remaining };
  }
  if (!prevIsContainer || (curIsContainer && prevEl.type === node.type)) {
    mergeChildren(nextChildren);
    return { consumed: true, projectedChildren: [] };
  }
  return { consumed: false, projectedChildren: nextChildren };
}
