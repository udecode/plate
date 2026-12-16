import React, {
  Component,
  createContext,
  createElement,
  Fragment,
  memo,
  Suspense,
  useCallback,
  useContext,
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
const PortalReadOnlyContext = createContext(false);
const REACT_EL = Symbol.for('react.element');
const REACT_TRANSITIONAL_EL = Symbol.for('react.transitional.element');
const REGISTRY_ADAPTER_CACHE = new WeakMap<
  object,
  React.ComponentType<WidgetComponentProps<any>>
>();
const INTERACT_EVENTS = [
  ['pointerenter', true],
  ['pointerdown', true],
  ['focusin', false],
] as const;

const setCE = (el: Element, readOnly: boolean): void => {
  const val = readOnly ? 'false' : 'true';
  if (el.getAttribute('contenteditable') !== val) {
    el.setAttribute('contenteditable', val);
  }
};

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
  childrenHtml: string
): string | undefined => {
  const cfg = map.get(el.type);
  return isLazyWidget(cfg) ? cfg.renderStatic(el, childrenHtml) : undefined;
};

const sameHole = (a: WidgetHoleInfo | undefined, b: WidgetHoleInfo): boolean =>
  Boolean(
    a &&
    a.container === b.container &&
    a.contentDOM === b.contentDOM &&
    a.node === b.node
  );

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

function PortalSlotInner({
  editor,
  hole,
  readOnly,
  WidgetComponent,
}: {
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly readOnly: boolean;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}) {
  return createPortal(
    createElement(
      PortalReadOnlyContext.Provider,
      { value: readOnly },
      createElement(
        WidgetErrorBoundary,
        null,
        createElement(
          Suspense,
          { fallback: null },
          createElement(WidgetComponent, {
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

const PortalSlot = memo(
  PortalSlotInner,
  (prev, next) =>
    prev.WidgetComponent === next.WidgetComponent &&
    prev.editor === next.editor &&
    prev.readOnly === next.readOnly &&
    prev.hole.key === next.hole.key &&
    sameHole(prev.hole, next.hole)
);
PortalSlot.displayName = 'PortalSlot';

function ContentDOMHost({
  contentDOM,
}: {
  readonly contentDOM: HTMLElement | null;
}): React.ReactElement | null {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const readOnly = useContext(PortalReadOnlyContext);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !contentDOM) return undefined;
    const prevParent = contentDOM.parentNode;
    const prevNextSibling = contentDOM.nextSibling;
    const restoreParent =
      prevParent && prevParent !== host
        ? prevParent
        : contentDOM.closest?.('[data-widget-key]');
    if (prevParent !== host) host.appendChild(contentDOM);
    return () => {
      if (
        contentDOM.parentNode === host &&
        restoreParent &&
        restoreParent !== host
      ) {
        if (
          prevNextSibling?.parentNode === restoreParent &&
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
    if (contentDOM) setCE(contentDOM, readOnly);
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

function isValidReactComponent(
  value: unknown
): value is React.ComponentType<any> {
  if (typeof value === 'function') return true;
  if (typeof value !== 'object' || value === null || !('$$typeof' in value)) {
    return false;
  }
  const tag = (value as { readonly $$typeof?: unknown }).$$typeof;
  return tag !== REACT_EL && tag !== REACT_TRANSITIONAL_EL;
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
    const contentSlot = createElement(ContentDOMHost, { contentDOM });
    const baseAttrs: Record<string, unknown> = {
      'data-editor-node': 'element',
      'data-node-key': String(nodeKey),
      'data-node-type': node.type,
    };

    for (const entry of editor.kit.injects) {
      const tp = (
        entry.inject.nodeProps as
          | {
              readonly transformProps?: (
                ctx: Record<string, unknown>
              ) => unknown;
            }
          | undefined
      )?.transformProps;
      if (typeof tp === 'function') {
        try {
          const extra = tp({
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

    const pluginEntry = editor.kit.pluginsByKey.get(node.type);
    return createElement(
      TargetComponent,
      {
        attributes: baseAttrs,
        editor,
        element: node,
        node,
        nodeKey,
        nodeProps: baseAttrs,
        path,
        plugin: pluginEntry ? editor.plugin(pluginEntry.handle) : undefined,
        slots: {
          children: contentSlot,
          contentBoundary: contentSlot,
          contentRoot: contentSlot,
          externalText: () => contentSlot,
        },
      },
      contentSlot
    );
  };
  REGISTRY_ADAPTER_CACHE.set(TargetComponent as object, AdaptedComponent);
  return AdaptedComponent;
}

function compileWidgetMap(
  kit: CompiledKit,
  widgets?: PlateViewProps['widgets']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(kit);
  const widgetEntries = widgets ? Object.entries(widgets) : [];
  if (widgetEntries.length === 0 && !kit.components?.size) return kitMap;

  const merged = new Map<string, BoundWidgetConfig<any>>(kitMap);
  if (kit.components?.size) {
    for (const [type, rawComp] of kit.components) {
      if (
        merged.has(type) ||
        !isValidReactComponent(rawComp) ||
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

function renderInitialEditableHtml(
  editor: Editor,
  root: string | undefined,
  virtualize: boolean,
  domSpec: DOMSpec | undefined,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  readOnly: boolean
): { readonly __html: string } {
  if (virtualize) return { __html: '' };
  const widgetTypes =
    widgetMap.size > 0 ? new Set(widgetMap.keys()) : undefined;
  return {
    __html: renderNodesBatchHtml(
      editor.read.children(root),
      0,
      domSpec,
      widgetTypes
        ? {
            hasWidgets: () => true,
            renderWidgetStatic: (el, html) =>
              renderStaticWidget(widgetMap, el, html),
            widgetTypes: () => widgetTypes,
          }
        : undefined,
      (n: Descendant) => editor.read.key(n, root) ?? (0 as unknown as NodeKey),
      editor.kit.schema,
      editor.kit,
      readOnly
    ),
  };
}

function attachWidgetInteractionListeners(
  el: HTMLElement,
  onInteract: (ev: Event) => void
): () => void {
  for (const [type, capture] of INTERACT_EVENTS) {
    el.addEventListener(type, onInteract, { capture, passive: true });
  }
  return () => {
    for (const [type, capture] of INTERACT_EVENTS) {
      el.removeEventListener(type, onInteract, capture);
    }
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
  if (!hole.container.isConnected || !isLazyWidget(cfg)) return;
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

/**
 * 4-lane DOM-first React 19 view:
 * - React owns `<div contentEditable>` with frozen SSR editable HTML adoption (`adopt: true`)
 *   and React 19 ref callback with cleanup (zero blank useEffect frame, React Compiler safe).
 * - Viewport/interaction-gated NodeKey portal pool with per-slot ErrorBoundary + Suspense
 *   and compiled O(1) `Map<type, BoundWidgetConfig>` (zero one-widget cliff).
 */
export function PlateView(props: PlateViewProps): React.ReactElement {
  const {
    attributes,
    className,
    decorations,
    domSpec,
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
  } = props;

  const editor = useEditor();
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const internalEditableRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const observedContainersRef = useRef<Set<Element>>(new Set());
  const containerToKeyRef = useRef<WeakMap<Element, NodeKey>>(new WeakMap());
  const activatedKeysRef = useRef<Set<NodeKey>>(new Set());
  const clearedPendingRef = useRef<Map<NodeKey, HTMLElement>>(new Map());
  const prevActivatedRef =
    useRef<ReadonlyMap<NodeKey, HTMLElement>>(EMPTY_ACTIVATED);
  const propsRef = useRef(props);

  const [, bumpRender] = useState(0);
  const [portalState, setPortalState] = useState<{
    readonly activatedLru: ReadonlyMap<NodeKey, HTMLElement>;
    readonly editor: Editor;
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
  }>(() => ({ activatedLru: EMPTY_ACTIVATED, editor, map: EMPTY_HOLES }));

  const activeKit = editor.kit;
  const widgetMap = useMemo(
    () => compileWidgetMap(activeKit, widgets),
    [activeKit, widgets]
  );

  // Sync latest props in layout effect (zero ref writes during render -> React Compiler safe)
  useLayoutEffect(() => {
    propsRef.current = props;
  });

  useLayoutEffect(
    () =>
      subscribeEditorViewState(editor, () => {
        bumpRender((v) => v + 1);
      }),
    [editor]
  );

  const effectiveReadOnly = Boolean(readOnly ?? editor.read.readOnly());
  const makeFrozen = () => ({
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
  const [frozenMarkup, setFrozenMarkup] = useState(makeFrozen);
  if (
    frozenMarkup.editor !== editor ||
    frozenMarkup.root !== root ||
    frozenMarkup.virtualize !== virtualize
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
        const hole = portalState.map.get(evictedKey);
        if (!hole || hole.container !== prevContainer) continue;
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
      }
    }
    clearedPending.clear();
    prevActivatedRef.current = cur;
  }, [portalState.activatedLru, portalState.map, widgetMap]);

  // React 19 ref callback with cleanup: mounts synchronously on commit (zero blank frame)
  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      internalEditableRef.current = el;
      assignRef(propsRef.current.editableRef, el);
      if (!el) return undefined;

      let cachedLiveKit: CompiledKit | null = null;
      let cachedLiveWidgets: PlateViewProps['widgets'];
      let cachedLiveMap: ReadonlyMap<
        string,
        BoundWidgetConfig<any>
      > = new Map();
      let cachedLiveTypes: ReadonlySet<string> | undefined;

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

      const unobserveEl = (c: Element) => {
        observerRef.current?.unobserve?.(c);
        observedContainersRef.current.delete(c);
        containerToKeyRef.current.delete(c);
      };

      const clearObservedContainers = () => {
        for (const observed of observedContainersRef.current) {
          unobserveEl(observed);
        }
      };

      const handleHole = (hole: WidgetHoleInfo) => {
        if (!isLazyWidget(getLiveWidgetMap().get(hole.node.type))) return;
        if (!io) {
          activateLazyKey(hole.key, hole.container);
        } else {
          containerToKeyRef.current.set(hole.container, hole.key);
          observedContainersRef.current.add(hole.container);
          io.observe(hole.container);
        }
      };

      const onInteract = (ev: Event) => {
        const widgetEl = (ev.target as HTMLElement | null)?.closest?.(
          '[data-widget-key]'
        ) as HTMLElement | null;
        const rawKey = widgetEl?.getAttribute('data-widget-key');
        const nodeType = widgetEl?.getAttribute('data-node-type');
        const portal =
          widgetEl &&
          rawKey &&
          nodeType &&
          isLazyWidget(getLiveWidgetMap().get(nodeType))
            ? (widgetEl.querySelector?.(
                '[data-widget-portal="true"]'
              ) as HTMLElement | null)
            : null;
        if (portal) {
          activateLazyKey(Number(rawKey) as unknown as NodeKey, portal);
        }
      };

      const detachInteract = attachWidgetInteractionListeners(el, onInteract);

      const handle = mountEditor(el, editor, {
        ...propsRef.current,
        adopt: true,
        root,
        scrollContainer: scrollContainer ?? el,
        virtualize,
        widgetHooks: {
          hasWidgets: () => getLiveWidgetMap().size > 0,
          onHoleAdded: handleHole,
          onHoleRemoved: (key) => {
            activatedKeysRef.current.delete(key);
            clearedPendingRef.current.delete(key);
            setPortalState((prevState) => {
              const prevContainer =
                prevState.activatedLru.get(key) ??
                prevState.map.get(key)?.container;
              if (prevContainer) unobserveEl(prevContainer);
              if (!prevState.activatedLru.has(key)) return prevState;
              const next = new Map(prevState.activatedLru);
              next.delete(key);
              return { ...prevState, activatedLru: next };
            });
          },
          onHoleUpdated: handleHole,
          onSyncHoles: (nextHoles) => {
            setPortalState((prevState) => {
              const prev =
                prevState.editor === editor ? prevState.map : EMPTY_HOLES;
              const merged = new Map<NodeKey, WidgetHoleInfo>();
              let changed =
                prevState.editor !== editor || prev.size !== nextHoles.size;
              for (const [k, v] of nextHoles) {
                const p = prev.get(k);
                if (p && sameHole(p, v)) {
                  merged.set(k, p);
                } else {
                  changed = true;
                  merged.set(k, v);
                }
              }
              return changed
                ? { ...prevState, editor, map: merged }
                : prevState;
            });
          },
          renderWidgetStatic: (node, childrenHtml) =>
            renderStaticWidget(getLiveWidgetMap(), node, childrenHtml),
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

      activateLazyWidgetsAtSelection();
      const unsubEditor = subscribeEditorChanges(editor, (commit) => {
        if (commit.sessionSwapped) {
          clearObservedContainers();
          clearedPendingRef.current.clear();
        }
        if (commit.kitChanged) bumpRender((v) => v + 1);
        if (commit.selectionChanged || commit.docChanged || commit.kitChanged) {
          activateLazyWidgetsAtSelection();
        }
      });

      handleRef.current = handle;
      propsRef.current.onMounted?.(handle);

      return () => {
        assignRef(propsRef.current.editableRef, null);
        unsubEditor();
        detachInteract();
        clearObservedContainers();
        io?.disconnect();
        observerRef.current = null;
        handleRef.current = null;
        activatedKeysRef.current.clear();
        clearedPendingRef.current.clear();
        prevActivatedRef.current = EMPTY_ACTIVATED;
        propsRef.current.onMounted?.(null);
        handle.destroy();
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
    for (const node of internalEditableRef.current?.querySelectorAll(
      '[data-widget-content="true"]'
    ) ?? []) {
      setCE(node, effectiveReadOnly);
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
    if (!cfg || (isLazyWidget(cfg) && !portalState.activatedLru.has(key))) {
      continue;
    }
    portals.push(
      createElement(PortalSlot, {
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

  const collectSlots = (slotName: string): React.ReactElement[] => {
    const out: React.ReactElement[] = [];
    const seen = new Set<unknown>();
    const items: Array<readonly [unknown, string]> = [];
    const fromKit = activeKit.slots?.get(slotName) ?? [];
    for (let i = 0; i < fromKit.length; i += 1) {
      items.push([
        fromKit[i].component,
        `slot-${slotName}-${fromKit[i].pluginKey}-${i}`,
      ]);
    }
    for (const entry of activeKit.pluginsOrdered) {
      const runtimeSlots = editor.plugin(entry.handle).slots as
        | Readonly<Record<string, unknown>>
        | undefined;
      items.push([
        runtimeSlots?.[slotName],
        `slot-rt-${slotName}-${entry.key}`,
      ]);
    }
    for (const [Comp, key] of items) {
      if (!isValidReactComponent(Comp) || seen.has(Comp)) continue;
      seen.add(Comp);
      out.push(
        createElement(
          WidgetErrorBoundary,
          { key },
          React.createElement(Comp, {
            editableRef: internalEditableRef,
            editor,
          })
        )
      );
    }
    return out;
  };

  return createElement(
    Fragment,
    null,
    ...collectSlots('beforeEditable'),
    React.createElement('div', {
      ...attributes,
      'aria-multiline': 'true',
      className,
      contentEditable: effectiveReadOnly ? 'false' : 'true',
      // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] Renders sanitized editable initial HTML from platejs/core for zero-blank-frame SSR adoption; React never reconciles inner contenteditable fibers.
      dangerouslySetInnerHTML: frozenMarkup.markup,
      'data-editor-root': root ?? 'main',
      'data-placeholder': placeholder,
      onBlur: props.onBlur,
      onDragLeave: props.onDragLeave,
      onDragOver: props.onDragOver,
      onDrop: props.onDrop,
      onFocus: props.onFocus,
      onKeyDown: props.onKeyDown,
      ref: editableRefCallback,
      role: 'textbox',
      spellCheck,
      style: mergedStyle,
      suppressHydrationWarning: true,
    }),
    ...collectSlots('afterEditable'),
    ...portals
  );
}
