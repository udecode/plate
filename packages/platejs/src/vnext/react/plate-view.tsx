import React, {
  Component,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import {
  type CompiledKit,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  sanitizeHtmlFragment,
  subscribeEditorViewState,
} from '../core';
import {
  type DOMSpec,
  type HighlightRange,
  mountEditor,
  type MountedEditorHandle,
  type MountEditorOptions,
  renderNodesBatchHtml,
  type WidgetHoleInfo,
} from '../dom';
import { useEditor } from './context';
import {
  type BoundWidgetConfig,
  getBoundWidgetMap,
  type WidgetComponentProps,
} from './widgets';

export interface PlateViewProps {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?: (editor: Editor) => readonly HighlightRange[];
  readonly domSpec?: DOMSpec;
  readonly editableRef?: React.Ref<HTMLDivElement>;
  readonly maxActivePortals?: number;
  readonly onBlur?: React.FocusEventHandler<HTMLDivElement>;
  readonly onDragLeave?: React.DragEventHandler<HTMLDivElement>;
  readonly onDragOver?: React.DragEventHandler<HTMLDivElement>;
  readonly onDrop?: React.DragEventHandler<HTMLDivElement>;
  readonly onFocus?: React.FocusEventHandler<HTMLDivElement>;
  readonly onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  readonly onMounted?: (handle: MountedEditorHandle | null) => void;
  readonly onSemanticClick?: MountEditorOptions['onSemanticClick'];
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
  readonly spellCheck?: boolean;
  readonly style?: React.CSSProperties;
  readonly viewportHeightPx?: number;
  readonly virtualize?: boolean;
  readonly widgets?: Readonly<
    Record<string, React.ComponentType<WidgetComponentProps<any>>>
  >;
}

const EMPTY_HOLES: ReadonlyMap<NodeKey, WidgetHoleInfo> = new Map();
const EMPTY_ACTIVATED: ReadonlyMap<NodeKey, HTMLElement> = new Map();
const PortalReadOnlyContext = React.createContext(false);
const REACT_ELEMENT_SYMBOL = Symbol.for('react.element');
const REACT_TRANSITIONAL_ELEMENT_SYMBOL = Symbol.for(
  'react.transitional.element'
);

class WidgetErrorBoundary extends Component<
  { readonly children?: React.ReactNode; readonly nodeKey: NodeKey },
  { readonly failed: boolean }
> {
  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  constructor(props: {
    readonly children?: React.ReactNode;
    readonly nodeKey: NodeKey;
  }) {
    super(props);
    this.state = { failed: false };
  }

  componentDidCatch(): void {
    // Isolate throwing widgets so the editor DOM and sibling portals remain intact.
  }

  render(): React.ReactNode {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

interface PortalSlotProps {
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly readOnly: boolean;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}

function PortalSlotInner({
  editor,
  hole,
  readOnly,
  WidgetComponent,
}: PortalSlotProps) {
  return createPortal(
    React.createElement(
      PortalReadOnlyContext.Provider,
      { value: readOnly },
      React.createElement(
        WidgetErrorBoundary,
        { nodeKey: hole.key },
        React.createElement(
          Suspense,
          { fallback: null },
          React.createElement(WidgetComponent, {
            contentDOM: hole.contentDOM,
            editor,
            node: hole.node,
            nodeKey: hole.key,
          })
        )
      )
    ),
    hole.container,
    String(hole.key)
  );
}

const PortalSlot = React.memo(
  PortalSlotInner,
  (prev, next) =>
    prev.WidgetComponent === next.WidgetComponent &&
    prev.editor === next.editor &&
    prev.readOnly === next.readOnly &&
    prev.hole.key === next.hole.key &&
    prev.hole.container === next.hole.container &&
    prev.hole.contentDOM === next.hole.contentDOM &&
    prev.hole.node === next.hole.node
);
PortalSlot.displayName = 'PortalSlot';

function ContentDOMHost({
  contentDOM,
}: {
  readonly contentDOM: HTMLElement | null;
}): React.ReactElement | null {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const readOnly = React.useContext(PortalReadOnlyContext);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !contentDOM) return undefined;
    const prevParent = contentDOM.parentNode;
    const prevNextSibling = contentDOM.nextSibling;
    const restoreParent =
      prevParent && prevParent !== host
        ? prevParent
        : (contentDOM.closest?.('[data-widget-key]') ?? null);
    if (contentDOM.parentNode !== host) {
      host.appendChild(contentDOM);
    }
    return () => {
      if (
        contentDOM.parentNode === host &&
        restoreParent &&
        restoreParent !== host
      ) {
        if (
          prevNextSibling &&
          prevNextSibling.parentNode === restoreParent &&
          'before' in prevNextSibling
        ) {
          prevNextSibling.before(contentDOM);
        } else {
          restoreParent.appendChild(contentDOM);
        }
      }
    };
  }, [contentDOM]);

  useLayoutEffect(() => {
    if (!contentDOM) return;
    const ceVal = readOnly ? 'false' : 'true';
    if (contentDOM.getAttribute('contenteditable') !== ceVal) {
      contentDOM.setAttribute('contenteditable', ceVal);
    }
  }, [contentDOM, readOnly]);

  if (!contentDOM) return null;
  return React.createElement('span', {
    contentEditable: readOnly ? 'false' : 'true',
    'data-editor-content-host': 'true',
    ref: hostRef,
    style: { display: 'contents' },
    suppressContentEditableWarning: true,
  });
}

const REGISTRY_ADAPTER_CACHE = new WeakMap<
  object,
  React.ComponentType<WidgetComponentProps<any>>
>();

function isValidReactComponent(
  value: unknown
): value is React.ComponentType<any> {
  if (typeof value === 'function') return true;
  if (typeof value !== 'object' || value === null || !('$$typeof' in value)) {
    return false;
  }
  const tag = (value as { readonly $$typeof?: unknown }).$$typeof;
  return (
    tag !== REACT_ELEMENT_SYMBOL && tag !== REACT_TRANSITIONAL_ELEMENT_SYMBOL
  );
}

function adaptRegistryComponent(
  TargetComponent: React.ComponentType<any>
): React.ComponentType<WidgetComponentProps<any>> {
  const cached = REGISTRY_ADAPTER_CACHE.get(TargetComponent as object);
  if (cached) return cached;

  const AdaptedComponent: React.ComponentType<WidgetComponentProps<any>> = ({
    contentDOM,
    editor,
    node,
    nodeKey,
  }) => {
    const path = editor.read.nodes.path(node) ?? [0];
    const contentSlot = React.createElement(ContentDOMHost, { contentDOM });
    const baseAttrs: Record<string, unknown> = {
      'data-editor-node': 'element',
      'data-node-key': String(nodeKey),
      'data-node-type': node.type,
    };

    if (editor.kit.injects && editor.kit.injects.length > 0) {
      for (const entry of editor.kit.injects) {
        const nodePropsCfg = entry.inject.nodeProps as
          | {
              readonly transformProps?: (
                ctx: Record<string, unknown>
              ) => unknown;
            }
          | undefined;
        if (typeof nodePropsCfg?.transformProps === 'function') {
          try {
            const extra = nodePropsCfg.transformProps({
              editor,
              element: node,
              node,
              path,
              props: baseAttrs,
            });
            if (extra && typeof extra === 'object') {
              Object.assign(baseAttrs, extra);
            }
          } catch {
            // Isolate third-party transformProps errors
          }
        }
      }
    }

    const pluginEntry = editor.kit.pluginsByKey.get(node.type);
    const plugin = pluginEntry ? editor.plugin(pluginEntry.handle) : undefined;
    const slots = {
      children: contentSlot,
      contentBoundary: contentSlot,
      contentRoot: contentSlot,
      externalText: () => contentSlot,
    };

    return React.createElement(
      TargetComponent,
      {
        attributes: baseAttrs,
        editor,
        element: node,
        node,
        nodeKey,
        nodeProps: baseAttrs,
        path,
        plugin,
        slots,
      },
      contentSlot
    );
  };
  AdaptedComponent.displayName = `RegistryWidget(${TargetComponent.displayName ?? TargetComponent.name ?? 'Component'})`;
  REGISTRY_ADAPTER_CACHE.set(TargetComponent as object, AdaptedComponent);
  return AdaptedComponent;
}

function compileWidgetMap(
  kit: CompiledKit,
  widgets?: Readonly<
    Record<string, React.ComponentType<WidgetComponentProps<any>>>
  >
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(kit);
  const hasKitComponents = kit.components && kit.components.size > 0;
  let hasPropWidgets = false;
  if (widgets) {
    for (const k in widgets) {
      if (Object.hasOwn(widgets, k)) {
        hasPropWidgets = true;
        break;
      }
    }
  }
  if (!hasPropWidgets && !hasKitComponents) return kitMap;

  const merged = new Map<string, BoundWidgetConfig<any>>(kitMap);
  if (hasKitComponents) {
    for (const [type, rawComp] of kit.components) {
      if (merged.has(type) || !isValidReactComponent(rawComp)) continue;
      if (
        typeof (rawComp as { readonly domSpec?: unknown }).domSpec ===
        'function'
      ) {
        continue;
      }
      merged.set(type, {
        component: adaptRegistryComponent(rawComp),
        eager: true,
      });
    }
  }
  if (widgets && hasPropWidgets) {
    for (const [type, component] of Object.entries(widgets)) {
      const existing = merged.get(type);
      merged.set(type, {
        component,
        eager: existing?.eager ?? true,
        renderStatic: existing?.renderStatic,
      });
    }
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
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(b, k) || a[k] !== b[k]) return false;
  }
  return true;
}

function renderInitialEditableHtml(
  editor: Editor,
  root: string | undefined,
  virtualize: boolean,
  domSpec: DOMSpec | undefined,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  readOnly: boolean
): { readonly __html: string } {
  if (virtualize) return { __html: '' };
  const children = editor.read.children(root);
  const widgetTypes: ReadonlySet<string> | undefined =
    widgetMap.size > 0 ? new Set(widgetMap.keys()) : undefined;
  const resolveKey = (n: Descendant) =>
    editor.read.key(n, root) ?? (0 as unknown as NodeKey);
  const widgetHooks =
    widgetMap.size > 0
      ? {
          hasWidgets: () => true,
          renderWidgetStatic: (el: ElementNode, childrenHtml: string) => {
            const cfg = widgetMap.get(el.type);
            if (!cfg || cfg.eager || !cfg.renderStatic) return undefined;
            return cfg.renderStatic(el, childrenHtml);
          },
          widgetTypes: () => widgetTypes,
        }
      : undefined;
  return {
    __html: renderNodesBatchHtml(
      children,
      0,
      domSpec,
      widgetHooks,
      resolveKey,
      editor.kit.schema,
      editor.kit,
      readOnly
    ),
  };
}

/**
 * 4-lane DOM-first React 19 view:
 * - React owns `<div contentEditable>` with frozen SSR editable HTML adoption (`adopt: true`)
 *   and React 19 ref callback with cleanup (zero blank useEffect frame, React Compiler safe).
 * - Viewport/interaction-gated NodeKey portal pool with per-slot ErrorBoundary + Suspense
 *   and compiled O(1) `Map<type, BoundWidgetConfig>` (zero one-widget cliff).
 */
function attachWidgetInteractionListeners(
  el: HTMLElement,
  onInteract: (ev: Event) => void
): () => void {
  el.addEventListener('pointerenter', onInteract, {
    capture: true,
    passive: true,
  });
  el.addEventListener('pointerdown', onInteract, {
    capture: true,
    passive: true,
  });
  el.addEventListener('focusin', onInteract, { passive: true });
  return () => {
    el.removeEventListener('pointerenter', onInteract, true);
    el.removeEventListener('pointerdown', onInteract, true);
    el.removeEventListener('focusin', onInteract);
  };
}

function restoreEvictedStaticHole(
  hole: WidgetHoleInfo,
  cfg: BoundWidgetConfig<any>,
  evictedKey: NodeKey,
  containerToKey: WeakMap<Element, NodeKey>,
  observedContainers: Set<Element>,
  observer: IntersectionObserver | null
): void {
  if (!hole.container.isConnected || cfg.eager || !cfg.renderStatic) return;
  if (hole.contentDOM && hole.container.contains(hole.contentDOM)) return;
  hole.container.innerHTML = sanitizeHtmlFragment(
    cfg.renderStatic(hole.node, '')
  );
  containerToKey.set(hole.container, evictedKey);
  if (observer) {
    observedContainers.add(hole.container);
    observer.observe(hole.container);
  }
}

function subscribeEditorChanges(
  editor: Editor,
  listener: (commit: {
    readonly docChanged: boolean;
    readonly kitChanged?: unknown;
    readonly selectionChanged: boolean;
    readonly sessionSwapped?: boolean;
  }) => void
): () => void {
  return editor.subscribe(listener);
}

export function PlateView({
  attributes,
  autoFocus,
  className,
  decorations,
  domSpec,
  editableRef,
  maxActivePortals = 128,
  onBlur,
  onDragLeave,
  onDragOver,
  onDrop,
  onFocus,
  onKeyDown,
  onMounted,
  onSemanticClick,
  placeholder,
  readOnly,
  root,
  scrollContainer,
  spellCheck,
  style,
  viewportHeightPx,
  virtualize = false,
  widgets,
}: PlateViewProps): React.ReactElement {
  const editor = useEditor();
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const internalEditableRef = useRef<HTMLDivElement | null>(null);
  const editableRefProp = useRef(editableRef);
  const onMountedRef = useRef(onMounted);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const observedContainersRef = useRef<Set<Element>>(new Set());
  const containerToKeyRef = useRef<WeakMap<Element, NodeKey>>(new WeakMap());
  const activatedKeysRef = useRef<Set<NodeKey>>(new Set());
  const clearedPendingRef = useRef<Map<NodeKey, HTMLElement>>(new Map());
  const prevActivatedRef =
    useRef<ReadonlyMap<NodeKey, HTMLElement>>(EMPTY_ACTIVATED);
  const widgetsPropRef = useRef(widgets);
  const maxActivePortalsRef = useRef(maxActivePortals);

  const [kitVersion, setKitVersion] = useState(0);
  const [viewStateVersion, setViewStateVersion] = useState(0);
  const [portalState, setPortalState] = useState<{
    readonly activatedLru: ReadonlyMap<NodeKey, HTMLElement>;
    readonly editor: Editor;
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
  }>(() => ({ activatedLru: EMPTY_ACTIVATED, editor, map: EMPTY_HOLES }));

  const activeKit = kitVersion >= 0 ? editor.kit : editor.kit;
  const widgetMap = useMemo(
    () => compileWidgetMap(activeKit, widgets),
    [activeKit, widgets]
  );
  const widgetMapRef = useRef(widgetMap);
  const mountOptsRef = useRef({
    attributes,
    autoFocus,
    className,
    decorations,
    domSpec,
    onSemanticClick,
    placeholder,
    readOnly,
    spellCheck,
    viewportHeightPx,
  });

  // Sync latest callbacks/maps in layout effect (zero ref writes during render -> React Compiler safe)
  useLayoutEffect(() => {
    editableRefProp.current = editableRef;
    onMountedRef.current = onMounted;
    widgetsPropRef.current = widgets;
    widgetMapRef.current = widgetMap;
    maxActivePortalsRef.current = maxActivePortals;
    mountOptsRef.current = {
      attributes,
      autoFocus,
      className,
      decorations,
      domSpec,
      onSemanticClick,
      placeholder,
      readOnly,
      spellCheck,
      viewportHeightPx,
    };
  });

  useLayoutEffect(
    () =>
      subscribeEditorViewState(editor, () => {
        setViewStateVersion((v) => v + 1);
      }),
    [editor]
  );

  // Frozen SSR/initial editable HTML per (editor, root, virtualize) identity
  const effectiveReadOnly = Boolean(
    viewStateVersion >= 0
      ? (readOnly ?? editor.read.readOnly())
      : (readOnly ?? editor.read.readOnly())
  );
  const [frozenMarkup, setFrozenMarkup] = useState<{
    readonly editor: Editor;
    readonly markup: { readonly __html: string };
    readonly root: string | undefined;
    readonly virtualize: boolean;
  }>(() => ({
    editor,
    markup: renderInitialEditableHtml(
      editor,
      root,
      virtualize,
      domSpec,
      widgetMap,
      effectiveReadOnly
    ),
    root,
    virtualize,
  }));

  if (
    frozenMarkup.editor !== editor ||
    frozenMarkup.root !== root ||
    frozenMarkup.virtualize !== virtualize
  ) {
    setFrozenMarkup({
      editor,
      markup: renderInitialEditableHtml(
        editor,
        root,
        virtualize,
        domSpec,
        widgetMap,
        effectiveReadOnly
      ),
      root,
      virtualize,
    });
  }

  const activateLazyKey = useCallback(
    (key: NodeKey, container: HTMLElement) => {
      // Unobserve once active so a future eviction + re-observe fires IntersectionObserver again
      observerRef.current?.unobserve?.(container);
      observedContainersRef.current.delete(container);
      // Clear static fallback HTML outside React state updater so concurrent/StrictMode renders stay pure
      if (
        !activatedKeysRef.current.has(key) &&
        container.childNodes.length > 0
      ) {
        container.textContent = '';
        clearedPendingRef.current.set(key, container);
      }
      activatedKeysRef.current.add(key);
      setPortalState((prevState) => {
        const cap = Math.max(1, maxActivePortalsRef.current);
        const prev = prevState.activatedLru;
        if (prev.get(key) === container) {
          // Promote to MRU end unless already the most recently used key
          let lastKey: NodeKey | undefined;
          for (const k of prev.keys()) lastKey = k;
          if (lastKey === key) return prevState;
        }
        const next = new Map(prev);
        next.delete(key);
        next.set(key, container);
        // Evict oldest inactive lazy portals when exceeding LRU cap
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

    const maybeRestore = (evictedKey: NodeKey, prevContainer: HTMLElement) => {
      if (cur.has(evictedKey)) return;
      const hole = portalState.map.get(evictedKey);
      // Verify exact container identity so swapSession NodeKey reuse never overwrites the new session's static fallback
      if (
        !hole ||
        hole.container !== prevContainer ||
        !hole.container.isConnected
      ) {
        return;
      }
      const cfg = widgetMap.get(hole.node.type);
      if (cfg) {
        restoreEvictedStaticHole(
          hole,
          cfg,
          evictedKey,
          containerToKeyRef.current,
          observedContainersRef.current,
          observerRef.current
        );
      }
    };

    if (prev !== cur && prev.size > 0) {
      for (const [evictedKey, prevContainer] of prev) {
        maybeRestore(evictedKey, prevContainer);
      }
    }
    if (clearedPending.size > 0) {
      for (const [evictedKey, prevContainer] of clearedPending) {
        maybeRestore(evictedKey, prevContainer);
      }
      clearedPending.clear();
    }
    prevActivatedRef.current = cur;
  }, [portalState.activatedLru, portalState.map, widgetMap]);

  // React 19 ref callback with cleanup: mounts synchronously on commit (zero blank frame)
  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      internalEditableRef.current = el;
      const extRef = editableRefProp.current;
      if (typeof extRef === 'function') {
        extRef(el);
      } else if (extRef && typeof extRef === 'object') {
        extRef.current = el;
      }
      if (!el) return undefined;

      let cachedLiveKit: CompiledKit | null = null;
      let cachedLiveWidgets: PlateViewProps['widgets'] = undefined;
      let cachedLiveMap: ReadonlyMap<
        string,
        BoundWidgetConfig<any>
      > = new Map();
      let cachedLiveTypes: ReadonlySet<string> | undefined;

      const getLiveWidgetMap = () => {
        if (
          cachedLiveKit === editor.kit &&
          cachedLiveWidgets === widgetsPropRef.current
        ) {
          return cachedLiveMap;
        }
        cachedLiveKit = editor.kit;
        cachedLiveWidgets = widgetsPropRef.current;
        cachedLiveMap = compileWidgetMap(cachedLiveKit, cachedLiveWidgets);
        cachedLiveTypes =
          cachedLiveMap.size > 0 ? new Set(cachedLiveMap.keys()) : undefined;
        return cachedLiveMap;
      };

      const IOCtor = (
        globalThis as { IntersectionObserver?: typeof IntersectionObserver }
      ).IntersectionObserver;
      const io =
        typeof IOCtor === 'function'
          ? new IOCtor(
              (entries) => {
                for (const entry of entries) {
                  if (!entry.isIntersecting) continue;
                  const key = containerToKeyRef.current.get(entry.target);
                  if (key !== undefined) {
                    activateLazyKey(key, entry.target as HTMLElement);
                  }
                }
              },
              { root: scrollContainer ?? null, rootMargin: '200px 0px' }
            )
          : null;
      observerRef.current = io;

      const clearObservedContainers = () => {
        if (io) {
          for (const observed of observedContainersRef.current) {
            io.unobserve?.(observed);
            containerToKeyRef.current.delete(observed);
          }
        }
        observedContainersRef.current.clear();
      };

      const handleHole = (hole: WidgetHoleInfo) => {
        const cfg = getLiveWidgetMap().get(hole.node.type);
        const isLazy = Boolean(cfg && !cfg.eager && cfg.renderStatic);
        // Eager widgets render directly from activeHoles and never consume LRU slots
        if (!isLazy) return;
        if (!io) {
          activateLazyKey(hole.key, hole.container);
        } else {
          containerToKeyRef.current.set(hole.container, hole.key);
          observedContainersRef.current.add(hole.container);
          io.observe(hole.container);
        }
      };

      const onInteract = (ev: Event) => {
        const target = ev.target as HTMLElement | null;
        const widgetEl = target?.closest?.(
          '[data-widget-key]'
        ) as HTMLElement | null;
        if (!widgetEl) return;
        const rawKey = widgetEl.getAttribute('data-widget-key');
        if (!rawKey) return;
        const key = Number(rawKey) as unknown as NodeKey;
        const nodeType = widgetEl.getAttribute('data-node-type');
        const cfg = nodeType ? getLiveWidgetMap().get(nodeType) : undefined;
        if (!cfg || cfg.eager || !cfg.renderStatic) return;
        const portal = widgetEl.querySelector?.(
          '[data-widget-portal="true"]'
        ) as HTMLElement | null;
        if (portal) activateLazyKey(key, portal);
      };

      const detachInteract = attachWidgetInteractionListeners(el, onInteract);
      const opts = mountOptsRef.current;

      const handle = mountEditor(el, editor, {
        adopt: true,
        attributes: opts.attributes,
        autoFocus: opts.autoFocus,
        className: opts.className,
        decorations: opts.decorations,
        domSpec: opts.domSpec,
        onSemanticClick: opts.onSemanticClick,
        placeholder: opts.placeholder,
        readOnly: opts.readOnly,
        root,
        scrollContainer: scrollContainer ?? el,
        spellCheck: opts.spellCheck,
        viewportHeightPx: opts.viewportHeightPx,
        virtualize,
        widgetHooks: {
          hasWidgets: () => getLiveWidgetMap().size > 0,
          onHoleAdded: (hole) => {
            handleHole(hole);
          },
          onHoleRemoved: (key) => {
            activatedKeysRef.current.delete(key);
            clearedPendingRef.current.delete(key);
            setPortalState((prevState) => {
              const prevHole = prevState.map.get(key);
              const prevContainer =
                prevState.activatedLru.get(key) ?? prevHole?.container;
              if (prevContainer) {
                observerRef.current?.unobserve?.(prevContainer);
                observedContainersRef.current.delete(prevContainer);
                containerToKeyRef.current.delete(prevContainer);
              }
              if (!prevState.activatedLru.has(key)) return prevState;
              const next = new Map(prevState.activatedLru);
              next.delete(key);
              return { ...prevState, activatedLru: next };
            });
          },
          onHoleUpdated: (hole) => {
            handleHole(hole);
          },
          onSyncHoles: (nextHoles) => {
            setPortalState((prevState) => {
              const prev =
                prevState.editor === editor ? prevState.map : EMPTY_HOLES;
              if (prev.size === nextHoles.size && prevState.editor === editor) {
                let same = true;
                for (const [k, v] of nextHoles) {
                  const p = prev.get(k);
                  if (
                    !p ||
                    p.container !== v.container ||
                    p.contentDOM !== v.contentDOM ||
                    p.node !== v.node
                  ) {
                    same = false;
                    break;
                  }
                }
                if (same) return prevState;
              }
              const merged = new Map<NodeKey, WidgetHoleInfo>();
              for (const [k, v] of nextHoles) {
                const p = prev.get(k);
                if (
                  p &&
                  p.container === v.container &&
                  p.contentDOM === v.contentDOM &&
                  p.node === v.node
                ) {
                  merged.set(k, p);
                } else {
                  merged.set(k, v);
                }
              }
              return { ...prevState, editor, map: merged };
            });
          },
          renderWidgetStatic: (node, childrenHtml) => {
            const cfg = getLiveWidgetMap().get(node.type);
            if (!cfg || cfg.eager || !cfg.renderStatic) return undefined;
            return cfg.renderStatic(node, childrenHtml);
          },
          widgetTypes: () => {
            getLiveWidgetMap();
            return cachedLiveTypes;
          },
        },
      });

      const activateLazyWidgetsAtSelection = () => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text' || sel.root !== root) return;
        const liveMap = getLiveWidgetMap();
        if (liveMap.size === 0) return;
        const holes = handle.getActiveHoles?.();
        if (!holes || holes.size === 0) return;
        const checkPath = (p: readonly number[]) => {
          for (let len = 1; len <= p.length; len += 1) {
            const node = editor.read.node(p.slice(0, len), root);
            if (!node || !isElementNode(node)) continue;
            const cfg = liveMap.get(node.type);
            if (!cfg || cfg.eager || !cfg.renderStatic) continue;
            const key = editor.read.key(node, root);
            if (key === null) continue;
            const hole = holes.get(key);
            if (hole) activateLazyKey(key, hole.container);
          }
        };
        checkPath(sel.anchor.path);
        if (sel.focus !== sel.anchor) checkPath(sel.focus.path);
      };

      activateLazyWidgetsAtSelection();
      const unsubEditor = subscribeEditorChanges(editor, (commit) => {
        if (commit.sessionSwapped) {
          clearObservedContainers();
          clearedPendingRef.current.clear();
        }
        if (commit.kitChanged) {
          setKitVersion((v) => v + 1);
        }
        if (commit.selectionChanged || commit.docChanged || commit.kitChanged) {
          activateLazyWidgetsAtSelection();
        }
      });

      handleRef.current = handle;
      onMountedRef.current?.(handle);

      return () => {
        const curExtRef = editableRefProp.current;
        if (typeof curExtRef === 'function') {
          curExtRef(null);
        } else if (curExtRef && typeof curExtRef === 'object') {
          curExtRef.current = null;
        }
        unsubEditor();
        detachInteract();
        clearObservedContainers();
        io?.disconnect();
        observerRef.current = null;
        handleRef.current = null;
        activatedKeysRef.current.clear();
        clearedPendingRef.current.clear();
        prevActivatedRef.current = EMPTY_ACTIVATED;
        onMountedRef.current?.(null);
        handle.destroy();
        // Clear holes and activated LRU on StrictMode / unmount cleanup
        setPortalState({
          activatedLru: EMPTY_ACTIVATED,
          editor,
          map: EMPTY_HOLES,
        });
      };
    },
    [activateLazyKey, editor, root, scrollContainer, virtualize]
  );

  // Sync reactive props synchronously before paint (covers simultaneous editor/root + prop changes too)
  useLayoutEffect(() => {
    handleRef.current?.updateOptions?.({
      attributes,
      className,
      decorations,
      onSemanticClick,
      placeholder,
      readOnly,
      spellCheck,
    });
    const editableEl = internalEditableRef.current;
    if (editableEl) {
      const ceVal = effectiveReadOnly ? 'false' : 'true';
      for (const node of editableEl.querySelectorAll(
        '[data-widget-content="true"]'
      )) {
        if (node.getAttribute('contenteditable') !== ceVal) {
          node.setAttribute('contenteditable', ceVal);
        }
      }
    }
  }, [
    attributes,
    className,
    decorations,
    editor,
    effectiveReadOnly,
    onSemanticClick,
    placeholder,
    readOnly,
    root,
    spellCheck,
    virtualize,
  ]);

  const prevWidgetsRef = useRef(widgets);
  useLayoutEffect(() => {
    if (!shallowEqualWidgets(prevWidgetsRef.current, widgets)) {
      prevWidgetsRef.current = widgets;
      handleRef.current?.flush?.();
    }
  }, [widgets]);

  const activeHoles =
    portalState.editor === editor ? portalState.map : EMPTY_HOLES;
  const portals: React.ReactElement[] = [];
  for (const [key, hole] of activeHoles) {
    const cfg = widgetMap.get(hole.node.type);
    if (!cfg) continue;
    const isLazy = !cfg.eager && Boolean(cfg.renderStatic);
    if (isLazy && !portalState.activatedLru.has(key)) continue;
    portals.push(
      React.createElement(PortalSlot, {
        editor,
        hole,
        key: String(key),
        readOnly: effectiveReadOnly,
        WidgetComponent: cfg.component,
      })
    );
  }

  const mergedStyle: React.CSSProperties | undefined =
    virtualize && !scrollContainer
      ? {
          maxHeight: `${viewportHeightPx ?? 600}px`,
          overflowY: 'auto',
          position: 'relative',
          ...style,
        }
      : style;

  const collectSlotElements = (slotName: string): React.ReactElement[] => {
    const out: React.ReactElement[] = [];
    const seen = new Set<unknown>();
    const fromKit = activeKit.slots?.get(slotName) ?? [];
    for (let i = 0; i < fromKit.length; i += 1) {
      const comp = fromKit[i].component;
      if (!isValidReactComponent(comp) || seen.has(comp)) continue;
      seen.add(comp);
      out.push(
        React.createElement(
          WidgetErrorBoundary,
          {
            key: `slot-${slotName}-${fromKit[i].pluginKey}-${i}`,
            nodeKey: `slot-${slotName}-${i}` as unknown as NodeKey,
          },
          React.createElement(comp, {
            editableRef: internalEditableRef,
            editor,
          })
        )
      );
    }
    for (const entry of activeKit.pluginsOrdered) {
      const runtimeSlots = editor.plugin(entry.handle).slots as
        | Readonly<Record<string, unknown>>
        | undefined;
      const comp = runtimeSlots?.[slotName];
      if (!isValidReactComponent(comp) || seen.has(comp)) continue;
      seen.add(comp);
      out.push(
        React.createElement(
          WidgetErrorBoundary,
          {
            key: `slot-rt-${slotName}-${entry.key}`,
            nodeKey: `slot-rt-${slotName}-${entry.key}` as unknown as NodeKey,
          },
          React.createElement(comp, {
            editableRef: internalEditableRef,
            editor,
          })
        )
      );
    }
    return out;
  };

  const beforeEditableSlots = collectSlotElements('beforeEditable');
  const afterEditableSlots = collectSlotElements('afterEditable');

  return React.createElement(
    React.Fragment,
    null,
    ...beforeEditableSlots,
    React.createElement('div', {
      ...attributes,
      'aria-multiline': 'true',
      className,
      contentEditable: effectiveReadOnly ? 'false' : 'true',
      // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] Renders sanitized editable initial HTML from platejs/core for zero-blank-frame SSR adoption; React never reconciles inner contenteditable fibers.
      dangerouslySetInnerHTML: frozenMarkup.markup,
      'data-editor-root': root ?? 'main',
      'data-placeholder': placeholder,
      onBlur,
      onDragLeave,
      onDragOver,
      onDrop,
      onFocus,
      onKeyDown,
      ref: editableRefCallback,
      role: 'textbox',
      spellCheck,
      style: mergedStyle,
      suppressHydrationWarning: true,
    }),
    ...afterEditableSlots,
    ...portals
  );
}
