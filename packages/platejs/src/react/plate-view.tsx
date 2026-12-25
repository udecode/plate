import React, {
  createContext,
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
  type CompiledPlugins,
  componentFacet,
  DOMHostPort,
  type Editor,
  facet,
  injectFacet,
  type NodeKey,
  type Path,
  slotFacet,
  subscribeEditorViewState,
  type TextNode,
  isEditorFocused,
  isEditorViewing,
  nodeKey,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { getOrInit, isFunction, isString } from '../core/plugin-utils';
import { setEditorViewComposing } from '../core/view-composition';
import type { DOMSpec, MountedEditorHandle, WidgetHoleInfo } from '../dom';
import {
  ATTR_NODE_KEY,
  getAttr,
  hasAttr,
  withEditorClass,
} from '../dom/dom-tree';
import { createForeignSurfaceRegistry } from '../dom/foreign-surface';
import { mountEditor } from '../dom/mount';
import { useEditor, useEditorKit, usePlateEditableRef } from './context';
import { PaginationViewportBridgeContext } from './pagination-bridge';
import {
  assignRef,
  type ChromeStateBridge,
  clearAttrs,
  EditorInspectorContext,
  EditorReadOnlyContext,
  EditorViewFeatures,
  EMPTY_MARK_HOSTS,
  hasAnyNodeWrappers,
  HiddenBoundaryRegistryContext,
  type HydrationBridgeLike,
  isTargetInEl,
  isUnknownPreservedElement,
  type MarkHostSnapshot,
  type MarkHostStoreLike,
  type NativeViewFacetCtx,
  normalizeRoot,
  notifySetSafe,
  type OverlayStateLike,
  type PlateViewProps,
  PlateViewRenderersContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  PortalViewDispatcherContext,
  recoverFocusedSpacer,
  type ResolvedViewProps,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  sameMarkHostSnap,
  subscribeSet,
  syncAttr,
  VIEW_FACET_KIND,
  type ViewOverlaysHostStateLike,
  viewRangeDecorations,
} from './plate-view-shared';
import { isReactOwnedDomNode, syncWidgetHostElementAttr } from './widget-host';
import {
  attachConfiguredMarks,
  buildSharedWidgetHookPreds,
  compileWidgetMap,
  ConfiguredWrapWidget,
  hasDynamicWidgetPreds,
  NativeBlockContent,
  renderInitialEditableHtml,
  shallowEqualObj,
  subscribeConfiguredWrappers,
} from './widget-map';
import {
  getPortalContainerId,
  type PortalHoleStore,
  PortalSlot,
  type PortalSlotEnv,
  sameHole,
  wrapProviders,
} from './widget-portals';
import type { BoundWidgetConfig } from './widgets';

export {
  EditorInspectorContext,
  ElementContext,
  type ElementContextValue,
  type PlateViewProps,
} from './plate-view-shared';

export const ViewEditableContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);

const CLEANUP_ATTRS =
  'virtualized paged-virtualized viewport-selection portals-pending portals-ready'
    .split(' ')
    .map((s) => `data-editor-${s}`);
const DIV_FWD_KEYS =
  'onBlur onDragLeave onDragOver onDrop onFocus onKeyDown spellCheck'.split(
    ' '
  );
const EMPTY_MAP: ReadonlyMap<any, any> =
  /*#__PURE__*/
  new Map();
const EMPTY_HTML = { __html: '' } as const;
const NOOP = () => {};
const NOOP_SUB = () => NOOP;
const RET_TRUE = () => true;
const RET_FALSE = () => false;
const valBox = <T,>(v: T) => {
  const b = {
    set(next: T) {
      b.v = next;
    },
    v,
  };
  return b;
};

function createMarkHostStore(): MarkHostStoreLike & {
  readonly publish: (hosts: readonly HTMLElement[], version: number) => void;
} {
  let snap: MarkHostSnapshot = EMPTY_MARK_HOSTS;
  const ls = new Set<() => void>();
  return {
    getSnapshot: () => snap,
    publish(hosts, version) {
      if (!sameMarkHostSnap(snap, hosts, version)) {
        snap = { hosts, version };
        notifySetSafe(ls);
      }
    },
    subscribe: (l) => subscribeSet(ls, l),
  };
}

const emptyPortalState = (editor: Editor) => ({
  editor,
  map: EMPTY_MAP as ReadonlyMap<NodeKey, WidgetHoleInfo>,
  redrawAllGen: 0,
  redrawKeyGens: EMPTY_MAP as ReadonlyMap<string, number>,
});

const setPortalsReady = (el: HTMLElement, ready: boolean) => {
  syncAttr(el, CLEANUP_ATTRS[3], ready ? null : 'true');
  syncAttr(el, CLEANUP_ATTRS[4], ready ? 'true' : null);
};

const syncViewportCulledHoles = (
  holes: ReadonlyMap<NodeKey, WidgetHoleInfo>,
  isCulled: (key: NodeKey, hole: WidgetHoleInfo) => boolean
) => {
  for (const [key, hole] of holes) {
    const host = hole.container.parentElement?.hasAttribute('data-widget-key')
      ? hole.container.parentElement
      : hole.container;
    if (isCulled(key, hole)) {
      host.setAttribute('data-viewport-culled', 'true');
      host.style.display = 'none';
    } else if (host.hasAttribute('data-viewport-culled')) {
      host.removeAttribute('data-viewport-culled');
      host.style.removeProperty('display');
    }
  }
};
const computeEffectiveRo = (
  editor: Editor,
  port: unknown,
  ro: boolean | undefined,
  preview?: boolean
) => {
  if (ro) return true;
  const ie = EDITOR_INTERNALS.get(editor);
  return (preview ?? Boolean(ie?.getActiveProjectionMode?.()))
    ? false
    : Boolean(
        (ie?.isReadOnly?.(port ?? undefined) ?? editor.state.readOnly) ||
        isEditorViewing(editor)
      );
};

const hasPlaceholderUi = (p: {
  readonly editableChrome?: unknown;
  readonly placeholder?: string;
  readonly renderPlaceholder?: unknown;
}) =>
  Boolean(
    p.editableChrome &&
    (isFunction(p.renderPlaceholder) ||
      (isString(p.placeholder) && p.placeholder.length > 0))
  );

const getSlotDecoOps = (editor: Editor) =>
  facet(editor, slotFacet).get('runtimeDecorators')?.[0]?.component as
    | import('../dom').MountOptions['runtimeDecoratorOps']
    | undefined;

const buildDomSpec = (
  overlay: OverlayStateLike | undefined,
  editor: Editor,
  getProps: () => ResolvedViewProps,
  live: boolean,
  skipLeaf?: (path: Path) => boolean
): DOMSpec => {
  const ops = () => getSlotDecoOps(editor);
  const baseSpec: DOMSpec = live
    ? {
        get element() {
          return getProps().domSpec?.element;
        },
        get leaf() {
          return getProps().domSpec?.leaf;
        },
      }
    : { ...getProps().domSpec };
  if (overlay) {
    return overlay.decorateDomSpec(baseSpec, getProps, ops, live, skipLeaf);
  }
  let rtCache: DOMSpec['decorateTextLeaf'] | null | undefined;
  return Object.defineProperties(baseSpec, {
    decorateTextLeaf: {
      enumerable: true,
      get() {
        const base =
          getProps().domSpec?.decorateTextLeaf ??
          (rtCache ??= ops()?.createTextLeaf(editor, getProps().root) ?? null);
        const tr = viewRangeDecorations.get(editor);
        return base || tr
          ? (leaf: TextNode, path: Path) => {
              if (skipLeaf?.(path)) return [];
              const a = base?.(leaf, path);
              const b = tr?.(leaf, path);
              return !b?.length ? (a ?? []) : a?.length ? [...a, ...b] : b;
            }
          : undefined;
      },
    },
    renderDecoratedLeaf: {
      enumerable: true,
      get: () => ops()?.renderLeaf ?? viewRangeDecorations.get(editor)?.render,
    },
  });
};

interface SurfaceState {
  a: [Editor | null, Map<NodeKey, WidgetHoleInfo>, string | undefined];
  g: number;
  h: [Editor, Map<NodeKey, WidgetHoleInfo>];
  l: MountedEditorHandle | null;
  m: WeakSet<HTMLElement>;
  pw: readonly [
    ResolvedViewProps['components'],
    PlateViewProps['widgets'],
    ResolvedViewProps['widgetConfigs'],
    NonNullable<ResolvedViewProps['domSpec']>['element'],
    NonNullable<ResolvedViewProps['domSpec']>['leaf'],
  ];
  ro: boolean;
}

const getSt = (ref: React.RefObject<SurfaceState | null>, editor: Editor) =>
  (ref.current ??= {
    a: [null, new Map(), undefined],
    g: 0,
    h: [editor, new Map()],
    l: null,
    m: new WeakSet(),
    pw: [] as unknown as SurfaceState['pw'],
    ro: false,
  });

const compileWidgets = (
  editor: Editor,
  kit: CompiledPlugins,
  registry: ResolvedViewProps['registry'],
  opts: Pick<ResolvedViewProps, 'components' | 'widgetConfigs' | 'widgets'>
) => {
  const map = compileWidgetMap(
    kit,
    editor.state.schema,
    registry,
    opts.widgets,
    opts.components,
    opts.widgetConfigs
  );
  return [
    kit,
    map,
    map.size && !(registry && map.has('table'))
      ? new Set(map.keys())
      : undefined,
    hasAnyNodeWrappers(editor),
  ] as const;
};

const readHoles = (
  st: SurfaceState,
  editor: Editor,
  ps: ReturnType<typeof emptyPortalState>
) => (st.h[0] === editor ? st.h[1] : ps.editor === editor ? ps.map : EMPTY_MAP);

const sameFeature = (
  a: NativeViewFacetCtx['features'][number],
  b: NativeViewFacetCtx['features'][number],
  full = false
): boolean =>
  a === b ||
  (((a.overlayKey !== undefined && a.overlayKey === b.overlayKey) ||
    Boolean(
      a.name &&
      a.name === b.name &&
      (a.mount === b.mount ||
        (a.optionsKey !== undefined && a.optionsKey === b.optionsKey))
    )) &&
    (!full ||
      (a.wrap === b.wrap &&
        a.createHiddenBoundaryRegistry === b.createHiddenBoundaryRegistry &&
        shallowEqualObj(a.mountOptions, b.mountOptions))));

function useViewSession(input: PlateViewProps) {
  const editor = useEditor();
  const kit = useEditorKit(editor);
  const ext = EDITOR_INTERNALS.get(editor)?.getPlugins?.() ?? kit ?? undefined;
  const shared = useContext(EditorViewFeatures);
  const rawFeatures =
    shared && input.features
      ? [...shared, ...input.features]
      : (shared ?? input.features);
  const [curFeat, setCurFeat] = useState(rawFeatures);
  const sameFeat =
    curFeat === rawFeatures ||
    Boolean(
      curFeat &&
      rawFeatures &&
      curFeat.length === rawFeatures.length &&
      curFeat.every((f, i) => sameFeature(f, rawFeatures[i], true))
    );
  if (!sameFeat) setCurFeat(rawFeatures);
  const activeFeatures = sameFeat ? curFeat : rawFeatures;

  const { domSpec, nodeViews } = input;
  const [native, compiledNodeViews] = useMemo(() => {
    let c: NativeViewFacetCtx | null = null;
    const ensure = (): NativeViewFacetCtx =>
      (c ??= {
        dom: {},
        features: [],
        leaf: domSpec?.leaf,
        portals: [],
        widgets: new Map(),
      });
    if (ext?.facetValues.size) {
      for (const tok of ext.facetValues.keys()) {
        (tok as any)[VIEW_FACET_KIND]?.(ext.getFacet(tok), ensure(), editor);
      }
    }
    for (const f of activeFeatures ?? []) {
      const ctx = ensure();
      ctx.features.push(f);
      if (f.createHiddenBoundaryRegistry) {
        ctx.createHiddenBoundaryRegistry = f.createHiddenBoundaryRegistry;
      }
    }
    const pre = c as NativeViewFacetCtx | null;
    pre?.features.forEach((f) => f.configure?.(pre, editor));
    if (ext && !(c as NativeViewFacetCtx | null)?.portals.length) {
      attachConfiguredMarks(ext, editor, ensure);
    }
    const out = c as NativeViewFacetCtx | null;
    if (!out && !nodeViews?.length) return [null, null] as const;
    const dom = out?.dom ?? ({} as Record<string, (n: any, p: Path) => any>);
    const widgetConfigs =
      out?.widgets ?? new Map<string, BoundWidgetConfig<any>>();
    for (const { chrome, eager, node, renderStatic, spec } of nodeViews ?? []) {
      const t = isString(node) ? node : node.key;
      dom[t] = spec;
      if (chrome) {
        widgetConfigs.set(t, {
          component: chrome,
          eager: eager !== false,
          renderStatic,
        });
      }
    }
    const opts: Record<string, unknown> = {};
    out?.features.forEach((f) => Object.assign(opts, f.mountOptions));
    return [
      out,
      {
        ...(opts as Partial<ResolvedViewProps>),
        ...(out?.registry && !opts.registry && { registry: out.registry }),
        applyWidgetStaticContent: out?.applyStatic,
        domSpec: {
          ...domSpec,
          ...(Object.keys(dom).length && {
            element: (n: any, p: Path) =>
              dom[n.type]?.(n, p) ?? domSpec?.element?.(n, p),
          }),
          ...(out?.leaf && { leaf: out.leaf }),
        },
        widgetConfigs,
      },
    ] as const;
  }, [activeFeatures, domSpec, editor, ext, nodeViews]);
  const props: ResolvedViewProps = { ...input, ...compiledNodeViews };
  const { externalTextHost, root, slotView, toroidal, virtualize } = props;
  const externalTextRuntime = useMemo(
    () =>
      (
        externalTextHost as { createBridge?: (ed: Editor, r?: string) => any }
      )?.createBridge?.(editor, root) ?? null,
    [editor, root, externalTextHost]
  );
  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const [isPrinting, setIsPrinting] = useState(false);
  const [renderTick, bumpRender] = useState(0);
  const bump = useCallback(() => bumpRender((v) => v + 1), []);
  const [bag] = useState(() => ({
    chromeBox: valBox<ChromeStateBridge | null>(null),
    handleRef: { current: null as MountedEditorHandle | null },
    hydBox: valBox<HydrationBridgeLike | null>(null),
    internalEditableRef: { current: null as HTMLDivElement | null },
    isComposingRef: { current: false },
    pointerDownInEditableRef: { current: false },
    resolvedScrollRef: { current: undefined as HTMLElement | null | undefined },
    stRef: { current: null as SurfaceState | null },
  }));
  return {
    ...bag,
    bump,
    editor,
    effectiveVirtualize: Boolean(
      virtualize && (slotView ?? toroidal) && !isPrinting
    ),
    externalTextRuntime,
    isPrinting,
    mountedEditable,
    native,
    props,
    renderTick,
    setIsPrinting,
    setMountedEditable,
  };
}
export type ViewSession = ReturnType<typeof useViewSession>;

/** React host for one DOM editable and its keyed widget portals. */
export function PlateView(input: PlateViewProps): React.ReactElement {
  const session = useViewSession(input);
  const HydSync = session.native?.hydration?.Sync;
  const ChromeSync = session.props.editableChrome?.[7];
  const OvLayer = session.props.overlayHost?.OverlayLayer;
  const onBump = session.bump;
  return createElement(
    Fragment,
    null,
    HydSync ? createElement(HydSync, { onBump, session }) : null,
    ChromeSync ? createElement(ChromeSync, { onBump, session }) : null,
    OvLayer
      ? createElement(OvLayer, { Surface: PlateSurface, session })
      : createElement(PlateSurface, { session })
  );
}

function PlateSurface({
  overlay,
  session,
}: {
  overlay?: OverlayStateLike;
  session: ViewSession;
}) {
  const {
    chromeBox,
    editor,
    effectiveVirtualize,
    externalTextRuntime,
    handleRef,
    hydBox,
    internalEditableRef,
    isComposingRef,
    mountedEditable,
    native,
    props,
    resolvedScrollRef,
    stRef,
  } = session;
  const {
    attributes,
    components,
    decorations,
    domSpec,
    editableChrome,
    isNestedContentRoot = false,
    nodeSelectionFocus,
    overlayHost,
    placeholder,
    readOnly,
    registry,
    renderPlaceholder,
    root,
    scrollContainer,
    toroidal,
    unknownWidget,
    widgets,
  } = props;
  const isPaged = overlay?.isPagedVirtualized ?? false;
  const ctxInspect = useContext(EditorInspectorContext);
  const inspect = props.inspect ?? ctxInspect;
  const hasPh = hasPlaceholderUi(props);
  const tableView = props.tableView ?? registry?.tableView;
  const kit = editor.state.plugins;
  const hasNativeMarkPortals = Boolean(native?.portals.length);
  const { createHiddenBoundaryRegistry, nestedRoots } = props;
  const resolvedCreateHbr =
    createHiddenBoundaryRegistry ?? native?.createHiddenBoundaryRegistry;
  const hbr = useMemo(() => resolvedCreateHbr?.() ?? null, [resolvedCreateHbr]);

  const sharedRef = usePlateEditableRef();
  const propsRef = useRef(props);
  const ownPortRef = useRef<unknown>(null);
  resolvedScrollRef.current ??= scrollContainer;
  const syncRuntimeCtrlRef = useRef<(() => void) | null>(null);
  const syncInjectsRef = useRef<((syncKeyed?: boolean) => void) | null>(null);
  const mountedFeaturesRef = useRef<
    Map<unknown, readonly [() => void, NativeViewFacetCtx['features'][number]]>
  >(new Map());
  const hasAuthored = Boolean(editor.getPort(AuthoredPolicyPort));
  const isPreview = Boolean(
    EDITOR_INTERNALS.get(editor)?.getActiveProjectionMode?.()
  );
  const subViewState = useCallback(
    (cb: () => void) => subscribeEditorViewState(editor, cb),
    [editor]
  );
  const roSnap = () =>
    computeEffectiveRo(editor, ownPortRef.current, readOnly, isPreview);
  const effectiveRo = useSyncExternalStore(subViewState, roSnap, roSnap);
  const isPreviewOnly = !effectiveRo && isPreview;
  const roRef = useRef(effectiveRo);
  const previewRef = useRef(isPreviewOnly);
  const [portalState, setPortalState] = useState(() =>
    emptyPortalState(editor)
  );

  const { widgetConfigs } = props;
  const compiled = useMemo(
    () =>
      compileWidgets(editor, kit, registry, {
        components,
        widgetConfigs,
        widgets,
      }),
    [kit, components, editor, registry, widgetConfigs, widgets]
  );
  const [, widgetMap, , hasWrap] = compiled;
  const needsReg = Boolean(
    components ||
    isFunction(unknownWidget) ||
    (registry && (kit.getFacet(componentFacet).size || widgetConfigs?.size)) ||
    hasWrap
  );

  const liveSnap = {
    b: hbr,
    h: sharedRef,
    m: hasNativeMarkPortals,
    n: needsReg,
    o: overlay,
    p: portalState,
    s: session,
    w: compiled,
  };
  const liveRef = useRef(liveSnap);

  useInsertionEffect(() => {
    liveRef.current = liveSnap;
    propsRef.current = props;
    roRef.current = effectiveRo;
    previewRef.current = isPreviewOnly;
  });

  const isHoleCulledByViewport = useCallback(
    (
      mountedKeys: ReadonlySet<NodeKey> | undefined,
      key: NodeKey,
      hole: WidgetHoleInfo
    ) => {
      if (!mountedKeys || mountedKeys.has(key)) return false;
      const path = resolveNodePath(editor, hole.node, key, root);
      const owner =
        path && path.length > 1 ? nodeKey(editor, [path[0]], root) : null;
      return !owner || !mountedKeys.has(owner);
    },
    [editor, root]
  );

  const syncReady = useCallback(
    (
      st: SurfaceState,
      el: HTMLElement | null,
      holes: ReadonlyMap<NodeKey, WidgetHoleInfo>,
      liveMap: ReadonlyMap<string, BoundWidgetConfig<any>>
    ) => {
      if (!el) return;
      const curHyd = hydBox.v;
      const mountedKeys = propsRef.current.viewport?.mountedKeys;
      let ready = true;
      for (const hole of holes.values()) {
        if (
          (!curHyd || curHyd.isHydrated(hole)) &&
          hole.container.isConnected &&
          !st.m.has(hole.container) &&
          !isHoleCulledByViewport(mountedKeys, hole.key, hole) &&
          !tableView?.skipHole?.(editor, root, hole, liveMap)
        ) {
          ready = false;
          break;
        }
      }
      setPortalsReady(el, ready);
    },
    [editor, hydBox, isHoleCulledByViewport, root, tableView]
  );

  const nsf = resolveNodeSelectionFocusElement(nodeSelectionFocus);
  const isFocused = Boolean(
    isEditorFocused(editor) ||
    isTargetInEl(nsf, nsf?.ownerDocument?.activeElement)
  );

  useLayoutEffect(() => {
    externalTextRuntime?.real.setReadOnly(effectiveRo || isPreviewOnly);
    const el = mountedEditable ?? internalEditableRef.current;
    if (el) {
      if (!effectiveRo && isFocused) recoverFocusedSpacer(el);
      const st = getSt(stRef, editor);
      syncReady(st, el, readHoles(st, editor, portalState), widgetMap);
    }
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
        const el = internalEditableRef.current;
        const p = propsRef.current;
        if (
          el &&
          !hasAuthored &&
          !p.nodeSelectionFocus &&
          !facet(editor, injectFacet).length &&
          computeEffectiveRo(editor, ownPortRef.current, p.readOnly) ===
            roRef.current
        ) {
          const f = Boolean(isEditorFocused(editor));
          el.setAttribute('data-editor-focused', String(f));
          if (f && !roRef.current) recoverFocusedSpacer(el);
          return;
        }
        liveRef.current.s.bump();
      }),
    [editor, hasAuthored, internalEditableRef]
  );

  const holeStore = useMemo<PortalHoleStore>(() => {
    const ls = new Map<NodeKey, Set<() => void>>();
    return [
      (key, fb) => {
        const [ed, map] = getSt(stRef, editor).h;
        const live = ed === editor ? map.get(key) : undefined;
        return live?.container === fb.container ? live : fb;
      },
      (key) => {
        const set = ls.get(key);
        if (!set) return false;
        for (const fn of set) fn();
        return true;
      },
      (key, fn) => {
        const set = getOrInit(ls, key, () => new Set());
        const u = subscribeSet(set, fn);
        return () => {
          u();
          if (!set.size) ls.delete(key);
        };
      },
    ];
  }, [editor, stRef]);

  const markHostStore = useMemo(() => createMarkHostStore(), []);

  const dispatcher = useMemo(
    () =>
      needsReg && registry
        ? registry.createPortalViewDispatcher(editor, root)
        : null,
    [editor, needsReg, registry, root]
  );

  const onPortalMount = useCallback(
    (c: HTMLElement, mounted: boolean) => {
      const st = getSt(stRef, editor);
      const L = liveRef.current;
      st.m[mounted ? 'add' : 'delete'](c);
      if (mounted) (L.s.native?.clearStatic ?? registry?.clearStatic)?.(c);
      hydBox.v?.onMount(c, mounted);
      const el = internalEditableRef.current;
      if (!el || (!mounted && !c.isConnected)) return;
      syncReady(st, el, readHoles(st, editor, L.p), L.w[1]);
      if (L.n) {
        registry?.syncPortalMountSelection(
          el,
          editor,
          root,
          L.s.pointerDownInEditableRef.current,
          handleRef.current?.syncSelectionToDOM
        );
      }
    },
    [
      editor,
      handleRef,
      hydBox,
      internalEditableRef,
      registry,
      root,
      stRef,
      syncReady,
    ]
  );

  const unkAdapter = registry?.adaptUnknownWidget ?? props.unknownWidgetAdapter;
  const unkWidget = useMemo(
    () =>
      unkAdapter && isFunction(unknownWidget)
        ? unkAdapter(unknownWidget, root)
        : null,
    [root, unkAdapter, unknownWidget]
  );

  const isClient = useSyncExternalStore(NOOP_SUB, RET_TRUE, RET_FALSE);
  const makeFrozen = () => {
    if (isClient || effectiveVirtualize) {
      return [
        editor,
        root,
        effectiveVirtualize,
        undefined,
        EMPTY_HTML,
      ] as const;
    }
    const hk = new Map<string, NodeKey>();
    const hasDeco = Boolean(
      domSpec ||
      overlay?.hasMarkDecoSources ||
      overlayHost?.runtimeDecoratorOps ||
      getSlotDecoOps(editor)
    );
    return [
      editor,
      root,
      effectiveVirtualize,
      hk,
      renderInitialEditableHtml(
        editor,
        root,
        hasDeco ? buildDomSpec(overlay, editor, () => props, false) : undefined,
        widgetMap,
        hk,
        props,
        effectiveRo,
        overlay?.compiledDecorations?.decoratedBlockIndices,
        hasPh
      ),
    ] as const;
  };
  const [frozen, setFrozen] = useState(makeFrozen);
  if (
    frozen[0] !== editor ||
    frozen[1] !== root ||
    frozen[2] !== effectiveVirtualize
  ) {
    setFrozen(makeFrozen());
  }

  // React 19 ref callback with cleanup: mounts synchronously on commit (zero blank frame)
  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      const st = getSt(stRef, editor);
      const S = liveRef.current.s;
      internalEditableRef.current = el;
      S.setMountedEditable(el);
      if (liveRef.current.h && (!root || root === 'main')) {
        liveRef.current.h.current = el;
      }
      assignRef(propsRef.current.editableRef, el);
      if (!el) return undefined;

      const curP = () => propsRef.current;
      const chrome = curP().editableChrome;
      const hk = frozen[3];
      const prevAct = st.a;
      const sameAct = prevAct[0] === editor && prevAct[2] === root;
      if (!hk && prevAct[0] && !sameAct) el.replaceChildren();
      if (hk?.size) {
        for (const h of el.querySelectorAll(`[${ATTR_NODE_KEY}]`)) {
          const k = hk.get(getAttr(h, ATTR_NODE_KEY) ?? '');
          if (k !== undefined) h.setAttribute(ATTR_NODE_KEY, k);
        }
      }
      st.g += 1;
      const mountGen = st.g;
      const getLiveMap = () => {
        if (liveRef.current.w[0] !== editor.state.plugins) {
          liveRef.current.w = compileWidgets(
            editor,
            editor.state.plugins,
            registry,
            curP()
          );
        }
        return liveRef.current.w[1];
      };

      const ac = new AbortController();
      const cleanups: Array<() => void> = [];
      const addListener = (
        t: EventTarget,
        ty: string,
        fn: EventListener,
        capture = false
      ) => t.addEventListener(ty, fn, { capture, signal: ac.signal });
      const onCleanup = (fn: () => void) => cleanups.push(fn);

      const handledHoles = new WeakSet<WidgetHoleInfo>();
      let dirtyStruct = false;
      const dirtyUpd: WidgetHoleInfo[] = [];

      const adoptHole = (hole: WidgetHoleInfo, mode: 0 | 1 | 2 = 0) => {
        const saved = sameAct ? prevAct[1].get(hole.key) : null;
        if (saved) {
          prevAct[1].delete(hole.key);
          if (saved.container !== hole.container && hole.container.parentNode) {
            hole.container.replaceWith(saved.container);
            (hole as { container: HTMLElement }).container = saved.container;
          }
        }
        syncWidgetHostElementAttr(
          hole,
          editor,
          liveRef.current.n ? registry?.syncRegistryHost : undefined,
          roRef.current
        );
        handledHoles.add(hole);
        if (!mode) return;
        const c = hole.container;
        const mounted = st.m.has(c);
        tableView?.detachTableHoleIfMounted(hole, mounted);
        if (
          mode === 1 &&
          !mounted &&
          c.childNodes.length &&
          !(hole.contentDOM && c.contains(hole.contentDOM)) &&
          getAttr(c, 'data-widget-static') !== 'true'
        ) {
          chrome?.[11]?.(c);
        }
      };

      const hasLivePh = () => hasPlaceholderUi(curP());
      let prevEmpty = Boolean(chrome?.[3](editor, root));
      let pendFlush = false;
      const viewRootKey = root ?? 'main';
      const normViewRoot = normalizeRoot(root);
      let suppressSel = false;
      let disposed = false;
      const hostState: ViewOverlaysHostStateLike = {
        hadOwnFocus: el.ownerDocument.activeElement === el,
        handle: null,
      };
      let interactions: ReturnType<
        NonNullable<ResolvedViewProps['interactions']>
      > | null = null;
      let rtKey: readonly [unknown, unknown, unknown] | null = null;

      const flushSync = () => {
        if (
          !isComposingRef.current &&
          hostState.handle &&
          handleRef.current === hostState.handle
        ) {
          hostState.handle.flush();
          interactions?.syncInjects?.(true);
        }
      };
      const schedFlush = () =>
        isComposingRef.current ? (pendFlush = true) : flushSync();
      const setComp = (active: boolean) => {
        isComposingRef.current = active;
        setEditorViewComposing(editor, active);
        if (hasLivePh()) chromeBox.v?.[6](active);
      };
      const syncCompInjects = () => {
        if (!facet(editor, injectFacet).length) return;
        chrome?.[9]?.(editor);
        interactions?.syncInjects?.(true);
      };
      const sharedCtx = {
        ...S,
        effectiveReadOnlyRef: roRef,
        el,
        getContractDisposed: () => disposed,
        getSuppressProjectedSelChange: () => suppressSel,
        hostState,
        isPreviewOnlyRef: previewRef,
        normViewRoot,
        propsRef,
        root,
        setSuppressProjectedSelChange: (next: boolean) => {
          suppressSel = next;
        },
        viewRootKey,
      };
      const overlaysHost =
        liveRef.current.b && liveRef.current.o
          ? liveRef.current.o.mount({
              ...sharedCtx,
              addListener,
              getUnmountedCtrl: () =>
                (
                  interactions as { getBoundaryCtrl?: () => any } | null
                )?.getBoundaryCtrl?.() ?? null,
              hiddenBoundaryRegistry: liveRef.current.b,
              onCleanup,
              setPortalState,
            })
          : undefined;

      addListener(el, 'compositionstart', () => setComp(true), true);
      onCleanup(() => {
        if (isComposingRef.current) {
          isComposingRef.current = false;
          setEditorViewComposing(editor, false);
        }
      });
      chrome?.[0](
        el,
        editor,
        root,
        normViewRoot,
        () => roRef.current || previewRef.current,
        isComposingRef,
        addListener
      );

      const foreignSurfaces = createForeignSurfaceRegistry();

      const resolvedScroll =
        chrome?.[5](el, curP().scrollContainer, effectiveVirtualize) ??
        curP().scrollContainer;
      resolvedScrollRef.current = resolvedScroll;
      hostState.resolvedScrollContainer = resolvedScroll;

      if (sameAct && chrome?.[6](editor)) {
        roRef.current = computeEffectiveRo(
          editor,
          ownPortRef.current,
          curP().readOnly,
          previewRef.current
        );
        S.bump();
      }

      const hasCustom = () =>
        liveRef.current.n ||
        Boolean(curP().unknownWidget) ||
        hasLivePh() ||
        Boolean(liveRef.current.o?.compiledDecorations.hasAny);
      const getPredOpts = (
        incPh = true,
        hasWrapOpt = liveRef.current.w[3]
      ) => ({
        decos: liveRef.current.o?.compiledDecorations.decoratedBlockIndices,
        hasPh: incPh && hasLivePh() && Boolean(curP().editableChrome?.[8]),
        hasWrap: hasWrapOpt,
        props: curP(),
      });
      const isFast = () => !hasCustom() && !curP().domSpec?.element;

      const markHosts = new Set<HTMLElement>();
      const syncReasonAttr = 'data-editor-dom-sync-reason';
      const flushMarkHosts = (seed = false) => {
        if (!liveRef.current.m) return;
        const own = (h: HTMLElement) => h.closest('[data-editor]') === el;
        if (seed) {
          for (const h of el.querySelectorAll<HTMLElement>(
            `[${syncReasonAttr}]`
          )) {
            if (own(h)) markHosts.add(h);
          }
        }
        const active: HTMLElement[] = [];
        for (const h of markHosts) {
          if (h.isConnected && hasAttr(h, syncReasonAttr) && own(h)) {
            active.push(h);
          } else markHosts.delete(h);
        }
        markHostStore.publish(active, editor.state.docVersion);
      };

      const hostHooks = registry?.widgetHost ?? native?.hooks;
      const widgetHooks: import('../dom').WidgetHoleHooks = {
        ...hostHooks,
        get applyStaticFallback() {
          return curP().applyWidgetStaticContent;
        },
        ...buildSharedWidgetHookPreds(
          editor,
          root,
          getLiveMap,
          () => getPredOpts(true, true),
          isFast
        ),
        hasWidgets: () =>
          getLiveMap().size > 0 ||
          Boolean(registry && facet(editor, componentFacet).size) ||
          hasDynamicWidgetPreds(editor, getPredOpts(true)),
        isFrameworkNode: isReactOwnedDomNode,
        onHoleAdded: (hole) => {
          dirtyStruct = true;
          adoptHole(hole, 1);
        },
        onHoleRemoved: () => {
          dirtyStruct = true;
        },
        onHoleUpdated: (hole) => {
          adoptHole(hole, 2);
          dirtyUpd.push(hole);
        },
        onSyncHoles: (next) => {
          flushMarkHosts();
          const prev = st.h[0] === editor ? st.h[1] : EMPTY_MAP;
          const sameLen = st.h[0] === editor && prev.size === next.size;
          const L = liveRef.current;
          const fast =
            !dirtyStruct &&
            sameLen &&
            L.p.editor === editor &&
            L.p.map.size === next.size &&
            !curP().unknownWidget &&
            !hasLivePh() &&
            !L.o?.compiledDecorations.hasAny &&
            dirtyUpd.every((v) => {
              const q = prev.get(v.key);
              return (
                next.get(v.key) === v &&
                q?.container === v.container &&
                q.node.type === v.node.type &&
                st.m.has(v.container)
              );
            });
          if (fast) {
            let need = false;
            for (const v of dirtyUpd.splice(0)) {
              st.h[1].set(v.key, v);
              if (!holeStore[1](v.key)) need = true;
            }
            if (need) {
              setPortalState((x) => ({ ...x, editor, map: new Map(st.h[1]) }));
            }
            return;
          }
          dirtyStruct = false;
          dirtyUpd.length = 0;
          const merged = new Map<NodeKey, WidgetHoleInfo>();
          const changedKeys: NodeKey[] = [];
          let changed = !sameLen;
          for (const [k, v] of next) {
            const q = prev.get(k);
            if (q && sameHole(q, v)) merged.set(k, q);
            else {
              changed = true;
              changedKeys.push(k);
              if (!handledHoles.has(v)) adoptHole(v);
              merged.set(k, v);
            }
          }
          if (!changed) return;
          st.h = [editor, new Map(merged)];
          for (const k of changedKeys) holeStore[1](k);
          hydBox.v?.onHoles(st.h[1]);
          syncReady(st, el, st.h[1], getLiveMap());
          setPortalState((x) => ({ ...x, editor, map: merged }));
        },
        widgetTypes: () => {
          getLiveMap();
          return isFast() || !hasDynamicWidgetPreds(editor, getPredOpts(false))
            ? liveRef.current.w[2]
            : undefined;
        },
      };

      const mountDomSpec = buildDomSpec(
        liveRef.current.o,
        editor,
        curP,
        true,
        externalTextRuntime?.skipLeaf
      );
      (mountDomSpec as { __edMarkHosts?: Set<HTMLElement> }).__edMarkHosts =
        markHosts;

      const handle = mountEditor(el, editor, {
        ...curP(),
        adopt: true,
        decorations: isFunction(curP().decorations)
          ? curP().decorations
          : undefined,
        domSpec: mountDomSpec,
        foreignSurfaces,
        inspect,
        ...overlaysHost?.pagedMountOpts,
        nestedRoots:
          nestedRoots && ((ctx) => nestedRoots({ ...ctx, sharedCtx } as any)),
        placeholder: hasLivePh() ? undefined : curP().placeholder,
        readOnly: roRef.current,
        runtimeDecoratorOps: overlayHost?.runtimeDecoratorOps,
        get scrollContainer() {
          return curP().scrollContainer ?? resolvedScroll;
        },
        virtualize: effectiveVirtualize,
        widgetHooks,
      });
      hostState.handle = handle;
      flushMarkHosts(true);
      const unregisterRoot = chrome?.[4](editor, viewRootKey, handle);
      if (st.h[0] !== editor || !st.h[1].size) {
        syncReady(
          st,
          el,
          st.h[0] === editor ? st.h[1] : EMPTY_MAP,
          getLiveMap()
        );
      }
      if (sameAct) prevAct[1].clear();
      addListener(el, 'compositionstart', syncCompInjects);
      addListener(el, 'compositionend', () => {
        setComp(false);
        syncCompInjects();
        if (pendFlush || previewRef.current) {
          pendFlush = false;
          queueMicrotask(flushSync);
        }
        liveRef.current.o?.onCompositionEnd(hostState);
      });

      externalTextRuntime?.bindMount(
        el,
        foreignSurfaces,
        handle,
        roRef.current,
        onCleanup
      );
      const syncRuntimeControllers = () => {
        if (disposed) return;
        const p = curP();
        const nextHbr = liveRef.current.b;
        const nextKey = [
          p.boundaryController,
          nextHbr,
          p.interactions,
        ] as const;
        if (rtKey?.every((v, i) => v === nextKey[i])) return;
        interactions?.dispose();
        interactions = null;
        rtKey = nextKey;
        if (p.interactions) {
          interactions = p.interactions({
            ...sharedCtx,
            getLiveWidgetMap: getLiveMap,
            hiddenBoundaryRegistry: nextHbr,
            isPagedVirtualized: isPaged,
            mountedHandle: handle,
            overlaysHost,
            ownDomHostPortRef: ownPortRef,
            resolvedScrollContainer: resolvedScroll,
          });
          syncInjectsRef.current = interactions.syncInjects ?? null;
        } else {
          syncInjectsRef.current = null;
          ownPortRef.current = editor.getPort(DOMHostPort);
          if (
            computeEffectiveRo(editor, ownPortRef.current, p.readOnly) !==
            roRef.current
          ) {
            EDITOR_INTERNALS.get(editor)?.notifyViewState?.();
          }
        }
      };
      syncRuntimeControllers();
      syncRuntimeCtrlRef.current = syncRuntimeControllers;

      onCleanup(
        editor.subscribeCommit((commit) => {
          interactions?.onCommit(commit);
          if (commit.kitChanged) S.bump();
          const docOrSwap = commit.docChanged || commit.sessionSwapped;
          if (docOrSwap || commit.kitChanged) {
            flushMarkHosts(Boolean(commit.kitChanged));
          }
          if (docOrSwap) {
            if (hasLivePh()) {
              const next = Boolean(chrome?.[3](editor, root));
              if (next !== prevEmpty) {
                prevEmpty = next;
                schedFlush();
              }
            }
            liveRef.current.o?.refreshDocument(commit);
          }
        })
      );

      subscribeConfiguredWrappers(editor, onCleanup, () => {
        if (handleRef.current === handle) schedFlush();
      });
      overlaysHost?.attachDrop();
      handleRef.current = handle;
      hydBox.v?.sync?.();
      curP().onMounted?.(handle);

      const resetPortals = (resetState: boolean) => {
        st.h = [editor, new Map()];
        if (resetState) {
          setPortalState((prev) =>
            st.g === mountGen ? emptyPortalState(editor) : prev
          );
        }
      };

      return () => {
        disposed = true;
        if (syncRuntimeCtrlRef.current === syncRuntimeControllers) {
          syncRuntimeCtrlRef.current = null;
        }
        ac.abort();
        cleanups.forEach((fn) => fn());
        const lastInteractions = interactions;
        interactions?.dispose();
        interactions = null;
        syncInjectsRef.current = null;
        overlaysHost?.cleanup();
        ownPortRef.current = null;
        S.setMountedEditable((prev) => (prev === el ? null : prev));
        if (liveRef.current.h?.current === el) liveRef.current.h.current = null;
        assignRef(curP().editableRef, null);
        handleRef.current = null;
        hydBox.v?.sync?.();
        curP().onMounted?.(null);

        const finalize = () => {
          unregisterRoot?.();
          handle.destroy();
          lastInteractions?.afterDestroy();
          clearAttrs(el, CLEANUP_ATTRS);
        };
        const read = () => readHoles(st, editor, liveRef.current.p);
        if (chrome?.[1]) {
          chrome[1](
            editor,
            el,
            root,
            finalize,
            read,
            () => st.g === mountGen,
            resetPortals,
            (next: SurfaceState['a']) => {
              st.a = next;
            }
          );
        } else {
          st.a = [editor, new Map(read()), root];
          finalize();
          resetPortals(true);
        }
      };
    },
    [
      chromeBox,
      editor,
      effectiveVirtualize,
      externalTextRuntime,
      frozen,
      handleRef,
      holeStore,
      hydBox,
      inspect,
      internalEditableRef,
      isComposingRef,
      isPaged,
      markHostStore,
      native?.hooks,
      nestedRoots,
      overlayHost,
      registry,
      resolvedScrollRef,
      root,
      stRef,
      syncReady,
      tableView,
    ]
  );

  useLayoutEffect(() => {
    syncRuntimeCtrlRef.current?.();
    const st = getSt(stRef, editor);
    const handle = handleRef.current;
    if (!hasNativeMarkPortals) markHostStore.publish([], -1);
    const nextPw = [
      components,
      widgets,
      widgetConfigs,
      domSpec?.element,
      domSpec?.leaf,
    ] as const;
    if (
      !shallowEqualObj(st.pw[1], widgets) ||
      !shallowEqualObj(st.pw[0], components) ||
      nextPw.some((v, i) => i > 1 && v !== st.pw[i])
    ) {
      const hadPrev = st.pw.length > 0;
      st.pw = nextPw;
      if (hadPrev || st.l === handle) handle?.flush?.();
    }
    if (!handle || st.l !== handle) {
      st.l = handle;
      st.ro = effectiveRo;
      return;
    }
    const p = propsRef.current;
    handle.updateOptions?.({
      ...p,
      decorations: isFunction(decorations) ? decorations : undefined,
      placeholder: hasPh ? undefined : placeholder,
      readOnly: effectiveRo,
    });
    if (
      (hasNativeMarkPortals || facet(editor, injectFacet).length > 0) &&
      st.ro !== effectiveRo &&
      !isComposingRef.current
    ) {
      handle.flush();
    }
    st.ro = effectiveRo;
    syncInjectsRef.current?.(true);
  });

  const nativeFeatureList = native?.features;
  useLayoutEffect(() => {
    const handle = handleRef.current;
    const el = mountedEditable;
    const mountedF = mountedFeaturesRef.current;
    if (!el || !handle) {
      mountedF.forEach(([fn]) => fn());
      mountedF.clear();
      return;
    }
    const view = {
      editable: el,
      editor,
      handle,
      readOnly: roRef.current,
      root,
      scrollContainer: scrollContainer ?? resolvedScrollRef.current,
    };
    const desiredF = new Map<unknown, NativeViewFacetCtx['features'][number]>();
    nativeFeatureList?.forEach((f, i) => {
      let key: unknown = f.overlayKey ?? (f.name ? `n:${f.name}` : `i:${i}`);
      if (f.overlayKey === undefined) {
        while (desiredF.has(key)) key = `${String(key)}#`;
      }
      desiredF.set(key, f);
    });
    for (const [k, [fn, feat]] of [...mountedF]) {
      const next = desiredF.get(k);
      if (!next || !sameFeature(feat, next)) {
        fn();
        mountedF.delete(k);
      }
    }
    desiredF.forEach((f, k) => {
      if (!mountedF.has(k)) mountedF.set(k, [f.mount(view), f]);
    });
  }, [
    editor,
    handleRef,
    mountedEditable,
    nativeFeatureList,
    resolvedScrollRef,
    root,
    scrollContainer,
  ]);

  useLayoutEffect(
    () => () => {
      mountedFeaturesRef.current.forEach(([fn]) => fn());
      mountedFeaturesRef.current.clear();
    },
    [editor, mountedEditable, root]
  );

  const activeHoles =
    portalState.editor === editor ? portalState.map : EMPTY_MAP;
  const chromeState = chromeBox.v;
  const portals: React.ReactElement[] = [];
  let phInHole = false;
  const mountedKeys = props.viewport?.mountedKeys;

  useLayoutEffect(() => {
    const st = getSt(stRef, editor);
    const holes = readHoles(st, editor, liveRef.current.p);
    syncViewportCulledHoles(holes, (key, hole) =>
      isHoleCulledByViewport(mountedKeys, key, hole)
    );
    const el = mountedEditable ?? internalEditableRef.current;
    if (el && mountedKeys) {
      syncReady(st, el, holes, widgetMap);
    }
  }, [
    editor,
    internalEditableRef,
    isHoleCulledByViewport,
    mountedEditable,
    mountedKeys,
    portalState,
    stRef,
    syncReady,
    widgetMap,
  ]);

  const slotEnv = useMemo<PortalSlotEnv>(
    () => [
      holeStore,
      onPortalMount,
      overlayHost?.DecoratedBlockPortal,
      registry?.syncRegistryHost,
      editableChrome,
    ],
    [
      editableChrome,
      holeStore,
      onPortalMount,
      overlayHost?.DecoratedBlockPortal,
      registry?.syncRegistryHost,
    ]
  );

  for (const [key, hole] of activeHoles) {
    if (isHoleCulledByViewport(mountedKeys, key, hole)) continue;
    if (
      tableView?.skipHole?.(
        editor,
        root,
        hole,
        widgetMap,
        Boolean(components?.['*'])
      )
    ) {
      continue;
    }
    const isUnk = Boolean(
      unkWidget && isUnknownPreservedElement(editor, hole.node)
    );
    const cfg = isUnk
      ? undefined
      : (widgetMap.get(hole.node.type) ?? widgetMap.get('*'));
    if (
      !isUnk &&
      cfg?.eager === false &&
      hydBox.v &&
      !hydBox.v.isHydrated(hole)
    ) {
      continue;
    }
    const comp = isUnk
      ? unkWidget
      : (cfg?.component ??
        registry?.resolveFallbackWidget(
          kit,
          hole.node.type,
          needsReg,
          hasPh,
          editor
        ) ??
        (hasWrap ? ConfiguredWrapWidget : NativeBlockContent));
    if (!comp) continue;
    const bd = overlay?.getBlockDeco(hole, key);
    const ownsPh = registry?.ownsPlaceholder(comp) ?? false;
    const ph = chromeState?.[8](key, hole.node, ownsPh);
    if (ph) phInHole = true;
    portals.push(
      React.createElement(PortalSlot, {
        comp,
        deco: bd?.[0],
        editor,
        env: slotEnv,
        gen:
          portalState.redrawAllGen +
          (portalState.redrawKeyGens.get(String(key)) ?? 0),
        hole,
        idx: bd?.[1],
        key: `${String(key)}:${getPortalContainerId(hole.container)}`,
        kit,
        ownsPh,
        ph,
        reg: needsReg || ownsPh,
        ro: effectiveRo,
      })
    );
  }

  if (!phInHole) {
    const phPortal = chromeState?.[7]();
    if (phPortal) portals.push(phPortal);
  }
  const wrapContent = chromeState?.[3] ?? [];

  const { className, style, viewportHeightPx } = props;
  const rawTab = props.tabIndex ?? attributes?.tabIndex;
  const divProps: Record<string, unknown> = {
    role: 'textbox',
    'aria-multiline': 'true',
    ...attributes,
    'aria-readonly': effectiveRo ? 'true' : undefined,
    className: withEditorClass(className),
    contentEditable: effectiveRo ? 'false' : 'true',
    dangerouslySetInnerHTML: frozen[4],
    'data-editor': 'true',
    'data-editor-focused': String(isFocused),
    [CLEANUP_ATTRS[1]]: isPaged ? 'true' : undefined,
    'data-editor-root': root ?? 'main',
    [CLEANUP_ATTRS[0]]: effectiveVirtualize && !isPaged ? 'true' : undefined,
    'data-placeholder': hasPh ? undefined : placeholder,
    ref: editableRefCallback,
    style:
      effectiveVirtualize && !scrollContainer && !wrapContent.length
        ? {
            maxHeight: `${viewportHeightPx ?? 600}px`,
            overflowY: 'auto',
            position: 'relative',
            ...style,
          }
        : style,
    suppressHydrationWarning: true,
    tabIndex:
      rawTab !== undefined && Number.isFinite(+rawTab) ? +rawTab : undefined,
  };
  for (const k of DIV_FWD_KEYS) {
    const val = (props as unknown as Record<string, unknown>)[k];
    if (val !== undefined) divProps[k] = val;
  }
  let editableNode: React.ReactElement = React.createElement('div', divProps);
  for (const { component: Wrapper, key } of wrapContent) {
    editableNode = createElement(Wrapper, { key }, editableNode);
  }

  const { dragRuntime, highlights, peerViews, rootComponent } = props;
  const renderers = useMemo(
    () => ({
      PlateViewComponent: PlateView,
      components,
      domSpec,
      drivers: {
        dragRuntime,
        features: nativeFeatureList,
        highlights,
        peerViews,
        toroidal,
      },
      renderPlaceholder,
      root,
      rootComponent,
      tableView,
      unknownWidget,
      widgets,
    }),
    [
      components,
      domSpec,
      dragRuntime,
      highlights,
      nativeFeatureList,
      peerViews,
      renderPlaceholder,
      root,
      rootComponent,
      tableView,
      toroidal,
      unknownWidget,
      widgets,
    ]
  );

  const markPortals =
    mountedEditable && native
      ? native.portals.map((fn) =>
          fn({
            editable: mountedEditable,
            editor,
            markHostStore,
            readOnly: effectiveRo,
            root,
          })
        )
      : [];
  let tree: React.ReactElement = createElement(
    Fragment,
    null,
    ...(chromeState?.[0] ?? []),
    editableNode,
    ...(chromeState?.[1] ?? []),
    ...markPortals,
    ...(chromeState?.[2] ?? []),
    wrapProviders(
      [
        (isNestedContentRoot || isPaged) && [
          PaginationViewportBridgeContext.Provider,
          null,
        ],
        [EditorReadOnlyContext.Provider, effectiveRo],
        (effectiveRo || isNestedContentRoot || portals.length > 0) && [
          PortalReadOnlyContext.Provider,
          effectiveRo,
        ],
        (isNestedContentRoot || portals.length > 0) && [
          PortalPlaceholderContext.Provider,
          undefined,
        ],
      ],
      portals
    )
  );
  for (let i = (nativeFeatureList?.length ?? 0) - 1; i >= 0; i -= 1) {
    const f = nativeFeatureList?.[i];
    if (f?.wrap) {
      tree = createElement(f.wrap, { key: `vf-${f.name ?? i}` }, tree);
    }
  }

  const wrappedTree = wrapProviders(
    [
      props.inspect && [EditorInspectorContext.Provider, props.inspect],
      [ViewEditableContext.Provider, mountedEditable],
      [HiddenBoundaryRegistryContext.Provider, hbr],
      dispatcher && [PortalViewDispatcherContext.Provider, dispatcher],
      [PlateViewRenderersContext.Provider, renderers],
    ],
    tree
  );
  return externalTextRuntime
    ? externalTextRuntime.wrap(wrappedTree)
    : wrappedTree;
}
