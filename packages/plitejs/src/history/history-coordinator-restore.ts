import type { DocumentChange, Editor, EditorDocumentValue, Value } from '..';
import {
  documentChangeBetween,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  getV4Steps,
} from '../core/change/document-change';
import { jsonEqual } from '../core/change/json';
import { UNKNOWN_FACTS } from '../core/change/record';
import type { RootChange } from '../core/change/root-change';
import {
  isElementNode,
  isTextNode,
  type JsonElementNode,
  type JsonNode,
  nodeProps,
} from '../core/change/tokens';
import { isTextBearingElement } from '../core/change/v4/apply';
import { readRecordMeta } from '../core/change/v4/record-steps';
import {
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4Place,
  type V4Step,
} from '../core/change/v4/types';
import { MAIN_ROOT_KEY } from '../core/public-root';
import {
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  type RecordStore,
  recordSetIds,
} from '../core/record-store';
import { readNamedRootChildren } from '../internal/root-location';
import type { Batch } from './history';
import { historyReplaySchemaOf } from './history-replay';
import {
  type HistoryBranch,
  historySelectiveOps,
  type ResolvedHistoryEntry,
} from './history-state';
import { historyRefusalOf } from './history-step-id';
import type { DropSink } from './history-store';
import { buildQueuedHistoryMapping } from './history-superseded-effects';

type IndexedElement = Readonly<{
  node: JsonElementNode;
  root: string;
}>;

type RemoteDiffTargets = Readonly<{
  changedRoots: ReadonlySet<string>;
  dirtyContainerIds: ReadonlySet<string>;
  dirtyElementIds: ReadonlySet<string>;
  dirtyRecordKeys: ReadonlySet<string>;
  dirtyRegisterKeys: ReadonlySet<string>;
  dirtyTopBlocksByRoot: ReadonlyMap<string, ReadonlySet<number>>;
  liveById: ReadonlyMap<string, IndexedElement>;
  savedById: ReadonlyMap<string, IndexedElement>;
}>;

const elementIdOf = (node: JsonNode): string | null =>
  isElementNode(node) && typeof node.id === 'string' && node.id.length > 0
    ? node.id
    : null;

const rootChildrenOf = (
  doc: EditorDocumentValue,
  root: string
): readonly JsonNode[] =>
  root === MAIN_ROOT_KEY
    ? doc.children
    : (readNamedRootChildren(doc.roots, root) ?? []);

const allRootNamesOf = (
  left: EditorDocumentValue,
  right: EditorDocumentValue
): Set<string> => {
  const names = new Set<string>([MAIN_ROOT_KEY]);

  for (const key of Object.keys(left.roots ?? {})) names.add(key);
  for (const key of Object.keys(right.roots ?? {})) names.add(key);

  return names;
};

const indexElementsInNodes = (
  nodes: readonly JsonNode[],
  root: string,
  into: Map<string, IndexedElement>
): void => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const id = elementIdOf(node);
    if (id) into.set(id, { node, root });
    indexElementsInNodes(node.children, root, into);
  }
};

const indexAllElements = (
  doc: EditorDocumentValue
): Map<string, IndexedElement> => {
  const map = new Map<string, IndexedElement>();

  indexElementsInNodes(doc.children, MAIN_ROOT_KEY, map);
  if (doc.roots) {
    for (const key of Object.keys(doc.roots)) {
      indexElementsInNodes(
        readNamedRootChildren(doc.roots, key) ?? [],
        key,
        map
      );
    }
  }

  return map;
};

const directChildSignature = (node: JsonElementNode): readonly string[] =>
  node.children.map((child, idx) => {
    if (isTextNode(child)) return `t:${idx}:${child.text.length}`;
    const id = elementIdOf(child);
    const typeName = typeof child.type === 'string' ? child.type : '';
    return id ? `id:${id}` : `el:${idx}:${typeName}`;
  });

const nodeTokenLength = (node: JsonNode): number => {
  if (isTextNode(node)) return 2 + node.text.length;
  let total = 2;
  for (const child of node.children) total += nodeTokenLength(child);
  return total;
};

const touchedTopLevelIndices = (
  nodes: readonly JsonNode[],
  rc: RootChange | undefined
): Set<number> => {
  const touched = new Set<number>();
  if (!rc || rc.empty) return touched;

  const spans: Array<readonly [number, number]> = [];
  let cursor = 0;
  for (const node of nodes) {
    const len = nodeTokenLength(node);
    spans.push([cursor, cursor + len]);
    cursor += len;
  }

  for (let i = 0, posA = 0; i < rc.sections.length; i += 2) {
    const lenA = rc.sections[i];
    const lenB = rc.sections[i + 1];
    if (lenB >= 0) {
      const from = posA;
      const to = posA + lenA;
      for (let idx = 0; idx < spans.length; idx += 1) {
        const [start, end] = spans[idx];
        const overlaps =
          lenA === 0 ? from > start && from < end : from < end && to > start;
        if (overlaps) touched.add(idx);
      }
    }
    posA += lenA;
  }

  return touched;
};

const recordMetaKeyOf = (set: string, id: string) => `${set}\0${id}`;

const collectDirtyRecords = (
  savedRecords: RecordStore,
  liveRecords: RecordStore
): Set<string> => {
  const dirty = new Set<string>();
  const allSets = new Set<string>([
    ...Object.keys(savedRecords),
    ...Object.keys(liveRecords),
  ]);

  for (const set of allSets) {
    if (set === V4_RECORD_META_SET || set === V4_REGISTER_SET) continue;
    const prevVersion = getRecordSetVersion(savedRecords, set);
    const nextVersion = getRecordSetVersion(liveRecords, set);
    const ids = new Set<string>([
      ...recordSetIds(prevVersion),
      ...recordSetIds(nextVersion),
    ]);
    for (const id of ids) {
      const prev = readRecord(prevVersion, id);
      const next = readRecord(nextVersion, id);
      const prevMeta = readRecordMeta(savedRecords, set, id);
      const nextMeta = readRecordMeta(liveRecords, set, id);
      if (!jsonEqual(prev, next) || !jsonEqual(prevMeta, nextMeta)) {
        dirty.add(recordMetaKeyOf(set, id));
      }
    }
  }

  return dirty;
};

const collectDirtyRegisters = (diff: DocumentChange): Set<string> => {
  const dirty = new Set<string>();
  const regMap = getInternalDocumentChangeRecords(diff).get(V4_REGISTER_SET);
  if (regMap) {
    for (const key of regMap.keys()) dirty.add(key);
  }
  for (const step of getV4RecordSteps(diff)) {
    if (step.recordSet === V4_REGISTER_SET) dirty.add(step.id);
  }
  return dirty;
};

const buildRemoteDiffTargets = (
  savedDoc: EditorDocumentValue,
  savedRecords: RecordStore,
  after: EditorDocumentValue,
  diff: DocumentChange
): RemoteDiffTargets => {
  const changedRoots = new Set<string>();
  const dirtyTopBlocksByRoot = new Map<string, ReadonlySet<number>>();

  for (const root of allRootNamesOf(savedDoc, after)) {
    const prevNodes = rootChildrenOf(savedDoc, root);
    const nextNodes = rootChildrenOf(after, root);
    const prevExists =
      root === MAIN_ROOT_KEY || Object.hasOwn(savedDoc.roots ?? {}, root);
    const nextExists =
      root === MAIN_ROOT_KEY || Object.hasOwn(after.roots ?? {}, root);
    if (prevExists !== nextExists || !jsonEqual(prevNodes, nextNodes)) {
      changedRoots.add(root);
      dirtyTopBlocksByRoot.set(
        root,
        touchedTopLevelIndices(
          prevNodes,
          getInternalDocumentRootChange(diff, root)
        )
      );
    }
  }

  const savedById = indexAllElements(savedDoc);
  const liveById = indexAllElements(after);
  const dirtyElementIds = new Set<string>();
  const dirtyContainerIds = new Set<string>();

  for (const [id, saved] of savedById) {
    const live = liveById.get(id);
    if (!live || live.root !== saved.root) {
      dirtyElementIds.add(id);
      continue;
    }
    if (!jsonEqual(nodeProps(saved.node), nodeProps(live.node))) {
      dirtyElementIds.add(id);
      continue;
    }
    if (isTextBearingElement(saved.node) || isTextBearingElement(live.node)) {
      if (!jsonEqual(saved.node.children, live.node.children)) {
        dirtyElementIds.add(id);
      }
      continue;
    }
    if (
      !jsonEqual(
        directChildSignature(saved.node),
        directChildSignature(live.node)
      )
    ) {
      dirtyContainerIds.add(id);
    }
  }

  return {
    changedRoots,
    dirtyContainerIds,
    dirtyElementIds,
    dirtyRecordKeys: collectDirtyRecords(savedRecords, getValueRecords(after)),
    dirtyRegisterKeys: collectDirtyRegisters(diff),
    dirtyTopBlocksByRoot,
    liveById,
    savedById,
  };
};

const addPlaceId = (place: V4Place | undefined, into: Set<string>) => {
  if (place && 'id' in place && typeof place.id === 'string') {
    into.add(place.id);
  }
};

const collectStepIds = (
  step: V4Step,
  allIds: Set<string>,
  containerIds: Set<string>
): void => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text': {
      allIds.add(step.target);
      return;
    }
    case 'set_props':
    case 'remove_node': {
      allIds.add(step.id);
      return;
    }
    case 'insert_node': {
      const id = elementIdOf(step.node);
      if (id) allIds.add(id);
      addPlaceId(step.to, containerIds);
      return;
    }
    case 'move_node': {
      allIds.add(step.id);
      addPlaceId(step.to, containerIds);
      return;
    }
    case 'split_node': {
      allIds.add(step.id);
      if (step.newId) allIds.add(step.newId);
      return;
    }
    case 'join_nodes': {
      allIds.add(step.source);
      allIds.add(step.target);
      return;
    }
    case 'wrap_inline': {
      allIds.add(step.target);
      const wrapId = elementIdOf(step.node);
      if (wrapId) allIds.add(wrapId);
      return;
    }
    case 'unwrap_inline': {
      allIds.add(step.id);
      allIds.add(step.parent);
      break;
    }
    default: {
      break;
    }
  }
};

const collectSubtreeIds = (node: JsonNode, into: Set<string>): void => {
  if (!isElementNode(node)) return;
  const id = elementIdOf(node);
  if (id) into.add(id);
  for (const child of node.children) collectSubtreeIds(child, into);
};

const isBatchDisjointFromRemote = <V extends Value>(
  batch: Batch<V>,
  stepBase: EditorDocumentValue<V>,
  savedDoc: EditorDocumentValue<V>,
  targets: RemoteDiffTargets
): boolean => {
  const { change } = batch;

  for (const root of change.createRoots.keys()) {
    if (targets.changedRoots.has(root)) return false;
  }
  for (const root of change.deleteRoots) {
    if (targets.changedRoots.has(root)) return false;
  }

  for (const step of getV4RecordSteps(change)) {
    if (step.recordSet === V4_REGISTER_SET) {
      if (targets.dirtyRegisterKeys.has(step.id)) return false;
    } else if (
      step.recordSet !== V4_RECORD_META_SET &&
      targets.dirtyRecordKeys.has(recordMetaKeyOf(step.recordSet, step.id))
    ) {
      return false;
    }
  }
  for (const [set, map] of getInternalDocumentChangeRecords(change)) {
    if (set === V4_REGISTER_SET) {
      for (const key of map.keys()) {
        if (targets.dirtyRegisterKeys.has(key)) return false;
      }
    } else if (set !== V4_RECORD_META_SET) {
      for (const id of map.keys()) {
        if (targets.dirtyRecordKeys.has(recordMetaKeyOf(set, id))) return false;
      }
    }
  }

  const v4Steps = getV4Steps(change) ?? [];
  const referencedIds = new Set<string>();
  const structuralContainerIds = new Set<string>();
  for (const step of v4Steps) {
    collectStepIds(step, referencedIds, structuralContainerIds);
  }
  for (const id of referencedIds) {
    if (targets.dirtyElementIds.has(id)) return false;
    if (targets.savedById.has(id) && !targets.liveById.has(id)) return false;
  }
  for (const id of structuralContainerIds) {
    if (targets.dirtyElementIds.has(id) || targets.dirtyContainerIds.has(id)) {
      return false;
    }
  }

  for (const root of getInternalDocumentChangeRootKeys(change)) {
    if (!targets.changedRoots.has(root)) continue;
    const savedNodes = rootChildrenOf(savedDoc, root);
    const baseNodes = rootChildrenOf(stepBase, root);
    const rc = getInternalDocumentRootChange(change, root);
    if (!rc || rc.empty) continue;

    if (baseNodes.length !== savedNodes.length) {
      if (v4Steps.length === 0) return false;
      continue;
    }

    const dirtyBlocks = targets.dirtyTopBlocksByRoot.get(root);
    const touchedBlocks = touchedTopLevelIndices(baseNodes, rc);
    for (const idx of touchedBlocks) {
      if (dirtyBlocks?.has(idx)) return false;
      const savedBlock = savedNodes[idx];
      if (!savedBlock) return false;
      const blockIds = new Set<string>();
      collectSubtreeIds(savedBlock, blockIds);
      for (const id of blockIds) {
        if (targets.dirtyElementIds.has(id)) return false;
        if (targets.savedById.has(id) && !targets.liveById.has(id)) {
          return false;
        }
      }
    }
  }

  return true;
};

const resolvedEntryOf = <V extends Value>(
  current: HistoryBranch<V>
): ResolvedHistoryEntry<V> => ({
  anchorCeiling: current.anchorCeiling,
  base: current.base,
  batch: current.batch,
  carets: current.carets,
  group: current.group,
  identity: current.identity,
  kept: current.kept,
  origin: current.origin,
  recovery: current.recovery,
  replay: current.replay,
});

const reconcileBranch = <V extends Value>(
  editor: Editor<V>,
  head: HistoryBranch<V> | null,
  savedDoc: EditorDocumentValue<V>,
  after: EditorDocumentValue<V>,
  targets: RemoteDiffTargets,
  kept: (change: DocumentChange) => DocumentChange,
  drops: DropSink,
  maxDepth: number
): HistoryBranch<V> | null => {
  if (!head) return null;

  const ops = historySelectiveOps<V>();
  const { isSetValued } = historyReplaySchemaOf(editor);
  const keptEntries: Array<ResolvedHistoryEntry<V>> = [];
  let targetBase = after;

  for (
    let cursor: HistoryBranch<V> | null = head;
    cursor;
    cursor = cursor.next
  ) {
    if (
      !isBatchDisjointFromRemote(cursor.batch, cursor.base, savedDoc, targets)
    ) {
      continue;
    }

    let candidate: HistoryBranch<V> | null = ops.branch(
      cursor.batch,
      cursor.base,
      cursor.replay,
      null,
      null,
      cursor.group,
      cursor.recovery,
      cursor.anchorCeiling,
      cursor.identity,
      cursor.carets,
      null,
      cursor.origin
    );
    const stepDiff = kept(
      documentChangeBetween(cursor.base, targetBase, { isSetValued })
    );

    if (!stepDiff.empty) {
      candidate = ops.stepBranchTracks(
        candidate,
        { after: targetBase, before: cursor.base, change: stepDiff },
        true
      );
      candidate = ops.addMapping(
        candidate,
        buildQueuedHistoryMapping(
          targetBase,
          stepDiff,
          { facts: UNKNOWN_FACTS, otherWriter: true },
          ops.isTextOnlyMapping(stepDiff)
        )
      );
    }

    const stepDrops: DropSink = [];
    let resolved: HistoryBranch<V> | null = null;
    try {
      resolved = ops.resolveTop(editor, stepDrops, candidate);
    } catch {
      continue;
    }
    if (!resolved || historyRefusalOf(resolved.batch) !== undefined) {
      continue;
    }

    drops.push(...stepDrops);
    keptEntries.push(resolvedEntryOf(resolved));
    targetBase = resolved.replay.record().after;
  }

  let rebuilt: HistoryBranch<V> | null = null;
  for (
    let index = Math.min(keptEntries.length, maxDepth) - 1;
    index >= 0;
    index -= 1
  ) {
    const entry = keptEntries[index];
    rebuilt = ops.branch(
      entry.batch,
      entry.base,
      entry.replay,
      rebuilt,
      null,
      entry.group,
      entry.recovery,
      entry.anchorCeiling,
      entry.identity,
      entry.carets,
      null,
      entry.origin
    );
  }

  return rebuilt;
};

export const reconcileCoordinatorRestoredHistory = <V extends Value>({
  after,
  diff,
  editor,
  kept,
  savedDoc,
  savedRecords,
}: Readonly<{
  after: EditorDocumentValue<V>;
  diff: DocumentChange;
  editor: Editor<V>;
  kept: (change: DocumentChange) => DocumentChange;
  savedDoc: EditorDocumentValue<V>;
  savedRecords: RecordStore;
}>): void => {
  const ops = historySelectiveOps<V>();
  const store = ops.getStore(editor);
  const targets = buildRemoteDiffTargets(savedDoc, savedRecords, after, diff);
  const drops: DropSink = [];

  const nextRedos = reconcileBranch(
    editor,
    store.redos,
    savedDoc,
    after,
    targets,
    kept,
    drops,
    store.maxDepth
  );
  const nextUndos = reconcileBranch(
    editor,
    store.undos,
    savedDoc,
    after,
    targets,
    kept,
    drops,
    store.maxDepth
  );

  ops.publish(editor, ops.withDrops(store, drops), {
    redos: nextRedos,
    undos: nextUndos,
  });
};
