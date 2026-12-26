import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isSafeObjectKey,
  sameValue,
  type TextNode,
  isElementNode,
  isTextNode,
} from '../core';
import { cloneRecordSet } from '../core/clone';
import {
  fnv1a64,
  isPlainRecord,
  readNamedRootChildren,
} from './migration-envelope.internal';
import type { CompiledMigrationSchema } from './migration-schema-types.internal';
import {
  computeDocumentChange,
  type StructuralDocumentChange,
} from './migration-selection-map.internal';

export type AuthoredMark = Readonly<{
  at?: number;
  author: string;
  authorId?: string;
  change?: string;
  createdAt?: number;
  groupId?: string;
  id?: string;
  key?: string;
  kind: 'delete' | 'format' | 'insert' | 'join' | 'split' | 'unwrap' | 'update';
  move?: string;
}>;

type AuthoredProjectionDiagnostic = Readonly<{
  code?: string;
  message: string;
  severity?: 'error' | 'info' | 'warning';
}>;

type AuthoredDocumentProjection = Readonly<{
  diagnostics: readonly AuthoredProjectionDiagnostic[];
  document: DocumentValue & {
    readonly children: readonly ElementNode[];
    readonly roots?: Readonly<Record<string, readonly ElementNode[]>>;
  };
  ok: boolean;
}>;

/** The authored capability of a migration target, bound to its schema. */
export type DocumentMigrationAuthored = Readonly<{
  pending: (document: DocumentValue) => number;
  projectDecided: (
    document: DocumentValue,
    projection: 'accepted'
  ) => AuthoredDocumentProjection;
  repair: (document: DocumentValue) => DocumentValue;
  repairWithChange: (
    document: DocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => Readonly<{
    change: StructuralDocumentChange;
    document: DocumentValue;
  }>;
}>;

const authoredCapabilities = new WeakMap<object, DocumentMigrationAuthored>();

const BLOCK_LIKE_TYPES = new Set(
  'blockquote callout code_block h1 h2 h3 h4 h5 h6 heading li list_item p paragraph td th'.split(
    ' '
  )
);

const isReviewMarkKey = (key: string): boolean =>
  key === 'authored' || key === 'suggestion' || key.startsWith('suggestion_');

const isAuthoredMarkSettled = (
  entry: Readonly<Record<string, unknown>>,
  verdicts: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (!verdicts) return false;
  const changeId =
    (typeof entry.change === 'string' && entry.change) ||
    (typeof entry.id === 'string' && entry.id) ||
    undefined;
  const groupId =
    (typeof entry.groupId === 'string' && entry.groupId) || undefined;

  return (
    (changeId !== undefined && Object.hasOwn(verdicts, changeId)) ||
    (groupId !== undefined && Object.hasOwn(verdicts, groupId))
  );
};

const stripInlineAuthoredProps = (
  node: Readonly<Record<string, unknown>>,
  omitChildren = false
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(node)) {
    if (!isSafeObjectKey(key) || isReviewMarkKey(key)) continue;
    if (omitChildren && key === 'children') continue;
    out[key] = cloneValue(node[key]);
  }

  return out;
};

const sameTextMarks = (a: TextNode, b: TextNode): boolean => {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );

  return (
    aKeys.length === bKeys.length &&
    aKeys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
  );
};

const coalesceTextLeaves = (nodes: Descendant[]): Descendant[] => {
  if (nodes.length <= 1) return nodes;
  let merged: Descendant[] | null = null;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const prev = merged ? merged.at(-1) : i > 0 ? nodes[i - 1] : undefined;

    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(node) &&
      sameTextMarks(prev, node)
    ) {
      merged ??= nodes.slice(0, i);
      merged[merged.length - 1] = { ...prev, text: prev.text + node.text };
      continue;
    }
    if (merged) merged.push(node);
  }

  return merged ?? nodes;
};

const collectAcceptedMarkInfo = (
  node: Readonly<Record<string, unknown>>,
  verdicts?: Readonly<Record<string, unknown>>
) => {
  let hasInsert = false;
  let hasDelete = false;
  let hasWrap = false;
  let hasSplit = false;
  const revertEntries: Array<Record<string, unknown>> = [];

  if (Array.isArray(node.authored)) {
    for (const item of node.authored) {
      if (!isPlainRecord(item) || isAuthoredMarkSettled(item, verdicts)) {
        continue;
      }
      if (item.kind === 'insert') hasInsert = true;
      else if (item.kind === 'delete') hasDelete = true;
      else if (item.kind === 'wrap') hasWrap = true;
      else if (item.kind === 'split') hasSplit = true;
      else if (item.kind === 'format' || item.kind === 'update') {
        revertEntries.push(item);
      }
    }
  }

  let hasBareSuggestion = node.suggestion === true;

  for (const key of Object.keys(node)) {
    if (!key.startsWith('suggestion_')) continue;
    const entry = node[key];

    if (entry === true) hasBareSuggestion = true;
    else if (isPlainRecord(entry)) {
      if (entry.type === 'insert') hasInsert = true;
      else if (entry.type === 'delete') hasDelete = true;
    }
  }
  if (hasBareSuggestion && !hasDelete) hasInsert = true;
  if (isElementNode(node) && node.type === 'suggestion') hasInsert = true;

  return { hasInsert, hasSplit, hasWrap, revertEntries };
};

const assignOrDelete = (
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void => {
  if (value === undefined) delete target[key];
  else target[key] = cloneValue(value);
};

const applyAcceptedReverts = (
  target: Record<string, unknown>,
  revertEntries: ReadonlyArray<Record<string, unknown>>
): void => {
  for (let i = revertEntries.length - 1; i >= 0; i -= 1) {
    const entry = revertEntries[i];

    if (typeof entry.key === 'string' && isSafeObjectKey(entry.key)) {
      if (entry.key === 'children' || entry.key === 'text') continue;
      const prevVal = Object.hasOwn(entry, 'before')
        ? entry.before
        : isPlainRecord(entry.prev) && Object.hasOwn(entry.prev, entry.key)
          ? entry.prev[entry.key]
          : undefined;

      assignOrDelete(target, entry.key, prevVal);
    } else if (isPlainRecord(entry.prev)) {
      for (const k of Object.keys(entry.prev)) {
        if (!isSafeObjectKey(k) || k === 'children' || k === 'text') continue;
        assignOrDelete(target, k, entry.prev[k]);
      }
    }
  }
};

const resolveAcceptedInlineNodes = (
  nodes: readonly Descendant[],
  verdicts?: Readonly<Record<string, unknown>>
): Descendant[] => {
  const out: Descendant[] = [];

  for (const node of nodes) {
    const { hasInsert, hasSplit, hasWrap, revertEntries } =
      collectAcceptedMarkInfo(node, verdicts);

    if (hasInsert) continue;

    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(node);

      if (revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      out.push(cleaned as TextNode);
      continue;
    }

    if (isElementNode(node)) {
      const hadInlineChild =
        node.children.some((c) => isTextNode(c)) ||
        BLOCK_LIKE_TYPES.has(node.type);
      const nextChildren = resolveAcceptedInlineNodes(node.children, verdicts);

      if (hasWrap) {
        out.push(...nextChildren);
        continue;
      }
      if (node.children.length > 0 && nextChildren.length === 0) {
        if (hadInlineChild) nextChildren.push({ text: '' });
        else continue;
      }

      const prevOut = out.at(-1);

      if (hasSplit && prevOut && isElementNode(prevOut)) {
        out[out.length - 1] = {
          ...prevOut,
          children: coalesceTextLeaves([...prevOut.children, ...nextChildren]),
        };
        continue;
      }

      const cleaned = stripInlineAuthoredProps(node, true);

      if (revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      cleaned.children = nextChildren;
      out.push(cleaned as ElementNode);
    }
  }

  return coalesceTextLeaves(out);
};

const stripAuthoredRecords = (
  records: DocumentValue['records']
): DocumentValue['records'] => {
  if (!records) return undefined;
  const next = Object.create(null) as Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  >;
  let count = 0;

  for (const col of Object.keys(records)) {
    if (
      !isSafeObjectKey(col) ||
      col === 'suggestions' ||
      col.startsWith('authored-')
    ) {
      continue;
    }
    next[col] = cloneRecordSet(records[col]);
    count += 1;
  }

  return count > 0 ? next : undefined;
};

const projectAcceptedAuthoredDocument = (
  doc: DocumentValue
): AuthoredDocumentProjection => {
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts =
    rawVerdicts && Object.keys(rawVerdicts).length > 0
      ? rawVerdicts
      : undefined;
  const children = resolveAcceptedInlineNodes(doc.children, verdicts);
  let nextRoots: Record<string, readonly ElementNode[]> | undefined;

  if (doc.roots) {
    nextRoots = Object.create(null) as Record<string, readonly ElementNode[]>;
    for (const rKey of Object.keys(doc.roots)) {
      const rootChildren = isSafeObjectKey(rKey)
        ? readNamedRootChildren(doc.roots, rKey)
        : undefined;

      if (rootChildren) {
        nextRoots[rKey] = resolveAcceptedInlineNodes(
          rootChildren,
          verdicts
        ) as readonly ElementNode[];
      }
    }
  }

  const nextRecords = stripAuthoredRecords(doc.records);

  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: {
      children: children as readonly ElementNode[],
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(nextRecords ? { records: nextRecords } : {}),
      ...(doc.meta ? { meta: cloneValue(doc.meta) } : {}),
    },
    ok: true,
  });
};

const collectPendingChangeIds = (doc: DocumentValue): Set<string> => {
  const ids = new Set<string>();
  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      const marks = (node as { authored?: unknown }).authored;

      if (Array.isArray(marks)) {
        for (const m of marks) {
          if (!isPlainRecord(m)) continue;
          const change =
            typeof m.change === 'string'
              ? m.change
              : typeof m.id === 'string'
                ? m.id
                : undefined;

          if (change) ids.add(change);
        }
      }
      if (isElementNode(node)) visit(node.children);
    }
  };

  visit(doc.children);
  for (const rootChildren of Object.values(doc.roots ?? {})) {
    visit(rootChildren);
  }
  for (const key of Object.keys(doc.records?.suggestions ?? {})) ids.add(key);

  return ids;
};

const isPendingDeletedBlock = (node: Descendant): boolean => {
  if (!isElementNode(node)) return false;
  const marks = (node as { authored?: unknown }).authored;

  return (
    Array.isArray(marks) &&
    marks.some((m) => isPlainRecord(m) && m.kind === 'delete')
  );
};

const repairAuthoredDocument = (
  document: DocumentValue,
  schema: CompiledMigrationSchema,
  options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
): DocumentValue => {
  if (
    document.children.length === 0 ||
    !document.children.every(isPendingDeletedBlock)
  ) {
    return document;
  }
  const existingReserves = document.records?.['authored-reserves'];

  if (existingReserves && Object.keys(existingReserves).length > 0) {
    return document;
  }
  const reserveId =
    options?.elementIds === 'fill'
      ? 'fill.reserve.0'
      : `${fnv1a64(
          `reserve:${schema.identity().id ?? 'doc'}:${document.children.length}`
        )
          .toString(36)
          .padStart(8, '0')}.r0`;

  return {
    ...document,
    records: {
      ...document.records,
      'authored-reserves': {
        main: {
          node: { children: [{ text: '' }], id: reserveId, type: 'paragraph' },
          root: 'main',
        },
      },
    },
  };
};

export const registerDocumentMigrationAuthoredCapability = (
  target: object,
  schema: CompiledMigrationSchema
): void => {
  authoredCapabilities.set(
    target,
    Object.freeze({
      pending: (document) => collectPendingChangeIds(document).size,
      projectDecided: (document) => projectAcceptedAuthoredDocument(document),
      repair: (document) =>
        repairAuthoredDocument(document, schema, { elementIds: 'mint' }),
      repairWithChange: (document, options) => {
        const repaired = repairAuthoredDocument(document, schema, {
          elementIds: options?.elementIds ?? 'mint',
        });

        return {
          change: computeDocumentChange(document, repaired),
          document: repaired,
        };
      },
    })
  );
};

/** The target's authored capability, when it installs the authored plugin. */
export const findDocumentMigrationAuthoredCapability = (target: object) =>
  authoredCapabilities.get(target);

export const getDocumentMigrationAuthoredCapability = (
  target: object
): DocumentMigrationAuthored => {
  const capability = authoredCapabilities.get(target);

  if (!capability) {
    throw new Error(
      'Persisted authored metadata requires the authored plugin in the migration target.'
    );
  }

  return capability;
};
