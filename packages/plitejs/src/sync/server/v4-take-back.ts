import {
  type DocumentChange,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
  withoutRetainedRecordSets,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../../core/change/tokens';
import {
  type GridSchemaSpec,
  gridSchemaSpecOf,
} from '../../core/change/v4/grid';
import { collectElementIds, touchedIdsOfSteps } from '../../core/change/v4/ids';
import type { V4Place, V4Step } from '../../core/change/v4/types';
import type { LaterEntry } from '../../core/change/window';
import {
  getRecordText,
  getValueRecords,
  type RecordStore,
  showValueRecords,
} from '../../core/record-store';
import {
  getCompiledPropertyMergeStrategy,
  type CompiledEditorSchema,
} from '../../core/schema-compiler';
import { rebaseOver, sameDocument } from '../wire/protocol';
import type { SyncGrant, SyncWriteCheck } from './grant';

export type { LaterEntry } from '../../core/change/window';

export type PutEntry = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChange;
  /** The entries admitted since, oldest first. */
  later: readonly LaterEntry[];
  writer: string;
}>;

const ROOT_LIST_PREFIX = 'root:';

type DocumentTreeIndex = Readonly<{
  ancestorsOfId: ReadonlyMap<string, readonly string[]>;
  gridAncestorOf: ReadonlyMap<string, string>;
  nodesById: ReadonlyMap<string, JsonElementNode>;
  parentOfId: ReadonlyMap<string, string>;
}>;

const indexDocumentTree = (
  value: JsonEditorValue,
  gridSpec: GridSchemaSpec | null
): DocumentTreeIndex => {
  const ancestorsOfId = new Map<string, readonly string[]>();
  const gridAncestorOf = new Map<string, string>();
  const nodesById = new Map<string, JsonElementNode>();
  const parentOfId = new Map<string, string>();

  const walk = (
    nodes: readonly JsonNode[],
    parentKey: string,
    stack: readonly string[],
    activeGridId: string | null
  ) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const id =
        typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
      const nextGridId =
        id &&
        gridSpec &&
        typeof node.type === 'string' &&
        gridSpec.grids.has(node.type)
          ? id
          : activeGridId;

      if (id) {
        nodesById.set(id, node);
        parentOfId.set(id, parentKey);
        ancestorsOfId.set(id, stack);
        if (nextGridId) gridAncestorOf.set(id, nextGridId);
      }

      const nextStack = id ? [...stack, id] : stack;
      const nextParent = id ?? parentKey;

      walk(node.children, nextParent, nextStack, nextGridId);
    }
  };

  walk(value.children, `${ROOT_LIST_PREFIX}main`, [], null);
  if (value.roots) {
    for (const [rootName, nodes] of Object.entries(value.roots)) {
      walk(nodes, `${ROOT_LIST_PREFIX}${rootName}`, [], null);
    }
  }

  return { ancestorsOfId, gridAncestorOf, nodesById, parentOfId };
};

const isGridStructuralNode = (
  node: JsonElementNode | undefined,
  gridSpec: GridSchemaSpec | null
): boolean =>
  Boolean(
    gridSpec &&
    node &&
    typeof node.type === 'string' &&
    (gridSpec.grids.has(node.type) ||
      gridSpec.rows.has(node.type) ||
      gridSpec.cells.has(node.type))
  );

const isGridStructuralContainer = (
  containerId: string | undefined,
  tree: DocumentTreeIndex,
  gridSpec: GridSchemaSpec | null
): boolean => {
  if (!gridSpec || !containerId || containerId.startsWith(ROOT_LIST_PREFIX)) {
    return false;
  }
  const node = tree.nodesById.get(containerId);

  return Boolean(
    node &&
    typeof node.type === 'string' &&
    (gridSpec.grids.has(node.type) || gridSpec.rows.has(node.type))
  );
};

const touchesGridStructuralProp = (
  step: Extract<V4Step, { op: 'set_props' }>,
  node: JsonElementNode | undefined,
  gridSpec: GridSchemaSpec | null
): boolean => {
  if (!gridSpec || !node || typeof node.type !== 'string') return false;

  const grid = gridSpec.grids.get(node.type);
  const cell = gridSpec.cells.get(node.type);
  const keys = new Set<string>();

  if (grid?.columnSizesKey) keys.add(grid.columnSizesKey);
  if (cell?.columnSpanKey) keys.add(cell.columnSpanKey);
  if (cell?.rowSpanKey) keys.add(cell.rowSpanKey);
  if (keys.size === 0) return false;

  for (const key of keys) {
    if (
      (step.set && Object.hasOwn(step.set, key)) ||
      (step.unset && step.unset.includes(key)) ||
      (step.add && Object.hasOwn(step.add, key)) ||
      (step.remove && Object.hasOwn(step.remove, key))
    ) {
      return true;
    }
  }

  return false;
};

type TakeBackScope = Readonly<{
  ancestors: ReadonlySet<string>;
  direct: ReadonlySet<string>;
  lists: ReadonlySet<string>;
  structural: boolean;
}>;

const scopeOfSteps = (
  steps: readonly V4Step[],
  before: JsonEditorValue,
  after: JsonEditorValue,
  gridSpec: GridSchemaSpec | null
): TakeBackScope => {
  const beforeTree = indexDocumentTree(before, gridSpec);
  const afterTree = indexDocumentTree(after, gridSpec);
  const direct = new Set<string>();
  const lists = new Set<string>();
  let structural = false;

  const addParentList = (id: string, tree: DocumentTreeIndex) => {
    const parent = tree.parentOfId.get(id);

    if (parent) lists.add(parent);
  };
  const addPlaceList = (place: V4Place) => {
    if ('root' in place) {
      lists.add(`${ROOT_LIST_PREFIX}${place.root}`);
      return;
    }
    lists.add(place.id);
    if ('offset' in place) direct.add(place.id);
  };
  const widenGrid = (id: string | undefined, tree: DocumentTreeIndex) => {
    if (!gridSpec || !id) return;
    const gridId = tree.gridAncestorOf.get(id);

    if (gridId) direct.add(gridId);
  };

  for (const step of steps) {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        direct.add(step.target);
        break;
      }
      case 'set_props': {
        direct.add(step.id);
        if (
          touchesGridStructuralProp(
            step,
            beforeTree.nodesById.get(step.id),
            gridSpec
          ) ||
          touchesGridStructuralProp(
            step,
            afterTree.nodesById.get(step.id),
            gridSpec
          )
        ) {
          structural = true;
          widenGrid(step.id, beforeTree);
          widenGrid(step.id, afterTree);
        }
        break;
      }
      case 'insert_node': {
        structural = true;
        collectElementIds([step.node], direct);
        addPlaceList(step.to);
        const insertedId =
          typeof step.node.id === 'string' && step.node.id.length > 0
            ? step.node.id
            : undefined;
        if (insertedId) addParentList(insertedId, afterTree);

        const targetContainer =
          'id' in step.to
            ? step.to.id
            : insertedId
              ? afterTree.parentOfId.get(insertedId)
              : undefined;
        if (
          isGridStructuralNode(step.node, gridSpec) ||
          isGridStructuralContainer(targetContainer, afterTree, gridSpec)
        ) {
          widenGrid(insertedId ?? targetContainer, afterTree);
        }
        break;
      }
      case 'remove_node': {
        structural = true;
        direct.add(step.id);
        const removed = beforeTree.nodesById.get(step.id);
        if (removed) collectElementIds(removed.children, direct);
        addParentList(step.id, beforeTree);

        const parent = beforeTree.parentOfId.get(step.id);
        if (
          isGridStructuralNode(removed, gridSpec) ||
          isGridStructuralContainer(parent, beforeTree, gridSpec)
        ) {
          widenGrid(step.id, beforeTree);
        }
        break;
      }
      case 'move_node': {
        structural = true;
        direct.add(step.id);
        addParentList(step.id, beforeTree);
        addPlaceList(step.to);
        addParentList(step.id, afterTree);

        const beforeNode = beforeTree.nodesById.get(step.id);
        const afterNode = afterTree.nodesById.get(step.id);
        const sourceParent = beforeTree.parentOfId.get(step.id);
        const destParent =
          'id' in step.to ? step.to.id : afterTree.parentOfId.get(step.id);
        if (
          isGridStructuralNode(beforeNode, gridSpec) ||
          isGridStructuralNode(afterNode, gridSpec) ||
          isGridStructuralContainer(sourceParent, beforeTree, gridSpec) ||
          isGridStructuralContainer(destParent, afterTree, gridSpec)
        ) {
          widenGrid(step.id, beforeTree);
          widenGrid(step.id, afterTree);
        }
        break;
      }
      case 'split_node': {
        structural = true;
        direct.add(step.id);
        direct.add(step.newId);
        addParentList(step.id, beforeTree);
        addParentList(step.newId, afterTree);

        const beforeNode = beforeTree.nodesById.get(step.id);
        const parent = beforeTree.parentOfId.get(step.id);
        if (
          isGridStructuralNode(beforeNode, gridSpec) ||
          isGridStructuralContainer(parent, beforeTree, gridSpec)
        ) {
          widenGrid(step.id, beforeTree);
          widenGrid(step.newId, afterTree);
        }
        break;
      }
      case 'join_nodes': {
        structural = true;
        direct.add(step.target);
        direct.add(step.source);
        addParentList(step.target, beforeTree);
        addParentList(step.source, beforeTree);

        const targetNode = beforeTree.nodesById.get(step.target);
        const sourceNode = beforeTree.nodesById.get(step.source);
        const targetParent = beforeTree.parentOfId.get(step.target);
        const sourceParent = beforeTree.parentOfId.get(step.source);
        if (
          isGridStructuralNode(targetNode, gridSpec) ||
          isGridStructuralNode(sourceNode, gridSpec) ||
          isGridStructuralContainer(targetParent, beforeTree, gridSpec) ||
          isGridStructuralContainer(sourceParent, beforeTree, gridSpec)
        ) {
          widenGrid(step.target, beforeTree);
          widenGrid(step.source, beforeTree);
        }
        break;
      }
      case 'wrap_inline': {
        structural = true;
        direct.add(step.target);
        collectElementIds([step.node], direct);
        lists.add(step.target);
        break;
      }
      case 'unwrap_inline': {
        structural = true;
        direct.add(step.id);
        direct.add(step.parent);
        lists.add(step.parent);
        addParentList(step.id, beforeTree);
        break;
      }
      case 'create_root':
      case 'delete_root': {
        structural = true;
        lists.add(`${ROOT_LIST_PREFIX}${step.root}`);
        break;
      }
      case 'patch_record': {
        direct.add(`record:${step.recordSet}\u0000${step.id}`);
        break;
      }
    }
  }

  const ancestors = new Set<string>();
  const addAncestorsOf = (id: string) => {
    for (const anc of beforeTree.ancestorsOfId.get(id) ?? []) {
      ancestors.add(anc);
    }
    for (const anc of afterTree.ancestorsOfId.get(id) ?? []) ancestors.add(anc);
  };

  for (const id of direct) addAncestorsOf(id);
  for (const list of lists) {
    if (!list.startsWith(ROOT_LIST_PREFIX)) addAncestorsOf(list);
  }

  return { ancestors, direct, lists, structural };
};

const scopesCollide = (left: TakeBackScope, right: TakeBackScope): boolean => {
  for (const id of left.direct) {
    if (
      right.direct.has(id) ||
      right.ancestors.has(id) ||
      right.lists.has(id)
    ) {
      return true;
    }
  }
  for (const id of right.direct) {
    if (left.ancestors.has(id) || left.lists.has(id)) {
      return true;
    }
  }

  return false;
};

const keepsItsRecords = (entry: PutEntry, head: JsonEditorValue) => {
  const written = getValueRecords(entry.after);
  const rawRecords = getInternalDocumentChangeRecords(entry.change);
  const recordSteps = getV4RecordSteps(entry.change);

  return [...entry.later.map(({ after }) => after), head].every((value) => {
    const store = getValueRecords(value);

    const rawMatches = [...rawRecords].every(([set, ids]) =>
      [...ids.keys()].every(
        (id) =>
          getRecordText(store, set, id) === getRecordText(written, set, id)
      )
    );

    if (!rawMatches) return false;

    return recordSteps.every(
      (step) =>
        getRecordText(store, step.recordSet, step.id) ===
        getRecordText(written, step.recordSet, step.id)
    );
  });
};

export const v4PutAllIndexOf = (
  changes: readonly DocumentChange[],
  set: string,
  ids: readonly string[]
) => {
  const putsOf = (change: DocumentChange) => {
    const ops = getInternalDocumentChangeRecords(change).get(set);

    return ids.filter((id) => typeof ops?.get(id) === 'string').length;
  };
  const index = changes.findLastIndex((change) => putsOf(change) > 0);

  return index !== -1 && putsOf(changes[index]) === ids.length ? index : null;
};

export const v4PutEntryAt = (
  entries: readonly LaterEntry[],
  index: number
): PutEntry => ({ ...entries[index], later: entries.slice(index + 1) });

const withoutRetainedDocumentRecords = (
  value: JsonEditorValue,
  recordSets: CompiledEditorSchema['recordSets']
): JsonEditorValue => {
  const store = getValueRecords(value);
  let filtered: Record<string, RecordStore[string]> | undefined;

  for (const [set, table] of Object.entries(store)) {
    if (recordSets.get(set)?.history === 'retain') {
      if (!filtered) {
        filtered = {};
        for (const [otherSet, otherTable] of Object.entries(store)) {
          if (otherSet === set) break;
          filtered[otherSet] = otherTable;
        }
      }
      continue;
    }
    if (filtered) filtered[set] = table;
  }

  if (!filtered) return value;

  const { records: _records, ...rest } = value;

  return showValueRecords(rest, filtered);
};

export const v4TakeBack = (
  entry: PutEntry,
  head: JsonEditorValue,
  schema: CompiledEditorSchema,
  gridSpec: GridSchemaSpec | null = gridSchemaSpecOf(schema)
): DocumentChange | null => {
  if (!keepsItsRecords(entry, head)) return null;

  const inverse = withoutRetainedRecordSets(
    entry.change.invert(entry.before),
    schema.recordSets
  );

  if (
    entry.later.every(({ writer }) => writer === entry.writer) &&
    sameDocument(
      withoutRetainedDocumentRecords(head, schema.recordSets),
      withoutRetainedDocumentRecords(entry.after, schema.recordSets)
    )
  ) {
    return inverse;
  }
  if (entry.change.createRoots.size > 0 || entry.change.deleteRoots.size > 0) {
    return null;
  }

  const entrySteps = getV4Steps(entry.change);

  if (!entrySteps) return null;

  const entryScope = scopeOfSteps(
    entrySteps,
    entry.before,
    entry.after,
    gridSpec
  );

  for (const later of entry.later) {
    if (later.writer === entry.writer) continue;
    if (
      later.change.createRoots.size > 0 ||
      later.change.deleteRoots.size > 0
    ) {
      return null;
    }

    const laterSteps = getV4Steps(later.change);

    if (!laterSteps) return null;

    const laterScope = scopeOfSteps(
      laterSteps,
      later.before,
      later.after,
      gridSpec
    );

    if (scopesCollide(entryScope, laterScope)) return null;
  }

  const isSetValued = (
    _node: unknown,
    key: string,
    context: Parameters<typeof getCompiledPropertyMergeStrategy>[3] & {
      placement: Parameters<typeof getCompiledPropertyMergeStrategy>[1];
    }
  ) =>
    getCompiledPropertyMergeStrategy(
      schema,
      context.placement,
      key,
      context
    ) === 'set';

  const rebased = rebaseOver(
    entry.later.map((later) => later.change),
    inverse,
    entry.after,
    { gridSpec, isSetValued }
  );

  if (rebased.kind === 'rebased' && !rebased.satisfied) {
    try {
      rebased.change.apply(head);

      return rebased.change;
    } catch {
      // ignore
    }
  }

  if (!entryScope.structural) {
    const afterElements = collectElementsById(entry.after);
    const headElements = collectElementsById(head);
    const ownedUnchanged = [...entryScope.direct].every((id) =>
      jsonEqual(afterElements.get(id), headElements.get(id))
    );

    if (ownedUnchanged) {
      try {
        inverse.apply(head);

        return inverse;
      } catch {
        return null;
      }
    }
  }

  if (rebased.kind === 'rebased') {
    try {
      rebased.change.apply(head);

      return rebased.change;
    } catch {
      return null;
    }
  }

  return null;
};

const collectElementsById = (
  value: JsonEditorValue
): Map<string, JsonElementNode> => {
  const map = new Map<string, JsonElementNode>();
  const walk = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        map.set(node.id, node);
      }
      walk(node.children);
    }
  };

  walk(value.children);
  if (value.roots) {
    for (const nodes of Object.values(value.roots)) walk(nodes);
  }

  return map;
};

export const v4OwnTakeBack = (
  entries: readonly LaterEntry[],
  writer: string,
  grant: SyncGrant,
  covers: SyncWriteCheck,
  head: JsonEditorValue,
  after: JsonEditorValue,
  schema: CompiledEditorSchema,
  gridSpec: GridSchemaSpec | null = gridSchemaSpecOf(schema)
): DocumentChange | null => {
  const headElements = collectElementsById(head);
  const afterElements = collectElementsById(after);
  const headRecords = getValueRecords(head);
  const afterRecords = getValueRecords(after);

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const candidate = entries[index];

    if (candidate.writer !== writer) continue;

    const candidateSteps = getV4Steps(candidate.change);

    if (
      candidateSteps &&
      candidate.change.createRoots.size === 0 &&
      candidate.change.deleteRoots.size === 0 &&
      !candidateSteps.some((step) => step.op === 'move_node')
    ) {
      const ids = touchedIdsOfSteps(candidateSteps);
      const anyIdDiffers = [...ids].some(
        (id) => !jsonEqual(headElements.get(id), afterElements.get(id))
      );
      const anyRecordDiffers = [
        ...getInternalDocumentChangeRecords(candidate.change),
      ].some(([set, recordIds]) =>
        [...recordIds.keys()].some(
          (id) =>
            getRecordText(headRecords, set, id) !==
            getRecordText(afterRecords, set, id)
        )
      );

      if (!anyIdDiffers && !anyRecordDiffers) continue;
    }

    const entry = v4PutEntryAt(entries, index);
    const change = v4TakeBack(entry, head, schema, gridSpec);

    if (!change) continue;

    let result: JsonEditorValue | null = null;

    try {
      result = change.apply(head);
    } catch {
      result = null;
    }

    if (
      result &&
      sameDocument(result, after) &&
      covers(entry, grant, schema).kind === 'covered'
    ) {
      return change;
    }
  }

  return null;
};
