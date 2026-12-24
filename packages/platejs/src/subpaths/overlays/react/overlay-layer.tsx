import React, {
  createElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useInsertionEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  AuthoredPolicyPort,
  type Commit,
  type Editor,
  type NodeKey,
  type Path,
  type TextNode,
  selectionGet,
  valueGet,
} from '../../../core';
import type { DOMSpec, WidgetHoleInfo } from '../../../dom';
import {
  DRAG_INDEX_MIME,
  DRAG_SESSION_MIME,
  hasActiveDragSession,
} from '../../../dom/drag-registry';
import { setExcludedCopyBlocks } from '../../../dom/input/points';
import {
  getInlineDecorationHostStore,
  syncInlineDecorationPortals,
} from '../../../dom/mount-decorators';
import {
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
} from '../../../react/pagination-bridge';
import type { ViewSession } from '../../../react/plate-view';
import {
  comparePoints,
  createInactiveSelectionStore,
  EMPTY_STRUCTURAL_DECORATIONS,
  isEventOwnedByEditable,
  normalizeRoot,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  type StructuralDecorationSource,
  viewRangeDecorations,
} from '../../../react/plate-view-shared';
import { createIsTargetWithinEditable } from '../../roots/react/view-interactions';
import type { ViewOverlaysHostState } from './view-overlays';

const VIEW_MARKER = '__editor_view_decorations__';

function registerViewDecorationMarker(editor: Editor) {
  const marker = { decorate: {}, pluginKey: VIEW_MARKER };
  const existing = editor._runtimeDecorators;
  const list = Array.isArray(existing) ? existing : [];
  if (list !== existing) {
    try {
      Object.defineProperty(editor, '_runtimeDecorators', {
        configurable: true,
        value: list,
        writable: true,
      });
    } catch {
      return () => {};
    }
  }
  list.push(marker);
  return () => {
    const index = list.indexOf(marker);
    if (index !== -1) list.splice(index, 1);
    if (
      list !== existing &&
      !list.length &&
      editor._runtimeDecorators === list
    ) {
      Reflect.deleteProperty(editor, '_runtimeDecorators');
    }
  };
}

export function PaginationBridgeSync({
  onBridgeChange,
}: Readonly<{
  onBridgeChange: (bridge: PaginationViewportBridge | null) => void;
}>): null {
  const bridge = useContext(PaginationViewportBridgeContext);
  useLayoutEffect(() => {
    onBridgeChange(bridge);
    return () => onBridgeChange(null);
  }, [bridge, onBridgeChange]);
  return null;
}

const EMPTY_RETAINED_INDEXES: readonly number[] =
  /*#__PURE__*/
  Object.freeze([]);

function resolveCommitDirtyBlocks(
  commit: Commit,
  root: string | undefined
): readonly number[] | null {
  if (commit.sessionSwapped || commit.kitChanged || !commit.steps.length) {
    return null;
  }
  const normRoot = normalizeRoot(root);
  const blocks = new Set<number>();
  for (const step of commit.steps) {
    if (step.kind === 'setSelection') continue;
    if (
      step.kind === 'spliceText' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'setProps'
    ) {
      if (normalizeRoot(step.root) !== normRoot) continue;
      if (step.path.length < 1) return null;
      blocks.add(step.path[0]);
      continue;
    }
    if (step.kind === 'spliceChildren') {
      if (normalizeRoot(step.root) !== normRoot) continue;
      if (step.path.length < 1) return null;
      blocks.add(step.path[0]);
      continue;
    }
    if (step.kind === 'splitNode' || step.kind === 'joinNodes') {
      if (normalizeRoot(step.root) !== normRoot) continue;
      if (step.path.length < 2) return null;
      blocks.add(step.path[0]);
      continue;
    }
    if (step.kind === 'moveNode') {
      if (
        normalizeRoot(step.fromRoot) !== normRoot &&
        normalizeRoot(step.toRoot) !== normRoot
      ) {
        continue;
      }
      return null;
    }
    if (
      'root' in step &&
      typeof step.root === 'string' &&
      normalizeRoot(step.root) !== normRoot
    ) {
      continue;
    }
    return null;
  }
  if (blocks.size > 64) return null;
  return Array.from(blocks);
}

function useOverlayState(session: ViewSession) {
  const {
    editor,
    props,
    mountedEditable,
    renderTick,
    handleRef,
    internalEditableRef,
    effectiveVirtualize,
    isPrinting,
    externalTextRuntime,
    isComposingRef,
    syncNativeInjectNodePropsRef,
    pointerDownInEditableRef,
    paginationBridgeRef,
    pagedWidgetPinsRef,
    compiledDecorationsRef,
  } = session;
  const {
    decorations,
    scrollContainer,
    root,
    isNestedContentRoot,
    overlayHost: overlays,
  } = props;
  const rawDecorationSources: readonly StructuralDecorationSource[] | null =
    Array.isArray(decorations) ? decorations : null;
  const [previousSources, setPreviousSources] = useState<
    readonly StructuralDecorationSource[]
  >([]);

  const inactiveSelectionStore = useMemo(
    () =>
      createInactiveSelectionStore(() => {
        const sel = selectionGet(editor);
        return Boolean(
          sel?.kind === 'text' &&
          normalizeRoot(sel.root) === normalizeRoot(root) &&
          comparePoints(sel.anchor, sel.focus) !== 0
        );
      }),
    [editor, root]
  );
  const inactiveSelectionVisible = useSyncExternalStore(
    inactiveSelectionStore.subscribe,
    inactiveSelectionStore.getSnapshot,
    () => false
  );
  const pendingDecoRefreshRef = useRef(false);
  const [paginationBridge, setPaginationBridge] =
    useState<PaginationViewportBridge | null>(null);

  const handlePaginationBridgeChange = useCallback(
    (next: PaginationViewportBridge | null) => {
      paginationBridgeRef.current = next;
      setPaginationBridge(next);
    },
    [paginationBridgeRef]
  );
  const isPagedVirtualized = Boolean(
    effectiveVirtualize &&
    !isNestedContentRoot &&
    normalizeRoot(root) === undefined &&
    paginationBridge?.enabled
  );
  const isPagedVirtualizedRef = useRef(isPagedVirtualized);
  useInsertionEffect(() => {
    isPagedVirtualizedRef.current = isPagedVirtualized;
  });
  const [promotedPagedIndexes, setPromotedPagedIndexes] = useState<
    readonly number[]
  >(EMPTY_RETAINED_INDEXES);
  const [pagedSelectionRetained, setPagedSelectionRetained] = useState<
    readonly number[]
  >(EMPTY_RETAINED_INDEXES);
  const pagedRetainedIndexes = useMemo<readonly number[]>(() => {
    if (!isPagedVirtualized) return EMPTY_RETAINED_INDEXES;
    if (!promotedPagedIndexes.length) return pagedSelectionRetained;
    return Array.from(
      new Set([...pagedSelectionRetained, ...promotedPagedIndexes])
    ).sort((a, b) => a - b);
  }, [isPagedVirtualized, pagedSelectionRetained, promotedPagedIndexes]);

  useEffect(() => {
    if (!overlays || !isPagedVirtualized) return undefined;
    const unsub = overlays.subscribePagedRetainedIndexes(
      editor,
      mountedEditable,
      EMPTY_RETAINED_INDEXES,
      setPagedSelectionRetained
    );
    return () => {
      unsub();
      setPagedSelectionRetained(EMPTY_RETAINED_INDEXES);
      setPromotedPagedIndexes(EMPTY_RETAINED_INDEXES);
    };
  }, [editor, isPagedVirtualized, mountedEditable, overlays]);

  const register = isPagedVirtualized
    ? paginationBridge?.registerVirtualizedChild
    : undefined;
  useLayoutEffect(() => () => register?.(null), [register]);
  useLayoutEffect(() => {
    register?.({
      estimatedBlockSize: props.estimatedBlockSize ?? 40,
      overscan: props.overscan ?? 4,
      printing: isPrinting,
      retainedIndexes: pagedRetainedIndexes,
      rootElement: mountedEditable,
      scrollElement: scrollContainer ?? null,
    });
  }, [
    register,
    isPrinting,
    mountedEditable,
    pagedRetainedIndexes,
    props.estimatedBlockSize,
    props.overscan,
    scrollContainer,
  ]);

  useLayoutEffect(() => {
    const b = paginationBridgeRef.current;
    if (!isPagedVirtualized || !handleRef.current || !b?.pagedViewportPlan) {
      return;
    }
    overlays?.syncPagedViewportPins(
      handleRef.current,
      pagedWidgetPinsRef.current,
      b.pagedViewportPlan.indexes,
      b.notifyMountedBlocksChanged
    );
  }, [
    isPagedVirtualized,
    paginationBridge?.pagedViewportPlan,
    overlays,
    handleRef,
    pagedWidgetPinsRef,
    paginationBridgeRef,
  ]);
  const pendingDirtyBlocksRef = useRef<'all' | Set<number> | null>(null);
  const [decoSignal, dispatchDeco] = useReducer(
    (
      prev: {
        readonly dirtyBlocks: readonly number[] | null;
        readonly version: number;
      },
      dirtyBlocks: readonly number[] | null
    ) => ({
      dirtyBlocks,
      version: prev.version + 1,
    }),
    { dirtyBlocks: null, version: 0 }
  );
  const bumpDecoVersion = useCallback(
    (dirtyBlocks: readonly number[] | null = null) => {
      if (dirtyBlocks === null) {
        pendingDirtyBlocksRef.current = 'all';
      } else if (pendingDirtyBlocksRef.current !== 'all') {
        const set = pendingDirtyBlocksRef.current ?? new Set<number>();
        pendingDirtyBlocksRef.current = set;
        for (const idx of dirtyBlocks) set.add(idx);
      }
      const pending = pendingDirtyBlocksRef.current;
      dispatchDeco(pending && pending !== 'all' ? Array.from(pending) : null);
    },
    []
  );
  const inactiveSelectionDecorationSource =
    useMemo<StructuralDecorationSource | null>(
      () =>
        inactiveSelectionVisible && overlays
          ? overlays.createInactiveSelectionDecorationSource(editor, root)
          : null,
      [editor, inactiveSelectionVisible, root, overlays]
    );

  const decorationSources = useMemo<
    readonly StructuralDecorationSource[]
  >(() => {
    void renderTick;
    if (!overlays) return previousSources;
    return overlays.resolveDecorationSources(
      editor,
      rawDecorationSources,
      inactiveSelectionDecorationSource,
      previousSources
    );
  }, [
    editor,
    inactiveSelectionDecorationSource,
    previousSources,
    overlays,
    rawDecorationSources,
    renderTick,
  ]);
  if (previousSources !== decorationSources) {
    setPreviousSources(decorationSources);
  }
  const hasRuntimeDecorators = Boolean(
    editor._runtimeDecorators?.some(
      (entry) => entry && entry.pluginKey !== VIEW_MARKER
    )
  );
  const hasMarkDecoSources = Boolean(
    overlays &&
    (rawDecorationSources?.length ||
      inactiveSelectionVisible ||
      hasRuntimeDecorators)
  );
  const prevInactiveSelectionVisibleRef = useRef(inactiveSelectionVisible);
  const runtimeDecoRefreshSeqRef = useRef(0);
  const docVersionForDecos =
    decorationSources.length > 0 ? editor.state.docVersion : 0;
  const compiledDecorations = useMemo(() => {
    void docVersionForDecos;
    if (!overlays || decorationSources.length === 0) {
      setExcludedCopyBlocks(editor, root, null);
      return EMPTY_STRUCTURAL_DECORATIONS;
    }
    return overlays.compileStructuralDecorations(
      editor,
      root,
      decorationSources,
      decoSignal.version,
      decoSignal.dirtyBlocks
    );
  }, [
    decoSignal.dirtyBlocks,
    decoSignal.version,
    decorationSources,
    docVersionForDecos,
    editor,
    root,
    overlays,
  ]);
  useEffect(
    () => () => setExcludedCopyBlocks(editor, root, null),
    [editor, root]
  );
  compiledDecorationsRef.current ??= compiledDecorations;
  const nonNullDecoRef = compiledDecorationsRef as React.RefObject<
    import('../../../react/plate-view-shared').CompiledStructuralDecorations
  >;
  useInsertionEffect(() => {
    compiledDecorationsRef.current = compiledDecorations;
  });
  useEffect(() => {
    if (!overlays || !decorationSources.length) return undefined;
    const triggerRefresh = (hint?: unknown) => {
      const dirtyBlocks: readonly number[] | null =
        overlays.resolveDecoratorRefreshBlocks?.(editor, root, hint) ?? null;
      if (dirtyBlocks !== null) {
        if (!dirtyBlocks.length) return;
        const current =
          compiledDecorationsRef.current ?? EMPTY_STRUCTURAL_DECORATIONS;
        if (
          !isComposingRef.current &&
          overlays.shouldBypassOverlayRefresh?.(
            editor,
            root,
            decorationSources,
            current,
            dirtyBlocks
          )
        ) {
          return;
        }
      }
      runtimeDecoRefreshSeqRef.current += 1;
      if (isComposingRef.current) pendingDecoRefreshRef.current = true;
      else bumpDecoVersion(dirtyBlocks);
    };
    const triggerInitialRefresh = () => {
      const current =
        compiledDecorationsRef.current ?? EMPTY_STRUCTURAL_DECORATIONS;
      if (
        current !== EMPTY_STRUCTURAL_DECORATIONS ||
        overlays.shouldRefreshDecorationsOnCommit(
          editor,
          root,
          decorationSources,
          current
        )
      ) {
        triggerRefresh();
      }
    };
    return overlays.observeDecorationSources(
      decorationSources,
      editor,
      triggerRefresh,
      triggerInitialRefresh
    );
  }, [
    bumpDecoVersion,
    decorationSources,
    editor,
    root,
    overlays,
    compiledDecorationsRef,
    isComposingRef,
  ]);

  useLayoutEffect(() => {
    if (!hasMarkDecoSources) return undefined;
    return registerViewDecorationMarker(editor);
  }, [editor, hasMarkDecoSources]);

  const prevDecoStateRef = useRef<{
    blocksKey: string | null;
    markSig: string | null;
    refreshSeq: number;
  }>({ blocksKey: null, markSig: null, refreshSeq: 0 });
  useLayoutEffect(() => {
    const inactiveSelectionJustCleared =
      prevInactiveSelectionVisibleRef.current && !inactiveSelectionVisible;
    prevInactiveSelectionVisibleRef.current = inactiveSelectionVisible;
    externalTextRuntime.real?.setDecorations(
      compiledDecorations.externalDecorationsByLeafPath
    );
    return overlays?.syncCompiledDecorationsEffect({
      compiledDecorations,
      editor,
      el: internalEditableRef.current,
      handle: handleRef.current,
      inactiveSelectionActive:
        inactiveSelectionVisible || inactiveSelectionStore.getSnapshot(),
      inactiveSelectionJustCleared,
      isComposing: isComposingRef.current,
      onFlushed: () => {
        pendingDirtyBlocksRef.current = null;
      },
      pointerDownInEditable: pointerDownInEditableRef.current,
      prevStateRef: prevDecoStateRef,
      root,
      runtimeRefreshSeq: runtimeDecoRefreshSeqRef.current,
      syncNativeInjectNodeProps: syncNativeInjectNodePropsRef.current,
    });
  }, [
    compiledDecorations,
    pointerDownInEditableRef,
    handleRef,
    internalEditableRef,
    syncNativeInjectNodePropsRef,
    isComposingRef,
    decoSignal.dirtyBlocks,
    decoSignal.version,
    editor,
    externalTextRuntime,
    inactiveSelectionStore,
    overlays,
    inactiveSelectionVisible,
    root,
  ]);

  const onCompositionEnd = (hostState: ViewOverlaysHostState) => {
    if (!pendingDecoRefreshRef.current) return;
    pendingDecoRefreshRef.current = false;
    setTimeout(() => {
      if (!isComposingRef.current && handleRef.current === hostState.handle) {
        bumpDecoVersion();
      }
    }, 0);
  };
  const refreshDocument = (commit?: Commit) => {
    if (!overlays || !decorationSources.length) return;
    if (isComposingRef.current) {
      pendingDecoRefreshRef.current = true;
      return;
    }
    const dirtyBlocks = commit ? resolveCommitDirtyBlocks(commit, root) : null;
    if (dirtyBlocks !== null && !dirtyBlocks.length) return;
    if (
      overlays.shouldRefreshDecorationsOnCommit(
        editor,
        root,
        decorationSources,
        compiledDecorationsRef.current ?? EMPTY_STRUCTURAL_DECORATIONS,
        dirtyBlocks
      )
    ) {
      bumpDecoVersion(dirtyBlocks);
    }
  };
  const detachedScrollerRef = useRef<HTMLDivElement | null>(null);
  const pageGapsRef = useRef<Map<
    string,
    Readonly<{ margin: string; token: string }>
  > | null>(null);
  function mount(
    ctx: Omit<
      import('./view-overlays').ViewOverlaysHostContext,
      | 'compiledDecorationsRef'
      | 'inactiveSelectionStore'
      | 'isPagedVirtualizedRef'
      | 'isTargetWithinThisEditable'
      | 'pagedWidgetPinsRef'
      | 'paginationBridgeRef'
      | 'setPromotedPagedIndexes'
    > & {
      addListener: (
        target: EventTarget,
        type: string,
        fn: EventListener,
        capture?: boolean
      ) => void;
      onCleanup: (fn: () => void) => void;
      setSuppressProjectedSelChange: (next: boolean) => void;
    }
  ) {
    if (!overlays) return undefined;
    const {
      addListener,
      effectiveReadOnlyRef,
      el,
      isPreviewOnlyRef,
      normViewRoot,
      onCleanup,
      propsRef,
      setSuppressProjectedSelChange: _setSuppressProjectedSelChange,
    } = ctx;
    const overlaysHost = overlays.createViewOverlaysHost({
      ...ctx,
      compiledDecorationsRef: nonNullDecoRef,
      inactiveSelectionStore,
      isPagedVirtualizedRef,
      isTargetWithinThisEditable: createIsTargetWithinEditable(el, () =>
        resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus)
      ),
      pagedWidgetPinsRef,
      paginationBridgeRef,
      setPromotedPagedIndexes,
    });
    const extReal = externalTextRuntime.real;
    if (extReal) {
      extReal.setRuntimeDecorationReader(
        (leaf: TextNode, path: Path) =>
          overlays.createExternalRuntimeDecorationReader(editor, root)?.(
            leaf,
            path
          ) ?? []
      );
      extReal.setDecorations(
        (compiledDecorationsRef.current ?? EMPTY_STRUCTURAL_DECORATIONS)
          .externalDecorationsByLeafPath
      );
    }
    const initialRoots = valueGet(editor).roots;
    if (
      isPreviewOnlyRef.current ||
      root !== undefined ||
      (initialRoots !== undefined && Object.keys(initialRoots).length > 0) ||
      editor.getPort(AuthoredPolicyPort) ||
      decorationSources.length > 0 ||
      editor._runtimeDecorators?.length ||
      propsRef.current.decorations !== undefined
    ) {
      overlaysHost.ensureDeco();
    }

    addListener(el, 'keydown', (event) => {
      if (
        overlaysHost.hasDeco() ||
        event.defaultPrevented ||
        effectiveReadOnlyRef.current ||
        event.target === el
      ) {
        return;
      }
      const { metaKey, ctrlKey, key } = event as KeyboardEvent;
      if ((metaKey || ctrlKey) && /^[zy]$/i.test(key)) {
        overlaysHost.runVoidHistoryKeyDown(event);
      }
    });
    if (propsRef.current.decorations !== undefined) {
      onCleanup(registerViewDecorationMarker(editor));
    }
    const onExternalDrop = (rawEv: Event) => {
      const ev = rawEv as DragEvent;
      const dt = ev.dataTransfer;
      if (
        ev.defaultPrevented ||
        effectiveReadOnlyRef.current ||
        !isEventOwnedByEditable(el, ev.target) ||
        !dt ||
        dt.files?.length ||
        hasActiveDragSession(el.ownerDocument)
      ) {
        return;
      }
      if (
        dt.types.includes(DRAG_SESSION_MIME) ||
        dt.types.includes(DRAG_INDEX_MIME) ||
        dt.types.includes('application/x-editor-fragment')
      ) {
        return;
      }
      const html = dt.getData('text/html') ?? '';
      const text = dt.getData('text/plain') ?? '';
      if (!html && !text) return;
      // native-override: handle external drag-and-drop HTML or text insertion through model pipeline
      ev.preventDefault();
      if (normViewRoot !== undefined) ev.stopPropagation();
      overlaysHost.applyExternalDrop({
        clientX: ev.clientX,
        clientY: ev.clientY,
        dataTransfer: dt,
        html,
        text,
      });
    };

    if (isPagedVirtualized) {
      detachedScrollerRef.current ??= el.ownerDocument.createElement('div');
    }
    return {
      ...overlaysHost,
      attachDrop: () => {
        if (pageGapsRef.current) {
          overlays?.restorePageGaps(el, pageGapsRef.current);
          pageGapsRef.current = null;
        }
        addListener(el, 'drop', onExternalDrop);
      },
      cleanup: () => {
        pageGapsRef.current = overlays?.snapshotPageGaps(el) ?? null;
        overlaysHost.cleanup();
      },
      pagedMountOpts: isPagedVirtualized
        ? {
            overscan: 0,
            slotScrollContainer: detachedScrollerRef.current ?? undefined,
            viewportHeightPx: 1,
          }
        : undefined,
    };
  }
  const renderBridgeSync = () =>
    overlays && !isNestedContentRoot && !normalizeRoot(root)
      ? createElement(overlays.PaginationBridgeSync, {
          onBridgeChange: handlePaginationBridgeChange,
        })
      : null;
  const renderInactive = (editable: HTMLElement | null) =>
    overlays && inactiveSelectionVisible && editable
      ? createElement(overlays.InactiveSelectionOverlay, {
          editable,
          editor,
          root,
        })
      : null;
  const decorateDomSpec = (
    spec: DOMSpec,
    getProps: () => ViewSession['props'],
    getSlotOps: () =>
      | import('../../../dom').MountOptions['runtimeDecoratorOps']
      | undefined,
    isLive: boolean,
    skipLeaf?: (path: Path) => boolean
  ): DOMSpec => {
    let rtCache: DOMSpec['decorateTextLeaf'] | null | undefined;
    const getRt = () =>
      (rtCache ??=
        overlays?.createPlateRuntimeDecorateTextLeaf(editor, root) ??
        getSlotOps()?.createTextLeaf(editor, root) ??
        null);
    const getMarks = () =>
      (isLive
        ? (compiledDecorationsRef.current ?? EMPTY_STRUCTURAL_DECORATIONS)
        : compiledDecorations
      ).markSpansByLeafPath;
    const combined: NonNullable<DOMSpec['decorateTextLeaf']> = (leaf, path) => {
      if (skipLeaf?.(path)) return [];
      const base = (getProps().domSpec?.decorateTextLeaf ?? getRt())?.(
        leaf,
        path
      );
      const marks = getMarks().get(path.join(','));
      return !marks?.length
        ? (base ?? [])
        : base?.length
          ? [...base, ...marks]
          : marks;
    };
    return Object.defineProperties(spec, {
      decorateTextLeaf: {
        configurable: true,
        enumerable: true,
        get: () => {
          const transient = viewRangeDecorations.get(editor);
          if (transient) {
            return (leaf: TextNode, path: Path) => [
              ...combined(leaf, path),
              ...transient(leaf, path),
            ];
          }
          const dynamic = isLive
            ? props.decorations !== undefined ||
              hasRuntimeDecorators ||
              getMarks().size > 0
            : hasMarkDecoSources;
          return dynamic || getProps().domSpec?.decorateTextLeaf || getRt()
            ? combined
            : undefined;
        },
      },
      renderDecoratedLeaf: {
        configurable: true,
        enumerable: true,
        get: () =>
          overlays?.renderDecoratedLeaf ??
          getSlotOps()?.renderLeaf ??
          viewRangeDecorations.get(editor)?.render,
      },
    });
  };
  const getBlockDeco = (hole: WidgetHoleInfo, key: NodeKey) => {
    if (!compiledDecorations.hasAny) return undefined;
    const p = resolveNodePath(editor, hole.node, key, root);
    if (p?.length !== 1) return undefined;
    const blockDeco = compiledDecorations.blockBundles.get(p[0]);
    return blockDeco ? ([blockDeco, p[0]] as const) : undefined;
  };
  return {
    compiledDecorations,
    decorateDomSpec,
    getBlockDeco,
    handlePaginationBridgeChange,
    hasMarkDecoSources,
    hasRuntimeDecorators,
    inactiveSelectionVisible,
    isPagedVirtualized,
    isPagedVirtualizedRef,
    mount,
    onCompositionEnd,
    refreshDocument,
    renderBridgeSync,
    renderInactive,
  };
}
export type OverlayState = ReturnType<typeof useOverlayState>;
function DecorationRenderLeaf({
  render,
}: Readonly<{ render: () => unknown }>): React.ReactElement | null {
  return render() as React.ReactElement | null;
}

function InlineDecorationPortals({
  editable,
}: Readonly<{ editable: HTMLElement }>): React.ReactElement | null {
  const store = useMemo(
    () => getInlineDecorationHostStore(editable),
    [editable]
  );
  useLayoutEffect(() => {
    syncInlineDecorationPortals(editable);
  }, [editable]);
  const entries = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    () => []
  );
  if (!entries.length) return null;
  return createElement(
    React.Fragment,
    null,
    ...entries.map((entry) =>
      createPortal(
        createElement(DecorationRenderLeaf, { render: entry.render }),
        entry.element,
        entry.key
      )
    )
  );
}

export function OverlayLayer({
  session,
  Surface,
}: {
  session: ViewSession;
  Surface: React.ComponentType<{
    session: ViewSession;
    overlay?: OverlayState;
  }>;
}) {
  const overlay = useOverlayState(session);
  return createElement(
    React.Fragment,
    null,
    createElement(Surface, { session, overlay }),
    session.mountedEditable
      ? createElement(InlineDecorationPortals, {
          editable: session.mountedEditable,
        })
      : null
  );
}
