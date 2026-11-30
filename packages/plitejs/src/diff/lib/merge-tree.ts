import type { ContentSlice, EditorStateSchemaApi, Value } from '../..';
import { jsonEqual } from '../../core/change/json';
import {
  isElementNode,
  isTextNode,
  type JsonElementNode,
  type JsonNode,
  nodeProps,
} from '../../core/change/tokens';
import {
  analyzeGridLayout,
  type GridCellSpec,
  type GridElementSpec,
  type GridRowSpec,
  type GridSchemaSpec,
} from '../../core/change/v4/grid';
import { storedElementIdOf } from '../../core/stored-element-id';
import { readNamedRootChildren } from '../../internal/root-location';
import {
  type ComparisonDocumentIndex,
  createComparisonIndex,
} from './comparison-index';
import {
  type ComparisonDocument,
  comparisonElementIdCoverage,
  reconcileComparisonElementIds,
  stripComparisonElementIds,
} from './comparison-internal';
import { matchComparison } from './comparison-matcher';
import type {
  ComparisonSpan,
  MergeConflictProperty,
  MergeRegion,
} from './comparison-types';
import type { MergeBudget } from './merge-text';

export type ElementRecord = Readonly<{
  childElementIds: readonly string[];
  id: string;
  index: number;
  isTextBlock: boolean;
  nextId: string | null;
  node: JsonElementNode;
  parentId: string | null;
  prevId: string | null;
  root: string | null;
}>;

export type DocumentElementIndex = Readonly<{
  allIds: ReadonlySet<string>;
  duplicateId: boolean;
  elements: ReadonlyMap<string, ElementRecord>;
  roots: ReadonlyMap<string | null, readonly string[]>;
}>;

export const collectAllElementIds = (
  document: ComparisonDocument
): Readonly<{ duplicate: boolean; ids: ReadonlySet<string> }> => {
  const ids = new Set<string>();
  let duplicate = false;

  const visit = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const id = storedElementIdOf(node);

      if (id !== undefined) {
        if (ids.has(id)) duplicate = true;
        ids.add(id);
      }
      visit(node.children);
    }
  };

  visit(document.children);
  if (document.roots) {
    for (const key of Object.keys(document.roots).sort()) {
      visit(readNamedRootChildren(document.roots, key) ?? []);
    }
  }

  return { duplicate, ids };
};

export const indexDocumentElements = (
  document: ComparisonDocument,
  budget: MergeBudget
): DocumentElementIndex => {
  const elements = new Map<string, ElementRecord>();
  const allIds = new Set<string>();
  const roots = new Map<string | null, readonly string[]>();
  let duplicateId = false;

  const visitList = (
    nodes: readonly JsonNode[],
    root: string | null,
    parentId: string | null
  ): readonly string[] => {
    const childElementNodes = nodes.filter(isElementNode);
    const childElementIds: string[] = [];

    for (const node of childElementNodes) {
      budget.consume();
      const id = storedElementIdOf(node) ?? '';

      if (id) {
        if (allIds.has(id)) duplicateId = true;
        allIds.add(id);
        childElementIds.push(id);
      }
    }

    for (let i = 0; i < childElementNodes.length; i += 1) {
      const node = childElementNodes[i];
      const id = storedElementIdOf(node) ?? '';
      const isTextBlock =
        node.children.length === 0 || node.children.some(isTextNode);
      const nestedIds = isTextBlock ? [] : visitList(node.children, root, id);

      if (id) {
        elements.set(id, {
          childElementIds: nestedIds,
          id,
          index: i,
          isTextBlock,
          nextId: childElementIds[i + 1] ?? null,
          node,
          parentId,
          prevId: childElementIds[i - 1] ?? null,
          root,
        });
      }
    }

    return childElementIds;
  };

  roots.set(null, visitList(document.children, null, null));
  if (document.roots) {
    for (const key of Object.keys(document.roots).sort()) {
      roots.set(
        key,
        visitList(readNamedRootChildren(document.roots, key) ?? [], key, null)
      );
    }
  }

  return { allIds, duplicateId, elements, roots };
};

export const renameCollidingBranchIds = <V extends Value>(
  document: ComparisonDocument<V>,
  baseIds: ReadonlySet<string>,
  forbiddenIds: ReadonlySet<string>,
  fillPrefix: string
): ComparisonDocument<V> => {
  const used = new Set<string>([...baseIds, ...forbiddenIds]);
  const renamed = new Map<string, string>();
  let nextCounter = 0;
  let changed = false;

  const draw = () => {
    while (used.has(`${fillPrefix}${nextCounter}`)) nextCounter += 1;
    const id = `${fillPrefix}${nextCounter}`;

    used.add(id);
    nextCounter += 1;

    return id;
  };

  const rewriteNodes = (nodes: readonly JsonNode[]): readonly JsonNode[] =>
    nodes.map((node) => {
      if (!isElementNode(node)) return node;

      const children = rewriteNodes(node.children);
      const id = storedElementIdOf(node);
      let nextId = id;

      if (id !== undefined && !baseIds.has(id) && forbiddenIds.has(id)) {
        nextId = renamed.get(id) ?? draw();
        renamed.set(id, nextId);
        changed = true;
      }

      if (nextId === id && children === node.children) return node;

      return Object.freeze({
        ...node,
        children,
        ...(nextId === undefined ? {} : { id: nextId }),
      });
    });

  const children = rewriteNodes(document.children) as V;
  const roots = document.roots
    ? Object.freeze(
        Object.fromEntries(
          Object.keys(document.roots)
            .sort()
            .map((key) => [
              key,
              rewriteNodes(
                readNamedRootChildren(document.roots, key) ?? []
              ) as V,
            ])
        )
      )
    : undefined;

  if (!changed) return document;

  return Object.freeze({
    children,
    ...(roots ? { roots } : {}),
  });
};

export const reconcileBranchDocument = async <V extends Value>(
  baseDoc: ComparisonDocument<V>,
  branchDoc: ComparisonDocument<V>,
  baseIds: ReadonlySet<string>,
  extraUsedIds: ReadonlySet<string>,
  fillPrefix: string,
  schema: EditorStateSchemaApi<V>,
  signal?: AbortSignal
): Promise<ComparisonDocument<V> | null> => {
  const coverage = comparisonElementIdCoverage(branchDoc);

  if (coverage === 'all') {
    const scan = collectAllElementIds(branchDoc);

    if (scan.duplicate) return null;

    return renameCollidingBranchIds(
      branchDoc,
      baseIds,
      extraUsedIds,
      fillPrefix
    );
  }

  const strippedBase = stripComparisonElementIds(baseDoc);
  const strippedBranch = stripComparisonElementIds(branchDoc);
  const baseIndex = createComparisonIndex(strippedBase, schema);
  const branchIndex = createComparisonIndex(strippedBranch, schema);
  const baseRoots = new Set(Object.keys(baseDoc.roots ?? {}));
  const branchRoots = new Set(Object.keys(branchDoc.roots ?? {}));
  const createdRoots = new Set(
    [...branchRoots].filter((key) => !baseRoots.has(key))
  );
  const deletedRoots = new Set(
    [...baseRoots].filter((key) => !branchRoots.has(key))
  );
  const matched = await matchComparison(
    baseIndex,
    branchIndex,
    `merge-reconcile:${fillPrefix}`,
    {
      createdRoots,
      deletedRoots,
      signal,
    }
  );

  return reconcileComparisonElementIds(
    baseDoc,
    branchDoc,
    baseIndex,
    branchIndex,
    [...matched.matchedPairs],
    true,
    fillPrefix,
    extraUsedIds
  );
};

export const scalarPropsOf = (
  node: JsonElementNode
): Readonly<Record<string, unknown>> => {
  const props = nodeProps(node);
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(props)) {
    if (key === 'id' || key === 'type') continue;
    out[key] = value;
  }

  return out;
};

export const mergeScalarProps = (
  base: JsonElementNode,
  current: JsonElementNode,
  incoming: JsonElementNode
): Readonly<{
  conflicts: readonly MergeConflictProperty[];
  merged: Readonly<Record<string, unknown>>;
}> => {
  const bProps = scalarPropsOf(base);
  const cProps = scalarPropsOf(current);
  const iProps = scalarPropsOf(incoming);
  const keys = [
    ...new Set([
      ...Object.keys(bProps),
      ...Object.keys(cProps),
      ...Object.keys(iProps),
    ]),
  ].sort();
  const merged: Record<string, unknown> = {};
  const conflicts: MergeConflictProperty[] = [];

  for (const key of keys) {
    const bVal = bProps[key];
    const cVal = cProps[key];
    const iVal = iProps[key];
    const cChanged = !jsonEqual(bVal, cVal);
    const iChanged = !jsonEqual(bVal, iVal);

    if (cChanged && iChanged) {
      if (!jsonEqual(cVal, iVal)) {
        conflicts.push(
          Object.freeze({ base: bVal, current: cVal, incoming: iVal, key })
        );
      }
      if (cVal !== undefined) merged[key] = cVal;
    } else if (cChanged) {
      if (cVal !== undefined) merged[key] = cVal;
    } else if (iChanged) {
      if (iVal !== undefined) merged[key] = iVal;
    } else if (bVal !== undefined) {
      merged[key] = bVal;
    }
  }

  return { conflicts, merged };
};

export const buildElementNode = (
  baseOrTemplate: JsonElementNode,
  type: unknown,
  id: string,
  props: Readonly<Record<string, unknown>>,
  children: readonly JsonNode[]
): JsonElementNode => {
  const out: Record<string, unknown> = {
    ...props,
    children,
    id,
    ...(type === undefined ? {} : { type }),
  };

  if (baseOrTemplate.type === type && jsonEqual(baseOrTemplate, out)) {
    return baseOrTemplate;
  }

  return Object.freeze(out) as JsonElementNode;
};

const longestIncreasingSubsequenceSet = (
  order: readonly string[],
  rank: ReadonlyMap<string, number>
): ReadonlySet<string> => {
  const n = order.length;

  if (n === 0) return new Set();

  const tails: number[] = [];
  const prev = new Int32Array(n).fill(-1);
  const tailIndex: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const r = rank.get(order[i]) ?? -1;
    let lo = 0;
    let hi = tails.length;

    while (lo < hi) {
      const mid = (lo + hi) >> 1;

      if (tails[mid] < r) lo = mid + 1;
      else hi = mid;
    }

    tails[lo] = r;
    tailIndex[lo] = i;
    if (lo > 0) prev[i] = tailIndex[lo - 1];
  }

  const kept = new Set<string>();
  let idx = tailIndex.at(-1) ?? -1;

  while (idx !== -1) {
    kept.add(order[idx]);
    idx = prev[idx];
  }

  return kept;
};

export type MergeChildOrderResult =
  | Readonly<{ conflict: false; ids: readonly string[] }>
  | Readonly<{
      conflict: true;
      conflictingIds: readonly string[];
      fallbackIds: readonly string[];
    }>;

export const mergeContainerChildOrder = (
  baseIds: readonly string[],
  curIds: readonly string[],
  incIds: readonly string[],
  survivingBaseIds: ReadonlySet<string>,
  belongingIds: ReadonlySet<string>,
  budget: MergeBudget
): MergeChildOrderResult => {
  budget.consume(baseIds.length + curIds.length + incIds.length + 1);

  const baseSurviving = baseIds.filter((id) => survivingBaseIds.has(id));
  const curFiltered = curIds.filter((id) => belongingIds.has(id));
  const incFiltered = incIds.filter((id) => belongingIds.has(id));

  const curBaseOrder = curFiltered.filter((id) => survivingBaseIds.has(id));
  const incBaseOrder = incFiltered.filter((id) => survivingBaseIds.has(id));

  let mergedBaseOrder: readonly string[];
  let reorderConflictIds: string[] = [];

  if (jsonEqual(curBaseOrder, baseSurviving)) {
    mergedBaseOrder = incBaseOrder;
  } else if (jsonEqual(incBaseOrder, baseSurviving)) {
    mergedBaseOrder = curBaseOrder;
  } else if (jsonEqual(curBaseOrder, incBaseOrder)) {
    mergedBaseOrder = curBaseOrder;
  } else {
    const baseRank = new Map(baseSurviving.map((id, idx) => [id, idx]));
    const curKept = longestIncreasingSubsequenceSet(curBaseOrder, baseRank);
    const incKept = longestIncreasingSubsequenceSet(incBaseOrder, baseRank);
    const curMoved = new Set(curBaseOrder.filter((id) => !curKept.has(id)));
    const incMoved = new Set(incBaseOrder.filter((id) => !incKept.has(id)));
    const overlapping = [...curMoved].filter((id) => incMoved.has(id));

    if (overlapping.length > 0) {
      reorderConflictIds = overlapping;
      mergedBaseOrder = curBaseOrder;
    } else {
      const staticAnchors = baseSurviving.filter(
        (id) => !curMoved.has(id) && !incMoved.has(id)
      );
      const staticSet = new Set(staticAnchors);
      const collectMovedRuns = (
        branchOrder: readonly string[],
        movedSet: ReadonlySet<string>
      ) => {
        const runs = new Map<string | null, string[]>();
        let anchor: string | null = null;

        for (const id of branchOrder) {
          if (staticSet.has(id)) {
            anchor = id;
          } else if (movedSet.has(id)) {
            const list = runs.get(anchor) ?? [];

            list.push(id);
            runs.set(anchor, list);
          }
        }

        return runs;
      };

      const curRuns = collectMovedRuns(curBaseOrder, curMoved);
      const incRuns = collectMovedRuns(incBaseOrder, incMoved);
      const built: string[] = [];
      const seen = new Set<string>();
      const gaps: Array<string | null> = [null, ...staticAnchors];

      for (const gap of gaps) {
        if (gap !== null && !seen.has(gap)) {
          built.push(gap);
          seen.add(gap);
        }
        const cRun = curRuns.get(gap) ?? [];
        const iRun = incRuns.get(gap) ?? [];

        if (cRun.length > 0 && iRun.length > 0) {
          reorderConflictIds = [...cRun, ...iRun];
        }
        for (const id of cRun) {
          if (!seen.has(id)) {
            built.push(id);
            seen.add(id);
          }
        }
        for (const id of iRun) {
          if (!seen.has(id)) {
            built.push(id);
            seen.add(id);
          }
        }
      }

      mergedBaseOrder = built;
    }
  }

  const mergedBaseSet = new Set(mergedBaseOrder);
  const collectAdditions = (branchList: readonly string[]) => {
    const runs = new Map<string | null, string[]>();
    let anchor: string | null = null;

    for (const id of branchList) {
      if (mergedBaseSet.has(id)) {
        anchor = id;
      } else {
        const list = runs.get(anchor) ?? [];

        list.push(id);
        runs.set(anchor, list);
      }
    }

    return runs;
  };

  const curAdditions = collectAdditions(curFiltered);
  const incAdditions = collectAdditions(incFiltered);
  const result: string[] = [];
  const emitted = new Set<string>();
  const appendRun = (ids: readonly string[] | undefined) => {
    if (!ids) return;
    for (const id of ids) {
      if (!emitted.has(id)) {
        emitted.add(id);
        result.push(id);
      }
    }
  };

  appendRun(curAdditions.get(null));
  appendRun(incAdditions.get(null));

  for (const anchor of mergedBaseOrder) {
    if (!emitted.has(anchor)) {
      emitted.add(anchor);
      result.push(anchor);
    }
    appendRun(curAdditions.get(anchor));
    appendRun(incAdditions.get(anchor));
  }

  for (const id of belongingIds) {
    if (!emitted.has(id)) {
      emitted.add(id);
      result.push(id);
    }
  }

  if (reorderConflictIds.length > 0) {
    return {
      conflict: true,
      conflictingIds: reorderConflictIds,
      fallbackIds: result,
    };
  }

  return { conflict: false, ids: result };
};

export const gridSpecFromSchemaApi = <V extends Value>(
  schema: EditorStateSchemaApi<V>,
  docs: readonly ComparisonDocument[]
): GridSchemaSpec | null => {
  const types = new Set<string>();
  const visit = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.type === 'string') types.add(node.type);
      visit(node.children);
    }
  };

  for (const doc of docs) {
    visit(doc.children);
    if (doc.roots) {
      for (const key of Object.keys(doc.roots)) {
        visit(readNamedRootChildren(doc.roots, key) ?? []);
      }
    }
  }

  const grids = new Map<string, GridElementSpec>();
  const rows = new Map<string, GridRowSpec>();
  const cells = new Map<string, GridCellSpec>();

  for (const type of types) {
    const structure = schema.element(type)?.structure;

    if (structure?.kind !== 'grid') continue;
    if (structure.role === 'grid') {
      grids.set(type, {
        columnSizesKey: null,
        defaultRowTemplate: null,
      });
    } else if (structure.role === 'row') {
      rows.set(type, { defaultCellTemplate: null });
    } else if (structure.role === 'cell') {
      cells.set(type, {
        columnSpanKey: structure.columnSpan?.key ?? null,
        rowSpanKey: structure.rowSpan?.key ?? null,
      });
    }
  }

  return grids.size > 0 ? { cells, grids, rows } : null;
};

export const detectGridConflict = (
  baseGrid: JsonElementNode,
  currentGrid: JsonElementNode,
  incomingGrid: JsonElementNode,
  mergedGrid: JsonElementNode,
  spec: GridSchemaSpec
): boolean => {
  if (jsonEqual(baseGrid, currentGrid) || jsonEqual(baseGrid, incomingGrid)) {
    return false;
  }

  const collectCells = (grid: JsonElementNode) => {
    const cells = new Map<string, JsonElementNode>();

    for (const row of grid.children) {
      if (!isElementNode(row)) continue;
      for (const cell of row.children) {
        if (!isElementNode(cell)) continue;
        const id = storedElementIdOf(cell);

        if (id) cells.set(id, cell);
      }
    }

    return cells;
  };

  const baseCells = collectCells(baseGrid);
  const curCells = collectCells(currentGrid);
  const incCells = collectCells(incomingGrid);

  for (const [cellId, baseCell] of baseCells) {
    const curCell = curCells.get(cellId);
    const incCell = incCells.get(cellId);

    if (!curCell || !incCell || typeof baseCell.type !== 'string') continue;

    const cellSpec = spec.cells.get(baseCell.type);

    if (!cellSpec) continue;

    const colKey = cellSpec.columnSpanKey;
    const rowKey = cellSpec.rowSpanKey;
    const curChangedCol =
      colKey !== null && !jsonEqual(baseCell[colKey], curCell[colKey]);
    const curChangedRow =
      rowKey !== null && !jsonEqual(baseCell[rowKey], curCell[rowKey]);
    const incChangedCol =
      colKey !== null && !jsonEqual(baseCell[colKey], incCell[colKey]);
    const incChangedRow =
      rowKey !== null && !jsonEqual(baseCell[rowKey], incCell[rowKey]);

    if ((curChangedCol && incChangedRow) || (curChangedRow && incChangedCol)) {
      return true;
    }
  }

  const layout = analyzeGridLayout(mergedGrid, spec);

  if (layout === 'overlap') return true;
  if (layout.overflowClamps.length > 0) return true;
  if (layout.rowCols.some((cols) => cols !== layout.colCount)) return true;

  return false;
};

export const closedSliceOf = <V extends Value>(
  nodes: readonly JsonNode[]
): ContentSlice<V> =>
  Object.freeze({
    content: Object.freeze([...nodes]),
    openEnd: 0,
    openStart: 0,
  }) as unknown as ContentSlice<V>;

export const spansByElementId = (
  index: ComparisonDocumentIndex
): ReadonlyMap<string, ComparisonSpan> => {
  const map = new Map<string, ComparisonSpan>();

  for (const entry of index.nodes) {
    if (entry.kind !== 'element') continue;
    const id = storedElementIdOf(entry.node);

    if (id) map.set(id, entry.span);
  }

  return map;
};

export const buildMergeRegion = <V extends Value>(
  record: ElementRecord | undefined,
  spans: ReadonlyMap<string, ComparisonSpan>,
  namespace: 'base' | 'current' | 'incoming'
): ReadonlyArray<MergeRegion<V>> => {
  if (!record) return Object.freeze([]);
  const span = spans.get(record.id) ?? { from: 0, root: record.root, to: 0 };

  return Object.freeze([
    Object.freeze({
      content: closedSliceOf<V>([record.node]),
      placement: Object.freeze({
        namespace,
        nextId: record.nextId,
        parentId: record.parentId,
        previousId: record.prevId,
      }),
      span,
    }),
  ]);
};
