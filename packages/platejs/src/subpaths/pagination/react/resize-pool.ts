type SharedPaginationResizePool = {
  listeners: Map<Element, Set<(entry: ResizeObserverEntry) => void>>;
  observer: ResizeObserver;
};

const sharedPaginationResizePools = new WeakMap<
  typeof ResizeObserver,
  SharedPaginationResizePool
>();

const resolvePaginationResizeObserverCtor = (
  element: Element
): typeof ResizeObserver | null => {
  const view =
    element.ownerDocument?.defaultView ??
    (typeof window === 'undefined' ? null : window);
  const ctor =
    view && 'ResizeObserver' in view
      ? view.ResizeObserver
      : typeof globalThis.ResizeObserver === 'function'
        ? globalThis.ResizeObserver
        : null;
  return typeof ctor === 'function' ? ctor : null;
};

const acquirePaginationResizePool = (
  ctor: typeof ResizeObserver
): SharedPaginationResizePool => {
  let pool = sharedPaginationResizePools.get(ctor);
  if (!pool) {
    const listeners = new Map<
      Element,
      Set<(entry: ResizeObserverEntry) => void>
    >();
    const observer = new ctor((entries) => {
      const grouped = new Map<
        (entry: ResizeObserverEntry) => void,
        ResizeObserverEntry[]
      >();
      for (const entry of entries) {
        const set = listeners.get(entry.target);
        if (!set) continue;
        for (const cb of set) {
          let list = grouped.get(cb);
          if (!list) {
            list = [];
            grouped.set(cb, list);
          }
          list.push(entry);
        }
      }
      for (const [cb, list] of grouped) {
        for (const entry of list) cb(entry);
      }
    });
    pool = { listeners, observer };
    sharedPaginationResizePools.set(ctor, pool);
  }
  return pool;
};

export const createSharedPaginationResizeHandle = (
  onEntries: (entries: readonly ResizeObserverEntry[]) => void
): {
  readonly disconnect: () => void;
  readonly track: (element: Element) => void;
  readonly untrack: (element: Element) => void;
} => {
  const cleanups = new Map<Element, () => void>();
  let pendingEntries: ResizeObserverEntry[] = [];
  let scheduled = false;
  let disconnected = false;
  const flushEntries = () => {
    scheduled = false;
    if (disconnected || pendingEntries.length === 0) return;
    const batch = pendingEntries;
    pendingEntries = [];
    onEntries(batch);
  };
  const onEntry = (entry: ResizeObserverEntry) => {
    if (disconnected) return;
    pendingEntries.push(entry);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(flushEntries);
    }
  };
  const track = (element: Element) => {
    if (cleanups.has(element)) return;
    const ctor = resolvePaginationResizeObserverCtor(element);
    if (!ctor) return;
    const pool = acquirePaginationResizePool(ctor);
    let set = pool.listeners.get(element);
    if (!set) {
      set = new Set();
      pool.listeners.set(element, set);
      pool.observer.observe(element);
    }
    set.add(onEntry);
    let active = true;
    cleanups.set(element, () => {
      if (!active) return;
      active = false;
      const currentSet = pool.listeners.get(element);
      if (!currentSet) return;
      currentSet.delete(onEntry);
      if (currentSet.size === 0) {
        pool.listeners.delete(element);
        pool.observer.unobserve(element);
        if (
          pool.listeners.size === 0 &&
          sharedPaginationResizePools.get(ctor) === pool
        ) {
          pool.observer.disconnect();
          sharedPaginationResizePools.delete(ctor);
        }
      }
    });
  };
  const untrack = (element: Element) => {
    const cleanup = cleanups.get(element);
    if (!cleanup) return;
    cleanups.delete(element);
    cleanup();
  };
  const disconnect = () => {
    disconnected = true;
    pendingEntries = [];
    for (const cleanup of cleanups.values()) cleanup();
    cleanups.clear();
  };
  return { disconnect, track, untrack };
};

export const observePaginationElementResize = (
  targets: ReadonlyArray<Element | null | undefined>,
  listener: () => void,
  options?: { readonly immediate?: boolean }
): (() => void) => {
  const handle = createSharedPaginationResizeHandle(() => {
    listener();
  });
  for (const el of targets) {
    if (el) handle.track(el);
  }
  if (options?.immediate) listener();
  return handle.disconnect;
};

export const setPaginationScrollTop = (
  el: HTMLElement,
  scrollTop: number
): void => {
  el.scrollTop = scrollTop;
};
