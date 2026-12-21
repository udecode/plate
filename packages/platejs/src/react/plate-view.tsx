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
  type CompiledKit,
  DOMHostPort,
  type Editor,
  type NodeKey,
  type Path,
  subscribeEditorViewState,
  type TextNode,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { isString } from '../core/plugin-utils';
import { setEditorViewComposing } from '../core/view-composition';
import type { DOMSpec, MountedEditorHandle, WidgetHoleInfo } from '../dom';
import { withEditorClass } from '../dom/dom-tree';
import { createForeignSurfaceRegistry } from '../dom/foreign-surface';
import { mountEditor } from '../dom/mount';
import { useEditor, usePlateEditableRef } from './context';
import {
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
} from './pagination-bridge';
import {
  assignRef,
  clearAttrs,
  type CompiledStructuralDecorations,
  EditorInspectorContext,
  HiddenBoundaryRegistryContext,
  isTargetInEl,
  LazyExternalTextBridgeContext,
  normalizeRoot,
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
  subscribeSet,
  syncAttr,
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
export const EditorReadOnlyContext =
  /*#__PURE__*/
  createContext<boolean | undefined>(undefined);

const CLEANUP_ATTRS = [
  'data-editor-virtualized',
  'data-editor-paged-virtualized',
  'data-editor-viewport-selection',
  'data-editor-portals-pending',
  'data-editor-portals-ready',
];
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

const emptyPortalState = (editor: Editor) => ({
  editor,
  map: EMPTY_MAP as ReadonlyMap<NodeKey, WidgetHoleInfo>,
  redrawAllGen: 0,
  redrawKeyGens: EMPTY_MAP as ReadonlyMap<string, number>,
});

const setPortalsReady = (el: HTMLElement, ready: boolean) => {
  syncAttr(el, 'data-editor-portals-pending', ready ? null : 'true');
  syncAttr(el, 'data-editor-portals-ready', ready ? 'true' : null);
};

const computeEffectiveRo = (
  editor: Editor,
  port: unknown,
  ro: boolean | undefined,
  preview: boolean
) => {
  if (ro) return true;
  if (preview) return false;
  const c = EDITOR_INTERNALS.get(editor);
  return Boolean(
    (c?.isReadOnly
      ? c.isReadOnly(port ?? undefined)
      : editor.read.readOnly() || editor.read.view.isReadOnly()) ||
    editor.read.view.isViewing()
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
  editor.kit.slots.get('runtimeDecorators')?.[0]?.component as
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
  const spec: DOMSpec =
    registry && customMarks
      ? {
          ...domSpec,
          leaf: registry.buildLeafSpecFn(
            editor,
            () => getProps().domSpec?.leaf
          ),
        }
      : { ...domSpec };
  if (overlay) {
    return overlay.decorateDomSpec(spec, getProps, ops, live, skipLeaf);
  }
  let rtCache: DOMSpec['decorateTextLeaf'] | null | undefined;
  return {
    ...spec,
    get decorateTextLeaf() {
      const base =
        getProps().domSpec?.decorateTextLeaf ??
        (rtCache ??= ops()?.createTextLeaf(editor) ?? null);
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
    get renderDecoratedLeaf() {
      return ops()?.renderLeaf ?? viewRangeDecorations.get(editor)?.render;
    },
  };
}

interface SurfaceState {
  a: [Editor | null, Map<NodeKey, WidgetHoleInfo>, string | undefined];
  g: number;
  h: [Editor, Map<NodeKey, WidgetHoleInfo>];
  l: MountedEditorHandle | null;
  m: WeakSet<HTMLElement>;
  p: Set<HTMLElement>;
  pw: readonly [ResolvedViewProps['components'], PlateViewProps['widgets']];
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
    pw: [undefined, undefined],
    r: [null, null, null],
    ro: false,
  });

const compileWidgets = (
  editor: Editor,
  kit: CompiledKit,
  registry: ResolvedViewProps['registry'],
  opts: Pick<ResolvedViewProps, 'components' | 'widgets'>
) => {
  const map = compileWidgetMap(kit, registry, opts.widgets, opts.components);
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

function useViewSession(input: PlateViewProps) {
  const shared = useContext(EditorViewStages);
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
    if (!nodeViews?.length) return null;
    const dom: Record<string, (n: any, p: Path) => any> = {};
    const widgets: Record<string, React.ComponentType<any>> = { ...inWidgets };
    for (const { chrome, node, spec } of nodeViews) {
      const t = isString(node) ? node : node.key;
      dom[t] = spec;
      if (chrome) widgets[t] = chrome;
    }
    return {
      domSpec: {
        ...domSpec,
        element: (n: any, p: Path) =>
          dom[n.type]?.(n, p) ?? domSpec?.element?.(n, p),
      },
      widgets,
    };
  }, [domSpec, nodeViews, inWidgets]);
  const props: ResolvedViewProps = {
    ...providers,
    ...input,
    ...compiledNodeViews,
    editableChrome: providers.editableChrome ?? input.editableChrome,
    stages,
    viewStages,
  };
  const { editableChrome, externalTextHost, root, toroidal, virtualize } =
    props;
  const editor = useEditor();
  const [isPrinting, setIsPrinting] = useState(false);
  useEffect(
    () =>
      virtualize ? editableChrome?.[11]?.(window, setIsPrinting) : undefined,
    [editableChrome, virtualize]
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
    effectiveVirtualize: Boolean(virtualize && toroidal && !isPrinting),
    externalTextRuntime,
    isPrinting,
    mountedEditable,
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
  const customMarks = registry?.hasReactMarks(editor.kit) ?? false;
  const { boundaryController, createHiddenBoundaryRegistry, nestedRoots } =
    props;
  const hbr = useMemo(
    () => createHiddenBoundaryRegistry?.() ?? null,
    [createHiddenBoundaryRegistry]
  );

  const sharedRef = usePlateEditableRef();
  const propsRef = useRef(props);
  const ownPortRef = useRef<unknown>(null);
  const stRef = useRef<SurfaceState | null>(null);

  const hasAuthored = Boolean(editor.getPort(AuthoredPolicyPort));
  const isPreview = Boolean(
    EDITOR_INTERNALS.get(editor)?.getActiveProjectionMode?.()
  );
  const roSnap = () =>
    computeEffectiveRo(editor, ownPortRef.current, readOnly, isPreview);
  const effectiveRo = useSyncExternalStore(NOOP_SUB, roSnap, roSnap);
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

  const { kit } = editor;
  const compiled = useMemo(
    () => compileWidgets(editor, kit, registry, { components, widgets }),
    [kit, components, editor, registry, widgets]
  );
  const [, widgetMap, , hasWrap] = compiled;
  const needsReg = Boolean(
    components ||
    typeof unknownWidget === 'function' ||
    (registry && kit.components?.size) ||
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
      st.p.clear();
      for (const hole of holes.values()) {
        if (
          hole.container.isConnected &&
          !st.m.has(hole.container) &&
          !skipTableHole(editor, root, registry, hole, liveMap)
        ) {
          st.p.add(hole.container);
        }
      }
      setPortalsReady(el, st.p.size === 0);
    },
    [editor, registry, root]
  );

  const nsf = nodeSelectionFocus
    ? resolveNodeSelectionFocusElement(nodeSelectionFocus)
    : null;
  const isFocused = Boolean(
    editor.api?.dom?.isFocused?.() ||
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
          !editor.kit.injects.length &&
          computeEffectiveRo(editor, ownPortRef.current, p.readOnly, false) ===
            roRef.current
        ) {
          const f = Boolean(editor.api?.dom?.isFocused?.());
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
        let set = ls.get(key);
        if (!set) ls.set(key, (set = new Set()));
        const u = subscribeSet(set, fn);
        return () => {
          u();
          if (!set.size) ls.delete(key);
        };
      },
    ];
  }, [editor]);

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
    [editor, handleRef, internalEditableRef, registry, root, syncReady]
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
        hk.clear();
      }
      st.g += 1;
      const mountGen = st.g;
      const getLiveMap = () => {
        if (liveRef.current.w[0] !== editor.kit) {
          liveRef.current.w = compileWidgets(
            editor,
            editor.kit,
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
          !(hole.contentDOM && c.contains(hole.contentDOM))
        ) {
          if (c.getAttribute('data-widget-static') === 'true') {
            c.textContent = '';
            c.removeAttribute('data-widget-static');
          } else chrome?.[12]?.(c);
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
        if (!editor.kit.injects.length) return;
        chrome?.[10]?.(editor);
        S.syncNativeInjectNodePropsRef.current?.(true);
      };
      const setSuppress = (next: boolean) => {
        suppressSel = next;
      };
      const mkCtx = () => ({
        ...S,
        addListener,
        effectiveReadOnlyRef: roRef,
        el,
        getContractDisposed: () => disposed,
        getSuppressProjectedSelChange: () => suppressSel,
        hostState,
        isPreviewOnlyRef: previewRef,
        normViewRoot,
        onCleanup,
        propsRef,
        root,
        setSuppressProjectedSelChange: setSuppress,
        viewRootKey,
      });
      const overlaysHost =
        hbr && liveRef.current.o
          ? liveRef.current.o.mount({
              ...mkCtx(),
              getUnmountedCtrl: () => boundaryRt?.getCtrl() ?? null,
              hiddenBoundaryRegistry: hbr,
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

      const handle = mountEditor(el, editor, {
        ...curP(),
        adopt: true,
        decorations:
          typeof curP().decorations === 'function'
            ? curP().decorations
            : undefined,
        domSpec: buildDomSpec(
          liveRef.current.o,
          editor,
          customMarks,
          curP,
          true,
          (path) => extReal?.hasEntryAtLeafPath(path) ?? false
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
        widgetHooks: {
          ...registry?.widgetHost,
          ...buildSharedWidgetHookPreds(
            editor,
            root,
            getLiveMap,
            () => getPredOpts(true, true),
            isFast
          ),
          hasWidgets: () =>
            getLiveMap().size > 0 ||
            Boolean(registry && editor.kit.components?.size) ||
            hasDynamicWidgetPreds(editor, getPredOpts(true)),
          isCleanTextOnlyWidget: (nodeEl) =>
            !hasCustom() && getLiveMap().has(nodeEl.type),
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
            let changed = !sameLen;
            for (const [k, v] of next) {
              const q = prev.get(k);
              if (q && sameHole(q, v)) merged.set(k, q);
              else {
                changed = true;
                if (!handledHoles.has(v)) adoptHole(v);
                merged.set(k, v);
              }
            }
            if (!changed) return;
            st.h = [editor, new Map(merged)];
            syncReady(st, el, st.h[1], getLiveMap());
            commit(merged);
          },
          widgetTypes: () => {
            getLiveMap();
            return isFast() ||
              !hasDynamicWidgetPreds(editor, getPredOpts(false))
              ? liveRef.current.w[2]
              : undefined;
          },
        },
      });
      hostState.handle = handle;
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

      if (boundaryController && hbr) {
        boundaryRt = boundaryController({
          ...mkCtx(),
          getLiveWidgetMap: getLiveMap,
          handle,
          hiddenBoundaryRegistry: hbr,
          isPagedVirtualized: isPaged,
          resolvedScrollContainer: resolvedScroll,
        });
      }
      extReal?.setHandle(handle);

      const interactions = curP().interactions?.({
        ...mkCtx(),
        getNsf: () =>
          resolveNodeSelectionFocusElement(curP().nodeSelectionFocus),
        hasExtendedReveal: () =>
          Boolean(
            extReal ||
            hbr?.entries.size ||
            curP().viewport ||
            liveRef.current.o?.isPagedVirtualizedRef?.current
          ),
        mountedHandle: handle,
        overlaysHost,
        ownDomHostPortRef: ownPortRef,
      });
      if (!interactions) ownPortRef.current = editor.getPort(DOMHostPort);

      onCleanup(
        editor.subscribeCommit((commit) => {
          extReal?.commit(commit);
          interactions?.onCommit(commit);
          if (commit.sessionSwapped) boundaryRt?.resetOmittedChildren();
          if (commit.kitChanged) S.bumpRender((v) => v + 1);
          const docOrSwap = commit.docChanged || commit.sessionSwapped;
          if (docOrSwap) {
            if (hasLivePh()) {
              const next = Boolean(chrome?.[4](editor, root));
              if (next !== prevEmpty) {
                prevEmpty = next;
                schedFlush();
              }
            }
            liveRef.current.o?.refreshDocument();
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
        ac.abort();
        for (const fn of cleanups) fn();
        boundaryRt?.cleanup();
        overlaysHost?.cleanup();
        interactions?.dispose();
        ownPortRef.current = null;
        S.setMountedEditable((prev) => (prev === el ? null : prev));
        if (liveRef.current.h?.current === el) liveRef.current.h.current = null;
        assignRef(curP().editableRef, null);
        handleRef.current = null;
        curP().onMounted?.(null);

        const finalize = () => {
          unregisterRoot?.();
          handle.destroy();
          interactions?.afterDestroy();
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
          finalize();
          el.replaceChildren();
          resetPortals(true);
        }
      };
    },
    [
      boundaryController,
      customMarks,
      editor,
      effectiveVirtualize,
      externalTextRuntime,
      frozen,
      handleRef,
      hbr,
      holeStore,
      inspect,
      internalEditableRef,
      isComposingRef,
      isNestedContentRoot,
      isPaged,
      nestedRoots,
      overlayHost,
      registry,
      root,
      syncReady,
    ]
  );

  const { className, onPasteResult, onSemanticClick, spellCheck, stages } =
    props;
  useLayoutEffect(() => {
    const st = getSt(stRef, editor);
    const handle = handleRef.current;
    if (
      !shallowEqualObj(st.pw[1], widgets) ||
      !shallowEqualObj(st.pw[0], components)
    ) {
      st.pw = [components, widgets];
      handle?.flush?.();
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
      nodeSelectionFocus,
      onPasteResult,
      onSemanticClick,
      placeholder: hasPh ? undefined : placeholder,
      readOnly: effectiveRo,
      spellCheck,
      stages,
    });
    if (customMarks && st.ro !== effectiveRo && !isComposingRef.current) {
      handle.flush();
    }
    st.ro = effectiveRo;
    liveRef.current.s.syncNativeInjectNodePropsRef.current?.(true);
  }, [
    attributes,
    className,
    components,
    customMarks,
    decorations,
    editor,
    effectiveRo,
    handleRef,
    hasPh,
    isComposingRef,
    nodeSelectionFocus,
    onPasteResult,
    onSemanticClick,
    placeholder,
    spellCheck,
    stages,
    widgets,
  ]);

  const activeHoles =
    portalState.editor === editor ? portalState.map : EMPTY_MAP;
  const firstBlock = hasPh ? editor.read.children(root)[0] : undefined;
  const firstKey = firstBlock ? editor.read.key(firstBlock, root) : null;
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
      React.createElement(editableChrome[0], {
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

  return wrapProviders(
    [
      props.inspect && [EditorInspectorContext.Provider, props.inspect],
      [ViewEditableContext.Provider, mountedEditable],
      hbr && [HiddenBoundaryRegistryContext.Provider, hbr],
      [LazyExternalTextBridgeContext.Provider, externalTextRuntime],
      dispatcher && [PortalViewDispatcherContext.Provider, dispatcher],
      [PlateViewRenderersContext.Provider, renderers],
    ],
    createElement(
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
    )
  );
}
