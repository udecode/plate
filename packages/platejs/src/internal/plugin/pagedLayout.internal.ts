import { type Editor, getViewPresentation } from '../../facade';

export type PagedBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

export type PagedLayoutIntrospector = Readonly<{
  getPageOfBlock: (key: string) => PagedBlockLocation | null;
}>;

export type PagedHostRef = Readonly<{
  current: HTMLElement | null;
}>;

type PagedLayoutRecord = {
  introspector: PagedLayoutIntrospector | null;
  keyCache: Map<string, PagedBlockLocation | null>;
  keyListeners: Map<string, Set<() => void>>;
};

type RefLayoutWatcher = {
  attachedElement: HTMLElement | null;
  key: string;
  listener: () => void;
  ref: PagedHostRef;
};

const PRESENTATION_LAYOUTS = new WeakMap<object, PagedLayoutRecord>();
const ELEMENT_LAYOUTS = new WeakMap<HTMLElement, PagedLayoutRecord>();
const REF_WATCHERS = new Set<RefLayoutWatcher>();

const samePageBlockLocation = (
  left: PagedBlockLocation | null,
  right: PagedBlockLocation | null
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.displayPageNumber === right.displayPageNumber &&
    left.endDisplayPageNumber === right.endDisplayPageNumber &&
    left.endPageIndex === right.endPageIndex &&
    left.pageIndex === right.pageIndex &&
    left.sectionIndex === right.sectionIndex &&
    left.sectionPageIndex === right.sectionPageIndex
  );
};

const getOrCreateRecord = <K extends object>(
  map: WeakMap<K, PagedLayoutRecord>,
  key: K
): PagedLayoutRecord => {
  let record = map.get(key);

  if (!record) {
    record = {
      introspector: null,
      keyCache: new Map(),
      keyListeners: new Map(),
    };
    map.set(key, record);
  }

  return record;
};

const attachKeyListener = (
  record: PagedLayoutRecord,
  key: string,
  listener: () => void
): void => {
  let listeners = record.keyListeners.get(key);

  if (!listeners) {
    listeners = new Set();
    record.keyListeners.set(key, listeners);
  }
  listeners.add(listener);
  if (!record.keyCache.has(key)) {
    record.keyCache.set(key, record.introspector?.getPageOfBlock(key) ?? null);
  }
};

const detachKeyListener = (
  record: PagedLayoutRecord,
  key: string,
  listener: () => void
): void => {
  const listeners = record.keyListeners.get(key);

  if (!listeners) return;
  listeners.delete(listener);
  if (listeners.size === 0) {
    record.keyListeners.delete(key);
    record.keyCache.delete(key);
  }
};

const applyIntrospector = (
  record: PagedLayoutRecord,
  introspector: PagedLayoutIntrospector | null,
  toNotify: Set<() => void>
): void => {
  record.introspector = introspector;

  for (const key of record.keyCache.keys()) {
    if (!record.keyListeners.has(key)) {
      record.keyCache.delete(key);
    }
  }

  for (const [key, listeners] of record.keyListeners) {
    const prev = record.keyCache.get(key) ?? null;
    const next = introspector?.getPageOfBlock(key) ?? null;

    if (!samePageBlockLocation(prev, next)) {
      record.keyCache.set(key, next);
      for (const listener of listeners) {
        toNotify.add(listener);
      }
    }
  }
};

export const setPagedLayoutIntrospector = (
  editor: Editor,
  host: HTMLElement | null,
  introspector: PagedLayoutIntrospector | null
): void => {
  const toNotify = new Set<() => void>();
  const presentationRecord = getOrCreateRecord(
    PRESENTATION_LAYOUTS,
    getViewPresentation(editor)
  );

  applyIntrospector(presentationRecord, introspector, toNotify);

  if (host) {
    const elementRecord = getOrCreateRecord(ELEMENT_LAYOUTS, host);

    for (const watcher of REF_WATCHERS) {
      if (watcher.ref.current === host && watcher.attachedElement !== host) {
        if (watcher.attachedElement) {
          const prevRecord = ELEMENT_LAYOUTS.get(watcher.attachedElement);

          if (prevRecord) {
            detachKeyListener(prevRecord, watcher.key, watcher.listener);
          }
        }
        watcher.attachedElement = host;
        attachKeyListener(elementRecord, watcher.key, watcher.listener);
        if (introspector?.getPageOfBlock(watcher.key)) {
          toNotify.add(watcher.listener);
        }
      }
    }

    applyIntrospector(elementRecord, introspector, toNotify);
  }

  for (const listener of toNotify) {
    listener();
  }
};

export const subscribePagedBlockLocation = (
  editor: Editor,
  key: string,
  listener: () => void,
  editableRef?: PagedHostRef
): (() => void) => {
  if (!editableRef) {
    const record = getOrCreateRecord(
      PRESENTATION_LAYOUTS,
      getViewPresentation(editor)
    );

    attachKeyListener(record, key, listener);

    return () => {
      detachKeyListener(record, key, listener);
    };
  }

  const host = editableRef.current;
  const watcher: RefLayoutWatcher = {
    attachedElement: host,
    key,
    listener,
    ref: editableRef,
  };

  REF_WATCHERS.add(watcher);
  if (host) {
    attachKeyListener(getOrCreateRecord(ELEMENT_LAYOUTS, host), key, listener);
  }

  return () => {
    REF_WATCHERS.delete(watcher);
    if (watcher.attachedElement) {
      const record = ELEMENT_LAYOUTS.get(watcher.attachedElement);

      if (record) {
        detachKeyListener(record, key, listener);
      }
      watcher.attachedElement = null;
    }
  };
};

export const getPagedBlockLocation = (
  editor: Editor,
  key: string,
  editableRef?: PagedHostRef
): PagedBlockLocation | null => {
  const record = editableRef
    ? editableRef.current
      ? ELEMENT_LAYOUTS.get(editableRef.current)
      : undefined
    : PRESENTATION_LAYOUTS.get(getViewPresentation(editor));

  if (!record?.introspector) return null;

  const resolved = record.introspector.getPageOfBlock(key) ?? null;
  const cached = record.keyCache.get(key);

  if (cached !== undefined && samePageBlockLocation(cached, resolved)) {
    return cached;
  }
  record.keyCache.set(key, resolved);

  return resolved;
};
