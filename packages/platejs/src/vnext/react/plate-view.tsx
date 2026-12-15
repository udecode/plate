import React, {
  Component,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import {
  type Descendant,
  type Editor,
  type ElementNode,
  type NodeKey,
  renderNodeToHtml,
  sanitizeHtmlFragment,
} from '../core';
import {
  type DOMSpec,
  type HighlightRange,
  mountEditor,
  type MountedEditorHandle,
  type MountEditorOptions,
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
  readonly maxActivePortals?: number;
  readonly onMounted?: (handle: MountedEditorHandle | null) => void;
  readonly onSemanticClick?: MountEditorOptions['onSemanticClick'];
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
  readonly spellCheck?: boolean;
  readonly viewportHeightPx?: number;
  readonly virtualize?: boolean;
  readonly widgets?: Readonly<
    Record<string, React.ComponentType<WidgetComponentProps<any>>>
  >;
}

const EMPTY_HOLES: ReadonlyMap<NodeKey, WidgetHoleInfo> = new Map();
const EMPTY_ACTIVATED: ReadonlyMap<NodeKey, HTMLElement> = new Map();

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
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}

function PortalSlotInner({ editor, hole, WidgetComponent }: PortalSlotProps) {
  return createPortal(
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
    prev.hole.key === next.hole.key &&
    prev.hole.container === next.hole.container &&
    prev.hole.contentDOM === next.hole.contentDOM &&
    prev.hole.node === next.hole.node
);
PortalSlot.displayName = 'PortalSlot';

function compileWidgetMap(
  editor: Editor,
  widgets?: Readonly<
    Record<string, React.ComponentType<WidgetComponentProps<any>>>
  >
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(editor.kit);
  if (!widgets) return kitMap;
  let hasPropWidgets = false;
  for (const k in widgets) {
    if (Object.hasOwn(widgets, k)) {
      hasPropWidgets = true;
      break;
    }
  }
  if (!hasPropWidgets) return kitMap;
  const merged = new Map<string, BoundWidgetConfig<any>>(kitMap);
  for (const [type, component] of Object.entries(widgets)) {
    const existing = merged.get(type);
    merged.set(type, {
      component,
      eager: existing?.eager ?? true,
      renderStatic: existing?.renderStatic,
    });
  }
  return merged;
}

function renderInitialEditableHtml(
  editor: Editor,
  root: string | undefined,
  virtualize: boolean,
  domSpec: DOMSpec | undefined,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>
): { readonly __html: string } {
  if (virtualize) return { __html: '' };
  const children = editor.read.children(root);
  const widgetTypes: ReadonlySet<string> | undefined =
    widgetMap.size > 0 ? new Set(widgetMap.keys()) : undefined;
  const resolveKey = (n: Descendant) =>
    editor.read.key(n, root) ?? (0 as NodeKey);
  const renderWidgetStatic =
    widgetMap.size > 0
      ? (el: ElementNode, childrenHtml: string) => {
          const cfg = widgetMap.get(el.type);
          if (!cfg || cfg.eager || !cfg.renderStatic) return undefined;
          return cfg.renderStatic(el, childrenHtml);
        }
      : undefined;

  const parts = new Array<string>(children.length);
  const sharedPath: number[] = [0];
  const hasCustom = Boolean(
    domSpec?.element ||
    domSpec?.leaf ||
    editor.kit.domElementSpecs.size > 0 ||
    editor.kit.domLeafSpecs.length > 0
  );
  const renderOpts = {
    domSpec,
    includeEditorAttrs: true,
    kit: editor.kit,
    renderWidgetStatic,
    resolveKey,
    sanitizeCustomHtml: sanitizeHtmlFragment,
    schema: editor.kit.schema,
    widgetTypes,
  };
  for (let i = 0; i < children.length; i += 1) {
    sharedPath[0] = i;
    parts[i] = renderNodeToHtml(
      children[i],
      hasCustom ? [i] : sharedPath,
      renderOpts,
      false,
      false
    );
  }
  return { __html: parts.join('') };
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

export function PlateView({
  attributes,
  autoFocus,
  className,
  decorations,
  domSpec,
  maxActivePortals = 128,
  onMounted,
  onSemanticClick,
  placeholder,
  readOnly,
  root,
  scrollContainer,
  spellCheck,
  viewportHeightPx,
  virtualize = false,
  widgets,
}: PlateViewProps): React.ReactElement {
  const editor = useEditor();
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const onMountedRef = useRef(onMounted);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const containerToKeyRef = useRef<WeakMap<Element, NodeKey>>(new WeakMap());

  const [portalState, setPortalState] = useState<{
    readonly activatedLru: ReadonlyMap<NodeKey, HTMLElement>;
    readonly editor: Editor;
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
  }>(() => ({ activatedLru: EMPTY_ACTIVATED, editor, map: EMPTY_HOLES }));

  const widgetMap = useMemo(
    () => compileWidgetMap(editor, widgets),
    [editor, widgets]
  );
  const widgetTypesSet = useMemo(
    () => (widgetMap.size > 0 ? new Set(widgetMap.keys()) : undefined),
    [widgetMap]
  );
  const widgetMapRef = useRef(widgetMap);
  const widgetTypesRef = useRef(widgetTypesSet);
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
    onMountedRef.current = onMounted;
    widgetMapRef.current = widgetMap;
    widgetTypesRef.current = widgetTypesSet;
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

  // Frozen SSR/initial editable HTML per (editor, root, virtualize) identity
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
      widgetMap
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
        widgetMap
      ),
      root,
      virtualize,
    });
  }

  const activateKey = useCallback(
    (key: NodeKey, container: HTMLElement) => {
      setPortalState((prevState) => {
        const prev = prevState.activatedLru;
        if (prev.get(key) === container) return prevState;
        // Clear static fallback HTML before hydrating portal into container
        if (container.childNodes.length > 0 && !prev.has(key)) {
          container.textContent = '';
        }
        const next = new Map(prev);
        next.delete(key);
        next.set(key, container);
        // Evict oldest inactive entries when exceeding LRU cap
        while (next.size > maxActivePortals) {
          const oldest = next.keys().next().value;
          if (oldest === undefined || oldest === key) break;
          next.delete(oldest);
        }
        return { ...prevState, activatedLru: next };
      });
    },
    [maxActivePortals]
  );

  // React 19 ref callback with cleanup: mounts synchronously on commit (zero blank frame)
  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return undefined;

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
                    activateKey(key, entry.target as HTMLElement);
                  }
                }
              },
              { root: scrollContainer ?? null, rootMargin: '200px 0px' }
            )
          : null;
      observerRef.current = io;

      const handleHole = (hole: WidgetHoleInfo) => {
        const cfg = widgetMapRef.current.get(hole.node.type);
        const isEager = !cfg || cfg.eager === true || !cfg.renderStatic || !io;
        if (isEager) {
          activateKey(hole.key, hole.container);
        } else {
          containerToKeyRef.current.set(hole.container, hole.key);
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
        const key = Number(rawKey) as NodeKey;
        const portal = widgetEl.querySelector?.(
          '[data-widget-portal="true"]'
        ) as HTMLElement | null;
        if (portal) activateKey(key, portal);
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
          hasWidgets: () => widgetMapRef.current.size > 0,
          onHoleAdded: (hole) => {
            handleHole(hole);
          },
          onHoleRemoved: (key) => {
            setPortalState((prevState) => {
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
            const cfg = widgetMapRef.current.get(node.type);
            if (!cfg || cfg.eager || !cfg.renderStatic) return undefined;
            return cfg.renderStatic(node, childrenHtml);
          },
          widgetTypes: () => widgetTypesRef.current,
        },
      });

      handleRef.current = handle;
      onMountedRef.current?.(handle);

      return () => {
        detachInteract();
        io?.disconnect();
        observerRef.current = null;
        handleRef.current = null;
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
    [activateKey, editor, root, scrollContainer, virtualize]
  );

  // Reactive prop updates without tearing down or remounting the DOM editor instance.
  useEffect(() => {
    handleRef.current?.updateOptions?.({
      attributes,
      className,
      decorations,
      onSemanticClick,
      placeholder,
      readOnly,
      spellCheck,
    });
  }, [
    attributes,
    className,
    decorations,
    onSemanticClick,
    placeholder,
    readOnly,
    spellCheck,
  ]);

  const prevWidgetsRef = useRef(widgets);
  useEffect(() => {
    if (prevWidgetsRef.current !== widgets) {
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
        WidgetComponent: cfg.component,
      })
    );
  }

  return React.createElement(
    React.Fragment,
    null,
    React.createElement('div', {
      'aria-multiline': 'true',
      className,
      contentEditable: readOnly ? 'false' : 'true',
      // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] Renders sanitized editable initial HTML from platejs/core for zero-blank-frame SSR adoption; React never reconciles inner contenteditable fibers.
      dangerouslySetInnerHTML: frozenMarkup.markup,
      'data-editor-root': root ?? 'main',
      'data-placeholder': placeholder,
      ref: editableRefCallback,
      role: 'textbox',
      spellCheck,
      style:
        virtualize && !scrollContainer
          ? {
              maxHeight: `${viewportHeightPx ?? 600}px`,
              overflowY: 'auto',
              position: 'relative',
            }
          : undefined,
      suppressHydrationWarning: true,
    }),
    ...portals
  );
}
