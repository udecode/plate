import React, {
  createElement,
  Fragment,
  useCallback,
  useContext,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  AuthoredPolicyPort,
  type CompiledKit,
  DOMHostPort,
  type Editor,
  isElementNode,
  type NodeKey,
  type Path,
  subscribeEditorViewState,
  type TextNode,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { isString } from '../core/plugin-utils';
import { setEditorViewComposing } from '../core/view-composition';
import { reviveEditorView } from '../core/view-local-ports';
import type { DOMSpec, MountedEditorHandle, WidgetHoleInfo } from '../dom';
import { withEditorClass } from '../dom/dom-tree';
import { createForeignSurfaceRegistry } from '../dom/foreign-surface';
import { mountEditor } from '../dom/mount';
import { hasScrollY, SCROLL_Y, scrollable } from '../dom/mount-scroll';
import { registerMountedRootEditable } from '../dom/roots/state';
import type { OverlayState } from '../view-stages/overlay-layer';
import { collectPluginSlotComponents, usePlateEditableRef } from './context';
import { NativeBlockPlaceholderPortal } from './editable-chrome';
import { PaginationViewportBridgeContext } from './pagination-bridge';
import {
  EditorReadOnlyContext,
  PlateView,
  ViewEditableContext,
  type ViewSession,
} from './plate-view';
import { defaultRenderPlaceholder } from './plate-view-overlay-primitives';
import {
  assignRef,
  clearAttrs,
  EditorInspectorContext,
  getEventTargetElement,
  HiddenBoundaryRegistryContext,
  isEventOwnedByEditable,
  isSingleEmptyDefaultBlock,
  isStaticSsrFallbackNode,
  isStruckAuthoredNode,
  isTargetInEl,
  LazyExternalTextBridgeContext,
  normalizeRoot,
  notifyRootFocusListeners,
  type PlaceholderSlotConfig,
  PlateViewRenderersContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  PortalViewDispatcherContext,
  recoverFocusedSpacer,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  subscribeSet,
  syncAttrs,
  viewRangeDecorations,
} from './plate-view-shared';
import {
  adoptReactElement,
  createWidgetHoleTracker,
  ensureVoidWidgetSpacer,
  isReactOwnedDomNode,
  openWidgetSliceCursor,
  restoreStaticHole,
  setStaticContent,
  stripStrayWidgetHostChildren,
  stripStrayWidgetPortalTextNodes,
  syncWidgetContentReadOnly,
  syncWidgetHostElementAttr,
} from './widget-host';
import {
  buildSharedWidgetHookPreds,
  classifyHoleWidget,
  compileWidgetMap,
  composePlateDomSpec,
  hasDynamicWidgetPreds,
  isCleanContentWidgetStable,
  isLazyWidget,
  NativeBlockContent,
  renderInitialEditableHtml,
  renderStaticWidget,
  shallowEqualWidgets,
  widgetOptions,
} from './widget-map';
import {
  CaretSlot,
  getPortalContainerId,
  getSlotComponentId,
  type PortalHoleStore,
  PortalSlot,
  type PortalSlotEnv,
  sameHole,
  SlotComponentHost,
  WidgetErrorBoundary,
  wrapProviders,
} from './widget-portals';
import type { BoundWidgetConfig } from './widgets';

const CLEANUP_ATTRS =
  /*#__PURE__*/
  'virtualized paged-virtualized viewport-selection portals-pending portals-ready'
    .split(' ')
    .map((s) => `data-editor-${s}`);

const EMPTY_MAP: ReadonlyMap<any, any> =
  /*#__PURE__*/
  new Map();
const NOOP_SUB = () => () => {};
const RET_TRUE = () => true;
const RET_FALSE = () => false;

const emptyPortalState = (editor: Editor) => ({
  activatedLru: EMPTY_MAP as ReadonlyMap<NodeKey, HTMLElement>,
  editor,
  map: EMPTY_MAP as ReadonlyMap<NodeKey, WidgetHoleInfo>,
  redrawAllGen: 0,
  redrawKeyGens: EMPTY_MAP as ReadonlyMap<string, number>,
});

const setPortalsReadyState = (el: HTMLElement, ready: boolean) =>
  syncAttrs(el, [
    ['data-editor-portals-pending', ready ? null : 'true'],
    ['data-editor-portals-ready', ready ? 'true' : null],
  ]);

const computeEffectiveReadOnly = (
  editor: Editor,
  port: unknown,
  ro: boolean | undefined,
  preview: boolean
) => {
  if (ro) return true;
  if (preview) return false;
  const c = EDITOR_INTERNALS.get(editor);
  const edRo = c?.isReadOnly
    ? c.isReadOnly(port ?? undefined)
    : editor.read.readOnly() || editor.read.view.isReadOnly();
  return Boolean(edRo || editor.read.view.isViewing());
};

const hasPlaceholderUi = (p: {
  readonly placeholder?: string;
  readonly renderPlaceholder?: unknown;
}) =>
  typeof p.renderPlaceholder === 'function' ||
  (isString(p.placeholder) && p.placeholder.length > 0);

const getSlotDecoOps = (editor: Editor) =>
  editor.kit.slots.get('runtimeDecorators')?.[0]?.component as
    | import('../dom').MountOptions['runtimeDecoratorOps']
    | undefined;

function buildDomSpec(
  overlay: OverlayState | undefined,
  editor: Editor,
  customMarks: boolean,
  getProps: () => ViewSession['props'],
  live: boolean,
  skipLeaf?: (path: Path) => boolean
): DOMSpec {
  const spec = composePlateDomSpec(editor, customMarks, getProps);
  if (overlay) {
    return overlay.decorateDomSpec(
      spec,
      getProps,
      () => getSlotDecoOps(editor),
      live,
      skipLeaf
    );
  }
  let rtCache: DOMSpec['decorateTextLeaf'] | null | undefined;
  const getRt = () =>
    (rtCache ??= getSlotDecoOps(editor)?.createTextLeaf(editor) ?? null);
  return {
    ...spec,
    get decorateTextLeaf() {
      const base = getProps().domSpec?.decorateTextLeaf ?? getRt();
      const transient = viewRangeDecorations.get(editor);
      return base || transient
        ? (leaf: TextNode, path: Path) => {
            if (skipLeaf?.(path)) return [];
            const a = base?.(leaf, path);
            const b = transient?.(leaf, path);
            return !b?.length ? (a ?? []) : a?.length ? [...a, ...b] : b;
          }
        : undefined;
    },
    get renderDecoratedLeaf() {
      return (
        getSlotDecoOps(editor)?.renderLeaf ??
        viewRangeDecorations.get(editor)?.render
      );
    },
  };
}

function resolveScrollContainer(
  el: HTMLElement,
  explicit: HTMLElement | null | undefined,
  virtualize: boolean
) {
  if (explicit !== undefined) return explicit;
  if (!virtualize) return SCROLL_Y.test(el.style.overflowY) ? el : undefined;
  const doc = el.ownerDocument;
  let nearest: HTMLElement | undefined;
  for (
    let cur = el.parentElement;
    cur && cur !== doc.body && cur !== doc.documentElement;
    cur = cur.parentElement
  ) {
    if (hasScrollY(cur)) {
      nearest = cur;
      break;
    }
  }
  return scrollable(el) || (hasScrollY(el) && !nearest) ? el : nearest;
}

function clearStaticFallback(c: HTMLElement) {
  if (c.getAttribute('data-widget-static') === 'true') {
    c.textContent = '';
    c.removeAttribute('data-widget-static');
  } else {
    for (const ch of [...c.childNodes]) {
      if (isStaticSsrFallbackNode(ch)) ch.remove();
    }
  }
}

function initSurfaceState(editor: Editor) {
  return {
    act: [null, new Map<NodeKey, WidgetHoleInfo>(), undefined] as [
      Editor | null,
      Map<NodeKey, WidgetHoleInfo>,
      string | undefined,
    ],
    clr: new Map<NodeKey, HTMLElement>(),
    gen: 0,
    holes: [editor, new Map<NodeKey, WidgetHoleInfo>()] as [
      Editor,
      Map<NodeKey, WidgetHoleInfo>,
    ],
    io: null as IntersectionObserver | null,
    ioRoot: null as HTMLElement | null,
    lastHandle: null as MountedEditorHandle | null,
    lastReady: [null, null, null] as [
      Editor | null,
      ReadonlyMap<NodeKey, WidgetHoleInfo> | null,
      ReadonlyMap<string, BoundWidgetConfig<any>> | null,
    ],
    mounted: new WeakSet<HTMLElement>(),
    obs: new Set<Element>(),
    pend: new Set<HTMLElement>(),
    prevAct: EMPTY_MAP as ReadonlyMap<NodeKey, HTMLElement>,
    toKey: new WeakMap<Element, NodeKey>(),
  };
}

const clearLazyIo = (st: ReturnType<typeof initSurfaceState>) => {
  st.io?.disconnect();
  st.io = null;
  st.ioRoot = null;
};

const makeLazyIo = (
  st: ReturnType<typeof initSurfaceState>,
  ioRoot: HTMLElement | null,
  activate: (key: NodeKey, el: HTMLElement) => void
): IntersectionObserver | null => {
  const IOCtor = (
    globalThis as { IntersectionObserver?: typeof IntersectionObserver }
  ).IntersectionObserver;
  return typeof IOCtor === 'function'
    ? new IOCtor(
        (entries) => {
          for (const entry of entries) {
            const key = entry.isIntersecting
              ? st.toKey.get(entry.target)
              : undefined;
            if (key !== undefined) activate(key, entry.target as HTMLElement);
          }
        },
        { root: ioRoot, rootMargin: '200px 0px' }
      )
    : null;
};

const compileWidgets = (
  editor: Editor,
  kit: CompiledKit,
  registry: ViewSession['props']['registry'],
  opts: Pick<ViewSession['props'], 'components' | 'widgets'>
) => {
  const map = compileWidgetMap(kit, registry, opts.widgets, opts.components);
  return [
    kit,
    map,
    map.size ? new Set(map.keys()) : undefined,
    registry?.hasAnyNodeWrappers(editor) ?? false,
  ] as const;
};

const skipTableHole = (
  editor: Editor,
  root: string | undefined,
  registry: ViewSession['props']['registry'],
  hole: WidgetHoleInfo,
  liveMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  wild = liveMap.has('*')
) =>
  Boolean(
    registry &&
    (liveMap.has('table') || wild) &&
    registry.shouldSkipTableInlineChildHole(editor, hole, root)
  );

const syncPortalReady = (
  st: ReturnType<typeof initSurfaceState>,
  editor: Editor,
  root: string | undefined,
  registry: ViewSession['props']['registry'],
  hasUnknown: boolean,
  el: HTMLElement | null,
  holes: ReadonlyMap<NodeKey, WidgetHoleInfo>,
  liveMap: ReadonlyMap<string, BoundWidgetConfig<any>>
) => {
  if (!el) return;
  st.pend.clear();
  for (const hole of holes.values()) {
    if (skipTableHole(editor, root, registry, hole, liveMap)) continue;
    const [cfg] = classifyHoleWidget(editor, hole, liveMap, hasUnknown);
    if (
      !isLazyWidget(cfg) &&
      hole.container.isConnected &&
      !st.mounted.has(hole.container)
    ) {
      st.pend.add(hole.container);
    }
  }
  setPortalsReadyState(el, st.pend.size === 0);
};

const readCurrentHoles = (
  st: ReturnType<typeof initSurfaceState>,
  editor: Editor,
  portalState: ReturnType<typeof emptyPortalState>
) =>
  st.holes[0] === editor
    ? st.holes[1]
    : portalState.editor === editor
      ? portalState.map
      : EMPTY_MAP;

const getSurfaceState = (
  ref: React.RefObject<ReturnType<typeof initSurfaceState> | null>,
  editor: Editor
) => (ref.current ??= initSurfaceState(editor));

export function PlateSurface({
  overlay,
  session,
}: {
  overlay?: OverlayState;
  session: ViewSession;
}) {
  const {
    bumpRender,
    compiledDecorationsRef,
    editor,
    effectiveVirtualize,
    externalTextRuntime,
    handleRef,
    internalEditableRef,
    isComposingRef,
    mountedEditable,
    pagedWidgetPinsRef,
    pointerDownInEditableRef,
    props,
    renderTick,
    setMountedEditable,
    syncNativeInjectNodePropsRef,
  } = session;
  const compiledDecorations = overlay?.compiledDecorations;
  const isPagedVirtualized = overlay?.isPagedVirtualized ?? false;
  const {
    attributes,
    boundaryController,
    className,
    components,
    createHiddenBoundaryRegistry,
    decorations,
    disableDefaultStyles,
    domSpec,
    isNestedContentRoot = false,
    nestedRoots,
    nodeSelectionFocus,
    overlayHost: overlays,
    placeholder,
    readOnly,
    registry,
    renderPlaceholder,
    root,
    scrollContainer,
    spellCheck,
    toroidal,
    unknownWidget,
    widgets,
  } = props;

  const inheritedInspector = useContext(EditorInspectorContext);
  const inspect = props.inspect ?? inheritedInspector;
  const highlightDecorations =
    typeof decorations === 'function' ? decorations : undefined;
  const hasRenderPlaceholder = hasPlaceholderUi(props);
  const customMarks = registry?.hasReactMarks(editor.kit) ?? false;
  const hiddenBoundaryRegistry = useMemo(
    () => createHiddenBoundaryRegistry?.() ?? null,
    [createHiddenBoundaryRegistry]
  );

  const sharedEditableRef = usePlateEditableRef();
  const propsRef = useRef(props);
  const ownDomHostPortRef = useRef<unknown>(null);
  const stRef = useRef<ReturnType<typeof initSurfaceState> | null>(null);

  const hasAuthoredPort = Boolean(editor.getPort(AuthoredPolicyPort));
  const isAuthoredPreview = Boolean(
    EDITOR_INTERNALS.get(editor)?.getActiveProjectionMode?.()
  );
  const readOnlySnap = () =>
    computeEffectiveReadOnly(
      editor,
      ownDomHostPortRef.current,
      readOnly,
      isAuthoredPreview
    );
  const effectiveReadOnly = useSyncExternalStore(
    NOOP_SUB,
    readOnlySnap,
    readOnlySnap
  );
  const isPreviewOnly = !effectiveReadOnly && isAuthoredPreview;
  const effectiveReadOnlyRef = useRef(effectiveReadOnly);
  const isPreviewOnlyRef = useRef(isPreviewOnly);

  const emptySnap = () =>
    hasRenderPlaceholder ? isSingleEmptyDefaultBlock(editor, root) : false;
  const isEmptyForPlaceholder = useSyncExternalStore(
    useCallback(
      (onChange: () => void) =>
        hasRenderPlaceholder
          ? editor.subscribe((c) => {
              if (c.docChanged || c.sessionSwapped) onChange();
            })
          : () => {},
      [editor, hasRenderPlaceholder]
    ),
    emptySnap,
    emptySnap
  );
  const [isComposingPlaceholder, setIsComposingPlaceholder] = useState(false);
  const [portalState, setPortalState] = useState(() =>
    emptyPortalState(editor)
  );

  const activeKit = editor.kit;
  const compiledWidgets = useMemo(
    () => compileWidgets(editor, activeKit, registry, { components, widgets }),
    [activeKit, components, editor, registry, widgets]
  );
  const [, widgetMap, , hasNodeWrappers] = compiledWidgets;
  const needsRegistry = Boolean(
    components ||
    typeof unknownWidget === 'function' ||
    (registry && activeKit.components?.size) ||
    hasNodeWrappers
  );

  const liveSnap = {
    needsRegistry,
    overlay,
    portalState,
    session,
    shared: sharedEditableRef,
    widgetMap: compiledWidgets,
  };
  const liveRef = useRef(liveSnap);

  useInsertionEffect(() => {
    liveRef.current = liveSnap;
    propsRef.current = props;
    effectiveReadOnlyRef.current = effectiveReadOnly;
    isPreviewOnlyRef.current = isPreviewOnly;
  });

  const nsf = nodeSelectionFocus
    ? resolveNodeSelectionFocusElement(nodeSelectionFocus)
    : null;
  const isEditorFocused = Boolean(
    editor.api?.dom?.isFocused?.() ||
    isTargetInEl(nsf, nsf?.ownerDocument?.activeElement)
  );

  useLayoutEffect(() => {
    externalTextRuntime.real?.setReadOnly(effectiveReadOnly || isPreviewOnly);
    const el = mountedEditable ?? internalEditableRef.current;
    if (el && !effectiveReadOnly && isEditorFocused) recoverFocusedSpacer(el);
    (
      globalThis as {
        readonly __EDITOR_REACT_RENDER_PROFILER__?: {
          readonly record?: (e: { readonly kind: string }) => void;
        };
      }
    ).__EDITOR_REACT_RENDER_PROFILER__?.record?.({ kind: 'editable' });
  });

  useLayoutEffect(
    () =>
      subscribeEditorViewState(editor, () => {
        externalTextRuntime.real?.refreshAll();
        const el = internalEditableRef.current;
        const p = propsRef.current;
        if (
          el &&
          !hasAuthoredPort &&
          !p.nodeSelectionFocus &&
          !editor.kit.injects.length
        ) {
          const nextRo = computeEffectiveReadOnly(
            editor,
            ownDomHostPortRef.current,
            p.readOnly,
            false
          );
          if (nextRo === effectiveReadOnlyRef.current) {
            const focused = Boolean(editor.api?.dom?.isFocused?.());
            el.setAttribute('data-editor-focused', String(focused));
            if (focused && !nextRo) recoverFocusedSpacer(el);
            return;
          }
        }
        bumpRender((v) => v + 1);
      }),
    [
      bumpRender,
      editor,
      externalTextRuntime,
      hasAuthoredPort,
      internalEditableRef,
    ]
  );

  const portalHoleStore = useMemo<PortalHoleStore>(() => {
    const listeners = new Map<NodeKey, Set<() => void>>();
    return [
      (key, fallback) => {
        const [ed, map] = getSurfaceState(stRef, editor).holes;
        const live = ed === editor ? map.get(key) : undefined;
        return live?.container === fallback.container ? live : fallback;
      },
      (key) => {
        const set = listeners.get(key);
        if (!set) return false;
        for (const fn of set) fn();
        return true;
      },
      (key, listener) => {
        let set = listeners.get(key);
        if (!set) listeners.set(key, (set = new Set()));
        const unsub = subscribeSet(set, listener);
        return () => {
          unsub();
          if (!set.size) listeners.delete(key);
        };
      },
    ];
  }, [editor]);

  const portalViewDispatcher = useMemo(
    () =>
      needsRegistry && registry
        ? registry.createPortalViewDispatcher(editor, root)
        : null,
    [editor, needsRegistry, registry, root]
  );

  const onPortalMountChange = useCallback(
    (container: HTMLElement, mounted: boolean) => {
      const st = getSurfaceState(stRef, editor);
      if (mounted) st.mounted.add(container);
      else st.mounted.delete(container);
      const el = internalEditableRef.current;
      if (!el) return;
      const curMap = liveRef.current.widgetMap[1];
      const runSync = () =>
        syncPortalReady(
          st,
          editor,
          root,
          registry,
          Boolean(propsRef.current.unknownWidget),
          el,
          readCurrentHoles(st, editor, liveRef.current.portalState),
          curMap
        );
      if (mounted) {
        if (st.pend.size) {
          st.pend.delete(container);
          if (st.pend.size) return;
          setPortalsReadyState(el, true);
          st.lastReady = [editor, liveRef.current.portalState.map, curMap];
        } else if (el.getAttribute('data-editor-portals-ready') !== 'true') {
          runSync();
        }
      } else if (container.isConnected) runSync();
      else return;
      if (liveRef.current.needsRegistry) {
        registry?.syncPortalMountSelection(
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
      handleRef,
      internalEditableRef,
      pointerDownInEditableRef,
      registry,
      root,
    ]
  );

  const unknownAdapter =
    registry?.adaptUnknownWidget ?? props.unknownWidgetAdapter;
  const unknownElementWidget = useMemo(
    () =>
      unknownAdapter && typeof unknownWidget === 'function'
        ? unknownAdapter(unknownWidget, root)
        : null,
    [root, unknownAdapter, unknownWidget]
  );

  const isClientMount = useSyncExternalStore(NOOP_SUB, RET_TRUE, RET_FALSE);
  const makeFrozen = () => {
    const hydrationKeys = isClientMount
      ? undefined
      : new Map<string, NodeKey>();
    const hasDeco = Boolean(
      domSpec ||
      customMarks ||
      overlay?.hasMarkDecoSources ||
      overlays?.runtimeDecoratorOps ||
      getSlotDecoOps(editor)
    );
    return [
      editor,
      root,
      effectiveVirtualize,
      hydrationKeys,
      renderInitialEditableHtml(
        editor,
        root,
        effectiveVirtualize,
        hasDeco
          ? buildDomSpec(overlay, editor, customMarks, () => props, false)
          : undefined,
        widgetMap,
        hydrationKeys,
        props,
        effectiveReadOnly,
        compiledDecorations?.decoratedBlockIndices,
        hasRenderPlaceholder
      ),
    ] as const;
  };
  const [frozenMarkup, setFrozenMarkup] = useState(makeFrozen);
  if (
    frozenMarkup[0] !== editor ||
    frozenMarkup[1] !== root ||
    frozenMarkup[2] !== effectiveVirtualize
  ) {
    setFrozenMarkup(makeFrozen());
  }

  const activateLazyKey = useCallback(
    (key: NodeKey, container: HTMLElement) => {
      const st = getSurfaceState(stRef, editor);
      st.io?.unobserve?.(container);
      st.obs.delete(container);
      if (
        !liveRef.current.portalState.activatedLru.has(key) &&
        !st.clr.has(key) &&
        !st.mounted.has(container) &&
        container.childNodes.length > 0
      ) {
        container.textContent = '';
        st.clr.set(key, container);
      }
      setPortalState((prev) => {
        const cap = Math.max(1, propsRef.current.maxActivePortals ?? 128);
        const lru = prev.activatedLru;
        if (lru.get(key) === container && [...lru.keys()].at(-1) === key) {
          return prev;
        }
        const next = new Map(lru);
        next.delete(key);
        next.set(key, container);
        while (next.size > cap) {
          const oldest = next.keys().next().value;
          if (oldest === undefined || oldest === key) break;
          next.delete(oldest);
        }
        return { ...prev, activatedLru: next };
      });
    },
    [editor]
  );

  useLayoutEffect(() => {
    const st = getSurfaceState(stRef, editor);
    const prev = st.prevAct;
    const cur = portalState.activatedLru;
    if (prev === cur && !st.clr.size) return;
    const liveHoles = readCurrentHoles(st, editor, portalState);
    for (const src of prev !== cur ? [prev, st.clr] : [st.clr]) {
      for (const [k, prevC] of src) {
        if (cur.has(k)) continue;
        const hole = liveHoles.get(k) ?? portalState.map.get(k);
        const cfg = hole ? widgetMap.get(hole.node.type) : undefined;
        if (hole && cfg && hole.container === prevC && !st.mounted.has(prevC)) {
          restoreStaticHole(hole, cfg, k, st.toKey, st.obs, st.io, st.mounted);
        }
      }
    }
    st.clr.clear();
    st.prevAct = cur;
  }, [editor, portalState, widgetMap]);

  // React 19 ref callback with cleanup: mounts synchronously on commit (zero blank frame)
  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      const st = getSurfaceState(stRef, editor);
      internalEditableRef.current = el;
      setMountedEditable(el);
      if (liveRef.current.shared && (root === undefined || root === 'main')) {
        liveRef.current.shared.current = el;
      }
      assignRef(propsRef.current.editableRef, el);
      if (!el) return undefined;

      const hydrationKeys = frozenMarkup[3];
      const prevAct = st.act;
      if (
        !hydrationKeys &&
        prevAct[0] &&
        (prevAct[0] !== editor || prevAct[2] !== root)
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
      st.gen += 1;
      const { gen: mountGen } = st;

      const syncHolesReady = (
        holes: ReadonlyMap<NodeKey, WidgetHoleInfo>,
        map: ReadonlyMap<string, BoundWidgetConfig<any>>
      ) =>
        syncPortalReady(
          st,
          editor,
          root,
          registry,
          Boolean(propsRef.current.unknownWidget),
          el,
          holes,
          map
        );
      const getLiveMap = () => {
        if (liveRef.current.widgetMap[0] !== editor.kit) {
          liveRef.current.widgetMap = compileWidgets(
            editor,
            editor.kit,
            registry,
            propsRef.current
          );
        }
        return liveRef.current.widgetMap[1];
      };

      st.io = null;
      st.ioRoot = propsRef.current.scrollContainer ?? null;
      const unobserveEl = (c: Element) => {
        st.io?.unobserve?.(c);
        st.obs.delete(c);
        st.toKey.delete(c);
      };
      const clearObserved = () => {
        for (const c of st.obs) unobserveEl(c);
      };

      const ac = new AbortController();
      const cleanups: Array<() => void> = [];
      const onCleanup = (fn: () => void) => cleanups.push(fn);
      const addListener = (
        target: EventTarget,
        type: string,
        fn: EventListener,
        capture = false
      ) => target.addEventListener(type, fn, { capture, signal: ac.signal });

      let interactAttached = false;
      const ensureInteract = () => {
        if (interactAttached) return;
        interactAttached = true;
        const onInteract = (ev: Event) => {
          const w = (ev.target as HTMLElement | null)?.closest?.(
            '[data-widget-key]'
          );
          const rawKey = w?.getAttribute('data-widget-key');
          const type = w?.getAttribute('data-node-type');
          const portal =
            rawKey && type && isLazyWidget(getLiveMap().get(type))
              ? w?.querySelector<HTMLElement>('[data-widget-portal="true"]')
              : null;
          if (portal && rawKey) activateLazyKey(rawKey, portal);
        };
        for (const [t, c] of [
          ['pointerenter', true],
          ['pointerdown', true],
          ['focusin', false],
        ] as const) {
          el.addEventListener(t, onInteract, {
            capture: c,
            passive: true,
            signal: ac.signal,
          });
        }
      };

      const handledHoles = new WeakSet<WidgetHoleInfo>();
      let dirtyStructural = false;
      const dirtyUpdated: WidgetHoleInfo[] = [];

      const restoreHole = (hole: WidgetHoleInfo) => {
        const b = st.act;
        const saved =
          b[0] === editor && b[2] === root ? b[1].get(hole.key) : null;
        if (saved) {
          b[1].delete(hole.key);
          if (saved.container !== hole.container && hole.container.parentNode) {
            hole.container.replaceWith(saved.container);
            (hole as { container: HTMLElement }).container = saved.container;
          }
        }
        return hole;
      };
      const syncHostAttrs = (hole: WidgetHoleInfo) =>
        syncWidgetHostElementAttr(
          hole,
          editor,
          liveRef.current.needsRegistry
            ? registry?.syncRegistryHost
            : undefined,
          effectiveReadOnlyRef.current
        );
      const adoptHole = (rawHole: WidgetHoleInfo) => {
        const hole = restoreHole(rawHole);
        syncHostAttrs(hole);
        handledHoles.add(hole);
        return hole;
      };
      const handleHole = (rawHole: WidgetHoleInfo, isUpdate = false) => {
        const hole = adoptHole(rawHole);
        if (!isLazyWidget(getLiveMap().get(hole.node.type))) {
          registry?.detachTableHoleIfMounted(
            hole,
            st.mounted.has(hole.container)
          );
          if (
            !isUpdate &&
            !st.mounted.has(hole.container) &&
            hole.container.childNodes.length > 0 &&
            !(hole.contentDOM && hole.container.contains(hole.contentDOM))
          ) {
            clearStaticFallback(hole.container);
          }
          return;
        }
        ensureInteract();
        st.io ??= makeLazyIo(st, st.ioRoot, activateLazyKey);
        if (!st.io) activateLazyKey(hole.key, hole.container);
        else {
          st.toKey.set(hole.container, hole.key);
          st.obs.add(hole.container);
          st.io.observe(hole.container);
        }
      };

      const hasLivePlaceholder = () => hasPlaceholderUi(propsRef.current);
      let prevEmptyPlaceholder = isSingleEmptyDefaultBlock(editor, root);
      let pendingPlaceholderFlush = false;
      const viewRootKey = root ?? 'main';
      const normViewRoot = normalizeRoot(root);
      let suppressProjectedSelChange = false;
      const setSuppressProjectedSelChange = (next: boolean) => {
        suppressProjectedSelChange = next;
      };
      let contractDisposed = false;
      const hostState: import('../view-stages/view-overlays').ViewOverlaysHostState =
        { hadOwnFocus: el.ownerDocument.activeElement === el, handle: null };
      let boundaryRuntime: ReturnType<
        NonNullable<typeof boundaryController>
      > | null = null;

      const flushAndSync = () => {
        if (
          !isComposingRef.current &&
          hostState.handle &&
          handleRef.current === hostState.handle
        ) {
          hostState.handle.flush();
          syncNativeInjectNodePropsRef.current?.(true);
        }
      };
      const scheduleFlush = () => {
        if (isComposingRef.current) pendingPlaceholderFlush = true;
        else flushAndSync();
      };
      const setComposing = (active: boolean) => {
        isComposingRef.current = active;
        setEditorViewComposing(editor, active);
        if (hasLivePlaceholder()) setIsComposingPlaceholder(active);
      };
      const syncCompositionInjects = () => {
        if (!editor.kit.injects.length) return;
        notifyRootFocusListeners(editor);
        syncNativeInjectNodePropsRef.current?.(true);
      };

      const handleEmptyDocInsert = (
        ev: Event,
        text: string,
        origin: string,
        stopImmediate: boolean
      ) => {
        if (
          !text ||
          ev.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          isPreviewOnlyRef.current ||
          !isEventOwnedByEditable(el, ev.target) ||
          getEventTargetElement(ev.target)?.closest(
            '[data-foreign-surface],[role="application"]'
          ) ||
          !editor.read
            .children(root)
            .every(
              (b) =>
                (isElementNode(b) && editor.kit.schema.isVoid(b.type)) ||
                isStruckAuthoredNode(b)
            )
        ) {
          return;
        }
        // native-override: route insertion into empty or void-only document through model transaction
        ev.preventDefault();
        if (stopImmediate) ev.stopImmediatePropagation();
        editor.tx(
          (tx) => {
            tx.text.insert(text, { root: normViewRoot });
            if (tx.children(normViewRoot).length) return;
            tx.insertNodes(
              [],
              0,
              [{ children: [{ text }], type: 'paragraph' }],
              normViewRoot
            );
            const pt = { offset: text.length, path: [0, 0] };
            tx.setSelection({
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(normViewRoot && { root: normViewRoot }),
            });
          },
          { origin }
        );
      };

      const mountCtx = {
        ...liveRef.current.session,
        addListener,
        effectiveReadOnlyRef,
        el,
        getContractDisposed: () => contractDisposed,
        getSuppressProjectedSelChange: () => suppressProjectedSelChange,
        hostState,
        isPreviewOnlyRef,
        normViewRoot,
        onCleanup,
        propsRef,
        root,
        setSuppressProjectedSelChange,
        viewRootKey,
      };
      const overlaysHost = hiddenBoundaryRegistry
        ? liveRef.current.overlay?.mount({
            ...mountCtx,
            getUnmountedCtrl: () => boundaryRuntime?.getCtrl() ?? null,
            hiddenBoundaryRegistry,
            setPortalState,
          })
        : undefined;

      addListener(el, 'compositionstart', () => setComposing(true), true);
      onCleanup(() => {
        if (isComposingRef.current) {
          isComposingRef.current = false;
          setEditorViewComposing(editor, false);
        }
      });
      // Content callbacks can cancel in capture before the empty-root fallback.
      addListener(el, 'beforeinput', (rawEv) => {
        const ie = rawEv as InputEvent;
        if (
          !isComposingRef.current &&
          ie.inputType === 'insertText' &&
          isString(ie.data)
        ) {
          handleEmptyDocInsert(ie, ie.data, 'input:insertText', true);
        }
      });
      addListener(el, 'paste', (rawEv) => {
        const ce = rawEv as ClipboardEvent;
        if (
          !(ce.clipboardData?.getData('text/html') ?? '').includes(
            'data-editor-fragment='
          )
        ) {
          handleEmptyDocInsert(
            ce,
            ce.clipboardData?.getData('text/plain') ?? '',
            'clipboard:paste',
            false
          );
        }
      });

      const foreignSurfaces = createForeignSurfaceRegistry();
      const extReal = externalTextRuntime.real;
      if (extReal) {
        onCleanup(extReal.attach(el, foreignSurfaces));
        extReal.setReadOnly(effectiveReadOnlyRef.current);
      }

      const resolvedScrollContainer = resolveScrollContainer(
        el,
        propsRef.current.scrollContainer,
        effectiveVirtualize
      );
      hostState.resolvedScrollContainer = resolvedScrollContainer;

      if (
        prevAct[0] === editor &&
        prevAct[2] === root &&
        reviveEditorView(editor)
      ) {
        effectiveReadOnlyRef.current = computeEffectiveReadOnly(
          editor,
          ownDomHostPortRef.current,
          propsRef.current.readOnly,
          isPreviewOnlyRef.current
        );
        bumpRender((v) => v + 1);
      }

      const hasCustomRendering = () =>
        liveRef.current.needsRegistry ||
        Boolean(propsRef.current.unknownWidget) ||
        hasLivePlaceholder() ||
        Boolean(compiledDecorationsRef.current?.hasAny);
      const getPredOpts = (
        includePlaceholder = true,
        wrapNode = liveRef.current.widgetMap[3]
      ) =>
        widgetOptions(
          propsRef.current,
          compiledDecorationsRef.current?.decoratedBlockIndices,
          includePlaceholder && hasLivePlaceholder(),
          wrapNode
        );
      const isFastWidgets = () =>
        !hasCustomRendering() && !propsRef.current.domSpec?.element;

      const mountedHandle = mountEditor(el, editor, {
        ...propsRef.current,
        adopt: true,
        decorations:
          typeof propsRef.current.decorations === 'function'
            ? propsRef.current.decorations
            : undefined,
        domSpec: buildDomSpec(
          liveRef.current.overlay,
          editor,
          customMarks,
          () => propsRef.current,
          true,
          (path) => externalTextRuntime.real?.hasEntryAtLeafPath(path) ?? false
        ),
        foreignSurfaces,
        inspect,
        ...overlaysHost?.pagedMountOpts,
        nestedRoots:
          nestedRoots &&
          ((ctx) =>
            nestedRoots({
              ...ctx,
              hadOwnFocus: () => hostState.hadOwnFocus,
              nested: isNestedContentRoot,
              nodeSelectionFocus: propsRef.current.nodeSelectionFocus,
              pointerDownInEditableRef,
              setSuppressProjectedSelChange,
            } as any)),
        placeholder: hasLivePlaceholder()
          ? undefined
          : propsRef.current.placeholder,
        readOnly: effectiveReadOnlyRef.current,
        root,
        runtimeDecoratorOps: overlays?.runtimeDecoratorOps,
        get scrollContainer() {
          return propsRef.current.scrollContainer ?? resolvedScrollContainer;
        },
        toroidal,
        virtualize: effectiveVirtualize,
        widgetHooks: {
          ...buildSharedWidgetHookPreds(
            editor,
            root,
            getLiveMap,
            () => getPredOpts(true, true),
            isFastWidgets
          ),
          adoptElement: adoptReactElement,
          applyStaticContent: setStaticContent,
          createHoleTracker: createWidgetHoleTracker,
          ensureVoidSpacer: ensureVoidWidgetSpacer,
          hasWidgets: () =>
            getLiveMap().size > 0 ||
            Boolean(registry && editor.kit.components?.size) ||
            hasDynamicWidgetPreds(editor, getPredOpts(true)),
          isCleanTextOnlyWidget: (nodeEl) => {
            if (hasCustomRendering()) return false;
            const cfg = getLiveMap().get(nodeEl.type);
            return Boolean(cfg && !isLazyWidget(cfg));
          },
          isFrameworkNode: isReactOwnedDomNode,
          onHoleAdded: (hole) => {
            dirtyStructural = true;
            handleHole(hole, false);
          },
          onHoleRemoved: (key) => {
            dirtyStructural = true;
            st.clr.delete(key);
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
          onHoleUpdated: (hole) => {
            if (
              !dirtyStructural &&
              st.holes[0] === editor &&
              isCleanContentWidgetStable(
                st.holes[1].get(hole.key),
                hole,
                getLiveMap(),
                hasCustomRendering()
              )
            ) {
              return;
            }
            handleHole(hole, true);
            dirtyUpdated.push(hole);
          },
          onSyncHoles: (nextHoles) => {
            const hasPrev = st.holes[0] === editor;
            const prevMap = hasPrev ? st.holes[1] : EMPTY_MAP;
            const curPortal = liveRef.current.portalState;
            const canFast =
              !dirtyStructural &&
              hasPrev &&
              prevMap.size === nextHoles.size &&
              curPortal.editor === editor &&
              curPortal.map.size === nextHoles.size &&
              !propsRef.current.unknownWidget &&
              !hasLivePlaceholder() &&
              !compiledDecorationsRef.current?.hasAny;
            if (canFast && !dirtyUpdated.length) return;
            const liveMap = getLiveMap();
            const commitHoles = (map: Map<NodeKey, WidgetHoleInfo>) =>
              setPortalState((prev) => ({ ...prev, editor, map }));
            if (
              canFast &&
              dirtyUpdated.every((v) => {
                const p = prevMap.get(v.key);
                return (
                  nextHoles.get(v.key) === v &&
                  p?.container === v.container &&
                  p.node.type === v.node.type &&
                  st.mounted.has(v.container)
                );
              })
            ) {
              let needSync = false;
              for (const v of dirtyUpdated.splice(0)) {
                st.holes[1].set(v.key, v);
                if (!portalHoleStore[1](v.key)) needSync = true;
              }
              if (needSync) commitHoles(new Map(st.holes[1]));
              return;
            }
            dirtyStructural = false;
            dirtyUpdated.length = 0;
            const hasCustom = hasCustomRendering();
            const merged = new Map<NodeKey, WidgetHoleInfo>();
            let changed = !hasPrev || prevMap.size !== nextHoles.size;
            for (const [k, v] of nextHoles) {
              const p = prevMap.get(k);
              if (
                p &&
                (sameHole(p, v) ||
                  isCleanContentWidgetStable(p, v, liveMap, hasCustom))
              ) {
                merged.set(k, p);
              } else {
                changed = true;
                if (!handledHoles.has(v)) adoptHole(v);
                merged.set(k, v);
              }
            }
            if (!changed) return;
            st.holes = [editor, new Map(merged)];
            syncHolesReady(st.holes[1], liveMap);
            commitHoles(merged);
          },
          openSliceCursor: openWidgetSliceCursor,
          renderWidgetStatic: (node, childrenHtml) =>
            renderStaticWidget(getLiveMap(), node, childrenHtml),
          stripHostChildren: stripStrayWidgetHostChildren,
          stripPortalText: stripStrayWidgetPortalTextNodes,
          syncContentReadOnly: syncWidgetContentReadOnly,
          widgetTypes: () => {
            getLiveMap();
            return isFastWidgets() ||
              !hasDynamicWidgetPreds(editor, getPredOpts(false))
              ? liveRef.current.widgetMap[2]
              : undefined;
          },
        },
      });
      hostState.handle = mountedHandle;
      const unregisterRoot = registerMountedRootEditable(
        editor,
        root ?? 'main',
        mountedHandle
      );
      if (st.holes[0] !== editor || !st.holes[1].size) {
        syncHolesReady(
          st.holes[0] === editor ? st.holes[1] : EMPTY_MAP,
          getLiveMap()
        );
      }
      if (prevAct[0] === editor && prevAct[2] === root) prevAct[1].clear();
      // Register in bubble phase after mountEditor so dom/input updates composition state and commits first.
      addListener(el, 'compositionstart', syncCompositionInjects);
      addListener(el, 'compositionend', () => {
        setComposing(false);
        syncCompositionInjects();
        if (pendingPlaceholderFlush || isPreviewOnlyRef.current) {
          pendingPlaceholderFlush = false;
          queueMicrotask(flushAndSync);
        }
        liveRef.current.overlay?.onCompositionEnd(hostState);
      });

      const activateLazyWidgetsAtSelection = () => {
        const sel = editor.read.selection();
        const liveMap = getLiveMap();
        const holes =
          sel?.kind === 'text' && sel.root === root && liveMap.size
            ? mountedHandle.getActiveHoles?.()
            : null;
        if (!holes?.size || sel?.kind !== 'text') return;
        for (const p of sel.focus === sel.anchor
          ? [sel.anchor.path]
          : [sel.anchor.path, sel.focus.path]) {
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
            const hole = key !== null ? holes.get(key) : undefined;
            if (hole && key !== null) activateLazyKey(key, hole.container);
          }
        }
      };

      if (boundaryController && hiddenBoundaryRegistry) {
        boundaryRuntime = boundaryController({
          ...mountCtx,
          getLiveWidgetMap: getLiveMap,
          handle: mountedHandle,
          hiddenBoundaryRegistry,
          isPagedVirtualized,
          resolvedScrollContainer,
        });
      }
      activateLazyWidgetsAtSelection();
      extReal?.setHandle(mountedHandle);

      const interactions = propsRef.current.interactions?.({
        ...mountCtx,
        activateLazyWidgetsAtSelection,
        getNsf: () =>
          resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus),
        hasExtendedReveal: () =>
          Boolean(
            extReal ||
            hiddenBoundaryRegistry?.entries.size ||
            propsRef.current.viewport ||
            liveRef.current.overlay?.isPagedVirtualizedRef.current
          ),
        mountedHandle,
        overlaysHost,
        ownDomHostPortRef,
      });
      if (!interactions) {
        ownDomHostPortRef.current = editor.getPort(DOMHostPort);
      }

      onCleanup(
        editor.subscribeCommit((commit) => {
          extReal?.commit(commit);
          interactions?.onCommit(commit);
          if (commit.sessionSwapped) {
            clearObserved();
            st.clr.clear();
            boundaryRuntime?.resetOmittedChildren();
          }
          if (commit.kitChanged) bumpRender((v) => v + 1);
          const docOrSwap = commit.docChanged || commit.sessionSwapped;
          if (hasLivePlaceholder() && docOrSwap) {
            const nextEmpty = isSingleEmptyDefaultBlock(editor, root);
            if (nextEmpty !== prevEmptyPlaceholder) {
              prevEmptyPlaceholder = nextEmpty;
              scheduleFlush();
            }
          }
          if (docOrSwap) liveRef.current.overlay?.refreshDocument();
          if (commit.selectionChanged || docOrSwap || commit.kitChanged) {
            activateLazyWidgetsAtSelection();
            boundaryRuntime?.handleCommit(commit);
          }
        })
      );

      registry?.subscribeWrappers(editor, onCleanup, () => {
        if (handleRef.current === mountedHandle) scheduleFlush();
      });
      overlaysHost?.attachDrop();
      handleRef.current = mountedHandle;
      propsRef.current.onMounted?.(mountedHandle);

      const resetPortalTracking = (resetState: boolean) => {
        st.clr.clear();
        st.pend.clear();
        st.prevAct = EMPTY_MAP;
        st.holes = [editor, new Map()];
        if (resetState) {
          setPortalState((prev) =>
            st.gen === mountGen ? emptyPortalState(editor) : prev
          );
        }
      };

      return () => {
        contractDisposed = true;
        ac.abort();
        for (const fn of cleanups) fn();
        boundaryRuntime?.cleanup();
        boundaryRuntime = null;
        overlaysHost?.cleanup();
        interactions?.dispose();
        ownDomHostPortRef.current = null;
        setMountedEditable((prev) => (prev === el ? null : prev));
        if (liveRef.current.shared?.current === el) {
          liveRef.current.shared.current = null;
        }
        assignRef(propsRef.current.editableRef, null);
        clearObserved();
        clearLazyIo(st);
        handleRef.current = null;

        const preserveForActivity = el.isConnected;
        if (preserveForActivity) {
          st.act = [
            editor,
            new Map(readCurrentHoles(st, editor, liveRef.current.portalState)),
            root,
          ];
        }
        propsRef.current.onMounted?.(null);
        const wasFocused = isTargetInEl(el, el.ownerDocument.activeElement);
        let eventRoot: Node | null = null;
        if (wasFocused) {
          for (let cur = el.parentNode; cur; cur = cur.parentNode) {
            if (
              Object.keys(cur).some((k) =>
                /^(_reactListening|__reactContainer\$)/.test(k)
              )
            ) {
              eventRoot = cur;
              break;
            }
          }
        }
        unregisterRoot();
        mountedHandle.destroy();
        interactions?.afterDestroy();
        pagedWidgetPinsRef.current.clear();
        clearAttrs(el, CLEANUP_ATTRS);

        if (!preserveForActivity) {
          el.replaceChildren();
          resetPortalTracking(true);
        } else {
          // React 19 runs ref cleanup before detaching; distinguish true unmounts from <Activity mode="hidden">.
          queueMicrotask(() => {
            if (el.isConnected) return;
            el.replaceChildren();
            const doc = el.ownerDocument;
            if (
              wasFocused &&
              eventRoot?.isConnected &&
              typeof FocusEvent === 'function' &&
              (!doc.activeElement ||
                doc.activeElement === doc.body ||
                doc.activeElement === doc.documentElement)
            ) {
              eventRoot.dispatchEvent(
                new FocusEvent('focusout', { bubbles: false })
              );
            }
            if (st.gen === mountGen) {
              st.act = [null, new Map(), undefined];
              resetPortalTracking(false);
            }
          });
        }
      };
    },
    [
      activateLazyKey,
      boundaryController,
      bumpRender,
      compiledDecorationsRef,
      customMarks,
      editor,
      effectiveVirtualize,
      externalTextRuntime,
      frozenMarkup,
      handleRef,
      hiddenBoundaryRegistry,
      inspect,
      internalEditableRef,
      isComposingRef,
      isNestedContentRoot,
      isPagedVirtualized,
      nestedRoots,
      overlays,
      pagedWidgetPinsRef,
      pointerDownInEditableRef,
      portalHoleStore,
      registry,
      root,
      setMountedEditable,
      syncNativeInjectNodePropsRef,
      toroidal,
    ]
  );

  useLayoutEffect(() => {
    const st = getSurfaceState(stRef, editor);
    const nextRoot = scrollContainer ?? null;
    if (
      !internalEditableRef.current ||
      st.ioRoot === nextRoot ||
      !st.obs.size
    ) {
      st.ioRoot = nextRoot;
      return undefined;
    }
    st.io?.disconnect();
    st.ioRoot = nextRoot;
    const nextIo = makeLazyIo(st, nextRoot, activateLazyKey);
    st.io = nextIo;
    if (!nextIo) return undefined;
    for (const c of st.obs) nextIo.observe(c);
    return () => {
      if (st.io === nextIo) {
        nextIo.disconnect();
        clearLazyIo(st);
      }
    };
  }, [activateLazyKey, editor, internalEditableRef, scrollContainer]);

  const markReadOnlyRef = useRef(effectiveReadOnly);
  const prevWidgetsRef = useRef<readonly [typeof components, typeof widgets]>([
    components,
    widgets,
  ]);
  useLayoutEffect(() => {
    const st = getSurfaceState(stRef, editor);
    const handle = handleRef.current;
    if (
      !shallowEqualWidgets(prevWidgetsRef.current[1], widgets) ||
      !shallowEqualWidgets(prevWidgetsRef.current[0], components)
    ) {
      prevWidgetsRef.current = [components, widgets];
      handle?.flush?.();
    }
    if (!handle) {
      st.lastHandle = null;
      return;
    }
    if (st.lastHandle !== handle) {
      st.lastHandle = handle;
      return;
    }
    handle.updateOptions?.({
      attributes,
      className,
      decorations: highlightDecorations,
      nodeSelectionFocus,
      onPasteResult: props.onPasteResult,
      onSemanticClick: props.onSemanticClick,
      placeholder: hasRenderPlaceholder ? undefined : placeholder,
      readOnly: effectiveReadOnly,
      spellCheck,
      stages: props.stages,
    });
    if (
      customMarks &&
      markReadOnlyRef.current !== effectiveReadOnly &&
      !isComposingRef.current
    ) {
      handle.flush();
    }
    markReadOnlyRef.current = effectiveReadOnly;
    syncNativeInjectNodePropsRef.current?.(true);
  }, [
    attributes,
    className,
    components,
    customMarks,
    editor,
    effectiveReadOnly,
    effectiveVirtualize,
    handleRef,
    hasRenderPlaceholder,
    highlightDecorations,
    isComposingRef,
    nodeSelectionFocus,
    placeholder,
    props.onPasteResult,
    props.onSemanticClick,
    props.stages,
    readOnly,
    root,
    spellCheck,
    syncNativeInjectNodePropsRef,
    widgets,
  ]);

  const activeHoles: ReadonlyMap<NodeKey, WidgetHoleInfo> =
    portalState.editor === editor ? portalState.map : EMPTY_MAP;
  const firstBlock = hasRenderPlaceholder
    ? editor.read.children(root)[0]
    : undefined;
  const firstBlockKey = firstBlock ? editor.read.key(firstBlock, root) : null;
  const resolvedRenderPlaceholder =
    typeof renderPlaceholder === 'function'
      ? renderPlaceholder
      : defaultRenderPlaceholder;
  const showCustomPlaceholder = Boolean(
    placeholder && isEmptyForPlaceholder && !isComposingPlaceholder
  );
  const portals: React.ReactElement[] = [];
  let placeholderMountedInHole = false;
  const mountedKeys = props.viewport?.mountedKeys;

  const portalSlotEnv = useMemo<PortalSlotEnv>(
    () => [
      portalHoleStore,
      onPortalMountChange,
      overlays?.DecoratedBlockPortal,
      registry?.syncRegistryHost,
    ],
    [
      onPortalMountChange,
      overlays?.DecoratedBlockPortal,
      portalHoleStore,
      registry?.syncRegistryHost,
    ]
  );

  for (const [key, hole] of activeHoles) {
    if (mountedKeys && !mountedKeys.has(key)) {
      const path = resolveNodePath(editor, hole.node, key, root);
      const owner =
        path && path.length > 1 ? editor.read.key([path[0]], root) : null;
      if (!owner || !mountedKeys.has(owner)) continue;
    }
    if (
      skipTableHole(
        editor,
        root,
        registry,
        hole,
        widgetMap,
        Boolean(components?.['*'])
      )
    ) {
      continue;
    }
    const [cfg, isUnknown] = classifyHoleWidget(
      editor,
      hole,
      widgetMap,
      unknownElementWidget !== null,
      registry
    );
    const comp = isUnknown
      ? unknownElementWidget
      : (cfg?.component ??
        (registry
          ? registry.resolveFallbackWidget(
              activeKit,
              hole.node.type,
              needsRegistry,
              hasRenderPlaceholder
            )
          : null) ??
        NativeBlockContent);
    if (!comp) continue;
    const lazyWidget = isLazyWidget(cfg);
    if (lazyWidget && !portalState.activatedLru.has(key)) continue;
    const bd = overlay?.getBlockDeco(hole, key);
    const isPh = Boolean(
      hasRenderPlaceholder &&
      firstBlock &&
      ((firstBlockKey !== null && key === firstBlockKey) ||
        hole.node === firstBlock)
    );
    if (isPh) placeholderMountedInHole = true;
    const ph: PlaceholderSlotConfig | undefined = isPh
      ? {
          disableDefaultStyles,
          placeholder,
          renderPlaceholder: resolvedRenderPlaceholder,
          showPlaceholder: showCustomPlaceholder,
        }
      : undefined;
    const gen =
      portalState.redrawAllGen +
      (portalState.redrawKeyGens.size
        ? (portalState.redrawKeyGens.get(String(key)) ?? 0)
        : 0);
    const ownsPh = registry?.ownsPlaceholder(comp) ?? false;
    const reg = needsRegistry || ownsPh;
    portals.push(
      <PortalSlot
        comp={comp}
        deco={bd?.[0]}
        editor={editor}
        env={portalSlotEnv}
        gen={gen}
        hole={hole}
        idx={bd?.[1]}
        key={`${String(key)}:${getPortalContainerId(hole.container)}`}
        kit={activeKit}
        ownsPh={ownsPh}
        ph={ph}
        reg={reg}
        ro={effectiveReadOnly}
      />
    );
  }

  useLayoutEffect(() => {
    const st = getSurfaceState(stRef, editor);
    const el = mountedEditable ?? internalEditableRef.current;
    if (!el) return;
    const last = st.lastReady;
    if (
      !st.pend.size &&
      el.getAttribute('data-editor-portals-ready') === 'true' &&
      last[0] === editor &&
      last[1] === portalState.map &&
      last[2] === widgetMap
    ) {
      return;
    }
    st.lastReady = [editor, portalState.map, widgetMap];
    syncPortalReady(
      st,
      editor,
      root,
      registry,
      Boolean(propsRef.current.unknownWidget),
      el,
      readCurrentHoles(st, editor, portalState),
      widgetMap
    );
  }, [
    compiledDecorations,
    editor,
    internalEditableRef,
    mountedEditable,
    portalState,
    registry,
    root,
    showCustomPlaceholder,
    widgetMap,
  ]);

  if (
    showCustomPlaceholder &&
    !placeholderMountedInHole &&
    mountedEditable &&
    placeholder
  ) {
    portals.push(
      createElement(NativeBlockPlaceholderPortal, {
        attachKey: `${root ?? 'main'}:${renderTick}`,
        disableDefaultStyles,
        editable: mountedEditable,
        key: `__native-block-placeholder__:${root ?? 'main'}`,
        placeholder,
        renderPlaceholder: resolvedRenderPlaceholder,
      })
    );
  }

  const [beforeEditableSlots, afterEditableSlots, caretSlots, wrapContent] =
    useMemo(() => {
      void activeKit;
      void renderTick;
      if (isNestedContentRoot) return [[], [], [], []] as const;
      const renderSlots = (name: string) =>
        collectPluginSlotComponents(editor, name).map(
          ({ component: Comp, key }) => {
            const Slot = name === 'caret' ? CaretSlot : SlotComponentHost;
            return (
              <WidgetErrorBoundary key={key}>
                <Slot
                  Comp={Comp}
                  editableRef={internalEditableRef}
                  editor={editor}
                  key={`${key}:${getSlotComponentId(Comp)}`}
                />
              </WidgetErrorBoundary>
            );
          }
        );
      return [
        renderSlots('beforeEditable'),
        renderSlots('afterEditable'),
        renderSlots('caret'),
        collectPluginSlotComponents(editor, 'wrapContent', true),
      ] as const;
    }, [
      activeKit,
      editor,
      internalEditableRef,
      isNestedContentRoot,
      renderTick,
    ]);

  const rawTab = props.tabIndex ?? attributes?.tabIndex;
  const tabIndex =
    rawTab !== undefined && Number.isFinite(Number(rawTab))
      ? Number(rawTab)
      : undefined;

  let editableNode: React.ReactElement = (
    <div
      role="textbox"
      aria-multiline="true"
      {...attributes}
      aria-readonly={effectiveReadOnly ? 'true' : undefined}
      className={withEditorClass(className)}
      contentEditable={effectiveReadOnly ? 'false' : 'true'}
      // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] Renders sanitized editable initial HTML from platejs/core for zero-blank-frame SSR adoption; React never reconciles inner contenteditable fibers.
      dangerouslySetInnerHTML={frozenMarkup[4]}
      data-editor="true"
      data-editor-focused={String(isEditorFocused)}
      data-editor-paged-virtualized={isPagedVirtualized ? 'true' : undefined}
      data-editor-root={root ?? 'main'}
      data-editor-virtualized={
        effectiveVirtualize && !isPagedVirtualized ? 'true' : undefined
      }
      data-placeholder={hasRenderPlaceholder ? undefined : placeholder}
      onBlur={props.onBlur}
      onDragLeave={props.onDragLeave}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onFocus={props.onFocus}
      onKeyDown={props.onKeyDown}
      ref={editableRefCallback}
      spellCheck={spellCheck}
      style={
        effectiveVirtualize && !scrollContainer && !wrapContent.length
          ? {
              maxHeight: `${props.viewportHeightPx ?? 600}px`,
              overflowY: 'auto',
              position: 'relative',
              ...props.style,
            }
          : props.style
      }
      suppressHydrationWarning
      tabIndex={tabIndex}
    />
  );

  const bridgeSync = overlay?.renderBridgeSync();
  if (bridgeSync) {
    editableNode = createElement(Fragment, null, editableNode, bridgeSync);
  }
  for (const { component: Wrapper, key } of wrapContent) {
    editableNode = createElement(Wrapper, { key }, editableNode);
  }

  const rendererContextValue = useMemo(
    () => ({
      PlateViewComponent: PlateView,
      components,
      domSpec,
      drivers: {
        dragRuntime: props.dragRuntime,
        highlights: props.highlights,
        peerViews: props.peerViews,
        stages: props.viewStages,
        toroidal,
      },
      renderPlaceholder,
      root,
      rootComponent: props.rootComponent,
      unknownWidget,
      widgets,
    }),
    [
      components,
      domSpec,
      props.dragRuntime,
      props.highlights,
      props.peerViews,
      props.rootComponent,
      props.viewStages,
      renderPlaceholder,
      root,
      toroidal,
      unknownWidget,
      widgets,
    ]
  );

  return wrapProviders(
    [
      props.inspect && [EditorInspectorContext.Provider, props.inspect],
      [ViewEditableContext.Provider, mountedEditable],
      hiddenBoundaryRegistry && [
        HiddenBoundaryRegistryContext.Provider,
        hiddenBoundaryRegistry,
      ],
      [LazyExternalTextBridgeContext.Provider, externalTextRuntime],
      portalViewDispatcher && [
        PortalViewDispatcherContext.Provider,
        portalViewDispatcher,
      ],
      [PlateViewRenderersContext.Provider, rendererContextValue],
    ],
    createElement(
      Fragment,
      null,
      ...beforeEditableSlots,
      editableNode,
      overlay?.renderInactive(mountedEditable) ?? null,
      ...afterEditableSlots,
      registry && customMarks && mountedEditable
        ? createElement(registry.ReactMarkPortals, {
            editable: mountedEditable,
            editor,
            readOnly: effectiveReadOnly,
          })
        : null,
      ...caretSlots,
      wrapProviders(
        [
          (isNestedContentRoot || isPagedVirtualized) && [
            PaginationViewportBridgeContext.Provider,
            null,
          ],
          [EditorReadOnlyContext.Provider, effectiveReadOnly],
          (effectiveReadOnly || isNestedContentRoot || portals.length > 0) && [
            PortalReadOnlyContext.Provider,
            effectiveReadOnly,
          ],
          (isNestedContentRoot || portals.length > 0) && [
            PortalPlaceholderContext.Provider,
            undefined,
          ],
        ],
        portals
      )
    )
  );
}
