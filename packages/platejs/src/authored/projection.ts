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
  sameValue,
  type TextNode,
} from '../core';
import {
  cloneRecords,
  cloneRecordSet,
  getProjectedCoalescedLeaves,
  getProjectedNodeOrigin,
  recordProjectedCoalescedLeaves,
} from '../core/clone';
import type { AuthoredProjectionRefusal } from './types';

/** Recorded text insertion or deletion suggestion attached to a document path. */
export type SuggestionRecord = {
  readonly authorId: string;
  readonly createdAt: number;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly groupId?: string;
  readonly id: string;
  readonly kind: 'delete' | 'insert';
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
};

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
  readonly ok: true;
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

function hasOwnInlineAuthoredProps(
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

function isAuthoredMarkVerdictSettled(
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

function collectInlineMarkKinds(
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
} {
  let hasInsert = false;
  let hasDelete = false;
  let hasJoin = false;
  let hasSplit = false;
  const revertEntries: Array<Readonly<Record<string, unknown>>> = [];

  const { authored } = node;
  if (Array.isArray(authored)) {
    for (const entry of authored) {
      if (!isPlainRec(entry)) continue;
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

  return { hasDelete, hasInsert, hasJoin, hasSplit, revertEntries };
}

function applyAcceptedReverts(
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

function countDescendantInlinePending(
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

function coalesceProjectedTextLeaves(nodes: Descendant[]): Descendant[] {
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

interface CachedInlineResolution {
  readonly anonymousPendingCount: number;
  readonly namedPendingIds: readonly string[];
  readonly omitted: boolean;
  readonly resolved: Descendant | null;
}

const RESOLVED_INLINE_NODE_CACHE: Readonly<
  Record<
    AuthoredFormatProjection | 'proposedWithoutSchema',
    WeakMap<Descendant, CachedInlineResolution>
  >
> = {
  accepted: new WeakMap(),
  proposed: new WeakMap(),
  proposedWithoutSchema: new WeakMap(),
};

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);

function resolveInlineAuthoredNodesInternal(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  namedPendingIds: Set<string>,
  anonCount: { value: number },
  verdicts?: Readonly<Record<string, unknown>>,
  schemaLess = false
): Descendant[] {
  const cacheKey =
    schemaLess && mode === 'proposed' ? 'proposedWithoutSchema' : mode;
  const modeCache = verdicts ? null : RESOLVED_INLINE_NODE_CACHE[cacheKey];
  const out: Descendant[] = [];
  for (const node of nodes) {
    const cached = modeCache?.get(node);
    if (cached !== undefined) {
      for (const pendingId of cached.namedPendingIds) {
        namedPendingIds.add(pendingId);
      }
      anonCount.value += cached.anonymousPendingCount;
      if (!cached.omitted && cached.resolved !== null) {
        out.push(cached.resolved);
      }
      continue;
    }

    const ownProps = hasOwnInlineAuthoredProps(node);
    if (isTextNode(node) && !ownProps) {
      modeCache?.set(node, {
        anonymousPendingCount: 0,
        namedPendingIds: EMPTY_STRING_ARRAY,
        omitted: false,
        resolved: node,
      });
      out.push(node);
      continue;
    }

    const localNamed = new Set<string>();
    const localAnon = { value: 0 };
    const { hasDelete, hasInsert, hasJoin, hasSplit, revertEntries } =
      ownProps || (isElementNode(node) && node.type === 'suggestion')
        ? collectInlineMarkKinds(node, localNamed, localAnon, verdicts)
        : {
            hasDelete: false,
            hasInsert: false,
            hasJoin: false,
            hasSplit: false,
            revertEntries: [] as ReadonlyArray<
              Readonly<Record<string, unknown>>
            >,
          };

    const emitLocalPending = (): readonly string[] => {
      const list = localNamed.size > 0 ? [...localNamed] : EMPTY_STRING_ARRAY;
      for (const pendingId of list) {
        namedPendingIds.add(pendingId);
      }
      anonCount.value += localAnon.value;
      return list;
    };

    if (
      (mode === 'accepted' && hasInsert) ||
      (mode === 'proposed' && hasDelete)
    ) {
      if (isElementNode(node)) {
        countDescendantInlinePending(
          node.children,
          localNamed,
          localAnon,
          verdicts
        );
      }
      const retained =
        schemaLess &&
        mode === 'proposed' &&
        isTableCell(node) &&
        getExtendedAuthoredEntries(node).some(
          (entry) => entry.kind === 'delete'
        )
          ? resolveExtendedInlineProjectionNodes([node], mode, true)[0]
          : null;
      if (retained) out.push(retained);
      const pendingList = emitLocalPending();
      modeCache?.set(node, {
        anonymousPendingCount: localAnon.value,
        namedPendingIds: pendingList,
        omitted: !retained,
        resolved: retained ?? null,
      });
      continue;
    }

    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(node);
      if (mode === 'accepted' && revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      const nextLeaf = cleaned as unknown as TextNode;
      recordProjectedNodeOrigin(nextLeaf, node);
      const pendingList = emitLocalPending();
      modeCache?.set(node, {
        anonymousPendingCount: localAnon.value,
        namedPendingIds: pendingList,
        omitted: false,
        resolved: nextLeaf,
      });
      out.push(nextLeaf);
      continue;
    }

    if (isElementNode(node)) {
      const hadInlineChild =
        node.children.some((c) => isTextNode(c)) ||
        BLOCK_LIKE_TYPES.has(node.type);
      const nextChildren = resolveInlineAuthoredNodesInternal(
        node.children,
        mode,
        localNamed,
        localAnon,
        verdicts,
        schemaLess
      );
      if (node.children.length > 0 && nextChildren.length === 0) {
        if (hadInlineChild) {
          nextChildren.push({ text: '' });
        } else {
          const pendingList = emitLocalPending();
          modeCache?.set(node, {
            anonymousPendingCount: localAnon.value,
            namedPendingIds: pendingList,
            omitted: true,
            resolved: null,
          });
          continue;
        }
      }

      const isSiblingMergeCandidate =
        (mode === 'accepted' && hasSplit) || (mode === 'proposed' && hasJoin);
      const shouldMergeIntoPrev =
        isSiblingMergeCandidate && out.length > 0 && isElementNode(out.at(-1));
      if (shouldMergeIntoPrev) {
        emitLocalPending();
        const prevEl = out.at(-1) as ElementNode;
        const combinedChildren = coalesceProjectedTextLeaves([
          ...prevEl.children,
          ...nextChildren,
        ]);
        const mergedEl: ElementNode = {
          ...prevEl,
          children: combinedChildren,
        };
        recordProjectedNodeOrigin(mergedEl, prevEl);
        out[out.length - 1] = mergedEl;
        continue;
      }

      const childrenUnchanged =
        nextChildren.length === node.children.length &&
        nextChildren.every((child, idx) => child === node.children[idx]);
      if (!ownProps && !isSiblingMergeCandidate && childrenUnchanged) {
        const pendingList = emitLocalPending();
        modeCache?.set(node, {
          anonymousPendingCount: localAnon.value,
          namedPendingIds: pendingList,
          omitted: false,
          resolved: node,
        });
        out.push(node);
        continue;
      }

      const cleaned = stripInlineAuthoredProps(node, true);
      if (mode === 'accepted' && revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      cleaned.children = nextChildren;
      const nextEl = cleaned as unknown as ElementNode;
      recordProjectedNodeOrigin(nextEl, node);
      const pendingList = emitLocalPending();
      if (!isSiblingMergeCandidate) {
        modeCache?.set(node, {
          anonymousPendingCount: localAnon.value,
          namedPendingIds: pendingList,
          omitted: false,
          resolved: nextEl,
        });
      }
      out.push(nextEl);
    }
  }
  return coalesceProjectedTextLeaves(out);
}

export function movedElementIds(
  nodes: readonly Descendant[],
  accepts: (mark: Record<string, unknown>) => boolean
) {
  const donors = new Map<string, ElementNode>();
  const destinations = new Map<string, ElementNode>();
  const collect = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      const move =
        Array.isArray(node.authored) &&
        node.authored.find((m) => typeof m?.move === 'string' && accepts(m));
      if (move) {
        const key = JSON.stringify([move.author, move.change, move.move]);
        (move.kind === 'delete' ? donors : destinations).set(key, node);
      } else collect(node.children);
    }
  };
  collect(nodes);
  const ids = new Map<string, string>();
  const pair = (from: ElementNode, to: ElementNode) => {
    if (from.type !== to.type) return;
    if (from.id && to.id) ids.set(to.id, from.id);
    for (const [i, child] of from.children.entries()) {
      const target = to.children[i];
      if (isElementNode(child) && isElementNode(target)) pair(child, target);
    }
  };
  for (const [key, destination] of destinations) {
    const source = donors.get(key);
    if (source) pair(source, destination);
  }
  return ids;
}

export function resolveInlineAuthoredNodes(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  pendingIds: Set<string>,
  counter: { value: number },
  verdicts?: Readonly<Record<string, unknown>>,
  schemaLess = false
): Descendant[] {
  const anonCount = { value: 0 };
  const result = resolveInlineAuthoredNodesInternal(
    nodes,
    mode,
    pendingIds,
    anonCount,
    verdicts,
    schemaLess
  );
  for (let i = 0; i < anonCount.value; i += 1) {
    pendingIds.add(`authored:#${counter.value}`);
    counter.value += 1;
  }
  if (mode !== 'proposed') return result;
  const ids = movedElementIds(nodes, () => true);
  if (!ids.size) return result;
  const restore = (node: Descendant): Descendant => {
    if (!isElementNode(node)) return node;
    const id = node.id && ids.get(node.id);
    const children = node.children.map(restore);
    if (!id && children.every((child, i) => child === node.children[i])) {
      return node;
    }
    const next = { ...node, children, ...(id ? { id } : {}) };
    recordProjectedNodeOrigin(next, getProjectedNodeOrigin(node) ?? node);
    return next;
  };
  return result.map(restore);
}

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

function getExtendedAuthoredEntries(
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

function isExtendedReviewMarkKey(key: string): boolean {
  return (
    key === 'authored' || key === 'suggestion' || key.startsWith('suggestion_')
  );
}

function hasExtendedInlineMarks(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    for (const m of getExtendedAuthoredEntries(node)) {
      if (
        m.kind === 'wrap' ||
        m.kind === 'unwrap' ||
        m.kind === 'format' ||
        m.kind === 'end' ||
        m.kind === 'reserve'
      ) {
        return true;
      }
    }
    if (isElementNode(node) && hasExtendedInlineMarks(node.children)) {
      return true;
    }
  }
  return false;
}

function countExtendedPendingInlineIds(
  nodes: readonly Descendant[],
  root: string | undefined,
  prefix: Path,
  out: Set<string>,
  verdicts?: Readonly<Record<string, unknown>>
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const path = [...prefix, i];
    const entries = getExtendedAuthoredEntries(node);
    for (let j = 0; j < entries.length; j += 1) {
      const entry = entries[j];
      if (isAuthoredMarkVerdictSettled(entry, verdicts)) continue;
      const { kind } = entry;
      if (
        kind !== 'insert' &&
        kind !== 'delete' &&
        kind !== 'format' &&
        kind !== 'update' &&
        kind !== 'unwrap' &&
        kind !== 'wrap' &&
        kind !== 'split' &&
        kind !== 'join'
      ) {
        continue;
      }
      const id =
        typeof entry.change === 'string' && entry.change.length > 0
          ? entry.change
          : typeof entry.id === 'string' && entry.id.length > 0
            ? entry.id
            : `inline_${root ?? 'main'}_${path.join('_')}_${j}`;
      out.add(id);
    }
    if (isElementNode(node)) {
      countExtendedPendingInlineIds(node.children, root, path, out, verdicts);
    }
  }
}

function isTableCell(node: Descendant): boolean {
  return (
    isElementNode(node) &&
    (node.type === 'tableCell' || node.type === 'td' || node.type === 'th')
  );
}

function resolveExtendedInlineProjectionNodes(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  schemaLess: boolean,
  withinDeletedCell = false
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const entries = getExtendedAuthoredEntries(node);
    const hasDelete = entries.some((m) => m.kind === 'delete');
    const hasInsert = entries.some((m) => m.kind === 'insert');
    const hasWrap = entries.some((m) => m.kind === 'wrap');
    const hasUnwrap = entries.some((m) => m.kind === 'unwrap');
    const hasJoin = entries.some((m) => m.kind === 'join');
    const hasSplit = entries.some((m) => m.kind === 'split');

    // Without a table schema, preserve the ancestor chain of a peer's
    // inserted text even when the enclosing cell is marked for deletion.
    const retainInserts =
      schemaLess &&
      mode === 'proposed' &&
      !hasInsert &&
      (withinDeletedCell || (hasDelete && isTableCell(node)));
    if (
      (mode === 'accepted' && hasInsert) ||
      (mode === 'proposed' && hasDelete && !retainInserts) ||
      (retainInserts && isTextNode(node))
    ) {
      continue;
    }

    const revertEntries =
      mode === 'accepted'
        ? entries.filter((m) => m.kind === 'format' || m.kind === 'update')
        : [];
    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(node);
      if (revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      out.push(cleaned as unknown as TextNode);
      continue;
    }

    if (isElementNode(node)) {
      const hadInlineChild = node.children.some((c) => isTextNode(c));
      const nextChildren = resolveExtendedInlineProjectionNodes(
        node.children,
        mode,
        schemaLess,
        retainInserts
      );
      if (retainInserts && !nextChildren.length) continue;

      // Accepted wrap lifts children; proposed unwrap lifts children.
      const shouldLift =
        (mode === 'accepted' && hasWrap) || (mode === 'proposed' && hasUnwrap);
      if (shouldLift) {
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

      const shouldMergeIntoPrev =
        ((mode === 'accepted' && hasSplit) ||
          (mode === 'proposed' && hasJoin)) &&
        out.length > 0 &&
        isElementNode(out.at(-1));
      if (shouldMergeIntoPrev) {
        const prevEl = out.at(-1) as ElementNode;
        const mergedChildren = coalesceProjectedTextLeaves([
          ...prevEl.children,
          ...nextChildren,
        ]);
        out[out.length - 1] = { ...prevEl, children: mergedChildren };
        continue;
      }

      const cleaned: Record<string, unknown> = {};
      for (const key of Object.keys(node)) {
        if (
          key === 'children' ||
          isExtendedReviewMarkKey(key) ||
          !isSafeObjectKey(key)
        ) {
          continue;
        }
        cleaned[key] = cloneValue((node as Record<string, unknown>)[key]);
      }
      if (revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      if (mode === 'proposed') {
        for (const entry of entries) {
          if (
            entry.kind === 'format' &&
            (entry.key === 'columnWidths' || entry.key === 'colSizes') &&
            isPlainRec(entry.write)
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
      out.push(cleaned as unknown as ElementNode);
    }
  }

  return coalesceProjectedTextLeaves(out);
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
  const suggestions = readSuggestionsFromValue(doc);
  const afterMain = projectAuthoredNodes(
    doc.children,
    suggestions,
    options.projection
  );
  const children = resolveExtendedInlineProjectionNodes(
    afterMain,
    options.projection,
    !options.editor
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
        !options.editor
      );
    }
    pruneHiddenRoots(doc, children, nextRoots);
  }
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts = isPlainRec(rawVerdicts) ? rawVerdicts : undefined;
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
