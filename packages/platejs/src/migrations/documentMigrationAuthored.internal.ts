import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  ElementApi,
  type ElementNode,
  isSafeObjectKey,
  type Path,
  sameValue,
  TextApi,
  type TextNode,
} from '../core';
import {
  type CompiledMigrationSchema,
  computeDocumentChange,
  type EditorDocumentValue,
  fnv1a64,
  isPlainRecord,
  type StructuralDocumentChange,
} from './migration-schema.internal';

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
  ok: true;
  pending: number;
}>;

type AuthoredProjectionRefusal = Readonly<{
  code?: string;
  diagnostics: readonly AuthoredProjectionDiagnostic[];
  message?: string;
  ok: false;
  pending?: number;
  reason?: string;
}>;

type SuggestionRecord = Readonly<{
  authorId: string;
  createdAt: number;
  data?: Readonly<Record<string, unknown>>;
  groupId?: string;
  id: string;
  kind: 'delete' | 'insert';
  offset: number;
  path: Path;
  root?: string;
  text: string;
}>;

type AuthoredProjectionMode = 'accepted' | 'proposed';

/** The authored capability of a migration target, bound to its schema. */
export type DocumentMigrationAuthored = Readonly<{
  pending: (document: EditorDocumentValue) => number;
  projectDecided: (
    document: EditorDocumentValue,
    projection: AuthoredProjectionMode
  ) => AuthoredDocumentProjection | AuthoredProjectionRefusal;
  repair: (document: EditorDocumentValue) => EditorDocumentValue;
  repairWithChange: (
    document: EditorDocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => Readonly<{
    change: StructuralDocumentChange;
    document: EditorDocumentValue;
  }>;
}>;

const authoredCapabilities = new WeakMap<object, DocumentMigrationAuthored>();

const TRAILING_NUM_RE = /^(.*?)(\d+)$/;

const BLOCK_LIKE_TYPES = new Set([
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

const compareSuggestionIds = (a: string, b: string): number => {
  const ma = TRAILING_NUM_RE.exec(a);
  const mb = TRAILING_NUM_RE.exec(b);

  if (ma && mb && ma[1] === mb[1]) {
    const na = Number(ma[2]);
    const nb = Number(mb[2]);

    if (na !== nb) return na - nb;
  }

  return a < b ? -1 : a > b ? 1 : 0;
};

const isSuggestionRecord = (value: unknown): value is SuggestionRecord => {
  if (!isPlainRecord(value)) return false;

  return (
    typeof value.id === 'string' &&
    (value.kind === 'insert' || value.kind === 'delete') &&
    typeof value.offset === 'number' &&
    Number.isFinite(value.offset) &&
    Array.isArray(value.path) &&
    typeof value.text === 'string'
  );
};

const readSuggestionsFromValue = (
  doc: EditorDocumentValue
): SuggestionRecord[] => {
  const col =
    doc.records && Object.hasOwn(doc.records, 'suggestions')
      ? doc.records.suggestions
      : undefined;

  if (!col) return [];
  const out: SuggestionRecord[] = [];

  for (const key of Object.keys(col)) {
    if (!isSafeObjectKey(key)) continue;
    const item = col[key];

    if (isSuggestionRecord(item) && item.id === key) {
      out.push(item);
    }
  }
  out.sort(
    (a, b) => a.createdAt - b.createdAt || compareSuggestionIds(a.id, b.id)
  );

  return out;
};

const applyLeafRecordSuggestions = (
  baseText: string,
  sugs: readonly SuggestionRecord[]
): string => {
  const len = baseText.length;
  const rawDeletes: Array<{ end: number; start: number }> = [];
  const inserts: Array<{
    readonly clampedOffset: number;
    readonly sug: SuggestionRecord;
  }> = [];

  for (const sug of sugs) {
    const start = Math.max(0, Math.min(Math.floor(sug.offset), len));

    if (sug.kind === 'delete') {
      const end = Math.max(start, Math.min(start + sug.text.length, len));

      if (end > start) rawDeletes.push({ end, start });
    } else if (sug.text.length > 0) {
      inserts.push({ clampedOffset: start, sug });
    }
  }

  rawDeletes.sort((a, b) => a.start - b.start || a.end - b.end);
  const deletes: Array<{ end: number; start: number }> = [];

  for (const del of rawDeletes) {
    const prev = deletes.at(-1);

    if (prev && del.start <= prev.end) {
      if (del.end > prev.end) prev.end = del.end;
    } else {
      deletes.push(del);
    }
  }

  inserts.sort(
    (a, b) =>
      a.clampedOffset - b.clampedOffset ||
      a.sug.createdAt - b.sug.createdAt ||
      compareSuggestionIds(a.sug.id, b.sug.id)
  );

  let out = '';
  let pos = 0;
  let delIdx = 0;
  let insIdx = 0;

  while (pos <= len) {
    while (insIdx < inserts.length && inserts[insIdx].clampedOffset === pos) {
      out += inserts[insIdx].sug.text;
      insIdx += 1;
    }
    if (pos === len) break;

    while (delIdx < deletes.length && deletes[delIdx].end <= pos) {
      delIdx += 1;
    }
    const activeDel = deletes[delIdx];
    const nextIns =
      insIdx < inserts.length ? inserts[insIdx].clampedOffset : len;

    if (activeDel && activeDel.start <= pos && pos < activeDel.end) {
      pos = Math.min(activeDel.end, nextIns);
    } else {
      const nextDelStart = activeDel ? activeDel.start : len;
      const stop = Math.min(len, nextIns, nextDelStart);
      const endPos = stop > pos ? stop : pos + 1;

      out += baseText.slice(pos, endPos);
      pos = endPos;
    }
  }

  return out;
};

const applyRecordSuggestionsAtPath = (
  nodes: readonly Descendant[],
  path: Path,
  depth: number,
  sugs: readonly SuggestionRecord[],
  clonedSet: WeakSet<object>
): Descendant[] => {
  const idx = path[depth];

  if (idx === undefined || idx < 0 || idx >= nodes.length) {
    return [...nodes];
  }
  const target = nodes[idx];
  const nextList = clonedSet.has(nodes) ? (nodes as Descendant[]) : [...nodes];

  clonedSet.add(nextList);

  if (depth === path.length - 1) {
    if (!TextApi.isText(target)) return nextList;
    const nextLeaf = clonedSet.has(target)
      ? (target as TextNode & { text: string })
      : (cloneValue(target) as TextNode & { text: string });

    clonedSet.add(nextLeaf);
    nextLeaf.text = applyLeafRecordSuggestions(nextLeaf.text, sugs);
    nextList[idx] = nextLeaf;

    return nextList;
  }

  if (!ElementApi.isElement(target)) return nextList;
  const nextChildren = applyRecordSuggestionsAtPath(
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

  clonedSet.add(nextEl);
  nextList[idx] = nextEl;

  return nextList;
};

const projectRecordSuggestionNodes = (
  nodes: readonly Descendant[],
  suggestions: readonly SuggestionRecord[],
  mode: AuthoredProjectionMode,
  targetRoot?: string
): Descendant[] => {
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
    base = applyRecordSuggestionsAtPath(base, path, 0, sugs, clonedSet);
  }

  return base;
};

const isReviewMarkKey = (key: string): boolean =>
  key === 'authored' || key === 'suggestion' || key.startsWith('suggestion_');

const isAuthoredMarkSettled = (
  entry: Readonly<Record<string, unknown>>,
  verdicts: Readonly<Record<string, unknown>> | undefined
): boolean => {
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
    (changeId !== undefined && Object.hasOwn(verdicts, changeId)) ||
    (groupId !== undefined && Object.hasOwn(verdicts, groupId))
  );
};

const getAuthoredEntries = (
  node: Readonly<Record<string, unknown>>,
  verdicts?: Readonly<Record<string, unknown>>
): Array<Record<string, unknown>> => {
  const { authored } = node;

  if (!Array.isArray(authored)) return [];
  const out: Array<Record<string, unknown>> = [];

  for (const item of authored) {
    if (!isPlainRecord(item)) continue;
    if (isAuthoredMarkSettled(item, verdicts)) continue;
    out.push(item);
  }

  return out;
};

const stripInlineAuthoredProps = (
  node: Readonly<Record<string, unknown>>,
  omitChildren = false
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(node)) {
    if (!isSafeObjectKey(key)) continue;
    if (omitChildren && key === 'children') continue;
    if (isReviewMarkKey(key)) continue;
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

  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
  }

  return true;
};

const coalesceTextLeaves = (nodes: Descendant[]): Descendant[] => {
  if (nodes.length <= 1) return nodes;
  let merged: Descendant[] | null = null;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const prev = merged ? merged.at(-1) : i > 0 ? nodes[i - 1] : undefined;

    if (
      prev &&
      TextApi.isText(prev) &&
      TextApi.isText(node) &&
      sameTextMarks(prev, node)
    ) {
      merged ??= nodes.slice(0, i);
      merged[merged.length - 1] = {
        ...prev,
        text: prev.text + node.text,
      };
      continue;
    }
    if (merged) {
      merged.push(node);
    }
  }

  return merged ?? nodes;
};

const collectInlineMarkInfo = (
  node: Readonly<Record<string, unknown>>,
  namedPendingIds: Set<string>,
  anonCount: { value: number },
  verdicts?: Readonly<Record<string, unknown>>
) => {
  const entries = getAuthoredEntries(node, verdicts);
  let hasInsert = false;
  let hasDelete = false;
  let hasWrap = false;
  let hasUnwrap = false;
  let hasJoin = false;
  let hasSplit = false;
  const revertEntries: Array<Record<string, unknown>> = [];

  for (const entry of entries) {
    const { kind } = entry;

    if (kind === 'insert') hasInsert = true;
    else if (kind === 'delete') hasDelete = true;
    else if (kind === 'wrap') hasWrap = true;
    else if (kind === 'unwrap') hasUnwrap = true;
    else if (kind === 'join') hasJoin = true;
    else if (kind === 'split') hasSplit = true;
    else if (kind === 'format' || kind === 'update') {
      revertEntries.push(entry);
    }

    if (
      kind === 'insert' ||
      kind === 'delete' ||
      kind === 'format' ||
      kind === 'update' ||
      kind === 'unwrap' ||
      kind === 'wrap' ||
      kind === 'split' ||
      kind === 'join'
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
    if (!isPlainRecord(entry)) continue;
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
  if (ElementApi.isElement(node) && node.type === 'suggestion') {
    hasInsert = true;
    anonCount.value += 1;
  }

  return {
    entries,
    hasDelete,
    hasInsert,
    hasJoin,
    hasSplit,
    hasUnwrap,
    hasWrap,
    revertEntries,
  };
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

      if (prevVal === undefined) {
        delete target[entry.key];
      } else {
        target[entry.key] = cloneValue(prevVal);
      }
    } else if (isPlainRecord(entry.prev)) {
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
};

const countDescendantInlinePending = (
  nodes: readonly Descendant[],
  namedPendingIds: Set<string>,
  anonCount: { value: number },
  verdicts?: Readonly<Record<string, unknown>>
): void => {
  for (const node of nodes) {
    collectInlineMarkInfo(node, namedPendingIds, anonCount, verdicts);
    if (ElementApi.isElement(node)) {
      countDescendantInlinePending(
        node.children,
        namedPendingIds,
        anonCount,
        verdicts
      );
    }
  }
};

const resolveInlineAuthoredNodes = (
  nodes: readonly Descendant[],
  mode: AuthoredProjectionMode,
  namedPendingIds: Set<string>,
  anonCount: { value: number },
  verdicts?: Readonly<Record<string, unknown>>
): Descendant[] => {
  const out: Descendant[] = [];

  for (const node of nodes) {
    const {
      entries,
      hasDelete,
      hasInsert,
      hasJoin,
      hasSplit,
      hasUnwrap,
      hasWrap,
      revertEntries,
    } = collectInlineMarkInfo(node, namedPendingIds, anonCount, verdicts);

    if (
      (mode === 'accepted' && hasInsert) ||
      (mode === 'proposed' && hasDelete)
    ) {
      if (ElementApi.isElement(node)) {
        countDescendantInlinePending(
          node.children,
          namedPendingIds,
          anonCount,
          verdicts
        );
      }
      continue;
    }

    if (TextApi.isText(node)) {
      const cleaned = stripInlineAuthoredProps(node);

      if (mode === 'accepted' && revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      out.push(cleaned as TextNode);
      continue;
    }

    if (ElementApi.isElement(node)) {
      const hadInlineChild =
        node.children.some((c) => TextApi.isText(c)) ||
        BLOCK_LIKE_TYPES.has(node.type);
      const nextChildren = resolveInlineAuthoredNodes(
        node.children,
        mode,
        namedPendingIds,
        anonCount,
        verdicts
      );

      if (
        (mode === 'accepted' && hasWrap) ||
        (mode === 'proposed' && hasUnwrap)
      ) {
        out.push(...nextChildren);
        continue;
      }

      if (node.children.length > 0 && nextChildren.length === 0) {
        if (hadInlineChild) {
          nextChildren.push({ text: '' });
        } else {
          continue;
        }
      }

      const prevOut = out.at(-1);

      if (
        ((mode === 'accepted' && hasSplit) ||
          (mode === 'proposed' && hasJoin)) &&
        prevOut &&
        ElementApi.isElement(prevOut)
      ) {
        const mergedChildren = coalesceTextLeaves([
          ...prevOut.children,
          ...nextChildren,
        ]);

        out[out.length - 1] = { ...prevOut, children: mergedChildren };
        continue;
      }

      const cleaned = stripInlineAuthoredProps(node, true);

      if (mode === 'accepted' && revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      if (mode === 'proposed') {
        for (const entry of entries) {
          if (
            entry.kind === 'format' &&
            (entry.key === 'columnWidths' || entry.key === 'colSizes') &&
            isPlainRecord(entry.write)
          ) {
            if (entry.write.kind === 'set') {
              cleaned[entry.key] = cloneValue(entry.write.value);
            } else if (entry.write.kind === 'unset') {
              delete cleaned[entry.key];
            }
          }
        }
      }
      cleaned.children = nextChildren;
      out.push(cleaned as ElementNode);
    }
  }

  return coalesceTextLeaves(out);
};

const stripAuthoredRecords = (
  records: EditorDocumentValue['records']
): EditorDocumentValue['records'] => {
  if (!records) return undefined;
  const next = Object.create(null) as Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  >;
  let count = 0;

  for (const col of Object.keys(records)) {
    if (!isSafeObjectKey(col) || !Object.hasOwn(records, col)) continue;
    if (col === 'suggestions' || col.startsWith('authored-')) continue;
    next[col] = cloneValue(records[col]);
    count += 1;
  }

  return count > 0 ? next : undefined;
};

const projectMigrationAuthoredDocument = (
  doc: EditorDocumentValue,
  projection: AuthoredProjectionMode
): AuthoredDocumentProjection => {
  const suggestions = readSuggestionsFromValue(doc);
  const namedPendingIds = new Set<string>();
  const anonCount = { value: 0 };
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts =
    rawVerdicts &&
    typeof rawVerdicts === 'object' &&
    Object.keys(rawVerdicts).length > 0
      ? rawVerdicts
      : undefined;

  const afterRecordChildren = projectRecordSuggestionNodes(
    doc.children,
    suggestions,
    projection
  );
  const children = resolveInlineAuthoredNodes(
    afterRecordChildren,
    projection,
    namedPendingIds,
    anonCount,
    verdicts
  );

  let nextRoots: Record<string, readonly ElementNode[]> | undefined;

  if (doc.roots) {
    nextRoots = Object.create(null) as Record<string, readonly ElementNode[]>;
    for (const rKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rKey) || !Object.hasOwn(doc.roots, rKey)) continue;
      const afterRecordRoot = projectRecordSuggestionNodes(
        doc.roots[rKey],
        suggestions,
        projection,
        rKey
      );

      nextRoots[rKey] = resolveInlineAuthoredNodes(
        afterRecordRoot,
        projection,
        namedPendingIds,
        anonCount,
        verdicts
      ) as readonly ElementNode[];
    }
  }

  const nextRecords = stripAuthoredRecords(doc.records);
  const nextMeta = doc.meta ? cloneValue(doc.meta) : undefined;

  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: {
      children: children as readonly ElementNode[],
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(nextRecords ? { records: nextRecords } : {}),
      ...(nextMeta ? { meta: nextMeta } : {}),
    },
    ok: true as const,
    pending: suggestions.length + namedPendingIds.size + anonCount.value,
  });
};

const collectPendingChangeIds = (doc: EditorDocumentValue): Set<string> => {
  const ids = new Set<string>();
  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      const marks = (node as { authored?: unknown }).authored;

      if (Array.isArray(marks)) {
        for (const m of marks) {
          if (m && typeof m === 'object') {
            const change =
              typeof (m as { change?: unknown }).change === 'string'
                ? (m as { change: string }).change
                : typeof (m as { id?: unknown }).id === 'string'
                  ? (m as { id: string }).id
                  : undefined;

            if (change) ids.add(change);
          }
        }
      }
      if (ElementApi.isElement(node)) visit(node.children);
    }
  };

  visit(doc.children);
  for (const rootChildren of Object.values(doc.roots ?? {})) {
    visit(rootChildren);
  }
  const suggestions = doc.records?.suggestions;

  if (suggestions && typeof suggestions === 'object') {
    for (const key of Object.keys(suggestions)) ids.add(key);
  }

  return ids;
};

const isPendingDeletedBlock = (node: Descendant): boolean => {
  if (!ElementApi.isElement(node)) return false;
  const marks = (node as { authored?: unknown }).authored;

  return (
    Array.isArray(marks) &&
    marks.some(
      (m) =>
        m &&
        typeof m === 'object' &&
        (m as { kind?: unknown }).kind === 'delete'
    )
  );
};

const repairAuthoredDocument = (
  document: EditorDocumentValue,
  schema: CompiledMigrationSchema,
  options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
): EditorDocumentValue => {
  const allMainDeleted =
    document.children.length > 0 &&
    document.children.every(isPendingDeletedBlock);

  if (!allMainDeleted) return document;

  const existingReserves = document.records?.['authored-reserves'];

  if (existingReserves && Object.keys(existingReserves).length > 0) {
    return document;
  }

  const prefix = fnv1a64(
    `reserve:${schema.identity().id ?? 'doc'}:${document.children.length}`
  )
    .toString(36)
    .padStart(8, '0');
  const reserveId =
    options?.elementIds === 'fill' ? 'fill.reserve.0' : `${prefix}.r0`;
  const spareNode = {
    children: [{ text: '' }],
    id: reserveId,
    type: 'paragraph',
  };

  return {
    ...document,
    records: {
      ...document.records,
      'authored-reserves': {
        main: {
          node: spareNode,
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
      projectDecided: (document, projection) =>
        projectMigrationAuthoredDocument(document, projection),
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
