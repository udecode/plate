import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
} from '../core';
import { cloneRecords, cloneRecordSet } from '../core/clone';
import {
  countExtendedPendingInlineIds,
  hasExtendedInlineMarks,
  resolveExtendedInlineProjectionNodes,
} from './projection-extended';
import { resolveInlineAuthoredNodes } from './projection-inline';
import type {
  AuthoredDocumentProjection,
  AuthoredFormatProjection,
  AuthoredProjectionRefusal,
} from './types';
import { forEachDocRoot, getDocVerdicts } from './verdict-helpers';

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
  mode: AuthoredFormatProjection,
  pendingIds: Set<string>,
  counter: { value: number },
  verdicts: Readonly<Record<string, unknown>> | undefined,
  useExtended?: boolean,
  schemaLess = false
): Descendant[] {
  const extended = useExtended ?? hasExtendedInlineMarks(nodes);
  return extended
    ? resolveExtendedInlineProjectionNodes(
        nodes,
        mode,
        schemaLess,
        false,
        verdicts
      )
    : resolveInlineAuthoredNodes(
        nodes,
        mode,
        pendingIds,
        counter,
        verdicts,
        schemaLess
      );
}

export function projectDocumentAuthored(
  value: DocumentValue,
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
      mode,
      pendingIds,
      counter,
      verdicts,
      needsExtended,
      schemaLess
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
 * across inline `authored` marks without mutating the input document.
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
  const { document: projected, inlinePending } = projectDocumentAuthored(
    doc,
    options.projection,
    true,
    !options.editor
  );
  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: projected as AuthoredDocumentProjection['document'],
    ok: true as const,
    pending: inlinePending,
  });
}

const hasInlineAuthoredCandidate = (nodes: readonly Descendant[]): boolean =>
  nodes.some((node) => {
    const rec = node as Record<string, unknown>;
    return (
      rec.authored !== undefined ||
      (isElementNode(node) && hasInlineAuthoredCandidate(node.children))
    );
  });

/**
 * Checks whether a document carries any unsettled pending inline authored marks
 * (accounting for `authored-verdicts` and named roots).
 */
export function hasPendingAuthoredDocument(doc: DocumentValue): boolean {
  let hasCandidate = (['authored-changes', 'authored-contexts'] as const).some(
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
