import type { DocumentChange, Editor, EditorDocumentValue, Value } from '..';
import {
  documentChangeBetween,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  getV4Steps,
} from '../core/change/document-change';
import { UNKNOWN_FACTS } from '../core/change/record';
import type { RootChange } from '../core/change/root-change';
import { isTextNode, type JsonNode } from '../core/change/tokens';
import { collectElementIds, touchedIdsOfSteps } from '../core/change/v4/ids';
import { V4_RECORD_META_SET } from '../core/change/v4/types';
import { MAIN_ROOT_KEY } from '../core/public-root';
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

const rootChildrenOf = (
  doc: EditorDocumentValue,
  root: string
): readonly JsonNode[] =>
  root === MAIN_ROOT_KEY
    ? doc.children
    : (readNamedRootChildren(doc.roots, root) ?? []);

const nodeTokenLength = (node: JsonNode): number =>
  isTextNode(node)
    ? 2 + node.text.length
    : node.children.reduce((total, child) => total + nodeTokenLength(child), 2);

const touchedTopLevelIndices = (
  nodes: readonly JsonNode[],
  rc: RootChange | undefined
): Set<number> => {
  const touched = new Set<number>();
  if (!rc || rc.empty) return touched;

  const ends: number[] = [];
  let cursor = 0;
  for (const node of nodes) {
    cursor += nodeTokenLength(node);
    ends.push(cursor);
  }

  for (let i = 0, posA = 0; i < rc.sections.length; i += 2) {
    const lenA = rc.sections[i];
    if (rc.sections[i + 1] >= 0) {
      const to = posA + lenA;
      for (let idx = 0, start = 0; idx < ends.length; idx += 1) {
        const end = ends[idx];
        if (
          lenA === 0 ? posA > start && posA < end : posA < end && to > start
        ) {
          touched.add(idx);
        }
        start = end;
      }
    }
    posA += lenA;
  }

  return touched;
};

const collectChangedRecordKeys = (change: DocumentChange): Set<string> => {
  const keys = new Set<string>();
  for (const [set, map] of getInternalDocumentChangeRecords(change)) {
    if (set === V4_RECORD_META_SET) continue;
    for (const id of map.keys()) keys.add(`${set}\0${id}`);
  }
  for (const step of getV4RecordSteps(change)) {
    if (step.recordSet !== V4_RECORD_META_SET) {
      keys.add(`${step.recordSet}\0${step.id}`);
    }
  }
  return keys;
};

export const reconcileCoordinatorRestoredHistory = <V extends Value>({
  after,
  diff,
  editor,
  kept,
  savedDoc,
}: Readonly<{
  after: EditorDocumentValue<V>;
  diff: DocumentChange;
  editor: Editor<V>;
  kept: (change: DocumentChange) => DocumentChange;
  savedDoc: EditorDocumentValue<V>;
}>): void => {
  const ops = historySelectiveOps<V>();
  const store = ops.getStore(editor);
  const { isSetValued } = historyReplaySchemaOf(editor);
  const changedRoots = new Set<string>([
    ...getInternalDocumentChangeRootKeys(diff),
    ...diff.createRoots.keys(),
    ...diff.deleteRoots,
  ]);
  const dirtyIds = new Set<string>();
  const dirtyTopBlocksByRoot = new Map<string, ReadonlySet<number>>();
  const dirtyRecordKeys = collectChangedRecordKeys(diff);

  for (const root of changedRoots) {
    const prevNodes = rootChildrenOf(savedDoc, root);
    const dirtyBlocks = diff.deleteRoots.has(root)
      ? new Set(prevNodes.keys())
      : touchedTopLevelIndices(
          prevNodes,
          getInternalDocumentRootChange(diff, root)
        );
    dirtyTopBlocksByRoot.set(root, dirtyBlocks);
    for (const idx of dirtyBlocks) {
      const node = prevNodes[idx];
      if (node) collectElementIds([node], dirtyIds);
    }
  }

  const isDisjoint = (batch: Batch<V>, stepBase: EditorDocumentValue<V>) => {
    const { change } = batch;
    for (const root of change.createRoots.keys()) {
      if (changedRoots.has(root)) return false;
    }
    for (const root of change.deleteRoots) {
      if (changedRoots.has(root)) return false;
    }
    for (const key of collectChangedRecordKeys(change)) {
      if (dirtyRecordKeys.has(key)) return false;
    }
    const v4Steps = getV4Steps(change) ?? [];
    for (const id of touchedIdsOfSteps(v4Steps)) {
      if (dirtyIds.has(id)) return false;
    }
    for (const root of getInternalDocumentChangeRootKeys(change)) {
      if (!changedRoots.has(root)) continue;
      const rc = getInternalDocumentRootChange(change, root);
      if (!rc || rc.empty) continue;

      const savedNodes = rootChildrenOf(savedDoc, root);
      const baseNodes = rootChildrenOf(stepBase, root);
      if (baseNodes.length !== savedNodes.length) {
        if (v4Steps.length === 0) return false;
        continue;
      }

      const dirtyBlocks = dirtyTopBlocksByRoot.get(root);
      for (const idx of touchedTopLevelIndices(baseNodes, rc)) {
        if (!savedNodes[idx] || dirtyBlocks?.has(idx)) return false;
      }
    }
    return true;
  };

  const makeBranch = (
    entry: ResolvedHistoryEntry<V>,
    next: HistoryBranch<V> | null
  ) =>
    ops.branch(
      entry.batch,
      entry.base,
      entry.replay,
      next,
      null,
      entry.group,
      entry.recovery,
      entry.anchorCeiling,
      entry.identity,
      entry.carets,
      null,
      entry.origin
    );

  const drops: DropSink = [];
  const reconcile = (
    head: HistoryBranch<V> | null
  ): HistoryBranch<V> | null => {
    if (!head) return null;

    const keptEntries: Array<ResolvedHistoryEntry<V>> = [];
    let targetBase = after;

    for (
      let cursor: HistoryBranch<V> | null = head;
      cursor;
      cursor = cursor.next
    ) {
      if (!isDisjoint(cursor.batch, cursor.base)) continue;

      let candidate: HistoryBranch<V> | null = makeBranch(cursor, null);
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
      if (!resolved || historyRefusalOf(resolved.batch) !== undefined) continue;

      drops.push(...stepDrops);
      keptEntries.push(resolved);
      targetBase = resolved.replay.record().after;
    }

    let rebuilt: HistoryBranch<V> | null = null;
    for (
      let index = Math.min(keptEntries.length, store.maxDepth) - 1;
      index >= 0;
      index -= 1
    ) {
      rebuilt = makeBranch(keptEntries[index], rebuilt);
    }
    return rebuilt;
  };

  ops.publish(editor, ops.withDrops(store, drops), {
    redos: reconcile(store.redos),
    undos: reconcile(store.undos),
  });
};
