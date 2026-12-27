import React, {
  createElement,
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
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
  decorationFacet,
  facet,
  type NodeKey,
  type Path,
  selectionGet,
  type TextNode,
  valueGet,
} from '../../../core';
import type { DOMSpec } from '../../../dom';
import { setExcludedCopyBlocks } from '../../../dom/input/points';
import {
  getInlineDecorationHostStore,
  syncInlineDecorationPortals,
} from '../../../dom/mount-decorators';
import { highlights } from '../../../dom/options';
import type { WidgetHoleInfo } from '../../../dom/types';
import { editableChromeAdapter } from '../../../react/block-slots';
import type { ViewSession } from '../../../react/plate-view';
import {
  comparePoints,
  createHiddenBoundaryRegistry,
  type InactiveSelectionStore,
  normalizeRoot,
  notifySetSafe,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  type StructuralDecorationSource,
  subscribeSet,
  viewRangeDecorations,
} from '../../../react/plate-view-shared';
import { fullNodeViewHost } from '../../../react/table-view';
import { mountOverlays, type ViewFeature } from '../../../react/view-features';
import {
  attachViewInteractions,
  createIsTargetWithinEditable,
} from '../../../react/view-interactions';
import { externalDropOverlay } from '../../dnd/react/external-drop';
import {
  compileStructuralDecorations,
  createExternalRuntimeDecorationReader,
  createPlateRuntimeDecorateTextLeaf,
  DecoratedBlockPortal,
  EMPTY_STRUCTURAL_DECORATIONS,
  observeDecorationSources,
  renderDecoratedLeaf,
  resolveDecorationSources,
  resolveDecoratorRefreshBlocks,
  runtimeDecoratorOps,
  shouldBypassOverlayRefresh,
  shouldRefreshDecorationsOnCommit,
  syncCompiledDecorationsEffect,
} from './decorations-compile';
import {
  createDecorationsHost,
  type DecorationsHostContext,
  type DecorationsHostState,
} from './decorations-host';
import {
  createInactiveSelectionDecorationSource,
  InactiveSelectionOverlay,
} from './inactive-selection';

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
      step.kind === 'setProps' ||
      step.kind === 'spliceChildren'
    ) {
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

const createInactiveSelectionStore = (
  hasSelection: () => boolean
): InactiveSelectionStore => {
  const ls = new Set<() => void>();
  let visible = false;
  return {
    getSnapshot: () => visible,
    hasSelection,
    setVisible(next) {
      if (visible !== next) {
        visible = next;
        notifySetSafe(ls);
      }
    },
    subscribe: (l) => subscribeSet(ls, l),
  };
};

function useDecorationOverlayState(session: ViewSession) {
  const compiledDecorationsRef = useRef<
    import('../../../react/plate-view-shared').CompiledStructuralDecorations
  >(EMPTY_STRUCTURAL_DECORATIONS);
  const syncNativeInjectNodePropsRef = useRef<
    ((syncKeyed?: boolean) => void) | null
  >(null);
  const {
    editor,
    externalTextRuntime,
    handleRef,
    internalEditableRef,
    isComposingRef,
    pointerDownInEditableRef,
    props,
    renderTick,
  } = session;
  const { decorations: rawDecos, root } = props;
  const rawDecorationSources: readonly StructuralDecorationSource[] | null =
    Array.isArray(rawDecos) ? rawDecos : null;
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
        inactiveSelectionVisible
          ? createInactiveSelectionDecorationSource(editor, root)
          : null,
      [editor, inactiveSelectionVisible, root]
    );

  const decorationSources = useMemo<
    readonly StructuralDecorationSource[]
  >(() => {
    void renderTick;
    return resolveDecorationSources(
      editor,
      rawDecorationSources,
      inactiveSelectionDecorationSource,
      previousSources
    );
  }, [
    editor,
    inactiveSelectionDecorationSource,
    previousSources,
    rawDecorationSources,
    renderTick,
  ]);
  if (previousSources !== decorationSources) {
    setPreviousSources(decorationSources);
  }
  const hasRuntimeDecorators = facet(editor, decorationFacet).length > 0;
  const hasMarkDecoSources = Boolean(
    rawDecorationSources?.length ||
    inactiveSelectionVisible ||
    hasRuntimeDecorators
  );
  const prevInactiveSelectionVisibleRef = useRef(inactiveSelectionVisible);
  const runtimeDecoRefreshSeqRef = useRef(0);
  const docVersionForDecos =
    decorationSources.length > 0 ? editor.state.docVersion : 0;
  const compiledDecorations = useMemo(() => {
    void docVersionForDecos;
    if (decorationSources.length === 0) {
      setExcludedCopyBlocks(editor, root, null);
      return EMPTY_STRUCTURAL_DECORATIONS;
    }
    return compileStructuralDecorations(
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
  ]);
  useEffect(
    () => () => setExcludedCopyBlocks(editor, root, null),
    [editor, root]
  );
  const nonNullDecoRef = compiledDecorationsRef;
  useInsertionEffect(() => {
    compiledDecorationsRef.current = compiledDecorations;
  });
  useEffect(() => {
    if (!decorationSources.length) return undefined;
    const triggerRefresh = (hint?: unknown) => {
      const dirtyBlocks: readonly number[] | null =
        resolveDecoratorRefreshBlocks(editor, root, hint) ?? null;
      if (dirtyBlocks !== null) {
        if (!dirtyBlocks.length) return;
        const current =
          compiledDecorationsRef.current ?? EMPTY_STRUCTURAL_DECORATIONS;
        if (
          !isComposingRef.current &&
          shouldBypassOverlayRefresh(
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
        shouldRefreshDecorationsOnCommit(
          editor,
          root,
          decorationSources,
          current
        )
      ) {
        triggerRefresh();
      }
    };
    return observeDecorationSources(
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
    compiledDecorationsRef,
    isComposingRef,
  ]);

  const prevDecoStateRef = useRef<{
    blocksKey: string | null;
    markSig: string | null;
    refreshSeq: number;
  }>({ blocksKey: null, markSig: null, refreshSeq: 0 });
  useLayoutEffect(() => {
    const inactiveSelectionJustCleared =
      prevInactiveSelectionVisibleRef.current && !inactiveSelectionVisible;
    prevInactiveSelectionVisibleRef.current = inactiveSelectionVisible;
    externalTextRuntime?.real?.setDecorations(
      compiledDecorations.externalDecorationsByLeafPath
    );
    return syncCompiledDecorationsEffect({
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
    inactiveSelectionVisible,
    root,
  ]);

  const onCompositionEnd = (hostState: DecorationsHostState) => {
    if (!pendingDecoRefreshRef.current) return;
    pendingDecoRefreshRef.current = false;
    setTimeout(() => {
      if (!isComposingRef.current && handleRef.current === hostState.handle) {
        bumpDecoVersion();
      }
    }, 0);
  };
  const refreshDocument = (commit?: Commit) => {
    if (!decorationSources.length) return;
    if (isComposingRef.current) {
      pendingDecoRefreshRef.current = true;
      return;
    }
    const dirtyBlocks = commit ? resolveCommitDirtyBlocks(commit, root) : null;
    if (dirtyBlocks !== null && !dirtyBlocks.length) return;
    if (
      shouldRefreshDecorationsOnCommit(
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
  function mount(
    ctx: Omit<
      DecorationsHostContext,
      | 'compiledDecorationsRef'
      | 'inactiveSelectionStore'
      | 'isTargetWithinThisEditable'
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
    const {
      addListener,
      effectiveReadOnlyRef,
      el,
      isPreviewOnlyRef,
      propsRef,
    } = ctx;
    const host = createDecorationsHost({
      ...ctx,
      compiledDecorationsRef: nonNullDecoRef,
      inactiveSelectionStore,
      isTargetWithinThisEditable: createIsTargetWithinEditable(el, () =>
        resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus)
      ),
    });
    const extReal = externalTextRuntime?.real;
    if (extReal) {
      extReal.setRuntimeDecorationReader(
        (leaf: TextNode, path: Path) =>
          createExternalRuntimeDecorationReader(editor, root)(leaf, path) ?? []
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
      facet(editor, decorationFacet).length > 0 ||
      propsRef.current.decorations !== undefined
    ) {
      host.ensureDeco();
    }

    addListener(el, 'keydown', (event) => {
      if (
        host.hasDeco() ||
        event.defaultPrevented ||
        effectiveReadOnlyRef.current ||
        event.target === el
      ) {
        return;
      }
      const { ctrlKey, key, metaKey } = event as KeyboardEvent;
      if ((metaKey || ctrlKey) && /^[zy]$/i.test(key)) {
        host.runVoidHistoryKeyDown(event);
      }
    });
    return {
      ...host,
      attachDrop: () => {},
      cleanup: () => {
        host.cleanup();
      },
      compiledDecorationsRef,
      syncInjectsRef: syncNativeInjectNodePropsRef,
    };
  }
  const renderInactive = (editable: HTMLElement | null) =>
    inactiveSelectionVisible && editable
      ? createElement(InactiveSelectionOverlay, {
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
        createPlateRuntimeDecorateTextLeaf(editor, root) ??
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
          renderDecoratedLeaf ??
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
    hasMarkDecoSources,
    hasRuntimeDecorators,
    inactiveSelectionVisible,
    mount,
    onCompositionEnd,
    refreshDocument,
    renderInactive,
  };
}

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

function OverlayLayer({
  Surface,
  session,
}: Readonly<{
  Surface: React.ComponentType<{ overlay?: any; session: ViewSession }>;
  session: ViewSession;
}>): React.ReactElement {
  const overlay = useDecorationOverlayState(session);
  const editable = session.mountedEditable;
  return createElement(
    React.Fragment,
    null,
    createElement(Surface, { overlay, session }),
    overlay.renderInactive(editable),
    editable ? createElement(InlineDecorationPortals, { editable }) : null
  );
}

const decorationsOverlayHost = {
  DecoratedBlockPortal,
  InactiveSelectionOverlay,
  OverlayLayer,
  compileStructuralDecorations,
  createExternalRuntimeDecorationReader,
  createInactiveSelectionDecorationSource,
  createPlateRuntimeDecorateTextLeaf,
  createViewOverlaysHost: createDecorationsHost,
  observeDecorationSources,
  renderDecoratedLeaf,
  resolveDecorationSources,
  resolveDecoratorRefreshBlocks,
  runtimeDecoratorOps,
  shouldBypassOverlayRefresh,
  shouldRefreshDecorationsOnCommit,
  syncCompiledDecorationsEffect,
};

/** Opt-in `ViewFeature` enabling structural/runtime decorations, inactive selection overlays, external drop, and view-local UI. */
export function decorations(): ViewFeature {
  return {
    createHiddenBoundaryRegistry,
    mount: (view) => mountOverlays([externalDropOverlay], view),
    mountOptions: {
      editableChrome: editableChromeAdapter,
      ...highlights(),
      interactions: attachViewInteractions,
      overlayHost: decorationsOverlayHost,
      registry: fullNodeViewHost,
      tableView: fullNodeViewHost.tableView,
    },
    name: 'decorations',
    optionsKey: 'default',
  };
}
