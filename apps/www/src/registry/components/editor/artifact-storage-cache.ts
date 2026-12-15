import type { EditorApplicationSchema, EditorDocumentValue } from 'platejs';

export type BrowserLruCacheOptions<T> = Readonly<{
  clone?: (value: T) => T;
  indexKey: string;
  maxBytes: number;
  maxEntries: number;
  parse: (raw: string) => T | null;
  prefix: string;
  serialize?: (value: T) => string | null;
}>;

export type BrowserLruCache<T> = Readonly<{
  clear: () => void;
  delete: (key: string) => void;
  get: (key: string) => T | undefined;
  set: (key: string, value: T) => void;
}>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** True when a document has no blocks or only a single empty paragraph. */
export const isBlankArtifactDocument = (
  value: EditorDocumentValue | undefined
): boolean => {
  if (!value || value.children.length === 0) return true;
  if (value.children.length !== 1) return false;
  const first = value.children[0];
  return (
    isRecord(first) &&
    first.type === 'paragraph' &&
    Array.isArray(first.children) &&
    first.children.length === 1 &&
    isRecord(first.children[0]) &&
    first.children[0].text === ''
  );
};

/** Parses a JSON-encoded `EditorDocumentValue`, returning `null` on invalid shapes. */
export const parseArtifactDocumentJson = (
  raw: string
): EditorDocumentValue | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.children)) return null;
    return {
      children: parsed.children as EditorDocumentValue['children'],
      ...(isRecord(parsed.records)
        ? { records: parsed.records as EditorDocumentValue['records'] }
        : {}),
      ...(isRecord(parsed.roots)
        ? { roots: parsed.roots as EditorDocumentValue['roots'] }
        : {}),
    };
  } catch {
    return null;
  }
};

/** Builds a schema-versioned cache key so schema upgrades never read stale snapshots. */
export const formatSchemaCacheKey = (
  scopeKey: string,
  schema?: EditorApplicationSchema
) => `${schema?.id ?? 'default'}:${schema?.version ?? 0}:${scopeKey}`;

const utf8ByteLength = (text: string) => {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x8_00) bytes += 2;
    else if (code >= 0xd8_00 && code <= 0xdb_ff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
};

const readStorageIndex = (storage: Storage, indexKey: string): string[] => {
  try {
    const raw = storage.getItem(indexKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
};

/**
 * Bounded in-memory + `localStorage` LRU cache enforcing both maximum entry
 * count and aggregate byte budget across all stored entries.
 */
export function createBrowserLruCache<T>({
  clone = (value) => structuredClone(value),
  indexKey,
  maxBytes,
  maxEntries,
  parse,
  prefix,
  serialize = (value) => JSON.stringify(value),
}: BrowserLruCacheOptions<T>): BrowserLruCache<T> {
  const memory = new Map<string, { bytes: number; value: T }>();
  let memoryBytes = 0;

  const setMemory = (key: string, value: T, bytes: number) => {
    const existing = memory.get(key);
    if (existing) {
      memoryBytes -= existing.bytes;
      memory.delete(key);
    }
    if (bytes > maxBytes) return;
    memory.set(key, { bytes, value });
    memoryBytes += bytes;
    while (
      memory.size > maxEntries ||
      (memoryBytes > maxBytes && memory.size > 1)
    ) {
      const oldest = memory.entries().next().value;
      if (!oldest) break;
      memory.delete(oldest[0]);
      memoryBytes -= oldest[1].bytes;
    }
  };

  const deleteFromStorage = (key: string) => {
    if (typeof window === 'undefined') return;
    try {
      const storage = window.localStorage;
      storage.removeItem(`${prefix}${key}`);
      const nextIndex = readStorageIndex(storage, indexKey).filter(
        (entry) => entry !== key
      );
      if (nextIndex.length > 0) {
        storage.setItem(indexKey, JSON.stringify(nextIndex));
      } else {
        storage.removeItem(indexKey);
      }
    } catch {
      // Ignore storage quota or private-mode restrictions.
    }
  };

  const touchStorageIndex = (key: string) => {
    if (typeof window === 'undefined') return;
    try {
      const storage = window.localStorage;
      const index = readStorageIndex(storage, indexKey);
      const pos = index.indexOf(key);
      if (pos === -1 || pos === index.length - 1) return;
      index.splice(pos, 1);
      index.push(key);
      storage.setItem(indexKey, JSON.stringify(index));
    } catch {
      // Ignore storage quota or private-mode restrictions.
    }
  };

  return {
    clear: () => {
      memory.clear();
      memoryBytes = 0;
      if (typeof window === 'undefined') return;
      try {
        const storage = window.localStorage;
        for (const key of readStorageIndex(storage, indexKey)) {
          storage.removeItem(`${prefix}${key}`);
        }
        storage.removeItem(indexKey);
      } catch {
        // Ignore storage quota or private-mode restrictions.
      }
    },

    delete: (key) => {
      const existing = memory.get(key);
      if (existing) {
        memoryBytes -= existing.bytes;
        memory.delete(key);
      }
      deleteFromStorage(key);
    },

    get: (key) => {
      const hit = memory.get(key);
      if (hit) {
        memory.delete(key);
        memory.set(key, hit);
        touchStorageIndex(key);
        return clone(hit.value);
      }
      if (typeof window === 'undefined') return undefined;
      try {
        const raw = window.localStorage.getItem(`${prefix}${key}`);
        if (!raw) return undefined;
        const parsed = parse(raw);
        if (parsed === null) return undefined;
        setMemory(key, parsed, utf8ByteLength(raw));
        touchStorageIndex(key);
        return clone(parsed);
      } catch {
        return undefined;
      }
    },

    set: (key, value) => {
      const cloned = clone(value);
      const serialized = serialize(cloned);
      if (serialized === null) return;
      const bytes = utf8ByteLength(serialized);
      if (bytes > maxBytes) {
        const existing = memory.get(key);
        if (existing) {
          memoryBytes -= existing.bytes;
          memory.delete(key);
        }
        deleteFromStorage(key);
        return;
      }
      setMemory(key, cloned, bytes);
      if (typeof window === 'undefined') return;
      try {
        const storage = window.localStorage;
        const priorIndex = readStorageIndex(storage, indexKey).filter(
          (entry) => entry !== key
        );
        const kept: Array<{ bytes: number; key: string }> = [];
        let totalBytes = bytes;
        for (const entry of priorIndex) {
          const raw = storage.getItem(`${prefix}${entry}`);
          if (raw === null) continue;
          const entryBytes = utf8ByteLength(raw);
          kept.push({ bytes: entryBytes, key: entry });
          totalBytes += entryBytes;
        }
        while (
          kept.length >= maxEntries ||
          (totalBytes > maxBytes && kept.length > 0)
        ) {
          const evicted = kept.shift();
          if (!evicted) break;
          storage.removeItem(`${prefix}${evicted.key}`);
          totalBytes -= evicted.bytes;
        }
        const nextIndex = [...kept.map((item) => item.key), key];
        storage.setItem(`${prefix}${key}`, serialized);
        storage.setItem(indexKey, JSON.stringify(nextIndex));
      } catch {
        // Ignore storage quota or private-mode restrictions.
      }
    },
  };
}
