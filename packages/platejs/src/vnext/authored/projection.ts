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
  recordProjectedNodeOrigin,
  type TextNode,
} from '../core';

export interface SuggestionRecord {
  readonly authorId: string;
  readonly createdAt: number;
  readonly groupId?: string;
  readonly id: string;
  readonly kind: 'delete' | 'insert';
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
}

/** Projection target for `projectAuthoredDocument`: `'proposed'` applies pending suggestions, `'accepted'` drops them. */
export type AuthoredFormatProjection = 'accepted' | 'proposed';

/** Diagnostic emitted when `projectAuthoredDocument` warns or refuses a projection. */
export interface AuthoredProjectionDiagnostic {
  readonly code?: string;
  readonly message: string;
  readonly severity?: 'error' | 'info' | 'warning';
}

/** Result returned by `projectAuthoredDocument`. */
export interface AuthoredDocumentProjection {
  readonly diagnostics: readonly AuthoredProjectionDiagnostic[];
  readonly document: DocumentValue & {
    readonly children: readonly ElementNode[];
    readonly roots?: Readonly<Record<string, readonly ElementNode[]>>;
  };
  readonly ok: boolean;
  readonly pending: number;
}

export type ProposedLeafSegment =
  | {
      readonly baseEnd: number;
      readonly baseStart: number;
      readonly kind: 'base';
      readonly propEnd: number;
      readonly propStart: number;
      readonly text: string;
    }
  | {
      readonly baseOffset: number;
      readonly kind: 'insert';
      readonly propEnd: number;
      readonly propStart: number;
      readonly sug: SuggestionRecord;
      readonly text: string;
    };

const TRAILING_NUM_RE = /^(.*?)(\d+)$/;

/** Compares suggestion IDs using numeric order on trailing digits (sug_a_2 < sug_a_10). */
function compareSuggestionIds(a: string, b: string): number {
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
    Number.isFinite(r.offset) &&
    Array.isArray(r.path) &&
    typeof r.text === 'string'
  );
}

export function readSuggestionsFromRecords(
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): SuggestionRecord[] {
  const col =
    records && Object.hasOwn(records, 'suggestions')
      ? records.suggestions
      : undefined;
  if (!col) return [];
  const out: SuggestionRecord[] = [];
  for (const k of Object.keys(col)) {
    if (!isSafeObjectKey(k)) continue;
    const item = col[k];
    if (isSuggestionRecord(item) && item.id === k) {
      out.push(item);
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

/**
 * Single unified segment builder shared by proposed rendering and proposed-offset
 * editing so surviving base slices and pending inserts always match 1:1.
 */
export function buildLeafProposedSegments(
  baseText: string,
  sugs: readonly SuggestionRecord[]
): ProposedLeafSegment[] {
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

  const segments: ProposedLeafSegment[] = [];
  let pos = 0;
  let propCursor = 0;
  let delIdx = 0;
  let insIdx = 0;

  while (pos <= len) {
    while (insIdx < inserts.length && inserts[insIdx].clampedOffset === pos) {
      const { sug } = inserts[insIdx];
      segments.push({
        baseOffset: pos,
        kind: 'insert',
        propEnd: propCursor + sug.text.length,
        propStart: propCursor,
        sug,
        text: sug.text,
      });
      propCursor += sug.text.length;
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
      const slice = baseText.slice(pos, endPos);
      segments.push({
        baseEnd: endPos,
        baseStart: pos,
        kind: 'base',
        propEnd: propCursor + slice.length,
        propStart: propCursor,
        text: slice,
      });
      propCursor += slice.length;
      pos = endPos;
    }
  }

  return segments;
}

function isPlainRec(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectInlineMarkKinds(
  node: Readonly<Record<string, unknown>>,
  pendingIds: Set<string>,
  counter: { value: number }
): {
  readonly hasDelete: boolean;
  readonly hasInsert: boolean;
  readonly updatePrevs: ReadonlyArray<Readonly<Record<string, unknown>>>;
} {
  let hasInsert = false;
  let hasDelete = false;
  const updatePrevs: Array<Readonly<Record<string, unknown>>> = [];

  const { authored } = node;
  if (Array.isArray(authored)) {
    for (const entry of authored) {
      if (!isPlainRec(entry)) continue;
      if (entry.kind === 'insert') hasInsert = true;
      else if (entry.kind === 'delete') hasDelete = true;
      else if (entry.kind === 'update' && isPlainRec(entry.prev)) {
        updatePrevs.push(entry.prev);
      }
      if (
        entry.kind === 'insert' ||
        entry.kind === 'delete' ||
        entry.kind === 'format' ||
        entry.kind === 'update'
      ) {
        const rawId =
          typeof entry.id === 'string' && entry.id.length > 0
            ? entry.id
            : typeof entry.change === 'string' && entry.change.length > 0
              ? entry.change
              : null;
        if (rawId) {
          pendingIds.add(`authored:${rawId}`);
        } else {
          pendingIds.add(`authored:#${counter.value}`);
          counter.value += 1;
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
      pendingIds.add(`legacy:${key}`);
      continue;
    }
    if (!isPlainRec(entry)) continue;
    if (entry.type === 'insert') {
      hasInsert = true;
      hasExplicitLegacyKey = true;
      pendingIds.add(`legacy:${key}`);
    } else if (entry.type === 'delete') {
      hasDelete = true;
      hasExplicitLegacyKey = true;
      pendingIds.add(`legacy:${key}`);
    }
  }
  if (hasBareSuggestion && !hasDelete) {
    hasInsert = true;
    if (node.suggestion === true && !hasExplicitLegacyKey) {
      pendingIds.add(`legacy:suggestion#${counter.value}`);
      counter.value += 1;
    }
  }
  if (isElementNode(node) && node.type === 'suggestion') {
    hasInsert = true;
    pendingIds.add(`legacy:suggestion-el#${counter.value}`);
    counter.value += 1;
  }

  return { hasDelete, hasInsert, updatePrevs };
}

function applyAcceptedUpdateReverts(
  cleaned: Record<string, unknown>,
  updatePrevs: ReadonlyArray<Readonly<Record<string, unknown>>>
): void {
  for (let i = updatePrevs.length - 1; i >= 0; i -= 1) {
    const prev = updatePrevs[i];
    for (const key of Object.keys(prev)) {
      if (!isSafeObjectKey(key) || !Object.hasOwn(prev, key)) continue;
      if (key === 'children' || key === 'text') continue;
      const prevVal = prev[key];
      if (prevVal === undefined) {
        delete cleaned[key];
      } else {
        cleaned[key] = cloneValue(prevVal);
      }
    }
  }
}

function countDescendantInlinePending(
  nodes: readonly Descendant[],
  pendingIds: Set<string>,
  counter: { value: number }
): void {
  for (const node of nodes) {
    collectInlineMarkKinds(node, pendingIds, counter);
    if (isElementNode(node)) {
      countDescendantInlinePending(node.children, pendingIds, counter);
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

export function resolveInlineAuthoredNodes(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  pendingIds: Set<string>,
  counter: { value: number }
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const { hasDelete, hasInsert, updatePrevs } = collectInlineMarkKinds(
      node,
      pendingIds,
      counter
    );
    if (
      (mode === 'accepted' && hasInsert) ||
      (mode === 'proposed' && hasDelete)
    ) {
      if (isElementNode(node)) {
        countDescendantInlinePending(node.children, pendingIds, counter);
      }
      continue;
    }

    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(node);
      if (mode === 'accepted' && updatePrevs.length > 0) {
        applyAcceptedUpdateReverts(cleaned, updatePrevs);
      }
      const nextLeaf = cleaned as unknown as TextNode;
      recordProjectedNodeOrigin(nextLeaf, node);
      out.push(nextLeaf);
      continue;
    }

    if (isElementNode(node)) {
      const hadInlineChild =
        node.children.some((c) => isTextNode(c)) ||
        BLOCK_LIKE_TYPES.has(node.type);
      const nextChildren = resolveInlineAuthoredNodes(
        node.children,
        mode,
        pendingIds,
        counter
      );
      if (node.children.length > 0 && nextChildren.length === 0) {
        if (hadInlineChild) {
          nextChildren.push({ text: '' });
        } else {
          continue;
        }
      }
      const cleaned = stripInlineAuthoredProps(node, true);
      if (mode === 'accepted' && updatePrevs.length > 0) {
        applyAcceptedUpdateReverts(cleaned, updatePrevs);
      }
      cleaned.children = nextChildren;
      const nextEl = cleaned as unknown as ElementNode;
      recordProjectedNodeOrigin(nextEl, node);
      out.push(nextEl);
    }
  }
  return out;
}

function cloneNodesWithOrigin(nodes: readonly Descendant[]): Descendant[] {
  return nodes.map((node) => {
    if (isTextNode(node)) {
      const cloned = cloneValue(node);
      recordProjectedNodeOrigin(cloned, node);
      return cloned;
    }
    const nextEl: ElementNode = {
      ...cloneValue({
        ...node,
        children: undefined as unknown as Descendant[],
      }),
      children: cloneNodesWithOrigin(node.children),
    };
    recordProjectedNodeOrigin(nextEl, node);
    return nextEl;
  });
}

export function projectAuthoredNodes(
  nodes: readonly Descendant[],
  suggestions: readonly SuggestionRecord[],
  mode: 'accepted' | 'proposed',
  targetRoot?: string
): Descendant[] {
  if (mode === 'accepted') return cloneNodesWithOrigin(nodes);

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
  const base = cloneNodesWithOrigin(nodes);
  if (byPath.size === 0) return base;

  for (const { path, sugs } of byPath.values()) {
    const leaf = getNodeAt(base, path);
    if (!leaf || !isTextNode(leaf)) continue;
    const mut = leaf as { text: string };
    mut.text = buildLeafProposedSegments(mut.text, sugs)
      .map((s) => s.text)
      .join('');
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
  stripAuthored = true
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
  options: Readonly<{ editor?: unknown; projection: AuthoredFormatProjection }>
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
    document: projected as AuthoredDocumentProjection['document'],
    ok: true as const,
    pending: suggestions.length + inlinePending,
  });
}
