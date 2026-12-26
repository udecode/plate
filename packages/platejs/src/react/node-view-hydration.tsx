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
import { applyStaticFallback } from './node-view';
import {
  type HydrationBridgeLike,
  type NativeHydrationControllerLike,
  normalizeRoot,
  notifySetSafe,
  resolveNodePath,
  subscribeSet,
} from './plate-view-shared';

type SelectionPins = {
  readonly keys: Set<NodeKey>;
  readonly ranges: ReadonlyArray<readonly [number, number]>;
};
type KeyParkMeta = {
  h?: number;
  locked?: boolean;
  oscCount?: number;
  oscScroll?: number;
  restoredAt?: number;
};

const isProg = (
  entry: CompiledNodeViewEntry<any> | undefined
): entry is CompiledNodeViewEntry<any> =>
  Boolean(entry && (entry.tier === 'viewport' || entry.tier === 'interact'));

function collectSelectionPins(
  editor: Editor,
  root: string | undefined
): SelectionPins {
  const keys = new Set<NodeKey>();
  const ranges: Array<readonly [number, number]> = [];
  const sel = selectionGet(editor);
  if (
    !sel ||
    sel.kind === 'record' ||
    normalizeRoot(sel.root) !== normalizeRoot(root)
  ) {
    return { keys, ranges };
  }
  const addKey = (p: Path) => {
    const k = plateNodeKey(editor, p, root);
    if (k !== null) keys.add(k);
  };
  const addAnc = (p?: Path) => {
    if (!p) return;
    for (let len = 1; len <= p.length; len += 1) addKey(p.slice(0, len));
  };
  const addDesc = (node: Descendant, path: Path) => {
    if (!isElementNode(node)) return;
    addKey(path);
    node.children.forEach((c, i) => addDesc(c, [...path, i]));
  };
  const addRange = (a: Path, f: Path) => {
    addAnc(a);
    addAnc(f);
    if (a[0] === undefined || f[0] === undefined) return;
    const [lo, hi] = a[0] <= f[0] ? [a[0], f[0]] : [f[0], a[0]];
    ranges.push([lo, hi]);
    if (lo === hi) return;
    const kids = childrenGet(editor, root);
    const end = Math.min(hi, kids.length - 1);
    if (end - lo > 1024) return;
    for (let i = lo; i <= end; i += 1) {
      if (i === lo || i === hi) addKey([i]);
      else if (kids[i]) addDesc(kids[i], [i]);
    }
  };
  if (sel.kind === 'node') sel.paths.forEach(addAnc);
  else if (sel.kind === 'grid') {
    [sel.tablePath, sel.anchorCellPath, sel.focusCellPath].forEach(addAnc);
  } else if (sel.kind === 'multi-range') {
    sel.ranges.forEach((r) => addRange(r.anchor.path, r.focus.path));
  } else addRange(sel.anchor.path, sel.focus.path);
  return { keys, ranges };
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
  const hydrated = new Set<NodeKey>();
  const parkable = new Set<NodeKey>();
  const intersecting = new Set<NodeKey>();
  const holesByKey = new Map<NodeKey, WidgetHoleInfo>();
  const hostByKey = new Map<NodeKey, HTMLElement>();
  const keyByHost = new Map<HTMLElement, NodeKey>();
  const keyByContainer = new Map<HTMLElement, NodeKey>();
  const keyMeta = new Map<NodeKey, KeyParkMeta>();
  const savedH = new Map<HTMLElement, string>();
  const obsMargin = new Map<HTMLElement, string>();
  const observers = new Map<string, IntersectionObserver>();
  const listeners = new Set<() => void>();
  const ac = new AbortController();
  const win = editable.ownerDocument.defaultView;
  const printMql = win?.matchMedia?.('print') ?? null;
  let isPrinting = Boolean(printMql?.matches);
  let version = 0;
  let dragging = false;
  let destroyed = false;

  const notify = () => {
    if (destroyed) return;
    version += 1;
    notifySetSafe(listeners);
  };
  const hostOf = (h: WidgetHoleInfo) =>
    h.container.parentElement?.hasAttribute('data-widget-key')
      ? h.container.parentElement
      : h.container;
  const entryOf = (h: WidgetHoleInfo | undefined) =>
    h ? currentEntries.get(h.node.type) : undefined;
  const metaOf = (k: NodeKey) => getOrInit(keyMeta, k, (): KeyParkMeta => ({}));
  const markHydrated = (k: NodeKey, e?: CompiledNodeViewEntry<any>) => {
    if (hydrated.has(k)) return false;
    hydrated.add(k);
    if (e?.tier === 'viewport' && e.parkOffscreen) parkable.add(k);
    return true;
  };
  const applyMinH = (k: NodeKey, host: HTMLElement) => {
    const h = keyMeta.get(k)?.h;
    if (!h || h <= 0) return;
    if (!savedH.has(host)) savedH.set(host, host.style.minHeight);
    host.style.minHeight = `${h}px`;
  };
  const restoreMinH = (host: HTMLElement) => {
    const prev = savedH.get(host);
    if (prev === undefined) return false;
    host.style.minHeight = prev;
    return savedH.delete(host);
  };
  const tryPark = (
    k: NodeKey,
    e: CompiledNodeViewEntry<any>,
    hole: WidgetHoleInfo,
    selPins?: SelectionPins
  ) => {
    const meta = keyMeta.get(k);
    if (
      !e.parkOffscreen ||
      e.tier !== 'viewport' ||
      isPrinting ||
      isComposing() ||
      dragging ||
      meta?.locked
    ) {
      return false;
    }
    const host = hostOf(hole);
    const active = editable.ownerDocument.activeElement;
    const pins = selPins ?? collectSelectionPins(editor, root);
    const topIdx =
      !pins.keys.has(k) && pins.ranges.length
        ? resolveNodePath(editor, hole.node, k, root)?.[0]
        : undefined;
    if (
      editable.hasAttribute('data-editor-dragging') ||
      host.closest('[data-editor-dragging]') ||
      (active && host.contains(active)) ||
      pins.keys.has(k) ||
      (topIdx !== undefined &&
        pins.ranges.some(([lo, hi]) => topIdx >= lo && topIdx <= hi)) ||
      e.isDirty?.(hole.node, k)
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
    if (h > 0) metaOf(k).h = h;
    parkable.delete(k);
    return hydrated.delete(k);
  };
  const parkIdle = (selPins?: SelectionPins) => {
    let changed = false;
    for (const k of [...parkable]) {
      if (intersecting.has(k)) continue;
      const hole = holesByKey.get(k);
      const e = entryOf(hole);
      if (!hole || e?.tier !== 'viewport' || !e.parkOffscreen) {
        parkable.delete(k);
      } else if (tryPark(k, e, hole, selPins)) changed = true;
    }
    return changed;
  };
  const getObserver = (margin: string) => {
    const IO =
      win?.IntersectionObserver ??
      (typeof IntersectionObserver !== 'undefined'
        ? IntersectionObserver
        : undefined);
    if (!IO) return null;
    return getOrInit(
      observers,
      margin,
      () =>
        new IO(
          (ioEntries) => {
            if (destroyed) return;
            let changed = false;
            let pins: SelectionPins | undefined;
            for (const io of ioEntries) {
              const k = keyByHost.get(io.target as HTMLElement);
              const hole = k !== undefined ? holesByKey.get(k) : undefined;
              const e = entryOf(hole);
              if (k === undefined || !hole || e?.tier !== 'viewport') continue;
              if (io.isIntersecting) {
                intersecting.add(k);
                if (markHydrated(k, e)) changed = true;
              } else {
                intersecting.delete(k);
                if (
                  hydrated.has(k) &&
                  tryPark(
                    k,
                    e,
                    hole,
                    (pins ??= collectSelectionPins(editor, root))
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
  const unobserve = (host: HTMLElement) => {
    const m = obsMargin.get(host);
    if (m !== undefined) {
      observers.get(m)?.unobserve(host);
      obsMargin.delete(host);
    }
    restoreMinH(host);
    keyByHost.delete(host);
  };
  const hydrateKey = (k: NodeKey) => {
    const e = entryOf(holesByKey.get(k));
    return !hydrated.has(k) && isProg(e) && markHydrated(k, e);
  };
  const applyStatic = (
    c: HTMLElement,
    host: HTMLElement,
    hole: WidgetHoleInfo,
    e: CompiledNodeViewEntry<any>
  ) =>
    e.renderStatic &&
    applyStaticFallback(
      c,
      host,
      hole.contentDOM,
      hole.node,
      editor.state.schema.isVoid(hole.node.type),
      Boolean(editor.state.readOnly),
      e.renderStatic
    );
  const setPrinting = (next: boolean) => {
    isPrinting = next;
    let changed = false;
    if (next) {
      for (const [k, hole] of holesByKey) {
        const e = entryOf(hole);
        if (isProg(e) && markHydrated(k, e)) changed = true;
      }
    } else changed = parkIdle();
    if (changed) notify();
  };
  const on = (
    t: EventTarget | null | undefined,
    names: readonly string[],
    fn: EventListener,
    passive = false,
    capture = true
  ) => {
    for (const n of t ? names : []) {
      t?.addEventListener(n, fn, {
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
    (ev) => {
      const t = ev.target;
      let cur: HTMLElement | null =
        t && typeof t === 'object' && 'nodeType' in t
          ? (t as Node).nodeType === 1
            ? (t as HTMLElement)
            : (t as Node).parentElement
          : null;
      let changed = false;
      for (; cur && cur !== editable; cur = cur.parentElement) {
        const hit = keyByHost.get(cur);
        if (hit !== undefined && hydrateKey(hit)) changed = true;
      }
      if (changed) notify();
    }
  );
  on(editable, ['focusout'], () => parkIdle() && notify());
  on(editable, ['dragstart'], () => (dragging = true));
  on(win ?? editable.ownerDocument, ['dragend', 'drop'], () => {
    if (dragging) {
      dragging = false;
      if (parkIdle()) notify();
    }
  });
  on(
    scrollContainer ?? editable.ownerDocument,
    ['scroll'],
    () =>
      keyMeta.forEach((m) => {
        m.locked = false;
        m.oscCount = 0;
      }),
    true
  );
  const unsub = editor.subscribe((c) => {
    if (
      destroyed ||
      !(c.selectionChanged || c.docChanged || c.sessionSwapped)
    ) {
      return;
    }
    const pins = collectSelectionPins(editor, root);
    let changed = false;
    for (const k of pins.keys) if (hydrateKey(k)) changed = true;
    if (parkIdle(pins) || changed) notify();
  });

  const syncHoles = (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => {
    if (destroyed) return;
    for (const [k, prevHost] of [...hostByKey]) {
      const nextHole = holes.get(k);
      const stillProg = isProg(entryOf(nextHole));
      if (nextHole && stillProg && hostOf(nextHole) === prevHost) continue;
      const prevHole = holesByKey.get(k);
      if (prevHole) keyByContainer.delete(prevHole.container);
      unobserve(prevHost);
      hostByKey.delete(k);
      holesByKey.delete(k);
      if (!nextHole || !stillProg) {
        for (const s of [hydrated, parkable, intersecting, keyMeta]) {
          s.delete(k);
        }
      }
    }
    const pins = collectSelectionPins(editor, root);
    let changed = false;
    for (const [k, hole] of holes) {
      const e = entryOf(hole);
      if (!isProg(e)) continue;
      const prevHole = holesByKey.get(k);
      if (prevHole && prevHole.container !== hole.container) {
        keyByContainer.delete(prevHole.container);
      }
      holesByKey.set(k, hole);
      keyByContainer.set(hole.container, k);
      const host = hostOf(hole);
      const prevHost = hostByKey.get(k);
      if (prevHost !== host) {
        if (prevHost) unobserve(prevHost);
        hostByKey.set(k, host);
        keyByHost.set(host, k);
      }
      if (!hydrated.has(k)) {
        if (
          hole.container.getAttribute('data-widget-static') !== 'true' &&
          !hole.container.childNodes.length
        ) {
          applyStatic(hole.container, host, hole, e);
        }
        applyMinH(k, host);
      }
      if (e.tier === 'viewport') {
        const observer = getObserver(e.rootMargin);
        if (!observer) {
          if (markHydrated(k, e)) changed = true;
        } else if (obsMargin.get(host) !== e.rootMargin) {
          const prevM = obsMargin.get(host);
          if (prevM !== undefined) observers.get(prevM)?.unobserve(host);
          observer.observe(host);
          obsMargin.set(host, e.rootMargin);
        }
      }
      if (
        !hydrated.has(k) &&
        (isPrinting || pins.keys.has(k)) &&
        markHydrated(k, e)
      ) {
        changed = true;
      }
    }
    if (changed) notify();
  };

  const isHydratedEntry = (k: NodeKey, e?: CompiledNodeViewEntry<any>) =>
    !e || e.tier === 'eager'
      ? true
      : e.tier === 'dom'
        ? false
        : isPrinting || hydrated.has(k);

  return {
    destroy() {
      destroyed = true;
      ac.abort();
      unsub();
      observers.forEach((o) => o.disconnect());
      savedH.forEach((prev, host) => (host.style.minHeight = prev));
      for (const c of [
        savedH,
        observers,
        obsMargin,
        keyByHost,
        keyByContainer,
        hostByKey,
        holesByKey,
        listeners,
        hydrated,
        parkable,
        intersecting,
        keyMeta,
      ]) {
        c.clear();
      }
    },
    getSnapshot: () => version,
    hydrateKey(k) {
      if (!destroyed && markHydrated(k, entryOf(holesByKey.get(k)))) notify();
    },
    isHydrated: (hole) => isHydratedEntry(hole.key, entryOf(hole)),
    isHydratedEntry,
    onPortalMount(container) {
      const k = keyByContainer.get(container);
      if (k === undefined) return;
      const m = keyMeta.get(k);
      if (m) m.h = undefined;
      const hole = holesByKey.get(k);
      if (hole && restoreMinH(hostOf(hole))) metaOf(k).restoredAt = Date.now();
    },
    onPortalUnmount(container) {
      if (destroyed || !container.isConnected) return;
      const k = keyByContainer.get(container);
      const hole = k !== undefined ? holesByKey.get(k) : undefined;
      const e = entryOf(hole);
      if (
        k === undefined ||
        !hole ||
        !e ||
        e.tier === 'eager' ||
        hydrated.has(k)
      ) {
        return;
      }
      const host = hostOf(hole);
      applyStatic(container, host, hole, e);
      applyMinH(k, host);
    },
    subscribe: (l) => subscribeSet(listeners, l),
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

function createNativeHydrationStore() {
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
    getCtrl: () => ctrl,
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
      else if (
        [...ctx.entries.values()].some(isProg) &&
        (ctrl = createProgressiveHydrationController(ctx))
      ) {
        owner = nextOwner;
        unsub = ctrl.subscribe(() => notifySetSafe(ls));
      } else return;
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
  const bridge = useMemo<HydrationBridgeLike>(
    () => ({
      isHydrated: (hole) =>
        !hyd || hyd.isHoleHydrated(store.getCtrl(), hyd.entries, hole),
      onHoles: (holes) => store.getCtrl()?.syncHoles(holes),
      onMount: (c, mounted) => {
        if (mounted) store.getCtrl()?.onPortalMount(c);
        else if (c.isConnected) store.getCtrl()?.onPortalUnmount(c);
      },
      sync: store.syncNow,
    }),
    [hyd, store]
  );
  hydBox.set(bridge);
  useLayoutEffect(() => store.subscribe(onBump), [onBump, store]);
  useLayoutEffect(() => {
    hydBox.set(bridge);
    return () => hydBox.set(null);
  }, [bridge, hydBox]);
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
