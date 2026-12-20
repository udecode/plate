import React, {
  createElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { AuthoredPolicyPort, type Editor } from '../core';
import { DRAG_INDEX_MIME, DRAG_SESSION_MIME } from '../dom/drag-registry';
import { readActiveDragSession } from '../dom/drag-session';
import {
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
} from '../react/pagination-bridge';
import type { ViewSession } from '../react/plate-view';
import {
  comparePoints,
  createInactiveSelectionStore,
  EMPTY_STRUCTURAL_DECORATIONS,
  isEventOwnedByEditable,
  normalizeRoot,
  type StructuralDecorationSource,
} from '../react/plate-view-shared';
import type { ViewOverlaysHostState } from './view-overlays';

const registerViewDecorationMarker = (editor: Editor): (() => void) => {
  const marker = { decorate: {}, pluginKey: '__editor_view_decorations__' };
  const carrier = editor as Editor & {
    _runtimeDecorators?: Array<{
      readonly decorate: unknown;
      readonly pluginKey: string;
    }>;
  };
  let createdOwn = false;
  let list = carrier._runtimeDecorators;
  if (!Array.isArray(list)) {
    list = [];
    try {
      Object.defineProperty(carrier, '_runtimeDecorators', {
        configurable: true,
        value: list,
        writable: true,
      });
      createdOwn = true;
    } catch {
      return () => {};
    }
  }
  const activeList = list;
  activeList.push(marker);
  return () => {
    const idx = activeList.indexOf(marker);
    if (idx !== -1) activeList.splice(idx, 1);
    if (createdOwn && activeList.length === 0) {
      try {
        delete carrier._runtimeDecorators;
      } catch {
        // ignore non-configurable cleanup
      }
    }
  };
};

export function PaginationBridgeSync({
  onBridgeChange,
}: Readonly<{
  onBridgeChange: (bridge: PaginationViewportBridge | null) => void;
}>): null {
  const bridge = useContext(PaginationViewportBridgeContext);
  useLayoutEffect(() => {
    onBridgeChange(bridge);
    return () => {
      onBridgeChange(null);
    };
  }, [bridge, onBridgeChange]);
  return null;
}

const EMPTY_RETAINED_INDEXES: readonly number[] =
  /*#__PURE__*/
  Object.freeze([]);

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
  const rawDecorationSources = Array.isArray(decorations)
    ? (decorations as readonly StructuralDecorationSource[])
    : null;
  const hasPropDecorationSources = Boolean(
    rawDecorationSources && rawDecorationSources.length > 0
  );
  const [previousSources, setPreviousSources] = useState<
    readonly StructuralDecorationSource[]
  >([]);

  const inactiveSelectionStore = useMemo(
    () =>
      createInactiveSelectionStore(() => {
        const sel = editor.read.selection();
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
      setPaginationBridge((prev) => (prev === next ? prev : next));
    },
    [paginationBridgeRef]
  );
  const normRootForBridge = normalizeRoot(root);
  const isPagedVirtualized = Boolean(
    effectiveVirtualize &&
    !isNestedContentRoot &&
    normRootForBridge === undefined &&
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
    if (
      !isPagedVirtualized ||
      (pagedSelectionRetained.length === 0 && promotedPagedIndexes.length === 0)
    ) {
      return EMPTY_RETAINED_INDEXES;
    }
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

  const bridgeRegisterRef = useRef<
    PaginationViewportBridge['registerVirtualizedChild'] | null
  >(null);
  useLayoutEffect(() => {
    const register =
      isPagedVirtualized && paginationBridge
        ? paginationBridge.registerVirtualizedChild
        : null;
    if (bridgeRegisterRef.current && bridgeRegisterRef.current !== register) {
      bridgeRegisterRef.current(null);
    }
    bridgeRegisterRef.current = register;
    register?.({
      estimatedBlockSize: props.estimatedBlockSize ?? 40,
      overscan: props.overscan ?? 4,
      printing: isPrinting,
      retainedIndexes: pagedRetainedIndexes,
      rootElement: mountedEditable,
      scrollElement: scrollContainer ?? null,
    });
  }, [
    isPagedVirtualized,
    isPrinting,
    mountedEditable,
    pagedRetainedIndexes,
    paginationBridge,
    props.estimatedBlockSize,
    props.overscan,
    scrollContainer,
  ]);
  useLayoutEffect(
    () => () => {
      bridgeRegisterRef.current?.(null);
      bridgeRegisterRef.current = null;
    },
    []
  );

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
  const [decoVersion, bumpDecoVersion] = useState(0);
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
    Array.isArray(editor._runtimeDecorators) &&
    editor._runtimeDecorators.some(
      (entry) => entry && entry.pluginKey !== '__editor_view_decorations__'
    )
  );
  const hasMarkDecoSources = Boolean(
    overlays &&
    (hasPropDecorationSources ||
      inactiveSelectionVisible ||
      hasRuntimeDecorators)
  );
  const decorationSourcesRef = useRef(decorationSources);
  const prevInactiveSelectionVisibleRef = useRef(inactiveSelectionVisible);
  const runtimeDecoRefreshSeqRef = useRef(0);
  const docVersionForDecos =
    decorationSources.length > 0 ? editor.read.docVersion() : 0;
  const compiledDecorations = useMemo(() => {
    void docVersionForDecos;
    if (!overlays || decorationSources.length === 0) {
      return EMPTY_STRUCTURAL_DECORATIONS;
    }
    return overlays.compileStructuralDecorations(
      editor,
      root,
      decorationSources,
      decoVersion
    );
  }, [
    decoVersion,
    decorationSources,
    docVersionForDecos,
    editor,
    root,
    overlays,
  ]);
  useEffect(() => {
    if (!overlays || !decorationSources.length) return undefined;
    const hasCompiledDecos = (cur: typeof compiledDecorationsRef.current) =>
      cur.hasAny ||
      cur.markSignature.length > 0 ||
      cur.externalDecorationsByLeafPath.size > 0;
    const triggerRefresh = (hint?: unknown) => {
      if (isComposingRef.current) {
        runtimeDecoRefreshSeqRef.current += 1;
        pendingDecoRefreshRef.current = true;
        return;
      }
      const isEmptyKeysHint = Boolean(
        hint &&
        typeof hint === 'object' &&
        'nodeKeys' in hint &&
        Array.isArray((hint as { readonly nodeKeys?: unknown }).nodeKeys) &&
        (hint as { readonly nodeKeys: readonly unknown[] }).nodeKeys.length ===
          0
      );
      if (
        !hasCompiledDecos(compiledDecorationsRef.current) &&
        isEmptyKeysHint
      ) {
        return;
      }
      runtimeDecoRefreshSeqRef.current += 1;
      bumpDecoVersion((v) => v + 1);
    };
    const triggerInitialRefresh = () => {
      const cur = compiledDecorationsRef.current;
      if (
        !hasCompiledDecos(cur) &&
        !overlays.shouldRefreshDecorationsOnCommit(
          editor,
          root,
          decorationSourcesRef.current,
          cur
        )
      ) {
        return;
      }
      triggerRefresh();
    };
    return overlays.observeDecorationSources(
      decorationSources,
      editor,
      triggerRefresh,
      triggerInitialRefresh
    );
  }, [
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
    compiledDecorationsRef.current = compiledDecorations;
    externalTextRuntime.setDecorations(
      compiledDecorations.externalDecorationsByLeafPath
    );
    externalTextRuntime.getReal()?.refreshDecorations();
    return overlays?.syncCompiledDecorationsEffect({
      compiledDecorations,
      editor,
      el: internalEditableRef.current,
      handle: handleRef.current,
      inactiveSelectionActive:
        inactiveSelectionVisible || inactiveSelectionStore.getSnapshot(),
      inactiveSelectionJustCleared,
      isComposing: isComposingRef.current,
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
    compiledDecorationsRef,
    internalEditableRef,
    syncNativeInjectNodePropsRef,
    isComposingRef,
    decoVersion,
    editor,
    externalTextRuntime,
    inactiveSelectionStore,
    overlays,
    inactiveSelectionVisible,
    root,
  ]);

  useLayoutEffect(() => {
    decorationSourcesRef.current = decorationSources;
  });
  const onCompositionEnd = (hostState: ViewOverlaysHostState) => {
    if (pendingDecoRefreshRef.current) {
      pendingDecoRefreshRef.current = false;
      setTimeout(() => {
        if (!isComposingRef.current && handleRef.current === hostState.handle) {
          bumpDecoVersion((v) => v + 1);
        }
      }, 0);
    }
  };
  const refreshDocument = () => {
    if (overlays && decorationSourcesRef.current.length > 0) {
      if (isComposingRef.current) {
        pendingDecoRefreshRef.current = true;
      } else if (
        overlays.shouldRefreshDecorationsOnCommit(
          editor,
          root,
          decorationSourcesRef.current,
          compiledDecorationsRef.current
        )
      ) {
        bumpDecoVersion((v) => v + 1);
      }
    }
  };
  function mount(
    ctx: Omit<
      import('./view-overlays').ViewOverlaysHostContext,
      | 'inactiveSelectionStore'
      | 'isPagedVirtualizedRef'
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
    }
  ) {
    if (!overlays) return undefined;
    const {
      el,
      effectiveReadOnlyRef,
      isPreviewOnlyRef,
      propsRef,
      addListener,
      onCleanup,
      normViewRoot,
    } = ctx;
    const overlaysHost = overlays.createViewOverlaysHost({
      ...ctx,
      inactiveSelectionStore,
      isPagedVirtualizedRef,
      pagedWidgetPinsRef,
      paginationBridgeRef,
      setPromotedPagedIndexes,
    });
    const initialRoots = editor.read.value().roots;
    if (
      isPreviewOnlyRef.current ||
      root !== undefined ||
      (initialRoots !== undefined && Object.keys(initialRoots).length > 0) ||
      editor.getPort(AuthoredPolicyPort) ||
      decorationSourcesRef.current.length > 0 ||
      (Array.isArray(editor._runtimeDecorators) &&
        editor._runtimeDecorators.length > 0) ||
      propsRef.current.decorations !== undefined
    ) {
      overlaysHost?.ensureDeco();
    }

    const onLazyVoidHistoryKeyDown = (rawEv: Event) => {
      if (overlaysHost?.hasDeco()) return;
      if (rawEv.defaultPrevented || effectiveReadOnlyRef.current) return;
      const ev = rawEv as KeyboardEvent;
      if ((!ev.metaKey && !ev.ctrlKey) || !ev.key) return;
      const k = ev.key.toLowerCase();
      if ((k !== 'z' && k !== 'y') || rawEv.target === el) return;
      overlaysHost?.runVoidHistoryKeyDown(rawEv);
    };

    addListener(el, 'keydown', onLazyVoidHistoryKeyDown);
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
        readActiveDragSession(el.ownerDocument) !== null
      ) {
        return;
      }
      const dtTypes = new Set(dt.types);
      if (
        dtTypes.has(DRAG_SESSION_MIME) ||
        dtTypes.has(DRAG_INDEX_MIME) ||
        dtTypes.has('application/x-editor-fragment')
      ) {
        return;
      }
      const html = dt.getData('text/html') ?? '';
      const text = dt.getData('text/plain') ?? '';
      if (!html && !text) return;
      // native-override: handle external drag-and-drop HTML or text insertion through model pipeline
      ev.preventDefault();
      if (normViewRoot !== undefined) ev.stopPropagation();
      overlaysHost?.applyExternalDrop({
        clientX: ev.clientX,
        clientY: ev.clientY,
        dataTransfer: dt,
        html,
        text,
      });
    };

    return {
      ...overlaysHost,
      attachDrop: () => addListener(el, 'drop', onExternalDrop),
    };
  }
  return {
    onCompositionEnd,
    refreshDocument,
    mount,
    compiledDecorations,
    hasMarkDecoSources,
    hasRuntimeDecorators,
    isPagedVirtualized,
    inactiveSelectionVisible,
    inactiveSelectionStore,
    handlePaginationBridgeChange,
    isPagedVirtualizedRef,
    setPromotedPagedIndexes,
    bumpDecoVersion,
    pendingDecoRefreshRef,
    decorationSourcesRef,
  };
}
export type OverlayState = ReturnType<typeof useOverlayState>;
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
  return createElement(Surface, { session, overlay });
}
