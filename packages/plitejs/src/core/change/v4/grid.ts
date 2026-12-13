import { getDefined } from '../../../internal/get-defined';
import { readNamedRootChildren } from '../../../internal/root-location';
import { REPAIR_SCOPE, parseScopedElementId } from '../../reserved-element-id';
import type {
  CompiledEditorSchema,
  CompiledSchemaConstructionPlan,
} from '../../schema-compiler';
import { cloneJson, jsonEqual } from '../json';
import { visitRootNames } from '../lazy-root';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../tokens';
import { applyV4Steps } from './apply';
import type { V4Step } from './types';

export type GridElementSpec = Readonly<{
  columnSizesKey: string | null;
  defaultRowTemplate: JsonElementNode | null;
}>;

export type GridRowSpec = Readonly<{
  defaultCellTemplate: JsonElementNode | null;
}>;

export type GridCellSpec = Readonly<{
  columnSpanKey: string | null;
  rowSpanKey: string | null;
}>;

export type GridSchemaSpec = Readonly<{
  cells: ReadonlyMap<string, GridCellSpec>;
  grids: ReadonlyMap<string, GridElementSpec>;
  rows: ReadonlyMap<string, GridRowSpec>;
}>;

const fnv1a32 = (input: string): number => {
  let hash = 0x81_1c_9d_c5;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }

  return hash >>> 0;
};

const buildTemplateFromPlan = (
  schema: CompiledEditorSchema,
  plan: CompiledSchemaConstructionPlan | null,
  visited = new Set<string>()
): JsonNode | null => {
  if (!plan) return null;
  if (plan.kind === 'text') return { text: '' };
  if (visited.has(plan.type)) return null;

  const element = schema.elements.byType.get(plan.type);

  if (!element) return null;

  const nextVisited = new Set(visited);

  nextVisited.add(plan.type);

  const props: Record<string, unknown> = {
    ...(plan.properties ? cloneJson(plan.properties) : {}),
    type: plan.type,
  };

  for (const propertyId of element.construction.materializedPropertyIds) {
    const compiledProp = schema.properties.byId.get(propertyId);

    if (!compiledProp || typeof compiledProp.key !== 'string') continue;
    if (Object.hasOwn(props, compiledProp.key)) continue;
    if (Object.hasOwn(compiledProp.descriptor, 'default')) {
      props[compiledProp.key] = cloneJson(compiledProp.descriptor.default);
    }
  }

  const children: JsonNode[] = [];
  const program = element.content;

  if (program) {
    if (program.prefix) {
      for (const slot of program.prefix) {
        const built = buildTemplateFromPlan(
          schema,
          { kind: 'element', properties: slot.properties, type: slot.type },
          nextVisited
        );

        if (built) children.push(built);
      }
    }

    const tail = program.remainder ?? program;
    const needed = Math.max(
      tail.min,
      tail.allowsText && children.length === 0 ? 1 : 0
    );

    if (needed > 0) {
      const childTemplate = buildTemplateFromPlan(
        schema,
        tail.defaultPlan ?? (tail.allowsText ? { kind: 'text' } : null),
        nextVisited
      );

      if (childTemplate) {
        for (let count = 0; count < needed; count += 1) {
          children.push(cloneJson(childTemplate));
        }
      }
    }
  }

  if (children.length === 0) {
    children.push({ text: '' });
  }

  return {
    ...props,
    children,
  };
};

const GRID_SCHEMA_SPEC_CACHE = new WeakMap<
  CompiledEditorSchema,
  GridSchemaSpec | null
>();

/**
 * Derives a neutral grid specification purely from a compiled editor schema's
 * declared `grid` structures and `defaultPlan`s. Returns `null` when the schema
 * declares no grid elements.
 *
 * @internal
 */
export const gridSchemaSpecOf = (
  schema: CompiledEditorSchema
): GridSchemaSpec | null => {
  if (GRID_SCHEMA_SPEC_CACHE.has(schema)) {
    return GRID_SCHEMA_SPEC_CACHE.get(schema) ?? null;
  }

  const grids = new Map<string, GridElementSpec>();
  const rows = new Map<string, GridRowSpec>();
  const cells = new Map<string, GridCellSpec>();

  for (const [type, element] of schema.elements.byType) {
    if (element.structure?.kind !== 'grid') continue;

    switch (element.structure.role) {
      case 'grid': {
        const defaultRow = buildTemplateFromPlan(
          schema,
          element.content?.defaultPlan ?? null
        );

        grids.set(type, {
          columnSizesKey: element.structure.columnSizes?.key ?? null,
          defaultRowTemplate:
            defaultRow && isElementNode(defaultRow) ? defaultRow : null,
        });
        break;
      }
      case 'row': {
        const defaultCell = buildTemplateFromPlan(
          schema,
          element.content?.defaultPlan ?? null
        );

        rows.set(type, {
          defaultCellTemplate:
            defaultCell && isElementNode(defaultCell) ? defaultCell : null,
        });
        break;
      }
      case 'cell': {
        cells.set(type, {
          columnSpanKey: element.structure.columnSpan?.key ?? null,
          rowSpanKey: element.structure.rowSpan?.key ?? null,
        });
        break;
      }
    }
  }

  const spec = grids.size === 0 ? null : { cells, grids, rows };

  GRID_SCHEMA_SPEC_CACHE.set(schema, spec);

  return spec;
};

const collectAllIds = (value: JsonEditorValue): Set<string> => {
  const ids = new Set<string>();
  const walk = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) ids.add(node.id);
      walk(node.children);
    }
  };

  walk(value.children);
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const nodes = readNamedRootChildren(value.roots, root);

      if (nodes) walk(nodes);
    }
  }

  return ids;
};

const mintRepairId = (seed: string, usedIds: Set<string>): string => {
  let counter = fnv1a32(seed);

  while (usedIds.has(`${REPAIR_SCOPE}.${counter}`)) {
    counter = (counter + 1) >>> 0;
  }

  const id = `${REPAIR_SCOPE}.${counter}`;

  usedIds.add(id);

  return id;
};

const stampTemplateIds = (
  template: JsonElementNode,
  seedPrefix: string,
  usedIds: Set<string>
): JsonElementNode => {
  const id = mintRepairId(seedPrefix, usedIds);
  const children = template.children.map((child, index) =>
    isElementNode(child)
      ? stampTemplateIds(child, `${seedPrefix}:${index}`, usedIds)
      : cloneJson(child)
  );
  const { id: _ignored, ...rest } = template;

  return {
    ...cloneJson(rest),
    children,
    id,
  };
};

const readPositiveSpan = (
  node: JsonElementNode,
  key: string | null
): number => {
  if (!key) return 1;

  const raw = node[key];

  return typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;
};

const isColumnSizesArray = (
  value: unknown
): value is ReadonlyArray<number | null> =>
  Array.isArray(value) &&
  value.every(
    (entry) =>
      entry === null ||
      (typeof entry === 'number' && Number.isFinite(entry) && entry > 0)
  );

type GridDocumentIndex = Readonly<{
  elements: ReadonlyMap<string, JsonElementNode>;
  gridAncestorOf: ReadonlyMap<string, string>;
  grids: ReadonlyMap<string, JsonElementNode>;
}>;

const findGridsAndAncestors = (
  value: JsonEditorValue,
  spec: GridSchemaSpec
): GridDocumentIndex => {
  const elements = new Map<string, JsonElementNode>();
  const gridAncestorOf = new Map<string, string>();
  const grids = new Map<string, JsonElementNode>();

  const walk = (nodes: readonly JsonNode[], currentGrid: string | null) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;

      const id =
        typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
      const isGrid = typeof node.type === 'string' && spec.grids.has(node.type);
      const nextGrid = isGrid && id ? id : currentGrid;

      if (id) {
        elements.set(id, node);
        if (isGrid) grids.set(id, node);
        if (nextGrid !== null) gridAncestorOf.set(id, nextGrid);
      }

      walk(node.children, nextGrid);
    }
  };

  walk(value.children, null);
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const nodes = readNamedRootChildren(value.roots, root);

      if (nodes) walk(nodes, null);
    }
  }

  return { elements, gridAncestorOf, grids };
};

const hasOwnKeyInSetProps = (
  step: Extract<V4Step, { op: 'set_props' }>,
  key: string | null
): boolean => {
  if (!key) return false;

  return (
    (step.set !== undefined && Object.hasOwn(step.set, key)) ||
    (step.unset !== undefined && step.unset.includes(key))
  );
};

const isGridStructuralType = (type: unknown, spec: GridSchemaSpec): boolean =>
  typeof type === 'string' &&
  (spec.grids.has(type) || spec.rows.has(type) || spec.cells.has(type));

const isGridOrRowType = (type: unknown, spec: GridSchemaSpec): boolean =>
  typeof type === 'string' && (spec.grids.has(type) || spec.rows.has(type));

const collectStructurallyTouchedGrids = (
  steps: readonly V4Step[],
  indexes: readonly GridDocumentIndex[],
  spec: GridSchemaSpec
): Set<string> => {
  const touched = new Set<string>();
  const addIfMatching = (
    id: string,
    predicate: (node: JsonElementNode) => boolean
  ) => {
    for (const index of indexes) {
      const node = index.elements.get(id);

      if (!node || !predicate(node)) continue;

      const gridId = index.gridAncestorOf.get(id);

      if (gridId) touched.add(gridId);
    }
  };

  for (const step of steps) {
    switch (step.op) {
      case 'insert_node': {
        if ('id' in step.to) {
          addIfMatching(step.to.id, (node) => isGridOrRowType(node.type, spec));
        }
        if (
          typeof step.node.id === 'string' &&
          isGridStructuralType(step.node.type, spec)
        ) {
          addIfMatching(step.node.id, (node) =>
            isGridStructuralType(node.type, spec)
          );
        }
        break;
      }
      case 'join_nodes': {
        addIfMatching(step.target, (node) =>
          isGridStructuralType(node.type, spec)
        );
        addIfMatching(step.source, (node) =>
          isGridStructuralType(node.type, spec)
        );
        break;
      }
      case 'move_node': {
        addIfMatching(step.id, (node) => isGridStructuralType(node.type, spec));
        if ('id' in step.to) {
          addIfMatching(step.to.id, (node) => isGridOrRowType(node.type, spec));
        }
        break;
      }
      case 'remove_node': {
        addIfMatching(step.id, (node) => isGridStructuralType(node.type, spec));
        break;
      }
      case 'set_props': {
        addIfMatching(step.id, (node) => {
          if (typeof node.type !== 'string') return false;
          if (
            hasOwnKeyInSetProps(step, 'type') &&
            isGridStructuralType(node.type, spec)
          ) {
            return true;
          }

          const gridSpecEntry = spec.grids.get(node.type);

          if (gridSpecEntry) {
            return hasOwnKeyInSetProps(step, gridSpecEntry.columnSizesKey);
          }

          const cellSpec = spec.cells.get(node.type);

          if (cellSpec) {
            return (
              hasOwnKeyInSetProps(step, cellSpec.columnSpanKey) ||
              hasOwnKeyInSetProps(step, cellSpec.rowSpanKey)
            );
          }

          return false;
        });
        break;
      }
      case 'split_node': {
        addIfMatching(step.id, (node) => isGridStructuralType(node.type, spec));
        addIfMatching(step.newId, (node) =>
          isGridStructuralType(node.type, spec)
        );
        break;
      }
      default: {
        break;
      }
    }
  }

  return touched;
};

type GridLayout = Readonly<{
  cellStartCol: ReadonlyMap<string, number>;
  cellSingleCol: ReadonlyMap<string, number>;
  colCount: number;
  occupied: ReadonlyMap<string, string>;
  overflowClamps: ReadonlyArray<
    Readonly<{
      cellId: string;
      key: string;
      nextSpan: number;
    }>
  >;
  rowCols: readonly number[];
}>;

export const analyzeGridLayout = (
  grid: JsonElementNode,
  spec: GridSchemaSpec
): GridLayout | 'overlap' => {
  const rows = grid.children.filter(isElementNode);
  const occupied = new Map<string, string>();
  const cellStartCol = new Map<string, number>();
  const cellSingleCol = new Map<string, number>();
  const rowCols: number[] = [];
  const overflowClamps: Array<
    Readonly<{ cellId: string; key: string; nextSpan: number }>
  > = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = getDefined(rows[rowIndex]);
    const cells = row.children.filter(isElementNode);
    let col = 0;

    for (const cell of cells) {
      while (occupied.has(`${rowIndex},${col}`)) col += 1;

      const cellSpec =
        typeof cell.type === 'string' ? spec.cells.get(cell.type) : undefined;
      const colSpan = readPositiveSpan(cell, cellSpec?.columnSpanKey ?? null);
      const rawRowSpan = readPositiveSpan(cell, cellSpec?.rowSpanKey ?? null);
      const maxRowSpan = rows.length - rowIndex;
      const rowSpan = Math.min(rawRowSpan, maxRowSpan);
      const cellId = typeof cell.id === 'string' ? cell.id : '';

      if (rowSpan !== rawRowSpan && cellId && cellSpec?.rowSpanKey) {
        overflowClamps.push({
          cellId,
          key: cellSpec.rowSpanKey,
          nextSpan: rowSpan,
        });
      }

      if (cellId) {
        cellStartCol.set(cellId, col);
        if (colSpan === 1) cellSingleCol.set(cellId, col);
      }

      for (let rr = rowIndex; rr < rowIndex + rowSpan; rr += 1) {
        for (let cc = col; cc < col + colSpan; cc += 1) {
          const slotKey = `${rr},${cc}`;

          if (occupied.has(slotKey)) return 'overlap';
          occupied.set(slotKey, cellId);
        }
      }

      col += colSpan;
    }

    while (occupied.has(`${rowIndex},${col}`)) col += 1;
    rowCols.push(col);
  }

  return {
    cellSingleCol,
    cellStartCol,
    colCount: rowCols.length > 0 ? Math.max(...rowCols) : 0,
    occupied,
    overflowClamps,
    rowCols,
  };
};

const findConflictingSameCellSpanGridIds = (
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  baseIndex: Readonly<{
    elements: ReadonlyMap<string, JsonElementNode>;
    gridAncestorOf: ReadonlyMap<string, string>;
  }>,
  spec: GridSchemaSpec
): readonly string[] => {
  const spanEditsOf = (steps: readonly V4Step[]) => {
    const map = new Map<string, Set<'col' | 'row'>>();

    for (const step of steps) {
      if (step.op !== 'set_props') continue;

      const node = baseIndex.elements.get(step.id);

      if (!node || typeof node.type !== 'string') continue;

      const cellSpec = spec.cells.get(node.type);

      if (!cellSpec) continue;

      const touchedKeys = new Set<string>([
        ...Object.keys(step.set ?? {}),
        ...(step.unset ?? []),
      ]);
      const kinds = map.get(step.id) ?? new Set<'col' | 'row'>();

      if (cellSpec.columnSpanKey && touchedKeys.has(cellSpec.columnSpanKey)) {
        kinds.add('col');
      }
      if (cellSpec.rowSpanKey && touchedKeys.has(cellSpec.rowSpanKey)) {
        kinds.add('row');
      }
      if (kinds.size > 0) map.set(step.id, kinds);
    }

    return map;
  };

  const aSpans = spanEditsOf(aSteps);
  const bSpans = spanEditsOf(bSteps);
  const conflictingGridIds = new Set<string>();

  for (const [cellId, aKinds] of aSpans) {
    const bKinds = bSpans.get(cellId);

    if (!bKinds) continue;
    // Concurrent colSpan vs rowSpan on the same cell produces an unmerged L-shape conflict.
    if (
      (aKinds.has('col') && bKinds.has('row')) ||
      (aKinds.has('row') && bKinds.has('col'))
    ) {
      const gridId = baseIndex.gridAncestorOf.get(cellId);

      if (gridId) conflictingGridIds.add(gridId);
    }
  }

  return [...conflictingGridIds].sort((left, right) =>
    left.localeCompare(right)
  );
};

const didColumnsChange = (
  from: GridLayout | 'overlap' | null,
  to: GridLayout | 'overlap' | null
): boolean => {
  if (!from || !to || from === 'overlap' || to === 'overlap') return true;
  if (from.colCount !== to.colCount) return true;

  for (const [cellId, col] of from.cellStartCol) {
    const nextCol = to.cellStartCol.get(cellId);

    if (nextCol !== undefined && nextCol !== col) return true;
  }

  return false;
};

const mergeColumnSizes = ({
  afterAGrid,
  afterBGrid,
  baseGrid,
  columnSizesKey,
  repairedGrid,
  spec,
}: Readonly<{
  afterAGrid: JsonElementNode | undefined;
  afterBGrid: JsonElementNode | undefined;
  baseGrid: JsonElementNode | undefined;
  columnSizesKey: string;
  repairedGrid: JsonElementNode;
  spec: GridSchemaSpec;
}>): ReadonlyArray<number | null> | null => {
  const baseSizes =
    baseGrid && isColumnSizesArray(baseGrid[columnSizesKey])
      ? baseGrid[columnSizesKey]
      : undefined;
  const aSizes =
    afterAGrid && isColumnSizesArray(afterAGrid[columnSizesKey])
      ? afterAGrid[columnSizesKey]
      : undefined;
  const bSizes =
    afterBGrid && isColumnSizesArray(afterBGrid[columnSizesKey])
      ? afterBGrid[columnSizesKey]
      : undefined;

  if (!baseSizes && !aSizes && !bSizes) return null;

  const repairedLayout = analyzeGridLayout(repairedGrid, spec);

  if (repairedLayout === 'overlap' || repairedLayout.colCount === 0) {
    return null;
  }

  const baseLayout = baseGrid ? analyzeGridLayout(baseGrid, spec) : null;
  const aLayout = afterAGrid ? analyzeGridLayout(afterAGrid, spec) : null;
  const bLayout = afterBGrid ? analyzeGridLayout(afterBGrid, spec) : null;

  const aTouchedCols =
    !jsonEqual(aSizes, baseSizes) || didColumnsChange(baseLayout, aLayout);
  const bTouchedCols =
    !jsonEqual(bSizes, baseSizes) || didColumnsChange(baseLayout, bLayout);

  if (!(aTouchedCols && bTouchedCols)) return null;

  const mapCol = (
    cellIds: readonly string[],
    layout: GridLayout | 'overlap' | null
  ): number | undefined => {
    if (!layout || layout === 'overlap') return undefined;
    for (const id of cellIds) {
      const single = layout.cellSingleCol.get(id);

      if (single !== undefined) return single;
    }
    for (const id of cellIds) {
      const start = layout.cellStartCol.get(id);

      if (start !== undefined) return start;
    }

    return undefined;
  };

  // Group non-repair cell IDs per canonical column index in repairedGrid
  const colCellIds: string[][] = Array.from(
    { length: repairedLayout.colCount },
    () => []
  );

  for (const [cellId, col] of repairedLayout.cellSingleCol) {
    if (col < colCellIds.length) colCellIds[col].push(cellId);
  }
  for (const [cellId, col] of repairedLayout.cellStartCol) {
    if (col < colCellIds.length && !colCellIds[col].includes(cellId)) {
      colCellIds[col].push(cellId);
    }
  }

  const mergedSizes: Array<number | null> = [];

  for (let col = 0; col < repairedLayout.colCount; col += 1) {
    const ids = colCellIds[col];
    const cBase = mapCol(ids, baseLayout);
    const cA = mapCol(ids, aLayout);
    const cB = mapCol(ids, bLayout);

    if (cBase !== undefined) {
      const baseVal = baseSizes?.[cBase] ?? null;
      const aVal = cA !== undefined ? (aSizes?.[cA] ?? null) : undefined;
      const bVal = cB !== undefined ? (bSizes?.[cB] ?? null) : undefined;
      const aChanged =
        aSizes !== undefined && cA !== undefined && !jsonEqual(aVal, baseVal);
      const bChanged =
        bSizes !== undefined && cB !== undefined && !jsonEqual(bVal, baseVal);

      if (bChanged) mergedSizes.push(bVal ?? null);
      else if (aChanged) mergedSizes.push(aVal ?? null);
      else mergedSizes.push(baseVal);
    } else if (cB !== undefined && bSizes?.[cB] !== undefined) {
      mergedSizes.push(bSizes[cB]);
    } else if (cA !== undefined && aSizes?.[cA] !== undefined) {
      mergedSizes.push(aSizes[cA]);
    } else {
      mergedSizes.push(null);
    }
  }

  return mergedSizes;
};

const computeCanonicalGridRepairSteps = ({
  afterA,
  afterB,
  base,
  gridIds,
  gridSpec,
  source,
  usedIds,
}: Readonly<{
  afterA: JsonEditorValue;
  afterB: JsonEditorValue;
  base: JsonEditorValue;
  gridIds: readonly string[];
  gridSpec: GridSchemaSpec;
  source: JsonEditorValue;
  usedIds: Set<string>;
}>): readonly V4Step[] | Readonly<{ conflictGridId: string }> => {
  const baseIndex = findGridsAndAncestors(base, gridSpec);
  const aIndex = findGridsAndAncestors(afterA, gridSpec);
  const bIndex = findGridsAndAncestors(afterB, gridSpec);
  const steps: V4Step[] = [];
  let working = source;

  for (const gridId of gridIds) {
    const workingIndex = findGridsAndAncestors(working, gridSpec);
    let gridNode = workingIndex.grids.get(gridId);

    if (!gridNode || typeof gridNode.type !== 'string') continue;

    const spec = gridSpec.grids.get(gridNode.type);

    if (!spec) continue;

    const baseGrid = baseIndex.grids.get(gridId);
    const baseLayout = baseGrid ? analyzeGridLayout(baseGrid, gridSpec) : null;
    const baseColCount =
      baseLayout && baseLayout !== 'overlap' ? baseLayout.colCount : 1;

    // 1. Pre-schema zero-row repair
    const liveRows = gridNode.children.filter(isElementNode);

    if (liveRows.length === 0 && spec.defaultRowTemplate) {
      const targetCols = Math.max(1, baseColCount);
      const rowSpec =
        typeof spec.defaultRowTemplate.type === 'string'
          ? gridSpec.rows.get(spec.defaultRowTemplate.type)
          : undefined;
      const rowNode = stampTemplateIds(
        spec.defaultRowTemplate,
        `${gridId}:zero-row:0`,
        usedIds
      );
      const cells: JsonNode[] = [];

      if (rowSpec?.defaultCellTemplate) {
        for (let col = 0; col < targetCols; col += 1) {
          cells.push(
            stampTemplateIds(
              rowSpec.defaultCellTemplate,
              `${gridId}:zero-row:0:cell:${col}`,
              usedIds
            )
          );
        }
      } else {
        cells.push(...rowNode.children);
      }

      const fullRow: JsonElementNode = { ...rowNode, children: cells };
      const step: V4Step = {
        node: fullRow,
        op: 'insert_node',
        to: { id: gridId, index: 0 },
      };

      steps.push(step);
      working = applyV4Steps(working, [step]);
      gridNode = findGridsAndAncestors(working, gridSpec).grids.get(gridId);
      if (!gridNode) continue;
    }

    // 2. Occupancy & destructive overlap check + rowSpan overflow clamping
    const layout = analyzeGridLayout(gridNode, gridSpec);

    if (layout === 'overlap') return { conflictGridId: gridId };

    if (layout.overflowClamps.length > 0) {
      const clampSteps: V4Step[] = layout.overflowClamps.map(
        ({ cellId, key, nextSpan }) =>
          nextSpan <= 1
            ? { id: cellId, op: 'set_props', unset: [key] }
            : { id: cellId, op: 'set_props', set: { [key]: nextSpan } }
      );

      steps.push(...clampSteps);
      working = applyV4Steps(working, clampSteps);
      gridNode = findGridsAndAncestors(working, gridSpec).grids.get(gridId);
      if (!gridNode) continue;
    }

    // 3. Ragged-row repair (missing cells)
    const rowsAfterClamp = gridNode.children.filter(isElementNode);
    const layoutAfterClamp = analyzeGridLayout(gridNode, gridSpec);

    if (layoutAfterClamp === 'overlap') return { conflictGridId: gridId };

    const maxCols = Math.max(1, layoutAfterClamp.colCount);
    const padSteps: V4Step[] = [];

    for (let rowIndex = 0; rowIndex < rowsAfterClamp.length; rowIndex += 1) {
      const row = getDefined(rowsAfterClamp[rowIndex]);
      const rowId = typeof row.id === 'string' ? row.id : null;
      const rowColCount = layoutAfterClamp.rowCols[rowIndex] ?? 0;

      if (!rowId || rowColCount >= maxCols || typeof row.type !== 'string') {
        continue;
      }

      const rowSpec = gridSpec.rows.get(row.type);

      if (!rowSpec?.defaultCellTemplate) continue;

      let insertIndex = row.children.length;

      for (let col = rowColCount; col < maxCols; col += 1) {
        if (layoutAfterClamp.occupied.has(`${rowIndex},${col}`)) continue;

        const cellNode = stampTemplateIds(
          rowSpec.defaultCellTemplate,
          `${gridId}:${rowId}:pad:${col}`,
          usedIds
        );

        padSteps.push({
          node: cellNode,
          op: 'insert_node',
          to: { id: rowId, index: insertIndex },
        });
        insertIndex += 1;
      }
    }

    if (padSteps.length > 0) {
      steps.push(...padSteps);
      working = applyV4Steps(working, padSteps);
      gridNode = findGridsAndAncestors(working, gridSpec).grids.get(gridId);
      if (!gridNode) continue;
    }

    // 4. 3-way slot-level columnSizes merge & column insert/delete shift
    if (spec.columnSizesKey) {
      const nextSizes = mergeColumnSizes({
        afterAGrid: aIndex.grids.get(gridId),
        afterBGrid: bIndex.grids.get(gridId),
        baseGrid,
        columnSizesKey: spec.columnSizesKey,
        repairedGrid: gridNode,
        spec: gridSpec,
      });

      if (
        nextSizes !== null &&
        !jsonEqual(gridNode[spec.columnSizesKey], nextSizes)
      ) {
        const sizeStep: V4Step = {
          id: gridId,
          op: 'set_props',
          set: { [spec.columnSizesKey]: [...nextSizes] },
        };

        steps.push(sizeStep);
        working = applyV4Steps(working, [sizeStep]);
      }
    }
  }

  return steps;
};

export type GridCanonicalizeResult =
  | Readonly<{
      aPrime: readonly V4Step[];
      after: JsonEditorValue;
      bPrime: readonly V4Step[];
      ok: true;
    }>
  | Readonly<{
      conflictingGridIds?: readonly string[];
      ok: false;
      reason: 'grid-conflict';
    }>;

/**
 * Pure deterministic grid canonicalizer run identically on client and server
 * inside `rebaseV4Changes`. Preserves convergence:
 *   `applyV4Steps(afterA, bPrime) === after === applyV4Steps(afterB, aPrime)`
 *
 * @internal
 */
export const canonicalizeRebasedGrids = ({
  aPrime,
  aSteps,
  afterA,
  afterB,
  base,
  bPrime,
  bSteps,
  gridSpec,
  merged,
}: Readonly<{
  aPrime: readonly V4Step[];
  aSteps: readonly V4Step[];
  afterA: JsonEditorValue;
  afterB: JsonEditorValue;
  base: JsonEditorValue;
  bPrime: readonly V4Step[];
  bSteps: readonly V4Step[];
  gridSpec: GridSchemaSpec;
  merged: JsonEditorValue;
}>): GridCanonicalizeResult => {
  const baseIndex = findGridsAndAncestors(base, gridSpec);
  const aIndex = findGridsAndAncestors(afterA, gridSpec);
  const bIndex = findGridsAndAncestors(afterB, gridSpec);
  const mergedIndex = findGridsAndAncestors(merged, gridSpec);

  if (mergedIndex.grids.size === 0) {
    return { aPrime, after: merged, bPrime, ok: true };
  }

  const indexes = [baseIndex, aIndex, bIndex, mergedIndex] as const;
  const aTouchedGrids = collectStructurallyTouchedGrids(
    aSteps,
    indexes,
    gridSpec
  );
  const bTouchedGrids = collectStructurallyTouchedGrids(
    bSteps,
    indexes,
    gridSpec
  );
  const touchedGridIds = new Set<string>();

  for (const gridId of aTouchedGrids) {
    if (bTouchedGrids.has(gridId) && mergedIndex.grids.has(gridId)) {
      touchedGridIds.add(gridId);
    }
  }

  if (touchedGridIds.size === 0) {
    return { aPrime, after: merged, bPrime, ok: true };
  }

  const sameCellSpanConflictGrids = findConflictingSameCellSpanGridIds(
    aSteps,
    bSteps,
    baseIndex,
    gridSpec
  );

  if (sameCellSpanConflictGrids.length > 0) {
    return {
      conflictingGridIds: sameCellSpanConflictGrids,
      ok: false,
      reason: 'grid-conflict',
    };
  }

  const orderedGridIds = [...touchedGridIds].sort((left, right) =>
    left.localeCompare(right)
  );
  const bRepairSteps = computeCanonicalGridRepairSteps({
    afterA,
    afterB,
    base,
    gridIds: orderedGridIds,
    gridSpec,
    source: merged,
    usedIds: collectAllIds(merged),
  });

  if ('conflictGridId' in bRepairSteps) {
    return {
      conflictingGridIds: [bRepairSteps.conflictGridId],
      ok: false,
      reason: 'grid-conflict',
    };
  }

  if (bRepairSteps.length === 0) {
    return { aPrime, after: merged, bPrime, ok: true };
  }

  const repaired = applyV4Steps(merged, bRepairSteps);
  const afterBA = applyV4Steps(afterB, aPrime);
  const aRepairSteps = computeCanonicalGridRepairSteps({
    afterA,
    afterB,
    base,
    gridIds: orderedGridIds,
    gridSpec,
    source: afterBA,
    usedIds: collectAllIds(afterBA),
  });

  if ('conflictGridId' in aRepairSteps) {
    return {
      conflictingGridIds: [aRepairSteps.conflictGridId],
      ok: false,
      reason: 'grid-conflict',
    };
  }

  return {
    aPrime: [...aPrime, ...aRepairSteps],
    after: repaired,
    bPrime: [...bPrime, ...bRepairSteps],
    ok: true,
  };
};

/**
 * Collects all element IDs minted under the reserved `repair` scope inside
 * `steps` (used by server admission to distinguish canonicalizer-minted repair
 * IDs from peer-forged `repair.*` IDs).
 *
 * @internal
 */
export const collectRepairIdsFromSteps = (
  steps: readonly V4Step[]
): ReadonlySet<string> => {
  const ids = new Set<string>();
  const walkNode = (node: JsonNode) => {
    if (!isElementNode(node)) return;
    if (typeof node.id === 'string') {
      const parsed = parseScopedElementId(node.id);

      if (parsed?.scope === REPAIR_SCOPE) ids.add(node.id);
    }
    for (const child of node.children) walkNode(child);
  };

  for (const step of steps) {
    if (step.op === 'insert_node') {
      walkNode(step.node);
    }
  }

  return ids;
};

/**
 * Reports whether `steps` structurally touch any grid in `before` or `after`
 * under `gridSpec` (matching the scope that `canonicalizeRebasedGrids` can
 * repair).
 *
 * @internal
 */
export const stepsTouchGrid = (
  steps: readonly V4Step[] | null,
  before: JsonEditorValue,
  after: JsonEditorValue,
  gridSpec: GridSchemaSpec | null
): boolean => {
  if (!gridSpec || !steps || steps.length === 0) return false;

  const beforeIndex = findGridsAndAncestors(before, gridSpec);
  const afterIndex = findGridsAndAncestors(after, gridSpec);

  if (beforeIndex.grids.size === 0 && afterIndex.grids.size === 0) {
    return false;
  }

  return (
    collectStructurallyTouchedGrids(steps, [beforeIndex, afterIndex], gridSpec)
      .size > 0
  );
};
