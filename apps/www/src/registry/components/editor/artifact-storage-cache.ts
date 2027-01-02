import { type DocumentJSON, type Editor, span } from 'platejs';

export type EditorApplicationSchema = Readonly<{
  readonly id: string;
  readonly version: number;
}>;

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

type IndexEntry = Readonly<{ bytes: number; key: string }>;

const KNOWN_ARTIFACT_CACHE_PREFIXES: readonly string[] = [
  'artifact-workspace-snapshot:v1:',
  'artifact-workspace-version:v1:',
  'artifact-design-preview:v2:',
  'artifact-modality-snapshot:v1:',
];

const registeredCaches = new Set<
  Readonly<{ clear: () => void; indexKey: string; prefix: string }>
>();
let storagePersistenceBlocked = false;

/**
 * Blocks or unblocks `localStorage` writes across all `createBrowserLruCache`
 * instances (used during logout and account transitions so signed-in ASTs
 * cannot be flushed back to `localStorage`).
 */
export function setBrowserLruCachePersistenceBlocked(blocked: boolean): void {
  storagePersistenceBlocked = blocked;
}

/**
 * Clears every registered `BrowserLruCache` (in-memory and `localStorage`) and
 * removes any residual artifact cache keys from prior page loads.
 */
export function clearAllBrowserLruCaches(): void {
  for (const entry of registeredCaches) {
    entry.clear();
  }
  if (typeof window === 'undefined') return;
  try {
    const storage = window.localStorage;
    const prefixes = new Set<string>(KNOWN_ARTIFACT_CACHE_PREFIXES);
    const exactKeys = new Set<string>();
    for (const entry of registeredCaches) {
      prefixes.add(entry.prefix);
      exactKeys.add(entry.indexKey);
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key) continue;
      if (exactKeys.has(key)) {
        keysToRemove.push(key);
        continue;
      }
      for (const prefix of prefixes) {
        if (key.startsWith(prefix)) {
          keysToRemove.push(key);
          break;
        }
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function hasArtifactContent({ doc }: Editor) {
  if (doc.point([1], 0)) return true;
  return !isBlankArtifactDocument({
    children: doc
      .blocks(span(0, Math.min(doc.size(), 1)))
      .map(({ node }) => node),
  });
}

/** True when a document has no blocks or only a single empty paragraph. */
export const isBlankArtifactDocument = (
  value: DocumentJSON | undefined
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

const isLegacyAuthoredDeleteLeaf = (
  node: Readonly<Record<string, unknown>>
): boolean =>
  Array.isArray(node.authored) &&
  node.authored.length > 0 &&
  node.authored.every((entry) => isRecord(entry) && entry.kind === 'delete');

const sanitizeLegacyAuthoredNodes = (
  nodes: readonly unknown[]
): { changed: boolean; nodes: readonly unknown[] } => {
  let changed = false;
  const out: unknown[] = [];
  for (const node of nodes) {
    if (!isRecord(node)) {
      out.push(node);
      continue;
    }
    if (typeof node.text === 'string') {
      if (!Object.hasOwn(node, 'authored')) {
        out.push(node);
        continue;
      }
      changed = true;
      if (isLegacyAuthoredDeleteLeaf(node)) continue;
      const { authored: _authored, ...rest } = node;
      out.push(rest);
      continue;
    }
    if (Array.isArray(node.children)) {
      const childRes = sanitizeLegacyAuthoredNodes(node.children);
      if (childRes.changed) {
        changed = true;
        const nextChildren =
          childRes.nodes.length > 0
            ? childRes.nodes
            : node.children.some(
                  (c) => isRecord(c) && typeof c.text === 'string'
                )
              ? [{ text: '' }]
              : childRes.nodes;
        out.push({ ...node, children: nextChildren });
        continue;
      }
    }
    out.push(node);
  }
  return changed ? { changed: true, nodes: out } : { changed: false, nodes };
};

/** Strips legacy pre-vNext inline `authored` text marks from persisted snapshots. */
export const sanitizeLegacyAuthoredDocument = (
  doc: DocumentJSON
): DocumentJSON => {
  const childrenRes = sanitizeLegacyAuthoredNodes(doc.children);
  let rootsChanged = false;
  let nextRoots: DocumentJSON['roots'] | undefined = doc.roots;
  if (isRecord(doc.roots)) {
    const entries = Object.entries(doc.roots);
    const updated: Record<string, DocumentJSON['children']> = {};
    for (const [key, value] of entries) {
      if (Array.isArray(value)) {
        const res = sanitizeLegacyAuthoredNodes(value);
        if (res.changed) rootsChanged = true;
        updated[key] = res.nodes as DocumentJSON['children'];
      }
    }
    if (rootsChanged) nextRoots = updated;
  }
  if (!childrenRes.changed && !rootsChanged) return doc;
  return {
    ...doc,
    children: childrenRes.nodes as DocumentJSON['children'],
    ...(nextRoots ? { roots: nextRoots } : {}),
  };
};

/** Parses a JSON-encoded `EditorDocumentValue`, returning `null` on invalid shapes. */
export const parseArtifactDocumentJson = (raw: string): DocumentJSON | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.children)) return null;
    const doc: DocumentJSON = {
      children: parsed.children as DocumentJSON['children'],
      ...(isRecord(parsed.records)
        ? { records: parsed.records as DocumentJSON['records'] }
        : {}),
      ...(isRecord(parsed.roots)
        ? { roots: parsed.roots as DocumentJSON['roots'] }
        : {}),
    };
    return sanitizeLegacyAuthoredDocument(doc);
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

const readStorageIndex = (storage: Storage, indexKey: string): IndexEntry[] => {
  try {
    const raw = storage.getItem(indexKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: IndexEntry[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item.length > 0) {
        entries.push({ bytes: 0, key: item });
      } else if (
        isRecord(item) &&
        typeof item.key === 'string' &&
        item.key.length > 0 &&
        typeof item.bytes === 'number' &&
        Number.isFinite(item.bytes) &&
        item.bytes >= 0
      ) {
        entries.push({ bytes: item.bytes, key: item.key });
      }
    }
    return entries;
  } catch {
    return [];
  }
};

/**
 * Bounded in-memory + `localStorage` LRU cache enforcing both maximum entry
 * count and aggregate byte budget without writing `localStorage` on `.get()`
 * or scanning stored documents on `.set()`.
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
  // Tracks recency order in memory so `.get()` stays read-only on `localStorage`
  // while the next `.set()` still respects recent reads for eviction order.
  const recencyOrder: string[] = [];

  const touchMemoryRecency = (key: string) => {
    const pos = recencyOrder.indexOf(key);
    if (pos !== -1) recencyOrder.splice(pos, 1);
    recencyOrder.push(key);
  };

  const removeMemoryRecency = (key: string) => {
    const pos = recencyOrder.indexOf(key);
    if (pos !== -1) recencyOrder.splice(pos, 1);
  };

  const setMemory = (key: string, value: T, bytes: number) => {
    const existing = memory.get(key);
    if (existing) {
      memoryBytes -= existing.bytes;
      memory.delete(key);
    }
    if (bytes > maxBytes) {
      removeMemoryRecency(key);
      return;
    }
    memory.set(key, { bytes, value });
    memoryBytes += bytes;
    touchMemoryRecency(key);
    while (
      memory.size > maxEntries ||
      (memoryBytes > maxBytes && memory.size > 1)
    ) {
      const oldest = memory.entries().next().value;
      if (!oldest) break;
      memory.delete(oldest[0]);
      memoryBytes -= oldest[1].bytes;
      removeMemoryRecency(oldest[0]);
    }
  };

  const deleteFromStorage = (key: string) => {
    if (typeof window === 'undefined') return;
    try {
      const storage = window.localStorage;
      storage.removeItem(`${prefix}${key}`);
      const nextIndex = readStorageIndex(storage, indexKey).filter(
        (entry) => entry.key !== key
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

  const cache: BrowserLruCache<T> = {
    clear: () => {
      memory.clear();
      memoryBytes = 0;
      recencyOrder.length = 0;
      if (typeof window === 'undefined') return;
      try {
        const storage = window.localStorage;
        for (const entry of readStorageIndex(storage, indexKey)) {
          storage.removeItem(`${prefix}${entry.key}`);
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
      removeMemoryRecency(key);
      deleteFromStorage(key);
    },

    get: (key) => {
      const hit = memory.get(key);
      if (hit) {
        memory.delete(key);
        memory.set(key, hit);
        touchMemoryRecency(key);
        try {
          return clone(hit.value);
        } catch {
          memory.delete(key);
          memoryBytes -= hit.bytes;
          removeMemoryRecency(key);
          return undefined;
        }
      }
      if (typeof window === 'undefined') return undefined;
      try {
        const raw = window.localStorage.getItem(`${prefix}${key}`);
        if (!raw) return undefined;
        const parsed = parse(raw);
        if (parsed === null) return undefined;
        setMemory(key, parsed, utf8ByteLength(raw));
        return clone(parsed);
      } catch {
        return undefined;
      }
    },

    set: (key, value) => {
      if (storagePersistenceBlocked) return;
      let cloned: T;
      let serialized: string | null;
      try {
        cloned = clone(value);
        serialized = serialize(cloned);
      } catch {
        return;
      }
      if (serialized === null) return;
      const bytes = utf8ByteLength(serialized);
      if (bytes > maxBytes) {
        const existing = memory.get(key);
        if (existing) {
          memoryBytes -= existing.bytes;
          memory.delete(key);
        }
        removeMemoryRecency(key);
        deleteFromStorage(key);
        return;
      }
      setMemory(key, cloned, bytes);
      if (typeof window === 'undefined') return;
      try {
        const storage = window.localStorage;
        const priorIndex = readStorageIndex(storage, indexKey).filter(
          (entry) => entry.key !== key
        );
        // Reconcile stored index order with in-memory reads without reading
        // any stored document payload from localStorage.
        const byKey = new Map<string, IndexEntry>();
        for (const entry of priorIndex) {
          const memHit = memory.get(entry.key);
          byKey.set(entry.key, {
            bytes: entry.bytes > 0 ? entry.bytes : (memHit?.bytes ?? 0),
            key: entry.key,
          });
        }
        const ordered: IndexEntry[] = [];
        const placed = new Set<string>();
        for (const entry of priorIndex) {
          if (recencyOrder.includes(entry.key)) continue;
          const item = byKey.get(entry.key);
          if (item) {
            ordered.push(item);
            placed.add(entry.key);
          }
        }
        for (const recentKey of recencyOrder) {
          if (recentKey === key || placed.has(recentKey)) continue;
          const item = byKey.get(recentKey);
          if (item) {
            ordered.push(item);
            placed.add(recentKey);
          }
        }

        let totalBytes = bytes;
        for (const item of ordered) totalBytes += item.bytes;

        while (
          ordered.length >= maxEntries ||
          (totalBytes > maxBytes && ordered.length > 0)
        ) {
          const evicted = ordered.shift();
          if (!evicted) break;
          storage.removeItem(`${prefix}${evicted.key}`);
          totalBytes -= evicted.bytes;
          const memEvicted = memory.get(evicted.key);
          if (memEvicted) {
            memoryBytes -= memEvicted.bytes;
            memory.delete(evicted.key);
            removeMemoryRecency(evicted.key);
          }
        }
        const nextIndex: IndexEntry[] = [...ordered, { bytes, key }];
        storage.setItem(`${prefix}${key}`, serialized);
        storage.setItem(indexKey, JSON.stringify(nextIndex));
      } catch {
        // Ignore storage quota or private-mode restrictions.
      }
    },
  };

  registeredCaches.add({ clear: cache.clear, indexKey, prefix });
  return cache;
}
