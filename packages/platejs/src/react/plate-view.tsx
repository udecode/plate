import React, {
  cloneElement,
  Component,
  createContext,
  createElement,
  Fragment,
  isValidElement,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  AuthoredPolicyPort,
  type CompiledKit,
  type Descendant,
  DOMHostPort,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
  subscribeEditorViewState,
  type TextNode,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { mapSelection } from '../core/step-mapping';
import {
  BROWSER_HANDLE_KEY,
  createForeignSurfaceRegistry,
  type DOMSpec,
  getMountedViewsForEditor,
  mountEditor,
  type MountedEditorHandle,
  renderNodesBatchHtml,
  type WidgetHoleInfo,
} from '../dom';
import { DRAG_INDEX_MIME, DRAG_SESSION_MIME } from '../dom/drag-registry';
import { readActiveDragSession } from '../dom/drag-session';
import { clearDOMSelection } from '../dom/selection-writes';
import {
  bindEditorPresentation,
  collectPluginSlotComponents,
  useEditor,
  useEditorPresentation,
  usePlateEditableRef,
} from './context';
import type {
  ExternalTextDecoration,
  ExternalTextRuntime,
  ExternalTextSelection,
} from './external-text-host';
import {
  adaptRegistryComponent,
  adaptUnknownElementComponent,
  adaptVoidComponent,
  buildLegacyElementSpecFn,
  buildLegacyLeafSpecFn,
  buildPreRenderedLegacyHoles,
  canProbeRenderElementPurely,
  createPortalViewDispatcher,
  DefaultPromotedWidget,
  detachHiddenTableWrapper,
  hasMatchingNodeWrapper,
  hasPureStaticRegistryComponent,
  isLegacyRegistryOrRenderWidgetElement,
  isUnknownPreservedElement,
  mergeLegacyKitComponentsIntoWidgetMap,
  probeLegacySsrExternalWidget,
  restoreStaticHole,
  syncPortalMountSelection,
  syncWidgetHostElementAttr,
} from './legacy-renderers';
import {
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
} from './pagination-bridge';
import {
  defaultRenderPlaceholder,
  PlaceholderPortalWrapper,
} from './plate-view-overlay-primitives';
import {
  ADAPTED_REGISTRY_WIDGETS,
  type BlockDecorationBundle,
  clearAttrs,
  collectNodeWrapperDescriptors,
  comparePoints,
  createCachedLoader,
  createHiddenBoundaryRegistry,
  createInactiveSelectionStore,
  EMPTY_STRUCTURAL_DECORATIONS,
  getDocumentSelection,
  getEditorViewOwners,
  getLastFocusedModelEditor,
  getLoadedCrossRootRuntimeModule,
  getLoadedExternalTextHostModule,
  getMountedRootKeys,
  getRenderElementDomSpecFn,
  hasAnyNodeWrappers,
  hasDOMSelectionInEl,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  HiddenBoundaryRegistryContext,
  isAnyMountedRootEditableFocused,
  isBlockElementNode,
  isEventOwnedByEditable,
  isInsideNonEditableDescendant,
  isOwnEditableActive,
  isOwnFocusedEditable,
  isSingleEmptyDefaultBlock,
  isStaticSsrFallbackNode,
  isStruckAuthoredNode,
  isValidReactComponent,
  keepsSelectionVisibleTarget,
  LAST_FOCUSED_EDITABLE_BY_ROOT,
  LazyExternalTextBridgeContext,
  loadCrossRootRuntimeModule,
  loadExternalTextHostModule,
  MOUNTED_HANDLE_BY_EDITABLE,
  MOUNTED_ROOT_VIEWPORTS,
  NODE_SELECTION_FOCUS_BY_EDITABLE,
  normalizeRoot,
  notifyRootFocusListeners,
  type PlaceholderSlotConfig,
  type PlateViewProps,
  PlateViewRenderersContext,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  type PortalViewDispatcher,
  PortalViewDispatcherContext,
  readProjectedViewSelection,
  recordFocusedRootEditable,
  registerMountedRootEditable,
  registerPlateViewComponent,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  samePlaceholderConfig,
  saveRootSelection,
  setLastFocusedModelEditor,
  type StructuralDecorationSource,
  subscribeMountedRoots,
  subscribeProjectedViewSelection,
  subscribeSet,
  syncAttrs,
  TABLE_INLINE_CHILD_TYPES,
  TABLE_ROW_TYPES,
  unwrapModelEditorForRootFocus,
  useLazyModule,
} from './plate-view-shared';
import {
  type BoundWidgetConfig,
  getBoundWidgetMap,
  type WidgetComponentProps,
} from './widgets';

export {
  ElementContext,
  type ElementContextValue,
  getLastFocusedModelEditor,
  getMountedRootKeys,
  isAnyMountedRootEditableFocused,
  type PlateViewProps,
  recordFocusedRootEditable,
  saveRootSelection,
  setLastFocusedModelEditor,
  subscribeLastFocusedModelEditor,
  subscribeMountedRoots,
  subscribeRootFocus,
} from './plate-view-shared';

const unmountedLoader =
  /*#__PURE__*/
  createCachedLoader(() => import('./unmounted-boundary-runtime'));
const viewOverlaysLoader =
  /*#__PURE__*/
  createCachedLoader(() => import('./view-overlays'));
const loadUnmountedBoundaryRuntimeModule = unmountedLoader.load;
const loadViewOverlaysModule = viewOverlaysLoader.load;
const getLoadedViewOverlaysMod = viewOverlaysLoader.get;

function getEventTargetElement(target: EventTarget | null): Element | null {
  return target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null;
}

function isFormControlTag(el: Element): boolean {
  return /^(BUTTON|INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

function setPortalsReadyState(el: HTMLElement, ready: boolean): void {
  syncAttrs(el, [
    ['data-editor-portals-pending', ready ? null : 'true'],
    ['data-editor-portals-ready', ready ? 'true' : null],
  ]);
}

function isTargetInEl(
  host: HTMLElement | null | undefined,
  target: Node | null | undefined
): boolean {
  return Boolean(host && target && (target === host || host.contains(target)));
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
  const inherited = baseDeco
    ? baseDeco(leaf, path)
    : runtimeDeco
      ? runtimeDeco(leaf, path)
      : undefined;
  if (!markSpans || markSpans.length === 0) return inherited ?? [];
  if (!inherited || inherited.length === 0) return markSpans;
  return [...inherited, ...markSpans];
}

type ViewOverlaysModule = typeof import('./view-overlays');

function withViewOverlays(
  run: (mod: ViewOverlaysModule) => void,
  isAlive?: () => boolean
): void {
  const loaded = getLoadedViewOverlaysMod();
  if (loaded) {
    run(loaded);
  } else {
    void loadViewOverlaysModule().then((mod) => {
      if (!isAlive || isAlive()) run(mod);
    });
  }
}

function createLazyController<TMod, TCtrl>(
  getLoaded: () => TMod | null,
  load: () => Promise<TMod>,
  isDisposed: () => boolean,
  attach: (mod: TMod) => TCtrl,
  onAttach?: (ctrl: TCtrl) => void
) {
  let ctrl: TCtrl | null = null;
  let requested = false;
  const attachNow = (mod: TMod): TCtrl | null => {
    if (isDisposed() || ctrl) return ctrl;
    ctrl = attach(mod);
    onAttach?.(ctrl);
    return ctrl;
  };
  return {
    attachNow,
    dispose: (cleanup?: (c: TCtrl) => void) => {
      if (ctrl) cleanup?.(ctrl);
      ctrl = null;
    },
    ensure: (): TCtrl | null => {
      if (isDisposed() || ctrl) return ctrl;
      const loaded = getLoaded();
      if (loaded) return attachNow(loaded);
      if (!requested) {
        requested = true;
        void load().then(attachNow);
      }
      return null;
    },
    get: () => ctrl,
  };
}

function isEditorViewPreviewFallback(editor: Editor): boolean {
  const chain = EDITOR_INTERNALS.get(editor)?.getViewScopeChain?.() as
    | ReadonlyArray<{
        readonly authored?: { readonly preview?: unknown };
        readonly projectionMode?: unknown;
      }>
    | undefined;
  if (!chain?.length) return false;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const m = chain[i].projectionMode ?? chain[i].authored?.preview;
    if (m === 'accepted' || m === 'proposed') return true;
  }
  return false;
}

function useEffectWithLazy<TMod>(
  enabled: boolean,
  getLoaded: () => TMod | null,
  load: () => Promise<TMod>,
  setup: (mod: TMod, wasLoaded: boolean) => (() => void) | void,
  deps: readonly unknown[]
): void {
  useEffect(() => {
    if (!enabled) return undefined;
    let disposed = false;
    let cleanup: (() => void) | void;
    const loaded = getLoaded();
    if (loaded) {
      cleanup = setup(loaded, true);
    } else {
      void load().then((mod) => {
        if (!disposed) cleanup = setup(mod, false);
      });
    }
    return () => {
      disposed = true;
      cleanup?.();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Caller supplies explicit dependency array for this generic lazy-effect hook.
  }, deps);
}

function LazyViewOverlay<
  K extends 'InactiveSelectionOverlay' | 'NativeBlockPlaceholderPortal',
>({
  componentKey,
  overlayProps,
}: {
  readonly componentKey: K;
  readonly overlayProps: Record<string, unknown>;
}): React.ReactElement | null {
  const mod = useLazyModule(getLoadedViewOverlaysMod, loadViewOverlaysModule);
  return mod
    ? createElement(mod[componentKey] as React.ComponentType<any>, overlayProps)
    : null;
}
type ExternalTextHostModule = typeof import('./external-text-host');

function createLazyExternalTextBridge(
  editor: Editor,
  root: string | undefined
) {
  const loadedExt = getLoadedExternalTextHostModule();
  let real: ExternalTextRuntime | null = loadedExt
    ? new loadedExt.ExternalTextRuntime(editor, root)
    : null;
  let attached:
    | readonly [HTMLElement, ReturnType<typeof createForeignSurfaceRegistry>]
    | null = null;
  let detachReal: (() => void) | null = null;
  const queued: {
    decos?: ReadonlyMap<string, readonly ExternalTextDecoration[]>;
    handle?: MountedEditorHandle | null;
    reader?:
      | ((leaf: TextNode, path: Path) => readonly ExternalTextDecoration[])
      | null;
    readOnly: boolean;
  } = { readOnly: false };

  return {
    attach(
      el: HTMLElement,
      foreign: ReturnType<typeof createForeignSurfaceRegistry>
    ): () => void {
      attached = [el, foreign];
      if (real) detachReal = real.attach(el, foreign);
      return () => {
        detachReal?.();
        detachReal = null;
        if (attached?.[0] === el) attached = null;
      };
    },
    ensureLoaded: (): Promise<ExternalTextHostModule> =>
      loadExternalTextHostModule().then((mod) => {
        if (!real) {
          const inst = new mod.ExternalTextRuntime(editor, root);
          real = inst;
          if (attached) detachReal = inst.attach(attached[0], attached[1]);
          if (queued.handle) inst.setHandle(queued.handle);
          inst.setReadOnly(queued.readOnly);
          if (queued.reader) inst.setRuntimeDecorationReader(queued.reader);
          if (queued.decos) inst.setDecorations(queued.decos);
        }
        return mod;
      }),
    getReal: () => real,
    hasEntry: (key: NodeKey) => real?.hasEntry(key) ?? false,
    hasEntryAtLeafPath: (path: Path) => real?.hasEntryAtLeafPath(path) ?? false,
    scrollIntoView: (path: Path, sel: ExternalTextSelection) =>
      real?.scrollIntoView(path, sel) ?? null,
    setDecorations(d: ReadonlyMap<string, readonly ExternalTextDecoration[]>) {
      queued.decos = d;
      real?.setDecorations(d);
    },
    setHandle(h: MountedEditorHandle | null) {
      queued.handle = h;
      real?.setHandle(h);
    },
    setReadOnly(ro: boolean) {
      queued.readOnly = ro;
      real?.setReadOnly(ro);
    },
    setRuntimeDecorationReader(
      r:
        | ((leaf: TextNode, path: Path) => readonly ExternalTextDecoration[])
        | null
    ) {
      queued.reader = r;
      real?.setRuntimeDecorationReader(r);
    },
  };
}

const EMPTY_HOLES: ReadonlyMap<NodeKey, WidgetHoleInfo> =
  /*#__PURE__*/
  new Map();
const EMPTY_ACTIVATED: ReadonlyMap<NodeKey, HTMLElement> =
  /*#__PURE__*/
  new Map();
const EMPTY_REDRAW_KEY_GENS: ReadonlyMap<string, number> =
  /*#__PURE__*/
  new Map();
export const ViewEditableContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);
export const EditorReadOnlyContext =
  /*#__PURE__*/
  createContext<boolean | undefined>(undefined);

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
  else if (ref && typeof ref === 'object') ref.current = el;
};

const isLazyWidget = (
  cfg: BoundWidgetConfig<any> | undefined
): cfg is BoundWidgetConfig<any> & {
  readonly renderStatic: NonNullable<BoundWidgetConfig<any>['renderStatic']>;
} => Boolean(cfg && !cfg.eager && cfg.renderStatic);

const renderStaticWidget = (
  map: ReadonlyMap<string, BoundWidgetConfig<any>>,
  el: ElementNode,
  childrenHtml: string,
  includeEager = false
): string | undefined => {
  const cfg = map.get(el.type);
  if (!cfg?.renderStatic) return undefined;
  return includeEager || isLazyWidget(cfg)
    ? cfg.renderStatic(el, childrenHtml)
    : undefined;
};

const sameHole = (a: WidgetHoleInfo | undefined, b: WidgetHoleInfo): boolean =>
  Boolean(
    a &&
    a.container === b.container &&
    a.contentDOM === b.contentDOM &&
    a.node === b.node
  );

function sameElementOwnProps(a: ElementNode, b: ElementNode): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  for (const k of aKeys) {
    if (
      k !== 'children' &&
      (!Object.hasOwn(bRec, k) || !Object.is(aRec[k], bRec[k]))
    ) {
      return false;
    }
  }
  return true;
}

function isCleanContentWidgetStable(
  prevHole: WidgetHoleInfo,
  nextHole: WidgetHoleInfo,
  liveWidgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasLegacyOrOverlay: boolean
): boolean {
  if (hasLegacyOrOverlay) return false;
  if (
    prevHole.container !== nextHole.container ||
    prevHole.contentDOM === null ||
    prevHole.contentDOM !== nextHole.contentDOM
  ) {
    return false;
  }
  const cfg = liveWidgetMap.get(nextHole.node.type);
  if (
    !cfg ||
    isLazyWidget(cfg) ||
    ADAPTED_REGISTRY_WIDGETS.has(cfg.component)
  ) {
    return false;
  }
  return (
    prevHole.node.children.length === nextHole.node.children.length &&
    sameElementOwnProps(prevHole.node, nextHole.node)
  );
}

class WidgetErrorBoundary extends Component<
  { readonly children?: React.ReactNode },
  { readonly failed: boolean }
> {
  static getDerivedStateFromError() {
    return { failed: true };
  }

  state = { failed: false };

  render(): React.ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

function createWeakIdAssigner<T extends object>(): (obj: T) => number {
  const ids = new WeakMap<T, number>();
  let next = 1;
  return (obj: T) => {
    let id = ids.get(obj);
    if (id === undefined) {
      id = next;
      next += 1;
      ids.set(obj, id);
    }
    return id;
  };
}

const getPortalContainerId =
  /*#__PURE__*/
  createWeakIdAssigner<HTMLElement>();
const getSlotComponentIdRaw =
  /*#__PURE__*/
  createWeakIdAssigner<object>();

function getSlotComponentId(comp: unknown): number {
  return comp && (typeof comp === 'object' || typeof comp === 'function')
    ? getSlotComponentIdRaw(comp)
    : 0;
}

const REACT_LAZY_TYPE = Symbol.for('react.lazy');

const NOOP_SUBSCRIBE = () => () => {};
const RETURN_TRUE = () => true;
const RETURN_FALSE = () => false;

function isLazyReactComponent(comp: unknown): boolean {
  return (
    typeof comp === 'object' &&
    comp !== null &&
    (comp as { readonly $$typeof?: symbol }).$$typeof === REACT_LAZY_TYPE
  );
}

interface PortalHoleStore {
  readonly getHole: (
    key: NodeKey,
    fallback: WidgetHoleInfo,
    version?: number
  ) => WidgetHoleInfo;
  readonly notifyKey: (key: NodeKey) => boolean;
  readonly subscribe: (key: NodeKey, listener: () => void) => () => void;
}

function composePlateDomSpec(
  editor: Editor,
  hasStaticElement: boolean,
  hasCustomLeaf: boolean,
  getProps: () => PlateViewProps
): DOMSpec {
  const baseDomSpec = getProps().domSpec;
  return {
    ...baseDomSpec,
    ...(hasStaticElement && !baseDomSpec?.element
      ? {
          element: buildLegacyElementSpecFn(
            editor,
            () => getProps().renderElement
          ),
        }
      : {}),
    ...(hasCustomLeaf
      ? {
          leaf: buildLegacyLeafSpecFn(
            () => getProps().domSpec?.leaf,
            () => getProps().renderLeaf,
            () => getProps().renderText
          ),
        }
      : {}),
  };
}

interface PortalSlotProps {
  readonly blockDeco?: BlockDecorationBundle;
  readonly blockIndex?: number;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly holeStore: PortalHoleStore;
  readonly isLegacyWidget: boolean;
  readonly isPreRendered?: boolean;
  readonly kit: CompiledKit;
  readonly mountedPortalContainers?: WeakSet<HTMLElement>;
  readonly onPortalMountChange?: (
    container: HTMLElement,
    mounted: boolean
  ) => void;
  readonly placeholderConfig?: PlaceholderSlotConfig;
  readonly readOnly: boolean;
  readonly redrawGen?: number;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}

function wrapProviders(
  providers: ReadonlyArray<
    readonly [React.Provider<any>, unknown] | false | null | undefined
  >,
  inner: React.ReactNode
): React.ReactElement {
  let out: React.ReactNode = inner;
  for (let i = providers.length - 1; i >= 0; i -= 1) {
    const entry = providers[i];
    if (entry) out = createElement(entry[0], { value: entry[1] }, out);
  }
  return out as React.ReactElement;
}

function renderPortalSlotNode(
  props: PortalSlotProps,
  hole: WidgetHoleInfo
): React.ReactElement {
  const {
    blockDeco,
    blockIndex,
    editor,
    isLegacyWidget,
    isPreRendered,
    placeholderConfig,
    readOnly,
    redrawGen,
    WidgetComponent,
  } = props;
  const viewOverlaysMod = getLoadedViewOverlaysMod();
  const widgetContent =
    blockDeco && viewOverlaysMod
      ? createElement(viewOverlaysMod.DecoratedBlockPortal, {
          blockDeco,
          blockIndex: blockIndex ?? 0,
          editor,
          hole,
          readOnly,
          redrawGen,
          WidgetComponent,
        })
      : createElement(WidgetComponent, {
          contentDOM: hole.contentDOM,
          editor,
          node: hole.node,
          nodeKey: hole.key,
        });
  const widgetOwnsPlaceholder = ADAPTED_REGISTRY_WIDGETS.has(WidgetComponent);
  let slotNode: React.ReactNode =
    placeholderConfig && !widgetOwnsPlaceholder
      ? createElement(
          PlaceholderPortalWrapper,
          {
            disableDefaultStyles: placeholderConfig.disableDefaultStyles,
            placeholder: placeholderConfig.placeholder,
            renderPlaceholder:
              placeholderConfig.renderPlaceholder ?? defaultRenderPlaceholder,
            showPlaceholder: placeholderConfig.showPlaceholder,
          },
          widgetContent
        )
      : widgetContent;
  if (
    !isPreRendered &&
    (isLegacyWidget ||
      placeholderConfig !== undefined ||
      isLazyReactComponent(WidgetComponent))
  ) {
    slotNode = createElement(Suspense, { fallback: null }, slotNode);
  }
  slotNode = createElement(WidgetErrorBoundary, null, slotNode);
  if (widgetOwnsPlaceholder && placeholderConfig !== undefined) {
    slotNode = createElement(
      PortalPlaceholderContext.Provider,
      { value: placeholderConfig },
      slotNode
    );
  }
  if (isLegacyWidget || blockDeco !== undefined) {
    slotNode = createElement(
      PortalContainerContext.Provider,
      { value: hole.container },
      slotNode
    );
  }
  return createPortal(
    slotNode,
    hole.container,
    `${String(props.hole.key)}:${getPortalContainerId(hole.container)}`
  );
}

function PortalSlotInner(props: PortalSlotProps) {
  const {
    hole: initialHole,
    holeStore,
    mountedPortalContainers,
    onPortalMountChange,
  } = props;
  const holeKey = initialHole.key;
  const getHoleSnapshot = () => holeStore.getHole(holeKey, initialHole);
  const hole = useSyncExternalStore(
    (onStoreChange) => holeStore.subscribe(holeKey, onStoreChange),
    getHoleSnapshot,
    getHoleSnapshot
  );
  const { container } = hole;
  useLayoutEffect(() => {
    mountedPortalContainers?.add(container);
    onPortalMountChange?.(container, true);
    return () => {
      mountedPortalContainers?.delete(container);
      onPortalMountChange?.(container, false);
    };
  }, [container, mountedPortalContainers, onPortalMountChange]);
  useLayoutEffect(() => {
    if (props.isLegacyWidget) {
      syncWidgetHostElementAttr(hole, props.editor);
    }
  });
  return renderPortalSlotNode(props, hole);
}

const PortalSlot =
  /*#__PURE__*/
  memo(
    PortalSlotInner,
    (prev, next) =>
      prev.WidgetComponent === next.WidgetComponent &&
      prev.editor === next.editor &&
      prev.holeStore === next.holeStore &&
      prev.isLegacyWidget === next.isLegacyWidget &&
      prev.isPreRendered === next.isPreRendered &&
      prev.kit === next.kit &&
      prev.mountedPortalContainers === next.mountedPortalContainers &&
      prev.onPortalMountChange === next.onPortalMountChange &&
      prev.readOnly === next.readOnly &&
      prev.hole.key === next.hole.key &&
      prev.blockDeco === next.blockDeco &&
      prev.blockIndex === next.blockIndex &&
      prev.redrawGen === next.redrawGen &&
      samePlaceholderConfig(prev.placeholderConfig, next.placeholderConfig) &&
      sameHole(prev.hole, next.hole)
  );

function FastPortalSlotInner({
  editor,
  hole,
  slotKey,
  WidgetComponent,
}: {
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly redrawGen?: number;
  readonly slotKey: string;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}) {
  return createPortal(
    createElement(
      WidgetErrorBoundary,
      null,
      createElement(WidgetComponent, {
        contentDOM: hole.contentDOM,
        editor,
        node: hole.node,
        nodeKey: hole.key,
      })
    ),
    hole.container,
    slotKey
  );
}

const FastPortalSlot =
  /*#__PURE__*/
  memo(
    FastPortalSlotInner,
    (prev, next) =>
      prev.WidgetComponent === next.WidgetComponent &&
      prev.editor === next.editor &&
      prev.hole.key === next.hole.key &&
      prev.redrawGen === next.redrawGen &&
      sameHole(prev.hole, next.hole)
  );

function shouldSkipTableChildWidgetHole(
  editor: Editor,
  el: ElementNode,
  path: Path | null | undefined,
  root: string | undefined,
  hasTableWidget: boolean
): boolean {
  if (
    !hasTableWidget ||
    !TABLE_INLINE_CHILD_TYPES.has(el.type) ||
    !hasModelTableAncestorPath(editor, path, root)
  ) {
    return false;
  }
  if (TABLE_ROW_TYPES.has(el.type)) {
    return true;
  }
  return (
    el.children.length > 0 &&
    el.children.every((ch: Descendant) => isBlockElementNode(editor, ch))
  );
}

function hasLogicalTableAncestor(node: HTMLElement | null): boolean {
  let cur: HTMLElement | null = node;
  let depth = 0;
  while (cur && depth < 64) {
    if (
      cur.tagName === 'TABLE' ||
      cur.getAttribute('data-node-type') === 'table'
    ) {
      return true;
    }
    cur =
      cur.parentElement ??
      (cur as { readonly __edLogicalParent?: HTMLElement | null })
        .__edLogicalParent ??
      null;
    depth += 1;
  }
  return false;
}

function hasModelTableAncestorPath(
  editor: Editor,
  path: Path | null | undefined,
  root: string | undefined
): boolean {
  if (!path || path.length <= 1) return false;
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const ancestor = editor.read.node(path.slice(0, len), root);
    if (ancestor && isElementNode(ancestor) && ancestor.type === 'table') {
      return true;
    }
  }
  return false;
}

function shouldSkipTableInlineChildHole(
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean {
  return (
    TABLE_INLINE_CHILD_TYPES.has(hole.node.type) &&
    (hasLogicalTableAncestor(hole.container) ||
      hasModelTableAncestorPath(
        editor,
        resolveNodePath(editor, hole.node, hole.key, root),
        root
      ))
  );
}

function hasDynamicDomSpecRegistryComponent(kit: CompiledKit): boolean {
  if (!kit.components?.size) return false;
  for (const rawComp of kit.components.values()) {
    if (
      isValidReactComponent(rawComp) &&
      getRenderElementDomSpecFn(rawComp as any) !== null
    ) {
      return true;
    }
  }
  return false;
}

function isDynamicDomSpecNull(
  editor: Editor,
  element: ElementNode,
  path: Path
): boolean {
  const regComp = editor.kit.components?.get(element.type);
  const domSpecFn = isValidReactComponent(regComp)
    ? getRenderElementDomSpecFn(regComp as any)
    : null;
  if (!domSpecFn) return false;
  try {
    return domSpecFn({ editor, element, path }) === null;
  } catch {
    return true;
  }
}
function compileWidgetMap(
  kit: CompiledKit,
  widgets?: PlateViewProps['widgets']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(kit);
  const widgetEntries = widgets ? Object.entries(widgets) : [];
  if (widgetEntries.length === 0 && !kit.components?.size) return kitMap;

  const merged = new Map<string, BoundWidgetConfig<any>>(kitMap);
  mergeLegacyKitComponentsIntoWidgetMap(kit, merged);
  for (const [type, component] of widgetEntries) {
    const existing = merged.get(type);
    merged.set(type, {
      component,
      eager: existing?.eager ?? true,
      renderStatic: existing?.renderStatic,
    });
  }
  return merged;
}

function shallowEqualWidgets(
  a: PlateViewProps['widgets'],
  b: PlateViewProps['widgets']
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every((k) => Object.hasOwn(b, k) && a[k] === b[k])
  );
}

const attachInteract = (el: HTMLElement, fn: (ev: Event) => void) => {
  for (const [t, c] of INTERACT_EVENTS) {
    el.addEventListener(t, fn, { capture: c, passive: true });
  }
  return () => {
    for (const [t, c] of INTERACT_EVENTS) el.removeEventListener(t, fn, c);
  };
};

function matchesWidgetElementPred(
  editor: Editor,
  root: string | undefined,
  el: ElementNode,
  path: Path,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  opts: {
    readonly decoratedBlockIndices?: ReadonlySet<number>;
    readonly hasBaseElementSpec: boolean;
    readonly hasDynamicDomSpec: boolean;
    readonly hasRenderPlaceholder: boolean;
    readonly hasRenderVoid: boolean;
    readonly hasUnknownRenderer: boolean;
    readonly hasWrapNode: boolean;
    readonly renderElement?: (props: any) => React.ReactNode;
  }
): boolean {
  if (
    shouldSkipTableChildWidgetHole(
      editor,
      el,
      path,
      root,
      widgetMap.has('table') || Boolean(opts.renderElement)
    )
  ) {
    return false;
  }
  if (
    widgetMap.has(el.type) ||
    (opts.hasRenderVoid && editor.kit.schema.isVoid(el.type)) ||
    (opts.hasRenderPlaceholder &&
      path.length === 1 &&
      path[0] === 0 &&
      isSingleEmptyDefaultBlock(editor, root) &&
      !el.children.some(isElementNode)) ||
    (opts.hasUnknownRenderer && isUnknownPreservedElement(editor, el)) ||
    (path.length === 1 && Boolean(opts.decoratedBlockIndices?.has(path[0]))) ||
    (opts.hasWrapNode && hasMatchingNodeWrapper(editor, el, path))
  ) {
    return true;
  }
  if (opts.hasDynamicDomSpec && isDynamicDomSpecNull(editor, el, path)) {
    return true;
  }
  return isLegacyRegistryOrRenderWidgetElement(
    editor,
    el,
    path,
    opts.renderElement,
    opts.hasBaseElementSpec
  );
}

function hasWidgetComponentPred(
  editor: Editor,
  el: ElementNode,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  opts: {
    readonly hasDecoratedBlocks: boolean;
    readonly hasRenderElement: boolean;
    readonly hasRenderPlaceholder: boolean;
    readonly hasRenderVoid: boolean;
    readonly hasUnknownRenderer: boolean;
  }
): boolean {
  return (
    opts.hasRenderElement ||
    opts.hasRenderPlaceholder ||
    (opts.hasRenderVoid && editor.kit.schema.isVoid(el.type)) ||
    opts.hasDecoratedBlocks ||
    widgetMap.has(el.type) ||
    (opts.hasUnknownRenderer && isUnknownPreservedElement(editor, el)) ||
    isValidReactComponent(editor.kit.components?.get(el.type))
  );
}

function buildSharedWidgetHookPreds(
  editor: Editor,
  root: string | undefined,
  getWidgetMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => {
    readonly decoratedBlockIndices?: ReadonlySet<number>;
    readonly hasBaseElementSpec: boolean;
    readonly hasDynamicDomSpec: boolean;
    readonly hasRenderElement: boolean;
    readonly hasRenderPlaceholder: boolean;
    readonly hasRenderVoid: boolean;
    readonly hasUnknownRenderer: boolean;
    readonly hasWrapNode: boolean;
    readonly renderElement?: (props: any) => React.ReactNode;
  },
  isFast?: () => boolean
) {
  return {
    hasWidgetComponent: (el: ElementNode) => {
      const m = getWidgetMap();
      if (isFast?.()) return m.has(el.type);
      const o = getOpts();
      return hasWidgetComponentPred(editor, el, m, {
        hasDecoratedBlocks: Boolean(o.decoratedBlockIndices?.size),
        hasRenderElement: o.hasRenderElement,
        hasRenderPlaceholder: o.hasRenderPlaceholder,
        hasRenderVoid: o.hasRenderVoid,
        hasUnknownRenderer: o.hasUnknownRenderer,
      });
    },
    isWidgetElement: (el: ElementNode, path?: Path) => {
      const m = getWidgetMap();
      if (isFast?.()) {
        if (!m.has(el.type)) return false;
        if (!m.has('table')) return true;
      }
      return matchesWidgetElementPred(
        editor,
        root,
        el,
        path ?? [0],
        m,
        getOpts()
      );
    },
  };
}

function renderInitialEditableHtml(
  editor: Editor,
  root: string | undefined,
  virtualize: boolean,
  domSpec: DOMSpec | undefined,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  renderElement?: (props: any) => React.ReactNode,
  hasBaseElementSpec = false,
  readOnly = false,
  hasUnknownRenderer = false,
  decoratedBlockIndices?: ReadonlySet<number>,
  hasRenderVoid = false,
  hasRenderPlaceholder = false
): { readonly __html: string } {
  if (virtualize) return { __html: '' };
  const predOpts = {
    decoratedBlockIndices,
    hasBaseElementSpec,
    hasDynamicDomSpec: hasDynamicDomSpecRegistryComponent(editor.kit),
    hasRenderElement: isValidReactComponent(renderElement),
    hasRenderPlaceholder,
    hasRenderVoid,
    hasUnknownRenderer,
    hasWrapNode: hasAnyNodeWrappers(editor),
    renderElement,
  };
  const runtimeDecorateTextLeaf = domSpec?.decorateTextLeaf
    ? undefined
    : getLoadedViewOverlaysMod()?.createPlateRuntimeDecorateTextLeaf(
        editor,
        root
      );
  const needsPerElementCheck = hasDynamicWidgetPreds(editor, predOpts);
  const widgetTypes: ReadonlySet<string> | undefined =
    !needsPerElementCheck && widgetMap.size > 0
      ? new Set(widgetMap.keys())
      : undefined;
  const ssrExternalMarkers: Array<{
    readonly html: string;
    readonly marker: string;
  }> = [];
  const sharedPreds = buildSharedWidgetHookPreds(
    editor,
    root,
    () => widgetMap,
    () => predOpts
  );
  const widgetHooks =
    widgetMap.size > 0 || needsPerElementCheck
      ? {
          hasWidgetComponent: sharedPreds.hasWidgetComponent,
          hasWidgets: () => true,
          isWidgetElement: needsPerElementCheck
            ? sharedPreds.isWidgetElement
            : undefined,
          renderWidgetStatic: (el: ElementNode, childrenHtml: string) =>
            renderStaticWidget(widgetMap, el, childrenHtml, true) ??
            probeLegacySsrExternalWidget(
              editor,
              root,
              el,
              renderElement,
              ssrExternalMarkers
            ),
          widgetTypes: () => widgetTypes,
        }
      : undefined;
  let renderedHtml = renderNodesBatchHtml(
    editor.read.children(root),
    0,
    runtimeDecorateTextLeaf
      ? { ...domSpec, decorateTextLeaf: runtimeDecorateTextLeaf }
      : domSpec,
    widgetHooks,
    (n: Descendant) => editor.read.key(n, root) ?? (0 as unknown as NodeKey),
    editor.kit.schema,
    editor.kit,
    readOnly,
    editor
  );
  for (const item of ssrExternalMarkers) {
    renderedHtml = renderedHtml.replace(item.marker, () => item.html);
  }
  return { __html: renderedHtml };
}

function normalizeSlotRenderOutput(output: React.ReactNode): React.ReactNode {
  return Array.isArray(output)
    ? output.map((item, i) =>
        isValidElement(item) && item.key == null
          ? cloneElement(item, { key: `slot-item-${i}` })
          : Array.isArray(item)
            ? createElement(
                Fragment,
                { key: `slot-arr-${i}` },
                normalizeSlotRenderOutput(item)
              )
            : item
      )
    : output;
}

function SlotComponentHost({
  Comp,
  editableRef,
  editor,
}: {
  readonly Comp: React.ComponentType<any>;
  readonly editableRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
}): React.ReactNode {
  if (
    typeof Comp === 'function' &&
    !(Comp as { readonly prototype?: { readonly isReactComponent?: unknown } })
      .prototype?.isReactComponent
  ) {
    return normalizeSlotRenderOutput(
      (Comp as (props: Record<string, unknown>) => React.ReactNode)({
        editableRef,
        editor,
      })
    );
  }
  return createElement(Comp, { editableRef, editor });
}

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

/**
 * 4-lane DOM-first React 19 view:
 * - React owns `<div contentEditable>` with frozen SSR editable HTML adoption (`adopt: true`)
 *   and React 19 ref callback with cleanup (zero blank useEffect frame, React Compiler safe).
 * - Viewport/interaction-gated NodeKey portal pool with per-slot ErrorBoundary + Suspense
 *   and compiled O(1) `Map<type, BoundWidgetConfig>` (zero one-widget cliff).
 */
function isFocusedSpacerIn(
  el: HTMLElement,
  active: Element | null
): active is HTMLElement {
  return (
    active instanceof HTMLElement &&
    active !== el &&
    el.contains(active) &&
    active.hasAttribute('data-editor-spacer')
  );
}

function classifyHoleWidget(
  editor: Editor,
  hole: WidgetHoleInfo,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasUnknownWidget: boolean,
  hasVoidWidget: boolean
) {
  const isUnknown =
    hasUnknownWidget && isUnknownPreservedElement(editor, hole.node);
  const isVoidNode =
    !isUnknown && hasVoidWidget && editor.kit.schema.isVoid(hole.node.type);
  const cfg =
    isUnknown || isVoidNode ? undefined : widgetMap.get(hole.node.type);
  return { cfg, isUnknown, isVoidNode };
}

function hasDynamicWidgetPreds(
  editor: Editor,
  opts: {
    readonly decoratedBlockIndices?: ReadonlySet<number>;
    readonly hasBaseElementSpec: boolean;
    readonly hasDynamicDomSpec?: boolean;
    readonly hasRenderElement: boolean;
    readonly hasRenderPlaceholder?: boolean;
    readonly hasRenderVoid: boolean;
    readonly hasUnknownRenderer: boolean;
    readonly hasWrapNode: boolean;
  }
): boolean {
  return Boolean(
    opts.hasRenderElement ||
    (!opts.hasBaseElementSpec && hasPureStaticRegistryComponent(editor.kit)) ||
    (opts.hasDynamicDomSpec ??
      hasDynamicDomSpecRegistryComponent(editor.kit)) ||
    opts.hasRenderVoid ||
    opts.hasRenderPlaceholder ||
    opts.hasUnknownRenderer ||
    opts.decoratedBlockIndices?.size ||
    opts.hasWrapNode
  );
}

function PaginationBridgeSync({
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

/** React component that mounts and reconciles the interactive Plate editable DOM surface. */
export function PlateView(props: PlateViewProps): React.ReactElement {
  const {
    attributes,
    className,
    decorations,
    disableDefaultStyles,
    domSpec,
    isNestedContentRoot = false,
    nodeSelectionFocus,
    onBlur,
    onDragLeave,
    onDragOver,
    onDrop,
    onFocus,
    onKeyDown,
    onPasteResult,
    onSemanticClick,
    placeholder,
    readOnly,
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    renderUnknownElement,
    renderVoid,
    root,
    scrollContainer,
    spellCheck,
    style,
    tabIndex,
    viewportHeightPx,
    virtualize = false,
    widgets,
  } = props;

  const [isPrinting, setIsPrinting] = useState(() =>
    Boolean(
      typeof window !== 'undefined' && window.matchMedia?.('print').matches
    )
  );
  useEffectWithLazy(
    virtualize && typeof window !== 'undefined',
    getLoadedViewOverlaysMod,
    loadViewOverlaysModule,
    (mod) => mod.subscribePrintMedia(setIsPrinting),
    [virtualize]
  );
  const effectiveVirtualize = Boolean(virtualize && !isPrinting);

  const highlightDecorations =
    typeof decorations === 'function' ? decorations : undefined;
  const rawDecorationSources = Array.isArray(decorations)
    ? (decorations as readonly StructuralDecorationSource[])
    : null;
  const hasPropDecorationSources = Boolean(
    rawDecorationSources && rawDecorationSources.length > 0
  );
  const prevDecorationSourcesRef = useRef<
    readonly StructuralDecorationSource[]
  >([]);
  const hasCustomLeafRenderer = Boolean(renderLeaf || renderText);
  const hasStaticRenderElement =
    !domSpec?.element &&
    (getRenderElementDomSpecFn(renderElement) !== null ||
      canProbeRenderElementPurely(renderElement));
  const hasRenderPlaceholder =
    typeof renderPlaceholder === 'function' ||
    (typeof placeholder === 'string' && placeholder.length > 0);
  const effectiveRenderPlaceholder =
    typeof renderPlaceholder === 'function' ? renderPlaceholder : undefined;

  const editor = useEditor();
  const presentationStore = useEditorPresentation();
  if (isNestedContentRoot && presentationStore) {
    bindEditorPresentation(editor, presentationStore);
  }
  useLayoutEffect(() => {
    if (!isNestedContentRoot || !presentationStore || !root) return undefined;
    return presentationStore.registerNested(editor, root);
  }, [editor, isNestedContentRoot, presentationStore, root]);
  const externalTextRuntime = useMemo(
    () => createLazyExternalTextBridge(editor, root),
    [editor, root]
  );
  const portalViewDispatcherRef = useRef<PortalViewDispatcher | null>(null);
  const hiddenBoundaryRegistry = useMemo(
    () => createHiddenBoundaryRegistry(),
    []
  );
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
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const syncNativeInjectNodePropsRef = useRef<
    ((syncKeyed?: boolean) => void) | null
  >(null);
  const internalEditableRef = useRef<HTMLDivElement | null>(null);
  const sharedEditableRef = usePlateEditableRef();
  const sharedEditableRefRef = useRef(sharedEditableRef);
  sharedEditableRefRef.current = sharedEditableRef;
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
  propsRef.current = props;
  const isComposingRef = useRef(false);
  const pendingDecoRefreshRef = useRef(false);

  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const [paginationBridge, setPaginationBridge] =
    useState<PaginationViewportBridge | null>(null);
  const paginationBridgeRef = useRef<PaginationViewportBridge | null>(null);
  paginationBridgeRef.current = paginationBridge;
  const handlePaginationBridgeChange = useCallback(
    (next: PaginationViewportBridge | null) => {
      paginationBridgeRef.current = next;
      setPaginationBridge((prev) => (prev === next ? prev : next));
    },
    []
  );
  const normRootForBridge = normalizeRoot(root);
  const isPagedVirtualized = Boolean(
    effectiveVirtualize &&
    !isNestedContentRoot &&
    normRootForBridge === undefined &&
    paginationBridge?.enabled
  );
  const isPagedVirtualizedRef = useRef(isPagedVirtualized);
  isPagedVirtualizedRef.current = isPagedVirtualized;
  const detachedPagedScrollerRef = useRef<HTMLDivElement | null>(null);
  const pagedWidgetPinsRef = useRef<Set<number>>(new Set());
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

  useEffectWithLazy(
    isPagedVirtualized,
    getLoadedViewOverlaysMod,
    loadViewOverlaysModule,
    (mod) => {
      const unsub = mod.subscribePagedRetainedIndexes(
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
    },
    [editor, isPagedVirtualized, mountedEditable]
  );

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
    withViewOverlays(
      (mod) => {
        const h = handleRef.current;
        const curB = paginationBridgeRef.current;
        if (h && curB?.pagedViewportPlan) {
          mod.syncPagedViewportPins(
            h,
            pagedWidgetPinsRef.current,
            curB.pagedViewportPlan.indexes,
            curB.notifyMountedBlocksChanged
          );
        }
      },
      () => isPagedVirtualizedRef.current
    );
  }, [isPagedVirtualized, paginationBridge?.pagedViewportPlan]);
  const [renderTick, bumpRender] = useState(0);
  const [decoVersion, bumpDecoVersion] = useState(0);
  const inactiveSelectionDecorationSource =
    useMemo<StructuralDecorationSource | null>(() => {
      const overlaysMod = inactiveSelectionVisible
        ? getLoadedViewOverlaysMod()
        : null;
      return overlaysMod
        ? overlaysMod.createInactiveSelectionDecorationSource(
            editor,
            inactiveSelectionStore,
            root
          )
        : null;
    }, [editor, inactiveSelectionStore, inactiveSelectionVisible, root]);

  const decorationSources = useMemo<
    readonly StructuralDecorationSource[]
  >(() => {
    void renderTick;
    const overlaysMod = getLoadedViewOverlaysMod();
    if (overlaysMod) {
      return overlaysMod.resolveDecorationSources(
        editor,
        rawDecorationSources,
        inactiveSelectionVisible,
        inactiveSelectionDecorationSource,
        prevDecorationSourcesRef.current
      );
    }
    const next = rawDecorationSources ?? [];
    const prev = prevDecorationSourcesRef.current;
    return prev.length === next.length && prev.every((s, i) => s === next[i])
      ? prev
      : next;
  }, [
    editor,
    inactiveSelectionDecorationSource,
    inactiveSelectionVisible,
    rawDecorationSources,
    renderTick,
  ]);
  const hasRuntimeDecorators = Boolean(
    Array.isArray(editor._runtimeDecorators) &&
    editor._runtimeDecorators.some(
      (entry) => entry && entry.pluginKey !== '__editor_view_decorations__'
    )
  );
  const hasMarkDecoSources = Boolean(
    hasPropDecorationSources || inactiveSelectionVisible || hasRuntimeDecorators
  );
  const decorationSourcesRef = useRef(decorationSources);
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
  }>(() => ({
    activatedLru: EMPTY_ACTIVATED,
    editor,
    map: EMPTY_HOLES,
    redrawAllGen: 0,
    redrawKeyGens: EMPTY_REDRAW_KEY_GENS,
  }));
  const portalStateRef = useRef(portalState);
  portalStateRef.current = portalState;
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
      const hasUnknownWidget = Boolean(propsRef.current.renderUnknownElement);
      const hasVoidWidget = Boolean(propsRef.current.renderVoid);
      const hasTableWidget =
        liveWidgetMap.has('table') || Boolean(propsRef.current.renderElement);
      for (const hole of holes.values()) {
        if (
          hasTableWidget &&
          shouldSkipTableInlineChildHole(editor, hole, root)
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
    [editor, root]
  );
  const pointerDownInEditableRef = useRef(false);
  const prevInactiveSelectionVisibleRef = useRef(inactiveSelectionVisible);

  const getCurrentHoles = useCallback(
    () =>
      latestSyncedHolesRef.current.editor === editor
        ? latestSyncedHolesRef.current.map
        : portalStateRef.current.editor === editor
          ? portalStateRef.current.map
          : EMPTY_HOLES,
    [editor]
  );
  const activeKit = renderTick >= 0 ? editor.kit : editor.kit;
  const hasNodeWrappers = useMemo(() => {
    void activeKit;
    void renderTick;
    return hasAnyNodeWrappers(editor);
  }, [activeKit, editor, renderTick]);
  const needsLegacyRenderers = Boolean(
    typeof renderElement === 'function' ||
    typeof renderLeaf === 'function' ||
    typeof renderText === 'function' ||
    typeof renderVoid === 'function' ||
    typeof renderUnknownElement === 'function' ||
    (activeKit.components && activeKit.components.size > 0) ||
    hasNodeWrappers
  );
  const needsLegacyRenderersRef = useRef(needsLegacyRenderers);
  needsLegacyRenderersRef.current = needsLegacyRenderers;
  const portalViewDispatcher = useMemo(
    () =>
      needsLegacyRenderers ? createPortalViewDispatcher(editor, root) : null,
    [editor, needsLegacyRenderers, root]
  );
  portalViewDispatcherRef.current = portalViewDispatcher;
  const hasStaticRegistryComponent =
    !domSpec?.element && hasPureStaticRegistryComponent(activeKit);
  const widgetMap = useMemo(
    () => compileWidgetMap(activeKit, widgets),
    [activeKit, widgets]
  );
  const widgetMapRef = useRef(widgetMap);
  widgetMapRef.current = widgetMap;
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
      if (needsLegacyRenderersRef.current) {
        syncPortalMountSelection(
          el,
          editor,
          root,
          pointerDownInEditableRef.current,
          handleRef.current?.syncSelectionToDOM
        );
      }
    },
    [editor, getCurrentHoles, root, syncPortalReadyAttr]
  );
  const fallbackRenderElementWidget = useMemo(
    () =>
      isValidReactComponent(renderElement)
        ? adaptRegistryComponent(
            renderElement as React.ComponentType<any>,
            true
          )
        : null,
    [renderElement]
  );
  const voidWidget = useMemo(
    () =>
      typeof renderVoid === 'function'
        ? adaptVoidComponent(renderVoid, root)
        : null,
    [renderVoid, root]
  );
  const unknownElementWidget = useMemo(
    () =>
      typeof renderUnknownElement === 'function'
        ? adaptUnknownElementComponent(renderUnknownElement, root)
        : null,
    [renderUnknownElement, root]
  );
  const needsViewOverlaysForDecos = Boolean(
    decorationSources.length > 0 ||
    hasRuntimeDecorators ||
    inactiveSelectionVisible
  );
  useEffectWithLazy(
    needsViewOverlaysForDecos && !getLoadedViewOverlaysMod(),
    getLoadedViewOverlaysMod,
    loadViewOverlaysModule,
    () => {
      bumpDecoVersion((v) => v + 1);
    },
    [needsViewOverlaysForDecos]
  );

  const docVersionForDecos =
    decorationSources.length > 0 ? editor.read.docVersion() : 0;
  const compiledDecorations = useMemo(() => {
    void docVersionForDecos;
    const overlaysMod = getLoadedViewOverlaysMod();
    if (decorationSources.length === 0 || !overlaysMod) {
      return EMPTY_STRUCTURAL_DECORATIONS;
    }
    return overlaysMod.compileStructuralDecorations(
      editor,
      root,
      decorationSources,
      decoVersion
    );
  }, [decoVersion, decorationSources, docVersionForDecos, editor, root]);
  const compiledDecorationsRef = useRef(compiledDecorations);

  const runtimeDecoRefreshSeqRef = useRef(0);
  useEffectWithLazy(
    decorationSources.length > 0,
    getLoadedViewOverlaysMod,
    loadViewOverlaysModule,
    (mod, wasLoaded) => {
      const triggerRefresh = () => {
        runtimeDecoRefreshSeqRef.current += 1;
        if (isComposingRef.current) {
          pendingDecoRefreshRef.current = true;
          return;
        }
        bumpDecoVersion((v) => v + 1);
      };
      const cleanup = mod.observeDecorationSources(
        decorationSources,
        editor,
        triggerRefresh
      );
      if (!wasLoaded) triggerRefresh();
      return cleanup;
    },
    [decorationSources, editor]
  );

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
    return getLoadedViewOverlaysMod()?.syncCompiledDecorationsEffect({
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
    decoVersion,
    editor,
    externalTextRuntime,
    inactiveSelectionStore,
    inactiveSelectionVisible,
    root,
  ]);

  const prevLeafRenderersRef = useRef<{
    readonly renderElement: PlateViewProps['renderElement'];
    readonly renderLeaf: PlateViewProps['renderLeaf'];
    readonly renderText: PlateViewProps['renderText'];
    readonly renderVoid: PlateViewProps['renderVoid'];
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
    renderElement,
    renderLeaf,
    renderText,
    renderVoid,
  ]);

  const isViewEditor = Boolean(EDITOR_INTERNALS.get(editor)?.isView);
  const hasAuthoredPort = Boolean(editor.getPort(AuthoredPolicyPort));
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
    [editor, externalTextRuntime, hasAuthoredPort, isViewEditor]
  );
  useEffectWithLazy(
    (isViewEditor || hasAuthoredPort) && !getLoadedCrossRootRuntimeModule(),
    getLoadedCrossRootRuntimeModule,
    loadCrossRootRuntimeModule,
    () => {
      bumpRender((v) => v + 1);
    },
    [editor, hasAuthoredPort, isViewEditor]
  );

  const isAuthoredPreviewView = Boolean(
    renderTick >= 0 &&
    (() => {
      if (!isViewEditor) return false;
      const crossRootMod = getLoadedCrossRootRuntimeModule();
      if (crossRootMod) {
        const va = crossRootMod.getEditorViewAuthored(editor);
        return va && 'preview' in va && va.preview !== undefined;
      }
      return isEditorViewPreviewFallback(editor);
    })()
  );
  const ownDomHostPortRef = useRef<unknown>(null);
  const editorIsReadOnly = getEditorIsReadOnly(
    editor,
    ownDomHostPortRef.current
  );
  const effectiveReadOnly =
    renderTick >= 0 &&
    Boolean(
      readOnly ||
      ((editorIsReadOnly || editor.read.view.isViewing()) &&
        !isAuthoredPreviewView)
    );
  const isPreviewOnly = !effectiveReadOnly && isAuthoredPreviewView;
  const effectiveReadOnlyRef = useRef(effectiveReadOnly);
  const isPreviewOnlyRef = useRef(isPreviewOnly);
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
  useLayoutEffect(() => {
    propsRef.current = props;
    widgetMapRef.current = widgetMap;
    sharedEditableRefRef.current = sharedEditableRef;
    prevDecorationSourcesRef.current = decorationSources;
    decorationSourcesRef.current = decorationSources;
    compiledDecorationsRef.current = compiledDecorations;
    effectiveReadOnlyRef.current = effectiveReadOnly;
    isPreviewOnlyRef.current = isPreviewOnly;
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
    const runtimeDeco =
      getLoadedViewOverlaysMod()?.createPlateRuntimeDecorateTextLeaf(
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

  const makeFrozen = () => ({
    editor,
    markup: renderInitialEditableHtml(
      editor,
      root,
      effectiveVirtualize,
      buildInitialDomSpec(),
      widgetMap,
      renderElement,
      Boolean(domSpec?.element),
      effectiveReadOnly,
      Boolean(unknownElementWidget),
      compiledDecorations.decoratedBlockIndices,
      Boolean(voidWidget),
      hasRenderPlaceholder
    ),
    root,
    virtualize: effectiveVirtualize,
  });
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
        cachedLiveMap = compileWidgetMap(cachedLiveKit, curWidgets);
        cachedLiveTypes =
          cachedLiveMap.size > 0 ? new Set(cachedLiveMap.keys()) : undefined;
        cachedHasLiveNodeWrappers = hasAnyNodeWrappers(editor);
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
        const isLegacy = needsLegacyRenderersRef.current;
        const sig = `${hole.node.type}:${String(hole.key)}:${effectiveReadOnlyRef.current ? 1 : 0}`;
        if (!isLegacy && syncedHostSig.get(hostEl) === sig) return;
        const isVoidNode = editor.kit.schema.isVoid(hole.node.type);
        const isInlineNode = editor.kit.schema.isInline(hole.node.type);
        // Fresh non-legacy widget hosts from renderNodesBatchHtml already carry
        // data-widget-key, data-editor-widget="element", data-node-type,
        // data-editor-node-key, and (when void) data-editor-void="true".
        if (!isLegacy && !isUpdate) {
          if (isInlineNode) {
            hostEl.setAttribute('data-editor-inline', 'true');
          }
          if (isVoidNode && !isInlineNode && !effectiveReadOnlyRef.current) {
            hostEl.setAttribute('draggable', 'true');
          }
          syncedHostSig.set(hostEl, sig);
          return;
        }
        if (!hostEl.hasAttribute('data-widget-key')) return;
        syncAttrs(hostEl, [
          ['data-editor-void', isVoidNode ? 'true' : null],
          ['data-editor-inline', isInlineNode ? 'true' : null],
          [
            'draggable',
            isVoidNode && !isInlineNode && !effectiveReadOnlyRef.current
              ? 'true'
              : null,
          ],
        ]);
        if (isLegacy) {
          syncWidgetHostElementAttr(hole, editor);
        } else {
          const keyStr = String(hole.key);
          syncAttrs(hostEl, [
            ['data-editor-widget', 'element'],
            ...(hole.node.type
              ? ([['data-node-type', hole.node.type]] as const)
              : []),
            ['data-editor-node', 'element'],
            ['data-editor-node-key', keyStr],
            ['data-node-key', keyStr],
          ]);
          syncedHostSig.set(hostEl, sig);
        }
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
          const parsedNum = Number(rawKey);
          const key = (Number.isFinite(parsedNum) &&
          String(parsedNum) === rawKey
            ? parsedNum
            : rawKey) as unknown as NodeKey;
          activateLazyKey(key, portal);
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
            detachHiddenTableWrapper(hole.contentDOM);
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
          (typeof propsRef.current.placeholder === 'string' &&
            propsRef.current.placeholder.length > 0)
        );

      let prevEmptyForPlaceholder = isSingleEmptyDefaultBlock(editor, root);
      let pendingPlaceholderFlush = false;

      const onDecoCompositionStart = () => {
        isComposingRef.current = true;
        const crossRootMod = getLoadedCrossRootRuntimeModule();
        if (crossRootMod) {
          crossRootMod.setEditorViewComposing(editor, true);
        } else if (
          EDITOR_INTERNALS.get(editor)?.isView ||
          editor.getPort(AuthoredPolicyPort)
        ) {
          void loadCrossRootRuntimeModule().then((mod) => {
            if (isComposingRef.current) {
              mod.setEditorViewComposing(editor, true);
            }
          });
        }
        if (hasLivePlaceholderUi()) {
          setIsComposingPlaceholder(true);
        }
      };
      const onDecoCompositionEnd = () => {
        isComposingRef.current = false;
        getLoadedCrossRootRuntimeModule()?.setEditorViewComposing(
          editor,
          false
        );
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
        if (pendingDecoRefreshRef.current) {
          pendingDecoRefreshRef.current = false;
          setTimeout(() => {
            if (
              !isComposingRef.current &&
              handleRef.current === hostState.handle
            ) {
              bumpDecoVersion((v) => v + 1);
            }
          }, 0);
        }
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
          typeof ie.data !== 'string' ||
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
      onCleanup(registerMountedRootEditable(editor, viewRootKey, el));

      let suppressProjectedSelChange = false;
      const clearNativeSelectionInEditable = () => {
        const domSel = getDocumentSelection(el.ownerDocument);
        if (
          !domSel ||
          domSel.rangeCount === 0 ||
          ((!domSel.anchorNode || !el.contains(domSel.anchorNode)) &&
            (!domSel.focusNode || !el.contains(domSel.focusNode)))
        ) {
          return;
        }
        suppressProjectedSelChange = true;
        try {
          clearDOMSelection(domSel);
        } finally {
          suppressProjectedSelChange = false;
        }
      };

      let contractDisposed = false;
      let attachCrossRootDomPortBridgesRef: (() => void) | null = null;
      const hostState: import('./view-overlays').ViewOverlaysHostState = {
        hadOwnFocus: el.ownerDocument.activeElement === el,
        handle: null,
      };
      let unmountedCtrlGetter: () =>
        | import('./unmounted-boundary-runtime').UnmountedBoundaryController
        | null = () => null;
      const getNsf = () =>
        resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus);
      const isNonEditableOrEmbeddedControl = (targetEl: Element): boolean => {
        if (targetEl === el) return false;
        if (
          isInsideNonEditableDescendant(el, targetEl) ||
          keepsSelectionVisibleTarget(targetEl)
        ) {
          return true;
        }
        const matched = targetEl.closest(
          'button, input, textarea, select, [role="button"], [role="option"], [data-editor-ai-menu-host]'
        );
        return Boolean(
          isFormControlTag(targetEl) ||
          (matched && matched !== el && el.contains(matched))
        );
      };
      const isTargetWithinThisEditable = (
        target: EventTarget | null
      ): boolean => {
        const targetEl = getEventTargetElement(target);
        if (!targetEl) return false;
        if (
          propsRef.current.nodeSelectionFocus &&
          isTargetInEl(getNsf(), targetEl)
        ) {
          return true;
        }
        return (
          targetEl === el ||
          (!isFormControlTag(targetEl) &&
            isOwnEditableActive(el, targetEl) &&
            !isNonEditableOrEmbeddedControl(targetEl))
        );
      };

      const shouldActivateCrossRoot = (): boolean =>
        normViewRoot !== undefined ||
        Boolean(EDITOR_INTERNALS.get(editor)?.isView) ||
        Object.keys(editor.read.value().roots ?? {}).length > 0 ||
        getMountedRootKeys(editor).size > 1 ||
        readProjectedViewSelection(editor) !== null;

      const baseCtx = {
        clearNativeSelectionInEditable,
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
        setSuppressProjectedSelChange: (next: boolean) => {
          suppressProjectedSelChange = next;
        },
        viewRootKey,
      };

      const crossRootLazy = createLazyController(
        getLoadedCrossRootRuntimeModule,
        loadCrossRootRuntimeModule,
        baseCtx.getContractDisposed,
        (mod) => mod.attachCrossRootController(baseCtx),
        () => attachCrossRootDomPortBridgesRef?.()
      );

      if (shouldActivateCrossRoot()) {
        crossRootLazy.ensure();
      }
      onCleanup(
        subscribeMountedRoots(editor, () => {
          if (!crossRootLazy.get() && shouldActivateCrossRoot()) {
            crossRootLazy.ensure();
          }
        })
      );
      onCleanup(
        subscribeProjectedViewSelection(editor, () => {
          if (
            !crossRootLazy.get() &&
            readProjectedViewSelection(editor) !== null
          ) {
            crossRootLazy.ensure();
          }
        })
      );

      const overlaysHostLazy = createLazyController(
        getLoadedViewOverlaysMod,
        loadViewOverlaysModule,
        baseCtx.getContractDisposed,
        (mod) =>
          mod.createViewOverlaysHost({
            ...baseCtx,
            getUnmountedCtrl: () => unmountedCtrlGetter(),
            hostState,
            inactiveSelectionStore,
            isPagedVirtualizedRef,
            isTargetWithinThisEditable,
            pagedWidgetPinsRef,
            paginationBridgeRef,
            propsRef,
            setPortalState,
            setPromotedPagedIndexes,
          })
      );
      const withOverlaysHost = (
        fn: (
          host: ReturnType<ViewOverlaysModule['createViewOverlaysHost']>
        ) => void
      ) => {
        const cur = overlaysHostLazy.ensure();
        if (cur) {
          fn(cur);
          return;
        }
        withViewOverlays(
          (mod) => {
            const host = overlaysHostLazy.attachNow(mod);
            if (host) fn(host);
          },
          () => !contractDisposed
        );
      };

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
        withOverlaysHost((h) => h.ensureDeco());
      }

      const onLazyVoidHistoryKeyDown = (rawEv: Event) => {
        if (overlaysHostLazy.get()?.hasDeco()) return;
        if (rawEv.defaultPrevented || effectiveReadOnlyRef.current) return;
        const ev = rawEv as KeyboardEvent;
        if (!ev.metaKey && !ev.ctrlKey) return;
        const k = ev.key.toLowerCase();
        if ((k !== 'z' && k !== 'y') || rawEv.target === el) return;
        overlaysHostLazy.ensure()?.runVoidHistoryKeyDown(rawEv);
      };

      addListener(el, 'compositionstart', onDecoCompositionStart, true);
      addListener(el, 'beforeinput', onEmptyDocBeforeInput, true);
      addListener(el, 'paste', onEmptyDocPaste, true);
      addListener(el, 'keydown', onLazyVoidHistoryKeyDown);

      let cachedRuntimeDecoLeaf: DOMSpec['decorateTextLeaf'] | null | undefined;
      const getRuntimeDecorateTextLeaf = () => {
        if (cachedRuntimeDecoLeaf !== undefined) return cachedRuntimeDecoLeaf;
        const overlaysMod = getLoadedViewOverlaysMod();
        if (!overlaysMod) return null;
        cachedRuntimeDecoLeaf =
          overlaysMod.createPlateRuntimeDecorateTextLeaf(editor, root) ?? null;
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
          if (
            hasAnyDecoProp ||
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
          getLoadedViewOverlaysMod()?.createExternalRuntimeDecorationReader(
            editor,
            root
          )?.(leaf, path) ?? []
      );
      externalTextRuntime.setDecorations(
        compiledDecorationsRef.current.externalDecorationsByLeafPath
      );

      if (propsRef.current.decorations !== undefined) {
        onCleanup(registerViewDecorationMarker(editor));
      }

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
        Boolean(getLoadedCrossRootRuntimeModule()?.reviveEditorView(editor))
      ) {
        const editorRo = getEditorIsReadOnly(editor, ownDomHostPortRef.current);
        effectiveReadOnlyRef.current = Boolean(
          propsRef.current.readOnly ||
          ((editorRo || editor.read.view.isViewing()) &&
            !isPreviewOnlyRef.current)
        );
        bumpRender((v) => v + 1);
      }

      let mountScrollContainer: HTMLElement | null | undefined;
      if (isPagedVirtualized) {
        detachedPagedScrollerRef.current ??=
          el.ownerDocument.createElement('div');
        mountScrollContainer = detachedPagedScrollerRef.current;
      } else {
        mountScrollContainer = resolvedScrollContainer;
      }

      const hasLegacyOrOverlayState = () =>
        needsLegacyRenderersRef.current ||
        Boolean(propsRef.current.renderUnknownElement) ||
        Boolean(propsRef.current.renderVoid) ||
        hasLivePlaceholderUi() ||
        compiledDecorationsRef.current.hasAny;
      const getLivePredOpts = (
        includePlaceholder = true,
        wrapNode = cachedHasLiveNodeWrappers
      ) => ({
        decoratedBlockIndices:
          compiledDecorationsRef.current.decoratedBlockIndices,
        hasBaseElementSpec: Boolean(propsRef.current.domSpec?.element),
        hasDynamicDomSpec: hasDynamicDomSpecRegistryComponent(editor.kit),
        hasRenderElement: Boolean(propsRef.current.renderElement),
        hasRenderPlaceholder: includePlaceholder && hasLivePlaceholderUi(),
        hasRenderVoid: Boolean(propsRef.current.renderVoid),
        hasUnknownRenderer: Boolean(propsRef.current.renderUnknownElement),
        hasWrapNode: wrapNode,
        renderElement: propsRef.current.renderElement,
      });

      const isFastWidgetMode = () =>
        !hasLegacyOrOverlayState() && !propsRef.current.domSpec?.element;

      const livePreds = buildSharedWidgetHookPreds(
        editor,
        root,
        getLiveWidgetMap,
        () => getLivePredOpts(true, true),
        isFastWidgetMode
      );

      const isCleanStable = (
        prevHole: WidgetHoleInfo | undefined,
        nextHole: WidgetHoleInfo,
        liveMap = getLiveWidgetMap(),
        hasLegacyOrOverlay = hasLegacyOrOverlayState()
      ) =>
        Boolean(
          prevHole &&
          isCleanContentWidgetStable(
            prevHole,
            nextHole,
            liveMap,
            hasLegacyOrOverlay
          )
        );

      const mountedHandle = mountEditor(el, editor, {
        ...propsRef.current,
        adopt: true,
        decorations:
          typeof propsRef.current.decorations === 'function'
            ? propsRef.current.decorations
            : undefined,
        domSpec: liveDomSpec,
        foreignSurfaces,
        ...(isPagedVirtualized ? { overscan: 0, viewportHeightPx: 1 } : {}),
        placeholder: hasLivePlaceholderUi()
          ? undefined
          : propsRef.current.placeholder,
        readOnly: effectiveReadOnlyRef.current,
        root,
        scrollContainer: mountScrollContainer,
        virtualize: effectiveVirtualize,
        widgetHooks: {
          ...livePreds,
          hasWidgets: () =>
            getLiveWidgetMap().size > 0 ||
            Boolean(editor.kit.components?.size) ||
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
            if (hasLegacyOrOverlayState()) return false;
            const cfg = getLiveWidgetMap().get(nodeEl.type);
            return Boolean(
              cfg &&
              !isLazyWidget(cfg) &&
              !ADAPTED_REGISTRY_WIDGETS.has(cfg.component)
            );
          },
          onHoleUpdated: (hole) => {
            if (
              !dirtyStructural &&
              latestSyncedHolesRef.current.editor === editor &&
              isCleanStable(
                latestSyncedHolesRef.current.map.get(hole.key),
                hole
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
              !propsRef.current.renderUnknownElement &&
              !hasLivePlaceholderUi() &&
              !compiledDecorationsRef.current.hasAny;
            if (canCheckFast && dirtyUpdatedHoles.length === 0) {
              return;
            }
            const liveWidgetMap = getLiveWidgetMap();
            const hasLegacyOrOverlay = hasLegacyOrOverlayState();
            if (canCheckFast && dirtyUpdatedHoles.length > 0) {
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
                    isCleanStable(
                      liveMap.get(v.key),
                      v,
                      liveWidgetMap,
                      hasLegacyOrOverlay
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
                  isCleanStable(p, v, liveWidgetMap, hasLegacyOrOverlay))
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
        getLoadedViewOverlaysMod()?.restorePageGaps(el, gaps);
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

      const unmountedLazy = createLazyController(
        unmountedLoader.get,
        loadUnmountedBoundaryRuntimeModule,
        baseCtx.getContractDisposed,
        (mod) =>
          mod.attachUnmountedBoundaryController({
            ...baseCtx,
            getLiveWidgetMap,
            handle: mountedHandle,
            isPagedVirtualized,
            pagedWidgetPinsRef,
            paginationBridgeRef,
            propsRef,
            resolvedScrollContainer,
          })
      );
      unmountedCtrlGetter = unmountedLazy.get;

      if (shouldActivateUnmounted()) {
        unmountedLazy.ensure();
      }
      onCleanup(
        // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- React 19 ref callback runs onCleanup array on unmount
        hiddenBoundaryRegistry.subscribe(() => {
          if (!unmountedLazy.get() && hiddenBoundaryRegistry.entries.size > 0) {
            unmountedLazy.ensure();
          }
        })
      );
      let savedEditableSelection: Selection | null = null;
      const onRootFocusRecord = () => {
        if (!isOwnFocusedEditable(el)) return;
        recordFocusedRootEditable(editor, viewRootKey, el);
        const crossRootMod = getLoadedCrossRootRuntimeModule();
        if (crossRootMod && !pointerDownInEditableRef.current) {
          crossRootMod.handleMultiViewRootFocus({
            ...baseCtx,
            getSavedEditableSelection: () => savedEditableSelection,
            pointerDownInEditable: pointerDownInEditableRef.current,
            setSavedEditableSelection: (next) => {
              savedEditableSelection = next;
            },
          });
        } else if (!pointerDownInEditableRef.current) {
          const curSel = editor.read.selection();
          if (
            curSel?.kind === 'text' &&
            (curSel.root ?? 'main') === viewRootKey &&
            !hasDOMSelectionInEl(el)
          ) {
            mountedHandle.syncSelectionToDOM?.();
          }
        }
      };
      let lastPortalBtnTarget: EventTarget | null = null;
      let lastPortalBtnHit = false;
      const isWidgetPortalButton = (target: EventTarget | null): boolean => {
        if (target === lastPortalBtnTarget) return lastPortalBtnHit;
        lastPortalBtnTarget = target;
        let hit = false;
        if (target instanceof HTMLElement && target.tagName === 'BUTTON') {
          for (
            let cur: HTMLElement | null = target;
            cur && cur !== el;
            cur = cur.parentElement
          ) {
            if (cur.getAttribute('data-widget-content') === 'true') break;
            if (cur.getAttribute('data-widget-portal') === 'true') {
              hit = true;
              break;
            }
          }
        }
        lastPortalBtnHit = hit;
        return hit;
      };
      const onRootPointerDownRecord = (rawEv: Event) => {
        if (isWidgetPortalButton(rawEv.target)) return;
        const ev = rawEv as PointerEvent;
        const targetEl = getEventTargetElement(rawEv.target);
        if (
          !ev.shiftKey &&
          isEventOwnedByEditable(el, rawEv.target) &&
          !targetEl?.closest(
            'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
          ) &&
          !(targetEl && isInsideNonEditableDescendant(el, targetEl))
        ) {
          recordFocusedRootEditable(editor, viewRootKey, el);
        }
        onEditablePointerDownTrack(rawEv);
      };
      const onRootBlurSaveSelection = () => {
        const curSel = editor.read.selection();
        if (curSel && (curSel.root ?? 'main') === viewRootKey) {
          saveRootSelection(editor, viewRootKey, curSel);
          savedEditableSelection = curSel;
        }
      };
      MOUNTED_HANDLE_BY_EDITABLE.set(el, mountedHandle);
      const initiallyFocused = isOwnFocusedEditable(el);
      if (initiallyFocused) recordFocusedRootEditable(editor, viewRootKey, el);
      addListener(el, 'focus', onRootFocusRecord);
      addListener(el, 'pointerdown', onRootPointerDownRecord, true);
      addListener(el, 'blur', onRootBlurSaveSelection);
      activateLazyWidgetsAtSelection();
      externalTextRuntime.setHandle(mountedHandle);

      // Register nodeSelectionFocus + inactive-selection + root focus tracking + DOMHostPort external-text/nodeSelectionFocus bridges
      NODE_SELECTION_FOCUS_BY_EDITABLE.set(el, getNsf);
      let checkedKeepSelVisible = false;
      const checkKeepSelectionVisibleInDoc = () => {
        if (checkedKeepSelVisible) return;
        checkedKeepSelVisible = true;
        if (
          el.ownerDocument.querySelector?.(
            '[data-editor-keep-selection-visible]'
          )
        ) {
          withOverlaysHost((h) => h.ensureInactive());
        }
      };
      if (initiallyFocused) checkKeepSelectionVisibleInDoc();

      const appliedNativeNodeSelectionEls = new Set<HTMLElement>();
      const clearNativeNodeEl = (nodeEl: HTMLElement) => {
        if (!nodeEl.hasAttribute('data-editor-widget')) {
          clearAttrs(nodeEl, [
            'data-editor-selected',
            'data-editor-selection-mode',
          ]);
        }
      };
      const syncNativeNodeSelectionAttrs = (forceClear = false) => {
        const sel = forceClear ? null : editor.read.selection();
        if (sel?.kind !== 'node' && appliedNativeNodeSelectionEls.size === 0) {
          return;
        }
        const nextSelected = new Set<HTMLElement>();
        if (sel?.kind === 'node' && (sel.root ?? 'main') === viewRootKey) {
          for (const selPath of sel.paths) {
            const candNode = editor.read.node(selPath, root);
            if (!candNode || !isElementNode(candNode)) continue;
            const candKey = editor.read.key(candNode, root);
            const domNode =
              (selPath.length === 1
                ? mountedHandle.getBlockElement(selPath[0])
                : null) ??
              (editor.api?.dom?.resolveDOMNode?.(selPath) as
                | HTMLElement
                | null
                | undefined) ??
              (candKey != null
                ? el.querySelector<HTMLElement>(
                    `[data-editor-node-key="${String(candKey)}"]`
                  )
                : null);
            if (
              domNode instanceof HTMLElement &&
              domNode.isConnected &&
              el.contains(domNode) &&
              !domNode.hasAttribute('data-editor-widget')
            ) {
              nextSelected.add(domNode);
              syncAttrs(domNode, [
                ['data-editor-selected', 'true'],
                ['data-editor-selection-mode', 'node'],
              ]);
            }
          }
        }
        for (const prevEl of appliedNativeNodeSelectionEls) {
          if (!nextSelected.has(prevEl)) {
            clearNativeNodeEl(prevEl);
            appliedNativeNodeSelectionEls.delete(prevEl);
          }
        }
        for (const nextEl of nextSelected) {
          appliedNativeNodeSelectionEls.add(nextEl);
        }
      };
      const syncNativeInjectNodeProps = (syncKeyed = false) => {
        syncNativeNodeSelectionAttrs();
        if (!editor.kit.injects?.length) {
          overlaysHostLazy.get()?.restoreNativeInject();
          return;
        }
        withOverlaysHost((h) => h.syncNativeInject(syncKeyed));
      };

      const onOwnFocusIn = (rawEv: Event) => {
        if (!isTargetWithinThisEditable(rawEv.target)) return;
        checkKeepSelectionVisibleInDoc();
        const focusEl = getEventTargetElement(rawEv.target);
        if (
          isTargetInEl(getNsf(), focusEl) ||
          !focusEl ||
          !isNonEditableOrEmbeddedControl(focusEl)
        ) {
          const curHost = overlaysHostLazy.get();
          if (curHost) curHost.setInactiveVisible(false);
          else inactiveSelectionStore.setVisible(false);
          hostState.hadOwnFocus = true;
          recordFocusedRootEditable(editor, viewRootKey, el);
        }
        notifyRootFocusListeners(editor);
        syncNativeInjectNodeProps();
      };
      const onOwnFocusOut = (rawEv: Event) => {
        const ev = rawEv as FocusEvent;
        if (!isTargetWithinThisEditable(ev.target)) return;
        if (!isTargetWithinThisEditable(ev.relatedTarget)) {
          if (!(ev.target instanceof Node) || ev.target.isConnected) {
            hostState.hadOwnFocus = false;
          }
          const curHost = overlaysHostLazy.get();
          if (curHost) curHost.resolveInactiveBlur(ev.relatedTarget);
          else if (keepsSelectionVisibleTarget(ev.relatedTarget)) {
            inactiveSelectionStore.setVisible(true);
            withOverlaysHost((h) => h.resolveInactiveBlur(ev.relatedTarget));
          }
        }
        notifyRootFocusListeners(editor);
        syncNativeInjectNodeProps();
      };
      const ensureNodeSelectionFocusAttached = () => {
        if (propsRef.current.nodeSelectionFocus) {
          withOverlaysHost((h) => h.ensureNodeSelFocus());
        }
      };
      let docPointerUpAttached = false;
      const setDocPointerUpTrack = (on: boolean) => {
        if (docPointerUpAttached === on) return;
        docPointerUpAttached = on;
        const fn = on ? 'addEventListener' : 'removeEventListener';
        el.ownerDocument[fn]('pointerup', onDocPointerUpTrack, true);
        el.ownerDocument[fn]('pointercancel', onDocPointerUpTrack, true);
        el.ownerDocument[fn]('mouseup', onDocPointerUpTrack, true);
      };
      const onDocPointerUpTrack = () => {
        pointerDownInEditableRef.current = false;
        setDocPointerUpTrack(false);
      };
      const onEditablePointerDownTrack = (rawEv: Event) => {
        if (isWidgetPortalButton(rawEv.target)) return;
        if (isTargetWithinThisEditable(rawEv.target)) {
          pointerDownInEditableRef.current = true;
          setDocPointerUpTrack(true);
        }
      };
      addListener(el, 'mousedown', onEditablePointerDownTrack, true);
      onCleanup(() => setDocPointerUpTrack(false));
      addListener(el, 'focusin', onOwnFocusIn);
      addListener(el, 'focusout', onOwnFocusOut);
      syncNativeInjectNodeProps(true);
      syncNativeInjectNodePropsRef.current = syncNativeInjectNodeProps;
      ensureNodeSelectionFocusAttached();

      const domPortObj = editor.getPort(DOMHostPort) as
        | {
            blur?: () => void;
            editable?: () => HTMLElement | null;
            findEventRange?: (event: unknown) => unknown;
            focus?: (opts?: {
              readonly preventScroll?: boolean;
              readonly root?: string;
            }) => boolean;
            isFocused?: () => boolean;
            redrawBlocks?: (keys?: ReadonlyArray<string | number>) => void;
            resolveEventRange?: (event: unknown) => unknown;
            reveal?: (target: unknown, options?: unknown) => boolean;
            root?: () => HTMLElement | null;
            scrollIntoView?: (
              target?: unknown,
              opts?: {
                readonly scrollMargin?: { readonly top?: number };
              }
            ) => () => void;
          }
        | undefined;
      const ownsDomPort = Boolean(
        domPortObj &&
        (domPortObj.root?.() === el || domPortObj.editable?.() === el)
      );
      if (ownsDomPort && domPortObj) {
        ownDomHostPortRef.current = domPortObj;
      }
      const origPortMethods: Array<
        [keyof NonNullable<typeof domPortObj>, unknown]
      > = [];
      const patchPort = <K extends keyof NonNullable<typeof domPortObj>>(
        key: K,
        wrap: (
          orig: NonNullable<NonNullable<typeof domPortObj>[K]>
        ) => NonNullable<typeof domPortObj>[K]
      ) => {
        if (!domPortObj || !ownsDomPort) return;
        const orig = domPortObj[key];
        if (!orig) return;
        origPortMethods.push([key, orig]);
        domPortObj[key] = wrap(orig);
      };
      hostState.origPortReveal = domPortObj?.reveal;
      hostState.origPortScrollIntoView = domPortObj?.scrollIntoView;
      let cleanupCrossRootDomPortBridges: (() => void) | null = null;
      const viewportGetter = () => propsRef.current.viewport;
      const modelEditorForViewport = unwrapModelEditorForRootFocus(editor);
      const viewportOwners = getEditorViewOwners(
        editor,
        modelEditorForViewport
      );
      for (const owner of viewportOwners) {
        let viewportMapForOwner = MOUNTED_ROOT_VIEWPORTS.get(owner);
        if (!viewportMapForOwner) {
          viewportMapForOwner = new Map();
          MOUNTED_ROOT_VIEWPORTS.set(owner, viewportMapForOwner);
        }
        viewportMapForOwner.set(viewRootKey, viewportGetter);
      }
      const attachCrossRootDomPortBridgesIfReady = () => {
        const crossRootMod = getLoadedCrossRootRuntimeModule();
        if (
          contractDisposed ||
          cleanupCrossRootDomPortBridges ||
          !crossRootMod
        ) {
          return;
        }
        cleanupCrossRootDomPortBridges =
          crossRootMod.setupCrossRootDomPortBridges({
            ...baseCtx,
            handle: mountedHandle,
          });
      };
      attachCrossRootDomPortBridgesRef = attachCrossRootDomPortBridgesIfReady;
      if (crossRootLazy.get()) attachCrossRootDomPortBridgesIfReady();
      const isSubView =
        Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor) &&
        !isNestedContentRoot;
      if (domPortObj && ownsDomPort) {
        patchPort('focus', (origPortFocus) => (focusOpts) => {
          if (isSubView) return origPortFocus(focusOpts);
          const reqRoot =
            focusOpts && typeof focusOpts.root === 'string'
              ? focusOpts.root
              : undefined;
          const curSel = editor.read.selection();
          const selRootKey = curSel ? (curSel.root ?? 'main') : null;
          const needsMultiRootFocus = Boolean(
            propsRef.current.nodeSelectionFocus ||
            (reqRoot && reqRoot !== viewRootKey) ||
            (selRootKey && selRootKey !== viewRootKey) ||
            curSel?.kind === 'node' ||
            el.getAttribute('data-editor-root-structure') === 'set' ||
            getMountedRootKeys(editor).size > 1
          );
          const crossRootMod = getLoadedCrossRootRuntimeModule();
          if (needsMultiRootFocus && crossRootMod) {
            return crossRootMod.focusMultiRootOrNode({
              ...baseCtx,
              activateLazyWidgetsAtSelection,
              domPortObj,
              focusOpts,
              isSubView,
              nodeSelectionFocus: propsRef.current.nodeSelectionFocus,
              origPortFocus,
            });
          }
          activateLazyWidgetsAtSelection();
          const focused = origPortFocus(focusOpts);
          if (el.isConnected) {
            recordFocusedRootEditable(editor, viewRootKey, el);
            notifyRootFocusListeners(editor);
          }
          return focused;
        });
        patchPort('blur', (origPortBlur) => () => {
          const active = el.ownerDocument.activeElement;
          const nsf = getNsf();
          if (isTargetInEl(nsf, active)) {
            if (active instanceof HTMLElement) active.blur();
            else nsf?.blur();
            notifyRootFocusListeners(editor);
            return;
          }
          origPortBlur();
        });
        patchPort('isFocused', (origPortIsFocused) => () => {
          if (isSubView) return origPortIsFocused();
          const active = el.ownerDocument.activeElement;
          if (
            active &&
            active !== el &&
            el.contains(active) &&
            isInsideNonEditableDescendant(el, active) &&
            !isTargetInEl(getNsf(), active)
          ) {
            return false;
          }
          return origPortIsFocused() || isAnyMountedRootEditableFocused(editor);
        });
        const runRevealOverlay = <R,>(
          fnKey: 'runExtendedReveal' | 'runExtendedScrollIntoView',
          orig: (target?: unknown, opts?: any) => R,
          target: unknown,
          opts: any
        ): R => {
          const needs = Boolean(
            externalTextRuntime.getReal() ||
            hiddenBoundaryRegistry.entries.size > 0 ||
            propsRef.current.viewport ||
            isPagedVirtualizedRef.current ||
            (normViewRoot === undefined &&
              target &&
              typeof target === 'object' &&
              typeof (target as { readonly root?: unknown }).root ===
                'string' &&
              (target as { readonly root?: string }).root !== 'main')
          );
          if (needs) {
            const host = overlaysHostLazy.ensure();
            if (host) return host.runReveal(fnKey, target, opts) as R;
            withOverlaysHost((h) => {
              h.runReveal(fnKey, target, opts);
            });
          }
          return orig(target, opts);
        };
        patchPort(
          'reveal',
          (orig) => (target, scrollOpts) =>
            runRevealOverlay('runExtendedReveal', orig, target, scrollOpts)
        );
        patchPort(
          'scrollIntoView',
          (orig) => (target, opts) =>
            runRevealOverlay('runExtendedScrollIntoView', orig, target, opts)
        );
        patchPort('redrawBlocks', (orig) => (keys) => {
          orig(keys);
          withOverlaysHost((h) => h.redrawBlocks(keys));
        });
      }

      const readExternalTextMetrics = () =>
        externalTextRuntime.getReal()?.metrics() ?? {
          activeEntries: 0,
          callbackFailures: 0,
          canonicalCodeUnits: 0,
          decorationUpdates: 0,
          destroyedViews: 0,
          mountCount: 0,
          mountedViews: 0,
          patches: 0,
          resets: 0,
          staleWrites: 0,
          viewCount: 0,
          visitedEntries: 0,
        };
      const extMetricsSym = Symbol.for('platejs.vnext.getExternalTextMetrics');
      const elMetricsHost = el as unknown as Record<symbol, unknown>;
      const prevElExtMetrics = elMetricsHost[extMetricsSym];
      elMetricsHost[extMetricsSym] = readExternalTextMetrics;
      const browserHandleObj = (
        el as unknown as Record<string, Record<string, unknown> | undefined>
      )[BROWSER_HANDLE_KEY];
      const prevGetExternalTextMetrics =
        browserHandleObj?.getExternalTextMetrics;
      if (browserHandleObj && typeof browserHandleObj === 'object') {
        browserHandleObj.getExternalTextMetrics = readExternalTextMetrics;
      }
      onCleanup(
        editor.subscribeCommit((commit) => {
          externalTextRuntime.getReal()?.commit(commit);
          if (inactiveSelectionStore.getSnapshot()) {
            getLoadedViewOverlaysMod()?.syncInactiveSelectionDomAttrs(el);
          }
          const commitOrigin = commit.meta?.origin ?? '';
          const isHistoryCommit =
            commitOrigin === 'history:undo' || commitOrigin === 'history:redo';
          const selNow = editor.read.selection();
          const isOwnSel = Boolean(
            selNow && (selNow.root ?? 'main') === viewRootKey
          );
          if (commit.selectionChanged && selNow?.kind === 'node' && isOwnSel) {
            ensureNodeSelectionFocusAttached();
            const nsf = getNsf();
            if (
              nsf?.isConnected &&
              isOwnEditableActive(el, el.ownerDocument.activeElement)
            ) {
              nsf.focus({ preventScroll: true });
              try {
                clearDOMSelection(el.ownerDocument.getSelection());
              } catch {
                // ignore selection clear errors
              }
            }
          }

          const runCrossRootCommit = (
            ctrl: import('./cross-root-runtime').CrossRootController
          ) =>
            ctrl.handleCrossRootCommit(
              commit,
              selNow,
              () => savedEditableSelection,
              (next) => {
                savedEditableSelection = next;
              }
            );
          const curCrossRoot = crossRootLazy.get();
          if (curCrossRoot) {
            runCrossRootCommit(curCrossRoot);
          } else if (
            commit.steps.some((step) => step.kind === 'rootOp') ||
            Boolean(selNow && !isOwnSel) ||
            (commit.sessionSwapped && shouldActivateCrossRoot())
          ) {
            const activeCrossRoot = crossRootLazy.ensure();
            if (activeCrossRoot) runCrossRootCommit(activeCrossRoot);
            else {
              void loadCrossRootRuntimeModule().then((mod) => {
                const attached = crossRootLazy.attachNow(mod);
                if (attached) runCrossRootCommit(attached);
              });
            }
          } else {
            if (
              (commit.selectionChanged || commit.docChanged) &&
              isOwnSel &&
              selNow
            ) {
              saveRootSelection(editor, viewRootKey, selNow);
            }
            if (isOwnFocusedEditable(el)) {
              if (isOwnSel && selNow) savedEditableSelection = selNow;
            } else if (
              commit.docChanged &&
              commit.steps.length > 0 &&
              savedEditableSelection?.kind === 'text'
            ) {
              let rebased: Selection | null = savedEditableSelection;
              for (const step of commit.steps) {
                if (!rebased) break;
                rebased = mapSelection(rebased, step);
              }
              if (rebased?.kind === 'text') savedEditableSelection = rebased;
            }
          }
          if (isHistoryCommit && !effectiveReadOnlyRef.current && isOwnSel) {
            const curActive = el.ownerDocument.activeElement;
            if (
              (hostState.hadOwnFocus &&
                (curActive === el.ownerDocument.body ||
                  curActive === el.ownerDocument.documentElement)) ||
              isFocusedSpacerIn(el, curActive)
            ) {
              el.focus({ preventScroll: true });
            }
          }
          if (commit.sessionSwapped) {
            clearObservedContainers();
            clearedPendingRef.current.clear();
            unmountedLazy.get()?.resetOmittedChildren();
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
          if (decorationSourcesRef.current.length > 0 && docOrSwap) {
            if (isComposingRef.current) {
              pendingDecoRefreshRef.current = true;
            } else {
              const overlaysMod = getLoadedViewOverlaysMod();
              if (
                !overlaysMod ||
                overlaysMod.shouldRefreshDecorationsOnCommit(
                  editor,
                  root,
                  decorationSourcesRef.current,
                  compiledDecorationsRef.current
                )
              ) {
                bumpDecoVersion((v) => v + 1);
              }
            }
          }
          if (commit.selectionChanged || docOrSwap || commit.kitChanged) {
            activateLazyWidgetsAtSelection();
            syncNativeInjectNodeProps(Boolean(docOrSwap || commit.kitChanged));
            const curUnmounted = unmountedLazy.get();
            if (curUnmounted) curUnmounted.handleCommit(commit);
            else if (shouldActivateUnmounted()) unmountedLazy.ensure();
          }
        })
      );

      const wrapDescs = [
        ...collectNodeWrapperDescriptors(editor, 'wrapNode'),
        ...collectNodeWrapperDescriptors(editor, 'wrapNodeChildren'),
      ];
      if (wrapDescs.length > 0) {
        let isWrapFlushing = false;
        const scheduleWrapFlush = () => {
          if (isWrapFlushing || handleRef.current !== mountedHandle) return;
          if (isComposingRef.current) {
            pendingPlaceholderFlush = true;
            return;
          }
          isWrapFlushing = true;
          try {
            mountedHandle.flush();
            syncNativeInjectNodePropsRef.current?.(true);
          } finally {
            isWrapFlushing = false;
          }
        };
        const seenWrapKeys = new Set<string>();
        for (const desc of wrapDescs) {
          if (seenWrapKeys.has(desc.pluginKey)) continue;
          seenWrapKeys.add(desc.pluginKey);
          const entry = editor.kit.pluginsByKey.get(desc.pluginKey);
          if (!entry) continue;
          onCleanup(
            editor.use(entry.handle).state.subscribe(scheduleWrapFlush)
          );
          const vs = editor.plugin(entry.handle).viewStore;
          if (typeof vs?.subscribe === 'function') {
            onCleanup(vs.subscribe(scheduleWrapFlush));
          }
        }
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
        withOverlaysHost((h) =>
          h.applyExternalDrop({
            clientX: ev.clientX,
            clientY: ev.clientY,
            dataTransfer: dt,
            html,
            text,
          })
        );
      };

      const stopChildRootBubble = (rawEv: Event) => {
        if (normViewRoot !== undefined) {
          rawEv.stopPropagation();
        }
      };

      addListener(el, 'drop', onExternalDrop);
      if (normViewRoot !== undefined) {
        for (const evType of ['paste', 'drop', 'beforeinput'] as const) {
          addListener(el, evType, stopChildRootBubble);
        }
      }

      handleRef.current = mountedHandle;
      propsRef.current.onMounted?.(mountedHandle);

      return () => {
        preservedPageGapsRef.current =
          getLoadedViewOverlaysMod()?.snapshotPageGaps(el) ?? null;
        contractDisposed = true;
        for (const fn of cleanups) fn();
        crossRootLazy.dispose((c) => c.cleanup());
        unmountedLazy.dispose((c) => c.cleanup());
        overlaysHostLazy.dispose((c) => c.cleanup());
        pointerDownInEditableRef.current = false;
        for (const owner of viewportOwners) {
          if (
            MOUNTED_ROOT_VIEWPORTS.get(owner)?.get(viewRootKey) ===
            viewportGetter
          ) {
            MOUNTED_ROOT_VIEWPORTS.get(owner)?.delete(viewRootKey);
          }
        }
        cleanupCrossRootDomPortBridges?.();
        cleanupCrossRootDomPortBridges = null;
        if (ownDomHostPortRef.current === domPortObj) {
          ownDomHostPortRef.current = null;
        }
        if (domPortObj && ownsDomPort) {
          for (const [key, orig] of origPortMethods) {
            (domPortObj as Record<string, unknown>)[key] = orig;
          }
        }
        notifyRootFocusListeners(editor);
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
        if (prevElExtMetrics === undefined) {
          delete elMetricsHost[extMetricsSym];
        } else {
          elMetricsHost[extMetricsSym] = prevElExtMetrics;
        }
        if (browserHandleObj && typeof browserHandleObj === 'object') {
          browserHandleObj.getExternalTextMetrics = prevGetExternalTextMetrics;
        }
        syncNativeInjectNodePropsRef.current = null;
        syncNativeNodeSelectionAttrs(true);
        const lastByRoot = LAST_FOCUSED_EDITABLE_BY_ROOT.get(
          modelEditorForViewport
        );
        if (lastByRoot?.get(viewRootKey) === el) {
          lastByRoot.delete(viewRootKey);
          if (lastByRoot.size === 0) {
            LAST_FOCUSED_EDITABLE_BY_ROOT.delete(modelEditorForViewport);
          }
        }
        mountedHandle.destroy();
        if (
          !preserveForActivity &&
          getLastFocusedModelEditor() === modelEditorForViewport &&
          getMountedViewsForEditor(modelEditorForViewport).length === 0
        ) {
          setLastFocusedModelEditor(null);
        }
        pagedWidgetPinsRef.current.clear();
        clearAttrs(el, [
          'data-editor-virtualized',
          'data-editor-paged-virtualized',
          'data-editor-viewport-selection',
          'data-editor-portals-pending',
          'data-editor-portals-ready',
        ]);
        if (!preserveForActivity) {
          latestSyncedHolesRef.current = { editor, map: new Map() };
          setPortalState((prev) =>
            mountGenRef.current === mountGen
              ? {
                  activatedLru: EMPTY_ACTIVATED,
                  editor,
                  map: EMPTY_HOLES,
                  redrawAllGen: 0,
                  redrawKeyGens: EMPTY_REDRAW_KEY_GENS,
                }
              : prev
          );
        }
      };
    },
    [
      activateLazyKey,
      createLazyObserver,
      editor,
      effectiveVirtualize,
      externalTextRuntime,
      getCurrentHoles,
      hasCustomLeafRenderer,
      hasStaticRegistryComponent,
      hasStaticRenderElement,
      hiddenBoundaryRegistry,
      inactiveSelectionStore,
      isNestedContentRoot,
      isPagedVirtualized,
      portalHoleStore,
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
  }, [createLazyObserver, scrollContainer]);

  // Sync reactive props synchronously before paint (covers simultaneous editor/root + prop changes too)
  const lastUpdatedHandleRef = useRef<MountedEditorHandle | null>(null);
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
    });
    syncNativeInjectNodePropsRef.current?.(true);
  }, [
    attributes,
    className,
    editor,
    effectiveReadOnly,
    effectiveVirtualize,
    hasRenderPlaceholder,
    highlightDecorations,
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
  }, [widgets]);

  const isClientMount = useSyncExternalStore(
    NOOP_SUBSCRIBE,
    RETURN_TRUE,
    RETURN_FALSE
  );
  const activeHoles = (() => {
    if (portalState.editor === editor && portalState.map.size > 0) {
      return portalState.map;
    }
    if (
      isClientMount &&
      typeof document !== 'undefined' &&
      typeof renderElement === 'function' &&
      !effectiveVirtualize &&
      !domSpec?.element
    ) {
      if (
        preRenderedHolesRef.current.editor !== editor ||
        preRenderedHolesRef.current.root !== root
      ) {
        const map = buildPreRenderedLegacyHoles(editor, root, renderElement);
        if (map) preRenderedHolesRef.current = { editor, holes: map, root };
      }
      if (
        preRenderedHolesRef.current.editor === editor &&
        preRenderedHolesRef.current.root === root &&
        preRenderedHolesRef.current.holes.size > 0
      ) {
        return preRenderedHolesRef.current.holes;
      }
    }
    return portalState.editor === editor ? portalState.map : EMPTY_HOLES;
  })();
  const isUsingPreRenderedHoles =
    !(portalState.editor === editor && portalState.map.size > 0) &&
    activeHoles.size > 0;
  const firstRootBlock =
    hasRenderPlaceholder || Boolean(placeholder)
      ? editor.read.children(root)[0]
      : undefined;
  const firstRootBlockKey = firstRootBlock
    ? editor.read.key(firstRootBlock, root)
    : null;
  const resolvedRenderPlaceholder =
    effectiveRenderPlaceholder ??
    (placeholder ? defaultRenderPlaceholder : undefined);
  const showCustomPlaceholder = Boolean(
    placeholder && isEmptyForPlaceholder && !isComposingPlaceholder
  );
  const portals: React.ReactElement[] = [];
  const fastEagerContainers: HTMLElement[] = [];
  let portalSlotContainers: Set<HTMLElement> | null = null;
  let placeholderMountedInHole = false;
  const hasTableWidget = widgetMap.has('table') || Boolean(renderElement);
  const hasUnknownWidget = unknownElementWidget !== null;
  const hasVoidWidget = voidWidget !== null;
  const hasAnyDecorations = compiledDecorations.hasAny;
  const hasPlaceholderCheck = hasRenderPlaceholder || Boolean(placeholder);
  const hasKeyRedraws = portalState.redrawKeyGens.size > 0;
  for (const [key, hole] of activeHoles) {
    if (hasTableWidget && shouldSkipTableInlineChildHole(editor, hole, root)) {
      continue;
    }
    const { cfg, isUnknown, isVoidNode } = classifyHoleWidget(
      editor,
      hole,
      widgetMap,
      hasUnknownWidget,
      hasVoidWidget
    );
    const rawFallbackComp =
      !isUnknown && !isVoidNode && !cfg
        ? activeKit.components?.get(hole.node.type)
        : undefined;
    const WidgetComponent = isUnknown
      ? unknownElementWidget
      : isVoidNode
        ? voidWidget
        : (cfg?.component ??
          (isValidReactComponent(rawFallbackComp)
            ? adaptRegistryComponent(rawFallbackComp)
            : fallbackRenderElementWidget) ??
          DefaultPromotedWidget);
    if (!WidgetComponent) continue;
    const lazyWidget = isLazyWidget(cfg);
    if (lazyWidget && !portalState.activatedLru.has(key)) continue;
    let blockDeco: BlockDecorationBundle | undefined;
    let blockIndex: number | undefined;
    if (hasAnyDecorations) {
      const holePath = resolveNodePath(editor, hole.node, key, root);
      if (holePath && holePath.length === 1) {
        blockIndex = holePath[0];
        blockDeco = compiledDecorations.blockBundles.get(holePath[0]);
      }
    }
    const isPlaceholderHost = Boolean(
      hasPlaceholderCheck &&
      firstRootBlock &&
      ((firstRootBlockKey !== null && key === firstRootBlockKey) ||
        hole.node === firstRootBlock)
    );
    if (isPlaceholderHost && resolvedRenderPlaceholder) {
      placeholderMountedInHole = true;
    }
    const placeholderConfig: PlaceholderSlotConfig | undefined =
      isPlaceholderHost && resolvedRenderPlaceholder
        ? {
            disableDefaultStyles,
            placeholder,
            renderPlaceholder: resolvedRenderPlaceholder,
            showPlaceholder: showCustomPlaceholder,
          }
        : undefined;
    const redrawGen =
      portalState.redrawAllGen +
      (hasKeyRedraws ? (portalState.redrawKeyGens.get(String(key)) ?? 0) : 0);
    const isLegacyWidget =
      needsLegacyRenderers || ADAPTED_REGISTRY_WIDGETS.has(WidgetComponent);
    const slotKey = `${String(key)}:${getPortalContainerId(hole.container)}`;
    if (
      !isLegacyWidget &&
      !lazyWidget &&
      blockDeco === undefined &&
      placeholderConfig === undefined &&
      !isLazyReactComponent(WidgetComponent)
    ) {
      fastEagerContainers.push(hole.container);
      portals.push(
        createElement(FastPortalSlot, {
          editor,
          hole,
          key: slotKey,
          redrawGen,
          slotKey,
          WidgetComponent,
        })
      );
      continue;
    }
    if (!portalSlotContainers) portalSlotContainers = new Set();
    portalSlotContainers.add(hole.container);
    portals.push(
      createElement(PortalSlot, {
        blockDeco,
        blockIndex,
        editor,
        hole,
        holeStore: portalHoleStore,
        isLegacyWidget,
        isPreRendered: isUsingPreRenderedHoles,
        key: slotKey,
        kit: activeKit,
        mountedPortalContainers: mountedPortalContainersRef.current,
        onPortalMountChange,
        placeholderConfig,
        readOnly: effectiveReadOnly,
        redrawGen,
        WidgetComponent,
      })
    );
  }

  useLayoutEffect(() => {
    const mountedContainers = mountedPortalContainersRef.current;
    const prevCommitted = committedFastEagerContainersRef.current;
    const pending = pendingPortalContainersRef.current;
    if (fastEagerContainers.length > 0 || prevCommitted.size > 0) {
      const nextCommitted = new Set<HTMLElement>();
      for (const container of fastEagerContainers) {
        nextCommitted.add(container);
        mountedContainers.add(container);
        pending.delete(container);
      }
      if (prevCommitted.size > 0) {
        for (const oldContainer of prevCommitted) {
          if (
            !nextCommitted.has(oldContainer) &&
            !portalSlotContainers?.has(oldContainer)
          ) {
            mountedContainers.delete(oldContainer);
          }
        }
      }
      committedFastEagerContainersRef.current = nextCommitted;
    }
    const el = mountedEditable ?? internalEditableRef.current;
    if (!el) return;
    if (
      pending.size === 0 &&
      el.getAttribute('data-editor-portals-ready') === 'true' &&
      lastReadySyncedRef.current.editor === editor &&
      lastReadySyncedRef.current.map === portalState.map &&
      lastReadySyncedRef.current.widgetMap === widgetMap
    ) {
      return;
    }
    lastReadySyncedRef.current = {
      editor,
      map: portalState.map,
      widgetMap,
    };
    if (
      pending.size === 0 &&
      portalState.editor === editor &&
      fastEagerContainers.length === portalState.map.size
    ) {
      setPortalsReadyState(el, true);
      return;
    }
    syncPortalReadyAttr(el, getCurrentHoles(), widgetMap);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- fastEagerContainers and portalSlotContainers are freshly built each render from portalState, widgetMap, compiledDecorations, and showCustomPlaceholder, which are already in deps.
  }, [
    compiledDecorations,
    editor,
    getCurrentHoles,
    mountedEditable,
    portalState,
    showCustomPlaceholder,
    syncPortalReadyAttr,
    widgetMap,
  ]);

  useLayoutEffect(
    () => () => {
      const mountedContainers = mountedPortalContainersRef.current;
      for (const c of committedFastEagerContainersRef.current) {
        mountedContainers.delete(c);
      }
      committedFastEagerContainersRef.current.clear();
    },
    []
  );
  if (
    showCustomPlaceholder &&
    !placeholderMountedInHole &&
    mountedEditable &&
    placeholder
  ) {
    portals.push(
      createElement(LazyViewOverlay, {
        componentKey: 'NativeBlockPlaceholderPortal',
        key: '__native-block-placeholder__',
        overlayProps: {
          disableDefaultStyles,
          editable: mountedEditable,
          placeholder,
          renderPlaceholder:
            resolvedRenderPlaceholder ?? defaultRenderPlaceholder,
        },
      })
    );
  }

  const {
    afterEditableSlots,
    beforeEditableSlots,
    caretSlots,
    wrapContentComponents,
  } = useMemo(() => {
    void activeKit;
    void renderTick;
    if (isNestedContentRoot) {
      return {
        afterEditableSlots: [] as React.ReactElement[],
        beforeEditableSlots: [] as React.ReactElement[],
        caretSlots: [] as React.ReactElement[],
        wrapContentComponents: [] as ReadonlyArray<
          Readonly<{
            readonly component: React.ComponentType<any>;
            readonly key: string;
          }>
        >,
      };
    }
    const renderSlots = (slotName: string) =>
      collectPluginSlotComponents(editor, slotName).map(
        ({ component: Comp, key }) =>
          createElement(
            WidgetErrorBoundary,
            { key },
            createElement(SlotComponentHost, {
              Comp,
              editableRef: internalEditableRef,
              editor,
              key: `${key}:${getSlotComponentId(Comp)}`,
            })
          )
      );

    return {
      afterEditableSlots: renderSlots('afterEditable'),
      beforeEditableSlots: renderSlots('beforeEditable'),
      caretSlots: renderSlots('caret'),
      wrapContentComponents: collectPluginSlotComponents(
        editor,
        'wrapContent',
        true
      ),
    };
  }, [activeKit, editor, isNestedContentRoot, renderTick]);

  const mergedStyle: React.CSSProperties | undefined =
    effectiveVirtualize &&
    !scrollContainer &&
    wrapContentComponents.length === 0
      ? {
          maxHeight: `${viewportHeightPx ?? 600}px`,
          overflowY: 'auto',
          position: 'relative',
          ...style,
        }
      : style;

  const mergedClassName = className
    ? className.split(/\s+/).includes('editor-editor')
      ? className
      : `editor-editor ${className}`
    : 'editor-editor';

  const resolvedTabIndex =
    typeof tabIndex === 'number'
      ? tabIndex
      : attributes?.tabIndex !== undefined
        ? Number(attributes.tabIndex)
        : undefined;
  const isEditorFocused = Boolean(
    editor.api?.dom?.isFocused?.() ||
    (nodeSelectionFocus &&
      (() => {
        const nsf = resolveNodeSelectionFocusElement(nodeSelectionFocus);
        return isTargetInEl(nsf, nsf?.ownerDocument?.activeElement);
      })())
  );

  useLayoutEffect(() => {
    const el = mountedEditable ?? internalEditableRef.current;
    if (!el || effectiveReadOnly || !isEditorFocused) return;
    const active = el.ownerDocument.activeElement;
    if (isFocusedSpacerIn(el, active)) {
      active.removeAttribute('contenteditable');
      el.focus({ preventScroll: true });
    }
  }, [effectiveReadOnly, isEditorFocused, mountedEditable]);

  let editableNode: React.ReactElement = React.createElement('div', {
    ...attributes,
    'aria-multiline':
      attributes && 'aria-multiline' in attributes
        ? attributes['aria-multiline']
        : 'true',
    'aria-readonly': effectiveReadOnly ? 'true' : undefined,
    className: mergedClassName,
    contentEditable: effectiveReadOnly ? 'false' : 'true',
    // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] Renders sanitized editable initial HTML from platejs/core for zero-blank-frame SSR adoption; React never reconciles inner contenteditable fibers.
    dangerouslySetInnerHTML: frozenMarkup.markup,
    'data-editor': 'true',
    'data-editor-focused': isEditorFocused ? 'true' : 'false',
    'data-editor-paged-virtualized': isPagedVirtualized ? 'true' : undefined,
    'data-editor-root': root ?? 'main',
    'data-editor-virtualized':
      effectiveVirtualize && !isPagedVirtualized ? 'true' : undefined,
    'data-placeholder': hasRenderPlaceholder ? undefined : placeholder,
    onBlur,
    onDragLeave,
    onDragOver,
    onDrop,
    onFocus,
    onKeyDown,
    ref: editableRefCallback,
    role: attributes?.role ?? 'textbox',
    spellCheck,
    style: mergedStyle,
    suppressHydrationWarning: true,
    ...(resolvedTabIndex !== undefined && Number.isFinite(resolvedTabIndex)
      ? { tabIndex: resolvedTabIndex }
      : {}),
  });

  editableNode = React.createElement(
    Fragment,
    null,
    editableNode,
    !isNestedContentRoot && normRootForBridge === undefined
      ? React.createElement(PaginationBridgeSync, {
          onBridgeChange: handlePaginationBridgeChange,
        })
      : null
  );

  for (const { component: Wrapper, key } of wrapContentComponents) {
    editableNode = React.createElement(Wrapper, { key }, editableNode);
  }

  const rendererContextValue = useMemo(
    () => ({
      renderElement,
      renderLeaf,
      renderPlaceholder,
      renderText,
      renderUnknownElement,
      renderVoid,
      root,
      widgets,
    }),
    [
      renderElement,
      renderLeaf,
      renderPlaceholder,
      renderText,
      renderUnknownElement,
      renderVoid,
      root,
      widgets,
    ]
  );

  const portalTree = wrapProviders(
    [
      (isNestedContentRoot || isPagedVirtualized) && [
        PaginationViewportBridgeContext.Provider,
        null,
      ],
      [EditorReadOnlyContext.Provider, effectiveReadOnly],
      (effectiveReadOnly ||
        isNestedContentRoot ||
        portalSlotContainers !== null) && [
        PortalReadOnlyContext.Provider,
        effectiveReadOnly,
      ],
      (isNestedContentRoot || portalSlotContainers !== null) && [
        PortalPlaceholderContext.Provider,
        undefined,
      ],
    ],
    portals
  );

  return wrapProviders(
    [
      [ViewEditableContext.Provider, mountedEditable],
      [HiddenBoundaryRegistryContext.Provider, hiddenBoundaryRegistry],
      [LazyExternalTextBridgeContext.Provider, externalTextRuntime],
      portalViewDispatcher && [
        PortalViewDispatcherContext.Provider,
        portalViewDispatcher,
      ],
    ],
    createElement(
      PlateViewRenderersContext.Provider,
      { value: rendererContextValue },
      ...beforeEditableSlots,
      editableNode,
      inactiveSelectionVisible && mountedEditable
        ? createElement(LazyViewOverlay, {
            componentKey: 'InactiveSelectionOverlay',
            overlayProps: { editable: mountedEditable, editor, root },
          })
        : null,
      ...afterEditableSlots,
      ...caretSlots,
      portalTree
    )
  );
}

registerPlateViewComponent(PlateView);
