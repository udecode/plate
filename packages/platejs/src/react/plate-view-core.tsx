import React, {
  createElement,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { renderInitialEditableHtml } from '#react-markup-source';

import {
  AuthoredPolicyPort,
  type CompiledPlugins,
  DOMHostPort,
  type Editor,
  isEditorFocused,
  isEditorViewing,
  type NodeKey,
  type Path,
  subscribeEditorViewState,
  type TextNode,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { FACET_RUNNER } from '../core/facet';
import { getFacetByName, getFacetEntryByName } from '../core/plugin-core';
import { getOrInit, isFunction, isString } from '../core/plugin-utils';
import { setEditorViewComposing } from '../core/view-composition';
import type { DOMSpec, MountedEditorHandle } from '../dom';
import { adoptLinearDom } from '../dom/adopt';
import { domBlockAt, domNodeKey } from '../dom/doc-read';
import {
  ATTR_NODE_KEY,
  ATTR_WIDGET_KEY,
  getAttr,
  hasAttr,
  withEditorClass,
} from '../dom/dom-tree';
import { createForeignSurfaceRegistry } from '../dom/foreign-surface';
import { extendDomHostPort } from '../dom/host-queries';
import { extendedInputHost } from '../dom/input/extended-host';
import { mountEditor } from '../dom/mount';
import { installRichDomHooks } from '../dom/rich-dom';
import type { WidgetHoleInfo } from '../dom/types';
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
  HiddenBoundaryRegistryContext,
  type HydrationBridgeLike,
  isTargetInEl,
  isUnknownPreservedElement,
  type MarkHostSnapshot,
  type MarkHostStoreLike,
  type NativeViewFacetCtx,
  NOOP,
  normalizeRoot,
  notifySetSafe,
  type OverlayStateLike,
  type PlateViewProps,
  PlateViewRenderersContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  recoverFocusedSpacer,
  type ResolvedViewProps,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  sameMarkHostSnap,
  subscribeSet,
  syncAttr,
  VIEW_FACET_KIND,
  ViewEditableContext,
  viewRangeDecorations,
} from './plate-view-shared';
import { isReactOwnedDomNode, syncWidgetHostElementAttr } from './widget-host';
import {
  buildSharedWidgetHookPreds,
  compileWidgetMap,
  hasDynamicWidgetPreds,
  NativeBlockContent,
  shallowEqualObj,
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

const CLEANUP_ATTRS =
  'virtualized paged-virtualized viewport-selection portals-pending portals-ready'
    .split(' ')
    .map((s) => `data-editor-${s}`);
const DIV_FWD_RE =
  /^(aria-|data-|autoC|(id|title|role|dir|lang|hidden|spellCheck|inputMode|enterKeyHint|translate|draggable|accessKey|on(Blur|Click|Drag(Leave|Over)|Drop|Focus|(Key|Mouse|Pointer)(Down|Up))(Capture)?)$)/;
const NATIVE_EVS = 'Copy Cut Paste Input DragStart DragEnd'.split(' ');
const DEFAULT_STYLE: React.CSSProperties = {
  outline: 'none',
  overflowWrap: 'break-word',
  position: 'relative',
  whiteSpace: 'pre-wrap',
  zIndex: 0,
};
const EMPTY_MAP: ReadonlyMap<any, any> =
  /*#__PURE__*/
  new Map();
const EMPTY_HTML = { __html: '' } as const;
const NOOP_SUB = () => NOOP;
const RET_TRUE = () => true;
const RET_FALSE = () => false;

const createMarkHostStore = (): MarkHostStoreLike & {
  readonly publish: (hosts: readonly HTMLElement[], version: number) => void;
} => {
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
};

const emptyPortalState = (editor: Editor) => ({
  editor,
  map: EMPTY_MAP as ReadonlyMap<NodeKey, WidgetHoleInfo>,
  redrawAllGen: 0,
  redrawKeyGens: EMPTY_MAP as ReadonlyMap<string, number>,
});

const hasKitComponents = (kit: CompiledPlugins): boolean => {
  if (
    getFacetByName<ReadonlyMap<string, unknown>>(kit, 'platejs:component')?.size
  ) {
    return true;
  }
  for (const k of kit.pluginOrder) {
    if (kit.pluginOptions.get(k)?.component != null) return true;
  }
  return false;
};

const getSlotsMap = (kit: CompiledPlugins) =>
  getFacetByName<
    ReadonlyMap<string, ReadonlyArray<{ readonly component: unknown }>>
  >(kit, 'platejs:slot');

const isHoleCulled = (
  editor: Editor,
  root: string | undefined,
  mountedKeys: ReadonlySet<NodeKey> | undefined,
  key: NodeKey,
  hole: WidgetHoleInfo
) => {
  if (!mountedKeys || mountedKeys.has(key)) return false;
  const p = resolveNodePath(editor, hole.node, key, root);
  const blk = p && p.length > 1 ? domBlockAt(editor, p[0], root) : null;
  const owner = blk ? domNodeKey(editor, blk, root) : null;
  return !owner || !mountedKeys.has(owner);
};

const computeEffectiveRo = (
  editor: Editor,
  port: unknown,
  p: { readonly disabled?: boolean; readonly readOnly?: boolean },
  preview?: boolean
) => {
  if (p.readOnly || p.disabled) return true;
  const ie = EDITOR_INTERNALS.get(editor);
  return (preview ?? Boolean(ie?.getActiveProjectionMode?.()))
    ? false
    : Boolean(
        (ie?.isReadOnly?.(port ?? undefined) ?? editor.state.readOnly) ||
        isEditorViewing(editor)
      );
};

const hasPhUi = (p: {
  readonly editableChrome?: unknown;
  readonly placeholder?: string;
  readonly renderPlaceholder?: unknown;
}) =>
  Boolean(
    p.editableChrome &&
    (isFunction(p.renderPlaceholder) ||
      (isString(p.placeholder) && p.placeholder))
  );

const getDecoOps = (editor: Editor) =>
  getSlotsMap(editor.state.plugins)?.get('runtimeDecorators')?.[0]
    ?.component as
    | import('../dom').MountOptions['runtimeDecoratorOps']
    | undefined;

const buildDomSpec = (
  overlay: OverlayStateLike | undefined,
  editor: Editor,
  getProps: () => ResolvedViewProps,
  live: boolean,
  skipLeaf?: (path: Path) => boolean
): DOMSpec => {
  const ops = () => getDecoOps(editor);
  const d = () => getProps().domSpec;
  const base: DOMSpec = live
    ? {
        get element() {
          return d()?.element;
        },
        get leaf() {
          return d()?.leaf;
        },
      }
    : { ...d() };
  if (overlay) {
    return overlay.decorateDomSpec(base, getProps, ops, live, skipLeaf);
  }
  let rtCache: DOMSpec['decorateTextLeaf'] | null | undefined;
  const getDeco = () => {
    const fn =
      d()?.decorateTextLeaf ??
      (rtCache ??= ops()?.createTextLeaf(editor, getProps().root) ?? null);
    const tr = viewRangeDecorations.get(editor);
    return fn || tr
      ? (leaf: TextNode, path: Path) => {
          if (skipLeaf?.(path)) return [];
          const a = fn?.(leaf, path);
          const b = tr?.(leaf, path);
          return !b?.length ? (a ?? []) : a?.length ? [...a, ...b] : b;
        }
      : undefined;
  };
  const getRender = () =>
    ops()?.renderLeaf ?? viewRangeDecorations.get(editor)?.render;
  return live
    ? {
        get decorateTextLeaf() {
          return getDeco();
        },
        get element() {
          return d()?.element;
        },
        get leaf() {
          return d()?.leaf;
        },
        get renderDecoratedLeaf() {
          return getRender();
        },
      }
    : {
        ...base,
        get decorateTextLeaf() {
          return getDeco();
        },
        get renderDecoratedLeaf() {
          return getRender();
        },
      };
};

interface SurfaceState {
  a: [Editor | null, Map<NodeKey, WidgetHoleInfo>, string | undefined];
  af: boolean;
  fm: Map<
    unknown,
    readonly [() => void, NativeViewFacetCtx['features'][number]]
  >;
  g: number;
  h: [Editor, Map<NodeKey, WidgetHoleInfo>];
  hx: ReturnType<NonNullable<ResolvedViewProps['interactions']>> | null;
  l: MountedEditorHandle | null;
  m: WeakSet<HTMLElement>;
  pw: readonly unknown[];
  ro: boolean;
  sc: (() => void) | null;
}

const clearStFeatures = (ref: React.RefObject<SurfaceState | null>) => {
  const fm = ref.current?.fm;
  fm?.forEach(([fn]) => fn());
  fm?.clear();
};

const getSt = (ref: React.RefObject<SurfaceState | null>, editor: Editor) =>
  (ref.current ??= {
    a: [null, new Map(), undefined],
    af: false,
    fm: new Map(),
    g: 0,
    h: [editor, new Map()],
    hx: null,
    l: null,
    m: new WeakSet(),
    pw: [],
    ro: false,
    sc: null,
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
    Boolean(registry?.hasAnyNodeWrappers?.(editor)),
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
  const rawFeat =
    shared && input.features
      ? [...shared, ...input.features]
      : (shared ?? input.features);
  const [curFeat, setCurFeat] = useState(rawFeat);
  const sameFeat =
    curFeat === rawFeat ||
    Boolean(
      curFeat &&
      rawFeat?.length === curFeat.length &&
      curFeat.every((f, i) => sameFeature(f, rawFeat[i], true))
    );
  if (!sameFeat) setCurFeat(rawFeat);
  const activeFeat = sameFeat ? curFeat : rawFeat;
  const { domSpec, nodeViews } = input;
  const [native, compiled] = useMemo(() => {
    let c: NativeViewFacetCtx | null = null;
    const ensure = (): NativeViewFacetCtx =>
      (c ??= {
        dom: {},
        features: [],
        leaf: domSpec?.leaf,
        portals: [],
        widgets: new Map(),
      });
    if (ext) {
      for (const tok of ext.facetValues.keys()) {
        (tok as any)[VIEW_FACET_KIND]?.(ext.getFacet(tok), ensure(), editor);
      }
    }
    for (const f of activeFeat ?? []) {
      const ctx = ensure();
      ctx.features.push(f);
      if (f.createHiddenBoundaryRegistry) {
        ctx.createHiddenBoundaryRegistry = f.createHiddenBoundaryRegistry;
      }
    }
    (c as NativeViewFacetCtx | null)?.features.forEach((f) =>
      f.configure?.(c as NativeViewFacetCtx, editor)
    );
    if (!c && !nodeViews?.length) return [null, null] as const;
    const out = ensure();
    for (const { chrome, eager, node, renderStatic, spec } of nodeViews ?? []) {
      const t = isString(node) ? node : node.key;
      out.dom[t] = spec;
      if (chrome) {
        out.widgets.set(t, {
          component: chrome,
          eager: eager !== false,
          renderStatic,
        });
      }
    }
    const opts: Record<string, unknown> = {};
    out.features.forEach((f) => Object.assign(opts, f.mountOptions));
    return [
      out,
      {
        ...opts,
        ...(out.registry && !opts.registry && { registry: out.registry }),
        applyWidgetStaticContent: out.applyStatic,
        domSpec: {
          ...domSpec,
          ...(Object.keys(out.dom).length && {
            element: (n: any, p: Path) =>
              out.dom[n.type]?.(n, p) ?? domSpec?.element?.(n, p),
          }),
          ...(out.leaf && { leaf: out.leaf }),
        },
        widgetConfigs: out.widgets,
      },
    ] as const;
  }, [activeFeat, domSpec, editor, ext, nodeViews]);
  const props: ResolvedViewProps = { ...input, ...compiled };
  const externalTextRuntime = useMemo(
    () =>
      (
        props.externalTextHost as {
          createBridge?: (ed: Editor, r?: string) => any;
        }
      )?.createBridge?.(editor, props.root) ?? null,
    [editor, props.root, props.externalTextHost]
  );
  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const [isPrinting, setIsPrinting] = useState(false);
  const [renderTick, bumpRender] = useState(0);
  const bump = useCallback(() => bumpRender((v) => v + 1), []);
  const [bag] = useState(() => ({
    chromeBox: { v: null as ChromeStateBridge | null },
    handleRef: { current: null as MountedEditorHandle | null },
    hydBox: {
      set(v: HydrationBridgeLike | null) {
        this.v = v;
      },
      v: null as HydrationBridgeLike | null,
    },
    internalEditableRef: { current: null as HTMLDivElement | null },
    isComposingRef: { current: false },
    pointerDownInEditableRef: { current: false },
    resolvedScrollRef: { current: undefined as HTMLElement | null | undefined },
    stRef: { current: null as SurfaceState | null },
  }));
  return {
    ...bag,
    bare: !input.editableChrome && !input.isNestedContentRoot,
    bump,
    editor,
    effectiveVirtualize: Boolean(
      props.virtualize && (props.slotView ?? props.toroidal) && !isPrinting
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

/** Low-level DOM editable host rendered directly under `<Plate>` or inside `<EditorRoot>`. */
export function PlateViewCore(input: PlateViewProps): React.ReactElement {
  const session = useViewSession(input);
  const HydSync = session.native?.hydration?.Sync;
  const ChromeSync = session.props.editableChrome?.[7];
  const OvLayer = session.props.overlayHost?.OverlayLayer;
  const sp = { onBump: session.bump, session };
  return createElement(
    Fragment,
    null,
    HydSync && createElement(HydSync, sp),
    ChromeSync && createElement(ChromeSync, sp),
    OvLayer
      ? createElement(OvLayer, { Surface: PlateSurface, session })
      : createElement(PlateSurface, { session })
  );
}

function PlateSurface({
  overlay,
  session,
}: Readonly<{ overlay?: OverlayStateLike; session: ViewSession }>) {
  const {
    bare,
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
    domSpec,
    editableChrome,
    isNestedContentRoot = false,
    overlayHost,
    placeholder,
    registry,
    renderPlaceholder,
    root,
    scrollContainer,
    style,
    unknownWidget,
    widgetConfigs,
    widgets,
  } = props;
  const isPaged = overlay?.isPagedVirtualized ?? false;
  const ctxInspect = useContext(EditorInspectorContext);
  const inspect = props.inspect ?? ctxInspect;
  const hasPh = hasPhUi(props);
  const tableView = props.tableView ?? registry?.tableView;
  const kit = editor.state.plugins;
  const hasMarks = Boolean(native?.portals.length);
  const createHbr =
    props.createHiddenBoundaryRegistry ?? native?.createHiddenBoundaryRegistry;
  const hbr = useMemo(() => createHbr?.() ?? null, [createHbr]);
  const sharedRef = usePlateEditableRef();
  const propsRef = useRef(props);
  const ownPortRef = useRef<unknown>(null);
  resolvedScrollRef.current ??= scrollContainer;
  const hasAuthored = Boolean(editor.getPort(AuthoredPolicyPort));
  const isPreview = Boolean(
    EDITOR_INTERNALS.get(editor)?.getActiveProjectionMode?.()
  );
  const subViewState = useCallback(
    (cb: () => void) => subscribeEditorViewState(editor, cb),
    [editor]
  );
  const roSnap = () =>
    computeEffectiveRo(editor, ownPortRef.current, props, isPreview);
  const effectiveRo = useSyncExternalStore(subViewState, roSnap, roSnap);
  const isPreviewOnly = !effectiveRo && isPreview;
  const roRef = useRef(effectiveRo);
  const previewRef = useRef(isPreviewOnly);
  const [portalState, setPortalState] = useState(() =>
    emptyPortalState(editor)
  );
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
    (registry && (hasKitComponents(kit) || widgetConfigs?.size)) ||
    hasWrap
  );
  const liveSnap = {
    b: hbr,
    h: sharedRef,
    m: hasMarks,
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
          !isHoleCulled(editor, root, mountedKeys, hole.key, hole) &&
          !tableView?.skipHole?.(editor, root, hole, liveMap)
        ) {
          ready = false;
          break;
        }
      }
      syncAttr(el, CLEANUP_ATTRS[3], ready ? null : 'true');
      syncAttr(el, CLEANUP_ATTRS[4], ready ? 'true' : null);
    },
    [editor, hydBox, root, tableView]
  );

  const nsf = resolveNodeSelectionFocusElement(props.nodeSelectionFocus);
  const isFocused = Boolean(
    isEditorFocused(editor) ||
    isTargetInEl(nsf, nsf?.ownerDocument?.activeElement)
  );
  useLayoutEffect(
    () =>
      subscribeEditorViewState(editor, () => {
        const el = internalEditableRef.current;
        const p = propsRef.current;
        if (
          el &&
          !hasAuthored &&
          !p.nodeSelectionFocus &&
          !getFacetEntryByName(editor.state.plugins, 'platejs:inject') &&
          computeEffectiveRo(editor, ownPortRef.current, p) === roRef.current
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
        return set ? (notifySetSafe(set), true) : false;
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
    if (!renderInitialEditableHtml || isClient || effectiveVirtualize) {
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
      getDecoOps(editor)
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
  const frozenKeys = frozen[3];
  const frozenHtml = frozen[4];

  // React 19 ref callback with cleanup: mounts synchronously on commit (zero blank frame)
  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      const st = getSt(stRef, editor);
      const curHoles = () => (st.h[0] === editor ? st.h[1] : EMPTY_MAP);
      const pushMap = (map: ReadonlyMap<NodeKey, WidgetHoleInfo>) =>
        setPortalState((x) => ({ ...x, editor, map }));
      const S = liveRef.current.s;
      const setRefs = (v: HTMLDivElement | null) => {
        internalEditableRef.current = v;
        S.setMountedEditable(v ? v : (prev) => (prev === el ? null : prev));
        if (
          liveRef.current.h &&
          (!root || root === 'main') &&
          (v || liveRef.current.h.current === el)
        ) {
          liveRef.current.h.current = v;
        }
        assignRef(propsRef.current.editableRef, v);
        assignRef(propsRef.current.ref, v);
      };
      setRefs(el);
      if (!el) return undefined;

      const curP = () => propsRef.current;
      const chrome = curP().editableChrome;
      const prevAct = st.a;
      const sameAct = prevAct[0] === editor && prevAct[2] === root;
      if (!frozenKeys && prevAct[0] && !sameAct) el.replaceChildren();
      if (frozenKeys?.size) {
        for (const h of el.querySelectorAll(`[${ATTR_NODE_KEY}]`)) {
          const k = frozenKeys.get(getAttr(h, ATTR_NODE_KEY) ?? '');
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

      const hasLivePh = () => hasPhUi(curP());
      let prevEmpty = Boolean(chrome?.[3](editor, root));
      let pendFlush = false;
      const viewRootKey = root ?? 'main';
      const normViewRoot = normalizeRoot(root);
      let mountedHandle: MountedEditorHandle | null = null;
      const flushSync = () => {
        if (
          !isComposingRef.current &&
          mountedHandle &&
          handleRef.current === mountedHandle
        ) {
          mountedHandle.flush();
          hostExt?.syncInjects?.(true);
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
        if (!getFacetEntryByName(editor.state.plugins, 'platejs:inject')) {
          return;
        }
        chrome?.[9]?.(editor);
        hostExt?.syncInjects?.(true);
      };

      addListener(el, 'compositionstart', () => setComp(true), true);
      if (S.bare) {
        for (const n of NATIVE_EVS) {
          addListener(el, n.toLowerCase(), (e) =>
            (curP() as Record<string, any>)[`on${n}`]?.(e)
          );
        }
        addListener(el, 'beforeinput', (e) => {
          if (curP().onDOMBeforeInput?.(e as InputEvent, { editor }) === true) {
            // native-override: caller returned true from onDOMBeforeInput to cancel native input
            e.preventDefault();
          }
        });
      }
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
      const checkRo = (port: unknown, p: ResolvedViewProps) => {
        if (computeEffectiveRo(editor, port, p) !== roRef.current) {
          EDITOR_INTERNALS.get(editor)?.notifyViewState?.();
        }
      };
      const makeHostExt = (
        fn: NonNullable<ResolvedViewProps['interactions']>
      ) =>
        fn({
          S,
          addListener,
          checkRo,
          editor,
          el,
          getLiveMap,
          isPaged,
          liveRef,
          normViewRoot,
          onCleanup,
          ownPortRef,
          previewRef,
          propsRef,
          resolvedScroll,
          roRef,
          root,
          setPortalState,
          viewRootKey,
        });
      const initInt = curP().interactions;
      let hostExt = initInt ? makeHostExt(initInt) : null;
      st.hx = hostExt;

      if (sameAct && chrome?.[6](editor)) {
        roRef.current = computeEffectiveRo(
          editor,
          ownPortRef.current,
          curP(),
          previewRef.current
        );
        S.bump();
      }

      const getPredOpts = (incPh = true) => ({
        decos: liveRef.current.o?.compiledDecorations.decoratedBlockIndices,
        hasPh: incPh && hasLivePh() && Boolean(curP().editableChrome?.[8]),
        hasWrap: liveRef.current.w[3],
        props: curP(),
      });
      const isFast = () =>
        !(
          liveRef.current.n ||
          curP().unknownWidget ||
          hasLivePh() ||
          liveRef.current.o?.compiledDecorations.hasAny ||
          curP().domSpec?.element
        );

      const markHosts = new Set<HTMLElement>();
      const syncAttrName = 'data-editor-dom-sync-reason';
      const flushMarkHosts = (seed = false) => {
        if (!liveRef.current.m) return;
        const own = (h: HTMLElement) => h.closest('[data-editor]') === el;
        if (seed) {
          el.querySelectorAll<HTMLElement>(`[${syncAttrName}]`).forEach(
            (h) => own(h) && markHosts.add(h)
          );
        }
        const active: HTMLElement[] = [];
        for (const h of markHosts) {
          if (h.isConnected && hasAttr(h, syncAttrName) && own(h)) {
            active.push(h);
          } else markHosts.delete(h);
        }
        markHostStore.publish(active, editor.state.docVersion);
      };

      const bwTracker = (
        getFacetEntryByName(
          editor.state.plugins,
          'platejs/react:boundWidget'
        ) as Record<symbol, any> | undefined
      )?.[FACET_RUNNER];
      const hostHooks = registry?.widgetHost ?? native?.hooks;
      const widgetHooks: import('../dom/types').WidgetHoleHooks = {
        ...(bwTracker && {
          createHoleTracker: ({ collectChildren, hooks }) =>
            bwTracker(
              hooks,
              collectChildren ?? ((n: HTMLElement) => n.children)
            ),
        }),
        ...hostHooks,
        get applyStaticFallback() {
          return curP().applyWidgetStaticContent;
        },
        ...buildSharedWidgetHookPreds(
          editor,
          root,
          getLiveMap,
          () => getPredOpts(true),
          isFast
        ),
        hasWidgets: () =>
          getLiveMap().size > 0 ||
          Boolean(registry && hasKitComponents(editor.state.plugins)) ||
          hasDynamicWidgetPreds(editor, getPredOpts(true)),
        isFrameworkNode: isReactOwnedDomNode,
        onHoleAdded: (hole) => adoptHole(hole, 1),
        onHoleUpdated: (hole) => adoptHole(hole, 2),
        onSyncHoles: (next) => {
          flushMarkHosts();
          const prev = curHoles();
          const sameLen = st.h[0] === editor && prev.size === next.size;
          if (sameLen && !next.size) return;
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
          pushMap(merged);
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

      installRichDomHooks();
      const handle = mountEditor(el, editor, {
        ...curP(),
        adopt: true,
        adoptDom: adoptLinearDom,
        autoFocus: false,
        decorations: isFunction(curP().decorations)
          ? (curP().decorations as (ed: Editor) => any)
          : undefined,
        domSpec: mountDomSpec,
        extendedInput: extendedInputHost,
        extendHostPort: extendDomHostPort,
        foreignSurfaces,
        inspect,
        ...hostExt?.pagedMountOpts,
        nestedRoots:
          curP().nestedRoots &&
          ((ctx) =>
            curP().nestedRoots?.({
              ...ctx,
              sharedCtx: hostExt?.sharedCtx,
            } as any) ?? NOOP),
        placeholder: hasLivePh() ? undefined : curP().placeholder,
        readOnly: roRef.current,
        runtimeDecoratorOps: overlayHost?.runtimeDecoratorOps,
        get scrollContainer() {
          return curP().scrollContainer ?? resolvedScroll;
        },
        virtualize: effectiveVirtualize,
        widgetHooks,
      });
      mountedHandle = handle;
      flushMarkHosts(true);
      const unregisterRoot = chrome?.[4](editor, viewRootKey, handle);
      if (st.h[0] !== editor || !st.h[1].size) {
        syncReady(st, el, curHoles(), getLiveMap());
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
        hostExt?.onCompositionEnd?.();
      });

      externalTextRuntime?.bindMount(
        el,
        foreignSurfaces,
        handle,
        roRef.current,
        onCleanup
      );
      if (hostExt) hostExt.attach?.(handle);
      else {
        ownPortRef.current = editor.getPort(DOMHostPort);
        checkRo(ownPortRef.current, curP());
      }
      const syncRt = () => {
        const fn = curP().interactions;
        if (hostExt) hostExt.sync?.();
        else if (fn) {
          hostExt = makeHostExt(fn);
          st.hx = hostExt;
          hostExt.attach?.(handle);
        }
      };
      st.sc = syncRt;

      onCleanup(
        editor.subscribeCommit((commit) => {
          hostExt?.onCommit(commit);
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
      registry?.subscribeWrappers?.(editor, onCleanup, () => {
        if (handleRef.current === handle) schedFlush();
      });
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
        if (st.sc === syncRt) st.sc = null;
        ac.abort();
        cleanups.forEach((fn) => fn());
        const lastHostExt = hostExt;
        hostExt?.dispose();
        hostExt = null;
        if (st.hx === lastHostExt) st.hx = null;
        ownPortRef.current = null;
        setRefs(null);
        handleRef.current = null;
        hydBox.v?.sync?.();
        curP().onMounted?.(null);
        const finalize = () => {
          unregisterRoot?.();
          handle.destroy();
          lastHostExt?.afterDestroy();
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
      frozenKeys,
      handleRef,
      holeStore,
      hydBox,
      inspect,
      internalEditableRef,
      isComposingRef,
      isPaged,
      markHostStore,
      native?.hooks,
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
    externalTextRuntime?.real.setReadOnly(effectiveRo || isPreviewOnly);
    const el = mountedEditable ?? internalEditableRef.current;
    const st = getSt(stRef, editor);
    const holes = readHoles(st, editor, portalState);
    const mKeys = propsRef.current.viewport?.mountedKeys;
    for (const [key, hole] of holes) {
      const par = hole.container.parentElement;
      const host = par && hasAttr(par, ATTR_WIDGET_KEY) ? par : hole.container;
      const culled = isHoleCulled(editor, root, mKeys, key, hole);
      if (culled || hasAttr(host, 'data-viewport-culled')) {
        syncAttr(host, 'data-viewport-culled', culled ? 'true' : null);
        host.style.display = culled ? 'none' : '';
      }
    }
    if (el) {
      if (!effectiveRo && isFocused) recoverFocusedSpacer(el);
      syncReady(st, el, holes, widgetMap);
    }
    (
      globalThis as {
        readonly __EDITOR_REACT_RENDER_PROFILER__?: {
          readonly record?: (e: { readonly kind: string }) => void;
        };
      }
    ).__EDITOR_REACT_RENDER_PROFILER__?.record?.({ kind: 'editable' });
    st.sc?.();
    const handle = handleRef.current;
    if (!hasMarks) markHostStore.publish([], -1);
    const nextPw = [
      components,
      widgets,
      widgetConfigs,
      domSpec?.element,
      domSpec?.leaf,
    ];
    if (
      !shallowEqualObj(st.pw[1] as any, widgets) ||
      !shallowEqualObj(st.pw[0] as any, components) ||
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
    handle.updateOptions?.({
      ...propsRef.current,
      decorations: isFunction(props.decorations)
        ? props.decorations
        : undefined,
      placeholder: hasPh ? undefined : placeholder,
      readOnly: effectiveRo,
    });
    if (
      (hasMarks ||
        Boolean(getFacetEntryByName(editor.state.plugins, 'platejs:inject'))) &&
      st.ro !== effectiveRo &&
      !isComposingRef.current
    ) {
      handle.flush();
    }
    st.ro = effectiveRo;
    st.hx?.syncInjects?.(true);
  });

  useEffect(() => {
    const el = mountedEditable ?? internalEditableRef.current;
    const st = getSt(stRef, editor);
    const afEd = props.autoFocusOnEditable && !effectiveRo;
    if (!(props.autoFocus ?? afEd)) st.af = false;
    else if (el && !st.af) {
      st.af = true;
      if (!isTargetInEl(el, el.ownerDocument.activeElement)) {
        if (afEd) {
          queueMicrotask(() => {
            if (internalEditableRef.current === el && !roRef.current) {
              propsRef.current.onAutoFocusEditable?.();
              el.focus({ preventScroll: true });
            }
          });
        } else el.focus();
      }
    }
  }, [
    editor,
    effectiveRo,
    internalEditableRef,
    mountedEditable,
    props.autoFocus,
    props.autoFocusOnEditable,
    stRef,
  ]);

  const nativeFeatureList = native?.features;
  const clearFeatures = useCallback(() => clearStFeatures(stRef), [stRef]);
  useLayoutEffect(() => {
    const handle = handleRef.current;
    const el = mountedEditable;
    const mountedF = getSt(stRef, editor).fm;
    if (!el || !handle) {
      clearFeatures();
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
      while (f.overlayKey === undefined && desiredF.has(key)) {
        key = `${String(key)}#`;
      }
      desiredF.set(key, f);
    });
    for (const [k, [fn, feat]] of mountedF) {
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
    clearFeatures,
    editor,
    handleRef,
    mountedEditable,
    nativeFeatureList,
    resolvedScrollRef,
    root,
    scrollContainer,
    stRef,
  ]);
  useLayoutEffect(
    () => clearFeatures,
    [clearFeatures, editor, mountedEditable, root]
  );

  const activeHoles =
    portalState.editor === editor ? portalState.map : EMPTY_MAP;
  const chromeState = chromeBox.v;
  const portals: React.ReactElement[] = [];
  let phInHole = false;
  const mountedKeys = props.viewport?.mountedKeys;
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
    if (
      isHoleCulled(editor, root, mountedKeys, key, hole) ||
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
        NativeBlockContent);
    if (!comp) continue;
    const bd = overlay?.getBlockDeco(hole, key);
    const ownsPh = registry?.ownsPlaceholder(comp) ?? false;
    const ph = chromeState?.[8](key, hole.node, ownsPh);
    if (ph) phInHole = true;
    portals.push(
      createElement(PortalSlot, {
        comp,
        deco: bd?.[0],
        editor,
        env: slotEnv,
        gen:
          portalState.redrawAllGen +
          (portalState.redrawKeyGens.get(String(key)) ?? 0),
        hole,
        idx: bd?.[1],
        key: `${key}:${getPortalContainerId(hole.container)}`,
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
  const bareSlots = bare ? getSlotsMap(editor.state.plugins) : null;
  const bareEl = (n: string) =>
    (bareSlots?.get(n) ?? []).map(({ component: C }, i) =>
      createElement(C as React.ComponentType<any>, {
        editableRef: session.internalEditableRef,
        editor,
        key: `${n}:${i}`,
      })
    );
  const wrapContent = chromeState?.[3] ?? [];
  const rawTab = props.tabIndex ?? attributes?.tabIndex;
  const baseStyle = props.disableDefaultStyles
    ? style
    : { ...DEFAULT_STYLE, ...style };
  const roAttr = effectiveRo ? 'true' : undefined;
  const divProps: Record<string, unknown> = {
    role: 'textbox',
    'aria-multiline': 'true',
    ...attributes,
    'aria-disabled': props.disabled ? 'true' : undefined,
    'aria-readonly': roAttr,
    className: withEditorClass(props.className),
    contentEditable: effectiveRo ? 'false' : 'true',
    dangerouslySetInnerHTML: frozenHtml,
    'data-editor': 'true',
    'data-editor-focused': String(isFocused),
    [CLEANUP_ATTRS[1]]: isPaged ? 'true' : undefined,
    'data-editor-root': root ?? 'main',
    [CLEANUP_ATTRS[0]]: effectiveVirtualize && !isPaged ? 'true' : undefined,
    'data-placeholder': hasPh ? undefined : placeholder,
    'data-readonly': roAttr,
    ref: editableRefCallback,
    style:
      effectiveVirtualize && !scrollContainer && !wrapContent.length
        ? {
            maxHeight: `${props.viewportHeightPx ?? 600}px`,
            overflowY: 'auto',
            position: 'relative',
            ...baseStyle,
          }
        : baseStyle,
    suppressHydrationWarning: true,
    tabIndex:
      rawTab !== undefined && Number.isFinite(+rawTab) ? +rawTab : undefined,
  };
  for (const [k, val] of Object.entries(props)) {
    if (val !== undefined && DIV_FWD_RE.test(k)) divProps[k] = val;
  }
  const editableNode = wrapContent.reduce<React.ReactElement>(
    (ch, { component: W, key }) => createElement(W, { key }, ch),
    React.createElement('div', divProps)
  );
  const { dragRuntime, highlights, peerViews, rootComponent, toroidal } = props;
  const renderers = useMemo(
    () => ({
      PlateViewComponent: PlateViewCore,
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
  const hasPortals = isNestedContentRoot || portals.length > 0;
  let tree: React.ReactElement = createElement(
    Fragment,
    null,
    ...(chromeState?.[0] ?? bareEl('beforeEditable')),
    editableNode,
    ...(chromeState?.[1] ?? bareEl('afterEditable')),
    ...markPortals,
    ...(chromeState?.[2] ?? []),
    wrapProviders(
      [
        (isNestedContentRoot || isPaged) && [
          PaginationViewportBridgeContext.Provider,
          null,
        ],
        [EditorReadOnlyContext.Provider, effectiveRo],
        (effectiveRo || hasPortals) && [
          PortalReadOnlyContext.Provider,
          effectiveRo,
        ],
        hasPortals && [PortalPlaceholderContext.Provider, undefined],
      ],
      portals
    )
  );
  tree = (nativeFeatureList ?? []).reduceRight(
    (ch, f, i) =>
      f.wrap ? createElement(f.wrap, { key: f.name ?? i }, ch) : ch,
    tree
  );
  const WrapDisp = needsReg ? registry?.WrapDispatcher : null;
  const wrappedTree = wrapProviders(
    [
      props.inspect && [EditorInspectorContext.Provider, props.inspect],
      [ViewEditableContext.Provider, mountedEditable],
      [HiddenBoundaryRegistryContext.Provider, hbr],
      [PlateViewRenderersContext.Provider, renderers],
    ],
    WrapDisp ? createElement(WrapDisp, { editor, root }, tree) : tree
  );
  return (bareSlots?.get('wrapRoot') ?? []).reduceRight(
    (ch, { component: W }, i) =>
      createElement(
        W as React.ComponentType<any>,
        { editableRef: session.internalEditableRef, key: i },
        ch
      ),
    externalTextRuntime ? externalTextRuntime.wrap(wrappedTree) : wrappedTree
  );
}
