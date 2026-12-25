import React, {
  createContext,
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
  childrenGet,
  isEditorFocused,
  isEditorViewing,
  nodeKey,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { getOrInit, isString } from '../core/plugin-utils';
import { setEditorViewComposing } from '../core/view-composition';
import type { DOMSpec, MountedEditorHandle, WidgetHoleInfo } from '../dom';
import { withEditorClass } from '../dom/dom-tree';
import { createForeignSurfaceRegistry } from '../dom/foreign-surface';
import { createMinimalHoleTracker } from '../dom/hole-tracker.internal';
import { mountEditor } from '../dom/mount';
import { collectDirectChildElements } from '../dom/reconciler';
import { useEditor, useEditorKit, usePlateEditableRef } from './context';
import {
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
} from './pagination-bridge';
import {
  assignRef,
  clearAttrs,
  type CompiledStructuralDecorations,
  EditorInspectorContext,
  EditorReadOnlyContext,
  EMPTY_MARK_HOSTS,
  HiddenBoundaryRegistryContext,
  isTargetInEl,
  LazyExternalTextBridgeContext,
  type MarkHostSnapshot,
  type MarkHostStoreLike,
  type NativeHydrationControllerLike,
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
  resolveViewStages,
  restoreDOMSelectionIfDisturbed,
  revealStaticHiddenContentDOM,
  sameMarkHostSnap,
  snapshotDOMSelectionInSubtree,
  subscribeSet,
  syncAttr,
  VIEW_FACET_KIND,
  type ViewOverlaysHostStateLike,
  viewRangeDecorations,
} from './plate-view-shared';
import { isReactOwnedDomNode, syncWidgetHostElementAttr } from './widget-host';
import {
  buildSharedWidgetHookPreds,
  classifyHoleWidget,
  compileWidgetMap,
  hasDynamicWidgetPreds,
  NativeBlockContent,
  renderInitialEditableHtml,
  shallowEqualObj,
  widgetOptions,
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

export { recordFocusedRootEditable } from '../dom/roots/normalize';
export {
  EditorInspectorContext,
  ElementContext,
  type ElementContextValue,
  getLastFocusedModelEditor,
  getMountedRootKeys,
  isAnyMountedRootEditableFocused,
  type PlateViewProps,
  saveRootSelection,
  setLastFocusedModelEditor,
  subscribeLastFocusedModelEditor,
  subscribeMountedRoots,
  subscribeRootFocus,
} from './plate-view-shared';

export const ViewEditableContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);
/** Mount stages shared by every editor view in an application subtree. */
export const EditorViewStages =
  /*#__PURE__*/
  createContext<PlateViewProps['stages']>(undefined);
export { EditorReadOnlyContext };

const HOST_HOOK_KEYS =
  'adoptElement canCrossStaticWidget ensureVoidSpacer isStaticNodeHidden openSliceCursor resolveStaticTextPoint resolveVisibleStaticPoint stripHostChildren stripPortalText syncContentReadOnly syncStaticWidgetNav'.split(
    ' '
  ) as ReadonlyArray<keyof import('../dom').WidgetHoleHooks>;
const CLEANUP_ATTRS =
  'data-editor-virtualized data-editor-paged-virtualized data-editor-viewport-selection data-editor-portals-pending data-editor-portals-ready'.split(
    ' '
  );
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
const refBox = <T,>(current: T) => ({ current });

interface HydrationStoreSnap {
  readonly ctrl: NativeHydrationControllerLike | null;
  readonly version: number;
}
const EMPTY_HYDRATION_SNAP: HydrationStoreSnap =
  /*#__PURE__*/
  Object.freeze({ ctrl: null, version: 0 });
const GET_SERVER_HYDRATION_SNAP = () => EMPTY_HYDRATION_SNAP;

function createMarkHostStore(): MarkHostStoreLike & {
  readonly publish: (hosts: readonly HTMLElement[], version: number) => void;
} {
  let snap: MarkHostSnapshot = EMPTY_MARK_HOSTS;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snap,
    publish(hosts, version) {
      if (sameMarkHostSnap(snap, hosts, version)) return;
      snap = { hosts, version };
      notifySetSafe(listeners);
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
  };
}

function createHydrationStore() {
  let ctrl: NativeHydrationControllerLike | null = null;
  let unsub: (() => void) | null = null;
  let snap: HydrationStoreSnap = EMPTY_HYDRATION_SNAP;
  const listeners = new Set<() => void>();
  const read = () => {
    const version = ctrl?.getSnapshot() ?? 0;
    return snap.ctrl === ctrl && snap.version === version
      ? snap
      : (snap = { ctrl, version });
  };
  const emit = () => {
    read();
    notifySetSafe(listeners);
  };
  return {
    destroy() {
      unsub?.();
      unsub = null;
      ctrl?.destroy();
      ctrl = null;
      snap = EMPTY_HYDRATION_SNAP;
    },
    getCtrl: () => ctrl,
    getSnapshot: read,
    setCtrl(next: NativeHydrationControllerLike) {
      unsub?.();
      ctrl = next;
      unsub = next.subscribe(emit);
      emit();
    },
    subscribe: (listener: () => void) => subscribeSet(listeners, listener),
  };
}

const clearMountedMaps = (
  f: Map<string, { readonly cleanup: () => void }>,
  o: Map<unknown, () => void>
) => {
  for (const e of f.values()) e.cleanup();
  f.clear();
  for (const fn of o.values()) fn();
  o.clear();
};

const emptyPortalState = (editor: Editor) => ({
  editor,
  map: EMPTY_MAP as ReadonlyMap<NodeKey, WidgetHoleInfo>,
  redrawAllGen: 0,
  redrawKeyGens: EMPTY_MAP as ReadonlyMap<string, number>,
});

const clearStaticFallbackNodes = (c: HTMLElement) => {
  const host = c.parentElement;
  if (c.getAttribute('data-widget-static') === 'true') {
    for (const ch of [...c.childNodes]) {
      if (isReactOwnedDomNode(ch)) continue;
      if (host && ch.nodeType === 1) {
        const emb = (ch as HTMLElement).querySelector<HTMLElement>(
          '[data-widget-content="true"]'
        );
        if (emb && emb.closest('[data-widget-key]') === host) {
          const sel = snapshotDOMSelectionInSubtree(emb);
          const p = emb.parentElement;
          host.appendChild(
            emb.tagName === 'TBODY' &&
              p?.tagName === 'TABLE' &&
              (ch as HTMLElement).contains(p)
              ? p
              : emb
          );
          restoreDOMSelectionIfDisturbed(emb.ownerDocument, sel);
        }
      }
      ch.remove();
    }
    c.removeAttribute('data-widget-static');
    if (c.getAttribute('data-widget-static-ce') === 'true') {
      clearAttrs(c, ['contenteditable', 'data-widget-static-ce']);
    }
  }
  if (!host) return;
  for (const el of host.querySelectorAll<HTMLElement>(
    '[data-widget-static-hidden="true"]'
  )) {
    if (el.closest('[data-widget-key]') === host) {
      revealStaticHiddenContentDOM(el, true);
    }
  }
};

const setPortalsReady = (el: HTMLElement, ready: boolean) => {
  syncAttr(el, 'data-editor-portals-pending', ready ? null : 'true');
  syncAttr(el, 'data-editor-portals-ready', ready ? 'true' : null);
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

const isPreviewActive = (editor: Editor) =>
  Boolean(EDITOR_INTERNALS.get(editor)?.getActiveProjectionMode?.());

const computeEffectiveRo = (
  editor: Editor,
  port: unknown,
  ro: boolean | undefined,
  preview = isPreviewActive(editor)
) => {
  if (ro) return true;
  if (preview) return false;
  const c = EDITOR_INTERNALS.get(editor);
  return Boolean(
    (c?.isReadOnly ? c.isReadOnly(port ?? undefined) : editor.state.readOnly) ||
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
    (typeof p.renderPlaceholder === 'function' ||
      (isString(p.placeholder) && p.placeholder.length > 0))
  );

const getSlotDecoOps = (editor: Editor) =>
  facet(editor, slotFacet).get('runtimeDecorators')?.[0]?.component as
    | import('../dom').MountOptions['runtimeDecoratorOps']
    | undefined;

function buildDomSpec(
  overlay: OverlayStateLike | undefined,
  editor: Editor,
  customMarks: boolean,
  getProps: () => ResolvedViewProps,
  live: boolean,
  skipLeaf?: (path: Path) => boolean
): DOMSpec {
  const { domSpec, registry } = getProps();
  const ops = () => getSlotDecoOps(editor);
  const regLeaf =
    registry && customMarks
      ? registry.buildLeafSpecFn(editor, () => getProps().domSpec?.leaf)
      : undefined;
  const spec: DOMSpec = live
    ? {
        get element() {
          return getProps().domSpec?.element;
        },
        get leaf() {
          return regLeaf ?? getProps().domSpec?.leaf;
        },
      }
    : regLeaf
      ? { ...domSpec, leaf: regLeaf }
      : { ...domSpec };
  if (overlay) {
    return overlay.decorateDomSpec(spec, getProps, ops, live, skipLeaf);
  }
  let rtCache: DOMSpec['decorateTextLeaf'] | null | undefined;
  return Object.defineProperties(spec, {
    decorateTextLeaf: {
      configurable: true,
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
      configurable: true,
      enumerable: true,
      get() {
        return ops()?.renderLeaf ?? viewRangeDecorations.get(editor)?.render;
      },
    },
  });
}

interface SurfaceState {
  a: [Editor | null, Map<NodeKey, WidgetHoleInfo>, string | undefined];
  g: number;
  h: [Editor, Map<NodeKey, WidgetHoleInfo>];
  l: MountedEditorHandle | null;
  m: WeakSet<HTMLElement>;
  p: Set<HTMLElement>;
  pw: readonly [
    ResolvedViewProps['components'],
    PlateViewProps['widgets'],
    ResolvedViewProps['widgetConfigs'],
    NonNullable<ResolvedViewProps['domSpec']>['element'],
    NonNullable<ResolvedViewProps['domSpec']>['leaf'],
  ];
  r: [
    Editor | null,
    ReadonlyMap<NodeKey, WidgetHoleInfo> | null,
    ReadonlyMap<string, BoundWidgetConfig<any>> | null,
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
    p: new Set(),
    pw: [undefined, undefined, undefined, undefined, undefined],
    r: [null, null, null],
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
    registry?.hasAnyNodeWrappers(editor) ?? false,
  ] as const;
};

const skipTableHole = (
  editor: Editor,
  root: string | undefined,
  registry: ResolvedViewProps['registry'],
  hole: WidgetHoleInfo,
  liveMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  wild = liveMap.has('*')
) =>
  Boolean(
    registry &&
    (liveMap.has('table') || wild) &&
    registry.shouldSkipTableInlineChildHole(editor, hole, root)
  );

const readHoles = (
  st: SurfaceState,
  editor: Editor,
  ps: ReturnType<typeof emptyPortalState>
) => (st.h[0] === editor ? st.h[1] : ps.editor === editor ? ps.map : EMPTY_MAP);

const sameFeatureMount = (
  a: NativeViewFacetCtx['features'][number],
  b: NativeViewFacetCtx['features'][number]
): boolean =>
  a === b ||
  Boolean(
    a.name &&
    a.name === b.name &&
    (a.mount === b.mount ||
      (a.optionsKey !== undefined && a.optionsKey === b.optionsKey))
  );

const sameFeatureItem = (
  a: NativeViewFacetCtx['features'][number],
  b: NativeViewFacetCtx['features'][number]
): boolean =>
  a === b ||
  Boolean(
    sameFeatureMount(a, b) &&
    a.wrap === b.wrap &&
    a.createHiddenBoundaryRegistry === b.createHiddenBoundaryRegistry &&
    shallowEqualObj(a.mountOptions, b.mountOptions)
  );

type ViewFacetSnap = readonly [
  readonly unknown[],
  ReadonlyArray<readonly unknown[]>,
];

function collectViewFacetSnap(
  ext: CompiledPlugins | undefined
): ViewFacetSnap | null {
  if (!ext?.facetValues.size) return null;
  let tokens: unknown[] | null = null;
  let values: Array<readonly unknown[]> | null = null;
  for (const [tok, vals] of ext.facetValues) {
    if ((tok as unknown as Record<symbol, unknown>)[VIEW_FACET_KIND]) {
      (tokens ??= []).push(tok);
      (values ??= []).push(vals);
    }
  }
  return tokens && values ? [tokens, values] : null;
}

function sameViewFacetSnap(
  a: ViewFacetSnap | null,
  b: ViewFacetSnap | null
): boolean {
  return (
    a === b ||
    Boolean(
      a &&
      b &&
      a[0].length === b[0].length &&
      a[0].every(
        (tok, i) =>
          tok === b[0][i] &&
          (a[1][i] === b[1][i] ||
            (a[1][i].length === b[1][i].length &&
              a[1][i].every((v, j) => Object.is(v, b[1][i][j]))))
      )
    )
  );
}

function useStableValue<T>(next: T, same: (a: T, b: T) => boolean): T {
  const [cur, setCur] = useState(next);
  if (!same(cur, next)) {
    setCur(next);
    return next;
  }
  return cur;
}

function useViewSession(input: PlateViewProps) {
  const editor = useEditor();
  const kit = useEditorKit(editor);
  const ext = EDITOR_INTERNALS.get(editor)?.getPlugins?.() ?? kit ?? undefined;
  const shared = useContext(EditorViewStages);

  const activeExtState = useStableValue(
    { ext, snap: collectViewFacetSnap(ext) },
    (a, b) => sameViewFacetSnap(a.snap, b.snap)
  );
  const activeViewExt = activeExtState.snap ? activeExtState.ext : null;

  const activeFeatures = useStableValue(
    input.features,
    (a, b) =>
      a === b ||
      Boolean(
        a &&
        b &&
        a.length === b.length &&
        a.every((f, i) => sameFeatureItem(f, b[i]))
      )
  );

  const native = useMemo(() => {
    if (!activeViewExt && !activeFeatures?.length) return null;
    const ctx: NativeViewFacetCtx = {
      dom: {},
      features: [],
      leaf: input.domSpec?.leaf,
      nodeTypes: new Set(),
      overlays: [],
      portals: [],
      widgets: new Map(),
    };
    if (activeViewExt) {
      for (const tok of activeViewExt.facetValues.keys()) {
        const fn = (tok as unknown as Record<symbol, any>)[VIEW_FACET_KIND];
        if (fn) fn(activeViewExt.getFacet(tok), ctx, editor);
      }
    }
    for (const f of activeFeatures ?? []) {
      ctx.features.push(f);
      if (f.createHiddenBoundaryRegistry) {
        ctx.createHiddenBoundaryRegistry = f.createHiddenBoundaryRegistry;
      }
    }
    return ctx;
  }, [activeFeatures, activeViewExt, editor, input.domSpec?.leaf]);
  const [viewStages, providers, stages] = useMemo(() => {
    const merged =
      shared && input.stages
        ? [...shared, ...input.stages]
        : (shared ?? input.stages);
    const r = resolveViewStages(merged);
    return [merged, r.providers, r.stages] as const;
  }, [shared, input.stages]);
  const { domSpec, nodeViews, widgets: inWidgets } = input;
  const compiledNodeViews = useMemo(() => {
    if (!nodeViews?.length && !native) return null;
    const dom: Record<string, (n: any, p: Path) => any> = { ...native?.dom };
    const widgetConfigs = new Map(native?.widgets);
    for (const item of nodeViews ?? []) {
      const t = isString(item.node) ? item.node : item.node.key;
      dom[t] = item.spec;
      if (item.chrome) {
        widgetConfigs.set(t, {
          component: item.chrome,
          eager: item.eager !== false,
          renderStatic: item.renderStatic,
        });
      }
    }
    const opts: Record<string, unknown> = {};
    for (const f of native?.features ?? []) Object.assign(opts, f.mountOptions);
    return {
      ...opts,
      applyWidgetStaticContent: native?.applyStatic,
      domSpec: {
        ...domSpec,
        ...(Object.keys(dom).length && {
          element: (n: any, p: Path) =>
            dom[n.type]?.(n, p) ?? domSpec?.element?.(n, p),
        }),
        ...(native?.leaf && { leaf: native.leaf }),
      },
      widgetConfigs,
      widgets: inWidgets,
    };
  }, [domSpec, native, nodeViews, inWidgets]);
  const props: ResolvedViewProps = {
    ...providers,
    ...input,
    ...compiledNodeViews,
    editableChrome: providers.editableChrome ?? input.editableChrome,
    stages,
    viewStages,
  };
  const {
    editableChrome,
    externalTextHost,
    root,
    slotView,
    toroidal,
    virtualize,
  } = props;
  const virtualizeEnabled = Boolean(virtualize);
  const slotViewFactory = slotView ?? toroidal;
  const [isPrinting, setIsPrinting] = useState(false);
  useEffect(
    () =>
      virtualizeEnabled
        ? editableChrome?.[11]?.(window, setIsPrinting)
        : undefined,
    [editableChrome, virtualizeEnabled]
  );
  const externalTextRuntime = useMemo(
    () => ({
      host: externalTextHost,
      real: externalTextHost
        ? new externalTextHost.ExternalTextRuntime(editor, root)
        : null,
    }),
    [editor, root, externalTextHost]
  );
  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const [renderTick, bumpRender] = useState(0);
  const [bag] = useState(() => ({
    compiledDecorationsRef: refBox<CompiledStructuralDecorations | null>(null),
    handleRef: refBox<MountedEditorHandle | null>(null),
    internalEditableRef: refBox<HTMLDivElement | null>(null),
    isComposingRef: refBox(false),
    pagedWidgetPinsRef: refBox(new Set<number>()),
    paginationBridgeRef: refBox<PaginationViewportBridge | null>(null),
    pointerDownInEditableRef: refBox(false),
    syncNativeInjectNodePropsRef: refBox<
      ((syncKeyed?: boolean) => void) | null
    >(null),
  }));
  return {
    ...bag,
    bumpRender,
    editor,
    effectiveVirtualize: Boolean(
      virtualizeEnabled && slotViewFactory && !isPrinting
    ),
    externalTextRuntime,
    isPrinting,
    mountedEditable,
    native,
    props,
    renderTick,
    setMountedEditable,
  };
}
export type ViewSession = ReturnType<typeof useViewSession>;

/** React host for one DOM editable and its keyed widget portals. */
export function PlateView(input: PlateViewProps): React.ReactElement {
  const session = useViewSession(input);
  const Layer = session.props.overlayHost?.OverlayLayer;
  return Layer
    ? createElement(Layer, { Surface: PlateSurface, session })
    : createElement(PlateSurface, { session });
}

function PlateSurface({
  overlay,
  session,
}: {
  overlay?: OverlayStateLike;
  session: ViewSession;
}) {
  const {
    editor,
    effectiveVirtualize,
    externalTextRuntime,
    handleRef,
    internalEditableRef,
    isComposingRef,
    mountedEditable,
    native,
    props,
    renderTick,
  } = session;
  const {
    attributes,
    components,
    decorations,
    disableDefaultStyles,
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
  const customMarks = registry?.hasReactMarks(editor.state.plugins) ?? false;
  const { boundaryController, createHiddenBoundaryRegistry, nestedRoots } =
    props;
  const resolvedCreateHbr =
    createHiddenBoundaryRegistry ?? native?.createHiddenBoundaryRegistry;
  const hbr = useMemo(() => resolvedCreateHbr?.() ?? null, [resolvedCreateHbr]);

  const sharedRef = usePlateEditableRef();
  const propsRef = useRef(props);
  const hbrRef = useRef(hbr);
  const ownPortRef = useRef<unknown>(null);
  const stRef = useRef<SurfaceState | null>(null);
  const resolvedScrollRef = useRef<HTMLElement | null | undefined>(
    scrollContainer
  );
  const syncRuntimeCtrlRef = useRef<(() => void) | null>(null);
  const hydrationStore = useMemo(() => createHydrationStore(), []);
  const mountedFeaturesRef = useRef<
    Map<
      string,
      {
        readonly cleanup: () => void;
        readonly feature: NativeViewFacetCtx['features'][number];
      }
    >
  >(new Map());
  const mountedOverlaysRef = useRef<Map<unknown, () => void>>(new Map());

  const hydrationSnap = useSyncExternalStore(
    hydrationStore.subscribe,
    hydrationStore.getSnapshot,
    GET_SERVER_HYDRATION_SNAP
  );

  const hasAuthored = Boolean(editor.getPort(AuthoredPolicyPort));
  const isPreview = isPreviewActive(editor);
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

  const emptySnap = () => hasPh && Boolean(editableChrome?.[4](editor, root));
  const isEmpty = useSyncExternalStore(
    useCallback(
      (fn: () => void) =>
        hasPh
          ? editor.subscribe((c) => {
              if (c.docChanged || c.sessionSwapped) fn();
            })
          : NOOP,
      [editor, hasPh]
    ),
    emptySnap,
    emptySnap
  );
  const [composingPh, setComposingPh] = useState(false);
  const [portalState, setPortalState] = useState(() =>
    emptyPortalState(editor)
  );

  const kit = editor.state.plugins;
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
    typeof unknownWidget === 'function' ||
    (registry && kit.getFacet(componentFacet).size) ||
    hasWrap
  );

  const liveRef = useRef<{
    h: typeof sharedRef;
    n: boolean;
    o: typeof overlay;
    p: typeof portalState;
    s: ViewSession;
    w: typeof compiled;
  }>({
    h: sharedRef,
    n: needsReg,
    o: overlay,
    p: portalState,
    s: session,
    w: compiled,
  });

  useInsertionEffect(() => {
    liveRef.current = {
      h: sharedRef,
      n: needsReg,
      o: overlay,
      p: portalState,
      s: session,
      w: compiled,
    };
    propsRef.current = props;
    hbrRef.current = hbr;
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
      const hyd = liveRef.current.s.native?.hydration;
      const mountedKeys = propsRef.current.viewport?.mountedKeys;
      st.p.clear();
      for (const hole of holes.values()) {
        if (
          (!hyd ||
            hyd.isHoleHydrated(hydrationStore.getCtrl(), hyd.entries, hole)) &&
          hole.container.isConnected &&
          !st.m.has(hole.container) &&
          !isHoleCulledByViewport(mountedKeys, hole.key, hole) &&
          !skipTableHole(editor, root, registry, hole, liveMap)
        ) {
          st.p.add(hole.container);
        }
      }
      setPortalsReady(el, st.p.size === 0);
    },
    [editor, hydrationStore, isHoleCulledByViewport, registry, root]
  );

  const nsf = nodeSelectionFocus
    ? resolveNodeSelectionFocusElement(nodeSelectionFocus)
    : null;
  const isFocused = Boolean(
    isEditorFocused(editor) ||
    isTargetInEl(nsf, nsf?.ownerDocument?.activeElement)
  );

  useLayoutEffect(() => {
    externalTextRuntime.real?.setReadOnly(effectiveRo || isPreviewOnly);
    const el = mountedEditable ?? internalEditableRef.current;
    if (el) {
      if (!effectiveRo && isFocused) recoverFocusedSpacer(el);
      const st = getSt(stRef, editor);
      const [le, lm, lw] = st.r;
      if (
        st.p.size ||
        el.getAttribute('data-editor-portals-ready') !== 'true' ||
        le !== editor ||
        lm !== portalState.map ||
        lw !== widgetMap
      ) {
        st.r = [editor, portalState.map, widgetMap];
        syncReady(st, el, readHoles(st, editor, portalState), widgetMap);
      }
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
        externalTextRuntime.real?.refreshAll();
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
        liveRef.current.s.bumpRender((v) => v + 1);
      }),
    [editor, externalTextRuntime, hasAuthored, internalEditableRef]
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
  }, [editor]);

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
      if (mounted) {
        clearStaticFallbackNodes(c);
        hydrationStore.getCtrl()?.onPortalMount(c);
      } else if (c.isConnected) {
        hydrationStore.getCtrl()?.onPortalUnmount(c);
      }
      const el = internalEditableRef.current;
      if (!el) return;
      const curMap = L.w[1];
      if (mounted && st.p.size) {
        st.p.delete(c);
        if (st.p.size) return;
        setPortalsReady(el, true);
        st.r = [editor, L.p.map, curMap];
      } else if (
        (mounted && el.getAttribute('data-editor-portals-ready') !== 'true') ||
        (!mounted && c.isConnected)
      ) {
        syncReady(st, el, readHoles(st, editor, L.p), curMap);
      } else if (!mounted) return;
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
      hydrationStore,
      internalEditableRef,
      registry,
      root,
      syncReady,
    ]
  );

  const unkAdapter = registry?.adaptUnknownWidget ?? props.unknownWidgetAdapter;
  const unkWidget = useMemo(
    () =>
      unkAdapter && typeof unknownWidget === 'function'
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
      customMarks ||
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
        hasDeco
          ? buildDomSpec(overlay, editor, customMarks, () => props, false)
          : undefined,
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
        for (const h of el.querySelectorAll('[data-editor-node-key]')) {
          const k = hk.get(h.getAttribute('data-editor-node-key') ?? '');
          if (k !== undefined) h.setAttribute('data-editor-node-key', k);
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
      const onCleanup = (fn: () => void) => cleanups.push(fn);
      const addListener = (
        target: EventTarget,
        type: string,
        fn: EventListener,
        capture = false
      ) => target.addEventListener(type, fn, { capture, signal: ac.signal });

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
        registry?.detachTableHoleIfMounted(hole, mounted);
        if (
          mode === 1 &&
          !mounted &&
          c.childNodes.length &&
          !(hole.contentDOM && c.contains(hole.contentDOM)) &&
          c.getAttribute('data-widget-static') !== 'true'
        ) {
          chrome?.[12]?.(c);
        }
      };

      const hasLivePh = () => hasPlaceholderUi(curP());
      let prevEmpty = Boolean(chrome?.[4](editor, root));
      let pendFlush = false;
      const viewRootKey = root ?? 'main';
      const normViewRoot = normalizeRoot(root);
      let suppressSel = false;
      let disposed = false;
      const hostState: ViewOverlaysHostStateLike = {
        hadOwnFocus: el.ownerDocument.activeElement === el,
        handle: null,
      };
      let boundaryRt: ReturnType<
        NonNullable<ResolvedViewProps['boundaryController']>
      > | null = null;
      let interactions: ReturnType<
        NonNullable<ResolvedViewProps['interactions']>
      > | null = null;
      let rtStop: (() => void) | null = null;
      let rtKey: readonly [unknown, unknown, unknown] | null = null;

      const flushSync = () => {
        if (
          !isComposingRef.current &&
          hostState.handle &&
          handleRef.current === hostState.handle
        ) {
          hostState.handle.flush();
          S.syncNativeInjectNodePropsRef.current?.(true);
        }
      };
      const schedFlush = () => {
        if (isComposingRef.current) pendFlush = true;
        else flushSync();
      };
      const setComp = (active: boolean) => {
        isComposingRef.current = active;
        setEditorViewComposing(editor, active);
        if (hasLivePh()) setComposingPh(active);
      };
      const syncCompInjects = () => {
        if (!facet(editor, injectFacet).length) return;
        chrome?.[10]?.(editor);
        S.syncNativeInjectNodePropsRef.current?.(true);
      };
      const setSuppress = (next: boolean) => {
        suppressSel = next;
      };
      const mkCtx = (addL = addListener, onC = onCleanup) => ({
        ...S,
        addListener: addL,
        effectiveReadOnlyRef: roRef,
        el,
        getContractDisposed: () => disposed,
        getSuppressProjectedSelChange: () => suppressSel,
        hostState,
        isPreviewOnlyRef: previewRef,
        normViewRoot,
        onCleanup: onC,
        propsRef,
        root,
        setSuppressProjectedSelChange: setSuppress,
        viewRootKey,
      });
      const overlaysHost =
        hbrRef.current && liveRef.current.o
          ? liveRef.current.o.mount({
              ...mkCtx(),
              getUnmountedCtrl: () => boundaryRt?.getCtrl() ?? null,
              hiddenBoundaryRegistry: hbrRef.current,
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
      chrome?.[1](
        el,
        editor,
        root,
        normViewRoot,
        () => roRef.current || previewRef.current,
        isComposingRef,
        addListener
      );

      const foreignSurfaces = createForeignSurfaceRegistry();
      const extReal = externalTextRuntime.real;
      if (extReal) {
        onCleanup(extReal.attach(el, foreignSurfaces));
        extReal.setReadOnly(roRef.current);
      }

      const resolvedScroll =
        chrome?.[7](el, curP().scrollContainer, effectiveVirtualize) ??
        curP().scrollContainer;
      resolvedScrollRef.current = resolvedScroll;
      hostState.resolvedScrollContainer = resolvedScroll;

      if (sameAct && chrome?.[8](editor)) {
        roRef.current = computeEffectiveRo(
          editor,
          ownPortRef.current,
          curP().readOnly,
          previewRef.current
        );
        S.bumpRender((v) => v + 1);
      }

      const hasCustom = () =>
        liveRef.current.n ||
        Boolean(curP().unknownWidget) ||
        hasLivePh() ||
        Boolean(S.compiledDecorationsRef.current?.hasAny);
      const getPredOpts = (incPh = true, wrap = liveRef.current.w[3]) =>
        widgetOptions(
          curP(),
          S.compiledDecorationsRef.current?.decoratedBlockIndices,
          incPh && hasLivePh() && Boolean(curP().editableChrome?.[9]),
          wrap
        );
      const isFast = () => !hasCustom() && !curP().domSpec?.element;

      const markHosts = new Set<HTMLElement>();
      const isOwnMarkHost = (h: HTMLElement) =>
        h.closest('[data-editor]') === el;
      const flushMarkHosts = (seedFromAdopt = false) => {
        if (!liveRef.current.s.native?.portals.length) return;
        if (seedFromAdopt) {
          for (const h of el.querySelectorAll<HTMLElement>(
            '[data-editor-dom-sync-reason]'
          )) {
            if (isOwnMarkHost(h)) markHosts.add(h);
          }
        }
        const active: HTMLElement[] = [];
        for (const h of markHosts) {
          if (
            h.isConnected &&
            h.hasAttribute('data-editor-dom-sync-reason') &&
            isOwnMarkHost(h)
          ) {
            active.push(h);
          } else markHosts.delete(h);
        }
        markHostStore.publish(active, editor.state.docVersion);
      };

      const widgetHooks: import('../dom').WidgetHoleHooks = {
        get applyStaticFallback() {
          return curP().applyWidgetStaticContent;
        },
        createHoleTracker: (ctx) => {
          const getFactory = () =>
            registry?.widgetHost?.createHoleTracker ??
            liveRef.current.s.native?.hooks?.createHoleTracker;
          let factory = getFactory();
          let active = factory
            ? factory(ctx)
            : createMinimalHoleTracker(ctx.hooks, collectDirectChildElements);
          const shared = active.activeHoles;
          const run = <T,>(fn: (t: typeof active) => T): T => {
            const next = getFactory();
            if (next && next !== factory) {
              factory = next;
              const upgraded = next(ctx);
              for (const [k, v] of shared) upgraded.activeHoles.set(k, v);
              active = upgraded;
            }
            const res = fn(active);
            if (active.activeHoles !== shared) {
              shared.clear();
              for (const [k, v] of active.activeHoles) shared.set(k, v);
            }
            return res;
          };
          return {
            activeHoles: shared,
            clearHoles: () => run((t) => t.clearHoles()),
            emitHolesSynced: (f) => run((t) => t.emitHolesSynced(f)),
            removeHolesInSubtree: (e, p) =>
              run((t) => t.removeHolesInSubtree(e, p)),
            syncHolesInSubtree: (e, m, rk) =>
              run((t) => t.syncHolesInSubtree(e, m, rk)),
          };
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
        isCleanTextOnlyWidget: (nodeEl) =>
          !hasCustom() &&
          !liveRef.current.s.native?.nodeTypes.has(nodeEl.type) &&
          getLiveMap().has(nodeEl.type),
        isFrameworkNode: isReactOwnedDomNode,
        renderWidgetStatic: (nodeEl, html) =>
          getLiveMap().get(nodeEl.type)?.renderStatic?.(nodeEl, html),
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
          const commit = (map: Map<NodeKey, WidgetHoleInfo>) =>
            setPortalState((x) => ({ ...x, editor, map }));
          const L = liveRef.current;
          if (
            !dirtyStruct &&
            sameLen &&
            L.p.editor === editor &&
            L.p.map.size === next.size &&
            !curP().unknownWidget &&
            !hasLivePh() &&
            !S.compiledDecorationsRef.current?.hasAny &&
            (!dirtyUpd.length ||
              dirtyUpd.every((v) => {
                const q = prev.get(v.key);
                return (
                  next.get(v.key) === v &&
                  q?.container === v.container &&
                  q.node.type === v.node.type &&
                  st.m.has(v.container)
                );
              }))
          ) {
            let need = false;
            for (const v of dirtyUpd.splice(0)) {
              st.h[1].set(v.key, v);
              if (!holeStore[1](v.key)) need = true;
            }
            if (need) commit(new Map(st.h[1]));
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
          hydrationStore.getCtrl()?.syncHoles(st.h[1]);
          syncReady(st, el, st.h[1], getLiveMap());
          commit(merged);
        },
        widgetTypes: () => {
          getLiveMap();
          return isFast() || !hasDynamicWidgetPreds(editor, getPredOpts(false))
            ? liveRef.current.w[2]
            : undefined;
        },
      };
      for (const k of HOST_HOOK_KEYS) {
        Object.defineProperty(widgetHooks, k, {
          enumerable: true,
          get: () =>
            registry?.widgetHost?.[k] ?? liveRef.current.s.native?.hooks?.[k],
        });
      }

      const mountDomSpec = buildDomSpec(
        liveRef.current.o,
        editor,
        customMarks,
        curP,
        true,
        (path) => extReal?.hasEntryAtLeafPath(path) ?? false
      );
      (mountDomSpec as { __edMarkHosts?: Set<HTMLElement> }).__edMarkHosts =
        markHosts;

      const handle = mountEditor(el, editor, {
        ...curP(),
        adopt: true,
        decorations:
          typeof curP().decorations === 'function'
            ? curP().decorations
            : undefined,
        domSpec: mountDomSpec,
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
              nodeSelectionFocus: curP().nodeSelectionFocus,
              pointerDownInEditableRef: S.pointerDownInEditableRef,
              setSuppressProjectedSelChange: setSuppress,
            } as any)),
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
      const unregisterRoot = chrome?.[5](editor, viewRootKey, handle);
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

      extReal?.setHandle(handle);

      const syncRuntimeControllers = () => {
        if (disposed) return;
        const p = curP();
        const nextHbr = hbrRef.current;
        if (
          rtKey &&
          rtKey[0] === p.boundaryController &&
          rtKey[1] === nextHbr &&
          rtKey[2] === p.interactions
        ) {
          return;
        }
        rtStop?.();
        rtKey = [p.boundaryController, nextHbr, p.interactions];
        if (p.boundaryController || p.interactions) {
          const lac = new AbortController();
          const lclean: Array<() => void> = [];
          const lctx = mkCtx(
            (t, ty, fn, cap = false) =>
              t.addEventListener(ty, fn, { capture: cap, signal: lac.signal }),
            (fn) => lclean.push(fn)
          );
          boundaryRt =
            p.boundaryController && nextHbr
              ? p.boundaryController({
                  ...lctx,
                  getLiveWidgetMap: getLiveMap,
                  handle,
                  hiddenBoundaryRegistry: nextHbr,
                  isPagedVirtualized: isPaged,
                  resolvedScrollContainer: resolvedScroll,
                })
              : null;
          interactions =
            p.interactions?.({
              ...lctx,
              getNsf: () =>
                resolveNodeSelectionFocusElement(curP().nodeSelectionFocus),
              hasExtendedReveal: () =>
                Boolean(
                  extReal ||
                  hbrRef.current?.entries.size ||
                  curP().viewport ||
                  liveRef.current.o?.isPagedVirtualizedRef?.current
                ),
              mountedHandle: handle,
              overlaysHost,
              ownDomHostPortRef: ownPortRef,
            }) ?? null;
          rtStop = () => {
            lac.abort();
            for (const fn of lclean) fn();
            boundaryRt?.cleanup();
            interactions?.dispose();
            boundaryRt = null;
            interactions = null;
          };
        } else {
          rtStop = null;
        }
        if (!interactions) {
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
          extReal?.commit(commit);
          interactions?.onCommit(commit);
          if (commit.sessionSwapped) boundaryRt?.resetOmittedChildren();
          if (commit.kitChanged) S.bumpRender((v) => v + 1);
          const docOrSwap = commit.docChanged || commit.sessionSwapped;
          if (docOrSwap || commit.kitChanged) {
            flushMarkHosts(Boolean(commit.kitChanged));
          }
          if (docOrSwap) {
            if (hasLivePh()) {
              const next = Boolean(chrome?.[4](editor, root));
              if (next !== prevEmpty) {
                prevEmpty = next;
                schedFlush();
              }
            }
            liveRef.current.o?.refreshDocument(commit);
          }
          if (commit.selectionChanged || docOrSwap || commit.kitChanged) {
            boundaryRt?.handleCommit(commit);
          }
        })
      );

      registry?.subscribeWrappers(editor, onCleanup, () => {
        if (handleRef.current === handle) schedFlush();
      });
      overlaysHost?.attachDrop();
      handleRef.current = handle;
      curP().onMounted?.(handle);

      const resetPortals = (resetState: boolean) => {
        st.p.clear();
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
        for (const fn of cleanups) fn();
        const lastInteractions = interactions;
        rtStop?.();
        rtStop = null;
        overlaysHost?.cleanup();
        ownPortRef.current = null;
        S.setMountedEditable((prev) => (prev === el ? null : prev));
        if (liveRef.current.h?.current === el) liveRef.current.h.current = null;
        assignRef(curP().editableRef, null);
        handleRef.current = null;
        curP().onMounted?.(null);

        const finalize = () => {
          unregisterRoot?.();
          handle.destroy();
          lastInteractions?.afterDestroy();
          S.pagedWidgetPinsRef.current.clear();
          clearAttrs(el, CLEANUP_ATTRS);
        };
        if (chrome?.[2]) {
          chrome[2](
            editor,
            el,
            root,
            finalize,
            () => readHoles(st, editor, liveRef.current.p),
            () => st.g === mountGen,
            resetPortals,
            (next: SurfaceState['a']) => {
              st.a = next;
            }
          );
        } else {
          st.a = [
            editor,
            new Map(readHoles(st, editor, liveRef.current.p)),
            root,
          ];
          finalize();
          resetPortals(true);
        }
      };
    },
    [
      customMarks,
      editor,
      effectiveVirtualize,
      externalTextRuntime,
      frozen,
      handleRef,
      holeStore,
      hydrationStore,
      inspect,
      internalEditableRef,
      isComposingRef,
      isNestedContentRoot,
      isPaged,
      markHostStore,
      nestedRoots,
      overlayHost,
      registry,
      root,
      syncReady,
    ]
  );

  const {
    className,
    estimatedBlockSize,
    interactions: runtimeInteractions,
    onPasteResult,
    onSemanticClick,
    overscan,
    spellCheck,
    stages,
    viewportHeightPx,
  } = props;
  const hasNativeMarkPortals = Boolean(native?.portals.length);
  useLayoutEffect(() => {
    syncRuntimeCtrlRef.current?.();
    const st = getSt(stRef, editor);
    const handle = handleRef.current;
    const domEl = domSpec?.element;
    const domLeaf = domSpec?.leaf;
    if (!hasNativeMarkPortals) markHostStore.publish([], -1);
    if (
      !shallowEqualObj(st.pw[1], widgets) ||
      !shallowEqualObj(st.pw[0], components) ||
      st.pw[2] !== widgetConfigs ||
      st.pw[3] !== domEl ||
      st.pw[4] !== domLeaf
    ) {
      const hadPrev = st.pw.some((v) => v !== undefined);
      st.pw = [components, widgets, widgetConfigs, domEl, domLeaf];
      if (hadPrev || st.l === handle) handle?.flush?.();
    }
    if (!handle || st.l !== handle) {
      st.l = handle;
      st.ro = effectiveRo;
      return;
    }
    handle.updateOptions?.({
      attributes,
      className,
      decorations: typeof decorations === 'function' ? decorations : undefined,
      estimatedBlockSize,
      nodeSelectionFocus,
      onPasteResult,
      onSemanticClick,
      overscan,
      placeholder: hasPh ? undefined : placeholder,
      readOnly: effectiveRo,
      spellCheck,
      stages,
      viewportHeightPx,
    });
    if (customMarks && st.ro !== effectiveRo && !isComposingRef.current) {
      handle.flush();
    }
    st.ro = effectiveRo;
    liveRef.current.s.syncNativeInjectNodePropsRef.current?.(true);
  }, [
    attributes,
    boundaryController,
    className,
    components,
    customMarks,
    decorations,
    domSpec?.element,
    domSpec?.leaf,
    editor,
    effectiveRo,
    estimatedBlockSize,
    handleRef,
    hasNativeMarkPortals,
    hasPh,
    hbr,
    isComposingRef,
    markHostStore,
    nodeSelectionFocus,
    onPasteResult,
    onSemanticClick,
    overscan,
    placeholder,
    runtimeInteractions,
    spellCheck,
    stages,
    viewportHeightPx,
    widgetConfigs,
    widgets,
  ]);

  // Manage progressive hydration controller in place without remounting mountEditor.
  const nativeHydration = native?.hydration;
  useLayoutEffect(() => {
    const handle = handleRef.current;
    const el = mountedEditable;
    if (!el || !handle || !nativeHydration) {
      hydrationStore.destroy();
      return;
    }
    const st = getSt(stRef, editor);
    let ctrl = hydrationStore.getCtrl();
    if (ctrl) {
      ctrl.updateEntries(nativeHydration.entries);
    } else {
      ctrl = nativeHydration.createController({
        editable: el,
        editor,
        entries: nativeHydration.entries,
        isComposing: () => isComposingRef.current,
        root,
        scrollContainer: scrollContainer ?? resolvedScrollRef.current,
      });
      if (!ctrl) return;
      hydrationStore.setCtrl(ctrl);
    }
    if (st.h[0] === editor && st.h[1].size) ctrl.syncHoles(st.h[1]);
  }, [
    editor,
    handleRef,
    hydrationStore,
    isComposingRef,
    mountedEditable,
    nativeHydration,
    root,
    scrollContainer,
  ]);

  const nativeFeatureList = native?.features;
  const nativeOverlayList = native?.overlays;
  useLayoutEffect(() => {
    const handle = handleRef.current;
    const el = mountedEditable;
    const mountedF = mountedFeaturesRef.current;
    const mountedO = mountedOverlaysRef.current;
    if (!el || !handle) {
      clearMountedMaps(mountedF, mountedO);
      return;
    }
    const st = getSt(stRef, editor);
    const view = {
      bumpRender: () => liveRef.current.s.bumpRender((v) => v + 1),
      editable: el,
      editor,
      handle,
      holes: st.h[0] === editor ? st.h[1] : undefined,
      isComposing: () => isComposingRef.current,
      readOnly: roRef.current,
      root,
      scrollContainer: scrollContainer ?? resolvedScrollRef.current,
    };

    const desiredF = new Map<string, NativeViewFacetCtx['features'][number]>();
    (nativeFeatureList ?? []).forEach((f, i) => {
      const base = f.name ? `name:${f.name}` : `idx:${i}`;
      let key = base;
      for (let n = 1; desiredF.has(key); n += 1) key = `${base}#${n}`;
      desiredF.set(key, f);
    });
    for (const [k, prev] of [...mountedF]) {
      const next = desiredF.get(k);
      if (!next || !sameFeatureMount(prev.feature, next)) {
        prev.cleanup();
        mountedF.delete(k);
      }
    }
    for (const [k, f] of desiredF) {
      if (!mountedF.has(k)) {
        mountedF.set(k, { cleanup: f.mount(view), feature: f });
      }
    }
    const desiredO = new Map(
      (nativeOverlayList ?? []).map((o) => [o.renderer, o] as const)
    );
    for (const [r, stop] of [...mountedO]) {
      if (!desiredO.has(r)) {
        stop();
        mountedO.delete(r);
      }
    }
    for (const [r, o] of desiredO) {
      if (!mountedO.has(r)) mountedO.set(r, o.mount(r, view));
    }
  }, [
    editor,
    handleRef,
    isComposingRef,
    mountedEditable,
    nativeFeatureList,
    nativeOverlayList,
    root,
    scrollContainer,
  ]);

  useLayoutEffect(
    () => () => {
      hydrationStore.destroy();
      clearMountedMaps(mountedFeaturesRef.current, mountedOverlaysRef.current);
    },
    [editor, hydrationStore, mountedEditable, root]
  );

  const activeHoles =
    portalState.editor === editor ? portalState.map : EMPTY_MAP;
  const firstBlock = hasPh ? childrenGet(editor, root)[0] : undefined;
  const firstKey = firstBlock ? nodeKey(editor, firstBlock, root) : null;
  const resolvedRenderPh =
    typeof renderPlaceholder === 'function'
      ? renderPlaceholder
      : editableChrome?.[3];
  const showPh = Boolean(
    editableChrome && placeholder && isEmpty && !composingPh
  );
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
    if (
      nativeHydration &&
      !nativeHydration.isHoleHydrated(
        hydrationSnap.ctrl,
        nativeHydration.entries,
        hole
      )
    ) {
      continue;
    }
    const [cfg, isUnk] = classifyHoleWidget(
      editor,
      hole,
      widgetMap,
      unkWidget !== null
    );
    const comp = isUnk
      ? unkWidget
      : (cfg?.component ??
        registry?.resolveFallbackWidget(kit, hole.node.type, needsReg, hasPh) ??
        NativeBlockContent);
    if (!comp) continue;
    const bd = overlay?.getBlockDeco(hole, key);
    const ownsPh = registry?.ownsPlaceholder(comp) ?? false;
    const isPh = Boolean(
      hasPh &&
      (ownsPh || editableChrome?.[9]) &&
      firstBlock &&
      ((firstKey !== null && key === firstKey) || hole.node === firstBlock)
    );
    if (isPh) phInHole = true;
    portals.push(
      React.createElement(PortalSlot, {
        comp,
        deco: bd?.[0],
        editor,
        env: slotEnv,
        gen:
          portalState.redrawAllGen +
          (portalState.redrawKeyGens.size
            ? (portalState.redrawKeyGens.get(String(key)) ?? 0)
            : 0),
        hole,
        idx: bd?.[1],
        key: `${String(key)}:${getPortalContainerId(hole.container)}`,
        kit,
        ownsPh,
        ph:
          isPh && resolvedRenderPh
            ? {
                disableDefaultStyles,
                placeholder,
                renderPlaceholder: resolvedRenderPh,
                showPlaceholder: showPh,
              }
            : undefined,
        reg: needsReg || ownsPh,
        ro: effectiveRo,
      })
    );
  }

  if (
    showPh &&
    !phInHole &&
    mountedEditable &&
    editableChrome &&
    placeholder &&
    resolvedRenderPh
  ) {
    portals.push(
      createElement(editableChrome[0], {
        attachKey: `${root ?? 'main'}:${renderTick}`,
        disableDefaultStyles,
        editable: mountedEditable,
        key: `__native-block-placeholder__:${root ?? 'main'}`,
        placeholder,
        renderPlaceholder: resolvedRenderPh,
      })
    );
  }

  const [beforeSlots, afterSlots, caretSlots, wrapContent] = useMemo(() => {
    void kit;
    void renderTick;
    if (isNestedContentRoot || !editableChrome) {
      return [[], [], [], []] as const;
    }
    // oxlint-disable-next-line react/refs -- Passes RefObject handle into plugin slot renderers; never reads .current during render.
    return editableChrome[6](editor, internalEditableRef);
  }, [
    editableChrome,
    editor,
    internalEditableRef,
    isNestedContentRoot,
    kit,
    renderTick,
  ]);

  const rawTab = props.tabIndex ?? attributes?.tabIndex;
  const tabIndex =
    rawTab !== undefined && Number.isFinite(+rawTab) ? +rawTab : undefined;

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
    'data-editor-paged-virtualized': isPaged ? 'true' : undefined,
    'data-editor-root': root ?? 'main',
    'data-editor-virtualized':
      effectiveVirtualize && !isPaged ? 'true' : undefined,
    'data-placeholder': hasPh ? undefined : placeholder,
    ref: editableRefCallback,
    style:
      effectiveVirtualize && !scrollContainer && !wrapContent.length
        ? {
            maxHeight: `${props.viewportHeightPx ?? 600}px`,
            overflowY: 'auto',
            position: 'relative',
            ...props.style,
          }
        : props.style,
    suppressHydrationWarning: true,
    tabIndex,
  };
  for (const k of DIV_FWD_KEYS) {
    const val = (props as unknown as Record<string, unknown>)[k];
    if (val !== undefined) divProps[k] = val;
  }
  let editableNode: React.ReactElement = React.createElement('div', divProps);

  const bridgeSync = overlay?.renderBridgeSync();
  if (bridgeSync) {
    editableNode = createElement(Fragment, null, editableNode, bridgeSync);
  }
  for (const { component: Wrapper, key } of wrapContent) {
    editableNode = createElement(Wrapper, { key }, editableNode);
  }

  const renderers = useMemo(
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

  let tree: React.ReactElement = createElement(
    Fragment,
    null,
    ...beforeSlots,
    editableNode,
    overlay?.renderInactive(mountedEditable) ?? null,
    ...afterSlots,
    registry && customMarks && mountedEditable
      ? createElement(registry.ReactMarkPortals, {
          editable: mountedEditable,
          editor,
          readOnly: effectiveRo,
        })
      : null,
    ...(mountedEditable && native?.portals.length
      ? native.portals.map((renderPortal) =>
          renderPortal({
            editable: mountedEditable,
            editor,
            markHostStore,
            readOnly: effectiveRo,
          })
        )
      : []),
    ...caretSlots,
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
  const nativeFeatures = native?.features ?? [];
  for (let i = nativeFeatures.length - 1; i >= 0; i -= 1) {
    const f = nativeFeatures[i];
    if (f.wrap) {
      tree = createElement(f.wrap, { key: `vf-${f.name ?? i}` }, tree);
    }
  }

  return wrapProviders(
    [
      props.inspect && [EditorInspectorContext.Provider, props.inspect],
      [ViewEditableContext.Provider, mountedEditable],
      [HiddenBoundaryRegistryContext.Provider, hbr],
      [LazyExternalTextBridgeContext.Provider, externalTextRuntime],
      dispatcher && [PortalViewDispatcherContext.Provider, dispatcher],
      [PlateViewRenderersContext.Provider, renderers],
    ],
    tree
  );
}
