import type { Descendant, NodeKey, Path } from '../..';
import type { DocumentIndex } from '../../core/change/document-index';
import { markDOMSyncMutationTarget } from '../../dom/internal';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import {
  alignBlockFlowChildNodes,
  type NativeChildRecord,
} from './editable-block-flow-dom';

const BULK_DELETE_MIN_RUN = 8;

const flushNativeRemovalRun = (
  doc: Document,
  contentHost: HTMLElement,
  run: NativeChildRecord[],
  unbindSubtree: (rec: NativeChildRecord) => void,
  runUnobserved?: <T>(fn: () => T) => T
) => {
  if (run.length === 0) return;

  for (const rec of run) {
    unbindSubtree(rec);
  }

  let contiguous = Boolean(runUnobserved) && run.length >= BULK_DELETE_MIN_RUN;

  if (contiguous) {
    for (let i = 0; i < run.length - 1; i += 1) {
      if (run[i].dom?.nextSibling !== run[i + 1].dom) {
        contiguous = false;
        break;
      }
    }
  }

  if (contiguous && runUnobserved) {
    const firstDom = run[0].dom;
    const lastDom = run.at(-1)?.dom;

    if (firstDom && lastDom) {
      const range = doc.createRange();

      range.setStartBefore(firstDom);
      range.setEndAfter(lastDom);
      runUnobserved(() => {
        range.deleteContents();
      });
      run.length = 0;

      return;
    }
  }

  for (const rec of run) {
    if (rec.dom && rec.dom.parentNode === contentHost) {
      markDOMSyncMutationTarget(contentHost, 'childList');
      rec.dom.remove();
    }
  }
  run.length = 0;
};

const removeBlockFlowRecordRange = ({
  contentHost,
  doc,
  end,
  lease,
  markNeedsSelectionExport,
  nextKeySet,
  prevRecords,
  runUnobserved,
  start,
  unbindSubtree,
}: Readonly<{
  contentHost: HTMLElement;
  doc: Document;
  end: number;
  lease: EditableDOMRuntime['compositionLease'] | undefined;
  markNeedsSelectionExport: () => void;
  nextKeySet?: ReadonlySet<NodeKey>;
  prevRecords: readonly NativeChildRecord[];
  runUnobserved?: <T>(fn: () => T) => T;
  start: number;
  unbindSubtree: (rec: NativeChildRecord) => void;
}>): Readonly<{ removedAny: boolean; removedIsland: boolean }> => {
  if (!nextKeySet && end - start === 1) {
    const rec = prevRecords[start];

    unbindSubtree(rec);
    if (rec.kind !== 'react-island' && rec.dom.parentNode === contentHost) {
      markDOMSyncMutationTarget(contentHost, 'childList');
      rec.dom.remove();
    }
    markNeedsSelectionExport();

    return {
      removedAny: true,
      removedIsland: rec.kind === 'react-island',
    };
  }

  const nativeRun: NativeChildRecord[] = [];
  let removedAny = false;
  let removedIsland = false;

  for (let i = start; i < end; i += 1) {
    const rec = prevRecords[i];

    if (nextKeySet?.has(rec.nodeKey)) {
      flushNativeRemovalRun(
        doc,
        contentHost,
        nativeRun,
        unbindSubtree,
        runUnobserved
      );
      continue;
    }

    removedAny = true;
    if (rec.kind === 'react-island') {
      removedIsland = true;
      flushNativeRemovalRun(
        doc,
        contentHost,
        nativeRun,
        unbindSubtree,
        runUnobserved
      );
      unbindSubtree(rec);
      continue;
    }

    if (rec.dom.parentNode === contentHost && !lease?.keepsDrawn(rec.nodeKey)) {
      nativeRun.push(rec);
      continue;
    }

    flushNativeRemovalRun(
      doc,
      contentHost,
      nativeRun,
      unbindSubtree,
      runUnobserved
    );
    unbindSubtree(rec);
    if (rec.dom.parentNode === contentHost) {
      markDOMSyncMutationTarget(contentHost, 'childList');
      rec.dom.remove();
    }
  }

  flushNativeRemovalRun(
    doc,
    contentHost,
    nativeRun,
    unbindSubtree,
    runUnobserved
  );
  if (removedAny) {
    markNeedsSelectionExport();
  }

  return { removedAny, removedIsland };
};

type MutableDeltaRange = [number, number, number, number];

const widenBoundaryRanges = (
  rawRanges: ReadonlyArray<readonly [number, number, number, number]>,
  prevCount: number,
  nextCount: number
): MutableDeltaRange[] => {
  const ranges: MutableDeltaRange[] = rawRanges.map((r) => [
    r[0],
    r[1],
    r[2],
    r[3],
  ]);
  const last = ranges.at(-1);

  if (last && (last[1] === prevCount || last[3] === nextCount)) {
    if (last[0] > 0 && last[2] > 0) {
      last[0] -= 1;
      last[2] -= 1;
    }
    while (ranges.length >= 2) {
      const cur = ranges.at(-1);
      const prev = ranges.at(-2);

      if (cur && prev && (cur[0] <= prev[1] || cur[2] <= prev[3])) {
        prev[1] = cur[1];
        prev[3] = cur[3];
        ranges.pop();
      } else {
        break;
      }
    }
  }

  return ranges;
};

const findNextConnectedAnchor = (
  contentHost: HTMLElement,
  prevRecords: readonly NativeChildRecord[],
  fromIndex: number,
  endIndex: number,
  fallbackAnchor: ChildNode | null
): ChildNode | null => {
  const limit = Math.min(endIndex, prevRecords.length);

  for (let i = fromIndex; i < limit; i += 1) {
    const { dom } = prevRecords[i];

    if (dom && dom.parentNode === contentHost) return dom;
  }

  return fallbackAnchor;
};

const alignDeltaSlice = (
  contentHost: HTMLElement,
  builtRecords: readonly NativeChildRecord[],
  rightAnchor: ChildNode | null
): Readonly<{ firstPlaced: ChildNode | null; moved: boolean }> => {
  let cursor: ChildNode | null = rightAnchor;
  let firstPlaced: ChildNode | null = null;
  let moved = false;

  for (let i = builtRecords.length - 1; i >= 0; i -= 1) {
    const rec = builtRecords[i];
    const el = rec.dom;

    if (!el) continue;
    if (rec.kind === 'react-island' && el.parentNode !== contentHost) {
      continue;
    }
    if (el.parentNode !== contentHost || el.nextSibling !== cursor) {
      markDOMSyncMutationTarget(contentHost, 'childList');
      if (cursor) cursor.before(el);
      else contentHost.append(el);
      moved = true;
    }
    cursor = el;
    firstPlaced = el;
  }

  return { firstPlaced, moved };
};

export type RootDeltaReconcileResult =
  | Readonly<{ kind: 'fallback' }>
  | Readonly<{
      islandMutated: boolean;
      kind: 'ok';
      nextRecords: NativeChildRecord[];
      sawIsland: boolean;
    }>;

export const reconcileBlockFlowRootDelta = ({
  doc,
  lease,
  markNeedsSelectionExport,
  nextDocIndex,
  prevDocIndex,
  prevRecords,
  reconcileRecord,
  rootEl,
  runUnobserved,
  snapshotIndex,
  tailAnchor,
  unbindSubtree,
}: Readonly<{
  doc: Document;
  lease: EditableDOMRuntime['compositionLease'] | undefined;
  markNeedsSelectionExport: () => void;
  nextDocIndex: DocumentIndex;
  prevDocIndex: DocumentIndex;
  prevRecords: NativeChildRecord[];
  reconcileRecord: (args: {
    child: Descendant;
    childKey: NodeKey;
    childPath: Path;
    isLast: boolean;
    isSingleChild: boolean;
    prevRec: NativeChildRecord | undefined;
  }) => NativeChildRecord | null;
  rootEl: HTMLElement;
  runUnobserved?: <T>(fn: () => T) => T;
  snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
  tailAnchor: ChildNode | null;
  unbindSubtree: (rec: NativeChildRecord) => void;
}>): RootDeltaReconcileResult => {
  const rawRanges = prevDocIndex.changedChildren(nextDocIndex);

  if (rawRanges.length === 0) {
    return {
      islandMutated: false,
      kind: 'ok',
      nextRecords: prevRecords,
      sawIsland: false,
    };
  }

  const prevCount = prevRecords.length;
  const nextCount = nextDocIndex.size;
  const ranges = widenBoundaryRanges(rawRanges, prevCount, nextCount);
  const prevByKey = new Map<NodeKey, NativeChildRecord>();
  const nextKeySet = new Set<NodeKey>();
  const nextKeysByRange: NodeKey[][] = new Array(ranges.length);
  const keyProbe: [number] = [0];

  for (let r = 0; r < ranges.length; r += 1) {
    const [fromBefore, toBefore, fromAfter, toAfter] = ranges[r];

    for (let i = fromBefore; i < toBefore; i += 1) {
      const rec = prevRecords[i];

      prevByKey.set(rec.nodeKey, rec);
    }

    const keys = new Array<NodeKey>(toAfter - fromAfter);

    for (let i = fromAfter; i < toAfter; i += 1) {
      keyProbe[0] = i;
      const key = snapshotIndex.keyAt(keyProbe);

      if (!key) return { kind: 'fallback' };
      keys[i - fromAfter] = key;
      nextKeySet.add(key);
    }
    nextKeysByRange[r] = keys;
  }

  let islandMutated = false;
  let sawIsland = false;

  const builtByRange: NativeChildRecord[][] = new Array(ranges.length);
  const createdRecords: NativeChildRecord[] = [];
  const replacedPrevRecords = new Set<NativeChildRecord>();
  const cleanupCreatedOnFallback = () => {
    for (const rec of createdRecords) {
      unbindSubtree(rec);
      if (rec.kind !== 'react-island' && rec.dom.parentNode === rootEl) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        rec.dom.remove();
      }
    }
    if (replacedPrevRecords.size > 0) {
      let writeIdx = 0;

      for (const rec of prevRecords) {
        if (!replacedPrevRecords.has(rec)) {
          prevRecords[writeIdx] = rec;
          writeIdx += 1;
        }
      }
      prevRecords.length = writeIdx;
    }
  };

  for (let r = 0; r < ranges.length; r += 1) {
    const fromAfter = ranges[r][2];
    const keys = nextKeysByRange[r];
    const built = new Array<NativeChildRecord>(keys.length);

    for (let j = 0; j < keys.length; j += 1) {
      const idx = fromAfter + j;
      const child = nextDocIndex.child(idx) as Descendant | undefined;

      if (!child) {
        cleanupCreatedOnFallback();

        return { kind: 'fallback' };
      }
      const childKey = keys[j];
      const prevRec = prevByKey.get(childKey);
      const prevNode = prevRec?.node;
      const nextRec = reconcileRecord({
        child,
        childKey,
        childPath: [idx] as Path,
        isLast: idx === nextCount - 1,
        isSingleChild: nextCount === 1,
        prevRec,
      });

      if (!nextRec) {
        cleanupCreatedOnFallback();

        return { kind: 'fallback' };
      }
      if (nextRec !== prevRec) {
        createdRecords.push(nextRec);
        if (prevRec) {
          replacedPrevRecords.add(prevRec);
        }
      }
      if (nextRec.kind === 'react-island') {
        sawIsland = true;
        if (!prevRec || prevRec.kind !== 'react-island' || prevNode !== child) {
          islandMutated = true;
        }
      }
      built[j] = nextRec;
    }
    builtByRange[r] = built;
  }

  for (const [fromBefore, toBefore] of ranges) {
    const { removedIsland } = removeBlockFlowRecordRange({
      contentHost: rootEl,
      doc,
      end: toBefore,
      lease,
      markNeedsSelectionExport,
      nextKeySet,
      prevRecords,
      runUnobserved,
      start: fromBefore,
      unbindSubtree,
    });

    if (removedIsland) islandMutated = true;
  }

  let movedAny = false;
  let nextRangeLeftAnchor: ChildNode | null = tailAnchor;

  for (let r = ranges.length - 1; r >= 0; r -= 1) {
    const [, toBefore] = ranges[r];
    const gapEnd = r + 1 < ranges.length ? ranges[r + 1][0] : prevCount;
    const rightAnchor = findNextConnectedAnchor(
      rootEl,
      prevRecords,
      toBefore,
      gapEnd,
      nextRangeLeftAnchor
    );
    const { firstPlaced, moved } = alignDeltaSlice(
      rootEl,
      builtByRange[r],
      rightAnchor
    );

    if (moved) {
      movedAny = true;
    }
    nextRangeLeftAnchor = firstPlaced ?? rightAnchor;
  }
  if (movedAny) {
    markNeedsSelectionExport();
  }

  let nextRecords: NativeChildRecord[];

  if (ranges.length === 1 && builtByRange[0].length <= 1024) {
    const [fromBefore, toBefore] = ranges[0];

    prevRecords.splice(fromBefore, toBefore - fromBefore, ...builtByRange[0]);
    nextRecords = prevRecords;
  } else {
    nextRecords = new Array<NativeChildRecord>(nextCount);
    let prevCursor = 0;
    let nextCursor = 0;

    for (let r = 0; r < ranges.length; r += 1) {
      const [fromBefore, toBefore] = ranges[r];
      const unchanged = fromBefore - prevCursor;

      for (let k = 0; k < unchanged; k += 1) {
        nextRecords[nextCursor + k] = prevRecords[prevCursor + k];
      }
      nextCursor += unchanged;
      const built = builtByRange[r];

      for (let k = 0; k < built.length; k += 1) {
        nextRecords[nextCursor + k] = built[k];
      }
      nextCursor += built.length;
      prevCursor = toBefore;
    }
    const trailing = prevCount - prevCursor;

    for (let k = 0; k < trailing; k += 1) {
      nextRecords[nextCursor + k] = prevRecords[prevCursor + k];
    }
  }

  return {
    islandMutated,
    kind: 'ok',
    nextRecords,
    sawIsland,
  };
};

export const canRunRootDeltaReconcile = ({
  forceCheckSchema,
  forceKeys,
  hasRevisions,
  isProjected,
  islandRecordsByKey,
  leaseHeld,
  nextDocIndex,
  prevDocIndex,
  prevRecordsLength,
}: Readonly<{
  forceCheckSchema: boolean;
  forceKeys: ReadonlySet<NodeKey> | null;
  hasRevisions: boolean;
  isProjected: boolean;
  islandRecordsByKey: ReadonlyMap<NodeKey, { dom: HTMLElement | null }>;
  leaseHeld: boolean;
  nextDocIndex: DocumentIndex | null;
  prevDocIndex: DocumentIndex | null;
  prevRecordsLength: number;
}>): boolean => {
  if (
    forceCheckSchema ||
    isProjected ||
    leaseHeld ||
    hasRevisions ||
    !prevDocIndex ||
    !nextDocIndex ||
    prevDocIndex.size !== prevRecordsLength ||
    prevDocIndex.size <= 1 ||
    nextDocIndex.size <= 1 ||
    (forceKeys && forceKeys.size > 0)
  ) {
    return false;
  }

  for (const rec of islandRecordsByKey.values()) {
    if (!rec.dom || !rec.dom.isConnected) return false;
  }

  return true;
};

export const reconcileBlockFlowChildMiddle = ({
  contentHost,
  doc,
  explicitKeys,
  isRootLevel,
  lease,
  markNeedsSelectionExport,
  nextMiddleEnd,
  nextRecords,
  parentPath,
  prefixLen,
  prevMiddleEnd,
  prevRecords,
  reconcileChildAt,
  runUnobserved,
  snapshotIndex,
  suffixLen,
  tailAnchor,
  unbindSubtree,
}: Readonly<{
  contentHost: HTMLElement;
  doc: Document;
  explicitKeys: readonly NodeKey[] | null;
  isRootLevel: boolean;
  lease: EditableDOMRuntime['compositionLease'] | undefined;
  markNeedsSelectionExport: () => void;
  nextMiddleEnd: number;
  nextRecords: NativeChildRecord[];
  parentPath: Path;
  prefixLen: number;
  prevMiddleEnd: number;
  prevRecords: readonly NativeChildRecord[];
  reconcileChildAt: (
    i: number,
    childKey: NodeKey,
    prevRec: NativeChildRecord | undefined
  ) => NativeChildRecord | null;
  runUnobserved?: <T>(fn: () => T) => T;
  snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
  suffixLen: number;
  tailAnchor: ChildNode | null;
  unbindSubtree: (rec: NativeChildRecord) => void;
}>): NativeChildRecord[] | null => {
  if (nextMiddleEnd === prefixLen) {
    removeBlockFlowRecordRange({
      contentHost,
      doc,
      end: prevMiddleEnd,
      lease,
      markNeedsSelectionExport,
      prevRecords,
      runUnobserved,
      start: prefixLen,
      unbindSubtree,
    });

    return nextRecords;
  }

  if (prevMiddleEnd === prefixLen) {
    for (let i = prefixLen; i < nextMiddleEnd; i += 1) {
      const childPath = isRootLevel
        ? ([i] as Path)
        : ([...parentPath, i] as Path);
      const childKey = explicitKeys
        ? explicitKeys[i]
        : snapshotIndex.keyAt(childPath);

      if (!childKey) return null;
      const nextRec = reconcileChildAt(i, childKey, undefined);

      if (!nextRec) return null;
      nextRecords[i] = nextRec;
    }

    const suffixHead = suffixLen > 0 ? nextRecords[nextMiddleEnd].dom : null;
    const canDirectInsert =
      suffixLen === 0 ||
      (suffixHead !== null && suffixHead.parentNode === contentHost);

    if (canDirectInsert) {
      const insertAnchor: ChildNode | null =
        suffixLen > 0 ? suffixHead : tailAnchor;

      for (let i = prefixLen; i < nextMiddleEnd; i += 1) {
        const rec = nextRecords[i];

        if (rec.kind === 'react-island' || !rec.dom) continue;
        if (
          rec.dom.parentNode !== contentHost ||
          rec.dom.nextSibling !== insertAnchor
        ) {
          markDOMSyncMutationTarget(contentHost, 'childList');
          if (insertAnchor) insertAnchor.before(rec.dom);
          else contentHost.append(rec.dom);
        }
      }
      markNeedsSelectionExport();
    } else if (
      alignBlockFlowChildNodes(
        contentHost,
        nextRecords,
        prefixLen,
        suffixLen,
        tailAnchor
      )
    ) {
      markNeedsSelectionExport();
    }

    return nextRecords;
  }

  const middleNextCount = nextMiddleEnd - prefixLen;
  const middleNextKeys = new Array<NodeKey>(middleNextCount);

  if (explicitKeys) {
    for (let i = 0; i < middleNextCount; i += 1) {
      middleNextKeys[i] = explicitKeys[prefixLen + i];
    }
  } else {
    for (let i = 0; i < middleNextCount; i += 1) {
      const idx = prefixLen + i;
      const childPath = isRootLevel
        ? ([idx] as Path)
        : ([...parentPath, idx] as Path);
      const key = snapshotIndex.keyAt(childPath);

      if (!key) return null;
      middleNextKeys[i] = key;
    }
  }

  const prevByKey = new Map<NodeKey, NativeChildRecord>();

  for (let i = prefixLen; i < prevMiddleEnd; i += 1) {
    const rec = prevRecords[i];

    prevByKey.set(rec.nodeKey, rec);
  }
  const nextKeySet = new Set<NodeKey>(middleNextKeys);

  removeBlockFlowRecordRange({
    contentHost,
    doc,
    end: prevMiddleEnd,
    lease,
    markNeedsSelectionExport,
    nextKeySet,
    prevRecords,
    runUnobserved,
    start: prefixLen,
    unbindSubtree,
  });

  for (let i = prefixLen; i < nextMiddleEnd; i += 1) {
    const childKey = middleNextKeys[i - prefixLen];
    const nextRec = reconcileChildAt(i, childKey, prevByKey.get(childKey));

    if (!nextRec) return null;
    nextRecords[i] = nextRec;
  }

  if (
    alignBlockFlowChildNodes(
      contentHost,
      nextRecords,
      prefixLen,
      suffixLen,
      tailAnchor
    )
  ) {
    markNeedsSelectionExport();
  }

  return nextRecords;
};
