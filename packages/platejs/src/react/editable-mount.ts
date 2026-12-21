import React, {
  useCallback,
  useContext,
  useLayoutEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  AuthoredPolicyPort,
  type Editor,
  type NodeKey,
  type Path,
  subscribeEditorViewState,
  type TextNode,
  type CompiledKit,
  DOMHostPort,
  isElementNode,
  type Point,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { isString, isObj } from '../core/plugin-utils';
import { setEditorViewComposing } from '../core/view-composition';
import { reviveEditorView } from '../core/view-local-ports';
import type { DOMSpec, MountedEditorHandle, WidgetHoleInfo } from '../dom';
import { createForeignSurfaceRegistry } from '../dom/foreign-surface';
import { mountEditor } from '../dom/mount';
import type { OverlayState } from '../view-stages/overlay-layer';
import {
  bindEditorPresentation,
  useEditorPresentation,
  usePlateEditableRef,
} from './context';
import type { ViewSession } from './plate-view';
import {
  createHiddenBoundaryRegistry,
  EditorInspectorContext,
  EMPTY_STRUCTURAL_DECORATIONS,
  isFocusedSpacerIn,
  getRenderElementDomSpecFn,
  isSingleEmptyDefaultBlock,
  isValidReactComponent,
  normalizeRoot,
  type PlateViewProps,
  resolveNodeSelectionFocusElement,
  subscribeSet,
  syncAttrs,
  isTargetInEl,
  clearAttrs,
  clearRootSelection,
  getEventTargetElement,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  isEventOwnedByEditable,
  isInsideNonEditableDescendant,
  isOwnEditableActive,
  isStaticSsrFallbackNode,
  isStruckAuthoredNode,
  keepsSelectionVisibleTarget,
  notifyRootFocusListeners,
  viewRangeDecorations,
} from './plate-view-shared';
import { adaptUnknownWidget } from './unknown-widget';
import type { ResolvedViewProps } from './view-stages';
import {
  restoreStaticHole,
  syncPortalMountSelection,
  syncWidgetHostElementAttr,
} from './widget-host';
import {
  isLazyWidget,
  composePlateDomSpec,
  compileWidgetMap,
  shallowEqualWidgets,
  renderInitialEditableHtml,
  classifyHoleWidget,
  renderStaticWidget,
  isCleanContentWidgetStable,
  widgetOptions,
  buildSharedWidgetHookPreds,
  hasDynamicWidgetPreds,
} from './widget-map';
import { type PortalHoleStore, sameHole } from './widget-portals';
import type { BoundWidgetConfig } from './widgets';

function isFormControlTag(el: Element): boolean {
  return /^(BUTTON|INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

const INTERACT_EVENTS = [
  ['pointerenter', true],
  ['pointerdown', true],
  ['focusin', false],
] as const;

const assignRef = (
  ref: React.Ref<HTMLDivElement> | undefined,
  el: HTMLDivElement | null
): void => {
  if (typeof ref === 'function') ref(el);
  else if (isObj(ref)) ref.current = el;
};

const attachInteract = (el: HTMLElement, fn: (ev: Event) => void) => {
  for (const [t, c] of INTERACT_EVENTS) {
    el.addEventListener(t, fn, { capture: c, passive: true });
  }
  return () => {
    for (const [t, c] of INTERACT_EVENTS) el.removeEventListener(t, fn, c);
  };
};

export function setPortalsReadyState(el: HTMLElement, ready: boolean): void {
  syncAttrs(el, [
    ['data-editor-portals-pending', ready ? null : 'true'],
    ['data-editor-portals-ready', ready ? 'true' : null],
  ]);
}

function getEditorIsReadOnly(editor: Editor, port: unknown): boolean {
  const controls = EDITOR_INTERNALS.get(editor);
  return controls?.isReadOnly
    ? controls.isReadOnly(port ?? undefined)
    : editor.read.readOnly() || editor.read.view.isReadOnly();
}

function mergeDecorateTextLeaf(
  markSpans:
    | ReadonlyArray<import('./plate-view-shared').CompiledMarkSpan>
    | undefined,
  baseDeco: DOMSpec['decorateTextLeaf'] | undefined,
  runtimeDeco: DOMSpec['decorateTextLeaf'] | null | undefined,
  leaf: TextNode,
  path: Path
) {
  const inherited = (baseDeco ?? runtimeDeco)?.(leaf, path);
  if (!markSpans || markSpans.length === 0) return inherited ?? [];
  if (!inherited || inherited.length === 0) return markSpans;
  return [...inherited, ...markSpans];
}

export const EMPTY_HOLES: ReadonlyMap<NodeKey, WidgetHoleInfo> =
  /*#__PURE__*/
  new Map();
const EMPTY_ACTIVATED: ReadonlyMap<NodeKey, HTMLElement> =
  /*#__PURE__*/
  new Map();
const EMPTY_REDRAW_KEY_GENS: ReadonlyMap<string, number> =
  /*#__PURE__*/
  new Map();
const emptyPortalState = (editor: Editor) => ({
  activatedLru: EMPTY_ACTIVATED,
  editor,
  map: EMPTY_HOLES,
  redrawAllGen: 0,
  redrawKeyGens: EMPTY_REDRAW_KEY_GENS,
});
const NOOP_SUBSCRIBE = () => () => {};
const RETURN_TRUE = () => true;
const RETURN_FALSE = () => false;

export function useEditableMount(session: ViewSession, overlay?: OverlayState) {
  const {
    editor,
    props,
    setMountedEditable,
    renderTick,
    bumpRender,
    handleRef,
    internalEditableRef,
    effectiveVirtualize,
    externalTextRuntime,
    isComposingRef,
    syncNativeInjectNodePropsRef,
    pointerDownInEditableRef,
    paginationBridgeRef,
    pagedWidgetPinsRef,
    compiledDecorationsRef,
  } = session;
  const compiledDecorations =
    overlay?.compiledDecorations ?? EMPTY_STRUCTURAL_DECORATIONS;
  const isPagedVirtualized = overlay?.isPagedVirtualized ?? false;
  const hasRuntimeDecorators = overlay?.hasRuntimeDecorators ?? false;
  const hasMarkDecoSources = overlay?.hasMarkDecoSources ?? false;

  const overlayRef = useRef(overlay);

  const {
    registry,
    overlayHost: overlays,
    boundaryController,
    nestedRoots,
    toroidal,
  } = props;
  const inheritedInspector = useContext(EditorInspectorContext);
  const inspect = props.inspect ?? inheritedInspector;
  const {
    attributes,
    className,
    decorations,
    domSpec,
    isNestedContentRoot = false,
    nodeSelectionFocus,
    onPasteResult,
    onSemanticClick,
    placeholder,
    readOnly,
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    unknownWidget,
    renderVoid,
    root,
    scrollContainer,
    spellCheck,
    widgets,
  } = props;

  const highlightDecorations =
    typeof decorations === 'function' ? decorations : undefined;

  const hasStaticRenderElement =
    !domSpec?.element &&
    (getRenderElementDomSpecFn(renderElement) !== null ||
      registry?.canProbeRenderElementPurely(renderElement) === true);
  const hasRenderPlaceholder =
    typeof renderPlaceholder === 'function' ||
    (isString(placeholder) && placeholder.length > 0);
  const effectiveRenderPlaceholder =
    typeof renderPlaceholder === 'function' ? renderPlaceholder : undefined;

  const customMarks = registry?.hasReactMarks(editor.kit) ?? false;
  const hasCustomLeafRenderer = Boolean(
    customMarks || renderLeaf || renderText
  );
  const presentationStore = useEditorPresentation();
  if (isNestedContentRoot && presentationStore) {
    bindEditorPresentation(editor, presentationStore);
  }
  useLayoutEffect(() => {
    if (!isNestedContentRoot || !presentationStore || !root) return undefined;
    const unregister = presentationStore.registerNested(editor, root);
    const el = internalEditableRef.current;
    const track = (event: Event) => {
      const { target } = event;
      if (target instanceof Element && target.closest('[data-editor]') === el) {
        presentationStore.markNestedUsed(
          editor,
          !target.closest('button,input,textarea,select,a[href]')
        );
      }
    };
    el?.addEventListener('focusin', track);
    el?.addEventListener('mousedown', track);
    return () => {
      unregister();
      el?.removeEventListener('focusin', track);
      el?.removeEventListener('mousedown', track);
    };
  }, [
    editor,
    isNestedContentRoot,
    presentationStore,
    root,
    internalEditableRef,
  ]);

  const hiddenBoundaryRegistry = useMemo(
    () => createHiddenBoundaryRegistry(),
    []
  );

  const sharedEditableRef = usePlateEditableRef();
  const sharedEditableRefRef = useRef(sharedEditableRef);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const observerRootRef = useRef<HTMLElement | null>(null);
  const observedContainersRef = useRef<Set<Element>>(new Set());
  const containerToKeyRef = useRef<WeakMap<Element, NodeKey>>(new WeakMap());
  const activatedKeysRef = useRef<Set<NodeKey>>(new Set());
  const clearedPendingRef = useRef<Map<NodeKey, HTMLElement>>(new Map());
  const clearedEagerContainersRef = useRef<WeakSet<HTMLElement>>(new WeakSet());
  const mountedPortalContainersRef = useRef<WeakSet<HTMLElement>>(
    new WeakSet()
  );
  const prevActivatedRef =
    useRef<ReadonlyMap<NodeKey, HTMLElement>>(EMPTY_ACTIVATED);
  const propsRef = useRef(props);
  const detachedPagedScrollerRef = useRef<HTMLDivElement | null>(null);

  const subscribeEmptyForPlaceholder = useCallback(
    (onChange: () => void) => {
      if (!hasRenderPlaceholder) return () => {};
      return editor.subscribe((commit) => {
        if (commit.docChanged || commit.sessionSwapped) {
          onChange();
        }
      });
    },
    [editor, hasRenderPlaceholder]
  );
  const getEmptyForPlaceholderSnapshot = () =>
    hasRenderPlaceholder ? isSingleEmptyDefaultBlock(editor, root) : false;
  const isEmptyForPlaceholder = useSyncExternalStore(
    subscribeEmptyForPlaceholder,
    getEmptyForPlaceholderSnapshot,
    getEmptyForPlaceholderSnapshot
  );
  const [isComposingPlaceholder, setIsComposingPlaceholder] = useState(false);
  const mountGenRef = useRef(0);
  const [portalState, setPortalState] = useState<{
    readonly activatedLru: ReadonlyMap<NodeKey, HTMLElement>;
    readonly editor: Editor;
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
    readonly redrawAllGen: number;
    readonly redrawKeyGens: ReadonlyMap<string, number>;
  }>(() => emptyPortalState(editor));
  const portalStateRef = useRef(portalState);

  const latestSyncedHolesRef = useRef<{
    readonly editor: Editor;
    readonly map: Map<NodeKey, WidgetHoleInfo>;
  }>({ editor, map: new Map() });
  const pendingPortalContainersRef = useRef<Set<HTMLElement>>(new Set());
  const committedFastEagerContainersRef = useRef<Set<HTMLElement>>(new Set());
  const lastReadySyncedRef = useRef<{
    editor: Editor | null;
    map: ReadonlyMap<NodeKey, WidgetHoleInfo> | null;
    widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>> | null;
  }>({ editor: null, map: null, widgetMap: null });
  const portalHoleStore = useMemo<PortalHoleStore>(() => {
    const listeners = new Map<NodeKey, Set<() => void>>();
    return {
      getHole: (key, fallback) => {
        const live =
          latestSyncedHolesRef.current.editor === editor
            ? latestSyncedHolesRef.current.map.get(key)
            : undefined;
        return live && live.container === fallback.container ? live : fallback;
      },
      notifyKey: (key) => {
        const set = listeners.get(key);
        if (!set) return false;
        for (const listener of set) listener();
        return true;
      },
      subscribe: (key, listener) => {
        let set = listeners.get(key);
        if (!set) {
          set = new Set();
          listeners.set(key, set);
        }
        const unsub = subscribeSet(set, listener);
        return () => {
          unsub();
          if (set.size === 0) listeners.delete(key);
        };
      },
    };
  }, [editor]);
  const syncPortalReadyAttr = useCallback(
    (
      el: HTMLElement | null,
      holes: ReadonlyMap<NodeKey, WidgetHoleInfo>,
      liveWidgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>
    ) => {
      if (!el) return;
      const pending = pendingPortalContainersRef.current;
      pending.clear();
      const mountedContainers = mountedPortalContainersRef.current;
      const hasUnknownWidget = Boolean(propsRef.current.unknownWidget);
      const hasVoidWidget = Boolean(propsRef.current.renderVoid);
      const hasTableWidget =
        registry &&
        (liveWidgetMap.has('table') || Boolean(propsRef.current.renderElement));
      for (const hole of holes.values()) {
        if (
          hasTableWidget &&
          registry.shouldSkipTableInlineChildHole(editor, hole, root)
        ) {
          continue;
        }
        const { cfg } = classifyHoleWidget(
          editor,
          hole,
          liveWidgetMap,
          hasUnknownWidget,
          hasVoidWidget
        );
        if (
          !isLazyWidget(cfg) &&
          hole.container.isConnected &&
          !mountedContainers.has(hole.container)
        ) {
          pending.add(hole.container);
        }
      }
      setPortalsReadyState(el, pending.size === 0);
    },
    [editor, registry, root]
  );

  const getCurrentHoles = useCallback(
    () =>
      latestSyncedHolesRef.current.editor === editor
        ? latestSyncedHolesRef.current.map
        : portalStateRef.current.editor === editor
          ? portalStateRef.current.map
          : EMPTY_HOLES,
    [editor]
  );
  const activeKit = editor.kit;
  const hasNodeWrappers = useMemo(() => {
    void activeKit;
    void renderTick;
    return registry?.hasAnyNodeWrappers(editor) ?? false;
  }, [activeKit, editor, registry, renderTick]);
  const needsRegistry = Boolean(
    typeof renderElement === 'function' ||
    typeof renderLeaf === 'function' ||
    typeof renderText === 'function' ||
    typeof renderVoid === 'function' ||
    typeof unknownWidget === 'function' ||
    (registry && activeKit.components?.size) ||
    hasNodeWrappers
  );
  const needsRegistryRef = useRef(needsRegistry);

  const portalViewDispatcher = useMemo(
    () =>
      needsRegistry && registry
        ? registry.createPortalViewDispatcher(editor, root)
        : null,
    [editor, registry, needsRegistry, root]
  );

  const hasStaticRegistryComponent =
    !domSpec?.element &&
    registry?.hasPureStaticRegistryComponent(activeKit) === true;
  const widgetMap = useMemo(
    () => compileWidgetMap(activeKit, registry, widgets),
    [activeKit, registry, widgets]
  );
  const widgetMapRef = useRef(widgetMap);
  const onPortalMountChange = useCallback(
    (container: HTMLElement, mounted: boolean) => {
      const el = internalEditableRef.current;
      if (!el) return;
      if (mounted) {
        const pending = pendingPortalContainersRef.current;
        if (pending.size > 0) {
          pending.delete(container);
          if (pending.size > 0) return;
          setPortalsReadyState(el, true);
          lastReadySyncedRef.current = {
            editor,
            map: portalStateRef.current.map,
            widgetMap: widgetMapRef.current,
          };
        } else if (el.getAttribute('data-editor-portals-ready') !== 'true') {
          syncPortalReadyAttr(el, getCurrentHoles(), widgetMapRef.current);
        }
      } else {
        if (!container.isConnected) return;
        syncPortalReadyAttr(el, getCurrentHoles(), widgetMapRef.current);
      }
      if (needsRegistryRef.current) {
        syncPortalMountSelection(
          el,
          editor,
          root,
          pointerDownInEditableRef.current,
          handleRef.current?.syncSelectionToDOM
        );
      }
    },
    [
      editor,
      getCurrentHoles,
      root,
      syncPortalReadyAttr,
      internalEditableRef,
      handleRef,
      pointerDownInEditableRef,
    ]
  );
  const fallbackRenderElementWidget = useMemo(
    () =>
      registry && isValidReactComponent(renderElement)
        ? registry.adaptRegistryComponent(
            renderElement as React.ComponentType<any>,
            true
          )
        : null,
    [registry, renderElement]
  );
  const voidWidget = useMemo(
    () =>
      registry && typeof renderVoid === 'function'
        ? registry.adaptVoidComponent(renderVoid, root)
        : null,
    [registry, renderVoid, root]
  );
  const unknownElementWidget = useMemo(
    () =>
      typeof unknownWidget === 'function'
        ? adaptUnknownWidget(unknownWidget, root)
        : null,
    [unknownWidget, root]
  );

  const prevLeafRenderersRef = useRef<{
    readonly renderElement: ResolvedViewProps['renderElement'];
    readonly renderLeaf: ResolvedViewProps['renderLeaf'];
    readonly renderText: ResolvedViewProps['renderText'];
    readonly renderVoid: ResolvedViewProps['renderVoid'];
  } | null>(null);
  useLayoutEffect(() => {
    const prev = prevLeafRenderersRef.current;
    prevLeafRenderersRef.current = {
      renderElement,
      renderLeaf,
      renderText,
      renderVoid,
    };
    if (!prev) return;
    if (
      !isComposingRef.current &&
      (prev.renderLeaf !== renderLeaf ||
        prev.renderText !== renderText ||
        prev.renderVoid !== renderVoid ||
        (prev.renderElement !== renderElement && hasStaticRenderElement))
    ) {
      handleRef.current?.flush?.();
    }
  }, [
    hasStaticRenderElement,
    handleRef,
    isComposingRef,
    renderElement,
    renderLeaf,
    renderText,
    renderVoid,
  ]);

  const controls = EDITOR_INTERNALS.get(editor);
  const isViewEditor = Boolean(controls?.isView);
  const hasAuthoredPort = Boolean(editor.getPort(AuthoredPolicyPort));
  const isAuthoredPreviewView = Boolean(controls?.getActiveProjectionMode?.());
  const ownDomHostPortRef = useRef<unknown>(null);
  const readOnlySnapshot = () =>
    getEditorIsReadOnly(editor, ownDomHostPortRef.current);
  const editorIsReadOnly = useSyncExternalStore(
    NOOP_SUBSCRIBE,
    readOnlySnapshot,
    readOnlySnapshot
  );
  const effectiveReadOnly = Boolean(
    readOnly ||
    ((editorIsReadOnly || editor.read.view.isViewing()) &&
      !isAuthoredPreviewView)
  );
  const isPreviewOnly = !effectiveReadOnly && isAuthoredPreviewView;
  const effectiveReadOnlyRef = useRef(effectiveReadOnly);
  const isPreviewOnlyRef = useRef(isPreviewOnly);
  useLayoutEffect(
    () =>
      subscribeEditorViewState(editor, () => {
        externalTextRuntime.getReal()?.refreshAll();
        const el = internalEditableRef.current;
        if (
          el &&
          !isViewEditor &&
          !hasAuthoredPort &&
          !propsRef.current.nodeSelectionFocus &&
          editor.kit.injects.length === 0
        ) {
          const nextRo = Boolean(
            propsRef.current.readOnly ||
            getEditorIsReadOnly(editor, ownDomHostPortRef.current) ||
            editor.read.view.isViewing()
          );
          if (nextRo === effectiveReadOnlyRef.current) {
            const nextFocused = Boolean(editor.api?.dom?.isFocused?.());
            el.setAttribute(
              'data-editor-focused',
              nextFocused ? 'true' : 'false'
            );
            if (nextFocused && !nextRo) {
              const active = el.ownerDocument.activeElement;
              if (isFocusedSpacerIn(el, active)) {
                active.removeAttribute('contenteditable');
                el.focus({ preventScroll: true });
              }
            }
            return;
          }
        }
        bumpRender((v) => v + 1);
      }),
    [
      editor,
      externalTextRuntime,
      hasAuthoredPort,
      isViewEditor,
      internalEditableRef,
      bumpRender,
    ]
  );
  const preRenderedHolesRef = useRef<{
    editor: Editor | null;
    holes: Map<NodeKey, WidgetHoleInfo>;
    root: string | undefined;
  }>({ editor: null, holes: new Map(), root: undefined });
  const preservedPageGapsRef = useRef<Map<string, string> | null>(null);
  const preservedActivityHolesRef = useRef<{
    editor: Editor | null;
    holes: Map<NodeKey, WidgetHoleInfo>;
    root: string | undefined;
  }>({ editor: null, holes: new Map(), root: undefined });
  useInsertionEffect(() => {
    overlayRef.current = overlay;
    portalStateRef.current = portalState;
    needsRegistryRef.current = needsRegistry;
    propsRef.current = props;
    widgetMapRef.current = widgetMap;
    sharedEditableRefRef.current = sharedEditableRef;

    compiledDecorationsRef.current = compiledDecorations;
    effectiveReadOnlyRef.current = effectiveReadOnly;
    isPreviewOnlyRef.current = isPreviewOnly;
  });
  useLayoutEffect(() => {
    externalTextRuntime.setReadOnly(effectiveReadOnly || isPreviewOnly);
    (
      globalThis as {
        readonly __EDITOR_REACT_RENDER_PROFILER__?: {
          readonly record?: (e: { readonly kind: string }) => void;
        };
      }
    ).__EDITOR_REACT_RENDER_PROFILER__?.record?.({ kind: 'editable' });
  });

  const buildInitialDomSpec = (): DOMSpec | undefined => {
    if (
      !domSpec &&
      !hasCustomLeafRenderer &&
      !hasMarkDecoSources &&
      !hasStaticRenderElement &&
      !hasStaticRegistryComponent
    ) {
      return undefined;
    }
    const baseDeco = domSpec?.decorateTextLeaf;
    const runtimeDeco = overlays?.createPlateRuntimeDecorateTextLeaf(
      editor,
      root
    );
    const composed = composePlateDomSpec(
      editor,
      hasStaticRenderElement || hasStaticRegistryComponent,
      hasCustomLeafRenderer,
      () => props
    );
    const decorateFn: DOMSpec['decorateTextLeaf'] = hasMarkDecoSources
      ? (leaf, path) =>
          mergeDecorateTextLeaf(
            compiledDecorations.markSpansByLeafPath.get(path.join(',')),
            baseDeco,
            runtimeDeco,
            leaf,
            path
          )
      : baseDeco;
    return decorateFn
      ? { ...composed, decorateTextLeaf: decorateFn }
      : composed;
  };

  const isClientMount = useSyncExternalStore(
    NOOP_SUBSCRIBE,
    RETURN_TRUE,
    RETURN_FALSE
  );
  const makeFrozen = () => {
    const hydrationKeys = isClientMount
      ? undefined
      : new Map<string, NodeKey>();
    return {
      editor,
      hydrationKeys,
      markup: renderInitialEditableHtml(
        editor,
        root,
        effectiveVirtualize,
        buildInitialDomSpec(),
        widgetMap,
        hydrationKeys,
        props,
        effectiveReadOnly,
        compiledDecorations.decoratedBlockIndices,
        hasRenderPlaceholder
      ),
      root,
      virtualize: effectiveVirtualize,
    };
  };
  const [frozenMarkup, setFrozenMarkup] = useState(makeFrozen);
  if (
    frozenMarkup.editor !== editor ||
    frozenMarkup.root !== root ||
    frozenMarkup.virtualize !== effectiveVirtualize
  ) {
    setFrozenMarkup(makeFrozen());
  }

  const activateLazyKey = useCallback(
    (key: NodeKey, container: HTMLElement) => {
      observerRef.current?.unobserve?.(container);
      observedContainersRef.current.delete(container);
      // Clear static fallback HTML outside React state updater so concurrent/StrictMode renders stay pure
      if (
        !activatedKeysRef.current.has(key) &&
        !mountedPortalContainersRef.current.has(container) &&
        container.childNodes.length > 0
      ) {
        container.textContent = '';
        clearedPendingRef.current.set(key, container);
      }
      activatedKeysRef.current.add(key);
      setPortalState((prevState) => {
        const cap = Math.max(1, propsRef.current.maxActivePortals ?? 128);
        const prev = prevState.activatedLru;
        if (prev.get(key) === container) {
          let lastKey: NodeKey | undefined;
          for (const k of prev.keys()) lastKey = k;
          if (lastKey === key) return prevState;
        }
        const next = new Map(prev);
        next.delete(key);
        next.set(key, container);
        while (next.size > cap) {
          const oldest = next.keys().next().value;
          if (oldest === undefined || oldest === key) break;
          next.delete(oldest);
        }
        return { ...prevState, activatedLru: next };
      });
    },
    []
  );

  // Restore sanitized renderStatic fallback HTML whenever a lazy portal is evicted from the LRU (or batch-evicted before commit)
  useLayoutEffect(() => {
    const prev = prevActivatedRef.current;
    const cur = portalState.activatedLru;
    const clearedPending = clearedPendingRef.current;
    activatedKeysRef.current = new Set(cur.keys());

    for (const src of prev !== cur
      ? [prev, clearedPending]
      : [clearedPending]) {
      for (const [evictedKey, prevContainer] of src) {
        if (cur.has(evictedKey)) continue;
        const hole =
          (latestSyncedHolesRef.current.editor === editor
            ? latestSyncedHolesRef.current.map.get(evictedKey)
            : undefined) ?? portalState.map.get(evictedKey);
        if (!hole || hole.container !== prevContainer) continue;
        if (mountedPortalContainersRef.current.has(hole.container)) continue;
        const cfg = widgetMap.get(hole.node.type);
        if (cfg) {
          restoreStaticHole(
            hole,
            cfg,
            evictedKey,
            containerToKeyRef.current,
            observedContainersRef.current,
            observerRef.current,
            mountedPortalContainersRef.current
          );
        }
      }
    }
    clearedPending.clear();
    prevActivatedRef.current = cur;
  }, [editor, portalState.activatedLru, portalState.map, widgetMap]);

  const createLazyObserver = useCallback(
    (ioRoot: HTMLElement | null): IntersectionObserver | null => {
      const IOCtor = (
        globalThis as { IntersectionObserver?: typeof IntersectionObserver }
      ).IntersectionObserver;
      if (typeof IOCtor !== 'function') return null;
      return new IOCtor(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const key = containerToKeyRef.current.get(entry.target);
            if (key !== undefined) {
              activateLazyKey(key, entry.target as HTMLElement);
            }
          }
        },
        { root: ioRoot, rootMargin: '200px 0px' }
      );
    },
    [activateLazyKey]
  );

  // React 19 ref callback with cleanup: mounts synchronously on commit (zero blank frame)
  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      internalEditableRef.current = el;
      setMountedEditable(el);
      const isMainRootView = root === undefined || root === 'main';
      const sharedRef = sharedEditableRefRef.current;
      if (sharedRef && isMainRootView) sharedRef.current = el;
      assignRef(propsRef.current.editableRef, el);
      if (!el) return undefined;
      // SSR tokens are local to this render. Only the client session owns live keys.
      const { hydrationKeys } = frozenMarkup;
      const previousView = preservedActivityHolesRef.current;
      if (
        !hydrationKeys &&
        !registry &&
        previousView.editor &&
        (previousView.editor !== editor || previousView.root !== root)
      ) {
        el.replaceChildren();
      }
      if (hydrationKeys?.size) {
        for (const host of el.querySelectorAll('[data-editor-node-key]')) {
          const key = hydrationKeys.get(
            host.getAttribute('data-editor-node-key') ?? ''
          );
          if (key !== undefined) host.setAttribute('data-editor-node-key', key);
        }
        hydrationKeys.clear();
      }
      mountGenRef.current += 1;
      const mountGen = mountGenRef.current;

      let cachedLiveKit: CompiledKit | null = null;
      let cachedLiveWidgets: PlateViewProps['widgets'];
      let cachedLiveMap: ReadonlyMap<
        string,
        BoundWidgetConfig<any>
      > = new Map();
      let cachedLiveTypes: ReadonlySet<string> | undefined;
      let cachedHasLiveNodeWrappers = false;

      const getLiveWidgetMap = () => {
        const curWidgets = propsRef.current.widgets;
        if (cachedLiveKit === editor.kit && cachedLiveWidgets === curWidgets) {
          return cachedLiveMap;
        }
        cachedLiveKit = editor.kit;
        cachedLiveWidgets = curWidgets;
        cachedLiveMap = compileWidgetMap(cachedLiveKit, registry, curWidgets);
        cachedLiveTypes =
          cachedLiveMap.size > 0 ? new Set(cachedLiveMap.keys()) : undefined;
        cachedHasLiveNodeWrappers =
          registry?.hasAnyNodeWrappers(editor) ?? false;
        return cachedLiveMap;
      };

      const initialIoRoot = propsRef.current.scrollContainer ?? null;
      let io: IntersectionObserver | null = null;
      const ensureLazyWidgetObserver = (): IntersectionObserver | null => {
        if (!observerRef.current) {
          io = createLazyObserver(observerRootRef.current ?? initialIoRoot);
          observerRef.current = io;
        }
        return observerRef.current;
      };
      observerRef.current = null;
      observerRootRef.current = initialIoRoot;

      const unobserveEl = (c: Element) => {
        observerRef.current?.unobserve?.(c);
        observedContainersRef.current.delete(c);
        containerToKeyRef.current.delete(c);
      };
      const clearObservedContainers = () => {
        for (const c of observedContainersRef.current) unobserveEl(c);
      };

      const adoptPreRenderedHole = (hole: WidgetHoleInfo): WidgetHoleInfo => {
        const tryAdopt = (bucket: {
          editor: Editor | null;
          holes: Map<NodeKey, WidgetHoleInfo>;
          root: string | undefined;
        }): boolean => {
          if (
            bucket.holes.size === 0 ||
            bucket.editor !== editor ||
            bucket.root !== root
          ) {
            return false;
          }
          const saved = bucket.holes.get(hole.key);
          if (!saved) return false;
          bucket.holes.delete(hole.key);
          if (saved.container !== hole.container && hole.container.parentNode) {
            hole.container.replaceWith(saved.container);
            (hole as { container: HTMLElement }).container = saved.container;
          }
          clearedEagerContainersRef.current.add(saved.container);
          return true;
        };
        if (!tryAdopt(preservedActivityHolesRef.current)) {
          tryAdopt(preRenderedHolesRef.current);
        }
        return hole;
      };

      const syncedHostSig = new WeakMap<HTMLElement, string>();
      const syncWidgetHostAttrs = (hole: WidgetHoleInfo, isUpdate = false) => {
        const hostEl = hole.container.parentElement;
        if (!hostEl) return;
        const isRegistry = needsRegistryRef.current;
        const hostReadOnly = effectiveReadOnlyRef.current;
        const sig = `${hole.node.type}:${String(hole.key)}:${hostReadOnly ? 1 : 0}`;
        if (!isRegistry && syncedHostSig.get(hostEl) === sig) return;
        if (!isRegistry && !isUpdate) {
          // Initial batch HTML already includes the widget identity and void flag.
          if (editor.kit.schema.isInline(hole.node.type)) {
            hostEl.setAttribute('data-editor-inline', 'true');
          } else if (
            !hostReadOnly &&
            editor.kit.schema.isVoid(hole.node.type)
          ) {
            hostEl.setAttribute('draggable', 'true');
          }
        } else {
          if (!hostEl.hasAttribute('data-widget-key')) return;
          syncWidgetHostElementAttr(
            hole,
            editor,
            isRegistry ? registry?.syncRegistryHost : undefined,
            hostReadOnly
          );
        }
        if (!isRegistry) syncedHostSig.set(hostEl, sig);
      };

      let detachInteract: (() => void) | null = null;
      const onInteract = (ev: Event) => {
        const w = (ev.target as HTMLElement | null)?.closest?.(
          '[data-widget-key]'
        ) as HTMLElement | null;
        const rawKey = w?.getAttribute('data-widget-key');
        const type = w?.getAttribute('data-node-type');
        const portal =
          rawKey && type && isLazyWidget(getLiveWidgetMap().get(type))
            ? (w?.querySelector?.(
                '[data-widget-portal="true"]'
              ) as HTMLElement | null)
            : null;
        if (portal && rawKey) {
          activateLazyKey(rawKey, portal);
        }
      };
      const ensureInteractAttached = () => {
        if (!detachInteract) {
          detachInteract = attachInteract(el, onInteract);
        }
      };

      const handledHoles = new WeakSet<WidgetHoleInfo>();
      let dirtyStructural = false;
      const dirtyUpdatedHoles: WidgetHoleInfo[] = [];
      const handleHole = (rawHole: WidgetHoleInfo, isUpdate = false) => {
        const hole = adoptPreRenderedHole(rawHole);
        syncWidgetHostAttrs(hole, isUpdate);
        handledHoles.add(hole);
        const cfg = getLiveWidgetMap().get(hole.node.type);
        if (!isLazyWidget(cfg)) {
          if (
            hole.node.type === 'table' &&
            hole.contentDOM &&
            hole.node.children.length > 0 &&
            (mountedPortalContainersRef.current.has(hole.container) ||
              (HIDDEN_BOUNDARY_DETACH_COUNTS.get(hole.contentDOM) ?? 0) > 0)
          ) {
            registry?.detachHiddenTableWrapper(hole.contentDOM);
          }
          if (
            !isUpdate &&
            !clearedEagerContainersRef.current.has(hole.container) &&
            !mountedPortalContainersRef.current.has(hole.container) &&
            hole.container.childNodes.length > 0 &&
            !(hole.contentDOM && hole.container.contains(hole.contentDOM))
          ) {
            if (hole.container.getAttribute('data-widget-static') === 'true') {
              hole.container.textContent = '';
              hole.container.removeAttribute('data-widget-static');
            } else {
              for (const child of Array.from(hole.container.childNodes)) {
                if (isStaticSsrFallbackNode(child)) {
                  child.remove();
                }
              }
            }
          }
          clearedEagerContainersRef.current.add(hole.container);
          return;
        }
        ensureInteractAttached();
        const activeIo = ensureLazyWidgetObserver();
        if (!activeIo) {
          activateLazyKey(hole.key, hole.container);
        } else {
          containerToKeyRef.current.set(hole.container, hole.key);
          observedContainersRef.current.add(hole.container);
          activeIo.observe(hole.container);
        }
      };

      const hasLivePlaceholderUi = () =>
        Boolean(
          propsRef.current.renderPlaceholder ||
          (isString(propsRef.current.placeholder) &&
            propsRef.current.placeholder.length > 0)
        );

      let prevEmptyForPlaceholder = isSingleEmptyDefaultBlock(editor, root);
      let pendingPlaceholderFlush = false;

      const onDecoCompositionStart = () => {
        isComposingRef.current = true;
        if (editor.kit.injects.length) {
          queueMicrotask(() => {
            notifyRootFocusListeners(editor);
            syncNativeInjectNodePropsRef.current?.(true);
          });
        }
        setEditorViewComposing(editor, true);
        if (hasLivePlaceholderUi()) {
          setIsComposingPlaceholder(true);
        }
      };
      const onDecoCompositionEnd = () => {
        isComposingRef.current = false;
        if (editor.kit.injects.length) {
          queueMicrotask(() => notifyRootFocusListeners(editor));
        }
        setEditorViewComposing(editor, false);
        if (hasLivePlaceholderUi()) {
          setIsComposingPlaceholder(false);
        }
        const flushSoon = () => {
          queueMicrotask(() => {
            if (
              !isComposingRef.current &&
              hostState.handle &&
              handleRef.current === hostState.handle
            ) {
              hostState.handle.flush();
              syncNativeInjectNodePropsRef.current?.(true);
            }
          });
        };
        if (pendingPlaceholderFlush) {
          pendingPlaceholderFlush = false;
          flushSoon();
        }
        if (isPreviewOnlyRef.current) flushSoon();
        overlayRef.current?.onCompositionEnd(hostState);
      };

      const insertIntoEmptyOrVoidOnlyDoc = (
        text: string,
        origin: string
      ): void => {
        if (!text) return;
        editor.tx(
          (tx) => {
            tx.text.insert(text, { root: normViewRoot });
            if (tx.children(normViewRoot).length === 0) {
              tx.insertNodes(
                [],
                0,
                [{ children: [{ text }], type: 'paragraph' }],
                normViewRoot
              );
              const pt: Point = { offset: text.length, path: [0, 0] };
              tx.setSelection({
                anchor: pt,
                focus: pt,
                kind: 'text',
                ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
              });
            }
          },
          { origin }
        );
      };

      const cleanups: Array<() => void> = [];
      const onCleanup = (fn: () => void) => {
        cleanups.push(fn);
      };
      const addListener = (
        target: EventTarget,
        type: string,
        fn: EventListener,
        capture = false
      ) => {
        target.addEventListener(type, fn, capture);
        onCleanup(() => target.removeEventListener(type, fn, capture));
      };

      const canHandleEmptyDocEvent = (rawEv: Event): boolean =>
        !rawEv.defaultPrevented &&
        !effectiveReadOnlyRef.current &&
        !isPreviewOnlyRef.current &&
        isEventOwnedByEditable(el, rawEv.target) &&
        !getEventTargetElement(rawEv.target)?.closest(
          '[data-foreign-surface], [role="application"]'
        ) &&
        editor.read
          .children(root)
          .every(
            (b) =>
              (isElementNode(b) && editor.kit.schema.isVoid(b.type)) ||
              isStruckAuthoredNode(b)
          );

      const onEmptyDocBeforeInput = (rawEv: Event) => {
        const ie = rawEv as InputEvent;
        if (
          isComposingRef.current ||
          ie.inputType !== 'insertText' ||
          !isString(ie.data) ||
          !ie.data ||
          !canHandleEmptyDocEvent(rawEv)
        ) {
          return;
        }
        // native-override: route text insertion into empty or void-only document through model transaction
        ie.preventDefault();
        ie.stopImmediatePropagation();
        insertIntoEmptyOrVoidOnlyDoc(ie.data, 'input:insertText');
      };

      const onEmptyDocPaste = (rawEv: Event) => {
        const ce = rawEv as ClipboardEvent;
        const plain = ce.clipboardData?.getData('text/plain') ?? '';
        if (
          !plain ||
          (ce.clipboardData?.getData('text/html') ?? '').includes(
            'data-editor-fragment='
          ) ||
          !canHandleEmptyDocEvent(rawEv)
        ) {
          return;
        }
        // native-override: route plain-text paste into empty or void-only document through model transaction
        ce.preventDefault();
        insertIntoEmptyOrVoidOnlyDoc(plain, 'clipboard:paste');
      };

      const viewRootKey = root ?? 'main';
      const normViewRoot = normalizeRoot(root);

      let suppressProjectedSelChange = false;
      const setSuppressProjectedSelChange = (next: boolean) => {
        suppressProjectedSelChange = next;
      };
      let contractDisposed = false;
      const hostState: import('../view-stages/view-overlays').ViewOverlaysHostState =
        {
          hadOwnFocus: el.ownerDocument.activeElement === el,
          handle: null,
        };
      let unmountedCtrlGetter: () =>
        | import('../view-stages/unmounted-boundary-runtime').UnmountedBoundaryController
        | null = () => null;
      const getNsf = () =>
        resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus);
      const isTargetWithinThisEditable = (
        target: EventTarget | null
      ): boolean => {
        const targetEl = getEventTargetElement(target);
        if (!targetEl) return false;
        if (targetEl === el || isTargetInEl(getNsf(), targetEl)) return true;
        if (
          isFormControlTag(targetEl) ||
          !isOwnEditableActive(el, targetEl) ||
          isInsideNonEditableDescendant(el, targetEl) ||
          keepsSelectionVisibleTarget(targetEl)
        ) {
          return false;
        }
        const control = targetEl.closest(
          'button, input, textarea, select, [role="button"], [role="option"], [data-editor-ai-menu-host]'
        );
        return !control || control === el || !el.contains(control);
      };

      const baseCtx = {
        clearNativeSelectionInEditable: () =>
          clearRootSelection(el, setSuppressProjectedSelChange),
        compiledDecorationsRef,
        editor,
        effectiveReadOnlyRef,
        el,
        externalTextRuntime,
        getContractDisposed: () => contractDisposed,
        getSuppressProjectedSelChange: () => suppressProjectedSelChange,
        hiddenBoundaryRegistry,
        isComposingRef,
        isPreviewOnlyRef,
        normViewRoot,
        root,
        setSuppressProjectedSelChange,
        viewRootKey,
      };

      const overlaysHost = overlayRef.current?.mount({
        ...baseCtx,
        hostState,
        propsRef,
        getUnmountedCtrl: () => unmountedCtrlGetter(),
        isTargetWithinThisEditable,
        setPortalState,
        addListener,
        onCleanup,
      });
      addListener(el, 'compositionstart', onDecoCompositionStart, true);
      onCleanup(() => {
        if (isComposingRef.current) {
          isComposingRef.current = false;
          setEditorViewComposing(editor, false);
        }
      });
      // Content callbacks can cancel in capture before the empty-root fallback.
      addListener(el, 'beforeinput', onEmptyDocBeforeInput);
      addListener(el, 'paste', onEmptyDocPaste);

      let cachedRuntimeDecoLeaf: DOMSpec['decorateTextLeaf'] | null | undefined;
      const getRuntimeDecorateTextLeaf = () => {
        if (cachedRuntimeDecoLeaf !== undefined) return cachedRuntimeDecoLeaf;
        cachedRuntimeDecoLeaf =
          overlays?.createPlateRuntimeDecorateTextLeaf(editor, root) ?? null;
        return cachedRuntimeDecoLeaf;
      };
      const hasAnyDecoProp = propsRef.current.decorations !== undefined;
      const combinedDecorateTextLeaf: NonNullable<
        DOMSpec['decorateTextLeaf']
      > = (leaf, path) =>
        externalTextRuntime.hasEntryAtLeafPath(path)
          ? []
          : mergeDecorateTextLeaf(
              compiledDecorationsRef.current.markSpansByLeafPath.get(
                path.join(',')
              ),
              propsRef.current.domSpec?.decorateTextLeaf,
              getRuntimeDecorateTextLeaf(),
              leaf,
              path
            );
      const liveDomSpecBase = composePlateDomSpec(
        editor,
        hasStaticRenderElement || hasStaticRegistryComponent,
        hasCustomLeafRenderer,
        () => propsRef.current
      );
      // Lazy getter keeps reconciler fast-lane active when no mark spans or
      // custom leaf decorators are active, while allowing dynamic inactive
      // selection spans to paint on demand without remounting.
      Object.defineProperty(liveDomSpecBase, 'decorateTextLeaf', {
        configurable: true,
        enumerable: true,
        get: () => {
          const transient = viewRangeDecorations.get(editor);
          if (transient) {
            return (leaf: TextNode, path: Path) => [
              ...combinedDecorateTextLeaf(leaf, path),
              ...transient(leaf, path),
            ];
          }
          if (
            hasAnyDecoProp ||
            hasRuntimeDecorators ||
            compiledDecorationsRef.current.markSpansByLeafPath.size > 0 ||
            Boolean(propsRef.current.domSpec?.decorateTextLeaf) ||
            Boolean(getRuntimeDecorateTextLeaf())
          ) {
            return combinedDecorateTextLeaf;
          }
          return undefined;
        },
      });
      const liveDomSpec: DOMSpec | undefined = liveDomSpecBase;

      const foreignSurfaces = createForeignSurfaceRegistry();
      onCleanup(externalTextRuntime.attach(el, foreignSurfaces));
      externalTextRuntime.setReadOnly(effectiveReadOnlyRef.current);
      externalTextRuntime.setRuntimeDecorationReader(
        (leaf, path) =>
          overlays?.createExternalRuntimeDecorationReader(editor, root)?.(
            leaf,
            path
          ) ?? []
      );
      externalTextRuntime.setDecorations(
        compiledDecorationsRef.current.externalDecorationsByLeafPath
      );

      const isScrollableOverflow = (ov: string | undefined): boolean =>
        ov === 'auto' || ov === 'scroll' || ov === 'overlay';
      let resolvedScrollContainer = propsRef.current.scrollContainer;
      if (resolvedScrollContainer === undefined) {
        if (effectiveVirtualize) {
          const getStyle = el.ownerDocument.defaultView?.getComputedStyle;
          let nearest: HTMLElement | undefined;
          if (getStyle) {
            for (
              let cur = el.parentElement;
              cur &&
              cur !== el.ownerDocument.body &&
              cur !== el.ownerDocument.documentElement;
              cur = cur.parentElement
            ) {
              if (isScrollableOverflow(getStyle(cur).overflowY)) {
                nearest = cur;
                break;
              }
            }
          }
          resolvedScrollContainer =
            isScrollableOverflow(getStyle?.(el)?.overflowY) &&
            (el.scrollHeight > el.clientHeight || !nearest)
              ? el
              : nearest;
        } else if (isScrollableOverflow(el.style.overflowY)) {
          resolvedScrollContainer = el;
        }
      }
      hostState.resolvedScrollContainer = resolvedScrollContainer;

      if (
        preservedActivityHolesRef.current.editor === editor &&
        preservedActivityHolesRef.current.root === root &&
        reviveEditorView(editor)
      ) {
        const editorRo = getEditorIsReadOnly(editor, ownDomHostPortRef.current);
        effectiveReadOnlyRef.current = Boolean(
          propsRef.current.readOnly ||
          ((editorRo || editor.read.view.isViewing()) &&
            !isPreviewOnlyRef.current)
        );
        bumpRender((v) => v + 1);
      }

      if (isPagedVirtualized) {
        detachedPagedScrollerRef.current ??=
          el.ownerDocument.createElement('div');
      }

      const hasCustomRenderingState = () =>
        needsRegistryRef.current ||
        Boolean(propsRef.current.unknownWidget) ||
        Boolean(propsRef.current.renderVoid) ||
        hasLivePlaceholderUi() ||
        compiledDecorationsRef.current.hasAny;
      const getLivePredOpts = (
        includePlaceholder = true,
        wrapNode = cachedHasLiveNodeWrappers
      ) =>
        widgetOptions(
          propsRef.current,
          compiledDecorationsRef.current.decoratedBlockIndices,
          includePlaceholder && hasLivePlaceholderUi(),
          wrapNode
        );

      const isFastWidgetMode = () =>
        !hasCustomRenderingState() && !propsRef.current.domSpec?.element;

      const livePreds = buildSharedWidgetHookPreds(
        editor,
        root,
        getLiveWidgetMap,
        () => getLivePredOpts(true, true),
        isFastWidgetMode
      );

      const mountedHandle = mountEditor(el, editor, {
        ...propsRef.current,
        toroidal,
        adopt: true,
        nestedRoots:
          nestedRoots &&
          ((ctx) =>
            nestedRoots({
              ...ctx,
              hadOwnFocus: () => hostState.hadOwnFocus,
              isTargetWithinThisEditable,
              nested: isNestedContentRoot,
              pointerDownInEditableRef,
              setSuppressProjectedSelChange,
            })),
        inspect,
        decorations:
          typeof propsRef.current.decorations === 'function'
            ? propsRef.current.decorations
            : undefined,
        domSpec: liveDomSpec,
        foreignSurfaces,
        ...(isPagedVirtualized
          ? {
              overscan: 0,
              slotScrollContainer:
                detachedPagedScrollerRef.current ?? undefined,
              viewportHeightPx: 1,
            }
          : {}),
        placeholder: hasLivePlaceholderUi()
          ? undefined
          : propsRef.current.placeholder,
        readOnly: effectiveReadOnlyRef.current,
        root,
        get scrollContainer() {
          return propsRef.current.scrollContainer ?? resolvedScrollContainer;
        },
        virtualize: effectiveVirtualize,
        widgetHooks: {
          ...livePreds,
          hasWidgets: () =>
            getLiveWidgetMap().size > 0 ||
            Boolean(registry && editor.kit.components?.size) ||
            hasDynamicWidgetPreds(editor, getLivePredOpts(true)),
          onHoleAdded: (hole) => {
            dirtyStructural = true;
            handleHole(hole, false);
          },
          onHoleRemoved: (key) => {
            dirtyStructural = true;
            activatedKeysRef.current.delete(key);
            clearedPendingRef.current.delete(key);
            preRenderedHolesRef.current.holes.delete(key);
            setPortalState((prev) => {
              const c =
                prev.activatedLru.get(key) ?? prev.map.get(key)?.container;
              if (c) unobserveEl(c);
              if (!prev.activatedLru.has(key)) return prev;
              const next = new Map(prev.activatedLru);
              next.delete(key);
              return { ...prev, activatedLru: next };
            });
          },
          isCleanTextOnlyWidget: (nodeEl) => {
            if (hasCustomRenderingState()) return false;
            const cfg = getLiveWidgetMap().get(nodeEl.type);
            return Boolean(cfg && !isLazyWidget(cfg));
          },
          onHoleUpdated: (hole) => {
            if (
              !dirtyStructural &&
              latestSyncedHolesRef.current.editor === editor &&
              isCleanContentWidgetStable(
                latestSyncedHolesRef.current.map.get(hole.key),
                hole,
                getLiveWidgetMap(),
                hasCustomRenderingState()
              )
            ) {
              return;
            }
            handleHole(hole, true);
            dirtyUpdatedHoles.push(hole);
          },
          onSyncHoles: (nextHoles) => {
            const hasPrevSynced =
              latestSyncedHolesRef.current.editor === editor;
            const prevMap = hasPrevSynced
              ? latestSyncedHolesRef.current.map
              : EMPTY_HOLES;
            const mountedContainers = mountedPortalContainersRef.current;
            const canCheckFast =
              !dirtyStructural &&
              hasPrevSynced &&
              prevMap.size === nextHoles.size &&
              portalStateRef.current.editor === editor &&
              portalStateRef.current.map.size === nextHoles.size &&
              !propsRef.current.unknownWidget &&
              !hasLivePlaceholderUi() &&
              !compiledDecorationsRef.current.hasAny;
            if (canCheckFast && dirtyUpdatedHoles.length === 0) {
              return;
            }
            const liveWidgetMap = getLiveWidgetMap();
            const hasCustomRendering = hasCustomRenderingState();
            if (canCheckFast) {
              const allFast = dirtyUpdatedHoles.every((v) => {
                const p = prevMap.get(v.key);
                return (
                  nextHoles.get(v.key) === v &&
                  p &&
                  p.container === v.container &&
                  p.node.type === v.node.type &&
                  mountedContainers.has(v.container)
                );
              });
              if (allFast) {
                const liveMap = latestSyncedHolesRef.current.map;
                let needsPortalStateSync = false;
                for (const v of dirtyUpdatedHoles.splice(0)) {
                  if (
                    isCleanContentWidgetStable(
                      liveMap.get(v.key),
                      v,
                      liveWidgetMap,
                      hasCustomRendering
                    )
                  ) {
                    continue;
                  }
                  liveMap.set(v.key, v);
                  if (!portalHoleStore.notifyKey(v.key)) {
                    needsPortalStateSync = true;
                  }
                }
                if (needsPortalStateSync) {
                  const nextSnapshot = new Map(liveMap);
                  setPortalState((prevState) => ({
                    ...prevState,
                    editor,
                    map: nextSnapshot,
                  }));
                }
                return;
              }
            }
            dirtyStructural = false;
            dirtyUpdatedHoles.length = 0;
            const merged = new Map<NodeKey, WidgetHoleInfo>();
            let changed = !hasPrevSynced || prevMap.size !== nextHoles.size;
            for (const [k, v] of nextHoles) {
              const p = prevMap.get(k);
              if (
                p &&
                (sameHole(p, v) ||
                  isCleanContentWidgetStable(
                    p,
                    v,
                    liveWidgetMap,
                    hasCustomRendering
                  ))
              ) {
                merged.set(k, p);
              } else {
                changed = true;
                if (!handledHoles.has(v)) {
                  adoptPreRenderedHole(v);
                  syncWidgetHostAttrs(v, false);
                  handledHoles.add(v);
                }
                merged.set(k, v);
              }
            }
            if (!changed) return;
            latestSyncedHolesRef.current = {
              editor,
              map: new Map(merged),
            };
            syncPortalReadyAttr(
              el,
              latestSyncedHolesRef.current.map,
              liveWidgetMap
            );
            setPortalState((prevState) => ({
              ...prevState,
              editor,
              map: merged,
            }));
          },
          renderWidgetStatic: (node, childrenHtml) =>
            renderStaticWidget(getLiveWidgetMap(), node, childrenHtml),
          widgetTypes: () => {
            getLiveWidgetMap();
            return isFastWidgetMode() ||
              !hasDynamicWidgetPreds(editor, getLivePredOpts(false))
              ? cachedLiveTypes
              : undefined;
          },
        },
      });
      hostState.handle = mountedHandle;
      if (
        latestSyncedHolesRef.current.editor !== editor ||
        latestSyncedHolesRef.current.map.size === 0
      ) {
        syncPortalReadyAttr(
          el,
          latestSyncedHolesRef.current.editor === editor
            ? latestSyncedHolesRef.current.map
            : EMPTY_HOLES,
          getLiveWidgetMap()
        );
      }
      if (preservedPageGapsRef.current) {
        const gaps = preservedPageGapsRef.current;
        preservedPageGapsRef.current = null;
        overlays?.restorePageGaps(el, gaps);
      }
      for (const bucket of [
        preRenderedHolesRef.current,
        preservedActivityHolesRef.current,
      ]) {
        if (bucket.editor === editor && bucket.root === root) {
          bucket.holes.clear();
        }
      }
      // Register compositionend in bubble phase after mountEditor so dom/input.ts commits composition first
      addListener(el, 'compositionend', onDecoCompositionEnd);

      const activateLazyWidgetsAtSelection = () => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text' || sel.root !== root) return;
        const liveMap = getLiveWidgetMap();
        const holes =
          liveMap.size > 0 ? mountedHandle.getActiveHoles?.() : undefined;
        if (!holes || holes.size === 0) return;
        const checkPath = (p: readonly number[]) => {
          for (let len = 1; len <= p.length; len += 1) {
            const node = editor.read.node(p.slice(0, len), root);
            if (
              !node ||
              !isElementNode(node) ||
              !isLazyWidget(liveMap.get(node.type))
            ) {
              continue;
            }
            const key = editor.read.key(node, root);
            if (key === null) continue;
            const hole = holes.get(key);
            if (hole) activateLazyKey(key, hole.container);
          }
        };
        checkPath(sel.anchor.path);
        if (sel.focus !== sel.anchor) checkPath(sel.focus.path);
      };

      const shouldActivateUnmounted = (): boolean =>
        effectiveVirtualize ||
        isPagedVirtualized ||
        propsRef.current.viewport !== undefined ||
        hiddenBoundaryRegistry.entries.size > 0 ||
        typeof propsRef.current.renderElement === 'function';

      let boundaryRuntime: ReturnType<typeof unmountedCtrlGetter> = null;
      const ensureBoundary = () => {
        if (!boundaryRuntime && !contractDisposed && boundaryController) {
          boundaryRuntime = boundaryController({
            ...baseCtx,
            getLiveWidgetMap,
            handle: mountedHandle,
            isPagedVirtualized,
            pagedWidgetPinsRef,
            paginationBridgeRef,
            propsRef,
            resolvedScrollContainer,
          });
        }
      };
      unmountedCtrlGetter = () => boundaryRuntime;

      if (shouldActivateUnmounted()) {
        ensureBoundary();
      }
      onCleanup(
        // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- React 19 ref callback runs onCleanup array on unmount
        hiddenBoundaryRegistry.subscribe(() => {
          if (
            !unmountedCtrlGetter() &&
            hiddenBoundaryRegistry.entries.size > 0
          ) {
            ensureBoundary();
          }
        })
      );
      activateLazyWidgetsAtSelection();
      externalTextRuntime.setHandle(mountedHandle);

      const interactions = propsRef.current.interactions?.({
        editor,
        el,
        root,
        mountedHandle,
        hostState,
        propsRef,
        activateLazyWidgetsAtSelection,
        onCleanup,
        addListener,
        isTargetWithinThisEditable,
        getNsf,
        overlaysHost,
        syncNativeInjectNodePropsRef,
        ownDomHostPortRef,
        hasExtendedReveal: () =>
          Boolean(
            externalTextRuntime.getReal() ||
            hiddenBoundaryRegistry.entries.size ||
            propsRef.current.viewport ||
            overlayRef.current?.isPagedVirtualizedRef.current
          ),
      });
      if (!interactions) {
        ownDomHostPortRef.current = editor.getPort(DOMHostPort);
      }
      onCleanup(
        editor.subscribeCommit((commit) => {
          externalTextRuntime.getReal()?.commit(commit);
          interactions?.onCommit(commit);
          if (commit.sessionSwapped) {
            clearObservedContainers();
            clearedPendingRef.current.clear();
            unmountedCtrlGetter()?.resetOmittedChildren();
          }
          if (commit.kitChanged) bumpRender((v) => v + 1);
          const docOrSwap = commit.docChanged || commit.sessionSwapped;
          if (hasLivePlaceholderUi() && docOrSwap) {
            const nextEmpty = isSingleEmptyDefaultBlock(editor, root);
            if (nextEmpty !== prevEmptyForPlaceholder) {
              prevEmptyForPlaceholder = nextEmpty;
              if (isComposingRef.current) pendingPlaceholderFlush = true;
              else if (handleRef.current === mountedHandle) {
                mountedHandle.flush();
                syncNativeInjectNodePropsRef.current?.(true);
              }
            }
          }
          if (docOrSwap) overlayRef.current?.refreshDocument();
          if (commit.selectionChanged || docOrSwap || commit.kitChanged) {
            activateLazyWidgetsAtSelection();

            const curUnmounted = unmountedCtrlGetter();
            if (curUnmounted) curUnmounted.handleCommit(commit);
            else if (shouldActivateUnmounted()) ensureBoundary();
          }
        })
      );

      registry?.subscribeWrappers(editor, onCleanup, () => {
        if (handleRef.current !== mountedHandle) return;
        if (isComposingRef.current) {
          pendingPlaceholderFlush = true;
          return;
        }
        mountedHandle.flush();
        syncNativeInjectNodePropsRef.current?.(true);
      });
      overlaysHost?.attachDrop();

      handleRef.current = mountedHandle;
      propsRef.current.onMounted?.(mountedHandle);

      return () => {
        preservedPageGapsRef.current = overlays?.snapshotPageGaps(el) ?? null;
        contractDisposed = true;
        for (const fn of cleanups) fn();
        boundaryRuntime?.cleanup();
        boundaryRuntime = null;
        overlaysHost?.cleanup();
        interactions?.dispose();
        ownDomHostPortRef.current = null;
        setMountedEditable((prev) => (prev === el ? null : prev));
        const curSharedRef = sharedEditableRefRef.current;
        if (curSharedRef && curSharedRef.current === el) {
          curSharedRef.current = null;
        }
        assignRef(propsRef.current.editableRef, null);
        detachInteract?.();
        detachInteract = null;
        clearObservedContainers();
        observerRef.current?.disconnect();
        if (io && io !== observerRef.current) io.disconnect();
        observerRef.current = null;
        observerRootRef.current = null;
        handleRef.current = null;
        const preserveForActivity = el.isConnected;
        if (!preserveForActivity) {
          activatedKeysRef.current.clear();
          clearedPendingRef.current.clear();
          pendingPortalContainersRef.current.clear();
          prevActivatedRef.current = EMPTY_ACTIVATED;
        } else {
          preservedActivityHolesRef.current = {
            editor,
            holes: new Map(getCurrentHoles()),
            root,
          };
        }
        propsRef.current.onMounted?.(null);
        const activeElAtCleanup = el.ownerDocument.activeElement;
        const wasFocusedAtCleanup =
          activeElAtCleanup !== null &&
          (activeElAtCleanup === el || el.contains(activeElAtCleanup));
        let reactEventRoot: Node | null = null;
        if (wasFocusedAtCleanup) {
          for (let cur = el.parentNode; cur; cur = cur.parentNode) {
            if (
              Object.keys(cur).some(
                (k) =>
                  k.startsWith('_reactListening') ||
                  k.startsWith('__reactContainer$')
              )
            ) {
              reactEventRoot = cur;
              break;
            }
          }
        }
        mountedHandle.destroy();
        interactions?.afterDestroy();
        pagedWidgetPinsRef.current.clear();
        clearAttrs(el, [
          'data-editor-virtualized',
          'data-editor-paged-virtualized',
          'data-editor-viewport-selection',
          'data-editor-portals-pending',
          'data-editor-portals-ready',
        ]);
        if (!preserveForActivity) {
          el.replaceChildren();
          latestSyncedHolesRef.current = { editor, map: new Map() };
          setPortalState((prev) =>
            mountGenRef.current === mountGen ? emptyPortalState(editor) : prev
          );
        } else {
          // React 19 runs ref cleanup before detaching the element on unmount;
          // distinguish true unmounts from <Activity mode="hidden"> after commit.
          queueMicrotask(() => {
            if (el.isConnected) return;
            el.replaceChildren();
            // React disables event dispatch during commitMutationEffects, so
            // unmounting a focused contentEditable leaves SelectEventPlugin
            // pinning the detached editable, fiber, and selected text node.
            if (
              wasFocusedAtCleanup &&
              reactEventRoot?.isConnected &&
              typeof FocusEvent === 'function'
            ) {
              const doc = el.ownerDocument;
              const activeNow = doc.activeElement;
              if (
                activeNow === null ||
                activeNow === doc.body ||
                activeNow === doc.documentElement
              ) {
                reactEventRoot.dispatchEvent(
                  new FocusEvent('focusout', { bubbles: false })
                );
              }
            }
            if (mountGenRef.current === mountGen) {
              activatedKeysRef.current.clear();
              clearedPendingRef.current.clear();
              pendingPortalContainersRef.current.clear();
              prevActivatedRef.current = EMPTY_ACTIVATED;
              preservedActivityHolesRef.current = {
                editor: null,
                holes: new Map(),
                root: undefined,
              };
              latestSyncedHolesRef.current = { editor, map: new Map() };
            }
          });
        }
      };
    },
    [
      activateLazyKey,
      createLazyObserver,
      editor,
      effectiveVirtualize,
      externalTextRuntime,
      frozenMarkup,
      getCurrentHoles,
      hasCustomLeafRenderer,
      hasRuntimeDecorators,
      hasStaticRegistryComponent,
      hasStaticRenderElement,
      hiddenBoundaryRegistry,
      pagedWidgetPinsRef,
      isComposingRef,
      bumpRender,
      paginationBridgeRef,
      handleRef,
      pointerDownInEditableRef,
      compiledDecorationsRef,
      syncNativeInjectNodePropsRef,
      setMountedEditable,
      internalEditableRef,
      inspect,
      isNestedContentRoot,
      isPagedVirtualized,
      portalHoleStore,
      overlays,
      registry,
      boundaryController,
      nestedRoots,
      toroidal,
      root,
      syncPortalReadyAttr,
    ]
  );

  useLayoutEffect(() => {
    const nextRoot = scrollContainer ?? null;
    if (
      !internalEditableRef.current ||
      observerRootRef.current === nextRoot ||
      observedContainersRef.current.size === 0
    ) {
      observerRootRef.current = nextRoot;
      return undefined;
    }
    observerRef.current?.disconnect();
    observerRootRef.current = nextRoot;
    const nextIo = createLazyObserver(nextRoot);
    observerRef.current = nextIo;
    if (!nextIo) return undefined;
    for (const c of observedContainersRef.current) {
      nextIo.observe(c);
    }
    return () => {
      if (observerRef.current === nextIo) {
        nextIo.disconnect();
        observerRef.current = null;
        observerRootRef.current = null;
      }
    };
  }, [createLazyObserver, scrollContainer, internalEditableRef]);

  // Sync reactive props synchronously before paint (covers simultaneous editor/root + prop changes too)
  const lastUpdatedHandleRef = useRef<MountedEditorHandle | null>(null);
  const markReadOnly = useRef(effectiveReadOnly);
  useLayoutEffect(() => {
    const handle = handleRef.current;
    if (!handle) {
      lastUpdatedHandleRef.current = null;
      return;
    }
    if (lastUpdatedHandleRef.current !== handle) {
      lastUpdatedHandleRef.current = handle;
      return;
    }
    handle.updateOptions?.({
      attributes,
      className,
      decorations: highlightDecorations,
      nodeSelectionFocus,
      onPasteResult,
      onSemanticClick,
      placeholder: hasRenderPlaceholder ? undefined : placeholder,
      readOnly: effectiveReadOnly,
      spellCheck,
      stages: props.stages,
    });
    if (
      customMarks &&
      markReadOnly.current !== effectiveReadOnly &&
      !isComposingRef.current
    ) {
      handle.flush();
    }
    markReadOnly.current = effectiveReadOnly;
    syncNativeInjectNodePropsRef.current?.(true);
  }, [
    attributes,
    className,
    customMarks,
    editor,
    effectiveReadOnly,
    effectiveVirtualize,
    hasRenderPlaceholder,
    highlightDecorations,
    props.stages,
    syncNativeInjectNodePropsRef,
    isComposingRef,
    handleRef,
    nodeSelectionFocus,
    onPasteResult,
    onSemanticClick,
    placeholder,
    readOnly,
    root,
    spellCheck,
  ]);

  const prevWidgetsRef = useRef(widgets);
  useLayoutEffect(() => {
    if (!shallowEqualWidgets(prevWidgetsRef.current, widgets)) {
      prevWidgetsRef.current = widgets;
      handleRef.current?.flush?.();
    }
  }, [widgets, handleRef]);

  return {
    editableRefCallback,
    hasRenderPlaceholder,
    effectiveRenderPlaceholder,
    customMarks,
    hiddenBoundaryRegistry,
    mountedPortalContainersRef,
    isEmptyForPlaceholder,
    isComposingPlaceholder,
    portalState,
    pendingPortalContainersRef,
    committedFastEagerContainersRef,
    lastReadySyncedRef,
    portalHoleStore,
    syncPortalReadyAttr,
    getCurrentHoles,
    activeKit,
    needsRegistry,
    portalViewDispatcher,
    widgetMap,
    onPortalMountChange,
    fallbackRenderElementWidget,
    voidWidget,
    unknownElementWidget,
    effectiveReadOnly,
    preRenderedHolesRef,
    isClientMount,
    frozenMarkup,
  };
}
