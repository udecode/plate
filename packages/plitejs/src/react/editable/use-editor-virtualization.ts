import React from 'react';

import type { NodeKey, Path, RootKey } from '../..';
import type {
  HeightMapFoldedInterval,
  HeightMapViewportRange,
} from '../../layout/height-map';
import type { useEditorContext } from '../hooks/use-editor-context';
import { useEditorHostScrollElement } from '../hooks/use-editor-dom-scope';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { findScrollableAncestor } from '../scroll-root';
import { PaginationViewportBridgeContext } from '../viewport-bridge';
import type { EditableViewportPlan } from '../viewport-plan';
import {
  useDescendantCaretOwnerPaths,
  useSelectionPaths,
} from './root-selector-sources';
import { useHeightMapViewport } from './use-height-map-viewport';
import {
  createBlockViewportJumpController,
  type VirtualizedViewportJumpEvent,
} from './viewport-a11y.internal';

/** Configuration options for top-level viewport virtualization on `<EditorContent virtualized={...} />`. */
export type EditorVirtualizationOptions = Readonly<{
  /**
   * Optional formatter for polite screen-reader announcements on discontinuous
   * viewport jumps (spoken via `EditorAnnouncementLiveRegion`). Silent when
   * omitted; return `null` to suppress a specific jump.
   */
  announceViewportJump?: (event: VirtualizedViewportJumpEvent) => string | null;
  /** Estimated height in CSS pixels for an unmeasured top-level block. Defaults to `32`. */
  estimatedBlockSize?: number;
  /** Optional per-block pixel height hint oracle (e.g. from a document skeleton). */
  heightHint?: (index: number, key: NodeKey) => number | undefined;
  /** Optional callback fired whenever the visible `[startIndex..endIndex]` range changes. */
  onViewportRangeChange?: (range: HeightMapViewportRange) => void;
  /** Extra top-level blocks rendered before and after the visible range. Defaults to `2`. */
  overscan?: number;
  /** Minimum top-level block count before viewport omission activates. Defaults to `0`. */
  threshold?: number;
}>;

type NormalizedVirtualizationOptions = Readonly<{
  announceViewportJump?: (event: VirtualizedViewportJumpEvent) => string | null;
  estimatedBlockSize: number;
  heightHint?: (index: number, key: NodeKey) => number | undefined;
  onViewportRangeChange?: (range: HeightMapViewportRange) => void;
  overscan: number;
  threshold: number;
}>;

const DEFAULT_ESTIMATED_BLOCK_SIZE = 32;
const DEFAULT_OVERSCAN = 2;
const DEFAULT_THRESHOLD = 0;

const normalizeVirtualizationOptions = (
  virtualized: boolean | EditorVirtualizationOptions | undefined
): NormalizedVirtualizationOptions | null => {
  if (!virtualized) return null;

  const opts = virtualized === true ? {} : virtualized;
  const estimatedBlockSize =
    opts.estimatedBlockSize ?? DEFAULT_ESTIMATED_BLOCK_SIZE;
  const overscan = opts.overscan ?? DEFAULT_OVERSCAN;
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;

  if (!Number.isFinite(estimatedBlockSize) || estimatedBlockSize <= 0) {
    throw new RangeError('estimatedBlockSize must be a positive finite number');
  }
  if (!Number.isInteger(overscan) || overscan < 0) {
    throw new RangeError('overscan must be a nonnegative integer');
  }
  if (!Number.isInteger(threshold) || threshold < 0) {
    throw new RangeError('threshold must be a nonnegative integer');
  }

  return {
    announceViewportJump: opts.announceViewportJump,
    estimatedBlockSize,
    heightHint: opts.heightHint,
    onViewportRangeChange: opts.onViewportRangeChange,
    overscan,
    threshold,
  };
};

const getServerPrintingSnapshot = () => false;
const subscribeNoop = () => () => {};

const useIsPrinting = (
  rootElement: HTMLElement | null,
  enabled: boolean
): boolean => {
  const beforePrintActiveRef = React.useRef(false);
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      if (!enabled) return () => {};

      const view = rootElement?.ownerDocument.defaultView;

      if (!view) return () => {};

      const mediaQuery =
        typeof view.matchMedia === 'function' ? view.matchMedia('print') : null;
      const enterPrint = () => {
        beforePrintActiveRef.current = true;
        onStoreChange();
      };
      const exitPrint = () => {
        beforePrintActiveRef.current = false;
        onStoreChange();
      };

      view.addEventListener('beforeprint', enterPrint);
      view.addEventListener('afterprint', exitPrint);
      mediaQuery?.addEventListener?.('change', onStoreChange);

      return () => {
        beforePrintActiveRef.current = false;
        view.removeEventListener('beforeprint', enterPrint);
        view.removeEventListener('afterprint', exitPrint);
        mediaQuery?.removeEventListener?.('change', onStoreChange);
      };
    },
    [enabled, rootElement]
  );
  const getSnapshot = React.useCallback(() => {
    if (!enabled) return false;
    if (beforePrintActiveRef.current) return true;

    const view = rootElement?.ownerDocument.defaultView;

    return typeof view?.matchMedia === 'function'
      ? view.matchMedia('print').matches
      : false;
  }, [enabled, rootElement]);

  return React.useSyncExternalStore(
    enabled ? subscribe : subscribeNoop,
    enabled ? getSnapshot : getServerPrintingSnapshot,
    getServerPrintingSnapshot
  );
};

const DEFAULT_INACTIVE_OPTIONS = Object.freeze({
  estimatedBlockSize: 32,
  overscan: 2,
});

export const useEditorVirtualization = ({
  editor,
  editableRoot,
  foldedIntervals,
  hasActiveCompositionLease,
  rootElement,
  topLevelNodeKeys,
  virtualized,
}: Readonly<{
  editableRoot: RootKey;
  editor: ReturnType<typeof useEditorContext>;
  foldedIntervals?: readonly HeightMapFoldedInterval[];
  hasActiveCompositionLease: boolean;
  rootElement: HTMLDivElement | null;
  topLevelNodeKeys: readonly NodeKey[];
  virtualized: boolean | EditorVirtualizationOptions | undefined;
}>): Readonly<{
  isConfigured: boolean;
  onComposingTopLevelKeyChange: ((nodeKey: NodeKey | null) => void) | undefined;
  viewportPlan: EditableViewportPlan | null;
}> => {
  const normalized = normalizeVirtualizationOptions(virtualized);
  const isConfigured = normalized !== null;
  const threshold = normalized?.threshold ?? 0;
  const count = topLevelNodeKeys.length;

  const [composingNodeKey, setComposingNodeKey] =
    React.useState<NodeKey | null>(null);
  const isComposing = hasActiveCompositionLease || composingNodeKey !== null;

  const [latchedActive, setLatchedActive] = React.useState(
    () => isConfigured && (threshold === 0 || count >= threshold)
  );

  let nextLatched = latchedActive;

  if (!isConfigured) {
    nextLatched = false;
  } else if (threshold === 0) {
    nextLatched = true;
  } else if (!isComposing) {
    const deactivateBelow = Math.floor(threshold * 0.8);

    if (!latchedActive && count >= threshold) {
      nextLatched = true;
    } else if (latchedActive && count < deactivateBelow) {
      nextLatched = false;
    }
  }

  if (nextLatched !== latchedActive) {
    setLatchedActive(nextLatched);
  }

  const active = isConfigured && nextLatched;
  const printing = useIsPrinting(rootElement, active);
  const effectiveActive = active && !printing;

  const paginationBridge = React.useContext(PaginationViewportBridgeContext);
  const activeBridge =
    active &&
    paginationBridge &&
    paginationBridge.editor === editor &&
    paginationBridge.root === editableRoot
      ? paginationBridge
      : null;

  const [detectedScrollElement, setDetectedScrollElement] =
    React.useState<HTMLElement | null>(null);
  const [promotedTopLevelIndexes, setPromotedTopLevelIndexes] = React.useState<
    readonly number[]
  >([]);
  const promotionBatchActiveRef = React.useRef(false);

  const selectionPaths = useSelectionPaths(effectiveActive);
  const descendantCaretOwnerPaths =
    useDescendantCaretOwnerPaths(effectiveActive);
  const hostScrollElement = useEditorHostScrollElement(editor);

  useIsomorphicLayoutEffect(() => {
    if (!effectiveActive || hostScrollElement || !rootElement) {
      setDetectedScrollElement((prev) => (prev === null ? prev : null));
      return undefined;
    }

    let currentDetected: HTMLElement | null = null;
    const refresh = () => {
      if (
        currentDetected &&
        currentDetected !== rootElement &&
        currentDetected.isConnected &&
        currentDetected.contains(rootElement) &&
        rootElement.scrollHeight <= rootElement.clientHeight + 1 &&
        currentDetected.scrollHeight > currentDetected.clientHeight
      ) {
        return;
      }
      const next = findScrollableAncestor(rootElement);

      currentDetected = next;
      setDetectedScrollElement((prev) => (prev === next ? prev : next));
    };

    refresh();

    const view = rootElement.ownerDocument.defaultView;
    const ResizeObserverConstructor =
      view?.ResizeObserver ??
      (typeof ResizeObserver === 'undefined' ? null : ResizeObserver);
    const observer = ResizeObserverConstructor
      ? new ResizeObserverConstructor(refresh)
      : null;

    observer?.observe(rootElement);
    if (rootElement.parentElement) {
      observer?.observe(rootElement.parentElement);
    }
    view?.addEventListener('resize', refresh);

    return () => {
      observer?.disconnect();
      view?.removeEventListener('resize', refresh);
    };
  }, [effectiveActive, hostScrollElement, rootElement, count]);

  const scrollElement = hostScrollElement ?? detectedScrollElement;
  const composingTopLevelIndex =
    !effectiveActive || composingNodeKey === null
      ? -1
      : topLevelNodeKeys.indexOf(composingNodeKey);
  const retainedIndexes = React.useMemo(
    () =>
      effectiveActive
        ? [
            ...(selectionPaths
              ?.map((path) => path[0])
              .filter((index): index is number => typeof index === 'number') ??
              []),
            ...descendantCaretOwnerPaths
              .map((path) => path[0])
              .filter((index): index is number => typeof index === 'number'),
            ...promotedTopLevelIndexes,
            ...(composingTopLevelIndex >= 0 ? [composingTopLevelIndex] : []),
          ]
        : [],
    [
      composingTopLevelIndex,
      descendantCaretOwnerPaths,
      effectiveActive,
      promotedTopLevelIndexes,
      selectionPaths,
    ]
  );

  const registerWithPagination = activeBridge?.registerVirtualizedChild ?? null;
  const bridgeRegisterRef = React.useRef<typeof registerWithPagination>(null);

  // When composed inside an enabled `PaginationSurface`, hand viewport ownership
  // to the shared paged HeightMap so both layers mount one unified in-flow window.
  useIsomorphicLayoutEffect(() => {
    if (
      bridgeRegisterRef.current &&
      bridgeRegisterRef.current !== registerWithPagination
    ) {
      bridgeRegisterRef.current(null);
    }
    bridgeRegisterRef.current = registerWithPagination;

    if (!registerWithPagination || !normalized) return undefined;

    registerWithPagination({
      estimatedBlockSize: normalized.estimatedBlockSize,
      overscan: normalized.overscan,
      printing,
      retainedIndexes,
      rootElement,
      scrollElement,
    });

    return undefined;
  }, [
    normalized?.estimatedBlockSize,
    normalized?.overscan,
    printing,
    registerWithPagination,
    retainedIndexes,
    rootElement,
    scrollElement,
  ]);

  useIsomorphicLayoutEffect(
    () => () => {
      bridgeRegisterRef.current?.(null);
      bridgeRegisterRef.current = null;
    },
    []
  );

  const pagedPlan =
    effectiveActive && activeBridge?.pagedViewportPlan
      ? activeBridge.pagedViewportPlan
      : null;

  const hasNormalized = normalized !== null;
  const optEstimatedBlockSize = normalized?.estimatedBlockSize ?? 32;
  const optHeightHint = normalized?.heightHint;
  const optOnViewportRangeChange = normalized?.onViewportRangeChange;
  const optOverscan = normalized?.overscan ?? 2;

  const flowOptions = React.useMemo(
    () =>
      hasNormalized
        ? {
            estimatedBlockSize: optEstimatedBlockSize,
            heightHint: optHeightHint,
            onViewportRangeChange: optOnViewportRangeChange,
            overscan: optOverscan,
          }
        : DEFAULT_INACTIVE_OPTIONS,
    [
      hasNormalized,
      optEstimatedBlockSize,
      optHeightHint,
      optOnViewportRangeChange,
      optOverscan,
    ]
  );

  const flowPlan = useHeightMapViewport({
    composingTopLevelIndex:
      composingTopLevelIndex >= 0 ? composingTopLevelIndex : null,
    editor,
    enabled: effectiveActive && pagedPlan === null,
    foldedIntervals,
    options: flowOptions,
    promotedTopLevelIndexes,
    retainedPaths: descendantCaretOwnerPaths,
    rootElement,
    scrollElement,
    selectionPaths,
    topLevelNodeKeys,
  });

  const requestMount = React.useCallback((index: number) => {
    const appendToBatch = promotionBatchActiveRef.current;

    if (!appendToBatch) {
      promotionBatchActiveRef.current = true;
      queueMicrotask(() => {
        promotionBatchActiveRef.current = false;
      });
    }

    setPromotedTopLevelIndexes((prev) => {
      if (!appendToBatch) {
        return prev.length === 1 && prev[0] === index ? prev : [index];
      }

      return prev.includes(index) ? prev : [...prev, index];
    });
  }, []);

  const jumpControllerRef = React.useRef<ReturnType<
    typeof createBlockViewportJumpController
  > | null>(null);

  React.useEffect(
    () => () => {
      jumpControllerRef.current?.dispose();
      jumpControllerRef.current = null;
    },
    []
  );

  const activePlan = effectiveActive ? (pagedPlan ?? flowPlan) : null;
  const announceViewportJump = normalized?.announceViewportJump;

  React.useEffect(() => {
    if (!effectiveActive || !activePlan) {
      jumpControllerRef.current?.reset();
      return;
    }

    if (jumpControllerRef.current === null) {
      jumpControllerRef.current = createBlockViewportJumpController();
    }

    const visibleRange = activePlan.visibleTopLevelRange;
    const foldedContinuations =
      foldedIntervals?.reduce(
        (sum, iv) => sum + Math.max(0, iv.endIndex - iv.startIndex),
        0
      ) ?? 0;
    const effectiveTotalCount = Math.max(0, count - foldedContinuations);
    const mapRawToSemantic = (rawIdx: number): number => {
      if (!foldedIntervals || foldedIntervals.length === 0) return rawIdx;
      let skipped = 0;

      for (const iv of foldedIntervals) {
        if (iv.endIndex < rawIdx) {
          skipped += iv.endIndex - iv.startIndex;
        } else if (rawIdx > iv.startIndex) {
          skipped += rawIdx - iv.startIndex;
          break;
        } else {
          break;
        }
      }

      return Math.max(0, rawIdx - skipped);
    };

    jumpControllerRef.current.recordRange(
      visibleRange
        ? {
            endIndex: mapRawToSemantic(visibleRange.endIndex),
            startIndex: mapRawToSemantic(visibleRange.startIndex),
            totalCount: effectiveTotalCount,
          }
        : null,
      {
        editor,
        enabled: effectiveTotalCount > 0,
        formatter: announceViewportJump,
        scrollElements: [scrollElement],
        sourceElement: rootElement,
      }
    );
  }, [
    activePlan,
    announceViewportJump,
    count,
    editor,
    effectiveActive,
    foldedIntervals,
    rootElement,
    scrollElement,
  ]);

  const viewportPlan = React.useMemo<EditableViewportPlan | null>(() => {
    if (!activePlan) return null;

    return {
      ...activePlan,
      requestMount: (index: number) => {
        requestMount(index);
        activePlan.requestMount?.(index);
      },
      scrollToPath: (
        path: Path,
        align?: 'auto' | 'center' | 'end' | 'start'
      ) => {
        const scrolled = activePlan.scrollToPath(path, align);
        const targetIndex = path[0];

        if (scrolled && typeof targetIndex === 'number') {
          if (jumpControllerRef.current === null) {
            jumpControllerRef.current = createBlockViewportJumpController();
          }
          jumpControllerRef.current.noteExplicitJump(targetIndex);
        }

        return scrolled;
      },
    };
  }, [activePlan, requestMount]);

  return {
    isConfigured,
    onComposingTopLevelKeyChange: effectiveActive
      ? setComposingNodeKey
      : undefined,
    viewportPlan,
  };
};
