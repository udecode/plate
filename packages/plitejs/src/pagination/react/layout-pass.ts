import type React from 'react';

import type { Editor as EditorType } from '../../index';
import type { HeightMap } from '../../layout/height-map';
import { requestMeasure } from '../../react/request-measure';
import type {
  VirtualizedGridHost,
  VirtualizedPaginationChildConfig,
} from '../../react/viewport-bridge';
import type { PaginationFrameCache } from '../frame-cache.internal';
import type {
  PageFlowSnapshot,
  PageInsertionBudget,
  PageSettings,
} from '../index';
import { totalPagesHeight } from '../page-transitions.internal';
import { computePageBreaks } from '../placement.internal';
import { computeIncrementalPageBreaks } from '../replay.internal';
import type { ResolvedPageMetrics } from '../settings.internal';
import type { PageSliceState } from '../slice-types.internal';
import {
  type BlockMargins,
  type DesiredTableMirrors,
  MAX_CONVERGENCE_PASSES,
  type PendingPagedScrollTo,
  type PublishLayoutFn,
  type ScrollWindowMetrics,
} from './contracts';
import {
  applyMountedResidualCorrections,
  applyVirtualizedResidualCorrections,
  hasVirtualizedGeometryOrSpacerDrift,
  type LayoutCommitContext,
  publishEmptyLayout,
  publishSliceResult,
  readMountedResidualCorrections,
  reconcilePendingScrollTo,
  syncBreakMarginSignatures,
  syncHeightMapAndCache,
  syncPlacedInsertionAttrs,
} from './layout-commit';
import {
  enrichFlowHints,
  measureMountedBlocks,
  measureVirtualizedBlocks,
  trySparseIncrementalPass,
  tryWarmSingleBlockFastPath,
} from './layout-measure';
import {
  collectDirectBlocks,
  collectMountedBreakState,
  computeStyleHash,
  resolveZoom,
} from './measure-dom';
import type { InstanceGapSheet } from './styles';
import {
  resetVirtualGridHosts,
  type RowBreakStore,
  solveMeasuredTableBreaks,
  type TableRowGapManager,
  type VirtualGridHostState,
} from './table-breaks';
import type { TableHeaderMirrorManager } from './table-headers';
import { readSpacerHeights } from './viewport-plan';

export type LayoutPassRefs = Readonly<{
  blockHashByKeyRef: React.RefObject<Map<string, string>>;
  blockMarginsRef: React.RefObject<Map<string, BlockMargins>>;
  breakMarginSigRef: React.RefObject<Map<string, string>>;
  budgetRef: React.RefObject<PageInsertionBudget | undefined>;
  definitionHeightsRef: React.RefObject<Map<string, number>>;
  flowSnapshotRef: React.RefObject<PageFlowSnapshot | null>;
  fontEpochRef: React.RefObject<number>;
  frameCacheRef: React.RefObject<PaginationFrameCache>;
  hasChromeChildrenRef: React.RefObject<boolean>;
  hasTableRef: React.RefObject<boolean>;
  heightMapRef: React.RefObject<HeightMap | null>;
  indexByKeyRef: React.RefObject<Map<string, number>>;
  introspectionFeedbackRef: React.RefObject<boolean>;
  introspectionIterRef: React.RefObject<number>;
  lastProgrammaticScrollRef: React.RefObject<number | null>;
  measuredKeysRef: React.RefObject<Set<string>>;
  pendingScrollTargetRef: React.RefObject<number | null>;
  pendingScrollToRef: React.RefObject<PendingPagedScrollTo | null>;
  sliceStateRef: React.RefObject<PageSliceState | null>;
  virtualConvergenceRef: React.RefObject<number>;
  virtualizedChildRef: React.RefObject<VirtualizedPaginationChildConfig | null>;
}>;

export type LayoutPassDeps = Readonly<{
  applyRootMetrics: (totalHeight: number) => void;
  commitScrollWindow: (next: ScrollWindowMetrics) => void;
  editable: HTMLElement;
  editor: EditorType;
  gapSheet: InstanceGapSheet;
  gridState: VirtualGridHostState;
  headerMirrorManager: TableHeaderMirrorManager;
  hidePlacedInsertions: boolean;
  isDisposed: () => boolean;
  layoutSettings: PageSettings;
  metrics: ResolvedPageMetrics;
  notifyAnchorListeners: () => void;
  pageGap: number;
  pagedId: string;
  publish: PublishLayoutFn;
  refs: LayoutPassRefs;
  rowBreakStore: RowBreakStore;
  rowGapManager: TableRowGapManager;
  scroller: HTMLElement | null;
  setPagedPlanVersion: React.Dispatch<React.SetStateAction<number>>;
  settings: PageSettings;
  syncObservedBlockChildren: (
    elements: readonly HTMLElement[],
    state: PageSliceState | null
  ) => void;
}>;

export type LayoutPassRunner = Readonly<{
  cancelPendingResidual: () => void;
  cancelPendingScrollTo: () => void;
  runLayoutPass: (
    mode: 'full' | 'incremental',
    dirtyIndices?: readonly number[]
  ) => void;
  syncVirtualizedPostCommit: () => void;
}>;

export const createLayoutPassRunner = (
  deps: LayoutPassDeps
): LayoutPassRunner => {
  const {
    applyRootMetrics,
    commitScrollWindow,
    editable,
    editor,
    gapSheet,
    gridState,
    headerMirrorManager,
    hidePlacedInsertions,
    isDisposed,
    layoutSettings,
    metrics,
    notifyAnchorListeners,
    pageGap,
    pagedId,
    publish,
    refs,
    rowBreakStore,
    rowGapManager,
    scroller,
    setPagedPlanVersion,
    settings,
    syncObservedBlockChildren,
  } = deps;

  const commitCtx: LayoutCommitContext = {
    applyRootMetrics,
    commitScrollWindow,
    editable,
    gapSheet,
    headerMirrorManager,
    hidePlacedInsertions,
    isDisposed,
    layoutSettings,
    metrics,
    notifyAnchorListeners,
    pageGap,
    pagedId,
    publish,
    refs,
    rowBreakStore,
    rowGapManager,
    scroller,
    setPagedPlanVersion,
    settings,
  };

  let cancelResidualMeasure: (() => void) | null = null;
  const residualMeasureKey = {};
  let lastSyncedElements: readonly HTMLElement[] = [];
  let lastSyncedSpacerHeights: ReadonlyMap<string, number> = new Map();
  let pendingResidualSync = false;

  const cancelPendingResidual = () => {
    cancelResidualMeasure?.();
    cancelResidualMeasure = null;
  };

  const cancelPendingScrollTo = () => {
    refs.pendingScrollToRef.current = null;
    refs.pendingScrollTargetRef.current = null;
    refs.lastProgrammaticScrollRef.current = null;
  };

  const runLayoutPass = (
    mode: 'full' | 'incremental',
    dirtyIndices: readonly number[] = []
  ) => {
    if (isDisposed()) return;
    if (editable.ownerDocument.defaultView?.matchMedia?.('print')?.matches) {
      return;
    }
    cancelPendingResidual();

    const zoom = resolveZoom(editable);
    const prev = refs.sliceStateRef.current;
    const activeVirtualizedChild = refs.virtualizedChildRef.current;
    const isChildVirtualized =
      activeVirtualizedChild !== null && !activeVirtualizedChild.printing;

    if (!isChildVirtualized && mode === 'incremental' && prev) {
      if (
        tryWarmSingleBlockFastPath(
          editable,
          metrics,
          refs,
          dirtyIndices,
          prev,
          zoom
        )
      ) {
        return;
      }
      if (trySparseIncrementalPass(commitCtx, dirtyIndices, prev, zoom)) {
        return;
      }
    }

    const { blockByKey, elements, keys } = collectDirectBlocks(editable);

    refs.hasChromeChildrenRef.current =
      elements.length !== editable.children.length;

    const styleHash = computeStyleHash(
      editable,
      metrics,
      layoutSettings,
      zoom,
      refs.fontEpochRef.current
    );

    const measured = isChildVirtualized
      ? measureVirtualizedBlocks({
          activeVirtualizedChild,
          blockByKey,
          dirtyIndices,
          editable,
          editor,
          elements,
          gapSheet,
          keys,
          layoutSettings,
          metrics,
          pageGap,
          pagedId,
          prev,
          refs,
          styleHash,
          zoom,
        })
      : measureMountedBlocks({
          editable,
          elements,
          gapSheet,
          keys,
          layoutSettings,
          metrics,
          pageGap,
          pagedId,
          prev,
          refs,
          zoom,
        });

    if (measured.empty) {
      if (isChildVirtualized) {
        lastSyncedElements = [];
        lastSyncedSpacerHeights = new Map();
        pendingResidualSync = false;
      }
      publishEmptyLayout(
        commitCtx,
        isChildVirtualized ? activeVirtualizedChild.estimatedBlockSize : 32,
        isChildVirtualized
      );
      return;
    }

    const { items: enrichedItems, markersByKey } = enrichFlowHints(
      editable,
      refs,
      measured.items,
      blockByKey,
      zoom,
      hidePlacedInsertions
    );
    const nextTableBreaks = new Map<string, number>();
    const seenVirtualGridHosts = new Set<VirtualizedGridHost>();
    const desiredTableMirrors = isChildVirtualized
      ? undefined
      : new Map<HTMLTableElement, DesiredTableMirrors>();

    solveMeasuredTableBreaks({
      budget: refs.budgetRef.current,
      desiredTableMirrors,
      forceColumnSpanAll: isChildVirtualized,
      gridState,
      items: enrichedItems,
      layoutSettings,
      metrics,
      nextTableBreaks,
      pageGap,
      seenVirtualGridHosts,
      tableMetaByIndex: measured.tableMetaByIndex,
    });

    const nextState =
      mode === 'incremental' &&
      prev &&
      dirtyIndices.length > 0 &&
      measured.tableMetaByIndex.size === 0
        ? computeIncrementalPageBreaks(
            prev,
            enrichedItems,
            dirtyIndices,
            metrics,
            layoutSettings,
            { budget: refs.budgetRef.current, trustedPrefix: true }
          )
        : computePageBreaks(
            enrichedItems,
            metrics,
            layoutSettings,
            refs.budgetRef.current
          );

    syncPlacedInsertionAttrs(
      hidePlacedInsertions,
      blockByKey,
      nextState.placedInsertionPages
    );
    refs.sliceStateRef.current = nextState;
    refs.measuredKeysRef.current = measured.nextMeasuredKeys;

    const { activeBreakMargins: nextBreakMargins, breakIndexByKey } =
      isChildVirtualized && measured.mountedIndexSet
        ? collectMountedBreakState(
            nextState,
            blockByKey,
            measured.mountedIndexSet
          )
        : (() => {
            const active = new Map<string, number>();
            const idxMap = new Map<string, number>();

            for (const [key, entry] of nextState.breaksByKey) {
              active.set(key, entry.appliedMarginTop);
              idxMap.set(key, entry.index);
            }

            return { activeBreakMargins: active, breakIndexByKey: idxMap };
          })();

    applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
    gapSheet.syncColumnAssignments(
      pagedId,
      layoutSettings,
      pageGap,
      nextState,
      (key) => blockByKey.get(key)
    );
    gapSheet.syncBreaks(
      pagedId,
      nextBreakMargins,
      (key) => blockByKey.get(key),
      breakIndexByKey
    );
    syncBreakMarginSignatures(
      refs,
      nextState.breaksByKey,
      (key) => blockByKey.get(key),
      (index) => {
        if (index <= 0) return undefined;
        if (isChildVirtualized) {
          const prevKey = measured.modelKeys[index - 1];

          return prevKey ? blockByKey.get(prevKey) : undefined;
        }

        return elements[index - 1];
      }
    );

    resetVirtualGridHosts(gridState, seenVirtualGridHosts);
    let tableBreaksChanged = false;
    let nativeTableGapsChanged = false;
    let tableMirrorsChanged = false;

    if (isChildVirtualized) {
      if (nextTableBreaks.size > 0) {
        rowBreakStore.setAll(nextTableBreaks);
        rowGapManager.sync(nextTableBreaks);
      } else {
        rowBreakStore.clearAll();
        rowGapManager.clearAll();
      }
      headerMirrorManager.clearAll();
    } else {
      tableBreaksChanged = rowBreakStore.setAll(nextTableBreaks);
      nativeTableGapsChanged = rowGapManager.sync(nextTableBreaks);
      tableMirrorsChanged = desiredTableMirrors
        ? headerMirrorManager.setDesired(desiredTableMirrors)
        : false;
    }

    if (!isChildVirtualized) {
      const resolveMountedEl = (key: string) => blockByKey.get(key);

      if (tableBreaksChanged || nativeTableGapsChanged || tableMirrorsChanged) {
        cancelResidualMeasure = requestMeasure(editor, {
          key: residualMeasureKey,
          read: () =>
            readMountedResidualCorrections(
              commitCtx,
              nextState,
              resolveMountedEl,
              zoom
            ),
          write: (corrections) => {
            const reconciled = headerMirrorManager.reconcile();

            applyMountedResidualCorrections(
              commitCtx,
              nextState,
              reconciled
                ? readMountedResidualCorrections(
                    commitCtx,
                    nextState,
                    resolveMountedEl,
                    zoom
                  )
                : corrections
            );
          },
        });
      } else {
        applyMountedResidualCorrections(
          commitCtx,
          nextState,
          readMountedResidualCorrections(
            commitCtx,
            nextState,
            resolveMountedEl,
            zoom
          )
        );
      }
    }

    syncHeightMapAndCache(
      commitCtx,
      nextState,
      measured.nextMeasuredKeys,
      styleHash,
      blockByKey,
      zoom
    );
    syncObservedBlockChildren(elements, nextState);

    const settled = isChildVirtualized
      ? measured.nextMeasuredKeys.size === measured.modelKeys.length
      : true;

    publishSliceResult(commitCtx, nextState, settled, markersByKey);

    if (isChildVirtualized && measured.mountedIndexSet) {
      const currentSpacerHeights = readSpacerHeights(editable);
      const needsConvergence = hasVirtualizedGeometryOrSpacerDrift({
        currentSpacerHeights,
        metrics,
        modelCount: measured.modelKeys.length,
        mountedIndexSet: measured.mountedIndexSet,
        mountedMarginsChanged: measured.mountedMarginsChanged,
        nextState,
        prev,
        refs,
        tableCount: measured.tableMetaByIndex.size,
      });

      lastSyncedElements = elements;
      lastSyncedSpacerHeights = currentSpacerHeights;

      if (
        needsConvergence &&
        refs.virtualConvergenceRef.current < MAX_CONVERGENCE_PASSES
      ) {
        refs.virtualConvergenceRef.current += 1;
        pendingResidualSync = true;
        reconcilePendingScrollTo(
          commitCtx,
          nextState,
          measured.mountedIndexSet,
          blockByKey,
          false,
          cancelPendingScrollTo
        );
        setPagedPlanVersion((v) => v + 1);
      } else {
        refs.virtualConvergenceRef.current = 0;
        pendingResidualSync = false;
        applyVirtualizedResidualCorrections(
          commitCtx,
          nextState,
          measured.mountedIndexSet,
          nextBreakMargins,
          blockByKey,
          measured.nextMeasuredKeys,
          styleHash,
          zoom
        );
        reconcilePendingScrollTo(
          commitCtx,
          nextState,
          measured.mountedIndexSet,
          blockByKey,
          true,
          cancelPendingScrollTo
        );
      }
    }
  };

  const syncVirtualizedPostCommit = () => {
    if (isDisposed()) return;
    const activeVirtualizedChild = refs.virtualizedChildRef.current;

    if (!activeVirtualizedChild || activeVirtualizedChild.printing) return;

    const { blockByKey, elements } = collectDirectBlocks(editable);
    const currentSpacerHeights = readSpacerHeights(editable);
    const elementsMatch =
      elements.length === lastSyncedElements.length &&
      elements.every((el, idx) => el === lastSyncedElements[idx]);
    let spacersMatch =
      currentSpacerHeights.size === lastSyncedSpacerHeights.size;

    if (spacersMatch) {
      for (const [boundaryId, height] of currentSpacerHeights) {
        const prevHeight = lastSyncedSpacerHeights.get(boundaryId);

        if (prevHeight === undefined || Math.abs(height - prevHeight) > 0.25) {
          spacersMatch = false;
          break;
        }
      }
    }

    if (!elementsMatch || !spacersMatch) {
      runLayoutPass('full');
      return;
    }

    if (pendingResidualSync && refs.sliceStateRef.current) {
      pendingResidualSync = false;
      refs.virtualConvergenceRef.current = 0;
      const state = refs.sliceStateRef.current;
      const { activeBreakMargins, mountedSet } = collectMountedBreakState(
        state,
        blockByKey
      );
      const zoom = resolveZoom(editable);
      const styleHash = computeStyleHash(
        editable,
        metrics,
        layoutSettings,
        zoom,
        refs.fontEpochRef.current
      );

      applyVirtualizedResidualCorrections(
        commitCtx,
        state,
        mountedSet,
        activeBreakMargins,
        blockByKey,
        refs.measuredKeysRef.current,
        styleHash,
        zoom
      );
      reconcilePendingScrollTo(
        commitCtx,
        state,
        mountedSet,
        blockByKey,
        true,
        cancelPendingScrollTo
      );
    } else if (refs.pendingScrollToRef.current && refs.sliceStateRef.current) {
      const state = refs.sliceStateRef.current;
      const { mountedSet } = collectMountedBreakState(state, blockByKey);

      reconcilePendingScrollTo(
        commitCtx,
        state,
        mountedSet,
        blockByKey,
        true,
        cancelPendingScrollTo
      );
    }
  };

  return {
    cancelPendingResidual,
    cancelPendingScrollTo,
    runLayoutPass,
    syncVirtualizedPostCommit,
  };
};
