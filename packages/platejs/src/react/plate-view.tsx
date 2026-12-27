import type React from 'react';
import {
  type ComponentType,
  createElement,
  Fragment,
  memo,
  type ReactElement,
  type ReactNode,
  Suspense,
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
  blockCount,
  childrenGet,
  type CompiledPlugins,
  componentFacet,
  decorationFacet,
  DOMHostPort,
  facet,
  injectFacet,
  isEditorFocused,
  isEditorViewing,
  type NodeKey,
  nodeKey as plateNodeKey,
  type Path,
  pathEquals,
  selectionGet,
  slotFacet,
  subscribeEditorViewState,
  type TextNode,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { getOrInit, isFunction, isString } from '../core/plugin-utils';
import { setEditorViewComposing } from '../core/view-composition';
import type { DOMSpec, MountedEditorHandle } from '../dom';
import { adoptLinearDom } from '../dom/adopt';
import {
  type DecorationPortalHost,
  getDecorationPortalHosts,
  subscribeDecorationPortals,
} from '../dom/deco-portals';
import {
  ATTR_NODE_KEY,
  ATTR_WIDGET_KEY,
  getAttr,
  hasAttr,
  isIdleEl,
  withEditorClass,
} from '../dom/dom-tree';
import { isEditableFocusedElement } from '../dom/editing-host';
import { createForeignSurfaceRegistry } from '../dom/foreign-surface';
import { mountEditor } from '../dom/mount';
import type { WidgetHoleHooks, WidgetHoleInfo } from '../dom/types';
import {
  EditorContext,
  useEditor,
  useEditorKit,
  usePlateEditableRef,
} from './context';
import {
  ADAPTED_REGISTRY_WIDGETS,
  assignRef,
  type ChromeRuntime,
  clearAttrs,
  EditorInspectorContext,
  EditorReadOnlyContext,
  EditorViewFeatures,
  getPortalContainerId,
  getViewFacetKind,
  hasDOMSelectionInEl,
  HiddenBoundaryRegistryContext,
  isTargetInEl,
  isUnknownPreservedElement,
  isValidReactComponent,
  type NativeViewFacetCtx,
  NOOP,
  normalizeRoot,
  notifyRootFocusListeners,
  notifySetSafe,
  type PlaceholderSlotConfig,
  type PlateViewProps,
  PlateViewRenderersContext,
  PortalContainerContext,
  type PortalHoleStore,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  recoverFocusedSpacer,
  type ResolvedViewProps,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  sameHole,
  subscribeSet,
  syncAttr,
  ViewEditableContext,
  WidgetErrorBoundary,
  wrapProviders,
} from './plate-view-shared';
import { createPortal } from './portal';
import type { Editor } from './types';
import {
  isReactOwnedDomNode,
  markReactOwnedSubtree,
  syncWidgetHostElementAttr,
} from './widget-host';
import {
  buildLiteWidgetHookPreds,
  compileWidgetMap,
  computeLiteWidgetTypes,
  hasDynamicLiteWidgetPreds,
  NativeBlockContent,
  shallowEqualObj,
} from './widget-map';
import type { BoundWidgetConfig, WidgetComponentProps } from './widgets';

export {
  EditorInspectorContext,
  ElementContext,
  type ElementContextValue,
  type PlateViewProps,
  ViewEditableContext,
} from './plate-view-shared';

const EMPTY_MAP: ReadonlyMap<any, any> =
  /*#__PURE__*/
  new Map();
const EMPTY_HTML = { __html: '' } as const;
const NOOP_SUB = () => NOOP;
const RET_TRUE = () => true;
const RET_FALSE = () => false;
const REACT_LAZY_TYPE =
  /*#__PURE__*/
  Symbol.for('react.lazy');
const CLEANUP_ATTRS =
  'virtualized paged-virtualized viewport-selection portals-pending portals-ready'
    .split(' ')
    .map((s) => `data-editor-${s}`);
const NATIVE_EVS = 'Copy Cut Paste Input DragStart DragEnd'.split(' ');
const DIV_FWD_RE =
  /^(aria-|data-|autoC|(id|title|role|dir|lang|hidden|spellCheck|inputMode|enterKeyHint|translate|draggable|accessKey|on(Blur|Click|Drag(Leave|Over)|Drop|Focus|(Key|Mouse|Pointer)(Down|Up))(Capture)?)$)/;
const DEFAULT_STYLE: React.CSSProperties = {
  outline: 'none',
  overflowWrap: 'break-word',
  position: 'relative',
  whiteSpace: 'pre-wrap',
  zIndex: 0,
};

function PortalSlotInner(p: {
  readonly chrome?: ChromeRuntime;
  readonly comp: ComponentType<WidgetComponentProps<any>>;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly holeStore: PortalHoleStore;
  readonly onMount: (container: HTMLElement, mounted: boolean) => void;
  readonly ownsPh: boolean;
  readonly ph?: PlaceholderSlotConfig;
  readonly reg: boolean;
  readonly ro: boolean;
  readonly syncNodeViewHost?: import('./plate-view-shared').SyncRegistryHostFn;
  readonly gen?: number;
  readonly kit: CompiledPlugins;
}) {
  'use no memo';
  const {
    chrome,
    comp: C,
    editor,
    hole: init,
    holeStore,
    onMount,
    ownsPh,
    ph,
    reg,
    syncNodeViewHost,
  } = p;
  const { key } = init;
  const sub = useCallback(
    (fn: () => void) => holeStore[2](key, fn),
    [key, holeStore]
  );
  const snap = () => holeStore[0](key, init);
  const hole = useSyncExternalStore(sub, snap, snap);
  const { container } = hole;
  useLayoutEffect(() => {
    markReactOwnedSubtree(container);
    onMount(container, true);
    return () => onMount(container, false);
  }, [container, onMount]);
  useLayoutEffect(() => {
    markReactOwnedSubtree(container);
    if (reg) syncWidgetHostElementAttr(hole, editor, syncNodeViewHost);
  });
  let node: ReactNode = createElement(C, {
    contentDOM: hole.contentDOM,
    editor,
    node: hole.node,
    nodeKey: hole.key,
  });
  if (ph && !ownsPh && chrome) {
    node = createElement(
      chrome.PlaceholderPortalWrapper,
      {
        ...ph,
        renderPlaceholder:
          ph.renderPlaceholder ?? chrome.defaultRenderPlaceholder,
      },
      node
    );
  }
  if (
    reg ||
    ph !== undefined ||
    (C as { $$typeof?: symbol } | null)?.$$typeof === REACT_LAZY_TYPE
  ) {
    node = createElement(Suspense, { fallback: null }, node);
  }
  return createPortal(
    wrapProviders(
      [
        reg && [PortalContainerContext.Provider, container],
        ownsPh && ph !== undefined && [PortalPlaceholderContext.Provider, ph],
      ],
      createElement(WidgetErrorBoundary, null, node)
    ),
    container,
    `${key}:${getPortalContainerId(container)}`
  );
}

const PortalSlot =
  /*#__PURE__*/
  memo(
    PortalSlotInner,
    (a, b) =>
      sameHole(a.hole, b.hole) &&
      shallowEqualObj(a.ph as any, b.ph as any) &&
      shallowEqualObj(a as any, b as any, 'hole', 'ph')
  );

function DecoPortalContent({
  render,
}: {
  readonly render: () => unknown;
  readonly version: number;
}): ReactNode {
  return render() as ReactNode;
}

function DecoPortalItemInner({
  entry,
}: {
  readonly entry: DecorationPortalHost;
}): ReactElement {
  const { host, render, version } = entry;
  useLayoutEffect(() => {
    markReactOwnedSubtree(host);
  });
  return createPortal(
    createElement(
      WidgetErrorBoundary,
      null,
      createElement(
        Suspense,
        { fallback: null },
        createElement(DecoPortalContent, { render, version })
      )
    ),
    host,
    `${entry.key}:${getPortalContainerId(host)}`
  );
}

const DecoPortalItem =
  /*#__PURE__*/
  memo(
    DecoPortalItemInner,
    (a, b) =>
      a.entry.host === b.entry.host &&
      a.entry.key === b.entry.key &&
      a.entry.render === b.entry.render &&
      a.entry.version === b.entry.version
  );

function DecorationPortals({
  editable,
}: {
  readonly editable: HTMLElement | null;
}): ReactElement | null {
  const sub = useCallback(
    (fn: () => void) => subscribeDecorationPortals(editable, fn),
    [editable]
  );
  const snap = () => getDecorationPortalHosts(editable);
  const hosts = useSyncExternalStore(sub, snap, snap);
  if (!hosts.length) return null;
  return createElement(
    Fragment,
    null,
    ...hosts.map((entry) =>
      createElement(DecoPortalItem, {
        entry,
        key: `${entry.key}:${getPortalContainerId(entry.host)}`,
      })
    )
  );
}

interface SurfaceState {
  a: [Editor | null, Map<NodeKey, WidgetHoleInfo>, string | undefined];
  af: boolean;
  fm: Map<
    unknown,
    readonly [() => void, NativeViewFacetCtx['features'][number]]
  >;
  g: number;
  h: [Editor, Map<NodeKey, WidgetHoleInfo>];
  hx: ReturnType<NonNullable<ResolvedViewProps['attachHostRuntime']>> | null;
  l: MountedEditorHandle | null;
  m: WeakSet<HTMLElement>;
  pw: readonly unknown[];
  ro: boolean;
  sc: (() => void) | null;
}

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

const emptyPortalState = (editor: Editor) => ({
  editor,
  map: EMPTY_MAP as ReadonlyMap<NodeKey, WidgetHoleInfo>,
  redrawAllGen: 0,
  redrawKeyGens: EMPTY_MAP as ReadonlyMap<string, number>,
});

const readHoles = (
  st: SurfaceState,
  editor: Editor,
  ps: ReturnType<typeof emptyPortalState>
) => (st.h[0] === editor ? st.h[1] : ps.editor === editor ? ps.map : EMPTY_MAP);

const isHoleCulled = (
  editor: Editor,
  root: string | undefined,
  mountedKeys: ReadonlySet<NodeKey> | undefined,
  key: NodeKey,
  hole: WidgetHoleInfo
) => {
  if (!mountedKeys || mountedKeys.has(key)) return false;
  const p = resolveNodePath(editor, hole.node, key, root);
  const owner = p && p.length > 1 ? plateNodeKey(editor, [p[0]], root) : null;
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

const buildDomSpec = (
  editor: Editor,
  getProps: () => ResolvedViewProps,
  live: boolean,
  skipLeaf?: (path: Path) => boolean
): DOMSpec => {
  const d = () => getProps().domSpec;
  if (!live) {
    return { ...d() };
  }
  const base: DOMSpec = {
    get element() {
      return d()?.element;
    },
    get leaf() {
      return d()?.leaf;
    },
  };
  if (!skipLeaf) {
    return Object.defineProperty(base, 'decorateTextLeaf', {
      configurable: true,
      enumerable: true,
      get: () => d()?.decorateTextLeaf,
    });
  }
  return Object.defineProperty(base, 'decorateTextLeaf', {
    configurable: true,
    enumerable: true,
    get: () => {
      const fn = d()?.decorateTextLeaf;
      if (!fn) return undefined;
      const fnActive = (fn as { readonly isActive?: () => boolean }).isActive;
      return Object.assign(
        (leaf: TextNode, path: Path) => (skipLeaf(path) ? [] : fn(leaf, path)),
        fnActive ? { isActive: fnActive } : undefined
      );
    },
  });
};

const compileWidgets = (
  editor: Editor,
  kit: CompiledPlugins,
  hasNodeViewHost: boolean,
  hasTableView: boolean,
  opts: Pick<
    ResolvedViewProps,
    'components' | 'nodeViewHost' | 'widgetConfigs' | 'widgets'
  >
) => {
  const map = compileWidgetMap(
    kit,
    editor.state.schema,
    hasNodeViewHost ? opts.nodeViewHost?.mountNodeViewComponent : undefined,
    opts.widgets,
    opts.components,
    opts.widgetConfigs
  );
  return [
    kit,
    map,
    computeLiteWidgetTypes(
      map,
      hasTableView,
      editor,
      hasNodeViewHost ? opts.nodeViewHost?.addNodeViewWidgetTypes : undefined
    ),
    Boolean(hasNodeViewHost && opts.nodeViewHost?.hasAnyNodeWrappers(editor)),
  ] as const;
};

/** Low-level DOM editable host rendered directly under `<Plate>` or inside `<EditorRoot>`. */
export function PlateViewCore(input: ResolvedViewProps): ReactElement {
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
  const { domSpec: inDomSpec, nodeViews: inNodeViews } = input;
  const [native, compiledOpts] = useMemo(() => {
    let c: NativeViewFacetCtx | null = null;
    const ensure = (): NativeViewFacetCtx =>
      (c ??= {
        dom: {},
        features: [],
        leaf: inDomSpec?.leaf,
        widgets: new Map(),
      });
    if (ext) {
      for (const tok of ext.facetValues.keys()) {
        getViewFacetKind(tok)?.(ext.getFacet(tok), ensure(), editor);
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
    if (!c && !inNodeViews?.length) return [null, null] as const;
    const out = ensure();
    for (const { chrome, eager, node, renderStatic, spec } of inNodeViews ??
      []) {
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
        ...(out.hasNodeViewHost && { hasNodeViewHost: true }),
        ...(out.nodeViewHost && { nodeViewHost: out.nodeViewHost }),
        ...(out.attachHostRuntime && {
          attachHostRuntime: out.attachHostRuntime,
        }),
        ...(out.chromeRuntime && { chromeRuntime: out.chromeRuntime }),
        applyWidgetStaticContent: out.applyStatic,
        domSpec: {
          ...inDomSpec,
          ...(Object.keys(out.dom).length && {
            element: (n: any, p: Path) =>
              out.dom[n.type]?.(n, p) ?? inDomSpec?.element?.(n, p),
          }),
          ...(out.leaf && { leaf: out.leaf }),
        },
        widgetConfigs: out.widgets,
      },
    ] as const;
  }, [activeFeat, editor, ext, inDomSpec, inNodeViews]);

  const { virtualized } = input;
  const windowOptions =
    typeof virtualized === 'object' ? virtualized : undefined;
  const threshold = windowOptions?.threshold;
  const subscribeThreshold = useCallback(
    (notify: () => void) =>
      typeof threshold === 'number' && threshold > 0
        ? editor.subscribe(notify)
        : NOOP,
    [editor, threshold]
  );
  const aboveThreshold = () =>
    typeof threshold !== 'number' ||
    blockCount(editor, input.root) >= threshold;
  const enabled = useSyncExternalStore(
    subscribeThreshold,
    aboveThreshold,
    aboveThreshold
  );
  const props: ResolvedViewProps = {
    ...input,
    estimatedBlockSize:
      windowOptions?.estimatedBlockSize ?? input.estimatedBlockSize,
    overscan: windowOptions?.overscan ?? input.overscan,
    virtualize: input.virtualize ?? (Boolean(virtualized) && enabled),
    ...compiledOpts,
  };
  const chrome = props.chromeRuntime;
  const bare = !input.useChrome && !input.isNestedContentRoot;
  const useChrome = Boolean(props.useChrome);
  const {
    attributes,
    components,
    disableDefaultStyles,
    domSpec,
    hasNodeViewHost = false,
    isNestedContentRoot = false,
    placeholder,
    renderPlaceholder,
    root,
    scrollContainer,
    style,
    tableView,
    unknownWidget,
    widgetConfigs,
    widgets,
  } = props;
  const hasPh =
    useChrome &&
    (isFunction(renderPlaceholder) ||
      (isString(placeholder) && placeholder.length > 0));
  const ctxInspect = useContext(EditorInspectorContext);
  const inspect = props.inspect ?? ctxInspect;
  const activeKit = editor.state.plugins;
  const createHbr =
    props.createHiddenBoundaryRegistry ?? native?.createHiddenBoundaryRegistry;
  const hbr = useMemo(() => createHbr?.() ?? null, [createHbr]);
  const sharedRef = usePlateEditableRef();
  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const [isPrinting, setIsPrinting] = useState(false);
  const [composingPh, setComposingPh] = useState(false);
  const [renderTick, bumpRender] = useState(0);
  const bump = useCallback(() => bumpRender((v) => v + 1), []);
  const effectiveVirtualize = Boolean(
    props.virtualize && props.slotView && !isPrinting
  );
  const externalTextRuntime = useMemo(
    () => props.externalTextHost?.createBridge(editor, root) ?? null,
    [editor, props.externalTextHost, root]
  );
  const [bag] = useState(() => ({
    handleRef: { current: null as MountedEditorHandle | null },
    internalEditableRef: { current: null as HTMLDivElement | null },
    isComposingRef: { current: false },
    pointerDownInEditableRef: { current: false },
    resolvedScrollRef: { current: undefined as HTMLElement | null | undefined },
    stRef: { current: null as SurfaceState | null },
  }));
  const {
    handleRef,
    internalEditableRef,
    isComposingRef,
    pointerDownInEditableRef,
    resolvedScrollRef,
    stRef,
  } = bag;
  resolvedScrollRef.current ??= scrollContainer;
  const propsRef = useRef(props);
  const ownPortRef = useRef<unknown>(null);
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
      compileWidgets(editor, activeKit, hasNodeViewHost, Boolean(tableView), {
        components,
        nodeViewHost: props.nodeViewHost,
        widgetConfigs,
        widgets,
      }),
    [
      activeKit,
      components,
      editor,
      hasNodeViewHost,
      props.nodeViewHost,
      tableView,
      widgetConfigs,
      widgets,
    ]
  );
  const [, widgetMap, , hasWrap] = compiled;
  const needsReg = Boolean(
    components ||
    isFunction(unknownWidget) ||
    (hasNodeViewHost &&
      (activeKit.getFacet(componentFacet).size || widgetConfigs?.size)) ||
    hasWrap
  );
  const liveSnap = {
    b: hbr,
    h: sharedRef,
    n: needsReg,
    p: portalState,
    s: {
      bare,
      bump,
      handleRef,
      internalEditableRef,
      isComposingRef,
      pointerDownInEditableRef,
      setMountedEditable,
    },
    w: compiled,
  };
  const liveRef = useRef(liveSnap);
  useInsertionEffect(() => {
    liveRef.current = liveSnap;
    propsRef.current = props;
    roRef.current = effectiveRo;
    previewRef.current = isPreviewOnly;
  });

  useEffect(
    () =>
      props.virtualize && useChrome && chrome
        ? chrome.observePrintMedia(window, setIsPrinting)
        : undefined,
    [chrome, props.virtualize, useChrome]
  );
  const emptySnap = () =>
    Boolean(hasPh && chrome?.isSingleEmptyDefaultBlock(editor, root));
  const subEmpty = useCallback(
    (fn: () => void) =>
      hasPh
        ? editor.subscribe((c: any) => {
            if (c.docChanged || c.sessionSwapped) {
              fn();
              bump();
            }
          })
        : NOOP,
    [bump, editor, hasPh]
  );
  const isEmpty = useSyncExternalStore(subEmpty, emptySnap, emptySnap);

  const syncReady = useCallback(
    (
      st: SurfaceState,
      el: HTMLElement | null,
      holes: ReadonlyMap<NodeKey, WidgetHoleInfo>,
      liveMap: ReadonlyMap<string, BoundWidgetConfig<any>>
    ) => {
      if (!el) return;
      const mountedKeys = propsRef.current.viewport?.mountedKeys;
      let ready = true;
      for (const hole of holes.values()) {
        if (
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
    [editor, root, tableView]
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
          !facet(editor, injectFacet).length &&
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

  const onPortalMount = useCallback(
    (c: HTMLElement, mounted: boolean) => {
      const st = getSt(stRef, editor);
      const L = liveRef.current;
      st.m[mounted ? 'add' : 'delete'](c);
      const el = internalEditableRef.current;
      if (!el || (!mounted && !c.isConnected)) return;
      syncReady(st, el, readHoles(st, editor, L.p), L.w[1]);
      if (
        L.n &&
        !L.s.pointerDownInEditableRef.current &&
        isEditableFocusedElement(el)
      ) {
        const sel = selectionGet(editor);
        if (
          sel?.kind === 'text' &&
          normalizeRoot(sel.root) === normalizeRoot(root) &&
          (sel.anchor.offset !== sel.focus.offset ||
            !pathEquals(sel.anchor.path, sel.focus.path)) &&
          !hasDOMSelectionInEl(el, true)
        ) {
          handleRef.current?.syncSelectionToDOM?.();
        }
      }
    },
    [editor, handleRef, internalEditableRef, root, stRef, syncReady]
  );

  const unkWidget = useMemo(
    () =>
      isFunction(unknownWidget) && chrome
        ? chrome.adaptUnknownWidget(unknownWidget, root)
        : null,
    [chrome, root, unknownWidget]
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
      domSpec || facet(editor, decorationFacet).length > 0
    );
    return [
      editor,
      root,
      effectiveVirtualize,
      hk,
      renderInitialEditableHtml(
        editor,
        root,
        hasDeco ? buildDomSpec(editor, () => props, false) : undefined,
        widgetMap,
        hk,
        props,
        effectiveRo,
        undefined,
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
            Boolean(curP().hasNodeViewHost),
            Boolean(curP().tableView),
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
          liveRef.current.n
            ? propsRef.current.nodeViewHost?.syncNodeViewHost
            : undefined,
          roRef.current
        );
        handledHoles.add(hole);
        if (mode) {
          tableView?.detachTableHoleIfMounted(hole, st.m.has(hole.container));
        }
      };

      const hasLivePh = () =>
        Boolean(
          curP().useChrome &&
          (isFunction(curP().renderPlaceholder) ||
            (isString(curP().placeholder) && curP().placeholder))
        );
      let prevEmpty = Boolean(
        curP().chromeRuntime?.isSingleEmptyDefaultBlock(editor, root)
      );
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
          hostExt?.syncInjects(true);
        }
      };
      const schedFlush = () =>
        isComposingRef.current ? (pendFlush = true) : flushSync();
      const setComp = (active: boolean) => {
        isComposingRef.current = active;
        setEditorViewComposing(editor, active);
        if (hasLivePh()) {
          setComposingPh(active);
          bump();
        }
      };
      const syncCompInjects = () => {
        if (!facet(editor, injectFacet).length) return;
        notifyRootFocusListeners(editor);
        hostExt?.syncInjects(true);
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
      const initChrome = curP().useChrome ? curP().chromeRuntime : undefined;
      if (initChrome) {
        initChrome.attachEmptyDocInsert(
          el,
          editor,
          root,
          normViewRoot,
          () => roRef.current || previewRef.current,
          isComposingRef,
          addListener
        );
        if (!curP().attachHostRuntime) {
          initChrome.attachPreviewWriteGuard(el, previewRef, addListener);
        }
      }

      const foreignSurfaces = createForeignSurfaceRegistry();
      const resolvedScroll = initChrome
        ? initChrome.resolveScrollContainer(
            el,
            curP().scrollContainer,
            effectiveVirtualize
          )
        : (curP().scrollContainer ?? (effectiveVirtualize ? el : undefined));
      resolvedScrollRef.current = resolvedScroll;
      const checkRo = (port: unknown, p: ResolvedViewProps) => {
        if (computeEffectiveRo(editor, port, p) !== roRef.current) {
          EDITOR_INTERNALS.get(editor)?.notifyViewState?.();
        }
      };
      const attachHost = curP().attachHostRuntime;
      const hostExt = attachHost
        ? attachHost({
            S,
            addListener,
            checkRo,
            editor,
            el,
            externalTextRuntime,
            getLiveMap,
            liveRef,
            normViewRoot,
            ownPortRef,
            previewRef,
            propsRef,
            resolvedScroll,
            roRef,
            root,
            setPortalState,
            viewRootKey,
          })
        : {
            afterDestroy: NOOP,
            attach: () => {
              ownPortRef.current = editor.getPort(DOMHostPort);
              checkRo(ownPortRef.current, curP());
            },
            dispose: NOOP,
            onCommit: NOOP,
            sharedCtx: null,
            sync: () => {
              ownPortRef.current = editor.getPort(DOMHostPort);
              checkRo(ownPortRef.current, curP());
            },
            syncInjects: NOOP,
          };
      st.hx = hostExt;

      if (sameAct && curP().chromeRuntime?.reviveEditorView(editor)) {
        roRef.current = computeEffectiveRo(
          editor,
          ownPortRef.current,
          curP(),
          previewRef.current
        );
        S.bump();
      }

      const getPredOpts = (incPh = true) => ({
        hasPh: incPh && hasLivePh(),
        hasWrap: liveRef.current.w[3],
        isEmptyBlock: (ed: Editor, r?: string) =>
          Boolean(curP().chromeRuntime?.isSingleEmptyDefaultBlock(ed, r)),
        props: curP(),
      });
      const isFast = () =>
        !(
          liveRef.current.n ||
          curP().unknownWidget ||
          hasLivePh() ||
          curP().domSpec?.element
        );

      const widgetHooks: WidgetHoleHooks = {
        isExternalText: externalTextRuntime?.skipLeaf,
        refreshDecorations: externalTextRuntime
          ? () => externalTextRuntime.real.refreshDecorations()
          : undefined,
        ...(curP().hasNodeViewHost &&
          curP().nodeViewHost?.nativeWidgetHostHooks),
        get applyStaticFallback() {
          return curP().applyWidgetStaticContent;
        },
        ...buildLiteWidgetHookPreds(
          editor,
          root,
          getLiveMap,
          () => getPredOpts(true),
          isFast
        ),
        hasWidgets: () =>
          getLiveMap().size > 0 ||
          Boolean(
            curP().hasNodeViewHost && facet(editor, componentFacet).size
          ) ||
          hasDynamicLiteWidgetPreds(editor, getPredOpts(true)),
        isFrameworkNode: isReactOwnedDomNode,
        onHoleAdded: (hole) => adoptHole(hole, 1),
        onHoleUpdated: (hole) => adoptHole(hole, 2),
        onSyncHoles: (next) => {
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
          syncReady(st, el, st.h[1], getLiveMap());
          pushMap(merged);
        },
        widgetTypes: () => {
          getLiveMap();
          return isFast() ||
            !hasDynamicLiteWidgetPreds(editor, getPredOpts(false))
            ? liveRef.current.w[2]
            : undefined;
        },
      };

      const handle = mountEditor(el, editor, {
        ...curP(),
        adopt: true,
        adoptDom: el.firstChild ? adoptLinearDom : undefined,
        autoFocus: false,
        decorations: curP().decorations as any,
        domSpec: buildDomSpec(
          editor,
          curP,
          true,
          externalTextRuntime?.skipLeaf
        ),
        foreignSurfaces,
        inspect,
        nestedRoots:
          curP().nestedRoots &&
          ((ctx) =>
            curP().nestedRoots?.({
              ...ctx,
              sharedCtx: hostExt.sharedCtx,
            } as any) ?? NOOP),
        placeholder: hasLivePh() ? undefined : curP().placeholder,
        readOnly: roRef.current,
        get scrollContainer() {
          return curP().scrollContainer ?? resolvedScroll;
        },
        virtualize: effectiveVirtualize,
        widgetHooks,
      });
      mountedHandle = handle;
      const unregisterRoot = initChrome?.registerMountedRootEditable(
        editor,
        viewRootKey,
        handle
      );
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
      });

      externalTextRuntime?.bindMount(
        el,
        foreignSurfaces,
        handle,
        roRef.current,
        onCleanup
      );
      hostExt.attach(handle);
      const syncRt = () => hostExt.sync();
      st.sc = syncRt;

      onCleanup(
        editor.subscribeCommit((commit) => {
          hostExt.onCommit(commit);
          if (commit.kitChanged) S.bump();
          if ((commit.docChanged || commit.sessionSwapped) && hasLivePh()) {
            const next = Boolean(
              curP().chromeRuntime?.isSingleEmptyDefaultBlock(editor, root)
            );
            if (next !== prevEmpty) {
              prevEmpty = next;
              schedFlush();
            }
          }
        })
      );
      if (curP().hasNodeViewHost) {
        curP().nodeViewHost?.subscribeWrapperStores(editor, onCleanup, () => {
          if (handleRef.current === handle) schedFlush();
        });
      }
      handleRef.current = handle;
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
        hostExt.dispose();
        if (st.hx === lastHostExt) st.hx = null;
        ownPortRef.current = null;
        setRefs(null);
        handleRef.current = null;
        curP().onMounted?.(null);
        const finalize = () => {
          unregisterRoot?.();
          handle.destroy();
          lastHostExt.afterDestroy();
          clearAttrs(el, CLEANUP_ATTRS);
        };
        const read = () => readHoles(st, editor, liveRef.current.p);
        const keep = curP().useChrome && el.isConnected;
        st.a = [editor, new Map(read()), root];
        const doc = el.ownerDocument;
        const focused = keep && isTargetInEl(el, doc.activeElement);
        const parent = focused ? el.parentElement : null;
        finalize();
        if (!keep) {
          if (curP().useChrome) el.replaceChildren();
          resetPortals(true);
          return;
        }
        queueMicrotask(() => {
          if (el.isConnected) return;
          el.replaceChildren();
          if (
            focused &&
            parent?.isConnected &&
            typeof FocusEvent === 'function' &&
            isIdleEl(doc.activeElement, doc)
          ) {
            parent.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
          }
          if (st.g === mountGen) {
            st.a = [null, new Map(), undefined];
            resetPortals(false);
          }
        });
      };
    },
    [
      bump,
      editor,
      effectiveVirtualize,
      externalTextRuntime,
      frozenKeys,
      handleRef,
      holeStore,
      inspect,
      internalEditableRef,
      isComposingRef,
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
    if (externalTextRuntime && props.createExternalDecorationReader) {
      externalTextRuntime.real.setRuntimeDecorationReader(
        props.createExternalDecorationReader(
          editor,
          root,
          Array.isArray(props.decorations)
            ? (props.decorations as any)
            : undefined
        )
      );
    }
    if (!handle || st.l !== handle) {
      st.l = handle;
      st.ro = effectiveRo;
      return;
    }
    handle.updateOptions?.({
      ...propsRef.current,
      decorations: props.decorations as any,
      placeholder: hasPh ? undefined : placeholder,
      readOnly: effectiveRo,
    });
    if (
      facet(editor, injectFacet).length > 0 &&
      st.ro !== effectiveRo &&
      !isComposingRef.current
    ) {
      handle.flush();
    }
    st.ro = effectiveRo;
    st.hx?.syncInjects(true);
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
  const clearFeatures = useCallback(() => {
    const fm = stRef.current?.fm;
    fm?.forEach(([fn]) => fn());
    fm?.clear();
  }, [stRef]);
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
      get readOnly() {
        return roRef.current;
      },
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

  const [beforeSlots, afterSlots, caretSlots, wrapSlots] = useMemo(() => {
    if (isNestedContentRoot) return [[], [], [], []] as const;
    if (!useChrome || !chrome) {
      const s = facet(editor, slotFacet);
      const mk = (n: string) =>
        (s.get(n) ?? []).map(({ component: C }, i) =>
          createElement(C as ComponentType<any>, {
            editableRef: internalEditableRef,
            editor,
            key: `${n}:${i}`,
          })
        );
      return [
        mk('beforeEditable'),
        mk('afterEditable'),
        [] as ReactElement[],
        (s.get('wrapContent') ?? []).map(({ component: W }, i) => ({
          component: W as ComponentType<{ readonly children?: ReactNode }>,
          key: `wrapContent:${i}`,
        })),
      ] as const;
    }
    return chrome.collectChromeSlots(editor, internalEditableRef);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- activeKit and renderTick invalidate slot output.
  }, [
    activeKit,
    chrome,
    editor,
    internalEditableRef,
    isNestedContentRoot,
    renderTick,
    useChrome,
  ]);

  const showPh = Boolean(placeholder && isEmpty && !composingPh);
  const firstBlock = hasPh ? childrenGet(editor, root)[0] : undefined;
  const firstKey = firstBlock ? plateNodeKey(editor, firstBlock, root) : null;
  const resolvedRenderPh = isFunction(renderPlaceholder)
    ? renderPlaceholder
    : chrome?.defaultRenderPlaceholder;

  const activeHoles =
    portalState.editor === editor ? portalState.map : EMPTY_MAP;
  const portals: ReactElement[] = [];
  let phInHole = false;
  const mountedKeys = props.viewport?.mountedKeys;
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
    const rawComp = isUnk
      ? unkWidget
      : (cfg?.component ??
        (hasNodeViewHost && props.nodeViewHost
          ? (() => {
              const rc = activeKit.getFacet(componentFacet).get(hole.node.type);
              const c = isValidReactComponent(rc)
                ? rc
                : props.nodeViewHost.findNodeViewComp(
                    activeKit,
                    hole.node.type,
                    editor
                  );
              return c
                ? props.nodeViewHost.mountNodeViewComponent(c)
                : needsReg || hasPh
                  ? props.nodeViewHost.DefaultPromotedWidget
                  : null;
            })()
          : null) ??
        NativeBlockContent);
    if (!rawComp) continue;
    const ownsPh = ADAPTED_REGISTRY_WIDGETS.has(rawComp);
    const ph =
      hasPh &&
      firstBlock &&
      ((firstKey !== null && key === firstKey) || hole.node === firstBlock)
        ? {
            disableDefaultStyles,
            placeholder,
            renderPlaceholder: resolvedRenderPh,
            showPlaceholder: showPh,
          }
        : undefined;
    if (ph) phInHole = true;
    portals.push(
      createElement(PortalSlot, {
        chrome,
        comp: rawComp,
        editor,
        gen:
          portalState.redrawAllGen +
          (portalState.redrawKeyGens.get(String(key)) ?? 0),
        hole,
        holeStore,
        key: `${key}:${getPortalContainerId(hole.container)}`,
        kit: activeKit,
        onMount: onPortalMount,
        ownsPh,
        ph,
        reg: needsReg || ownsPh,
        ro: effectiveRo,
        syncNodeViewHost: props.nodeViewHost?.syncNodeViewHost,
      })
    );
  }
  if (!phInHole && showPh && mountedEditable && placeholder && chrome) {
    portals.push(
      createElement(chrome.NativeBlockPlaceholderPortal, {
        attachKey: `${root ?? 'main'}:${renderTick}`,
        disableDefaultStyles,
        editable: mountedEditable,
        key: `__native-block-placeholder__:${root ?? 'main'}`,
        placeholder,
        renderPlaceholder: resolvedRenderPh,
      })
    );
  }

  const rawTab = props.tabIndex ?? attributes?.tabIndex;
  const baseStyle = disableDefaultStyles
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
    'data-editor-root': root ?? 'main',
    [CLEANUP_ATTRS[0]]: effectiveVirtualize ? 'true' : undefined,
    'data-placeholder': hasPh ? undefined : placeholder,
    'data-readonly': roAttr,
    ref: editableRefCallback,
    style:
      effectiveVirtualize && !scrollContainer && !wrapSlots.length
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
  const editableNode = wrapSlots.reduce<ReactElement>(
    (ch, { component: W, key }) => createElement(W, { key }, ch),
    createElement('div', divProps)
  );
  const { dragRuntime, highlights, peerViews, rootComponent } = props;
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
      unknownWidget,
      widgets,
    ]
  );
  const hasPortals = isNestedContentRoot || portals.length > 0;
  let tree: ReactElement = createElement(
    Fragment,
    null,
    ...beforeSlots,
    editableNode,
    ...afterSlots,
    ...caretSlots,
    wrapProviders(
      [
        [EditorReadOnlyContext.Provider, effectiveRo],
        (effectiveRo || hasPortals) && [
          PortalReadOnlyContext.Provider,
          effectiveRo,
        ],
        hasPortals && [PortalPlaceholderContext.Provider, undefined],
      ],
      [
        ...portals,
        createElement(DecorationPortals, {
          editable: mountedEditable,
          key: '__decoration-portals__',
        }),
      ]
    )
  );
  tree = (nativeFeatureList ?? []).reduceRight(
    (ch, f, i) =>
      f.wrap ? createElement(f.wrap, { key: f.name ?? i }, ch) : ch,
    tree
  );
  const wrappedTree = wrapProviders(
    [
      props.inspect && [EditorInspectorContext.Provider, props.inspect],
      [ViewEditableContext.Provider, mountedEditable],
      [HiddenBoundaryRegistryContext.Provider, hbr],
      [PlateViewRenderersContext.Provider, renderers],
    ],
    needsReg && hasNodeViewHost && props.nodeViewHost
      ? createElement(props.nodeViewHost.WrapDispatcher, { editor, root }, tree)
      : tree
  );
  const rootWraps = bare
    ? (facet(editor, slotFacet).get('wrapRoot') ?? [])
    : [];
  return rootWraps.reduceRight(
    (ch, { component: W }, i) =>
      createElement(
        W as ComponentType<any>,
        { editableRef: internalEditableRef, key: i },
        ch
      ),
    externalTextRuntime ? externalTextRuntime.wrap(wrappedTree) : wrappedTree
  );
}

/** React host for one DOM editable and its keyed widget portals. */
export function PlateView(input: PlateViewProps): ReactElement {
  const ed = useContext(EditorContext);
  return createElement(
    ((ed && EDITOR_INTERNALS.get(ed)?.reactViewHost) as
      | ComponentType<PlateViewProps>
      | undefined) || PlateViewCore,
    input
  );
}
