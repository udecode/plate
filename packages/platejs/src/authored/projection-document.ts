import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  recordProjectedNodeOrigin,
  type TextNode,
} from '../core';
import { cloneRecords, cloneRecordSet } from '../core/clone';
import {
  countExtendedPendingInlineIds,
  hasExtendedInlineMarks,
  resolveExtendedInlineProjectionNodes,
} from './projection-extended';
import { resolveInlineAuthoredNodes } from './projection-inline';
import {
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  buildLeafProposedSegments,
  readSuggestionsFromValue,
  type SuggestionRecord,
} from './projection-suggestions';
import type { AuthoredProjectionRefusal } from './types';
import { forEachDocRoot, getDocVerdicts } from './verdict-helpers';

function clonePathAndApplyLeafText(
  nodes: readonly Descendant[],
  path: Path,
  depth: number,
  sugs: readonly SuggestionRecord[],
  clonedSet: WeakSet<object>
): Descendant[] {
  const idx = path[depth];
  if (idx === undefined || idx < 0 || idx >= nodes.length) {
    return nodes as Descendant[];
  }
  const target = nodes[idx];
  const nextList = clonedSet.has(nodes) ? (nodes as Descendant[]) : [...nodes];
  clonedSet.add(nextList);

  if (depth === path.length - 1) {
    if (!isTextNode(target)) return nextList;
    const alreadyCloned = clonedSet.has(target);
    const nextLeaf = alreadyCloned
      ? (target as TextNode & { text: string })
      : (cloneValue(target) as TextNode & { text: string });
    if (!alreadyCloned) {
      recordProjectedNodeOrigin(nextLeaf, target);
      clonedSet.add(nextLeaf);
    }
    nextLeaf.text = buildLeafProposedSegments(nextLeaf.text, sugs)
      .map((s) => s.text)
      .join('');
    nextList[idx] = nextLeaf;
    return nextList;
  }

  if (!isElementNode(target)) return nextList;
  const nextChildren = clonePathAndApplyLeafText(
    target.children,
    path,
    depth + 1,
    sugs,
    clonedSet
  );
  if (nextChildren === target.children) return nextList;
  if (clonedSet.has(target)) {
    (target as { children: readonly Descendant[] }).children = nextChildren;
    return nextList;
  }
  const nextEl: ElementNode = { ...target, children: nextChildren };
  recordProjectedNodeOrigin(nextEl, target);
  clonedSet.add(nextEl);
  nextList[idx] = nextEl;
  return nextList;
}

/** Projects document nodes into either their accepted or proposed suggestion view. */
export function projectAuthoredNodes(
  nodes: readonly Descendant[],
  suggestions: readonly SuggestionRecord[],
  mode: 'accepted' | 'proposed',
  targetRoot?: string
): Descendant[] {
  if (mode === 'accepted') return [...nodes];

  const normalizedTargetRoot =
    targetRoot === undefined || targetRoot === 'main' ? undefined : targetRoot;
  const byPath = new Map<
    string,
    { readonly path: Path; readonly sugs: SuggestionRecord[] }
  >();
  for (const sug of suggestions) {
    const sugRoot =
      sug.root === undefined || sug.root === 'main' ? undefined : sug.root;
    if (sugRoot !== normalizedTargetRoot) continue;
    const key = sug.path.join(',');
    let bucket = byPath.get(key);
    if (!bucket) {
      bucket = { path: sug.path, sugs: [] };
      byPath.set(key, bucket);
    }
    bucket.sugs.push(sug);
  }
  if (byPath.size === 0) return [...nodes];

  const clonedSet = new WeakSet<object>();
  let base: Descendant[] = [...nodes];
  clonedSet.add(base);
  for (const { path, sugs } of byPath.values()) {
    if (path.length === 0) continue;
    base = clonePathAndApplyLeafText(base, path, 0, sugs, clonedSet);
  }
  return base;
}

function stripAuthoredRecords(
  records: DocumentValue['records']
): DocumentValue['records'] {
  if (!records) return undefined;
  const next = Object.create(null) as Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  >;
  let count = 0;
  for (const col of Object.keys(records)) {
    if (
      !isSafeObjectKey(col) ||
      !Object.hasOwn(records, col) ||
      col === 'suggestions' ||
      col.startsWith('authored-')
    ) {
      continue;
    }
    next[col] = cloneRecordSet(records[col]);
    count += 1;
  }
  return count > 0 ? next : undefined;
}

function collectChildRoots(nodes: readonly Descendant[], names: Set<string>) {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (node.childRoots) {
      for (const name of Object.values(node.childRoots)) {
        if (typeof name === 'string') names.add(name);
      }
    }
    collectChildRoots(node.children, names);
  }
}

function pruneHiddenRoots(
  original: DocumentValue,
  children: readonly Descendant[],
  roots: Record<string, readonly Descendant[]>
) {
  const names = Object.keys(roots);
  if (!original.roots || !names.length) return;
  const owned = new Set<string>();
  collectChildRoots(original.children, owned);
  for (const name of names) {
    if (Object.hasOwn(original.roots, name)) {
      collectChildRoots(original.roots[name], owned);
    }
  }
  if (!owned.size) return;

  const visible = new Set(names.filter((name) => !owned.has(name)));
  collectChildRoots(children, visible);
  for (const name of visible) {
    if (Object.hasOwn(roots, name)) collectChildRoots(roots[name], visible);
  }
  for (const name of owned) {
    if (!visible.has(name)) delete roots[name];
  }
}

export function resolveProjectedAuthoredList(
  nodes: readonly Descendant[],
  suggestions: readonly SuggestionRecord[],
  mode: AuthoredFormatProjection,
  pendingIds: Set<string>,
  counter: { value: number },
  verdicts: Readonly<Record<string, unknown>> | undefined,
  useExtended?: boolean,
  schemaLess = false,
  rootKey?: string
): Descendant[] {
  const afterRecord = projectAuthoredNodes(nodes, suggestions, mode, rootKey);
  const extended = useExtended ?? hasExtendedInlineMarks(afterRecord);
  return extended
    ? resolveExtendedInlineProjectionNodes(
        afterRecord,
        mode,
        schemaLess,
        false,
        verdicts
      )
    : resolveInlineAuthoredNodes(
        afterRecord,
        mode,
        pendingIds,
        counter,
        verdicts,
        schemaLess
      );
}

export function projectDocumentAuthored(
  value: DocumentValue,
  suggestions: readonly SuggestionRecord[],
  mode: AuthoredFormatProjection,
  stripAuthored = true,
  schemaLess = false
): { readonly document: DocumentValue; readonly inlinePending: number } {
  const pendingIds = new Set<string>();
  const counter = { value: 1 };
  const verdicts = getDocVerdicts(value.records);
  const needsExtended =
    hasExtendedInlineMarks(value.children) ||
    (value.roots !== undefined &&
      Object.values(value.roots).some(hasExtendedInlineMarks));

  const projectNodes = (nodes: readonly Descendant[], rootKey?: string) => {
    const out = resolveProjectedAuthoredList(
      nodes,
      suggestions,
      mode,
      pendingIds,
      counter,
      verdicts,
      needsExtended,
      schemaLess,
      rootKey
    );
    if (needsExtended) {
      countExtendedPendingInlineIds(nodes, rootKey, [], pendingIds, verdicts);
    }
    return out;
  };

  const children = projectNodes(value.children);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (value.roots) {
    nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
    for (const rKey of Object.keys(value.roots)) {
      if (isSafeObjectKey(rKey) && Object.hasOwn(value.roots, rKey)) {
        nextRoots[rKey] = projectNodes(value.roots[rKey], rKey);
      }
    }
    pruneHiddenRoots(value, children, nextRoots);
  }
  const nextRecords = stripAuthored
    ? stripAuthoredRecords(value.records)
    : value.records
      ? cloneRecords(value.records)
      : undefined;
  const nextMeta = value.meta ? cloneValue(value.meta) : undefined;

  return {
    document: {
      children,
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(nextRecords ? { records: nextRecords } : {}),
      ...(nextMeta ? { meta: nextMeta } : {}),
    },
    inlinePending: pendingIds.size,
  };
}

/**
 * Purely projects an immutable DocumentValue into its `'accepted'` (all pending
 * suggestions rejected) or `'proposed'` (all pending suggestions applied) form
 * across both `records.suggestions` and inline `authored`/`suggestion_*` marks
 * (including extended `wrap`/`unwrap`/`format`/`end`/`reserve` marks) without
 * mutating the input document.
 */
export function projectAuthoredDocument(
  doc: DocumentValue,
  options: Readonly<{
    editor?: undefined;
    projection: AuthoredFormatProjection;
  }>
): AuthoredDocumentProjection;
export function projectAuthoredDocument(
  doc: DocumentValue,
  options: Readonly<{ editor: unknown; projection: AuthoredFormatProjection }>
): AuthoredDocumentProjection | AuthoredProjectionRefusal;
export function projectAuthoredDocument(
  doc: DocumentValue,
  options: Readonly<{ editor?: unknown; projection: AuthoredFormatProjection }>
): AuthoredDocumentProjection | AuthoredProjectionRefusal;
export function projectAuthoredDocument(
  doc: DocumentValue,
  options: Readonly<{ editor?: unknown; projection: AuthoredFormatProjection }>
): AuthoredDocumentProjection | AuthoredProjectionRefusal {
  const suggestions = readSuggestionsFromValue(doc);
  const { document: projected, inlinePending } = projectDocumentAuthored(
    doc,
    suggestions,
    options.projection,
    true,
    !options.editor
  );
  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: projected as AuthoredDocumentProjection['document'],
    ok: true as const,
    pending: suggestions.length + inlinePending,
  });
}

const hasInlineAuthoredCandidate = (nodes: readonly Descendant[]): boolean =>
  nodes.some((node) => {
    const rec = node as Record<string, unknown>;
    return (
      rec.authored !== undefined ||
      rec.suggestion === true ||
      rec.type === 'suggestion' ||
      Object.keys(rec).some(
        (key) => key.startsWith('suggestion_') && rec[key] !== undefined
      ) ||
      (isElementNode(node) && hasInlineAuthoredCandidate(node.children))
    );
  });

/**
 * Checks whether a document carries any unsettled pending authored suggestions
 * (accounting for `authored-verdicts`, empty marks, element-level suggestions,
 * `records.suggestions`, and named roots).
 */
export function hasPendingAuthoredDocument(doc: DocumentValue): boolean {
  let hasCandidate = (
    ['suggestions', 'authored-changes', 'authored-contexts'] as const
  ).some(
    (col) =>
      doc.records?.[col] !== undefined &&
      Object.keys(doc.records[col]).length > 0
  );
  if (!hasCandidate) {
    forEachDocRoot(doc, (nodes) => {
      if (!hasCandidate && hasInlineAuthoredCandidate(nodes)) {
        hasCandidate = true;
      }
    });
  }
  return (
    hasCandidate &&
    projectAuthoredDocument(doc, { projection: 'accepted' }).pending > 0
  );
}
