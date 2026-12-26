import { observeElementResize } from '../../../dom/clip-rect';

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
  const onBatch = (entries: readonly ResizeObserverEntry[]) => {
    if (disconnected) return;
    pendingEntries.push(...entries);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(flushEntries);
    }
  };
  const track = (element: Element) => {
    if (cleanups.has(element)) return;
    cleanups.set(element, observeElementResize(element, onBatch));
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
