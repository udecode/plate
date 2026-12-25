import {
  cloneValue,
  type Descendant,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  recordProjectedNodeOrigin,
  sameValue,
  type TextNode,
} from '../core';
import {
  getProjectedCoalescedLeaves,
  getProjectedNodeOrigin,
  recordProjectedCoalescedLeaves,
} from '../core/clone';
import { readVerdictOutcomeFromMap } from './verdict-helpers';

export function isPlainRec(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTableCell(node: Descendant): boolean {
  return (
    isElementNode(node) &&
    (node.type === 'tableCell' || node.type === 'td' || node.type === 'th')
  );
}

export function getExtendedAuthoredEntries(
  node: Descendant
): Array<Record<string, unknown>> {
  const raw = (node as { readonly authored?: unknown }).authored;
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    if (isPlainRec(item)) out.push(item);
  }
  return out;
}

export function hasOwnInlineAuthoredProps(
  node: Readonly<Record<string, unknown>>
): boolean {
  if (Object.hasOwn(node, 'authored') || Object.hasOwn(node, 'suggestion')) {
    return true;
  }
  for (const key of Object.keys(node)) {
    if (key.startsWith('suggestion_')) return true;
  }
  return false;
}

function hasVerdictForId(
  verdicts: Readonly<Record<string, unknown>>,
  id: string
): boolean {
  if (
    Object.hasOwn(verdicts, id) ||
    Object.hasOwn(verdicts, `${id}:accepted`) ||
    Object.hasOwn(verdicts, `${id}:rejected`) ||
    Object.hasOwn(verdicts, `${id}:contested`)
  ) {
    return true;
  }
  for (const val of Object.values(verdicts)) {
    if (!isPlainRec(val)) continue;
    if (val.change === id || val.changeId === id || val.groupId === id) {
      return true;
    }
  }
  return false;
}

export function getAuthoredMarkVerdictOutcome(
  entry: Readonly<Record<string, unknown>>,
  verdicts: Readonly<Record<string, unknown>> | undefined
): 'accepted' | 'contested' | 'rejected' | null {
  if (!verdicts) return null;
  const changeId =
    typeof entry.change === 'string' && entry.change.length > 0
      ? entry.change
      : typeof entry.id === 'string' && entry.id.length > 0
        ? entry.id
        : undefined;
  const groupId =
    typeof entry.groupId === 'string' && entry.groupId.length > 0
      ? entry.groupId
      : undefined;
  if (changeId !== undefined) {
    const out = readVerdictOutcomeFromMap(verdicts, changeId);
    if (out !== null) return out;
  }
  if (groupId !== undefined) {
    const out = readVerdictOutcomeFromMap(verdicts, groupId);
    if (out !== null) return out;
  }
  return null;
}

export function isAuthoredMarkVerdictSettled(
  entry: Readonly<Record<string, unknown>>,
  verdicts: Readonly<Record<string, unknown>> | undefined
): boolean {
  if (!verdicts) return false;
  const changeId =
    typeof entry.change === 'string' && entry.change.length > 0
      ? entry.change
      : typeof entry.id === 'string' && entry.id.length > 0
        ? entry.id
        : undefined;
  const groupId =
    typeof entry.groupId === 'string' && entry.groupId.length > 0
      ? entry.groupId
      : undefined;
  return (
    (changeId !== undefined && hasVerdictForId(verdicts, changeId)) ||
    (groupId !== undefined && hasVerdictForId(verdicts, groupId))
  );
}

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

  const { authored } = node;
  if (Array.isArray(authored)) {
    for (const entry of authored) {
      if (!isPlainRec(entry)) continue;
      const settledOutcome = getAuthoredMarkVerdictOutcome(entry, verdicts);
      if (settledOutcome !== null) {
        if (settledOutcome === 'accepted') {
          if (entry.kind === 'delete') settledOmit = true;
        } else if (settledOutcome === 'rejected') {
          if (entry.kind === 'insert') settledOmit = true;
          else if (entry.kind === 'update' || entry.kind === 'format') {
            settledRevertEntries.push(entry);
          }
        }
        continue;
      }
      if (isAuthoredMarkVerdictSettled(entry, verdicts)) continue;
      if (entry.kind === 'insert') hasInsert = true;
      else if (entry.kind === 'delete') hasDelete = true;
      else if (entry.kind === 'join') hasJoin = true;
      else if (entry.kind === 'split') hasSplit = true;
      else if (entry.kind === 'update' || entry.kind === 'format') {
        revertEntries.push(entry);
      }
      if (
        entry.kind === 'insert' ||
        entry.kind === 'delete' ||
        entry.kind === 'format' ||
        entry.kind === 'update' ||
        entry.kind === 'split' ||
        entry.kind === 'join'
      ) {
        const rawId =
          typeof entry.change === 'string' && entry.change.length > 0
            ? entry.change
            : typeof entry.id === 'string' && entry.id.length > 0
              ? entry.id
              : null;
        if (rawId) {
          namedPendingIds.add(`authored:${rawId}`);
        } else {
          anonCount.value += 1;
        }
      }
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
      continue;
    }
    if (!isPlainRec(entry)) continue;
    if (entry.type === 'insert') {
      hasInsert = true;
      hasExplicitLegacyKey = true;
      namedPendingIds.add(`legacy:${key}`);
    } else if (entry.type === 'delete') {
      hasDelete = true;
      hasExplicitLegacyKey = true;
      namedPendingIds.add(`legacy:${key}`);
    }
  }
  if (hasBareSuggestion && !hasDelete) {
    hasInsert = true;
    if (node.suggestion === true && !hasExplicitLegacyKey) {
      anonCount.value += 1;
    }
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

export function applyAcceptedReverts(
  target: Record<string, unknown>,
  revertEntries: ReadonlyArray<Readonly<Record<string, unknown>>>
): void {
  for (let i = revertEntries.length - 1; i >= 0; i -= 1) {
    const entry = revertEntries[i];
    if (typeof entry.key === 'string' && isSafeObjectKey(entry.key)) {
      if (entry.key === 'children' || entry.key === 'text') continue;
      const prevVal = Object.hasOwn(entry, 'before')
        ? entry.before
        : isPlainRec(entry.prev) && Object.hasOwn(entry.prev, entry.key)
          ? entry.prev[entry.key]
          : undefined;
      if (prevVal === undefined) {
        delete target[entry.key];
      } else {
        target[entry.key] = cloneValue(prevVal);
      }
    } else if (isPlainRec(entry.prev)) {
      for (const k of Object.keys(entry.prev)) {
        if (
          !isSafeObjectKey(k) ||
          !Object.hasOwn(entry.prev, k) ||
          k === 'children' ||
          k === 'text'
        ) {
          continue;
        }
        const prevVal = entry.prev[k];
        if (prevVal === undefined) {
          delete target[k];
        } else {
          target[k] = cloneValue(prevVal);
        }
      }
    }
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
    if (!isSafeObjectKey(key)) continue;
    if (omitChildren && key === 'children') continue;
    if (
      key === 'authored' ||
      key === 'suggestion' ||
      key.startsWith('suggestion_')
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

function sameProjectedTextMarks(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
  }
  return true;
}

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
      sameProjectedTextMarks(prev, node)
    ) {
      if (!merged) {
        merged = nodes.slice(0, i);
      }
      const combined = {
        ...prev,
        text: prev.text + node.text,
      } as unknown as TextNode;
      const prevSources = getProjectedCoalescedLeaves(prev) ?? [
        (getProjectedNodeOrigin(prev) ?? prev) as TextNode,
      ];
      const curSources = getProjectedCoalescedLeaves(node) ?? [
        (getProjectedNodeOrigin(node) ?? node) as TextNode,
      ];
      recordProjectedNodeOrigin(combined, prev);
      recordProjectedCoalescedLeaves(combined, [...prevSources, ...curSources]);
      merged[merged.length - 1] = combined;
      continue;
    }
    if (merged) {
      merged.push(node);
    }
  }
  return merged ?? nodes;
}

export function isExtendedReviewMarkKey(key: string): boolean {
  return (
    key === 'authored' || key === 'suggestion' || key.startsWith('suggestion_')
  );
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

export function isProjectedEmptyTextBlock(el: ElementNode): boolean {
  return (
    el.children.length === 1 &&
    isTextNode(el.children[0]) &&
    el.children[0].text === ''
  );
}

export function isProjectedBlockContainer(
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

const isProjectedVoidLike = (el: ElementNode): boolean =>
  el.children.length === 1 &&
  isTextNode(el.children[0]) &&
  el.children[0].text === '' &&
  el.type !== 'paragraph' &&
  el.type !== 'p' &&
  el.type !== 'code' &&
  el.type !== 'codeBlock' &&
  el.type !== 'heading' &&
  el.type !== 'summary';

export function extractFirstProjectedContentBlock(
  children: readonly Descendant[]
): {
  readonly extracted: Descendant[];
  readonly remaining: Descendant[];
} | null {
  if (children.length === 0) return null;
  const first = children[0];
  if (
    !isElementNode(first) ||
    first.type === 'table' ||
    isProjectedVoidLike(first)
  ) {
    return null;
  }
  if (!isProjectedBlockContainer(first.type, first.children)) {
    return {
      extracted: [...first.children],
      remaining: children.slice(1),
    };
  }
  const nested = extractFirstProjectedContentBlock(first.children);
  if (!nested) return null;
  const remaining =
    nested.remaining.length > 0
      ? [{ ...first, children: nested.remaining }, ...children.slice(1)]
      : children.slice(1);
  return { extracted: nested.extracted, remaining };
}
