import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getNodeAt,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  type TextNode,
} from '../core';

export interface SuggestionRecord {
  readonly authorId: string;
  readonly createdAt: number;
  readonly id: string;
  readonly kind: 'delete' | 'insert';
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
}

/** Projection target for `projectAuthoredDocument`: `'proposed'` applies pending suggestions, `'accepted'` drops them. */
export type AuthoredFormatProjection = 'accepted' | 'proposed';

/** Result returned by `projectAuthoredDocument`. */
export interface AuthoredDocumentProjection {
  readonly diagnostics: readonly never[];
  readonly document: DocumentValue;
  readonly ok: true;
  readonly pending: number;
}

const TRAILING_NUM_RE = /^(.*?)(\d+)$/;

/** Compares suggestion IDs using numeric order on trailing digits (sug_a_2 < sug_a_10). */
export function compareSuggestionIds(a: string, b: string): number {
  const ma = TRAILING_NUM_RE.exec(a);
  const mb = TRAILING_NUM_RE.exec(b);
  if (ma && mb && ma[1] === mb[1]) {
    const na = Number(ma[2]);
    const nb = Number(mb[2]);
    if (na !== nb) return na - nb;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function isSuggestionRecord(v: unknown): v is SuggestionRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    (r.kind === 'insert' || r.kind === 'delete') &&
    typeof r.offset === 'number' &&
    Array.isArray(r.path) &&
    typeof r.text === 'string'
  );
}

export const AUTHORED_EVENTS_COLLECTION = 'authored-events';
export const LEGACY_SUGGESTIONS_COLLECTION = 'suggestions';

export function isSuggestionCollection(collection: string): boolean {
  return (
    collection === AUTHORED_EVENTS_COLLECTION ||
    collection === LEGACY_SUGGESTIONS_COLLECTION
  );
}

export function findSuggestionCollection(
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined,
  id: string
): string {
  if (
    records &&
    Object.hasOwn(records, LEGACY_SUGGESTIONS_COLLECTION) &&
    Object.hasOwn(records[LEGACY_SUGGESTIONS_COLLECTION], id)
  ) {
    return LEGACY_SUGGESTIONS_COLLECTION;
  }
  return AUTHORED_EVENTS_COLLECTION;
}

export function readSuggestionsFromRecords(
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): SuggestionRecord[] {
  if (!records) return [];
  const out: SuggestionRecord[] = [];
  const seen = new Set<string>();
  for (const colName of [
    AUTHORED_EVENTS_COLLECTION,
    LEGACY_SUGGESTIONS_COLLECTION,
  ]) {
    if (!Object.hasOwn(records, colName)) continue;
    const col = records[colName];
    if (!col) continue;
    for (const k of Object.keys(col)) {
      if (!isSafeObjectKey(k)) continue;
      const item = col[k];
      if (isSuggestionRecord(item) && !seen.has(item.id)) {
        seen.add(item.id);
        out.push(item);
      }
    }
  }
  out.sort(
    (a, b) => a.createdAt - b.createdAt || compareSuggestionIds(a.id, b.id)
  );
  return out;
}

export function readSuggestionsFromValue(
  value: DocumentValue
): SuggestionRecord[] {
  return readSuggestionsFromRecords(value.records);
}

function isPlainRec(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface InlineMarkInfo {
  readonly hasDelete: boolean;
  readonly hasInsert: boolean;
  readonly revertProps: ReadonlyArray<Record<string, unknown>>;
}

function collectInlineMarkKinds(
  node: Record<string, unknown>,
  pendingIds: Set<string>,
  counter: { value: number }
): InlineMarkInfo {
  let hasInsert = false;
  let hasDelete = false;
  const revertProps: Array<Record<string, unknown>> = [];

  const { authored } = node;
  if (Array.isArray(authored)) {
    for (const entry of authored) {
      if (!isPlainRec(entry)) continue;
      if (entry.kind === 'insert') hasInsert = true;
      else if (entry.kind === 'delete') hasDelete = true;
      else if (entry.kind === 'update') {
        const prev = isPlainRec(entry.prev)
          ? entry.prev
          : isPlainRec(entry.previousProperties)
            ? entry.previousProperties
            : isPlainRec(entry.properties)
              ? entry.properties
              : null;
        if (prev) {
          revertProps.push(prev);
        } else if (isPlainRec(entry.next)) {
          const unset: Record<string, unknown> = {};
          for (const k of Object.keys(entry.next)) {
            if (isSafeObjectKey(k)) unset[k] = undefined;
          }
          revertProps.push(unset);
        }
      }
      if (
        entry.kind === 'insert' ||
        entry.kind === 'delete' ||
        entry.kind === 'update'
      ) {
        let id: string;
        if (typeof entry.id === 'string' && entry.id.length > 0) {
          id = `authored:${entry.id}`;
        } else {
          id = `authored:#${counter.value}`;
          counter.value += 1;
        }
        pendingIds.add(id);
      }
    }
  }

  for (const key of Object.keys(node)) {
    if (!key.startsWith('suggestion_')) continue;
    const entry = node[key];
    if (!isPlainRec(entry)) continue;
    if (entry.type === 'insert') {
      hasInsert = true;
      pendingIds.add(`legacy:${key}`);
    } else if (entry.type === 'delete') {
      hasDelete = true;
      pendingIds.add(`legacy:${key}`);
    } else if (entry.type === 'update') {
      pendingIds.add(`legacy:${key}`);
      if (isPlainRec(entry.properties)) {
        revertProps.push(entry.properties);
      }
      if (isPlainRec(entry.newProperties)) {
        const unset: Record<string, unknown> = {};
        const prevMap = isPlainRec(entry.properties) ? entry.properties : null;
        for (const k of Object.keys(entry.newProperties)) {
          if (isSafeObjectKey(k) && (!prevMap || !Object.hasOwn(prevMap, k))) {
            unset[k] = undefined;
          }
        }
        if (Object.keys(unset).length > 0) revertProps.push(unset);
      }
    }
  }

  return { hasDelete, hasInsert, revertProps };
}

function applyRevertProps(
  target: Record<string, unknown>,
  revertProps: ReadonlyArray<Record<string, unknown>>
): void {
  for (const patch of revertProps) {
    for (const k of Object.keys(patch)) {
      if (!isSafeObjectKey(k) || k === 'children' || k === 'text') continue;
      const val = patch[k];
      if (val === undefined) {
        delete target[k];
      } else {
        target[k] = cloneValue(val);
      }
    }
  }
}

function stripInlineAuthoredProps(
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

function resolveInlineAuthoredNodes(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  pendingIds: Set<string>,
  counter: { value: number }
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const rec = node as unknown as Record<string, unknown>;
    const { hasDelete, hasInsert, revertProps } = collectInlineMarkKinds(
      rec,
      pendingIds,
      counter
    );
    if (mode === 'accepted' && hasInsert) continue;
    if (mode === 'proposed' && hasDelete) continue;

    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(rec);
      if (mode === 'accepted' && revertProps.length > 0) {
        applyRevertProps(cleaned, revertProps);
      }
      out.push(cleaned as unknown as TextNode);
      continue;
    }

    if (isElementNode(node)) {
      const hadTextLeaf = node.children.some((c) => isTextNode(c));
      const nextChildren = resolveInlineAuthoredNodes(
        node.children,
        mode,
        pendingIds,
        counter
      );
      if (node.children.length > 0 && nextChildren.length === 0) {
        if (hadTextLeaf) {
          nextChildren.push({ text: '' });
        } else {
          continue;
        }
      }
      const cleaned = stripInlineAuthoredProps(rec, true);
      if (mode === 'accepted' && revertProps.length > 0) {
        applyRevertProps(cleaned, revertProps);
      }
      cleaned.children = nextChildren;
      out.push(cleaned as unknown as ElementNode);
    }
  }
  return out;
}

function applyLeafSuggestionsProposed(
  baseText: string,
  sugs: readonly SuggestionRecord[]
): string {
  const len = baseText.length;
  const rawDeletes: Array<{ end: number; start: number }> = [];
  const inserts: SuggestionRecord[] = [];

  for (const sug of sugs) {
    const start = Math.max(0, Math.min(sug.offset, len));
    if (sug.kind === 'delete') {
      const end = Math.max(start, Math.min(start + sug.text.length, len));
      if (end > start) rawDeletes.push({ end, start });
    } else {
      inserts.push(sug);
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
      a.offset - b.offset ||
      a.createdAt - b.createdAt ||
      compareSuggestionIds(a.id, b.id)
  );

  let out = '';
  let pos = 0;
  let delIdx = 0;
  let insIdx = 0;

  while (pos <= len) {
    while (insIdx < inserts.length) {
      const insOffset = Math.max(0, Math.min(inserts[insIdx].offset, len));
      if (insOffset !== pos) break;
      out += inserts[insIdx].text;
      insIdx += 1;
    }
    if (pos === len) break;

    while (delIdx < deletes.length && deletes[delIdx].end <= pos) {
      delIdx += 1;
    }

    const activeDel = deletes[delIdx];
    const nextIns =
      insIdx < inserts.length
        ? Math.max(0, Math.min(inserts[insIdx].offset, len))
        : len;

    if (activeDel && activeDel.start <= pos && pos < activeDel.end) {
      pos = Math.min(activeDel.end, nextIns);
    } else {
      const nextDelStart = activeDel ? activeDel.start : len;
      const stop = Math.min(len, nextIns, nextDelStart);
      if (stop > pos) {
        out += baseText.slice(pos, stop);
        pos = stop;
      } else {
        out += baseText[pos];
        pos += 1;
      }
    }
  }

  return out;
}

export function projectAuthoredNodes(
  nodes: readonly Descendant[],
  suggestions: readonly SuggestionRecord[],
  mode: 'accepted' | 'proposed',
  targetRoot?: string
): Descendant[] {
  const base = cloneValue(nodes) as Descendant[];
  if (mode === 'accepted') return base;

  const byPath = new Map<
    string,
    { readonly path: Path; readonly sugs: SuggestionRecord[] }
  >();
  for (const sug of suggestions) {
    if (sug.root !== targetRoot) continue;
    const key = sug.path.join(',');
    let bucket = byPath.get(key);
    if (!bucket) {
      bucket = { path: sug.path, sugs: [] };
      byPath.set(key, bucket);
    }
    bucket.sugs.push(sug);
  }
  if (byPath.size === 0) return base;

  for (const { path, sugs } of byPath.values()) {
    const leaf = getNodeAt(base, path);
    if (!leaf || !isTextNode(leaf)) continue;
    const mut = leaf as { text: string };
    mut.text = applyLeafSuggestionsProposed(mut.text, sugs);
  }
  return base;
}

function stripAuthoredRecords(
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined {
  if (!records) return undefined;
  const next: Record<string, Readonly<Record<string, unknown>>> = Object.create(
    null
  ) as Record<string, Readonly<Record<string, unknown>>>;
  let count = 0;
  for (const col of Object.keys(records)) {
    if (!isSafeObjectKey(col) || !Object.hasOwn(records, col)) continue;
    if (col === 'suggestions' || col.startsWith('authored-')) continue;
    next[col] = cloneValue(records[col]);
    count += 1;
  }
  return count > 0 ? next : undefined;
}

export function projectDocumentAuthored(
  value: DocumentValue,
  suggestions: readonly SuggestionRecord[],
  mode: AuthoredFormatProjection,
  stripAuthored = false
): { readonly document: DocumentValue; readonly inlinePending: number } {
  const pendingIds = new Set<string>();
  const counter = { value: 1 };

  const afterRecordChildren = projectAuthoredNodes(
    value.children,
    suggestions,
    mode
  );
  const children = resolveInlineAuthoredNodes(
    afterRecordChildren,
    mode,
    pendingIds,
    counter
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
        counter
      );
    }
  }
  const nextRecords = stripAuthored
    ? stripAuthoredRecords(value.records)
    : value.records
      ? cloneValue(value.records)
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
 * without mutating the input document.
 */
export function projectAuthoredDocument(
  doc: DocumentValue,
  options: Readonly<{ projection: AuthoredFormatProjection }>
): AuthoredDocumentProjection {
  const suggestions = readSuggestionsFromValue(doc);
  const { document: projected, inlinePending } = projectDocumentAuthored(
    doc,
    suggestions,
    options.projection,
    true
  );
  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: projected,
    ok: true as const,
    pending: suggestions.length + inlinePending,
  });
}

export function isBlockEmptyAfterProjection(node: Descendant): boolean {
  if (isTextNode(node)) return node.text.length === 0;
  if (isElementNode(node)) {
    return node.children.every(isBlockEmptyAfterProjection);
  }
  return false;
}
