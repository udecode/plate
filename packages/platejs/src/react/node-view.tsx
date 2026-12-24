import React, {
  type ComponentType,
  createElement,
  type ReactNode,
  useContext,
} from 'react';

import {
  defineFacet,
  type Descendant,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  type Plugin,
  type Facet,
  isElementNode,
  type NodeKey,
  type Path,
  type Precedence,
  provide,
  sanitizeHtmlFragment,
  childrenGet,
  nodeKey as plateNodeKey,
  selectionGet,
} from '../core';
import { getTextBlockDirection } from '../core/text-direction';
import type { WidgetHoleHooks, WidgetHoleInfo } from '../dom';
import {
  ContentHole,
  nativeWidgetHostHooks,
  syncContentDOMEditable,
  syncStaticPortalEditable,
} from './content-hole';
import {
  ContentBoundaryOwnerContext,
  ElementProvider,
  linkWidgetContentDOM,
  type NativeHydrationControllerLike,
  type NativeViewFacetCtx,
  normalizeRoot,
  PlateViewRenderersContext,
  PortalReadOnlyContext,
  resolveNodePath,
  restoreDOMSelectionIfDisturbed,
  revealStaticHiddenContentDOM,
  snapshotDOMSelectionInSubtree,
  subscribeSet,
  VIEW_FACET_KIND,
} from './plate-view-shared';
import { isReactOwnedDomNode } from './widget-host';
import type { WidgetComponentProps } from './widgets';

/** HTML attributes spread onto the root element of a React `nodeView` component. */
export type ElementAttributes = Readonly<Record<string, unknown>>;

/** Props received by a React component registered via `nodeView(...)`, aligned with `EditorElementProps`. */
export interface NodeViewProps<T extends ElementNode = ElementNode> {
  readonly attributes: ElementAttributes;
  readonly children: ReactNode;
  readonly editor: Editor;
  readonly element: T;
  readonly nodeKey: NodeKey;
}

/** Progressive hydration strategy for a React `nodeView` component. */
export type NodeViewHydrateMode = 'eager' | 'interact' | 'viewport';

/** Viewport hydration and off-screen parking options for `hydrate: 'viewport'`. */
export interface NodeViewViewportOptions {
  /** Park (unmount) off-screen idle portals when not focused, selected, composing, or dirty. */
  readonly parkOffscreen?: boolean;
  /** `IntersectionObserver` rootMargin (defaults to `'200px 0px'`). */
  readonly rootMargin?: string;
}

/** Declarative 3-tier node view contract (`spec`-only, progressive `hydrate: 'viewport' | 'interact'`, or `hydrate: 'eager'`). */
export interface NodeViewSpec<T extends ElementNode = ElementNode> {
  readonly component?: ComponentType<NodeViewProps<T>>;
  /** Thin shorthand for `hydrate: 'eager'`. Prefer `hydrate: 'eager'` for new code. */
  readonly eager?: boolean;
  /**
   * Canonical hydration tier when `component` is provided (`'viewport' | 'interact' | 'eager'`).
   * Defaults to `'viewport'` when omitted and `eager` is not `true`.
   */
  readonly hydrate?: NodeViewHydrateMode;
  /** Optional predicate preventing off-screen parking while the node holds unsaved local state. */
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly spec?: (node: T, path: Path) => DOMElementSpecHint;
  readonly type: string;
  readonly viewport?: NodeViewViewportOptions;
}

/** Resolved hydration tier for a compiled node view entry. */
export type ResolvedNodeViewTier = 'dom' | 'eager' | 'interact' | 'viewport';

export interface ProgressiveHydrationController extends NativeHydrationControllerLike {
  readonly hydrateKey: (key: NodeKey) => void;
  readonly isHydratedEntry: (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>
  ) => boolean;
}

interface NodeViewRuntime {
  readonly applyStaticFallback: NonNullable<
    WidgetHoleHooks['applyStaticFallback']
  >;
  readonly compileFacetEntries: (
    entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
    dom: Record<string, (n: any, p: Path) => any>,
    widgetConfigs: Map<
      string,
      {
        readonly component: ComponentType<any>;
        readonly eager?: boolean;
        readonly renderStatic?: (node: any, html: string) => string;
      }
    >
  ) => void;
  readonly createHydrationController: (ctx: {
    readonly editable: HTMLElement;
    readonly editor: Editor;
    readonly entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>;
    readonly isComposing: () => boolean;
    readonly root?: string;
    readonly scrollContainer?: HTMLElement | null;
  }) => ProgressiveHydrationController | null;
  readonly hostHooks: Partial<WidgetHoleHooks>;
  readonly isHoleHydrated: (
    ctrl: NativeHydrationControllerLike | null,
    entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
    hole: WidgetHoleInfo
  ) => boolean;
}

/** Compiled node view entry stored inside `nodeViewFacet`. */
export interface CompiledNodeViewEntry<T extends ElementNode = ElementNode> {
  readonly component?: ComponentType<NodeViewProps<T>>;
  readonly eager: boolean;
  readonly hydrate?: NodeViewHydrateMode;
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly parkOffscreen: boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly rootMargin: string;
  readonly runtime: NodeViewRuntime;
  readonly spec?: (node: T, path: Path) => DOMElementSpecHint;
  readonly tier: ResolvedNodeViewTier;
  readonly type: string;
  readonly widgetComponent?: ComponentType<WidgetComponentProps<T>>;
}

const baseNodeViewFacet =
  /*#__PURE__*/
  defineFacet<
    CompiledNodeViewEntry<any>,
    ReadonlyMap<string, CompiledNodeViewEntry<any>>
  >('platejs/react:nodeView', (entries) => {
    const map = new Map<string, CompiledNodeViewEntry<any>>();
    for (const entry of entries) {
      if (!map.has(entry.type)) map.set(entry.type, entry);
    }
    return map;
  });

/** AX-W3 facet collecting `nodeView(...)` declarations keyed by element type. */
export const nodeViewFacet: Facet<
  CompiledNodeViewEntry<any>,
  ReadonlyMap<string, CompiledNodeViewEntry<any>>
> =
  /*#__PURE__*/
  Object.freeze({
    ...baseNodeViewFacet,
    [VIEW_FACET_KIND]: (
      entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
      ctx: NativeViewFacetCtx
    ) => {
      const rt = entries.values().next().value?.runtime;
      if (!rt) return;
      rt.compileFacetEntries(entries, ctx.dom, ctx.widgets);
      for (const t of entries.keys()) ctx.nodeTypes.add(t);
      ctx.applyStatic = rt.applyStaticFallback;
      ctx.hooks = rt.hostHooks;
      ctx.hydration = {
        createController: rt.createHydrationController,
        entries,
        isHoleHydrated: rt.isHoleHydrated,
      };
    },
  });

function createWidgetAdapter<T extends ElementNode>(
  Component: ComponentType<NodeViewProps<T>>
): ComponentType<WidgetComponentProps<T>> {
  function AdaptedNodeView({
    contentDOM,
    editor,
    node,
    nodeKey,
  }: WidgetComponentProps<T>) {
    const renderers = useContext(PlateViewRenderersContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const { root } = renderers;
    const path = resolveNodePath(editor, node, nodeKey, root) ?? [];
    const isVoid = editor.state.schema.isVoid(node.type);
    const isInline = editor.state.schema.isInline(node.type);

    const contentSlot =
      isVoid && isInline
        ? null
        : createElement(ContentHole, {
            contentDOM,
            nodeType: node.type,
            path,
            readOnly,
            root,
          });

    const dir =
      !isInline && !isVoid
        ? getTextBlockDirection(node, editor.state.schema)
        : undefined;

    const attributes: ElementAttributes = {
      ...(isVoid
        ? {
            contentEditable: false,
            ...(isInline ? { 'data-editor-inline': 'true' } : {}),
            suppressContentEditableWarning: true,
          }
        : {}),
      ...(dir ? { dir } : {}),
      'data-editor-node': 'element',
      'data-editor-node-key': String(nodeKey),
    };

    const childCount = Array.isArray(node.children) ? node.children.length : 0;
    const body = createElement(
      Component as ComponentType<Omit<NodeViewProps<T>, 'children'>>,
      {
        attributes,
        editor,
        element: node,
        nodeKey,
      },
      contentSlot
    );

    return createElement(
      ContentBoundaryOwnerContext.Provider,
      {
        value: {
          childCount,
          contentDOM,
          ownerPath: path,
          renderChildrenRange: () => contentSlot,
          wrappedContentSlot: contentSlot,
        },
      },
      createElement(
        ElementProvider,
        { value: { element: node, nodeKey, path, root } },
        body
      )
    );
  }
  AdaptedNodeView.displayName = `NodeView(${Component.displayName ?? Component.name ?? 'Anonymous'})`;
  return AdaptedNodeView;
}

interface SelectionPinSnapshot {
  readonly keys: Set<NodeKey>;
  readonly topBlockRanges: ReadonlyArray<readonly [number, number]>;
}

function collectSelectionPins(
  editor: Editor,
  root: string | undefined
): SelectionPinSnapshot {
  const keys = new Set<NodeKey>();
  const topBlockRanges: Array<readonly [number, number]> = [];
  const sel = selectionGet(editor);
  if (
    !sel ||
    sel.kind === 'record' ||
    normalizeRoot(sel.root) !== normalizeRoot(root)
  ) {
    return { keys, topBlockRanges };
  }
  const addPathKeys = (p: Path) => {
    for (let len = 1; len <= p.length; len += 1) {
      const k = plateNodeKey(
        editor,
        len === p.length ? p : p.slice(0, len),
        root
      );
      if (k !== null) keys.add(k);
    }
  };
  const addDesc = (node: Descendant, path: Path) => {
    if (!isElementNode(node)) return;
    const k = plateNodeKey(editor, path, root);
    if (k !== null) keys.add(k);
    for (let i = 0; i < node.children.length; i += 1) {
      if (isElementNode(node.children[i])) {
        addDesc(node.children[i], [...path, i]);
      }
    }
  };
  const add = (p?: Path) => p && addPathKeys(p);
  const addRange = (a: Path, f: Path) => {
    addPathKeys(a);
    addPathKeys(f);
    if (a[0] === undefined || f[0] === undefined) return;
    const lo = Math.min(a[0], f[0]);
    const hi = Math.max(a[0], f[0]);
    topBlockRanges.push([lo, hi]);
    if (lo === hi) return;
    const children = childrenGet(editor, root);
    const end = Math.min(hi, children.length - 1);
    // Cap eager per-block enumeration for massive Select-All; `canPark` also enforces O(1) range pins.
    if (end - lo > 1024) return;
    for (let i = lo; i <= end; i += 1) {
      if (i === lo || i === hi) {
        const k = plateNodeKey(editor, [i], root);
        if (k !== null) keys.add(k);
      } else if (children[i]) {
        addDesc(children[i], [i]);
      }
    }
  };
  if (sel.kind === 'node') {
    for (const p of sel.paths) add(p);
  } else if (sel.kind === 'grid') {
    add(sel.tablePath);
    add(sel.anchorCellPath);
    add(sel.focusCellPath);
  } else if (sel.kind === 'multi-range') {
    for (const r of sel.ranges) addRange(r.anchor.path, r.focus.path);
  } else {
    addRange(sel.anchor.path, sel.focus.path);
  }
  return { keys, topBlockRanges };
}

const STATIC_SLOT_MARKER = '<span data-static-content-slot="true"></span>';

function replaceStaticPortalHtml(portal: HTMLElement, html: string): void {
  for (const ch of [...portal.childNodes]) {
    if (!isReactOwnedDomNode(ch)) ch.remove();
  }
  const tpl = portal.ownerDocument.createElement('template');
  tpl.innerHTML = sanitizeHtmlFragment(html);
  portal.append(tpl.content);
}

function hideStaticContentDOM(contentDOM: HTMLElement): void {
  if (contentDOM.getAttribute('data-widget-static-hidden') !== 'true') {
    contentDOM.setAttribute(
      'data-widget-static-prev-display',
      contentDOM.style.display
    );
  }
  contentDOM.hidden = true;
  contentDOM.setAttribute('data-widget-static-hidden', 'true');
  contentDOM.style.display = 'none';
}

function applyStaticFallback(
  portal: HTMLElement,
  host: HTMLElement,
  contentDOM: HTMLElement | null,
  node: ElementNode,
  isVoid: boolean,
  readOnly: boolean,
  renderStatic: (node: ElementNode, childrenHtml: string) => string | undefined
): void {
  const savedSel = contentDOM
    ? snapshotDOMSelectionInSubtree(contentDOM)
    : null;
  if (contentDOM && portal.contains(contentDOM) && host !== portal) {
    host.appendChild(contentDOM);
  }
  const canEmbedLiveContent = Boolean(!isVoid && contentDOM);
  const raw = renderStatic(
    node,
    canEmbedLiveContent
      ? STATIC_SLOT_MARKER
      : isVoid
        ? ''
        : (contentDOM?.innerHTML ?? '')
  );
  if (!raw) return;
  portal.setAttribute('data-widget-static', 'true');
  replaceStaticPortalHtml(portal, raw);

  if (canEmbedLiveContent && contentDOM) {
    const slotEls = Array.from(
      portal.querySelectorAll<HTMLElement>('[data-static-content-slot="true"]')
    );
    if (slotEls.length > 0) {
      revealStaticHiddenContentDOM(contentDOM);
      const moveTarget =
        contentDOM.tagName === 'TBODY' &&
        contentDOM.parentElement?.tagName === 'TABLE' &&
        contentDOM.parentElement.parentElement === host
          ? contentDOM.parentElement
          : contentDOM;
      slotEls[0].replaceWith(moveTarget);
      if (slotEls.length > 1) {
        const dupHtml = sanitizeHtmlFragment(contentDOM.innerHTML);
        for (let i = 1; i < slotEls.length; i += 1) {
          const dupTpl = portal.ownerDocument.createElement('template');
          dupTpl.innerHTML = dupHtml;
          slotEls[i].replaceWith(dupTpl.content);
        }
      }
      linkWidgetContentDOM(contentDOM, host);
      syncContentDOMEditable(portal, contentDOM, readOnly);
      syncStaticPortalEditable(portal, contentDOM, readOnly);
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
      return;
    }
    const fallbackRaw = renderStatic(node, contentDOM.innerHTML);
    if (fallbackRaw) replaceStaticPortalHtml(portal, fallbackRaw);
  }
  if (contentDOM) {
    hideStaticContentDOM(contentDOM);
    syncStaticPortalEditable(portal, contentDOM, readOnly);
  }
}

function createProgressiveHydrationController(ctx: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>;
  readonly isComposing: () => boolean;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
}): ProgressiveHydrationController {
  const { editable, editor, isComposing, root, scrollContainer } = ctx;
  let currentEntries = ctx.entries;
  const hydratedKeys = new Set<NodeKey>();
  const parkableHydratedKeys = new Set<NodeKey>();
  const intersectingKeys = new Set<NodeKey>();
  const holesByKey = new Map<NodeKey, WidgetHoleInfo>();
  const hostByKey = new Map<NodeKey, HTMLElement>();
  const keyByHost = new Map<HTMLElement, NodeKey>();
  const keyByContainer = new Map<HTMLElement, NodeKey>();
  const parkedHeights = new Map<NodeKey, number>();
  const savedMinHeights = new Map<HTMLElement, string>();
  const observedHostMargin = new Map<HTMLElement, string>();
  const observersByMargin = new Map<string, IntersectionObserver>();
  const listeners = new Set<() => void>();
  const oscillationByKey = new Map<
    NodeKey,
    { count: number; scrollTop: number }
  >();
  const restoredMinHeightAt = new Map<NodeKey, number>();
  const heightLockedKeys = new Set<NodeKey>();
  const ac = new AbortController();
  let version = 0;
  let draggingActive = false;
  let destroyed = false;

  const getScrollTop = () =>
    scrollContainer?.scrollTop ??
    editable.ownerDocument.defaultView?.scrollY ??
    0;

  const notify = () => {
    if (destroyed) return;
    version += 1;
    for (const fn of [...listeners]) fn();
  };

  const getHostEl = (hole: WidgetHoleInfo): HTMLElement =>
    hole.container.parentElement?.hasAttribute('data-widget-key')
      ? hole.container.parentElement
      : hole.container;

  const markHydrated = (
    key: NodeKey,
    entry?: CompiledNodeViewEntry<any>
  ): boolean => {
    if (hydratedKeys.has(key)) return false;
    hydratedKeys.add(key);
    if (entry?.tier === 'viewport' && entry.parkOffscreen) {
      parkableHydratedKeys.add(key);
    }
    return true;
  };

  const captureParkedHeight = (key: NodeKey, hole: WidgetHoleInfo): void => {
    const host = getHostEl(hole);
    const rect = host.getBoundingClientRect();
    if (rect.height > 0) parkedHeights.set(key, rect.height);
  };

  const applyParkedMinHeight = (key: NodeKey, host: HTMLElement): void => {
    const h = parkedHeights.get(key);
    if (h && h > 0) {
      if (!savedMinHeights.has(host)) {
        savedMinHeights.set(host, host.style.minHeight);
      }
      host.style.minHeight = `${h}px`;
    }
  };

  const restoreSavedMinHeight = (host: HTMLElement): boolean => {
    const prev = savedMinHeights.get(host);
    if (prev !== undefined) {
      host.style.minHeight = prev;
      savedMinHeights.delete(host);
      return true;
    }
    return false;
  };

  const isKeyInSelection = (
    key: NodeKey,
    hole: WidgetHoleInfo,
    pins: SelectionPinSnapshot
  ): boolean => {
    if (pins.keys.has(key)) return true;
    if (!pins.topBlockRanges.length) return false;
    const path = resolveNodePath(editor, hole.node, key, root);
    const topIdx = path?.[0];
    if (topIdx === undefined) return false;
    for (const [lo, hi] of pins.topBlockRanges) {
      if (topIdx >= lo && topIdx <= hi) return true;
    }
    return false;
  };

  const canPark = (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>,
    hole: WidgetHoleInfo,
    selPins?: SelectionPinSnapshot
  ): boolean => {
    if (!entry.parkOffscreen || entry.tier !== 'viewport') return false;
    if (isComposing() || draggingActive) return false;
    if (heightLockedKeys.has(key)) return false;
    const host = getHostEl(hole);
    if (
      editable.hasAttribute('data-editor-dragging') ||
      host.hasAttribute('data-editor-dragging') ||
      Boolean(host.closest('[data-editor-dragging]'))
    ) {
      return false;
    }
    const active = editable.ownerDocument.activeElement;
    if (active && (active === host || host.contains(active))) return false;
    const pins = selPins ?? collectSelectionPins(editor, root);
    if (isKeyInSelection(key, hole, pins)) return false;
    if (entry.isDirty?.(hole.node, key)) return false;
    return true;
  };

  const parkKey = (key: NodeKey, hole: WidgetHoleInfo): void => {
    const lastRestore = restoredMinHeightAt.get(key);
    if (lastRestore !== undefined && Date.now() - lastRestore < 250) {
      const scrollTop = getScrollTop();
      const prev = oscillationByKey.get(key);
      if (prev && prev.scrollTop === scrollTop) {
        prev.count += 1;
        if (prev.count >= 2) {
          heightLockedKeys.add(key);
          return;
        }
      } else {
        oscillationByKey.set(key, { count: 1, scrollTop });
      }
    }
    captureParkedHeight(key, hole);
    hydratedKeys.delete(key);
    parkableHydratedKeys.delete(key);
  };

  const tryParkKey = (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>,
    hole: WidgetHoleInfo,
    selPins?: SelectionPinSnapshot
  ): boolean => {
    if (!canPark(key, entry, hole, selPins)) return false;
    const was = hydratedKeys.has(key);
    parkKey(key, hole);
    return was && !hydratedKeys.has(key);
  };

  const tryParkIdle = (selPins?: SelectionPinSnapshot): boolean => {
    if (!parkableHydratedKeys.size) return false;
    let changed = false;
    for (const key of [...parkableHydratedKeys]) {
      if (intersectingKeys.has(key)) continue;
      const hole = holesByKey.get(key);
      const entry = hole ? currentEntries.get(hole.node.type) : undefined;
      if (
        !hole ||
        !entry ||
        entry.tier !== 'viewport' ||
        !entry.parkOffscreen
      ) {
        parkableHydratedKeys.delete(key);
        continue;
      }
      if (tryParkKey(key, entry, hole, selPins)) changed = true;
    }
    return changed;
  };

  const hydrateKey = (key: NodeKey): void => {
    if (destroyed) return;
    const hole = holesByKey.get(key);
    if (
      markHydrated(key, hole ? currentEntries.get(hole.node.type) : undefined)
    ) {
      notify();
    }
  };

  const getObserver = (margin: string): IntersectionObserver | null => {
    const win = editable.ownerDocument.defaultView;
    const IO =
      win?.IntersectionObserver ??
      (typeof IntersectionObserver !== 'undefined'
        ? IntersectionObserver
        : undefined);
    if (!IO) return null;
    let observer = observersByMargin.get(margin);
    if (!observer) {
      observer = new IO(
        (ioEntries) => {
          if (destroyed) return;
          let changed = false;
          let selPins: SelectionPinSnapshot | undefined;
          for (const ioEntry of ioEntries) {
            const key = keyByHost.get(ioEntry.target as HTMLElement);
            const hole = key !== undefined ? holesByKey.get(key) : undefined;
            const entry = hole ? currentEntries.get(hole.node.type) : undefined;
            if (key === undefined || !hole || entry?.tier !== 'viewport') {
              continue;
            }
            if (ioEntry.isIntersecting) {
              intersectingKeys.add(key);
              if (markHydrated(key, entry)) changed = true;
            } else {
              intersectingKeys.delete(key);
              if (hydratedKeys.has(key)) {
                selPins ??= collectSelectionPins(editor, root);
                if (tryParkKey(key, entry, hole, selPins)) changed = true;
              }
            }
          }
          if (changed) notify();
        },
        { root: scrollContainer ?? null, rootMargin: margin }
      );
      observersByMargin.set(margin, observer);
    }
    return observer;
  };

  const unobserveHost = (host: HTMLElement) => {
    const margin = observedHostMargin.get(host);
    if (margin !== undefined) {
      observersByMargin.get(margin)?.unobserve(host);
      observedHostMargin.delete(host);
    }
    restoreSavedMinHeight(host);
    keyByHost.delete(host);
  };

  const collectKeysFromTarget = (target: EventTarget | null): NodeKey[] => {
    if (!target || typeof target !== 'object' || !('nodeType' in target)) {
      return [];
    }
    const keys: NodeKey[] = [];
    const node = target as Node;
    let cur: HTMLElement | null =
      node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
    while (cur && cur !== editable) {
      const hit = keyByHost.get(cur);
      if (hit !== undefined) keys.push(hit);
      cur = cur.parentElement;
    }
    return keys;
  };

  const isProgressiveEntry = (
    entry: CompiledNodeViewEntry<any> | undefined
  ): entry is CompiledNodeViewEntry<any> =>
    Boolean(entry && (entry.tier === 'viewport' || entry.tier === 'interact'));

  const hydrateProgressiveKey = (key: NodeKey): boolean => {
    if (hydratedKeys.has(key)) return false;
    const hole = holesByKey.get(key);
    const entry = hole ? currentEntries.get(hole.node.type) : undefined;
    return isProgressiveEntry(entry) && markHydrated(key, entry);
  };

  const applyStaticForHole = (
    container: HTMLElement,
    host: HTMLElement,
    hole: WidgetHoleInfo,
    entry: CompiledNodeViewEntry<any>
  ) => {
    if (!entry.renderStatic) return;
    applyStaticFallback(
      container,
      host,
      hole.contentDOM,
      hole.node,
      editor.state.schema.isVoid(hole.node.type),
      Boolean(editor.state.readOnly),
      entry.renderStatic
    );
  };

  const onInteractEvent = (event: Event) => {
    let changed = false;
    for (const key of collectKeysFromTarget(event.target)) {
      if (hydrateProgressiveKey(key)) changed = true;
    }
    if (changed) notify();
  };

  const listenerSpecs: ReadonlyArray<
    readonly [EventTarget, readonly string[], EventListener, boolean?]
  > = [
    [
      editable,
      ['pointerover', 'pointerenter', 'pointerdown', 'focusin', 'focus'],
      onInteractEvent,
    ],
    [editable, ['focusout'], () => tryParkIdle() && notify()],
    [editable, ['dragstart'], () => (draggingActive = true)],
    [
      editable.ownerDocument.defaultView ?? editable.ownerDocument,
      ['dragend', 'drop'],
      () => {
        if (!draggingActive) return;
        draggingActive = false;
        if (tryParkIdle()) notify();
      },
    ],
    [
      scrollContainer ?? editable.ownerDocument,
      ['scroll'],
      () => {
        heightLockedKeys.clear();
        oscillationByKey.clear();
      },
      true,
    ],
  ];
  for (const [target, names, fn, passive] of listenerSpecs) {
    for (const name of names) {
      target.addEventListener(name, fn, {
        capture: true,
        ...(passive && { passive: true }),
        signal: ac.signal,
      });
    }
  }

  const hydrateSelectedNodes = (): boolean => {
    const selPins = collectSelectionPins(editor, root);
    let changed = false;
    for (const key of selPins.keys) {
      if (hydrateProgressiveKey(key)) changed = true;
    }
    if (tryParkIdle(selPins)) changed = true;
    return changed;
  };

  const unsubCommit = editor.subscribe((commit) => {
    if (
      !destroyed &&
      (commit.selectionChanged || commit.docChanged || commit.sessionSwapped) &&
      hydrateSelectedNodes()
    ) {
      notify();
    }
  });

  const keyStores: ReadonlyArray<{
    delete(k: NodeKey): unknown;
    clear(): void;
  }> = [
    hydratedKeys,
    parkableHydratedKeys,
    intersectingKeys,
    parkedHeights,
    oscillationByKey,
    restoredMinHeightAt,
    heightLockedKeys,
  ];

  const syncHolesImpl = (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => {
    if (destroyed) return;
    for (const [key, prevHost] of [...hostByKey]) {
      const nextHole = holes.get(key);
      const nextHost = nextHole ? getHostEl(nextHole) : null;
      const stillProgressive = Boolean(
        nextHole && isProgressiveEntry(currentEntries.get(nextHole.node.type))
      );
      if (!nextHole || !stillProgressive || nextHost !== prevHost) {
        const prevHole = holesByKey.get(key);
        if (prevHole) keyByContainer.delete(prevHole.container);
        unobserveHost(prevHost);
        hostByKey.delete(key);
        holesByKey.delete(key);
        if (!nextHole || !stillProgressive) {
          for (const store of keyStores) store.delete(key);
        }
      }
    }

    const selPins = collectSelectionPins(editor, root);
    let changed = false;
    for (const [key, hole] of holes) {
      const entry = currentEntries.get(hole.node.type);
      if (!isProgressiveEntry(entry)) continue;
      const prevHole = holesByKey.get(key);
      if (prevHole && prevHole.container !== hole.container) {
        keyByContainer.delete(prevHole.container);
      }
      holesByKey.set(key, hole);
      keyByContainer.set(hole.container, key);
      const host = getHostEl(hole);
      const prevHost = hostByKey.get(key);
      if (prevHost !== host) {
        if (prevHost) unobserveHost(prevHost);
        hostByKey.set(key, host);
        keyByHost.set(host, key);
      }
      if (!hydratedKeys.has(key)) {
        if (
          hole.container.getAttribute('data-widget-static') !== 'true' &&
          !hole.container.childNodes.length
        ) {
          applyStaticForHole(hole.container, host, hole, entry);
        }
        applyParkedMinHeight(key, host);
      }
      if (entry.tier === 'viewport') {
        const observer = getObserver(entry.rootMargin);
        if (!observer) {
          if (markHydrated(key, entry)) changed = true;
        } else if (observedHostMargin.get(host) !== entry.rootMargin) {
          const prevMargin = observedHostMargin.get(host);
          if (prevMargin !== undefined) {
            observersByMargin.get(prevMargin)?.unobserve(host);
          }
          observer.observe(host);
          observedHostMargin.set(host, entry.rootMargin);
        }
      }
      if (
        !hydratedKeys.has(key) &&
        selPins.keys.has(key) &&
        markHydrated(key, entry)
      ) {
        changed = true;
      }
    }
    if (changed) notify();
  };

  const isHydratedEntry = (key: NodeKey, entry?: CompiledNodeViewEntry<any>) =>
    !entry || entry.tier === 'eager'
      ? true
      : entry.tier === 'dom'
        ? false
        : hydratedKeys.has(key);

  return {
    destroy() {
      destroyed = true;
      ac.abort();
      unsubCommit();
      for (const observer of observersByMargin.values()) observer.disconnect();
      for (const [host, prev] of savedMinHeights) host.style.minHeight = prev;
      for (const store of [
        savedMinHeights,
        observersByMargin,
        observedHostMargin,
        keyByHost,
        keyByContainer,
        hostByKey,
        holesByKey,
        listeners,
        ...keyStores,
      ]) {
        store.clear();
      }
    },
    getSnapshot: () => version,
    hydrateKey,
    isHydrated: (hole) =>
      isHydratedEntry(hole.key, currentEntries.get(hole.node.type)),
    isHydratedEntry,
    onPortalMount(container) {
      const key = keyByContainer.get(container);
      if (key === undefined) return;
      parkedHeights.delete(key);
      const hole = holesByKey.get(key);
      if (hole && restoreSavedMinHeight(getHostEl(hole))) {
        restoredMinHeightAt.set(key, Date.now());
      }
    },
    onPortalUnmount(container) {
      if (destroyed || !container.isConnected) return;
      const key = keyByContainer.get(container);
      if (key === undefined) return;
      const hole = holesByKey.get(key);
      const entry = hole ? currentEntries.get(hole.node.type) : undefined;
      if (!hole || !entry || entry.tier === 'eager' || hydratedKeys.has(key)) {
        return;
      }
      const host = getHostEl(hole);
      applyStaticForHole(container, host, hole, entry);
      applyParkedMinHeight(key, host);
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
    syncHoles: syncHolesImpl,
    updateEntries(nextEntries) {
      if (destroyed) return;
      currentEntries = nextEntries as ReadonlyMap<
        string,
        CompiledNodeViewEntry<any>
      >;
      if (holesByKey.size) syncHolesImpl(new Map(holesByKey));
    },
  };
}

const NATIVE_NODE_VIEW_RUNTIME: NodeViewRuntime = {
  applyStaticFallback,
  compileFacetEntries: (entries, dom, widgetConfigs) => {
    for (const [t, entry] of entries) {
      if (entry.spec) dom[t] = entry.spec;
      if (entry.widgetComponent) {
        widgetConfigs.set(t, {
          component: entry.widgetComponent,
          eager: entry.tier === 'eager' || !entry.spec,
          ...(entry.renderStatic ? { renderStatic: entry.renderStatic } : {}),
        });
      }
    }
  },
  createHydrationController: (ctx) => {
    for (const entry of ctx.entries.values()) {
      if (entry.tier === 'viewport' || entry.tier === 'interact') {
        return createProgressiveHydrationController(ctx);
      }
    }
    return null;
  },
  hostHooks: nativeWidgetHostHooks,
  isHoleHydrated: (ctrl, entries, hole) => {
    const entry = entries.get(hole.node.type);
    if (!entry || entry.tier === 'eager') return true;
    if (entry.tier === 'dom') return false;
    return ctrl ? ctrl.isHydrated(hole) : false;
  },
};

function isDevEnvironment(): boolean {
  try {
    return (
      typeof process === 'undefined' || process.env?.NODE_ENV !== 'production'
    );
  } catch {
    return true;
  }
}

/**
 * Declares a 3-tier native node view extension via `nodeViewFacet`:
 * - Tier 1 (`spec` only): pure DOM via reconciler, 0 React fibers.
 * - Tier 2 (`spec` + `component` + `hydrate: 'viewport' | 'interact'`): pure DOM at boot,
 *   progressively hydrates keyed React portal on viewport intersection or interaction while preserving selection.
 * - Tier 3 (`eager: true` or `hydrate: 'eager'`): mounts the React portal immediately whenever in DOM.
 *
 * When `component` is provided without `hydrate` or `eager`, defaults to `'viewport'`.
 * Throws in development if `component` has neither `spec`, `renderStatic`, nor `eager: true`.
 */
export function nodeView<T extends ElementNode = ElementNode>(
  view: NodeViewSpec<T>,
  options?: { readonly precedence?: Precedence }
): Plugin {
  if (!view.type) {
    throw new Error('nodeView() requires a non-empty element `type`.');
  }
  if (!view.component && !view.spec) {
    throw new Error(
      `nodeView("${view.type}") requires at least a \`spec\` or a \`component\`.`
    );
  }
  if (
    view.eager === true &&
    view.hydrate !== undefined &&
    view.hydrate !== 'eager'
  ) {
    throw new Error(
      `nodeView("${view.type}") cannot combine \`eager: true\` with \`hydrate: "${view.hydrate}"\`.`
    );
  }
  if (
    view.component &&
    !view.spec &&
    !view.renderStatic &&
    view.eager !== true &&
    view.hydrate !== 'eager' &&
    isDevEnvironment()
  ) {
    throw new Error(
      `nodeView("${view.type}") with \`component\` requires \`spec\`, \`renderStatic\`, or \`eager: true\` so SSR never silently drops markup.`
    );
  }

  const tier: ResolvedNodeViewTier = !view.component
    ? 'dom'
    : view.eager === true || view.hydrate === 'eager'
      ? 'eager'
      : view.hydrate === 'interact'
        ? 'interact'
        : 'viewport';

  const compiled: CompiledNodeViewEntry<T> = Object.freeze({
    ...(view.component
      ? {
          component: view.component,
          widgetComponent: createWidgetAdapter(view.component),
        }
      : {}),
    eager: tier === 'eager',
    ...(view.hydrate !== undefined ? { hydrate: view.hydrate } : {}),
    ...(view.isDirty ? { isDirty: view.isDirty } : {}),
    parkOffscreen: view.viewport?.parkOffscreen === true,
    ...(view.renderStatic ? { renderStatic: view.renderStatic } : {}),
    rootMargin: view.viewport?.rootMargin ?? '200px 0px',
    runtime: NATIVE_NODE_VIEW_RUNTIME,
    ...(view.spec ? { spec: view.spec } : {}),
    tier,
    type: view.type,
  });

  return provide(nodeViewFacet, compiled, options);
}
