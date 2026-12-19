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
  type Commit,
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
import { getEditorRuntimePluginSlots } from '../core/editor-plugins';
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
import { clearDOMSelection } from '../dom/selection-writes';
import {
  bindEditorPresentation,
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
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
} from './pagination-bridge';
import {
  ADAPTED_REGISTRY_WIDGETS,
  type BlockDecorationBundle,
  collectNodeWrapperDescriptors,
  comparePoints,
  createHiddenBoundaryRegistry,
  createInactiveSelectionStore,
  EMPTY_STRUCTURAL_DECORATIONS,
  getDocumentSelection,
  getLastFocusedModelEditor,
  getLoadedExternalTextHostModule,
  getMountedRootKeys,
  getRenderElementDomSpecFn,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  HiddenBoundaryRegistryContext,
  isAnyMountedRootEditableFocused,
  isEventOwnedByEditable,
  isInsideNonEditableDescendant,
  isOwnFocusedEditable,
  isSingleEmptyDefaultBlock,
  isStaticSsrFallbackNode,
  isStruckAuthoredNode,
  isValidReactComponent,
  keepsSelectionVisibleTarget,
  LAST_FOCUSED_EDITABLE_BY_ROOT,
  LazyExternalTextBridgeContext,
  loadExternalTextHostModule,
  MOUNTED_HANDLE_BY_EDITABLE,
  MOUNTED_ROOT_VIEWPORTS,
  NODE_SELECTION_FOCUS_BY_EDITABLE,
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
  resolveNodeSelectionFocusElement,
  resolveRenderElementDomSpec,
  samePlaceholderConfig,
  saveRootSelection,
  setLastFocusedModelEditor,
  type StructuralDecorationSource,
  subscribeMountedRoots,
  subscribeProjectedViewSelection,
  TABLE_INLINE_CHILD_TYPES,
  TABLE_ROW_TYPES,
  unwrapModelEditorForRootFocus,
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
  getMountedRootView,
  isAnyMountedRootEditableFocused,
  type PlateViewProps,
  recordFocusedRootEditable,
  saveRootSelection,
  setLastFocusedModelEditor,
  subscribeLastFocusedModelEditor,
  subscribeMountedRoots,
  subscribeRootFocus,
} from './plate-view-shared';
export {
  acquireVirtualHideSuppress,
  clampSelectionToRoot,
  getLastFocusedRootEditable,
  getMountedRootEditable,
  getRootBoundaryPoint,
  getSavedRootSelection,
  resolveLineEdgePointInEditable,
  writeSelectionToMountedEditable,
} from './plate-view-root-helpers';

type CrossRootRuntimeModule = typeof import('./cross-root-runtime');
type UnmountedBoundaryRuntimeModule =
  typeof import('./unmounted-boundary-runtime');
type ViewOverlaysModule = typeof import('./view-overlays');
type LegacyRenderersModule = typeof import('./legacy-renderers');

let loadedCrossRootMod: CrossRootRuntimeModule | null = null;
let loadedUnmountedMod: UnmountedBoundaryRuntimeModule | null = null;
let loadedViewOverlaysMod: ViewOverlaysModule | null = null;
let loadedLegacyRenderersMod: LegacyRenderersModule | null = null;

function makeLazyLoader<T>(
  importer: () => Promise<T>,
  onLoad: (mod: T) => void
): () => Promise<T> {
  let promise: Promise<T> | null = null;
  return () =>
    (promise ??= importer().then((mod) => {
      onLoad(mod);
      return mod;
    }));
}

const loadCrossRootRuntimeModule = makeLazyLoader(
  () => import('./cross-root-runtime'),
  (mod) => {
    loadedCrossRootMod = mod;
  }
);
const loadUnmountedBoundaryRuntimeModule = makeLazyLoader(
  () => import('./unmounted-boundary-runtime'),
  (mod) => {
    loadedUnmountedMod = mod;
  }
);
const loadViewOverlaysModule = makeLazyLoader(
  () => import('./view-overlays'),
  (mod) => {
    loadedViewOverlaysMod = mod;
  }
);
const loadLegacyRenderersModule = makeLazyLoader(
  () => import('./legacy-renderers'),
  (mod) => {
    loadedLegacyRenderersMod = mod;
  }
);

function isEditorViewPreviewFallback(editor: Editor): boolean {
  const chain = EDITOR_INTERNALS.get(editor)?.getViewScopeChain?.();
  if (!chain?.length) return false;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const scope = chain[i] as {
      readonly authored?: { readonly preview?: unknown };
      readonly projectionMode?: unknown;
    };
    const m = scope.projectionMode ?? scope.authored?.preview;
    if (m === 'accepted' || m === 'proposed') return true;
  }
  return false;
}
function useViewOverlaysMod(): ViewOverlaysModule | null {
  const [mod, setMod] = useState<ViewOverlaysModule | null>(
    () => loadedViewOverlaysMod
  );
  useEffect(() => {
    if (mod) return undefined;
    let active = true;
    void loadViewOverlaysModule().then((loaded) => {
      if (active) setMod(loaded);
    });
    return () => {
      active = false;
    };
  }, [mod]);
  return mod;
}

function LazyInactiveSelectionOverlay(props: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly root: string | undefined;
}): React.ReactElement | null {
  const mod = useViewOverlaysMod();
  return mod ? React.createElement(mod.InactiveSelectionOverlay, props) : null;
}

function LazyPlaceholderPortalWrapper(props: {
  readonly children?: React.ReactNode;
  readonly disableDefaultStyles?: boolean;
  readonly placeholder?: string;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly showPlaceholder: boolean;
}): React.ReactElement {
  const mod = useViewOverlaysMod();
  if (!mod) return React.createElement(Fragment, null, props.children);
  return React.createElement(mod.PlaceholderPortalWrapper, {
    ...props,
    renderPlaceholder: props.renderPlaceholder ?? mod.defaultRenderPlaceholder,
  });
}

function LazyNativeBlockPlaceholderPortal(props: {
  readonly disableDefaultStyles?: boolean;
  readonly editable: HTMLElement;
  readonly placeholder: string;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
}): React.ReactElement | null {
  const mod = useViewOverlaysMod();
  if (!mod) return null;
  return React.createElement(mod.NativeBlockPlaceholderPortal, {
    disableDefaultStyles: props.disableDefaultStyles,
    editable: props.editable,
    placeholder: props.placeholder,
    renderPlaceholder: props.renderPlaceholder ?? mod.defaultRenderPlaceholder,
  });
}
type ExternalTextHostModule = typeof import('./external-text-host');

class LazyExternalTextBridge {
  private readonly editor: Editor;
  private readonly root: string | undefined;
  private real: ExternalTextRuntime | null = null;
  private attachedEl: HTMLElement | null = null;
  private attachedForeign: ReturnType<
    typeof createForeignSurfaceRegistry
  > | null = null;
  private detachReal: (() => void) | null = null;
  private latestHandle: MountedEditorHandle | null = null;
  private latestReadOnly = false;
  private latestDecos: ReadonlyMap<
    string,
    readonly ExternalTextDecoration[]
  > | null = null;
  private latestRuntimeDecoReader:
    | ((leaf: TextNode, path: Path) => readonly ExternalTextDecoration[])
    | null = null;
  private readonly readyListeners = new Set<() => void>();

  constructor(editor: Editor, root: string | undefined) {
    this.editor = editor;
    this.root = root;
    const loadedExt = getLoadedExternalTextHostModule();
    if (loadedExt) this.real = new loadedExt.ExternalTextRuntime(editor, root);
  }
  getReal(): ExternalTextRuntime | null {
    return this.real;
  }
  ensureLoaded(): Promise<ExternalTextHostModule> {
    return loadExternalTextHostModule().then((mod) => {
      if (!this.real) {
        const inst = new mod.ExternalTextRuntime(this.editor, this.root);
        this.real = inst;
        if (this.attachedEl && this.attachedForeign) {
          this.detachReal = inst.attach(this.attachedEl, this.attachedForeign);
        }
        if (this.latestHandle) inst.setHandle(this.latestHandle);
        inst.setReadOnly(this.latestReadOnly);
        if (this.latestRuntimeDecoReader) {
          inst.setRuntimeDecorationReader(this.latestRuntimeDecoReader);
        }
        if (this.latestDecos) inst.setDecorations(this.latestDecos);
        for (const l of this.readyListeners) l();
      }
      return mod;
    });
  }
  subscribeReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => {
      this.readyListeners.delete(listener);
    };
  }
  attach(
    el: HTMLElement,
    foreign: ReturnType<typeof createForeignSurfaceRegistry>
  ): () => void {
    this.attachedEl = el;
    this.attachedForeign = foreign;
    if (this.real) this.detachReal = this.real.attach(el, foreign);
    return () => {
      this.detachReal?.();
      this.detachReal = null;
      if (this.attachedEl === el) {
        this.attachedEl = null;
        this.attachedForeign = null;
      }
    };
  }
  setHandle(h: MountedEditorHandle | null): void {
    this.latestHandle = h;
    this.real?.setHandle(h);
  }
  setReadOnly(ro: boolean): void {
    this.latestReadOnly = ro;
    this.real?.setReadOnly(ro);
  }
  setRuntimeDecorationReader(
    r:
      | ((leaf: TextNode, path: Path) => readonly ExternalTextDecoration[])
      | null
  ): void {
    this.latestRuntimeDecoReader = r;
    this.real?.setRuntimeDecorationReader(r);
  }
  setDecorations(
    d: ReadonlyMap<string, readonly ExternalTextDecoration[]>
  ): void {
    this.latestDecos = d;
    this.real?.setDecorations(d);
  }
  refreshDecorations(): void {
    this.real?.refreshDecorations();
  }
  refreshAll(): void {
    this.real?.refreshAll();
  }
  hasEntry(key: NodeKey): boolean {
    return this.real?.hasEntry(key) ?? false;
  }
  hasEntryAtLeafPath(path: Path): boolean {
    return this.real?.hasEntryAtLeafPath(path) ?? false;
  }
  scrollIntoView(path: Path, sel: ExternalTextSelection): DOMRect | null {
    return this.real?.scrollIntoView(path, sel) ?? null;
  }
  metrics(): unknown {
    return (
      this.real?.metrics() ?? {
        activeEntries: 0,
        mountCount: 0,
        visitedEntries: 0,
      }
    );
  }
  commit(commit: Commit): void {
    this.real?.commit(commit);
  }
}

const EMPTY_HOLES: ReadonlyMap<NodeKey, WidgetHoleInfo> = new Map();
const EMPTY_ACTIVATED: ReadonlyMap<NodeKey, HTMLElement> = new Map();
const EMPTY_REDRAW_KEY_GENS: ReadonlyMap<string, number> = new Map();
export const ViewEditableContext = createContext<HTMLElement | null>(null);
export const EditorReadOnlyContext = createContext<boolean | undefined>(
  undefined
);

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
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  let aCount = 0;
  for (const k in aRec) {
    if (!Object.hasOwn(aRec, k)) continue;
    aCount += 1;
    if (k === 'children') continue;
    if (!Object.hasOwn(bRec, k) || !Object.is(aRec[k], bRec[k])) {
      return false;
    }
  }
  let bCount = 0;
  for (const k in bRec) {
    if (Object.hasOwn(bRec, k)) bCount += 1;
  }
  return aCount === bCount;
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

const PORTAL_CONTAINER_IDS = new WeakMap<HTMLElement, number>();
let nextPortalContainerId = 1;

function getPortalContainerId(container: HTMLElement): number {
  let id = PORTAL_CONTAINER_IDS.get(container);
  if (id === undefined) {
    id = nextPortalContainerId;
    nextPortalContainerId += 1;
    PORTAL_CONTAINER_IDS.set(container, id);
  }
  return id;
}

const REACT_LAZY_TYPE = Symbol.for('react.lazy');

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

function syncWidgetHostElementAttrFast(
  hole: WidgetHoleInfo,
  editor?: Editor,
  isLegacyWidget = false
): void {
  if (isLegacyWidget && loadedLegacyRenderersMod) {
    loadedLegacyRenderersMod.syncWidgetHostElementAttr(hole, editor);
    return;
  }
  const hostEl = hole.container.parentElement;
  if (!hostEl || !hostEl.hasAttribute('data-widget-key')) return;
  const keyStr = String(hole.key);
  const nodeType = hole.node.type;
  if (hostEl.getAttribute('data-editor-widget') !== 'element') {
    hostEl.setAttribute('data-editor-widget', 'element');
  }
  if (nodeType && hostEl.getAttribute('data-node-type') !== nodeType) {
    hostEl.setAttribute('data-node-type', nodeType);
  }
  if (hostEl.getAttribute('data-editor-node') !== 'element') {
    hostEl.setAttribute('data-editor-node', 'element');
  }
  if (hostEl.getAttribute('data-editor-node-key') !== keyStr) {
    hostEl.setAttribute('data-editor-node-key', keyStr);
  }
  if (hostEl.getAttribute('data-node-key') !== keyStr) {
    hostEl.setAttribute('data-node-key', keyStr);
  }
  if (isLegacyWidget) {
    void loadLegacyRenderersModule().then((mod) => {
      if (hole.container.isConnected) {
        mod.syncWidgetHostElementAttr(hole, editor);
      }
    });
  }
}

function LegacyPortalHostSync({
  editor,
  hole,
  readOnly,
  redrawGen,
}: {
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly readOnly: boolean;
  readonly redrawGen?: number;
}): null {
  useLayoutEffect(() => {
    syncWidgetHostElementAttrFast(hole, editor, true);
  }, [editor, hole, readOnly, redrawGen]);
  return null;
}

function PortalSlotInner({
  blockDeco,
  blockIndex,
  editor,
  hole: initialHole,
  holeStore,
  isLegacyWidget,
  kit: _kit,
  mountedPortalContainers,
  onPortalMountChange,
  placeholderConfig,
  readOnly,
  redrawGen,
  WidgetComponent,
}: {
  readonly blockDeco?: BlockDecorationBundle;
  readonly blockIndex?: number;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly holeStore: PortalHoleStore;
  readonly isLegacyWidget: boolean;
  readonly kit?: CompiledKit;
  readonly mountedPortalContainers?: WeakSet<HTMLElement>;
  readonly onPortalMountChange?: (
    container: HTMLElement,
    mounted: boolean
  ) => void;
  readonly placeholderConfig?: PlaceholderSlotConfig;
  readonly readOnly: boolean;
  readonly redrawGen?: number;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}) {
  const holeKey = initialHole.key;
  const subscribeHole = useCallback(
    (onStoreChange: () => void) => holeStore.subscribe(holeKey, onStoreChange),
    [holeKey, holeStore]
  );
  const getHoleSnapshot = () => holeStore.getHole(holeKey, initialHole);
  const hole = useSyncExternalStore(
    subscribeHole,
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
  const widgetContent =
    blockDeco && loadedViewOverlaysMod
      ? createElement(loadedViewOverlaysMod.DecoratedBlockPortal, {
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
          LazyPlaceholderPortalWrapper,
          {
            disableDefaultStyles: placeholderConfig.disableDefaultStyles,
            placeholder: placeholderConfig.placeholder,
            renderPlaceholder: placeholderConfig.renderPlaceholder,
            showPlaceholder: placeholderConfig.showPlaceholder,
          },
          widgetContent
        )
      : widgetContent;
  if (isLegacyWidget) {
    slotNode = createElement(
      Fragment,
      null,
      slotNode,
      createElement(LegacyPortalHostSync, {
        editor,
        hole,
        readOnly,
        redrawGen,
      })
    );
  }
  if (
    isLegacyWidget ||
    placeholderConfig !== undefined ||
    isLazyReactComponent(WidgetComponent)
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
    container,
    `${String(holeKey)}:${getPortalContainerId(container)}`
  );
}

const PortalSlot = memo(
  PortalSlotInner,
  (prev, next) =>
    prev.WidgetComponent === next.WidgetComponent &&
    prev.editor === next.editor &&
    prev.holeStore === next.holeStore &&
    prev.isLegacyWidget === next.isLegacyWidget &&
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
PortalSlot.displayName = 'PortalSlot';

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

const FastPortalSlot = memo(
  FastPortalSlotInner,
  (prev, next) =>
    prev.WidgetComponent === next.WidgetComponent &&
    prev.editor === next.editor &&
    prev.hole.key === next.hole.key &&
    prev.redrawGen === next.redrawGen &&
    sameHole(prev.hole, next.hole)
);
FastPortalSlot.displayName = 'FastPortalSlot';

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
    el.children.every(
      (ch: Descendant) =>
        isElementNode(ch) && !editor.kit.schema.isInline(ch.type)
    )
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

function hasModelTableAncestor(
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean {
  const holePath =
    editor.read.nodes.path(hole.node, root) ??
    editor.read.nodes.path(hole.key, root);
  return hasModelTableAncestorPath(editor, holePath, root);
}

function shouldSkipTableInlineChildHole(
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean {
  return (
    TABLE_INLINE_CHILD_TYPES.has(hole.node.type) &&
    (hasLogicalTableAncestor(hole.container) ||
      hasModelTableAncestor(editor, hole, root))
  );
}

function hasDynamicDomSpecRegistryComponent(kit: CompiledKit): boolean {
  if (!kit.components?.size) return false;
  for (const [, rawComp] of kit.components) {
    if (
      isValidReactComponent(rawComp) &&
      typeof (rawComp as { readonly domSpec?: unknown }).domSpec === 'function'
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
  const domSpecFn = (
    regComp as
      | {
          readonly domSpec?: (ctx: {
            readonly editor: Editor;
            readonly element: ElementNode;
            readonly path: Path;
          }) => unknown;
        }
      | undefined
  )?.domSpec;
  if (!isValidReactComponent(regComp) || typeof domSpecFn !== 'function') {
    return false;
  }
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
  loadedLegacyRenderersMod?.mergeLegacyKitComponentsIntoWidgetMap(kit, merged);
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
  const hasFallbackRenderElement = isValidReactComponent(renderElement);
  const hasStaticRegistryComponent =
    !hasBaseElementSpec &&
    Boolean(
      loadedLegacyRenderersMod?.hasPureStaticRegistryComponent(editor.kit)
    );
  const hasDynamicDomSpecComponent = hasDynamicDomSpecRegistryComponent(
    editor.kit
  );
  const children = editor.read.children(root);
  const hasWrapNode =
    collectNodeWrapperDescriptors(editor, 'wrapNode').length > 0 ||
    collectNodeWrapperDescriptors(editor, 'wrapNodeChildren').length > 0;
  const hasDecoratedBlocks = Boolean(
    decoratedBlockIndices && decoratedBlockIndices.size > 0
  );
  const runtimeDecorateTextLeaf = domSpec?.decorateTextLeaf
    ? undefined
    : loadedViewOverlaysMod?.createPlateRuntimeDecorateTextLeaf(editor, root);
  const effectiveDomSpec = runtimeDecorateTextLeaf
    ? { ...domSpec, decorateTextLeaf: runtimeDecorateTextLeaf }
    : domSpec;
  const widgetTypes: ReadonlySet<string> | undefined =
    !hasFallbackRenderElement &&
    !hasStaticRegistryComponent &&
    !hasDynamicDomSpecComponent &&
    !hasRenderVoid &&
    !hasRenderPlaceholder &&
    !hasWrapNode &&
    !hasUnknownRenderer &&
    !hasDecoratedBlocks &&
    widgetMap.size > 0
      ? new Set(widgetMap.keys())
      : undefined;
  const resolveKey = (n: Descendant) =>
    editor.read.key(n, root) ?? (0 as unknown as NodeKey);
  const ssrExternalMarkers: Array<{
    readonly html: string;
    readonly marker: string;
  }> = [];
  const widgetHooks =
    widgetMap.size > 0 ||
    hasFallbackRenderElement ||
    hasStaticRegistryComponent ||
    hasDynamicDomSpecComponent ||
    hasRenderVoid ||
    hasRenderPlaceholder ||
    hasWrapNode ||
    hasUnknownRenderer ||
    hasDecoratedBlocks
      ? {
          hasWidgetComponent: (el: ElementNode) =>
            hasFallbackRenderElement ||
            hasRenderPlaceholder ||
            (hasRenderVoid && editor.kit.schema.isVoid(el.type)) ||
            hasDecoratedBlocks ||
            widgetMap.has(el.type) ||
            (hasUnknownRenderer &&
              Boolean(
                loadedLegacyRenderersMod?.isUnknownPreservedElement(editor, el)
              )) ||
            isValidReactComponent(editor.kit.components?.get(el.type)),
          hasWidgets: () => true,
          isWidgetElement:
            hasFallbackRenderElement ||
            hasStaticRegistryComponent ||
            hasDynamicDomSpecComponent ||
            hasRenderVoid ||
            hasRenderPlaceholder ||
            hasWrapNode ||
            hasUnknownRenderer ||
            hasDecoratedBlocks
              ? (el: ElementNode, path: Path) => {
                  if (
                    shouldSkipTableChildWidgetHole(
                      editor,
                      el,
                      path,
                      root,
                      widgetMap.has('table') || hasFallbackRenderElement
                    )
                  ) {
                    return false;
                  }
                  if (
                    widgetMap.has(el.type) ||
                    (hasRenderVoid && editor.kit.schema.isVoid(el.type)) ||
                    (hasRenderPlaceholder &&
                      path.length === 1 &&
                      path[0] === 0 &&
                      isSingleEmptyDefaultBlock(editor, root) &&
                      !el.children.some(isElementNode)) ||
                    (hasUnknownRenderer &&
                      Boolean(
                        loadedLegacyRenderersMod?.isUnknownPreservedElement(
                          editor,
                          el
                        )
                      )) ||
                    (hasDecoratedBlocks &&
                      path.length === 1 &&
                      Boolean(decoratedBlockIndices?.has(path[0]))) ||
                    (hasWrapNode &&
                      Boolean(
                        loadedLegacyRenderersMod?.hasMatchingNodeWrapper(
                          editor,
                          el,
                          path
                        )
                      ))
                  ) {
                    return true;
                  }
                  if (
                    hasDynamicDomSpecComponent &&
                    isDynamicDomSpecNull(editor, el, path)
                  ) {
                    return true;
                  }
                  if (loadedLegacyRenderersMod) {
                    return loadedLegacyRenderersMod.isLegacyRegistryOrRenderWidgetElement(
                      editor,
                      el,
                      path,
                      renderElement,
                      hasBaseElementSpec
                    );
                  }
                  if (
                    !hasFallbackRenderElement ||
                    getRenderElementDomSpecFn(renderElement) === null
                  ) {
                    return false;
                  }
                  if (hasBaseElementSpec) return true;
                  return (
                    resolveRenderElementDomSpec(
                      el,
                      path,
                      renderElement,
                      editor
                    ) === null
                  );
                }
              : undefined,
          renderWidgetStatic: (el: ElementNode, childrenHtml: string) =>
            renderStaticWidget(widgetMap, el, childrenHtml, true) ??
            loadedLegacyRenderersMod?.probeLegacySsrExternalWidget(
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
    children,
    0,
    effectiveDomSpec,
    widgetHooks,
    resolveKey,
    editor.kit.schema,
    editor.kit,
    readOnly,
    editor
  );
  for (const item of ssrExternalMarkers) {
    renderedHtml = renderedHtml.replace(item.marker, () => item.html);
  }
  return {
    __html: renderedHtml,
  };
}

const restoreStaticHoleLazy = (
  hole: WidgetHoleInfo,
  cfg: BoundWidgetConfig<any>,
  key: NodeKey,
  toKey: WeakMap<Element, NodeKey>,
  observed: Set<Element>,
  io: IntersectionObserver | null,
  mountedPortalContainers?: WeakSet<HTMLElement>
) => {
  if (!isLazyWidget(cfg) || !hole.container.isConnected) return;
  if (loadedLegacyRenderersMod) {
    loadedLegacyRenderersMod.restoreStaticHole(
      hole,
      cfg,
      key,
      toKey,
      observed,
      io,
      mountedPortalContainers
    );
  } else {
    void loadLegacyRenderersModule().then((mod) => {
      mod.restoreStaticHole(
        hole,
        cfg,
        key,
        toKey,
        observed,
        io,
        mountedPortalContainers
      );
    });
  }
};

const SLOT_COMPONENT_IDS = new WeakMap<object, number>();
let nextSlotComponentId = 1;

function getSlotComponentId(comp: unknown): number {
  if (!comp || (typeof comp !== 'object' && typeof comp !== 'function')) {
    return 0;
  }
  let id = SLOT_COMPONENT_IDS.get(comp);
  if (id === undefined) {
    id = nextSlotComponentId;
    nextSlotComponentId += 1;
    SLOT_COMPONENT_IDS.set(comp, id);
  }
  return id;
}

function normalizeSlotRenderOutput(output: React.ReactNode): React.ReactNode {
  if (!Array.isArray(output)) return output;
  const keyed: React.ReactNode[] = [];
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i];
    if (isValidElement(item) && item.key == null) {
      keyed.push(cloneElement(item, { key: `slot-item-${i}` }));
    } else if (Array.isArray(item)) {
      keyed.push(
        createElement(
          Fragment,
          { key: `slot-arr-${i}` },
          normalizeSlotRenderOutput(item)
        )
      );
    } else {
      keyed.push(item);
    }
  }
  return keyed;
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
  const isPlainFunctionComponent =
    typeof Comp === 'function' &&
    !(Comp as { readonly prototype?: { readonly isReactComponent?: unknown } })
      .prototype?.isReactComponent;
  if (isPlainFunctionComponent) {
    const out = (Comp as (props: Record<string, unknown>) => React.ReactNode)({
      editableRef,
      editor,
    });
    return normalizeSlotRenderOutput(out);
  }
  return createElement(Comp, {
    editableRef,
    editor,
  });
}

const registerViewDecorationMarker = (editor: Editor): (() => void) => {
  const marker = {
    decorate: {},
    pluginKey: '__editor_view_decorations__',
  };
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
        enumerable: false,
        value: list,
        writable: true,
      });
      createdOwn = true;
    } catch {
      return () => {};
    }
  }
  list.push(marker);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const idx = list.indexOf(marker);
    if (idx !== -1) list.splice(idx, 1);
    if (createdOwn && list.length === 0) {
      try {
        delete (carrier as { _runtimeDecorators?: unknown })._runtimeDecorators;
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
function PaginationBridgeSync({
  onBridgeChange,
}: Readonly<{
  onBridgeChange: (bridge: PaginationViewportBridge | null) => void;
}>): null {
  const bridge = useContext(PaginationViewportBridgeContext);
  useLayoutEffect(() => {
    onBridgeChange(bridge);
  }, [bridge, onBridgeChange]);
  useLayoutEffect(
    () => () => {
      onBridgeChange(null);
    },
    [onBridgeChange]
  );
  return null;
}

const EMPTY_RETAINED_INDEXES: readonly number[] = Object.freeze([]);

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

  const [isPrinting, setIsPrinting] = useState(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return false;
    }
    return window.matchMedia('print').matches;
  });
  useEffect(() => {
    if (!virtualize || typeof window === 'undefined') return undefined;
    if (loadedViewOverlaysMod) {
      return loadedViewOverlaysMod.subscribePrintMedia(setIsPrinting);
    }
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void loadViewOverlaysModule().then((mod) => {
      if (!disposed) cleanup = mod.subscribePrintMedia(setIsPrinting);
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [virtualize]);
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
      Boolean(
        loadedLegacyRenderersMod?.canProbeRenderElementPurely(renderElement)
      ));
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
    () => new LazyExternalTextBridge(editor, root),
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
        if (!sel || sel.kind !== 'text') return false;
        const normRoot = root === 'main' ? undefined : root;
        const selRoot = sel.root === 'main' ? undefined : sel.root;
        if (selRoot !== normRoot) return false;
        return comparePoints(sel.anchor, sel.focus) !== 0;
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
  const normRootForBridge = root === 'main' ? undefined : root;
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
    if (!isPagedVirtualized) return EMPTY_RETAINED_INDEXES;
    if (
      pagedSelectionRetained.length === 0 &&
      promotedPagedIndexes.length === 0
    ) {
      return EMPTY_RETAINED_INDEXES;
    }
    const merged = new Set<number>();
    for (const idx of pagedSelectionRetained) merged.add(idx);
    for (const idx of promotedPagedIndexes) merged.add(idx);
    return Array.from(merged).sort((a, b) => a - b);
  }, [isPagedVirtualized, pagedSelectionRetained, promotedPagedIndexes]);

  const [prevPagedVirtualized, setPrevPagedVirtualized] =
    useState(isPagedVirtualized);
  if (prevPagedVirtualized !== isPagedVirtualized) {
    setPrevPagedVirtualized(isPagedVirtualized);
    if (!isPagedVirtualized) {
      setPagedSelectionRetained(EMPTY_RETAINED_INDEXES);
      setPromotedPagedIndexes(EMPTY_RETAINED_INDEXES);
    }
  }

  useEffect(() => {
    if (!isPagedVirtualized) {
      return undefined;
    }
    let disposed = false;
    const syncRetained = () => {
      if (disposed) return;
      if (!loadedViewOverlaysMod) {
        void loadViewOverlaysModule().then(() => {
          if (!disposed) syncRetained();
        });
        return;
      }
      const next = loadedViewOverlaysMod.computePagedRetainedIndexes(
        editor,
        mountedEditable,
        EMPTY_RETAINED_INDEXES
      );
      setPagedSelectionRetained((prev) =>
        prev.length === next.length && prev.every((v, i) => v === next[i])
          ? prev
          : next
      );
    };
    syncRetained();
    const unsubCommit = editor.subscribe(() => syncRetained());
    const doc = mountedEditable?.ownerDocument;
    doc?.addEventListener('focusin', syncRetained, true);
    return () => {
      disposed = true;
      unsubCommit();
      doc?.removeEventListener('focusin', syncRetained, true);
    };
  }, [editor, isPagedVirtualized, mountedEditable]);

  const bridgeRegisterRef = useRef<
    PaginationViewportBridge['registerVirtualizedChild'] | null
  >(null);
  useLayoutEffect(() => {
    const register =
      effectiveVirtualize &&
      !isNestedContentRoot &&
      normRootForBridge === undefined &&
      paginationBridge?.enabled
        ? paginationBridge.registerVirtualizedChild
        : null;
    if (bridgeRegisterRef.current && bridgeRegisterRef.current !== register) {
      bridgeRegisterRef.current(null);
    }
    bridgeRegisterRef.current = register;
    if (!register) return undefined;
    register({
      estimatedBlockSize: props.estimatedBlockSize ?? 40,
      overscan: props.overscan ?? 4,
      printing: isPrinting,
      retainedIndexes: pagedRetainedIndexes,
      rootElement: mountedEditable,
      scrollElement: scrollContainer ?? null,
    });
    return undefined;
  }, [
    effectiveVirtualize,
    isNestedContentRoot,
    isPrinting,
    mountedEditable,
    normRootForBridge,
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
    const handle = handleRef.current;
    const bridge = paginationBridgeRef.current;
    if (!isPagedVirtualized || !handle || !bridge?.pagedViewportPlan) {
      return;
    }
    if (loadedViewOverlaysMod) {
      loadedViewOverlaysMod.syncPagedViewportPins(
        handle,
        pagedWidgetPinsRef.current,
        bridge.pagedViewportPlan.indexes,
        bridge.notifyMountedBlocksChanged
      );
    } else {
      void loadViewOverlaysModule().then((mod) => {
        const curHandle = handleRef.current;
        const curBridge = paginationBridgeRef.current;
        if (
          isPagedVirtualizedRef.current &&
          curHandle &&
          curBridge?.pagedViewportPlan
        ) {
          mod.syncPagedViewportPins(
            curHandle,
            pagedWidgetPinsRef.current,
            curBridge.pagedViewportPlan.indexes,
            curBridge.notifyMountedBlocksChanged
          );
        }
      });
    }
  }, [isPagedVirtualized, paginationBridge?.pagedViewportPlan]);
  const [renderTick, bumpRender] = useState(0);
  const [decoVersion, bumpDecoVersion] = useState(0);
  const inactiveSelectionDecorationSource =
    useMemo<StructuralDecorationSource | null>(
      () =>
        inactiveSelectionVisible && loadedViewOverlaysMod
          ? loadedViewOverlaysMod.createInactiveSelectionDecorationSource(
              editor,
              inactiveSelectionStore,
              root
            )
          : null,
      [editor, inactiveSelectionStore, inactiveSelectionVisible, root]
    );

  const decorationSources = useMemo<
    readonly StructuralDecorationSource[]
  >(() => {
    void renderTick;
    const next: StructuralDecorationSource[] = rawDecorationSources
      ? [...rawDecorationSources]
      : [];
    const runtimeDecorators = editor._runtimeDecorators;
    if (
      Array.isArray(runtimeDecorators) &&
      runtimeDecorators.length > 0 &&
      loadedViewOverlaysMod
    ) {
      for (const entry of runtimeDecorators) {
        if (!entry) continue;
        const adapted = loadedViewOverlaysMod.adaptRuntimeBlockDecorator(
          entry.decorate,
          entry.pluginKey
        );
        if (adapted) next.push(adapted);
      }
    }
    if (inactiveSelectionVisible && inactiveSelectionDecorationSource) {
      next.push(inactiveSelectionDecorationSource);
    }
    const prev = prevDecorationSourcesRef.current;
    if (
      prev.length === next.length &&
      prev.every((source, idx) => source === next[idx])
    ) {
      return prev;
    }
    return next;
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
    const listeners = new Map<NodeKey, (() => void) | Set<() => void>>();
    return {
      getHole: (key, fallback) => {
        if (latestSyncedHolesRef.current.editor === editor) {
          const live = latestSyncedHolesRef.current.map.get(key);
          if (live && live.container === fallback.container) return live;
        }
        return fallback;
      },
      notifyKey: (key) => {
        const entry = listeners.get(key);
        if (!entry) return false;
        if (typeof entry === 'function') {
          entry();
        } else {
          for (const listener of entry) listener();
        }
        return true;
      },
      subscribe: (key, listener) => {
        const cur = listeners.get(key);
        if (!cur) {
          listeners.set(key, listener);
        } else if (typeof cur === 'function') {
          if (cur !== listener) {
            listeners.set(key, new Set([cur, listener]));
          }
        } else {
          cur.add(listener);
        }
        return () => {
          const entry = listeners.get(key);
          if (!entry) return;
          if (entry === listener) {
            listeners.delete(key);
          } else if (typeof entry !== 'function') {
            entry.delete(listener);
            if (entry.size === 0) listeners.delete(key);
          }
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
      const hasTableWidget = liveWidgetMap.has('table');
      for (const hole of holes.values()) {
        if (
          hasTableWidget &&
          shouldSkipTableInlineChildHole(editor, hole, root)
        ) {
          continue;
        }
        const isUnknown =
          hasUnknownWidget &&
          Boolean(
            loadedLegacyRenderersMod?.isUnknownPreservedElement(
              editor,
              hole.node
            )
          );
        const isVoidNode =
          !isUnknown &&
          hasVoidWidget &&
          editor.kit.schema.isVoid(hole.node.type);
        const cfg =
          isUnknown || isVoidNode
            ? undefined
            : liveWidgetMap.get(hole.node.type);
        if (isLazyWidget(cfg)) continue;
        if (
          hole.container.isConnected &&
          !mountedContainers.has(hole.container)
        ) {
          pending.add(hole.container);
        }
      }
      if (pending.size > 0) {
        if (el.getAttribute('data-editor-portals-pending') !== 'true') {
          el.setAttribute('data-editor-portals-pending', 'true');
        }
        el.removeAttribute('data-editor-portals-ready');
      } else {
        el.removeAttribute('data-editor-portals-pending');
        if (el.getAttribute('data-editor-portals-ready') !== 'true') {
          el.setAttribute('data-editor-portals-ready', 'true');
        }
      }
    },
    [editor, root]
  );
  const pointerDownInEditableRef = useRef(false);
  const prevInactiveSelectionVisibleRef = useRef(inactiveSelectionVisible);

  const activeKit = renderTick >= 0 ? editor.kit : editor.kit;
  const legacyRenderersMod = loadedLegacyRenderersMod;
  const hasNodeWrappers = useMemo(() => {
    void activeKit;
    void renderTick;
    return (
      collectNodeWrapperDescriptors(editor, 'wrapNode').length > 0 ||
      collectNodeWrapperDescriptors(editor, 'wrapNodeChildren').length > 0
    );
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
  useEffect(() => {
    if (!needsLegacyRenderers || loadedLegacyRenderersMod) return undefined;
    let active = true;
    void loadLegacyRenderersModule().then(() => {
      if (active) {
        bumpRender((v) => v + 1);
        handleRef.current?.flush?.();
      }
    });
    return () => {
      active = false;
    };
  }, [needsLegacyRenderers]);
  const portalViewDispatcher = useMemo(
    () =>
      needsLegacyRenderers && legacyRenderersMod
        ? legacyRenderersMod.createPortalViewDispatcher(editor, root)
        : null,
    [editor, legacyRenderersMod, needsLegacyRenderers, root]
  );
  portalViewDispatcherRef.current = portalViewDispatcher;
  const hasStaticRegistryComponent =
    !domSpec?.element &&
    Boolean(
      loadedLegacyRenderersMod?.hasPureStaticRegistryComponent(activeKit)
    );
  const widgetMap = useMemo(() => {
    void legacyRenderersMod;
    return compileWidgetMap(activeKit, widgets);
  }, [activeKit, legacyRenderersMod, widgets]);
  const widgetMapRef = useRef(widgetMap);
  widgetMapRef.current = widgetMap;
  const onPortalMountChange = useCallback(
    (container: HTMLElement, mounted: boolean) => {
      const el = internalEditableRef.current;
      if (!el) return;
      const pending = pendingPortalContainersRef.current;
      if (mounted) {
        if (pending.size > 0) {
          pending.delete(container);
          if (pending.size > 0) return;
          el.removeAttribute('data-editor-portals-pending');
          if (el.getAttribute('data-editor-portals-ready') !== 'true') {
            el.setAttribute('data-editor-portals-ready', 'true');
          }
          lastReadySyncedRef.current = {
            editor,
            map: portalStateRef.current.map,
            widgetMap: widgetMapRef.current,
          };
        } else if (el.getAttribute('data-editor-portals-ready') !== 'true') {
          const holes =
            latestSyncedHolesRef.current.editor === editor
              ? latestSyncedHolesRef.current.map
              : portalStateRef.current.editor === editor
                ? portalStateRef.current.map
                : EMPTY_HOLES;
          syncPortalReadyAttr(el, holes, widgetMapRef.current);
        }
        if (needsLegacyRenderersRef.current && loadedLegacyRenderersMod) {
          loadedLegacyRenderersMod.syncPortalMountSelection(
            el,
            editor,
            root,
            pointerDownInEditableRef.current,
            handleRef.current?.syncSelectionToDOM
          );
        }
        return;
      }
      if (!container.isConnected) return;
      const holes =
        latestSyncedHolesRef.current.editor === editor
          ? latestSyncedHolesRef.current.map
          : portalStateRef.current.editor === editor
            ? portalStateRef.current.map
            : EMPTY_HOLES;
      syncPortalReadyAttr(el, holes, widgetMapRef.current);
      if (needsLegacyRenderersRef.current && loadedLegacyRenderersMod) {
        loadedLegacyRenderersMod.syncPortalMountSelection(
          el,
          editor,
          root,
          pointerDownInEditableRef.current,
          handleRef.current?.syncSelectionToDOM
        );
      }
    },
    [editor, root, syncPortalReadyAttr]
  );
  const fallbackRenderElementWidget = useMemo(
    () =>
      isValidReactComponent(renderElement) && legacyRenderersMod
        ? legacyRenderersMod.adaptRegistryComponent(
            renderElement as React.ComponentType<any>,
            true
          )
        : null,
    [legacyRenderersMod, renderElement]
  );
  const voidWidget = useMemo(
    () =>
      typeof renderVoid === 'function' && legacyRenderersMod
        ? legacyRenderersMod.adaptVoidComponent(renderVoid, root)
        : null,
    [legacyRenderersMod, renderVoid, root]
  );
  const unknownElementWidget = useMemo(
    () =>
      typeof renderUnknownElement === 'function' && legacyRenderersMod
        ? legacyRenderersMod.adaptUnknownElementComponent(
            renderUnknownElement,
            root
          )
        : null,
    [legacyRenderersMod, renderUnknownElement, root]
  );
  const needsViewOverlaysForDecos = Boolean(
    decorationSources.length > 0 ||
    hasRuntimeDecorators ||
    inactiveSelectionVisible
  );
  useEffect(() => {
    if (!needsViewOverlaysForDecos || loadedViewOverlaysMod) return undefined;
    let active = true;
    void loadViewOverlaysModule().then(() => {
      if (active) bumpDecoVersion((v) => v + 1);
    });
    return () => {
      active = false;
    };
  }, [needsViewOverlaysForDecos]);

  const docVersionForDecos =
    decorationSources.length > 0 ? editor.read.docVersion() : 0;
  const compiledDecorations = useMemo(() => {
    void docVersionForDecos;
    if (decorationSources.length === 0 || !loadedViewOverlaysMod) {
      return EMPTY_STRUCTURAL_DECORATIONS;
    }
    return loadedViewOverlaysMod.compileStructuralDecorations(
      editor,
      root,
      decorationSources,
      decoVersion
    );
  }, [decoVersion, decorationSources, docVersionForDecos, editor, root]);
  const compiledDecorationsRef = useRef(compiledDecorations);

  // Sync latest props in layout effect (zero ref writes during render -> React Compiler safe)
  useLayoutEffect(() => {
    propsRef.current = props;
    widgetMapRef.current = widgetMap;
    sharedEditableRefRef.current = sharedEditableRef;
    prevDecorationSourcesRef.current = decorationSources;
    decorationSourcesRef.current = decorationSources;
    compiledDecorationsRef.current = compiledDecorations;
  });

  const runtimeDecoRefreshSeqRef = useRef(0);
  const prevRuntimeDecoRefreshSeqRef = useRef(0);
  useEffect(() => {
    if (decorationSources.length === 0) return undefined;
    const triggerRefresh = () => {
      runtimeDecoRefreshSeqRef.current += 1;
      if (isComposingRef.current) {
        pendingDecoRefreshRef.current = true;
        return;
      }
      bumpDecoVersion((v) => v + 1);
    };
    if (loadedViewOverlaysMod) {
      return loadedViewOverlaysMod.observeDecorationSources(
        decorationSources,
        editor,
        triggerRefresh
      );
    }
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void loadViewOverlaysModule().then((mod) => {
      if (disposed) return;
      cleanup = mod.observeDecorationSources(
        decorationSources,
        editor,
        triggerRefresh
      );
      triggerRefresh();
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [decorationSources, editor]);

  useLayoutEffect(() => {
    if (!hasMarkDecoSources) return undefined;
    return registerViewDecorationMarker(editor);
  }, [editor, hasMarkDecoSources]);

  const prevDecoBlocksKeyRef = useRef<string | null>(null);
  const prevMarkSigRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const inactiveSelectionJustCleared =
      prevInactiveSelectionVisibleRef.current && !inactiveSelectionVisible;
    prevInactiveSelectionVisibleRef.current = inactiveSelectionVisible;
    compiledDecorationsRef.current = compiledDecorations;
    externalTextRuntime.setDecorations(
      compiledDecorations.externalDecorationsByLeafPath
    );
    externalTextRuntime.refreshDecorations();
    if (inactiveSelectionStore.getSnapshot() || inactiveSelectionVisible) {
      loadedViewOverlaysMod?.syncInactiveSelectionDomAttrs(
        internalEditableRef.current
      );
    }
    const nextKey =
      compiledDecorations.decoratedBlockIndices.size > 0
        ? Array.from(compiledDecorations.decoratedBlockIndices)
            .sort((a, b) => a - b)
            .join(',')
        : '';
    const nextMarkSig = compiledDecorations.markSignature;
    const runtimeRefreshChanged =
      runtimeDecoRefreshSeqRef.current !== prevRuntimeDecoRefreshSeqRef.current;
    prevRuntimeDecoRefreshSeqRef.current = runtimeDecoRefreshSeqRef.current;
    if (prevDecoBlocksKeyRef.current === null) {
      prevDecoBlocksKeyRef.current = nextKey;
      prevMarkSigRef.current = nextMarkSig;
      if (nextKey === '' && nextMarkSig === '' && !runtimeRefreshChanged) {
        return undefined;
      }
    } else {
      const blocksChanged = nextKey !== prevDecoBlocksKeyRef.current;
      const marksChanged = nextMarkSig !== prevMarkSigRef.current;
      if (!blocksChanged && !marksChanged && !runtimeRefreshChanged) {
        return undefined;
      }
      prevDecoBlocksKeyRef.current = nextKey;
      prevMarkSigRef.current = nextMarkSig;
    }
    if (isComposingRef.current) return undefined;
    return loadedViewOverlaysMod?.flushDecoratedEditable({
      editor,
      el: internalEditableRef.current,
      handle: handleRef.current,
      inactiveSelectionActive:
        inactiveSelectionVisible || inactiveSelectionStore.getSnapshot(),
      inactiveSelectionJustCleared,
      pointerDownInEditable: pointerDownInEditableRef.current,
      root,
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

  useLayoutEffect(
    () =>
      subscribeEditorViewState(editor, () => {
        externalTextRuntime.refreshAll();
        bumpRender((v) => v + 1);
      }),
    [editor, externalTextRuntime]
  );
  const isViewEditor = Boolean(EDITOR_INTERNALS.get(editor)?.isView);
  const hasAuthoredPort = Boolean(editor.getPort(AuthoredPolicyPort));
  useEffect(() => {
    if ((!isViewEditor && !hasAuthoredPort) || loadedCrossRootMod) {
      return undefined;
    }
    let active = true;
    void loadCrossRootRuntimeModule().then(() => {
      if (active) bumpRender((v) => v + 1);
    });
    return () => {
      active = false;
    };
  }, [editor, hasAuthoredPort, isViewEditor]);

  const isAuthoredPreviewView = Boolean(
    renderTick >= 0 &&
    (() => {
      if (!isViewEditor) return false;
      if (loadedCrossRootMod) {
        const va = loadedCrossRootMod.getEditorViewAuthored(editor);
        return va && 'preview' in va && va.preview !== undefined;
      }
      return isEditorViewPreviewFallback(editor);
    })()
  );
  const ownDomHostPortRef = useRef<unknown>(null);
  const editorControls = EDITOR_INTERNALS.get(editor);
  const editorIsReadOnly = editorControls?.isReadOnly
    ? editorControls.isReadOnly(ownDomHostPortRef.current ?? undefined)
    : editor.read.readOnly() || editor.read.view.isReadOnly();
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
    const baseElement = domSpec?.element;
    const baseLeaf = domSpec?.leaf;
    const baseDeco = domSpec?.decorateTextLeaf;
    const runtimeDeco =
      loadedViewOverlaysMod?.createPlateRuntimeDecorateTextLeaf(editor, root);
    const elementFn: DOMSpec['element'] =
      (hasStaticRenderElement || hasStaticRegistryComponent) &&
      loadedLegacyRenderersMod
        ? loadedLegacyRenderersMod.buildLegacyElementSpecFn(
            editor,
            () => renderElement
          )
        : hasStaticRenderElement
          ? (el, path) =>
              resolveRenderElementDomSpec(el, path, renderElement, editor) ??
              editor.kit.domElementSpecs.get(el.type)?.(el, path) ?? {
                tag: editor.kit.schema.isInline(el.type) ? 'span' : 'div',
              }
          : baseElement;
    const leafFn: DOMSpec['leaf'] =
      hasCustomLeafRenderer && loadedLegacyRenderersMod
        ? loadedLegacyRenderersMod.buildLegacyLeafSpecFn(
            () => baseLeaf,
            () => renderLeaf,
            () => renderText
          )
        : baseLeaf;
    const decorateFn: DOMSpec['decorateTextLeaf'] = hasMarkDecoSources
      ? (leaf, path) => {
          const markSpans = compiledDecorations.markSpansByLeafPath.get(
            path.join(',')
          );
          const extraBase = baseDeco ? baseDeco(leaf, path) : undefined;
          const extraRuntime =
            !baseDeco && runtimeDeco ? runtimeDeco(leaf, path) : undefined;
          const inherited = extraBase ?? extraRuntime;
          if (!markSpans || markSpans.length === 0) return inherited ?? [];
          if (!inherited || inherited.length === 0) return markSpans;
          return [...inherited, ...markSpans];
        }
      : baseDeco;
    return {
      ...domSpec,
      ...(decorateFn ? { decorateTextLeaf: decorateFn } : {}),
      ...(elementFn ? { element: elementFn } : {}),
      ...(leafFn ? { leaf: leafFn } : {}),
    };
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
          restoreStaticHoleLazy(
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
        cachedHasLiveNodeWrappers =
          collectNodeWrapperDescriptors(editor, 'wrapNode').length > 0 ||
          collectNodeWrapperDescriptors(editor, 'wrapNodeChildren').length > 0;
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
        if (
          preservedActivityHolesRef.current.holes.size === 0 &&
          preRenderedHolesRef.current.holes.size === 0
        ) {
          return hole;
        }
        const preserved =
          preservedActivityHolesRef.current.editor === editor &&
          preservedActivityHolesRef.current.root === root
            ? preservedActivityHolesRef.current.holes.get(hole.key)
            : undefined;
        if (preserved) {
          preservedActivityHolesRef.current.holes.delete(hole.key);
          if (
            preserved.container !== hole.container &&
            hole.container.parentNode
          ) {
            hole.container.replaceWith(preserved.container);
            (hole as { container: HTMLElement }).container =
              preserved.container;
          }
          clearedEagerContainersRef.current.add(preserved.container);
          return hole;
        }
        const pre =
          preRenderedHolesRef.current.editor === editor &&
          preRenderedHolesRef.current.root === root
            ? preRenderedHolesRef.current.holes.get(hole.key)
            : undefined;
        if (
          pre &&
          pre.container !== hole.container &&
          hole.container.parentNode
        ) {
          preRenderedHolesRef.current.holes.delete(hole.key);
          hole.container.replaceWith(pre.container);
          (hole as { container: HTMLElement }).container = pre.container;
          clearedEagerContainersRef.current.add(pre.container);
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
        if (isVoidNode) {
          if (hostEl.getAttribute('data-editor-void') !== 'true') {
            hostEl.setAttribute('data-editor-void', 'true');
          }
        } else if (hostEl.hasAttribute('data-editor-void')) {
          hostEl.removeAttribute('data-editor-void');
        }
        if (isInlineNode) {
          if (hostEl.getAttribute('data-editor-inline') !== 'true') {
            hostEl.setAttribute('data-editor-inline', 'true');
          }
        } else if (hostEl.hasAttribute('data-editor-inline')) {
          hostEl.removeAttribute('data-editor-inline');
        }
        if (isVoidNode && !isInlineNode && !effectiveReadOnlyRef.current) {
          if (hostEl.getAttribute('draggable') !== 'true') {
            hostEl.setAttribute('draggable', 'true');
          }
        } else if (hostEl.hasAttribute('draggable')) {
          hostEl.removeAttribute('draggable');
        }
        syncWidgetHostElementAttrFast(hole, editor, isLegacy);
        if (!isLegacy) syncedHostSig.set(hostEl, sig);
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
            loadedLegacyRenderersMod?.detachHiddenTableWrapper(hole.contentDOM);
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
        if (loadedCrossRootMod) {
          loadedCrossRootMod.setEditorViewComposing(editor, true);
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
        loadedCrossRootMod?.setEditorViewComposing(editor, false);
        if (hasLivePlaceholderUi()) {
          setIsComposingPlaceholder(false);
        }
        if (pendingPlaceholderFlush) {
          pendingPlaceholderFlush = false;
          queueMicrotask(() => {
            if (!isComposingRef.current && handleRef.current === handle) {
              handle.flush();
              syncNativeInjectNodePropsRef.current?.(true);
            }
          });
        }
        if (isPreviewOnlyRef.current) {
          queueMicrotask(() => {
            if (handleRef.current === handle) {
              handle.flush();
              syncNativeInjectNodePropsRef.current?.(true);
            }
          });
        }
        if (pendingDecoRefreshRef.current) {
          pendingDecoRefreshRef.current = false;
          setTimeout(() => {
            if (!isComposingRef.current && handleRef.current === handle) {
              bumpDecoVersion((v) => v + 1);
            }
          }, 0);
        }
      };

      const isEmptyOrVoidOnlyDoc = (): boolean => {
        const blocks = editor.read.children(root);
        if (blocks.length === 0) return true;
        return blocks.every(
          (b) =>
            (isElementNode(b) && editor.kit.schema.isVoid(b.type)) ||
            isStruckAuthoredNode(b)
        );
      };

      const insertIntoEmptyOrVoidOnlyDoc = (
        text: string,
        origin: string
      ): void => {
        if (!text) return;
        const normRoot = root === 'main' ? undefined : root;
        editor.tx(
          (tx) => {
            tx.text.insert(text, { root: normRoot });
            const after = tx.children(normRoot);
            if (after.length === 0) {
              tx.insertNodes(
                [],
                0,
                [{ children: [{ text }], type: 'paragraph' }],
                normRoot
              );
              const pt: Point = { offset: text.length, path: [0, 0] };
              tx.setSelection({
                anchor: pt,
                focus: pt,
                kind: 'text',
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              });
            }
          },
          { origin }
        );
      };

      const onEmptyDocBeforeInput = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          isPreviewOnlyRef.current ||
          isComposingRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const ie = rawEv as InputEvent;
        if (
          ie.inputType !== 'insertText' ||
          typeof ie.data !== 'string' ||
          ie.data.length === 0
        ) {
          return;
        }
        if (!isEmptyOrVoidOnlyDoc()) return;
        // native-override: route text insertion into empty or void-only document through model transaction
        ie.preventDefault();
        ie.stopImmediatePropagation();
        insertIntoEmptyOrVoidOnlyDoc(ie.data, 'input:insertText');
      };

      const onEmptyDocPaste = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          isPreviewOnlyRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        if (!isEmptyOrVoidOnlyDoc()) return;
        const ce = rawEv as ClipboardEvent;
        const html = ce.clipboardData?.getData('text/html') ?? '';
        if (html.includes('data-editor-fragment=')) return;
        const plain = ce.clipboardData?.getData('text/plain') ?? '';
        if (!plain) return;
        // native-override: route plain-text paste into empty or void-only document through model transaction
        ce.preventDefault();
        insertIntoEmptyOrVoidOnlyDoc(plain, 'clipboard:paste');
      };

      const viewRootKey = root ?? 'main';
      const normViewRoot = root === 'main' ? undefined : root;
      const unregisterRootEditable = registerMountedRootEditable(
        editor,
        viewRootKey,
        el
      );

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

      const isEventOwnedByThisEditable = (
        target: EventTarget | null
      ): boolean => isEventOwnedByEditable(el, target);

      let contractDisposed = false;
      let crossRootCtrl:
        | import('./cross-root-runtime').CrossRootController
        | null = null;
      let crossRootAttachRequested = false;
      let attachCrossRootDomPortBridgesRef: (() => void) | null = null;

      const shouldActivateCrossRoot = (): boolean => {
        if (normViewRoot !== undefined) return true;
        if (EDITOR_INTERNALS.get(editor)?.isView) return true;
        const { roots } = editor.read.value();
        if (roots && Object.keys(roots).length > 0) return true;
        if (getMountedRootKeys(editor).size > 1) return true;
        if (readProjectedViewSelection(editor) !== null) return true;
        return false;
      };

      const attachCrossRootNow = (mod: CrossRootRuntimeModule) => {
        if (contractDisposed || crossRootCtrl) return;
        crossRootCtrl = mod.attachCrossRootController({
          clearNativeSelectionInEditable,
          editor,
          effectiveReadOnlyRef,
          el,
          getContractDisposed: () => contractDisposed,
          getSuppressProjectedSelChange: () => suppressProjectedSelChange,
          isComposingRef,
          normViewRoot,
          root,
          setSuppressProjectedSelChange: (next) => {
            suppressProjectedSelChange = next;
          },
          viewRootKey,
        });
        attachCrossRootDomPortBridgesRef?.();
      };

      const ensureCrossRootAttached = () => {
        if (contractDisposed || crossRootCtrl) return;
        if (loadedCrossRootMod) {
          attachCrossRootNow(loadedCrossRootMod);
          return;
        }
        if (crossRootAttachRequested) return;
        crossRootAttachRequested = true;
        void loadCrossRootRuntimeModule().then((mod) => {
          attachCrossRootNow(mod);
        });
      };

      if (shouldActivateCrossRoot()) {
        ensureCrossRootAttached();
      }
      const unsubCrossRootMountedRoots = subscribeMountedRoots(editor, () => {
        if (!crossRootCtrl && shouldActivateCrossRoot()) {
          ensureCrossRootAttached();
        }
      });
      const unsubCrossRootViewSel = subscribeProjectedViewSelection(
        editor,
        () => {
          if (!crossRootCtrl && readProjectedViewSelection(editor) !== null) {
            ensureCrossRootAttached();
          }
        }
      );

      let decoHandlersCtrl:
        | import('./view-overlays').DecoAndAuthoredHandlersController
        | null = null;
      let decoHandlersAttachRequested = false;

      const shouldActivateDecoHandlers = (): boolean =>
        Boolean(
          isPreviewOnlyRef.current ||
          editor.getPort(AuthoredPolicyPort) ||
          decorationSourcesRef.current.length > 0 ||
          (Array.isArray(editor._runtimeDecorators) &&
            editor._runtimeDecorators.length > 0) ||
          propsRef.current.decorations !== undefined
        );

      const attachDecoHandlersNow = (mod: ViewOverlaysModule) => {
        if (contractDisposed || decoHandlersCtrl) return;
        decoHandlersCtrl = mod.attachDecoAndAuthoredHandlers({
          compiledDecorationsRef,
          editor,
          effectiveReadOnlyRef,
          el,
          getContractDisposed: () => contractDisposed,
          isComposingRef,
          isPreviewOnlyRef,
          root,
        });
      };

      const ensureDecoHandlersAttached = () => {
        if (contractDisposed || decoHandlersCtrl) return;
        if (loadedViewOverlaysMod) {
          attachDecoHandlersNow(loadedViewOverlaysMod);
          return;
        }
        if (decoHandlersAttachRequested) return;
        decoHandlersAttachRequested = true;
        void loadViewOverlaysModule().then((mod) => {
          attachDecoHandlersNow(mod);
        });
      };

      if (shouldActivateDecoHandlers()) {
        ensureDecoHandlersAttached();
      }

      const onLazyVoidHistoryKeyDown = (rawEv: Event) => {
        if (decoHandlersCtrl) return;
        if (rawEv.defaultPrevented || effectiveReadOnlyRef.current) return;
        const ev = rawEv as KeyboardEvent;
        if (!ev.metaKey && !ev.ctrlKey) return;
        const k = ev.key.toLowerCase();
        if (k !== 'z' && k !== 'y') return;
        if (rawEv.target === el) return;
        if (loadedViewOverlaysMod) {
          attachDecoHandlersNow(loadedViewOverlaysMod);
          const attached = decoHandlersCtrl as
            | import('./view-overlays').DecoAndAuthoredHandlersController
            | null;
          attached?.runVoidHistoryKeyDown(rawEv);
        } else {
          ensureDecoHandlersAttached();
        }
      };

      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- React 19 ref callback returns cleanup removing all attached listeners on unmount
      el.addEventListener('compositionstart', onDecoCompositionStart, true);
      el.addEventListener('beforeinput', onEmptyDocBeforeInput, true);
      el.addEventListener('paste', onEmptyDocPaste, true);
      el.addEventListener('keydown', onLazyVoidHistoryKeyDown);

      let cachedRuntimeDecoLeaf: DOMSpec['decorateTextLeaf'] | null | undefined;
      const getRuntimeDecorateTextLeaf = () => {
        if (cachedRuntimeDecoLeaf !== undefined) return cachedRuntimeDecoLeaf;
        if (!loadedViewOverlaysMod) return null;
        cachedRuntimeDecoLeaf =
          loadedViewOverlaysMod.createPlateRuntimeDecorateTextLeaf(
            editor,
            root
          ) ?? null;
        return cachedRuntimeDecoLeaf;
      };
      const hasAnyDecoProp = propsRef.current.decorations !== undefined;
      const combinedDecorateTextLeaf: NonNullable<
        DOMSpec['decorateTextLeaf']
      > = (leaf, path) => {
        if (externalTextRuntime.hasEntryAtLeafPath(path)) {
          return [];
        }
        const markSpans =
          compiledDecorationsRef.current.markSpansByLeafPath.get(
            path.join(',')
          );
        const baseDeco = propsRef.current.domSpec?.decorateTextLeaf;
        const runtimeDeco = getRuntimeDecorateTextLeaf();
        const inherited = baseDeco
          ? baseDeco(leaf, path)
          : runtimeDeco
            ? runtimeDeco(leaf, path)
            : undefined;
        if (!markSpans || markSpans.length === 0) {
          return inherited ?? [];
        }
        if (!inherited || inherited.length === 0) {
          return markSpans;
        }
        return [...inherited, ...markSpans];
      };
      const liveDomSpecBase: DOMSpec = {
        ...propsRef.current.domSpec,
        ...((hasStaticRenderElement || hasStaticRegistryComponent) &&
        !propsRef.current.domSpec?.element &&
        (loadedLegacyRenderersMod ||
          getRenderElementDomSpecFn(propsRef.current.renderElement) !== null)
          ? {
              element: loadedLegacyRenderersMod
                ? loadedLegacyRenderersMod.buildLegacyElementSpecFn(
                    editor,
                    () => propsRef.current.renderElement
                  )
                : (elNode, path) => {
                    if (loadedLegacyRenderersMod) {
                      return loadedLegacyRenderersMod.buildLegacyElementSpecFn(
                        editor,
                        () => propsRef.current.renderElement
                      )(elNode, path);
                    }
                    return (
                      resolveRenderElementDomSpec(
                        elNode,
                        path,
                        propsRef.current.renderElement,
                        editor
                      ) ??
                      editor.kit.domElementSpecs.get(elNode.type)?.(
                        elNode,
                        path
                      ) ?? {
                        tag: editor.kit.schema.isInline(elNode.type)
                          ? 'span'
                          : 'div',
                      }
                    );
                  },
            }
          : {}),
        ...(hasCustomLeafRenderer && loadedLegacyRenderersMod
          ? {
              leaf: loadedLegacyRenderersMod.buildLegacyLeafSpecFn(
                () => propsRef.current.domSpec?.leaf,
                () => propsRef.current.renderLeaf,
                () => propsRef.current.renderText
              ),
            }
          : {}),
      };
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
      const detachExternalText = externalTextRuntime.attach(
        el,
        foreignSurfaces
      );
      externalTextRuntime.setReadOnly(effectiveReadOnlyRef.current);
      externalTextRuntime.setRuntimeDecorationReader(
        (leaf, path) =>
          loadedViewOverlaysMod?.createExternalRuntimeDecorationReader(
            editor,
            root
          )?.(leaf, path) ?? []
      );
      externalTextRuntime.setDecorations(
        compiledDecorationsRef.current.externalDecorationsByLeafPath
      );

      const unregisterDecoMarker =
        propsRef.current.decorations !== undefined
          ? registerViewDecorationMarker(editor)
          : null;

      const isScrollableOverflow = (ov: string | undefined): boolean =>
        ov === 'auto' || ov === 'scroll' || ov === 'overlay';
      const findNearestScrollAncestor = (): HTMLElement | undefined => {
        const win = el.ownerDocument.defaultView;
        if (!win?.getComputedStyle) return undefined;
        let cur: HTMLElement | null = el.parentElement;
        while (
          cur &&
          cur !== el.ownerDocument.body &&
          cur !== el.ownerDocument.documentElement
        ) {
          if (isScrollableOverflow(win.getComputedStyle(cur).overflowY)) {
            return cur;
          }
          cur = cur.parentElement;
        }
        return undefined;
      };
      const propScrollContainer = propsRef.current.scrollContainer;
      let resolvedScrollContainer: HTMLElement | null | undefined =
        propScrollContainer;
      if (propScrollContainer === undefined) {
        if (effectiveVirtualize) {
          const computedOvY =
            el.ownerDocument.defaultView?.getComputedStyle?.(el)?.overflowY;
          const nearestScrollAncestor = findNearestScrollAncestor();
          const isElScrollable =
            isScrollableOverflow(computedOvY) &&
            (el.scrollHeight > el.clientHeight || !nearestScrollAncestor);
          resolvedScrollContainer = isElScrollable ? el : nearestScrollAncestor;
        } else if (isScrollableOverflow(el.style.overflowY)) {
          resolvedScrollContainer = el;
        }
      }

      if (
        preservedActivityHolesRef.current.editor === editor &&
        preservedActivityHolesRef.current.root === root &&
        Boolean(loadedCrossRootMod?.reviveEditorView(editor))
      ) {
        const controls = EDITOR_INTERNALS.get(editor);
        const editorRo = controls?.isReadOnly
          ? controls.isReadOnly(ownDomHostPortRef.current ?? undefined)
          : editor.read.readOnly() || editor.read.view.isReadOnly();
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

      const handle = mountEditor(el, editor, {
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
          hasWidgetComponent: (nodeEl) =>
            Boolean(
              propsRef.current.renderElement ||
              hasLivePlaceholderUi() ||
              (propsRef.current.renderVoid &&
                editor.kit.schema.isVoid(nodeEl.type)) ||
              compiledDecorationsRef.current.decoratedBlockIndices.size > 0 ||
              getLiveWidgetMap().has(nodeEl.type) ||
              (propsRef.current.renderUnknownElement &&
                Boolean(
                  loadedLegacyRenderersMod?.isUnknownPreservedElement(
                    editor,
                    nodeEl
                  )
                )) ||
              isValidReactComponent(editor.kit.components?.get(nodeEl.type))
            ),
          hasWidgets: () =>
            getLiveWidgetMap().size > 0 ||
            Boolean(editor.kit.components?.size) ||
            Boolean(propsRef.current.renderElement) ||
            hasLivePlaceholderUi() ||
            Boolean(propsRef.current.renderVoid) ||
            Boolean(propsRef.current.renderUnknownElement) ||
            compiledDecorationsRef.current.decoratedBlockIndices.size > 0 ||
            cachedHasLiveNodeWrappers,
          isWidgetElement: (nodeEl, path) => {
            const resolvedPath = path ?? [0];
            if (
              shouldSkipTableChildWidgetHole(
                editor,
                nodeEl,
                resolvedPath,
                root,
                getLiveWidgetMap().has('table') ||
                  Boolean(propsRef.current.renderElement)
              )
            ) {
              return false;
            }
            if (
              getLiveWidgetMap().has(nodeEl.type) ||
              (hasLivePlaceholderUi() &&
                resolvedPath.length === 1 &&
                resolvedPath[0] === 0 &&
                isSingleEmptyDefaultBlock(editor, root) &&
                !nodeEl.children.some(isElementNode)) ||
              (propsRef.current.renderVoid &&
                editor.kit.schema.isVoid(nodeEl.type)) ||
              (propsRef.current.renderUnknownElement &&
                Boolean(
                  loadedLegacyRenderersMod?.isUnknownPreservedElement(
                    editor,
                    nodeEl
                  )
                )) ||
              (resolvedPath.length === 1 &&
                compiledDecorationsRef.current.decoratedBlockIndices.has(
                  resolvedPath[0]
                )) ||
              Boolean(
                loadedLegacyRenderersMod?.hasMatchingNodeWrapper(
                  editor,
                  nodeEl,
                  resolvedPath
                )
              )
            ) {
              return true;
            }
            if (
              hasDynamicDomSpecRegistryComponent(editor.kit) &&
              isDynamicDomSpecNull(editor, nodeEl, resolvedPath)
            ) {
              return true;
            }
            if (loadedLegacyRenderersMod) {
              return loadedLegacyRenderersMod.isLegacyRegistryOrRenderWidgetElement(
                editor,
                nodeEl,
                resolvedPath,
                propsRef.current.renderElement,
                Boolean(propsRef.current.domSpec?.element)
              );
            }
            const curRenderEl = propsRef.current.renderElement;
            if (
              !curRenderEl ||
              getRenderElementDomSpecFn(curRenderEl) === null
            ) {
              return false;
            }
            if (propsRef.current.domSpec?.element) return true;
            return (
              resolveRenderElementDomSpec(
                nodeEl,
                resolvedPath,
                curRenderEl,
                editor
              ) === null
            );
          },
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
          onHoleUpdated: (hole) => {
            if (
              !dirtyStructural &&
              latestSyncedHolesRef.current.editor === editor
            ) {
              const prev = latestSyncedHolesRef.current.map.get(hole.key);
              if (
                prev &&
                isCleanContentWidgetStable(
                  prev,
                  hole,
                  getLiveWidgetMap(),
                  needsLegacyRenderersRef.current ||
                    Boolean(propsRef.current.renderUnknownElement) ||
                    Boolean(propsRef.current.renderVoid) ||
                    hasLivePlaceholderUi() ||
                    compiledDecorationsRef.current.hasAny
                )
              ) {
                return;
              }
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
            const hasLegacyOrOverlay =
              needsLegacyRenderersRef.current ||
              Boolean(propsRef.current.renderUnknownElement) ||
              Boolean(propsRef.current.renderVoid) ||
              hasLivePlaceholderUi() ||
              compiledDecorationsRef.current.hasAny;
            if (canCheckFast && dirtyUpdatedHoles.length > 0) {
              let allFast = true;
              for (const v of dirtyUpdatedHoles) {
                const p = prevMap.get(v.key);
                if (
                  nextHoles.get(v.key) !== v ||
                  !p ||
                  p.container !== v.container ||
                  p.node.type !== v.node.type ||
                  !mountedContainers.has(v.container)
                ) {
                  allFast = false;
                  break;
                }
              }
              if (allFast) {
                const liveMap = latestSyncedHolesRef.current.map;
                const notified = dirtyUpdatedHoles.splice(0);
                let needsPortalStateSync = false;
                for (const v of notified) {
                  const p = liveMap.get(v.key);
                  if (
                    p &&
                    isCleanContentWidgetStable(
                      p,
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
                  isCleanContentWidgetStable(
                    p,
                    v,
                    liveWidgetMap,
                    hasLegacyOrOverlay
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
            if (
              propsRef.current.renderElement ||
              (!propsRef.current.domSpec?.element &&
                Boolean(
                  loadedLegacyRenderersMod?.hasPureStaticRegistryComponent(
                    editor.kit
                  )
                )) ||
              hasDynamicDomSpecRegistryComponent(editor.kit) ||
              propsRef.current.renderVoid ||
              propsRef.current.renderUnknownElement ||
              compiledDecorationsRef.current.decoratedBlockIndices.size > 0 ||
              cachedHasLiveNodeWrappers
            ) {
              return undefined;
            }
            return cachedLiveTypes;
          },
        },
      });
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
        loadedViewOverlaysMod?.restorePageGaps(el, gaps);
      }
      if (
        preRenderedHolesRef.current.editor === editor &&
        preRenderedHolesRef.current.root === root
      ) {
        preRenderedHolesRef.current.holes.clear();
      }
      if (
        preservedActivityHolesRef.current.editor === editor &&
        preservedActivityHolesRef.current.root === root
      ) {
        preservedActivityHolesRef.current.holes.clear();
      }
      // Register compositionend in bubble phase after mountEditor so dom/input.ts commits composition first
      el.addEventListener('compositionend', onDecoCompositionEnd, false);

      const activateLazyWidgetsAtSelection = () => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text' || sel.root !== root) return;
        const liveMap = getLiveWidgetMap();
        const holes = liveMap.size > 0 ? handle.getActiveHoles?.() : undefined;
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

      let unmountedCtrl:
        | import('./unmounted-boundary-runtime').UnmountedBoundaryController
        | null = null;
      let unmountedAttachRequested = false;

      const shouldActivateUnmounted = (): boolean => {
        if (effectiveVirtualize || isPagedVirtualized) return true;
        if (propsRef.current.viewport !== undefined) return true;
        if (hiddenBoundaryRegistry.entries.size > 0) return true;
        if (
          typeof process !== 'undefined' &&
          process.env?.NODE_ENV !== 'production' &&
          typeof propsRef.current.renderElement === 'function'
        ) {
          return true;
        }
        return false;
      };

      const attachUnmountedNow = (mod: UnmountedBoundaryRuntimeModule) => {
        if (contractDisposed || unmountedCtrl) return;
        unmountedCtrl = mod.attachUnmountedBoundaryController({
          clearNativeSelectionInEditable,
          compiledDecorationsRef,
          editor,
          effectiveReadOnlyRef,
          el,
          externalTextRuntime,
          getContractDisposed: () => contractDisposed,
          getLiveWidgetMap,
          getSuppressProjectedSelChange: () => suppressProjectedSelChange,
          handle,
          hiddenBoundaryRegistry,
          isComposingRef,
          isPagedVirtualized,
          normViewRoot,
          pagedWidgetPinsRef,
          paginationBridgeRef,
          propsRef,
          resolvedScrollContainer,
          root,
          setSuppressProjectedSelChange: (next) => {
            suppressProjectedSelChange = next;
          },
          viewRootKey,
        });
      };

      const ensureUnmountedAttached = () => {
        if (contractDisposed || unmountedCtrl) return;
        if (loadedUnmountedMod) {
          attachUnmountedNow(loadedUnmountedMod);
          return;
        }
        if (unmountedAttachRequested) return;
        unmountedAttachRequested = true;
        void loadUnmountedBoundaryRuntimeModule().then((mod) => {
          attachUnmountedNow(mod);
        });
      };

      if (shouldActivateUnmounted()) {
        ensureUnmountedAttached();
      }
      const unsubLazyBoundaryTrigger = hiddenBoundaryRegistry.subscribe(() => {
        if (!unmountedCtrl && hiddenBoundaryRegistry.entries.size > 0) {
          ensureUnmountedAttached();
        }
      });
      let savedEditableSelection: Selection | null = null;
      const onRootFocusRecord = () => {
        if (!isOwnFocusedEditable(el)) return;
        recordFocusedRootEditable(editor, viewRootKey, el);
        if (loadedCrossRootMod && !pointerDownInEditableRef.current) {
          loadedCrossRootMod.handleMultiViewRootFocus({
            editor,
            el,
            getContractDisposed: () => contractDisposed,
            getSavedEditableSelection: () => savedEditableSelection,
            pointerDownInEditable: pointerDownInEditableRef.current,
            setSavedEditableSelection: (next) => {
              savedEditableSelection = next;
            },
            viewRootKey,
          });
        } else if (!pointerDownInEditableRef.current) {
          const curSel = editor.read.selection();
          if (
            curSel &&
            curSel.kind === 'text' &&
            (curSel.root ?? 'main') === viewRootKey
          ) {
            const domSel = el.ownerDocument.getSelection();
            const domInThisEditable = Boolean(
              domSel &&
              domSel.rangeCount > 0 &&
              domSel.anchorNode &&
              domSel.focusNode &&
              el.contains(domSel.anchorNode) &&
              el.contains(domSel.focusNode)
            );
            if (!domInThisEditable) {
              handle.syncSelectionToDOM?.();
            }
          }
        }
      };
      const onRootPointerDownRecord = (rawEv: Event) => {
        const ev = rawEv as PointerEvent;
        if (ev.shiftKey) return;
        const targetEl =
          rawEv.target instanceof Element
            ? rawEv.target
            : rawEv.target instanceof Node
              ? rawEv.target.parentElement
              : null;
        if (
          targetEl &&
          (targetEl.tagName === 'BUTTON' ||
            targetEl.tagName === 'INPUT' ||
            targetEl.tagName === 'TEXTAREA' ||
            targetEl.tagName === 'SELECT')
        ) {
          return;
        }
        if (!isEventOwnedByThisEditable(rawEv.target)) return;
        if (
          targetEl?.closest(
            'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
          )
        ) {
          return;
        }
        const ceFalse = targetEl?.closest('[contenteditable="false"]');
        if (ceFalse && ceFalse !== el && el.contains(ceFalse)) {
          return;
        }
        recordFocusedRootEditable(editor, viewRootKey, el);
      };
      const onRootBlurSaveSelection = () => {
        const curSel = editor.read.selection();
        if (curSel && (curSel.root ?? 'main') === viewRootKey) {
          saveRootSelection(editor, viewRootKey, curSel);
          savedEditableSelection = curSel;
        }
      };
      MOUNTED_HANDLE_BY_EDITABLE.set(el, handle);
      const initiallyFocused = isOwnFocusedEditable(el);
      if (initiallyFocused) {
        recordFocusedRootEditable(editor, viewRootKey, el);
      }
      el.addEventListener('focus', onRootFocusRecord);
      el.addEventListener('pointerdown', onRootPointerDownRecord, true);
      el.addEventListener('blur', onRootBlurSaveSelection);
      activateLazyWidgetsAtSelection();
      externalTextRuntime.setHandle(handle);

      // Register nodeSelectionFocus + inactive-selection + root focus tracking + DOMHostPort external-text/nodeSelectionFocus bridges
      NODE_SELECTION_FOCUS_BY_EDITABLE.set(el, () =>
        resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus)
      );
      let unregisterInactiveSel: (() => void) | null = null;
      let inactiveCoord:
        | import('./plate-view-shared').InactiveSelectionCoordinator
        | null = null;
      let inactiveCoordRequested = false;

      const ensureInactiveCoordinator = ():
        | import('./plate-view-shared').InactiveSelectionCoordinator
        | null => {
        if (inactiveCoord) return inactiveCoord;
        if (loadedViewOverlaysMod) {
          inactiveCoord = loadedViewOverlaysMod.getInactiveSelectionCoordinator(
            el.ownerDocument
          );
          unregisterInactiveSel = inactiveCoord.register(
            inactiveSelectionStore
          );
          return inactiveCoord;
        }
        if (!inactiveCoordRequested) {
          inactiveCoordRequested = true;
          void loadViewOverlaysModule().then((mod) => {
            if (contractDisposed || inactiveCoord) return;
            inactiveCoord = mod.getInactiveSelectionCoordinator(
              el.ownerDocument
            );
            unregisterInactiveSel = inactiveCoord.register(
              inactiveSelectionStore
            );
          });
        }
        return null;
      };

      let checkedKeepSelVisible = false;
      const checkKeepSelectionVisibleInDoc = () => {
        if (checkedKeepSelVisible || inactiveCoord || inactiveCoordRequested) {
          return;
        }
        checkedKeepSelVisible = true;
        if (
          el.ownerDocument.querySelector?.(
            '[data-editor-keep-selection-visible]'
          )
        ) {
          ensureInactiveCoordinator();
        }
      };
      if (initiallyFocused) {
        checkKeepSelectionVisibleInDoc();
      }

      const inactiveCoordinator = {
        resolveBlur: (
          store: import('./plate-view-shared').InactiveSelectionStore,
          relatedTarget: EventTarget | null
        ) => {
          if (inactiveCoord) {
            inactiveCoord.resolveBlur(store, relatedTarget);
            return;
          }
          if (keepsSelectionVisibleTarget(relatedTarget)) {
            store.setVisible(true);
            void loadViewOverlaysModule().then(() => {
              if (contractDisposed) return;
              const coord = ensureInactiveCoordinator();
              coord?.resolveBlur(store, relatedTarget);
            });
          }
        },
        setVisible: (
          store: import('./plate-view-shared').InactiveSelectionStore,
          visible: boolean
        ) => {
          if (inactiveCoord) {
            inactiveCoord.setVisible(store, visible);
          } else if (!visible) {
            store.setVisible(false);
          } else {
            store.setVisible(true);
            ensureInactiveCoordinator();
          }
        },
      };
      const isNonEditableOrEmbeddedControl = (targetEl: Element): boolean => {
        if (targetEl === el) return false;
        const tag = targetEl.tagName;
        if (
          tag === 'BUTTON' ||
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT'
        ) {
          return true;
        }
        if (isInsideNonEditableDescendant(el, targetEl)) return true;
        if (keepsSelectionVisibleTarget(targetEl)) return true;
        const matchedControl = targetEl.closest(
          'button, input, textarea, select, [role="button"], [role="option"], [data-editor-ai-menu-host]'
        );
        return Boolean(
          matchedControl && matchedControl !== el && el.contains(matchedControl)
        );
      };
      const isTargetWithinThisEditable = (
        target: EventTarget | null
      ): boolean => {
        if (!(target instanceof Node)) return false;
        const targetEl =
          target instanceof Element ? target : target.parentElement;
        if (!targetEl) return false;
        const nsfSpec = propsRef.current.nodeSelectionFocus;
        if (nsfSpec) {
          const nsf = resolveNodeSelectionFocusElement(nsfSpec);
          if (nsf && (targetEl === nsf || nsf.contains(targetEl))) {
            return true;
          }
        }
        if (targetEl === el) return true;
        const tag = targetEl.tagName;
        if (
          tag === 'BUTTON' ||
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT'
        ) {
          return false;
        }
        if (
          el.contains(targetEl) &&
          targetEl.closest('[data-editor="true"]') === el &&
          !isNonEditableOrEmbeddedControl(targetEl)
        ) {
          return true;
        }
        return false;
      };
      const appliedNativeNodeSelectionEls = new Set<HTMLElement>();
      const clearNativeNodeSelectionAttrs = () => {
        for (const prevEl of appliedNativeNodeSelectionEls) {
          if (!prevEl.hasAttribute('data-editor-widget')) {
            prevEl.removeAttribute('data-editor-selected');
            prevEl.removeAttribute('data-editor-selection-mode');
          }
        }
        appliedNativeNodeSelectionEls.clear();
      };
      const syncNativeNodeSelectionAttrs = () => {
        const sel = editor.read.selection();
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
                ? handle.getBlockElement(selPath[0])
                : null) ??
              (editor.api?.dom?.resolveDOMNode?.(selPath) as
                | HTMLElement
                | null
                | undefined) ??
              (candKey !== null && candKey !== undefined
                ? el.querySelector<HTMLElement>(
                    `[data-editor-node-key="${String(candKey)}"]`
                  )
                : null);
            if (
              !domNode ||
              !(domNode instanceof HTMLElement) ||
              !domNode.isConnected ||
              !el.contains(domNode) ||
              domNode.hasAttribute('data-editor-widget')
            ) {
              continue;
            }
            nextSelected.add(domNode);
            if (domNode.getAttribute('data-editor-selected') !== 'true') {
              domNode.setAttribute('data-editor-selected', 'true');
            }
            if (domNode.getAttribute('data-editor-selection-mode') !== 'node') {
              domNode.setAttribute('data-editor-selection-mode', 'node');
            }
          }
        }
        for (const prevEl of appliedNativeNodeSelectionEls) {
          if (!nextSelected.has(prevEl)) {
            if (!prevEl.hasAttribute('data-editor-widget')) {
              prevEl.removeAttribute('data-editor-selected');
              prevEl.removeAttribute('data-editor-selection-mode');
            }
            appliedNativeNodeSelectionEls.delete(prevEl);
          }
        }
        for (const nextEl of nextSelected) {
          appliedNativeNodeSelectionEls.add(nextEl);
        }
      };
      let nativeInjectCtrl:
        | import('./view-overlays').NativeInjectController
        | null = null;
      let nativeInjectRequested = false;
      const syncNativeInjectNodeProps = (syncKeyed = false) => {
        syncNativeNodeSelectionAttrs();
        const { injects } = editor.kit;
        if (!injects || injects.length === 0) {
          nativeInjectCtrl?.restore();
          return;
        }
        if (nativeInjectCtrl) {
          nativeInjectCtrl.sync(syncKeyed);
          return;
        }
        if (loadedViewOverlaysMod) {
          nativeInjectCtrl = loadedViewOverlaysMod.createNativeInjectController(
            {
              editor,
              el,
              handle,
              root,
              viewRootKey,
            }
          );
          nativeInjectCtrl.sync(syncKeyed);
          return;
        }
        if (!nativeInjectRequested) {
          nativeInjectRequested = true;
          void loadViewOverlaysModule().then((mod) => {
            if (contractDisposed || nativeInjectCtrl) return;
            nativeInjectCtrl = mod.createNativeInjectController({
              editor,
              el,
              handle,
              root,
              viewRootKey,
            });
            nativeInjectCtrl.sync(true);
          });
        }
      };
      const restoreNativeInjects = () => {
        nativeInjectCtrl?.restore();
      };

      let hadOwnFocus = el.ownerDocument.activeElement === el;
      const onOwnFocusIn = (rawEv: Event) => {
        if (!isTargetWithinThisEditable(rawEv.target)) return;
        checkKeepSelectionVisibleInDoc();
        const focusEl =
          rawEv.target instanceof Element
            ? rawEv.target
            : rawEv.target instanceof Node
              ? rawEv.target.parentElement
              : null;
        const nsf = resolveNodeSelectionFocusElement(
          propsRef.current.nodeSelectionFocus
        );
        const isNsfTarget = Boolean(
          focusEl && nsf && (focusEl === nsf || nsf.contains(focusEl))
        );
        const isNonEditableOrControl = Boolean(
          !isNsfTarget && focusEl && isNonEditableOrEmbeddedControl(focusEl)
        );
        if (!isNonEditableOrControl) {
          inactiveCoordinator.setVisible(inactiveSelectionStore, false);
          hadOwnFocus = true;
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
            hadOwnFocus = false;
          }
          inactiveCoordinator.resolveBlur(
            inactiveSelectionStore,
            ev.relatedTarget
          );
        }
        notifyRootFocusListeners(editor);
        syncNativeInjectNodeProps();
      };
      let detachNodeSelectionFocus: (() => void) | null = null;
      let nodeSelFocusRequested = false;
      const ensureNodeSelectionFocusAttached = () => {
        if (
          contractDisposed ||
          detachNodeSelectionFocus ||
          !propsRef.current.nodeSelectionFocus
        ) {
          return;
        }
        const attach = (mod: ViewOverlaysModule) => {
          if (contractDisposed || detachNodeSelectionFocus) return;
          detachNodeSelectionFocus = mod.attachNodeSelectionFocusHandlers({
            editor,
            el,
            getNodeSelectionFocus: () => propsRef.current.nodeSelectionFocus,
            inactiveCoordinator,
            inactiveSelectionStore,
            isTargetWithinThisEditable,
            setHadOwnFocus: (next) => {
              hadOwnFocus = next;
            },
            viewRootKey,
          });
        };
        if (loadedViewOverlaysMod) {
          attach(loadedViewOverlaysMod);
        } else if (!nodeSelFocusRequested) {
          nodeSelFocusRequested = true;
          void loadViewOverlaysModule().then(attach);
        }
      };
      const onEditablePointerDownTrack = (rawEv: Event) => {
        if (
          rawEv.target instanceof HTMLElement &&
          rawEv.target.tagName === 'BUTTON' &&
          rawEv.target.closest('[data-widget-portal="true"]') !== null &&
          rawEv.target.closest('[data-widget-content="true"]') === null
        ) {
          return;
        }
        if (isTargetWithinThisEditable(rawEv.target)) {
          pointerDownInEditableRef.current = true;
        }
      };
      const onDocPointerUpTrack = () => {
        pointerDownInEditableRef.current = false;
      };
      el.addEventListener('pointerdown', onEditablePointerDownTrack, true);
      el.addEventListener('mousedown', onEditablePointerDownTrack, true);
      el.ownerDocument.addEventListener('pointerup', onDocPointerUpTrack, true);
      el.ownerDocument.addEventListener(
        'pointercancel',
        onDocPointerUpTrack,
        true
      );
      el.ownerDocument.addEventListener('mouseup', onDocPointerUpTrack, true);
      el.addEventListener('focusin', onOwnFocusIn);
      el.addEventListener('focusout', onOwnFocusOut);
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
      const origPortBlur = domPortObj?.blur;
      const origPortFocus = domPortObj?.focus;
      const origPortIsFocused = domPortObj?.isFocused;
      const origPortRedrawBlocks = domPortObj?.redrawBlocks;
      const origPortReveal = domPortObj?.reveal;
      const origPortScrollIntoView = domPortObj?.scrollIntoView;
      let cleanupCrossRootDomPortBridges: (() => void) | null = null;
      const viewportGetter = () => propsRef.current.viewport;
      const modelEditorForViewport = unwrapModelEditorForRootFocus(editor);
      const viewportParentOwner =
        (editor as { readonly editor?: Editor }).editor ??
        EDITOR_INTERNALS.get(editor)?.parentEditor;
      const viewportOwners =
        viewportParentOwner &&
        viewportParentOwner !== editor &&
        viewportParentOwner !== modelEditorForViewport
          ? [viewportParentOwner, modelEditorForViewport]
          : [modelEditorForViewport];
      for (const owner of viewportOwners) {
        let viewportMapForOwner = MOUNTED_ROOT_VIEWPORTS.get(owner);
        if (!viewportMapForOwner) {
          viewportMapForOwner = new Map();
          MOUNTED_ROOT_VIEWPORTS.set(owner, viewportMapForOwner);
        }
        viewportMapForOwner.set(viewRootKey, viewportGetter);
      }
      const attachCrossRootDomPortBridgesIfReady = () => {
        if (
          contractDisposed ||
          cleanupCrossRootDomPortBridges ||
          !loadedCrossRootMod
        ) {
          return;
        }
        cleanupCrossRootDomPortBridges =
          loadedCrossRootMod.setupCrossRootDomPortBridges({
            editor,
            effectiveReadOnlyRef,
            el,
            getContractDisposed: () => contractDisposed,
            handle,
            normViewRoot,
            root,
            viewRootKey,
          });
      };
      attachCrossRootDomPortBridgesRef = attachCrossRootDomPortBridgesIfReady;
      if (loadedCrossRootMod && shouldActivateCrossRoot()) {
        attachCrossRootDomPortBridgesIfReady();
      } else if (shouldActivateCrossRoot()) {
        void loadCrossRootRuntimeModule().then(() => {
          attachCrossRootDomPortBridgesIfReady();
        });
      }
      const isSubView =
        Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor) &&
        !isNestedContentRoot;
      if (domPortObj && ownsDomPort) {
        if (origPortFocus) {
          domPortObj.focus = (focusOpts) => {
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
            if (needsMultiRootFocus && loadedCrossRootMod) {
              return loadedCrossRootMod.focusMultiRootOrNode({
                activateLazyWidgetsAtSelection,
                domPortObj,
                editor,
                el,
                focusOpts,
                isSubView,
                nodeSelectionFocus: propsRef.current.nodeSelectionFocus,
                origPortFocus,
                viewRootKey,
              });
            }
            activateLazyWidgetsAtSelection();
            const focused = origPortFocus(focusOpts);
            if (el.isConnected) {
              recordFocusedRootEditable(editor, viewRootKey, el);
              notifyRootFocusListeners(editor);
            }
            return focused;
          };
        }
        if (origPortBlur) {
          domPortObj.blur = () => {
            const active = el.ownerDocument.activeElement;
            const nsf = resolveNodeSelectionFocusElement(
              propsRef.current.nodeSelectionFocus
            );
            if (nsf && active && (active === nsf || nsf.contains(active))) {
              if (active instanceof HTMLElement) active.blur();
              else nsf.blur();
              notifyRootFocusListeners(editor);
              return;
            }
            origPortBlur();
          };
        }
        if (origPortIsFocused) {
          domPortObj.isFocused = () => {
            if (isSubView) {
              return origPortIsFocused();
            }
            const active = el.ownerDocument.activeElement;
            if (
              active &&
              active !== el &&
              el.contains(active) &&
              isInsideNonEditableDescendant(el, active)
            ) {
              const nsf = resolveNodeSelectionFocusElement(
                propsRef.current.nodeSelectionFocus
              );
              if (!(nsf && (active === nsf || nsf.contains(active)))) {
                return false;
              }
            }
            return (
              origPortIsFocused() || isAnyMountedRootEditableFocused(editor)
            );
          };
        }
        const needsExtendedReveal = (target: unknown): boolean =>
          Boolean(
            externalTextRuntime.getReal() ||
            hiddenBoundaryRegistry.entries.size > 0 ||
            propsRef.current.viewport ||
            isPagedVirtualizedRef.current ||
            (normViewRoot === undefined &&
              target &&
              typeof target === 'object' &&
              'root' in target &&
              typeof (target as { readonly root?: unknown }).root ===
                'string' &&
              (target as { readonly root?: string }).root !== 'main')
          );
        const buildExtendedRevealCtx = () => ({
          editor,
          el,
          externalTextRuntime,
          handle,
          hiddenBoundaryRegistry,
          isPagedVirtualized: isPagedVirtualizedRef.current,
          normViewRoot,
          origPortReveal,
          origPortScrollIntoView,
          pagedWidgetPinsRef,
          paginationBridge: paginationBridgeRef.current,
          resolvedScrollContainer,
          setPromotedPagedIndexes,
          unmountedCtrl,
          viewport: propsRef.current.viewport,
        });
        const runRevealOverlay = <R,>(
          fnKey: 'runExtendedReveal' | 'runExtendedScrollIntoView',
          orig: (target?: unknown, opts?: any) => R,
          target: unknown,
          opts: any
        ): R => {
          if (needsExtendedReveal(target)) {
            if (loadedViewOverlaysMod) {
              return (loadedViewOverlaysMod[fnKey] as any)(
                buildExtendedRevealCtx(),
                target,
                opts
              );
            }
            void loadViewOverlaysModule().then((mod) => {
              if (!contractDisposed) {
                (mod[fnKey] as any)(buildExtendedRevealCtx(), target, opts);
              }
            });
          }
          return orig(target, opts);
        };
        if (origPortReveal) {
          domPortObj.reveal = (target, scrollOpts) =>
            runRevealOverlay(
              'runExtendedReveal',
              origPortReveal,
              target,
              scrollOpts
            );
        }
        if (origPortScrollIntoView) {
          domPortObj.scrollIntoView = (target, opts) =>
            runRevealOverlay(
              'runExtendedScrollIntoView',
              origPortScrollIntoView,
              target,
              opts
            );
        }
        if (origPortRedrawBlocks) {
          domPortObj.redrawBlocks = (keys) => {
            origPortRedrawBlocks(keys);
            const overlaysMod = loadedViewOverlaysMod;
            if (overlaysMod) {
              setPortalState((prev) =>
                overlaysMod.applyRedrawBlocksToPortalState(el, prev, keys)
              );
            } else {
              void loadViewOverlaysModule().then((mod) => {
                if (!contractDisposed) {
                  setPortalState((prev) =>
                    mod.applyRedrawBlocksToPortalState(el, prev, keys)
                  );
                }
              });
            }
          };
        }
      }

      const browserHandleObj = (
        el as unknown as Record<string, Record<string, unknown> | undefined>
      )[BROWSER_HANDLE_KEY];
      const prevGetExternalTextMetrics =
        browserHandleObj?.getExternalTextMetrics;
      if (browserHandleObj && typeof browserHandleObj === 'object') {
        browserHandleObj.getExternalTextMetrics = () =>
          externalTextRuntime.metrics();
      }
      const unsubEditor = editor.subscribeCommit((commit) => {
        externalTextRuntime.commit(commit);
        if (inactiveSelectionStore.getSnapshot()) {
          loadedViewOverlaysMod?.syncInactiveSelectionDomAttrs(el);
        }
        const commitOrigin = commit.meta?.origin ?? '';
        const isHistoryCommit =
          commitOrigin === 'history:undo' || commitOrigin === 'history:redo';
        const selNow = editor.read.selection();
        if (
          commit.selectionChanged &&
          selNow?.kind === 'node' &&
          (selNow.root ?? 'main') === viewRootKey
        ) {
          ensureNodeSelectionFocusAttached();
          const nsf = resolveNodeSelectionFocusElement(
            propsRef.current.nodeSelectionFocus
          );
          if (nsf && nsf.isConnected) {
            const active = el.ownerDocument.activeElement;
            if (
              active &&
              (active === el ||
                (el.contains(active) &&
                  active.closest('[data-editor="true"]') === el))
            ) {
              nsf.focus({ preventScroll: true });
              try {
                clearDOMSelection(el.ownerDocument.getSelection());
              } catch {
                // ignore selection clear errors
              }
            }
          }
        }

        if (crossRootCtrl) {
          crossRootCtrl.handleCrossRootCommit(
            commit,
            selNow,
            () => savedEditableSelection,
            (next) => {
              savedEditableSelection = next;
            }
          );
        } else {
          const hasRootStep =
            commit.steps.some((step) => step.kind === 'rootOp') ||
            Boolean(selNow && (selNow.root ?? 'main') !== viewRootKey);
          if (
            hasRootStep ||
            (commit.sessionSwapped && shouldActivateCrossRoot())
          ) {
            ensureCrossRootAttached();
            const activeCrossRoot = crossRootCtrl as
              | import('./cross-root-runtime').CrossRootController
              | null;
            if (activeCrossRoot) {
              activeCrossRoot.handleCrossRootCommit(
                commit,
                selNow,
                () => savedEditableSelection,
                (next) => {
                  savedEditableSelection = next;
                }
              );
            } else {
              void loadCrossRootRuntimeModule().then((mod) => {
                attachCrossRootNow(mod);
                crossRootCtrl?.handleCrossRootCommit(
                  commit,
                  selNow,
                  () => savedEditableSelection,
                  (next) => {
                    savedEditableSelection = next;
                  }
                );
              });
            }
          } else {
            if (
              (commit.selectionChanged || commit.docChanged) &&
              selNow &&
              (selNow.root ?? 'main') === viewRootKey
            ) {
              saveRootSelection(editor, viewRootKey, selNow);
            }
            if (isOwnFocusedEditable(el)) {
              if (selNow && (selNow.root ?? 'main') === viewRootKey) {
                savedEditableSelection = selNow;
              }
            } else if (
              commit.docChanged &&
              commit.steps.length > 0 &&
              savedEditableSelection &&
              savedEditableSelection.kind === 'text'
            ) {
              let rebased: Selection | null = savedEditableSelection;
              for (const step of commit.steps) {
                if (!rebased) break;
                rebased = mapSelection(rebased, step);
              }
              if (rebased && rebased.kind === 'text') {
                savedEditableSelection = rebased;
              }
            }
          }
        }
        if (
          isHistoryCommit &&
          !effectiveReadOnlyRef.current &&
          selNow &&
          (selNow.root ?? 'main') === viewRootKey
        ) {
          const curActive = el.ownerDocument.activeElement;
          if (
            (hadOwnFocus &&
              (curActive === el.ownerDocument.body ||
                curActive === el.ownerDocument.documentElement)) ||
            (curActive instanceof HTMLElement &&
              el.contains(curActive) &&
              curActive !== el &&
              curActive.hasAttribute('data-editor-spacer'))
          ) {
            el.focus({ preventScroll: true });
          }
        }
        if (commit.sessionSwapped) {
          clearObservedContainers();
          clearedPendingRef.current.clear();
          unmountedCtrl?.resetOmittedChildren();
        }
        if (commit.kitChanged) bumpRender((v) => v + 1);
        if (
          hasLivePlaceholderUi() &&
          (commit.docChanged || commit.sessionSwapped)
        ) {
          const nextEmpty = isSingleEmptyDefaultBlock(editor, root);
          if (nextEmpty !== prevEmptyForPlaceholder) {
            prevEmptyForPlaceholder = nextEmpty;
            if (isComposingRef.current) {
              pendingPlaceholderFlush = true;
            } else if (handleRef.current === handle) {
              handle.flush();
              syncNativeInjectNodePropsRef.current?.(true);
            }
          }
        }
        if (
          decorationSourcesRef.current.length > 0 &&
          (commit.docChanged || commit.sessionSwapped)
        ) {
          if (isComposingRef.current) {
            pendingDecoRefreshRef.current = true;
          } else {
            const prevDecos = compiledDecorationsRef.current;
            const nextDecos = loadedViewOverlaysMod
              ? loadedViewOverlaysMod.compileStructuralDecorations(
                  editor,
                  root,
                  decorationSourcesRef.current,
                  prevDecos.version + 1
                )
              : null;
            const decosChanged =
              !nextDecos ||
              prevDecos.hasAny ||
              nextDecos.hasAny ||
              prevDecos.markSignature !== nextDecos.markSignature ||
              prevDecos.externalDecorationsByLeafPath.size > 0 ||
              nextDecos.externalDecorationsByLeafPath.size > 0;
            if (decosChanged) {
              bumpDecoVersion((v) => v + 1);
            }
          }
        }
        if (
          commit.selectionChanged ||
          commit.docChanged ||
          commit.kitChanged ||
          commit.sessionSwapped
        ) {
          activateLazyWidgetsAtSelection();
          syncNativeInjectNodeProps(
            Boolean(
              commit.docChanged || commit.kitChanged || commit.sessionSwapped
            )
          );
          if (unmountedCtrl) {
            unmountedCtrl.handleCommit(commit);
          } else if (shouldActivateUnmounted()) {
            ensureUnmountedAttached();
          }
        }
      });

      let unsubWrapStores: (() => void) | null = null;
      const wrapDescs = [
        ...collectNodeWrapperDescriptors(editor, 'wrapNode'),
        ...collectNodeWrapperDescriptors(editor, 'wrapNodeChildren'),
      ];
      if (wrapDescs.length > 0) {
        const unsubs: Array<() => void> = [];
        let isWrapFlushing = false;
        const scheduleWrapFlush = () => {
          if (isWrapFlushing) return;
          if (isComposingRef.current) {
            pendingPlaceholderFlush = true;
            return;
          }
          if (handleRef.current !== handle) return;
          isWrapFlushing = true;
          try {
            handle.flush();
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
          if (entry) {
            unsubs.push(
              editor.use(entry.handle).state.subscribe(scheduleWrapFlush)
            );
            const pluginInst = editor.plugin(entry.handle);
            if (typeof pluginInst.viewStore?.subscribe === 'function') {
              unsubs.push(pluginInst.viewStore.subscribe(scheduleWrapFlush));
            }
          }
        }
        unsubWrapStores = () => {
          for (const u of unsubs) u();
        };
      }

      const onExternalDrop = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const ev = rawEv as DragEvent;
        const dt = ev.dataTransfer;
        if (!dt) return;
        if (dt.files && dt.files.length > 0) return;
        const html = dt.getData('text/html') ?? '';
        const text = dt.getData('text/plain') ?? '';
        if (!html && !text) return;
        // native-override: handle external drag-and-drop HTML or text insertion through model pipeline
        ev.preventDefault();
        if (normViewRoot !== undefined) ev.stopPropagation();
        const payload = {
          clientX: ev.clientX,
          clientY: ev.clientY,
          dataTransfer: dt,
          html,
          text,
        };
        const run = (mod: ViewOverlaysModule) => {
          if (!contractDisposed) {
            mod.applyExternalDrop(
              editor,
              el,
              normViewRoot,
              payload,
              () => contractDisposed || effectiveReadOnlyRef.current
            );
          }
        };
        if (loadedViewOverlaysMod) run(loadedViewOverlaysMod);
        else void loadViewOverlaysModule().then(run);
      };

      const stopChildRootBubble = (rawEv: Event) => {
        if (normViewRoot !== undefined) {
          rawEv.stopPropagation();
        }
      };

      el.addEventListener('drop', onExternalDrop, false);
      if (normViewRoot !== undefined) {
        for (const evType of ['paste', 'drop', 'beforeinput'] as const) {
          el.addEventListener(evType, stopChildRootBubble, false);
        }
      }

      handleRef.current = handle;
      propsRef.current.onMounted?.(handle);

      return () => {
        preservedPageGapsRef.current =
          loadedViewOverlaysMod?.snapshotPageGaps(el) ?? null;
        contractDisposed = true;
        unsubCrossRootMountedRoots();
        unsubCrossRootViewSel();
        unsubLazyBoundaryTrigger();
        crossRootCtrl?.cleanup();
        crossRootCtrl = null;
        unmountedCtrl?.cleanup();
        unmountedCtrl = null;
        decoHandlersCtrl?.cleanup();
        decoHandlersCtrl = null;
        el.removeEventListener('focus', onRootFocusRecord);
        el.removeEventListener('pointerdown', onRootPointerDownRecord, true);
        el.removeEventListener('blur', onRootBlurSaveSelection);
        el.removeEventListener('drop', onExternalDrop, false);
        if (normViewRoot !== undefined) {
          for (const evType of ['paste', 'drop', 'beforeinput'] as const) {
            el.removeEventListener(evType, stopChildRootBubble, false);
          }
        }
        el.removeEventListener(
          'compositionstart',
          onDecoCompositionStart,
          true
        );
        el.removeEventListener('compositionend', onDecoCompositionEnd, false);
        el.removeEventListener('beforeinput', onEmptyDocBeforeInput, true);
        el.removeEventListener('paste', onEmptyDocPaste, true);
        el.removeEventListener('keydown', onLazyVoidHistoryKeyDown);
        unregisterRootEditable();
        el.removeEventListener('pointerdown', onEditablePointerDownTrack, true);
        el.removeEventListener('mousedown', onEditablePointerDownTrack, true);
        el.ownerDocument.removeEventListener(
          'pointerup',
          onDocPointerUpTrack,
          true
        );
        el.ownerDocument.removeEventListener(
          'pointercancel',
          onDocPointerUpTrack,
          true
        );
        el.ownerDocument.removeEventListener(
          'mouseup',
          onDocPointerUpTrack,
          true
        );
        pointerDownInEditableRef.current = false;
        el.removeEventListener('focusin', onOwnFocusIn);
        el.removeEventListener('focusout', onOwnFocusOut);
        detachNodeSelectionFocus?.();
        detachNodeSelectionFocus = null;
        for (const owner of viewportOwners) {
          if (
            MOUNTED_ROOT_VIEWPORTS.get(owner)?.get(viewRootKey) ===
            viewportGetter
          ) {
            MOUNTED_ROOT_VIEWPORTS.get(owner)?.delete(viewRootKey);
          }
        }
        unregisterInactiveSel?.();
        cleanupCrossRootDomPortBridges?.();
        cleanupCrossRootDomPortBridges = null;
        if (ownDomHostPortRef.current === domPortObj) {
          ownDomHostPortRef.current = null;
        }
        if (domPortObj && ownsDomPort) {
          if (origPortBlur) domPortObj.blur = origPortBlur;
          if (origPortFocus) domPortObj.focus = origPortFocus;
          if (origPortIsFocused) domPortObj.isFocused = origPortIsFocused;
          if (origPortRedrawBlocks) {
            domPortObj.redrawBlocks = origPortRedrawBlocks;
          }
          if (origPortReveal) domPortObj.reveal = origPortReveal;
          if (origPortScrollIntoView) {
            domPortObj.scrollIntoView = origPortScrollIntoView;
          }
        }
        notifyRootFocusListeners(editor);
        unsubWrapStores?.();
        unsubWrapStores = null;
        setMountedEditable((prev) => (prev === el ? null : prev));
        const curSharedRef = sharedEditableRefRef.current;
        if (curSharedRef && curSharedRef.current === el) {
          curSharedRef.current = null;
        }
        assignRef(propsRef.current.editableRef, null);
        unsubEditor();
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
          const curPortalState = portalStateRef.current;
          preservedActivityHolesRef.current = {
            editor,
            holes:
              latestSyncedHolesRef.current.editor === editor &&
              latestSyncedHolesRef.current.map.size > 0
                ? new Map(latestSyncedHolesRef.current.map)
                : curPortalState.editor === editor
                  ? new Map(curPortalState.map)
                  : new Map(),
            root,
          };
        }
        propsRef.current.onMounted?.(null);
        if (browserHandleObj && typeof browserHandleObj === 'object') {
          browserHandleObj.getExternalTextMetrics = prevGetExternalTextMetrics;
        }
        detachExternalText();
        syncNativeInjectNodePropsRef.current = null;
        clearNativeNodeSelectionAttrs();
        restoreNativeInjects();
        const lastByRoot = LAST_FOCUSED_EDITABLE_BY_ROOT.get(
          modelEditorForViewport
        );
        if (lastByRoot?.get(viewRootKey) === el) {
          lastByRoot.delete(viewRootKey);
          if (lastByRoot.size === 0) {
            LAST_FOCUSED_EDITABLE_BY_ROOT.delete(modelEditorForViewport);
          }
        }
        handle.destroy();
        if (
          !preserveForActivity &&
          getLastFocusedModelEditor() === modelEditorForViewport &&
          getMountedViewsForEditor(modelEditorForViewport).length === 0
        ) {
          setLastFocusedModelEditor(null);
        }
        pagedWidgetPinsRef.current.clear();
        unregisterDecoMarker?.();
        el.removeAttribute('data-editor-virtualized');
        el.removeAttribute('data-editor-paged-virtualized');
        el.removeAttribute('data-editor-viewport-selection');
        el.removeAttribute('data-editor-portals-pending');
        el.removeAttribute('data-editor-portals-ready');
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

  const activeHoles = (() => {
    if (portalState.editor === editor && portalState.map.size > 0) {
      return portalState.map;
    }
    if (
      typeof document !== 'undefined' &&
      typeof renderElement === 'function' &&
      !effectiveVirtualize &&
      !hasStaticRenderElement &&
      loadedLegacyRenderersMod
    ) {
      if (
        preRenderedHolesRef.current.editor !== editor ||
        preRenderedHolesRef.current.root !== root
      ) {
        const map = loadedLegacyRenderersMod.buildPreRenderedLegacyHoles(
          editor,
          root
        );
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
  const firstRootBlock =
    hasRenderPlaceholder || Boolean(placeholder)
      ? editor.read.children(root)[0]
      : undefined;
  const firstRootBlockKey = firstRootBlock
    ? editor.read.key(firstRootBlock, root)
    : null;
  const resolvedRenderPlaceholder =
    effectiveRenderPlaceholder ??
    (placeholder ? loadedViewOverlaysMod?.defaultRenderPlaceholder : undefined);
  const showCustomPlaceholder = Boolean(
    placeholder && isEmptyForPlaceholder && !isComposingPlaceholder
  );
  const portals: React.ReactElement[] = [];
  const fastEagerContainers: HTMLElement[] = [];
  let portalSlotContainers: Set<HTMLElement> | null = null;
  let placeholderMountedInHole = false;
  const hasTableWidget = widgetMap.has('table');
  const hasUnknownWidget = unknownElementWidget !== null;
  const hasVoidWidget = voidWidget !== null;
  const hasAnyDecorations = compiledDecorations.hasAny;
  const hasPlaceholderCheck = hasRenderPlaceholder || Boolean(placeholder);
  const hasKeyRedraws = portalState.redrawKeyGens.size > 0;
  for (const [key, hole] of activeHoles) {
    if (hasTableWidget && shouldSkipTableInlineChildHole(editor, hole, root)) {
      continue;
    }
    const isUnknown =
      hasUnknownWidget &&
      Boolean(
        loadedLegacyRenderersMod?.isUnknownPreservedElement(editor, hole.node)
      );
    const isVoidNode =
      !isUnknown && hasVoidWidget && activeKit.schema.isVoid(hole.node.type);
    const cfg =
      isUnknown || isVoidNode ? undefined : widgetMap.get(hole.node.type);
    const rawFallbackComp =
      !isUnknown && !isVoidNode && !cfg
        ? activeKit.components?.get(hole.node.type)
        : undefined;
    const WidgetComponent = isUnknown
      ? unknownElementWidget
      : isVoidNode
        ? voidWidget
        : (cfg?.component ??
          (isValidReactComponent(rawFallbackComp) && loadedLegacyRenderersMod
            ? loadedLegacyRenderersMod.adaptRegistryComponent(rawFallbackComp)
            : fallbackRenderElementWidget) ??
          loadedLegacyRenderersMod?.DefaultPromotedWidget);
    if (!WidgetComponent) continue;
    const lazyWidget = isLazyWidget(cfg);
    if (lazyWidget && !portalState.activatedLru.has(key)) continue;
    let blockDeco: BlockDecorationBundle | undefined;
    let blockIndex: number | undefined;
    if (hasAnyDecorations) {
      const holePath =
        editor.read.nodes.path(hole.node, root) ??
        editor.read.nodes.path(key, root);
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
      el.removeAttribute('data-editor-portals-pending');
      if (el.getAttribute('data-editor-portals-ready') !== 'true') {
        el.setAttribute('data-editor-portals-ready', 'true');
      }
      return;
    }
    const holes =
      latestSyncedHolesRef.current.editor === editor
        ? latestSyncedHolesRef.current.map
        : portalState.editor === editor
          ? portalState.map
          : EMPTY_HOLES;
    syncPortalReadyAttr(el, holes, widgetMap);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- fastEagerContainers and portalSlotContainers are freshly built each render from portalState, widgetMap, compiledDecorations, and showCustomPlaceholder, which are already in deps.
  }, [
    compiledDecorations,
    editor,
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
      createElement(LazyNativeBlockPlaceholderPortal, {
        disableDefaultStyles,
        editable: mountedEditable,
        key: '__native-block-placeholder__',
        placeholder,
        renderPlaceholder: resolvedRenderPlaceholder,
      })
    );
  }

  const {
    afterEditableSlots,
    beforeEditableSlots,
    caretSlots,
    wrapContentComponents,
  } = useMemo(() => {
    void renderTick;
    const collectSlots = (slotName: string): React.ReactElement[] => {
      const out: React.ReactElement[] = [];
      const seen = new Set<unknown>();
      const addSlot = (Comp: unknown, key: string) => {
        if (!isValidReactComponent(Comp) || seen.has(Comp)) return;
        seen.add(Comp);
        out.push(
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
      };
      const fromKit = activeKit.slots?.get(slotName) ?? [];
      for (let i = 0; i < fromKit.length; i += 1) {
        addSlot(
          fromKit[i].component,
          `slot-${slotName}-${fromKit[i].pluginKey}-${i}`
        );
      }
      for (const entry of activeKit.pluginsOrdered) {
        const runtimeSlots = getEditorRuntimePluginSlots(editor, entry);
        addSlot(runtimeSlots?.[slotName], `slot-rt-${slotName}-${entry.key}`);
      }
      return out;
    };

    const wrapComponents: Array<{
      readonly comp: React.ComponentType<any>;
      readonly key: string;
    }> = [];
    if (!isNestedContentRoot) {
      const seenWrap = new Set<unknown>();
      const pushWrap = (comp: unknown, key: string) => {
        if (!isValidReactComponent(comp) || seenWrap.has(comp)) return;
        seenWrap.add(comp);
        wrapComponents.push({ comp, key });
      };
      const fromKit = activeKit.slots?.get('wrapContent') ?? [];
      const kitWrapByPlugin = new Map<
        string,
        Array<{ readonly component: unknown; readonly index: number }>
      >();
      for (let i = 0; i < fromKit.length; i += 1) {
        const e = fromKit[i];
        const list = kitWrapByPlugin.get(e.pluginKey);
        if (list) list.push({ component: e.component, index: i });
        else {
          kitWrapByPlugin.set(e.pluginKey, [
            { component: e.component, index: i },
          ]);
        }
      }
      const handled = new Set<string>();
      for (const entry of activeKit.pluginsOrdered) {
        handled.add(entry.key);
        const rt = getEditorRuntimePluginSlots(editor, entry);
        if (rt && Object.hasOwn(rt, 'wrapContent')) {
          pushWrap(rt.wrapContent, `slot-rt-wrapContent-${entry.key}`);
        } else {
          for (const item of kitWrapByPlugin.get(entry.key) ?? []) {
            pushWrap(
              item.component,
              `slot-wrapContent-${entry.key}-${item.index}`
            );
          }
        }
      }
      for (let i = 0; i < fromKit.length; i += 1) {
        if (!handled.has(fromKit[i].pluginKey)) {
          pushWrap(
            fromKit[i].component,
            `slot-wrapContent-${fromKit[i].pluginKey}-${i}`
          );
        }
      }
    }

    return {
      afterEditableSlots: !isNestedContentRoot
        ? collectSlots('afterEditable')
        : [],
      beforeEditableSlots: !isNestedContentRoot
        ? collectSlots('beforeEditable')
        : [],
      caretSlots: !isNestedContentRoot ? collectSlots('caret') : [],
      wrapContentComponents: wrapComponents,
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
        const active = nsf?.ownerDocument?.activeElement;
        return Boolean(
          nsf && active && (active === nsf || nsf.contains(active))
        );
      })())
  );

  useLayoutEffect(() => {
    const el = mountedEditable ?? internalEditableRef.current;
    if (!el || effectiveReadOnly || !isEditorFocused) return;
    const active = el.ownerDocument.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== el &&
      el.contains(active) &&
      active.hasAttribute('data-editor-spacer')
    ) {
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

  for (const { comp: Wrapper, key } of wrapContentComponents) {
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

  let portalTree: React.ReactNode =
    portalSlotContainers !== null
      ? React.createElement(Suspense, { fallback: null }, ...portals)
      : portals;
  if (isNestedContentRoot || portalSlotContainers !== null) {
    portalTree = React.createElement(
      PortalPlaceholderContext.Provider,
      { value: undefined },
      portalTree
    );
  }
  if (
    effectiveReadOnly ||
    isNestedContentRoot ||
    portalSlotContainers !== null
  ) {
    portalTree = React.createElement(
      PortalReadOnlyContext.Provider,
      { value: effectiveReadOnly },
      portalTree
    );
  }
  portalTree = React.createElement(
    EditorReadOnlyContext.Provider,
    { value: effectiveReadOnly },
    portalTree
  );
  if (isNestedContentRoot || isPagedVirtualized) {
    portalTree = React.createElement(
      PaginationViewportBridgeContext.Provider,
      { value: null },
      portalTree
    );
  }

  return React.createElement(
    ViewEditableContext.Provider,
    { value: mountedEditable },
    React.createElement(
      HiddenBoundaryRegistryContext.Provider,
      { value: hiddenBoundaryRegistry },
      React.createElement(
        LazyExternalTextBridgeContext.Provider,
        { value: externalTextRuntime },
        React.createElement(
          PortalViewDispatcherContext.Provider,
          { value: portalViewDispatcher },
          React.createElement(
            PlateViewRenderersContext.Provider,
            { value: rendererContextValue },
            ...beforeEditableSlots,
            editableNode,
            inactiveSelectionVisible && mountedEditable
              ? React.createElement(LazyInactiveSelectionOverlay, {
                  editable: mountedEditable,
                  editor,
                  root,
                })
              : null,
            ...afterEditableSlots,
            ...caretSlots,
            portalTree
          )
        )
      )
    )
  );
}

registerPlateViewComponent(PlateView);
