import { applyOps } from './op-apply';
import { resolveChildId, withImplicitPrefix } from './op-doc';
import { normalizeInline } from './op-text-core';
import { transformOpLists } from './op-transform';
import {
  type NodeId,
  normalizeAttrs,
  normalizeMarks,
  type Op,
  type OpContainerNode,
  type OpDoc,
  type OpNode,
} from './op-types';

interface ProjectedTableCell {
  readonly colId: NodeId;
  readonly nodes: readonly OpContainerNode[];
}

interface ProjectedTableGrid {
  readonly columns: readonly NodeId[];
  readonly rows: ReadonlyArray<
    Readonly<{
      readonly cells: readonly ProjectedTableCell[];
      readonly rowId: NodeId;
    }>
  >;
}

/**
 * Projects a sparse column-ID table container (`children: [table_columns, ...table_row]`)
 * into a guaranteed rectangular grid where missing cells resolve to empty slots.
 */
export function projectSparseTable(
  table: OpContainerNode,
  tableId: NodeId
): ProjectedTableGrid {
  const withPref = withImplicitPrefix(table, tableId);
  let columns: NodeId[] = [];
  const rowNodes: Array<{
    readonly id: NodeId;
    readonly node: OpContainerNode;
  }> = [];

  for (let i = 0; i < withPref.children.length; i += 1) {
    const child = withPref.children[i];
    const cid = resolveChildId(withPref, tableId, i);
    if (child.kind !== 'container') continue;
    const childWithPref = withImplicitPrefix(child, cid);
    if (childWithPref.type === 'table_columns') {
      columns = childWithPref.children.map((_, ci) =>
        resolveChildId(childWithPref, cid, ci)
      );
    } else if (childWithPref.type === 'table_row') {
      rowNodes.push({ id: cid, node: childWithPref });
    }
  }

  const rows = rowNodes.map(({ id: rowId, node: row }) => {
    const byCol = new Map<NodeId, OpContainerNode[]>();
    for (let i = 0; i < row.children.length; i += 1) {
      const cell = row.children[i];
      if (cell.kind !== 'container' || cell.type !== 'table_cell') continue;
      const cellId = resolveChildId(row, rowId, i);
      const colId = cell.attrs?.colId as NodeId | undefined;
      if (!colId) continue;
      let bucket = byCol.get(colId);
      if (!bucket) {
        bucket = [];
        byCol.set(colId, bucket);
      }
      bucket.push(withImplicitPrefix(cell, cellId));
    }
    return {
      cells: columns.map((colId) => ({
        colId,
        nodes: byCol.get(colId) ?? [],
      })),
      rowId,
    };
  });

  return { columns, rows };
}

export function isSparseTableRectangular(
  table: OpContainerNode,
  tableId: NodeId
): boolean {
  const grid = projectSparseTable(table, tableId);
  return grid.rows.every((r) => r.cells.length === grid.columns.length);
}

interface OpEventId {
  readonly actor: string;
  readonly seq: number;
}

export interface OpEventSpan {
  readonly actor: string;
  readonly ops: readonly Op[];
  readonly parents: readonly OpEventId[];
  readonly seq: number;
}

function opEventKey(id: OpEventId): string {
  return `${id.actor}:${id.seq}`;
}

function compareOpEventIds(a: OpEventId, b: OpEventId): number {
  if (a.actor !== b.actor) return a.actor < b.actor ? -1 : 1;
  return a.seq - b.seq;
}

function topologicalOrderOpSpans(spans: readonly OpEventSpan[]): OpEventSpan[] {
  const byKey = new Map<string, OpEventSpan>();
  for (const s of spans) {
    byKey.set(opEventKey({ actor: s.actor, seq: s.seq }), s);
  }
  const unique = [...byKey.values()];
  const depthMemo = new Map<string, number>();
  const getDepth = (span: OpEventSpan, visiting: Set<string>): number => {
    const key = opEventKey({ actor: span.actor, seq: span.seq });
    const cached = depthMemo.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return 0;
    visiting.add(key);
    let maxParent = -1;
    for (const p of span.parents) {
      const parentSpan = byKey.get(opEventKey(p));
      if (parentSpan && parentSpan !== span) {
        const d = getDepth(parentSpan, visiting);
        if (d > maxParent) maxParent = d;
      }
    }
    visiting.delete(key);
    const depth = maxParent + 1;
    depthMemo.set(key, depth);
    return depth;
  };
  const visiting = new Set<string>();
  for (const s of unique) getDepth(s, visiting);
  return unique.sort((a, b) => {
    const da = depthMemo.get(opEventKey({ actor: a.actor, seq: a.seq })) ?? 0;
    const db = depthMemo.get(opEventKey({ actor: b.actor, seq: b.seq })) ?? 0;
    if (da !== db) return da - db;
    return compareOpEventIds(
      { actor: a.actor, seq: a.seq },
      { actor: b.actor, seq: b.seq }
    );
  });
}

function partitionOpCriticalWindows(
  ordered: readonly OpEventSpan[]
): Array<readonly OpEventSpan[]> {
  if (ordered.length === 0) return [];
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < ordered.length; i += 1) {
    indexByKey.set(
      opEventKey({ actor: ordered[i].actor, seq: ordered[i].seq }),
      i
    );
  }
  const minParentFromSuffix = new Array<number>(ordered.length);
  let suffixMin = ordered.length;
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    minParentFromSuffix[i] = suffixMin;
    const span = ordered[i];
    if (span.parents.length === 0) {
      suffixMin = -1;
    } else {
      for (const p of span.parents) {
        const idx = indexByKey.get(opEventKey(p));
        if (idx === undefined) suffixMin = -1;
        else if (idx < suffixMin) suffixMin = idx;
      }
    }
  }
  const windows: Array<readonly OpEventSpan[]> = [];
  const activeTips = new Set<number>();
  let windowStart = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    for (const p of ordered[i].parents) {
      const idx = indexByKey.get(opEventKey(p));
      if (idx !== undefined) activeTips.delete(idx);
    }
    activeTips.add(i);
    const isCritical =
      activeTips.size === 1 &&
      activeTips.has(i) &&
      (i === ordered.length - 1 || minParentFromSuffix[i] >= i);
    if (isCritical) {
      windows.push(ordered.slice(windowStart, i + 1));
      windowStart = i + 1;
    }
  }
  if (windowStart < ordered.length) windows.push(ordered.slice(windowStart));
  return windows;
}

/**
 * Replays an offline causal DAG of `OpEventSpan`s using Eg-walker critical-version
 * partitioning and downward-closed structural induction over `transformOpLists`.
 *
 * All transient state is discarded at each critical version boundary, preventing
 * steady-state tombstones and dangling-`after` references across arbitrary merge orders.
 */
export function replayOpDag(
  baseDoc: OpDoc,
  spans: readonly OpEventSpan[]
): {
  readonly criticalWindowCount: number;
  readonly doc: OpDoc;
  readonly frontiers: readonly OpEventId[];
} {
  if (spans.length === 0) {
    return { criticalWindowCount: 0, doc: baseDoc, frontiers: [] };
  }
  const ordered = topologicalOrderOpSpans(spans);
  const windows = partitionOpCriticalWindows(ordered);

  let doc = baseDoc;
  for (const win of windows) {
    if (win.length === 1) {
      doc = applyOps(doc, win[0].ops);
      continue;
    }
    const indexByKey = new Map<string, number>();
    for (let i = 0; i < win.length; i += 1) {
      indexByKey.set(opEventKey({ actor: win[i].actor, seq: win[i].seq }), i);
    }
    const ancestors: Array<Set<number>> = [];
    for (const span of win) {
      const set = new Set<number>();
      for (const p of span.parents) {
        const pIdx = indexByKey.get(opEventKey(p));
        if (pIdx === undefined) continue;
        set.add(pIdx);
        for (const g of ancestors[pIdx]) set.add(g);
      }
      ancestors.push(set);
    }
    const winsTie = (aIdx: number, bIdx: number): boolean =>
      compareOpEventIds(
        { actor: win[aIdx].actor, seq: win[aIdx].seq },
        { actor: win[bIdx].actor, seq: win[bIdx].seq }
      ) < 0;

    const opMemo = new Map<string, readonly Op[]>();
    const docMemo = new Map<string, OpDoc>();
    docMemo.set('', doc);

    const getDocForSet = (indices: readonly number[]): OpDoc => {
      const key = indices.join(',');
      const cached = docMemo.get(key);
      if (cached !== undefined) return cached;
      const last = indices.at(-1);
      if (last === undefined) return doc;
      const prev = indices.slice(0, -1);
      const prevDoc = getDocForSet(prev);
      const opsOnPrev = rebaseToSet(last, prev);
      const nextDoc = applyOps(prevDoc, opsOnPrev);
      docMemo.set(key, nextDoc);
      return nextDoc;
    };

    const rebaseToSet = (
      spanIdx: number,
      targetIndices: readonly number[]
    ): readonly Op[] => {
      const anc = ancestors[spanIdx];
      let lastConcurrentPos = -1;
      for (let k = targetIndices.length - 1; k >= 0; k -= 1) {
        if (!anc.has(targetIndices[k])) {
          lastConcurrentPos = k;
          break;
        }
      }
      if (lastConcurrentPos === -1) return win[spanIdx].ops;

      const cacheKey = `${spanIdx}|${targetIndices.join(',')}`;
      const cached = opMemo.get(cacheKey);
      if (cached !== undefined) return cached;

      const uIdx = targetIndices[lastConcurrentPos];
      const prevSet = targetIndices.filter(
        (_, pos) => pos !== lastConcurrentPos
      );
      const spanOnPrev = rebaseToSet(spanIdx, prevSet);
      if (spanOnPrev.length === 0) {
        opMemo.set(cacheKey, []);
        return [];
      }
      const uOnPrev = rebaseToSet(uIdx, prevSet);
      if (uOnPrev.length === 0) {
        opMemo.set(cacheKey, spanOnPrev);
        return spanOnPrev;
      }
      const prevDoc = getDocForSet(prevSet);
      const [transformed] = transformOpLists(
        spanOnPrev,
        uOnPrev,
        prevDoc,
        winsTie(spanIdx, uIdx)
      );
      opMemo.set(cacheKey, transformed);
      return transformed;
    };

    const appliedPrefix: number[] = [];
    for (let i = 0; i < win.length; i += 1) {
      const curOps = rebaseToSet(i, appliedPrefix);
      doc = applyOps(doc, curOps);
      appliedPrefix.push(i);
      docMemo.set(appliedPrefix.join(','), doc);
    }
    opMemo.clear();
    docMemo.clear();
  }

  const referenced = new Set<string>();
  for (const s of ordered) {
    for (const p of s.parents) referenced.add(opEventKey(p));
  }
  const frontiers: OpEventId[] = [];
  for (const s of ordered) {
    const id = { actor: s.actor, seq: s.seq };
    if (!referenced.has(opEventKey(id))) frontiers.push(id);
  }
  frontiers.sort(compareOpEventIds);

  return { criticalWindowCount: windows.length, doc, frontiers };
}

function canonicalizeNode(node: OpNode, id: NodeId): unknown {
  const attrs = normalizeAttrs(node.attrs);
  const sortedAttrs = attrs
    ? Object.entries(attrs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    : null;
  if (node.kind === 'text') {
    const normContent = normalizeInline(node.content).map((item) => {
      const marks = normalizeMarks(item.marks);
      const sortedMarks = marks
        ? Object.entries(marks).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        : null;
      if (item.kind === 'text') {
        return ['t', item.text, sortedMarks];
      }
      const a = normalizeAttrs(item.attrs);
      const sa = a
        ? Object.entries(a).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
        : null;
      return ['a', item.type, item.id ?? null, sa, sortedMarks];
    });
    return ['T', id, node.type, sortedAttrs, normContent];
  }
  const withPref = withImplicitPrefix(node, id);
  return [
    'C',
    id,
    withPref.type,
    sortedAttrs,
    withPref.children.map((c, idx) =>
      canonicalizeNode(c, resolveChildId(withPref, id, idx))
    ),
  ];
}

/** Deterministic structural fingerprint resolving all explicit & implicit NodeIds. */
export function canonicalOpDoc(doc: OpDoc): string {
  return JSON.stringify(canonicalizeNode(doc.root, doc.rootId));
}
