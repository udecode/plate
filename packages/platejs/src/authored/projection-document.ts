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
import { isPlainRec } from './projection-inline-helpers';
import {
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  buildLeafProposedSegments,
  readSuggestionsFromValue,
  type SuggestionRecord,
} from './projection-suggestions';
import type { AuthoredProjectionRefusal } from './types';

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
  const nextEl: ElementNode = {
    ...target,
    children: nextChildren,
  };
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
  const next: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  > = Object.create(null) as Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  >;
  let count = 0;
  for (const col of Object.keys(records)) {
    if (!isSafeObjectKey(col) || !Object.hasOwn(records, col)) continue;
    if (col === 'suggestions' || col.startsWith('authored-')) continue;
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

  // Independent named roots are entry points alongside the main document.
  // A shared root stays visible through any surviving chain of owners.
  const visible = new Set(names.filter((name) => !owned.has(name)));
  collectChildRoots(children, visible);
  for (const name of visible) {
    if (Object.hasOwn(roots, name)) collectChildRoots(roots[name], visible);
  }
  for (const name of owned) {
    if (!visible.has(name)) delete roots[name];
  }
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

  const rawVerdicts = value.records?.['authored-verdicts'];
  const verdicts =
    rawVerdicts &&
    typeof rawVerdicts === 'object' &&
    Object.keys(rawVerdicts).length > 0
      ? (rawVerdicts as Readonly<Record<string, unknown>>)
      : undefined;

  const afterRecordChildren = projectAuthoredNodes(
    value.children,
    suggestions,
    mode
  );
  const children = resolveInlineAuthoredNodes(
    afterRecordChildren,
    mode,
    pendingIds,
    counter,
    verdicts,
    schemaLess
  );

  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (value.roots) {
    nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
    for (const rKey of Object.keys(value.roots)) {
      if (!isSafeObjectKey(rKey) || !Object.hasOwn(value.roots, rKey)) continue;
      const afterRecordRoot = projectAuthoredNodes(
        value.roots[rKey],
        suggestions,
        mode,
        rKey
      );
      nextRoots[rKey] = resolveInlineAuthoredNodes(
        afterRecordRoot,
        mode,
        pendingIds,
        counter,
        verdicts,
        schemaLess
      );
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

function projectBaseAuthoredDocument(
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
  const needsExtended =
    hasExtendedInlineMarks(doc.children) ||
    (doc.roots !== undefined &&
      Object.values(doc.roots).some((nodes) => hasExtendedInlineMarks(nodes)));
  if (!needsExtended) {
    return projectBaseAuthoredDocument(doc, options);
  }
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts = isPlainRec(rawVerdicts) ? rawVerdicts : undefined;
  const suggestions = readSuggestionsFromValue(doc);
  const afterMain = projectAuthoredNodes(
    doc.children,
    suggestions,
    options.projection
  );
  const children = resolveExtendedInlineProjectionNodes(
    afterMain,
    options.projection,
    !options.editor,
    false,
    verdicts
  );
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (doc.roots) {
    nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
    for (const rKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rKey) || !Object.hasOwn(doc.roots, rKey)) continue;
      const afterRoot = projectAuthoredNodes(
        doc.roots[rKey],
        suggestions,
        options.projection,
        rKey
      );
      nextRoots[rKey] = resolveExtendedInlineProjectionNodes(
        afterRoot,
        options.projection,
        !options.editor,
        false,
        verdicts
      );
    }
    pruneHiddenRoots(doc, children, nextRoots);
  }
  const pendingInlineIds = new Set<string>();
  countExtendedPendingInlineIds(
    doc.children,
    undefined,
    [],
    pendingInlineIds,
    verdicts
  );
  if (doc.roots) {
    for (const rKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rKey) || !Object.hasOwn(doc.roots, rKey)) continue;
      countExtendedPendingInlineIds(
        doc.roots[rKey],
        rKey,
        [],
        pendingInlineIds,
        verdicts
      );
    }
  }
  const nextRecords = stripAuthoredRecords(doc.records);
  const nextMeta = doc.meta ? cloneValue(doc.meta) : undefined;
  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: {
      children: children as readonly ElementNode[],
      ...(nextRoots
        ? {
            roots: nextRoots as Readonly<
              Record<string, readonly ElementNode[]>
            >,
          }
        : {}),
      ...(nextRecords ? { records: nextRecords } : {}),
      ...(nextMeta ? { meta: nextMeta } : {}),
    },
    ok: true as const,
    pending: suggestions.length + pendingInlineIds.size,
  });
}

const hasInlineAuthoredCandidate = (nodes: readonly Descendant[]): boolean => {
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    if (
      rec.authored !== undefined ||
      rec.suggestion === true ||
      rec.type === 'suggestion'
    ) {
      return true;
    }
    for (const key of Object.keys(rec)) {
      if (key.startsWith('suggestion_') && rec[key] !== undefined) {
        return true;
      }
    }
    if (isElementNode(node) && hasInlineAuthoredCandidate(node.children)) {
      return true;
    }
  }
  return false;
};

/**
 * Checks whether a document carries any unsettled pending authored suggestions
 * (accounting for `authored-verdicts`, empty marks, element-level suggestions,
 * `records.suggestions`, and named roots).
 */
export function hasPendingAuthoredDocument(doc: DocumentValue): boolean {
  const hasRecordCandidate =
    (doc.records?.suggestions !== undefined &&
      Object.keys(doc.records.suggestions).length > 0) ||
    (doc.records?.['authored-changes'] !== undefined &&
      Object.keys(doc.records['authored-changes']).length > 0) ||
    (doc.records?.['authored-contexts'] !== undefined &&
      Object.keys(doc.records['authored-contexts']).length > 0);

  if (
    !hasRecordCandidate &&
    !hasInlineAuthoredCandidate(doc.children) &&
    !(
      doc.roots &&
      Object.values(doc.roots).some(
        (rootNodes) =>
          Array.isArray(rootNodes) && hasInlineAuthoredCandidate(rootNodes)
      )
    )
  ) {
    return false;
  }

  return projectAuthoredDocument(doc, { projection: 'accepted' }).pending > 0;
}
