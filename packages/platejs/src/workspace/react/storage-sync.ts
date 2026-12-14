type StorageListener = () => void;

type StorageBinding<T> = {
  getSnapshot: () => T;
  subscribe: (listener: StorageListener) => () => void;
  write: (next: T) => void;
};

const listenersByKey = new Map<string, Set<StorageListener>>();
const fallbackRawByKey = new Map<string, string>();

const getKeyListeners = (key: string): Set<StorageListener> => {
  let set = listenersByKey.get(key);

  if (!set) {
    set = new Set();
    listenersByKey.set(key, set);
  }

  return set;
};

const readBrowserStorage = (key: string): string | null => {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(key);

    return raw ?? fallbackRawByKey.get(key) ?? null;
  } catch {
    return fallbackRawByKey.get(key) ?? null;
  }
};

const writeBrowserStorage = (key: string, serialized: string): void => {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(key, serialized);
    fallbackRawByKey.delete(key);
  } catch {
    // Storage quota or privacy mode can reject writes; keep same-tab subscribers in sync.
    fallbackRawByKey.set(key, serialized);
  }
};

export const createBrowserStorageBinding = <T>(
  key: string,
  fallback: T,
  parse: (raw: string | null) => T
): StorageBinding<T> => {
  let cachedRaw: string | null | undefined;
  let cachedValue = fallback;

  const getSnapshot = (): T => {
    if (typeof window === 'undefined') return fallback;

    const raw = readBrowserStorage(key);

    if (raw === cachedRaw) {
      return cachedValue;
    }

    cachedRaw = raw;
    cachedValue = parse(raw);

    return cachedValue;
  };

  const subscribe = (listener: StorageListener): (() => void) => {
    const keyListeners = getKeyListeners(key);

    keyListeners.add(listener);

    if (typeof window === 'undefined') {
      return () => {
        keyListeners.delete(listener);
      };
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === key) {
        fallbackRawByKey.delete(key);
        listener();
      }
    };

    window.addEventListener('storage', onStorage);

    return () => {
      keyListeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };

  const write = (next: T): void => {
    const serialized = JSON.stringify(next);

    cachedRaw = serialized;
    cachedValue = next;
    writeBrowserStorage(key, serialized);

    for (const listener of getKeyListeners(key)) {
      listener();
    }
  };

  return { getSnapshot, subscribe, write };
};
