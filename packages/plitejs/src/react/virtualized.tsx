'use client';

import React from 'react';

import type { Element, NodeKey, Path, RootKey } from '..';
import type { HeightMapViewportRange } from '../core/height-map';
import {
  EditableInner,
  type EditorContentProps,
} from './components/editable-text-blocks';
import { SurfaceRoot } from './components/plite';
import {
  useDescendantCaretOwnerPaths,
  useRootNodeKeys,
  useSelectionPaths,
} from './editable/root-selector-sources';
import { useEditorContext } from './hooks/use-editor-context';
import { useEditorHostScrollElement } from './hooks/use-editor-dom-scope';
import { useInheritedReadOnly } from './hooks/use-editor-read-only';
import { useIsomorphicLayoutEffect } from './hooks/use-isomorphic-layout-effect';
import { findScrollableAncestor } from './scroll-root';
import { PaginationViewportBridgeContext } from './viewport-bridge';
import { useHeightMapViewport } from './virtualized/use-height-map-viewport';
import {
  createBlockViewportJumpController,
  type VirtualizedViewportJumpEvent,
} from './virtualized/viewport-a11y.internal';

export type VirtualizedEditorContentProps<
  TElement extends Element = Element,
  TRoot extends RootKey = RootKey,
> = EditorContentProps<TElement, TRoot> & {
  /**
   * Optional formatter for polite screen-reader announcements on discontinuous
   * viewport jumps (spoken via `EditorAnnouncementLiveRegion`). Silent when
   * omitted; return `null` to suppress a specific jump.
   */
  announceViewportJump?: (event: VirtualizedViewportJumpEvent) => string | null;
  /** Estimated height in CSS pixels for an unmeasured top-level block. */
  estimatedBlockSize?: number;
  /** Optional per-block pixel height hint oracle (e.g. from a document skeleton). */
  heightHint?: (index: number, key: NodeKey) => number | undefined;
  /** Optional callback fired whenever the visible `[startIndex..endIndex]` range changes. */
  onViewportRangeChange?: (range: HeightMapViewportRange) => void;
  /** Extra top-level blocks rendered before and after the visible range. */
  overscan?: number;
};

const assertOptions = ({
  estimatedBlockSize,
  overscan,
}: {
  estimatedBlockSize: number;
  overscan: number;
}) => {
  if (!Number.isFinite(estimatedBlockSize) || estimatedBlockSize <= 0) {
    throw new RangeError('estimatedBlockSize must be a positive finite number');
  }
  if (!Number.isInteger(overscan) || overscan < 0) {
    throw new RangeError('overscan must be a nonnegative integer');
  }
};

const getServerPrintingSnapshot = () => false;

const useIsPrinting = (rootElement: HTMLElement | null) => {
  const beforePrintActiveRef = React.useRef(false);
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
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
    [rootElement]
  );
  const getSnapshot = React.useCallback(() => {
    if (beforePrintActiveRef.current) return true;

    const view = rootElement?.ownerDocument.defaultView;

    return typeof view?.matchMedia === 'function'
      ? view.matchMedia('print').matches
      : false;
  }, [rootElement]);

  return React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerPrintingSnapshot
  );
};

const VirtualizedEditorContentInner = <TElement extends Element>({
  announceViewportJump,
  estimatedBlockSize = 32,
  heightHint,
  onViewportRangeChange,
  overscan = 2,
  ref: forwardedRef,
  ...props
}: VirtualizedEditorContentProps<TElement>) => {
  assertOptions({ estimatedBlockSize, overscan });
  const editor = useEditorContext();
  const editableRoot: RootKey =
    editor.read((state) => state.view.root()) ?? 'main';
  const paginationBridge = React.useContext(PaginationViewportBridgeContext);
  const activeBridge =
    paginationBridge &&
    paginationBridge.editor === editor &&
    paginationBridge.root === editableRoot
      ? paginationBridge
      : null;

  const [rootElement, setRootElement] = React.useState<HTMLDivElement | null>(
    null
  );
  const [detectedScrollElement, setDetectedScrollElement] =
    React.useState<HTMLElement | null>(null);
  const [composingNodeKey, setComposingNodeKey] =
    React.useState<NodeKey | null>(null);
  const printing = useIsPrinting(rootElement);
  const [promotedTopLevelIndexes, setPromotedTopLevelIndexes] = React.useState<
    readonly number[]
  >([]);
  const promotionBatchActiveRef = React.useRef(false);
  const topLevelNodeKeys = useRootNodeKeys();
  const selectionPaths = useSelectionPaths(true);
  const descendantCaretOwnerPaths = useDescendantCaretOwnerPaths(true);
  const hostScrollElement = useEditorHostScrollElement(editor);

  useIsomorphicLayoutEffect(() => {
    if (hostScrollElement || !rootElement) {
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
  }, [hostScrollElement, rootElement, topLevelNodeKeys.length]);

  const scrollElement = hostScrollElement ?? detectedScrollElement;
  const composingTopLevelIndex =
    composingNodeKey === null ? -1 : topLevelNodeKeys.indexOf(composingNodeKey);
  const retainedIndexes = React.useMemo(
    () => [
      ...(selectionPaths
        ?.map((path) => path[0])
        .filter((index): index is number => typeof index === 'number') ?? []),
      ...descendantCaretOwnerPaths
        .map((path) => path[0])
        .filter((index): index is number => typeof index === 'number'),
      ...promotedTopLevelIndexes,
      ...(composingTopLevelIndex >= 0 ? [composingTopLevelIndex] : []),
    ],
    [
      composingTopLevelIndex,
      descendantCaretOwnerPaths,
      promotedTopLevelIndexes,
      selectionPaths,
    ]
  );

  const registerWithPagination = activeBridge?.registerVirtualizedChild ?? null;

  // When composed inside an enabled `PaginationSurface`, hand viewport ownership
  // to the shared paged HeightMap so both layers mount one unified in-flow window.
  useIsomorphicLayoutEffect(() => {
    if (!registerWithPagination) return undefined;

    registerWithPagination({
      estimatedBlockSize,
      overscan,
      printing,
      retainedIndexes,
      rootElement,
      scrollElement,
    });

    return undefined;
  }, [
    estimatedBlockSize,
    overscan,
    printing,
    registerWithPagination,
    retainedIndexes,
    rootElement,
    scrollElement,
  ]);

  useIsomorphicLayoutEffect(() => {
    if (!registerWithPagination) return undefined;

    return () => {
      registerWithPagination(null);
    };
  }, [registerWithPagination]);

  const pagedPlan =
    !printing && activeBridge?.pagedViewportPlan
      ? activeBridge.pagedViewportPlan
      : null;

  const options = React.useMemo(
    () => ({ estimatedBlockSize, heightHint, onViewportRangeChange, overscan }),
    [estimatedBlockSize, heightHint, onViewportRangeChange, overscan]
  );
  const flowPlan = useHeightMapViewport({
    composingTopLevelIndex:
      composingTopLevelIndex >= 0 ? composingTopLevelIndex : null,
    editor,
    enabled: !printing && pagedPlan === null,
    options,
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

  if (jumpControllerRef.current === null) {
    jumpControllerRef.current = createBlockViewportJumpController();
  }

  React.useEffect(
    () => () => {
      jumpControllerRef.current?.dispose();
    },
    []
  );

  const activePlan = pagedPlan ?? flowPlan;

  React.useEffect(() => {
    const visibleRange = activePlan.visibleTopLevelRange;

    jumpControllerRef.current?.recordRange(
      visibleRange
        ? {
            endIndex: visibleRange.endIndex,
            startIndex: visibleRange.startIndex,
            totalCount: topLevelNodeKeys.length,
          }
        : null,
      {
        editor,
        enabled: !printing && topLevelNodeKeys.length > 0,
        formatter: announceViewportJump,
        scrollElements: [scrollElement],
        sourceElement: rootElement,
      }
    );
  }, [
    activePlan.visibleTopLevelRange,
    announceViewportJump,
    editor,
    printing,
    rootElement,
    scrollElement,
    topLevelNodeKeys.length,
  ]);

  const viewportPlan = React.useMemo(
    () => ({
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
          jumpControllerRef.current?.noteExplicitJump(targetIndex);
        }

        return scrolled;
      },
    }),
    [activePlan, requestMount]
  );

  const ref = React.useCallback(
    (element: HTMLDivElement | null) => {
      setRootElement(element);
      setDetectedScrollElement((prev) => {
        if (hostScrollElement || !element) {
          return prev === null ? prev : null;
        }
        const next = findScrollableAncestor(element);

        return prev === next ? prev : next;
      });

      if (typeof forwardedRef === 'function') {
        forwardedRef(element);
      } else if (forwardedRef) {
        forwardedRef.current = element;
      }
    },
    [forwardedRef, hostScrollElement]
  );

  return (
    <EditableInner
      {...props}
      onComposingTopLevelKeyChange={setComposingNodeKey}
      ref={ref}
      viewportPlan={printing ? null : viewportPlan}
    />
  );
};

/** Render one explicitly virtualized Plite root. */
export const VirtualizedEditorContent = <
  TElement extends Element,
  const TRoot extends RootKey = RootKey,
>({
  root,
  ...props
}: VirtualizedEditorContentProps<TElement, TRoot>) => {
  if (root === 'main') {
    throw new Error('Omit root to render the primary editable.');
  }
  const inheritedReadOnly = useInheritedReadOnly();
  const editor = useEditorContext();
  const readOnly = props.readOnly || inheritedReadOnly;
  const editable = <VirtualizedEditorContentInner {...props} />;

  return root === undefined ? (
    editable
  ) : (
    <SurfaceRoot editor={editor} readOnly={readOnly} root={root}>
      {editable}
    </SurfaceRoot>
  );
};

export {
  createGridWindowMap,
  type CreateGridWindowMapOptions,
  type GridCellCoord,
  type GridCellRect,
  type GridCellSpan,
  type GridMissingRange,
  type GridRowPageBreakPush,
  type GridSpanIntersection,
  type GridTrackInput,
  type GridTrackSegment,
  type GridViewportInput,
  type GridWindowMap,
  type GridWindowSnapshot,
} from '../core/grid-window-map';
export {
  createSparseHeightMapViewport,
  type SparseHeightMapViewportController,
  type SparseHeightMapViewportOptions,
  type SparseHeightMapViewportState,
  type SparseViewportSource,
  useSparseHeightMapViewport,
  type UseSparseHeightMapViewportResult,
} from './virtualized/sparse-viewport';
export {
  type GridCellDOMProps,
  type GridContainerDOMProps,
  type GridRowDOMProps,
  type GridSpacerDOMProps,
  useGridWindow,
  type UseGridWindowOptions,
  type UseGridWindowResult,
} from './virtualized/use-grid-window';
export type {
  GridViewportJumpEvent,
  VirtualizedViewportJumpEvent,
} from './virtualized/viewport-a11y.internal';
