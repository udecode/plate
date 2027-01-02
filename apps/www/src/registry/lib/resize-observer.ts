type ResizeListener = (entry: ResizeObserverEntry) => void;

type SharedResizePool = {
  listeners: Map<Element, Set<ResizeListener>>;
  observer: ResizeObserver;
};

export type SharedResizeObserverHandle = {
  disconnect: () => void;
  observe: (element: Element) => void;
  unobserve: (element: Element) => void;
};

const sharedPools = new WeakMap<typeof ResizeObserver, SharedResizePool>();

function resolveResizeObserverCtor(
  element: Element
): typeof ResizeObserver | null {
  const view =
    element.ownerDocument?.defaultView ??
    (typeof window === 'undefined' ? null : window);

  return typeof view?.ResizeObserver === 'function'
    ? view.ResizeObserver
    : null;
}

function getOrCreatePool(ctor: typeof ResizeObserver): SharedResizePool {
  let pool = sharedPools.get(ctor);

  if (!pool) {
    const listeners = new Map<Element, Set<ResizeListener>>();
    const observer = new ctor((entries) => {
      for (const entry of entries) {
        const set = listeners.get(entry.target);

        if (!set) continue;

        for (const listener of [...set]) {
          listener(entry);
        }
      }
    });

    pool = { listeners, observer };
    sharedPools.set(ctor, pool);
  }

  return pool;
}

function subscribeElement(
  element: Element,
  listener: ResizeListener
): () => void {
  const ctor = resolveResizeObserverCtor(element);

  if (!ctor) return () => {};

  const pool = getOrCreatePool(ctor);
  let set = pool.listeners.get(element);

  if (!set) {
    set = new Set();
    pool.listeners.set(element, set);
    pool.observer.observe(element);
  }

  set.add(listener);

  let active = true;

  return () => {
    if (!active) return;
    active = false;

    const currentSet = pool.listeners.get(element);

    if (!currentSet) return;
    currentSet.delete(listener);

    if (currentSet.size === 0) {
      pool.listeners.delete(element);
      pool.observer.unobserve(element);

      if (pool.listeners.size === 0 && sharedPools.get(ctor) === pool) {
        pool.observer.disconnect();
        sharedPools.delete(ctor);
      }
    }
  };
}

function isElementTarget(
  target: Element | Iterable<Element | null | undefined>
): target is Element {
  return 'nodeType' in target && target.nodeType === 1;
}

export function createSharedResizeObserver(
  callback: ResizeListener
): SharedResizeObserverHandle {
  const cleanups = new Map<Element, () => void>();

  return {
    disconnect() {
      for (const cleanup of cleanups.values()) cleanup();
      cleanups.clear();
    },
    observe(element) {
      if (cleanups.has(element)) return;
      cleanups.set(element, subscribeElement(element, callback));
    },
    unobserve(element) {
      const cleanup = cleanups.get(element);

      if (!cleanup) return;
      cleanup();
      cleanups.delete(element);
    },
  };
}

export function observeResize(
  targets: Element | Iterable<Element | null | undefined> | null | undefined,
  callback: ResizeListener
): () => void {
  if (!targets) return () => {};

  if (isElementTarget(targets)) {
    return subscribeElement(targets, callback);
  }

  const cleanups: Array<() => void> = [];

  for (const target of targets) {
    if (target) cleanups.push(subscribeElement(target, callback));
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
