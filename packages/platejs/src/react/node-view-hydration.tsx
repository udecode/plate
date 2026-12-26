import { useLayoutEffect, useMemo } from 'react';

import {
  childrenGet,
  type Descendant,
  type Editor,
  isElementNode,
  type NodeKey,
  nodeKey as plateNodeKey,
  type Path,
  selectionGet,
} from '../core';
import { getOrInit } from '../core/plugin-utils';
import type { WidgetHoleInfo } from '../dom/types';
import type {
  CompiledNodeViewEntry,
  ProgressiveHydrationController,
} from './node-view';
import { applyStaticFallback } from './node-view-host-sync';
import {
  type HydrationBridgeLike,
  type NativeHydrationControllerLike,
  normalizeRoot,
  notifySetSafe,
  resolveNodePath,
  subscribeSet,
} from './plate-view-shared';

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
  const addKey = (p: Path) => {
    const k = plateNodeKey(editor, p, root);
    if (k !== null) keys.add(k);
  };
  const add = (p?: Path) => {
    if (!p) return;
    for (let len = 1; len <= p.length; len += 1) {
      addKey(len === p.length ? p : p.slice(0, len));
    }
  };
  const addDesc = (node: Descendant, path: Path) => {
    if (!isElementNode(node)) return;
    addKey(path);
    node.children.forEach((c, i) => addDesc(c, [...path, i]));
  };
  const addRange = (a: Path, f: Path) => {
    add(a);
    add(f);
    if (a[0] === undefined || f[0] === undefined) return;
    const lo = Math.min(a[0], f[0]);
    const hi = Math.max(a[0], f[0]);
    topBlockRanges.push([lo, hi]);
    if (lo === hi) return;
    const children = childrenGet(editor, root);
    const end = Math.min(hi, children.length - 1);
    if (end - lo > 1024) return;
    for (let i = lo; i <= end; i += 1) {
      if (i === lo || i === hi) add([i]);
      else if (children[i]) addDesc(children[i], [i]);
    }
  };
  if (sel.kind === 'node') sel.paths.forEach(add);
  else if (sel.kind === 'grid') {
    [sel.tablePath, sel.anchorCellPath, sel.focusCellPath].forEach(add);
  } else if (sel.kind === 'multi-range') {
    sel.ranges.forEach((r) => addRange(r.anchor.path, r.focus.path));
  } else addRange(sel.anchor.path, sel.focus.path);
  return { keys, topBlockRanges };
}

export interface HydrationControllerCtx {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>;
  readonly isComposing: () => boolean;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
}

const isProgEntry = (
  entry: CompiledNodeViewEntry<any> | undefined
): entry is CompiledNodeViewEntry<any> =>
  Boolean(entry && (entry.tier === 'viewport' || entry.tier === 'interact'));

/** Creates a progressive viewport/interaction hydration controller when any entry is non-eager. */
export const createHydrationController = (
  ctx: HydrationControllerCtx
): ProgressiveHydrationController | null =>
  [...ctx.entries.values()].some(isProgEntry)
    ? createProgressiveHydrationController(ctx)
    : null;

function createNativeHydrationStore() {
  let bridge: HydrationBridgeLike | null = null;
  let ctrl: NativeHydrationControllerLike | null = null;
  let onSync: (() => void) | null = null;
  let unsub: (() => void) | null = null;
  let owner: readonly unknown[] | null = null;
  const ls = new Set<() => void>();
  const teardown = () => {
    unsub?.();
    ctrl?.destroy();
    unsub = null;
    ctrl = null;
    owner = null;
  };
  return {
    destroy: () => {
      onSync = null;
      teardown();
    },
    getBridge: () => bridge,
    getCtrl: () => ctrl,
    setBridge: (next: HydrationBridgeLike) => (bridge = next),
    setHoles: (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) =>
      ctrl?.syncHoles(holes),
    setSync: (fn: (() => void) | null) => {
      onSync = fn;
    },
    subscribe: (l: () => void) => subscribeSet(ls, l),
    sync(ctx: any) {
      if (!ctx.editable || !ctx.hasHandle) {
        teardown();
        return;
      }
      const nextOwner = [
        ctx.editor,
        ctx.editable,
        ctx.root,
        ctx.scrollContainer,
      ];
      if (ctrl && owner?.some((v, i) => v !== nextOwner[i])) teardown();
      if (ctrl) ctrl.updateEntries(ctx.entries);
      else {
        ctrl = createHydrationController(ctx);
        if (!ctrl) return;
        owner = nextOwner;
        unsub = ctrl.subscribe(() => notifySetSafe(ls));
      }
      if (ctx.holes?.size) ctrl.syncHoles(ctx.holes);
    },
    syncNow: () => onSync?.(),
  };
}

/** React bridge syncing a `PlateView` session with progressive `nodeView` hydration state. */
export function NativeHydrationSync({
  onBump,
  session,
}: Readonly<{ onBump: () => void; session: any }>): null {
  const store = useMemo(() => createNativeHydrationStore(), []);
  const hyd = session.native?.hydration;
  const {
    editor,
    handleRef,
    hydBox,
    internalEditableRef,
    isComposingRef,
    mountedEditable,
    props: { root, scrollContainer },
    resolvedScrollRef,
    stRef,
  } = session;
  hydBox.set(
    store.setBridge({
      isHydrated: (hole: WidgetHoleInfo) =>
        !hyd || hyd.isHoleHydrated(store.getCtrl(), hyd.entries, hole),
      onHoles: store.setHoles,
      onMount: (c: HTMLElement, mounted: boolean) => {
        if (mounted) store.getCtrl()?.onPortalMount(c);
        else if (c.isConnected) store.getCtrl()?.onPortalUnmount(c);
      },
      sync: store.syncNow,
    })
  );
  useLayoutEffect(() => store.subscribe(onBump), [onBump, store]);
  useLayoutEffect(() => {
    hydBox.set(store.getBridge());
    return () => hydBox.set(null);
  }, [hydBox, store]);
  useLayoutEffect(() => {
    const run = () => {
      if (!hyd) {
        store.destroy();
        return;
      }
      const h = stRef.current?.h;
      store.sync({
        editable: internalEditableRef.current ?? mountedEditable,
        editor,
        entries: hyd.entries,
        hasHandle: Boolean(handleRef.current),
        holes: h?.[0] === editor ? h[1] : null,
        isComposing: () => isComposingRef.current,
        root,
        scrollContainer: scrollContainer ?? resolvedScrollRef.current,
      });
    };
    store.setSync(run);
    run();
  }, [
    editor,
    handleRef,
    hyd,
    internalEditableRef,
    isComposingRef,
    mountedEditable,
    resolvedScrollRef,
    root,
    scrollContainer,
    stRef,
    store,
  ]);
  useLayoutEffect(() => () => store.destroy(), [store]);
  return null;
}

interface KeyParkMeta {
  h?: number;
  locked?: boolean;
  oscCount?: number;
  oscScroll?: number;
  restoredAt?: number;
}

function createProgressiveHydrationController(
  ctx: HydrationControllerCtx
): ProgressiveHydrationController {
  const { editable, editor, isComposing, root, scrollContainer } = ctx;
  let currentEntries = ctx.entries;
  const hydratedKeys = new Set<NodeKey>();
  const parkableKeys = new Set<NodeKey>();
  const intersectingKeys = new Set<NodeKey>();
  const holesByKey = new Map<NodeKey, WidgetHoleInfo>();
  const hostByKey = new Map<NodeKey, HTMLElement>();
  const keyByHost = new Map<HTMLElement, NodeKey>();
  const keyByContainer = new Map<HTMLElement, NodeKey>();
  const keyMeta = new Map<NodeKey, KeyParkMeta>();
  const savedMinHeights = new Map<HTMLElement, string>();
  const observedHostMargin = new Map<HTMLElement, string>();
  const observersByMargin = new Map<string, IntersectionObserver>();
  const listeners = new Set<() => void>();
  const ac = new AbortController();
  const win = editable.ownerDocument.defaultView;
  const printMql = win?.matchMedia?.('print') ?? null;
  let isPrinting = Boolean(printMql?.matches);
  let version = 0;
  let draggingActive = false;
  let destroyed = false;

  const notify = () => {
    if (destroyed) return;
    version += 1;
    notifySetSafe(listeners);
  };
  const getHostEl = (hole: WidgetHoleInfo): HTMLElement =>
    hole.container.parentElement?.hasAttribute('data-widget-key')
      ? hole.container.parentElement
      : hole.container;
  const entryOf = (hole: WidgetHoleInfo | undefined) =>
    hole ? currentEntries.get(hole.node.type) : undefined;
  const metaOf = (key: NodeKey) =>
    getOrInit(keyMeta, key, (): KeyParkMeta => ({}));
  const markHydrated = (key: NodeKey, entry?: CompiledNodeViewEntry<any>) => {
    if (hydratedKeys.has(key)) return false;
    hydratedKeys.add(key);
    if (entry?.tier === 'viewport' && entry.parkOffscreen) {
      parkableKeys.add(key);
    }
    return true;
  };
  const applyParkedMinHeight = (key: NodeKey, host: HTMLElement) => {
    const h = keyMeta.get(key)?.h;
    if (!h || h <= 0) return;
    if (!savedMinHeights.has(host)) {
      savedMinHeights.set(host, host.style.minHeight);
    }
    host.style.minHeight = `${h}px`;
  };
  const restoreSavedMinHeight = (host: HTMLElement) => {
    const prev = savedMinHeights.get(host);
    if (prev === undefined) return false;
    host.style.minHeight = prev;
    savedMinHeights.delete(host);
    return true;
  };
  const tryParkKey = (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>,
    hole: WidgetHoleInfo,
    selPins?: SelectionPinSnapshot
  ): boolean => {
    const meta = keyMeta.get(key);
    if (
      !entry.parkOffscreen ||
      entry.tier !== 'viewport' ||
      isPrinting ||
      isComposing() ||
      draggingActive ||
      meta?.locked
    ) {
      return false;
    }
    const host = getHostEl(hole);
    const active = editable.ownerDocument.activeElement;
    const pins = selPins ?? collectSelectionPins(editor, root);
    const topIdx =
      !pins.keys.has(key) && pins.topBlockRanges.length
        ? resolveNodePath(editor, hole.node, key, root)?.[0]
        : undefined;
    if (
      editable.hasAttribute('data-editor-dragging') ||
      host.closest('[data-editor-dragging]') ||
      (active && host.contains(active)) ||
      pins.keys.has(key) ||
      (topIdx !== undefined &&
        pins.topBlockRanges.some(([lo, hi]) => topIdx >= lo && topIdx <= hi)) ||
      entry.isDirty?.(hole.node, key)
    ) {
      return false;
    }
    if (meta?.restoredAt !== undefined && Date.now() - meta.restoredAt < 250) {
      const scrollTop = scrollContainer?.scrollTop ?? win?.scrollY ?? 0;
      if (meta.oscScroll === scrollTop) {
        meta.oscCount = (meta.oscCount ?? 0) + 1;
        if (meta.oscCount >= 2) {
          meta.locked = true;
          return false;
        }
      } else {
        meta.oscScroll = scrollTop;
        meta.oscCount = 1;
      }
    }
    const h = host.getBoundingClientRect().height;
    if (h > 0) metaOf(key).h = h;
    parkableKeys.delete(key);
    return hydratedKeys.delete(key);
  };
  const tryParkIdle = (selPins?: SelectionPinSnapshot) => {
    let changed = false;
    for (const key of [...parkableKeys]) {
      if (intersectingKeys.has(key)) continue;
      const hole = holesByKey.get(key);
      const entry = entryOf(hole);
      if (!hole || entry?.tier !== 'viewport' || !entry.parkOffscreen) {
        parkableKeys.delete(key);
      } else if (tryParkKey(key, entry, hole, selPins)) changed = true;
    }
    return changed;
  };
  const getObserver = (margin: string): IntersectionObserver | null => {
    const IO =
      win?.IntersectionObserver ??
      (typeof IntersectionObserver !== 'undefined'
        ? IntersectionObserver
        : undefined);
    if (!IO) return null;
    return getOrInit(
      observersByMargin,
      margin,
      () =>
        new IO(
          (ioEntries) => {
            if (destroyed) return;
            let changed = false;
            let selPins: SelectionPinSnapshot | undefined;
            for (const ioEntry of ioEntries) {
              const key = keyByHost.get(ioEntry.target as HTMLElement);
              const hole = key !== undefined ? holesByKey.get(key) : undefined;
              const entry = entryOf(hole);
              if (key === undefined || !hole || entry?.tier !== 'viewport') {
                continue;
              }
              if (ioEntry.isIntersecting) {
                intersectingKeys.add(key);
                if (markHydrated(key, entry)) changed = true;
              } else {
                intersectingKeys.delete(key);
                if (
                  hydratedKeys.has(key) &&
                  tryParkKey(
                    key,
                    entry,
                    hole,
                    (selPins ??= collectSelectionPins(editor, root))
                  )
                ) {
                  changed = true;
                }
              }
            }
            if (changed) notify();
          },
          { root: scrollContainer ?? null, rootMargin: margin }
        )
    );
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
  const hydrateKey = (key: NodeKey) => {
    const entry = entryOf(holesByKey.get(key));
    return (
      !hydratedKeys.has(key) && isProgEntry(entry) && markHydrated(key, entry)
    );
  };
  const applyStaticForHole = (
    container: HTMLElement,
    host: HTMLElement,
    hole: WidgetHoleInfo,
    entry: CompiledNodeViewEntry<any>
  ) => {
    if (entry.renderStatic) {
      applyStaticFallback(
        container,
        host,
        hole.contentDOM,
        hole.node,
        editor.state.schema.isVoid(hole.node.type),
        Boolean(editor.state.readOnly),
        entry.renderStatic
      );
    }
  };
  const setPrinting = (next: boolean) => {
    isPrinting = next;
    let changed = false;
    if (next) {
      for (const [key, hole] of holesByKey) {
        const entry = entryOf(hole);
        if (isProgEntry(entry) && markHydrated(key, entry)) changed = true;
      }
    } else changed = tryParkIdle();
    if (changed) notify();
  };
  const on = (
    target: EventTarget | null | undefined,
    names: readonly string[],
    fn: EventListener,
    passive = false,
    capture = true
  ) => {
    for (const n of target ? names : []) {
      target?.addEventListener(n, fn, {
        capture,
        ...(passive && { passive: true }),
        signal: ac.signal,
      });
    }
  };
  printMql?.addEventListener?.('change', () => setPrinting(printMql.matches), {
    signal: ac.signal,
  });
  on(win, ['beforeprint'], () => setPrinting(true), false, false);
  on(win, ['afterprint'], () => setPrinting(false), false, false);
  on(
    editable,
    ['pointerover', 'pointerenter', 'pointerdown', 'focusin', 'focus'],
    (event) => {
      const t = event.target;
      if (!t || typeof t !== 'object' || !('nodeType' in t)) return;
      let changed = false;
      const node = t as Node;
      for (
        let cur: HTMLElement | null =
          node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
        cur && cur !== editable;
        cur = cur.parentElement
      ) {
        const hit = keyByHost.get(cur);
        if (hit !== undefined && hydrateKey(hit)) changed = true;
      }
      if (changed) notify();
    }
  );
  on(editable, ['focusout'], () => tryParkIdle() && notify());
  on(editable, ['dragstart'], () => (draggingActive = true));
  on(win ?? editable.ownerDocument, ['dragend', 'drop'], () => {
    if (draggingActive && ((draggingActive = false), tryParkIdle())) notify();
  });
  on(
    scrollContainer ?? editable.ownerDocument,
    ['scroll'],
    () => {
      for (const m of keyMeta.values()) {
        m.locked = false;
        m.oscCount = 0;
      }
    },
    true
  );

  const unsubCommit = editor.subscribe((commit) => {
    if (
      destroyed ||
      !(commit.selectionChanged || commit.docChanged || commit.sessionSwapped)
    ) {
      return;
    }
    const selPins = collectSelectionPins(editor, root);
    let changed = false;
    for (const key of selPins.keys) if (hydrateKey(key)) changed = true;
    if (tryParkIdle(selPins) || changed) notify();
  });

  const syncHoles = (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => {
    if (destroyed) return;
    for (const [key, prevHost] of [...hostByKey]) {
      const nextHole = holes.get(key);
      const stillProg = isProgEntry(entryOf(nextHole));
      if (nextHole && stillProg && getHostEl(nextHole) === prevHost) continue;
      const prevHole = holesByKey.get(key);
      if (prevHole) keyByContainer.delete(prevHole.container);
      unobserveHost(prevHost);
      hostByKey.delete(key);
      holesByKey.delete(key);
      if (!nextHole || !stillProg) {
        hydratedKeys.delete(key);
        parkableKeys.delete(key);
        intersectingKeys.delete(key);
        keyMeta.delete(key);
      }
    }
    const selPins = collectSelectionPins(editor, root);
    let changed = false;
    for (const [key, hole] of holes) {
      const entry = entryOf(hole);
      if (!isProgEntry(entry)) continue;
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
        (isPrinting || selPins.keys.has(key)) &&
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
        : isPrinting || hydratedKeys.has(key);

  return {
    destroy() {
      destroyed = true;
      ac.abort();
      unsubCommit();
      observersByMargin.forEach((o) => o.disconnect());
      savedMinHeights.forEach((prev, host) => (host.style.minHeight = prev));
      [
        savedMinHeights,
        observersByMargin,
        observedHostMargin,
        keyByHost,
        keyByContainer,
        hostByKey,
        holesByKey,
        listeners,
        hydratedKeys,
        parkableKeys,
        intersectingKeys,
        keyMeta,
      ].forEach((s) => s.clear());
    },
    getSnapshot: () => version,
    hydrateKey(key) {
      if (!destroyed && markHydrated(key, entryOf(holesByKey.get(key)))) {
        notify();
      }
    },
    isHydrated: (hole) => isHydratedEntry(hole.key, entryOf(hole)),
    isHydratedEntry,
    onPortalMount(container) {
      const key = keyByContainer.get(container);
      if (key === undefined) return;
      const m = keyMeta.get(key);
      if (m) m.h = undefined;
      const hole = holesByKey.get(key);
      if (hole && restoreSavedMinHeight(getHostEl(hole))) {
        metaOf(key).restoredAt = Date.now();
      }
    },
    onPortalUnmount(container) {
      if (destroyed || !container.isConnected) return;
      const key = keyByContainer.get(container);
      const hole = key !== undefined ? holesByKey.get(key) : undefined;
      const entry = entryOf(hole);
      if (
        key === undefined ||
        !hole ||
        !entry ||
        entry.tier === 'eager' ||
        hydratedKeys.has(key)
      ) {
        return;
      }
      const host = getHostEl(hole);
      applyStaticForHole(container, host, hole, entry);
      applyParkedMinHeight(key, host);
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
    syncHoles,
    updateEntries(nextEntries) {
      if (destroyed) return;
      currentEntries = nextEntries as ReadonlyMap<
        string,
        CompiledNodeViewEntry<any>
      >;
      if (holesByKey.size) syncHoles(new Map(holesByKey));
    },
  };
}
