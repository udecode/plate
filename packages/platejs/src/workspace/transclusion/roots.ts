import {
  type ContentSlice,
  type Descendant,
  type DocumentValue,
  cloneValue,
} from '../../core';
import {
  DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
  DEFAULT_TRANSCLUSION_ROOT_PREFIX,
  type TransclusionDocumentInput,
  type TransclusionDocumentLike,
  type TransclusionNodeConfig,
  type TransclusionPersistedDocumentLike,
  type TransclusionRole,
  type TransclusionRootKey,
  type TransclusionScope,
} from './types';

export function unwrapTransclusionDocument(
  stored: TransclusionDocumentInput
):
  | DocumentValue
  | TransclusionDocumentLike
  | readonly unknown[]
  | null
  | undefined {
  if (
    stored &&
    typeof stored === 'object' &&
    !Array.isArray(stored) &&
    !('children' in stored) &&
    'document' in stored
  ) {
    return stored.document;
  }
  return stored as
    | DocumentValue
    | TransclusionDocumentLike
    | readonly unknown[]
    | null
    | undefined;
}

export function resolveNodeConfig(config?: TransclusionNodeConfig) {
  return {
    elementType: config?.elementType ?? DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
    paragraphType: config?.paragraphType ?? 'paragraph',
    rootPrefix: config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX,
    rootSlot: config?.rootSlot ?? 'body',
  };
}

/** Type guard checking whether a value is `'embed'` or `'source'`. */
export function isValidTransclusionRole(
  value: unknown
): value is TransclusionRole {
  return value === 'embed' || value === 'source';
}

/** Type guard checking whether a value is `'block'`, `'document'`, or `'section'`. */
export function isValidTransclusionScope(
  value: unknown
): value is TransclusionScope {
  return value === 'block' || value === 'document' || value === 'section';
}

/** Builds the prefixed document root key for a transclusion ID. */
export function toTransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
>(id: string, config?: TransclusionNodeConfig): TransclusionRootKey<TPrefix> {
  const prefix = (config?.rootPrefix ??
    DEFAULT_TRANSCLUSION_ROOT_PREFIX) as TPrefix;
  return `${prefix}${id}`;
}

/** Extracts the transclusion ID from a prefixed root key or returns null. */
export function parseTransclusionRootKey(
  key: string,
  config?: TransclusionNodeConfig
): string | null {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  if (!key.startsWith(prefix)) return null;
  const id = key.slice(prefix.length);
  if (id.length === 0 || id.includes(':')) return null;
  return id;
}

export function readTransclusionId(
  node: Record<string, unknown>,
  cfg: ReturnType<typeof resolveNodeConfig>
): string | null {
  if (node.type !== cfg.elementType) return null;
  const childRoots = node.childRoots as Record<string, unknown> | undefined;
  const slotValue =
    childRoots && Object.hasOwn(childRoots, cfg.rootSlot)
      ? childRoots[cfg.rootSlot]
      : undefined;
  const slotKey = typeof slotValue === 'string' ? slotValue : undefined;
  if (slotKey) {
    const parsed = parseTransclusionRootKey(slotKey, cfg);
    if (parsed) return parsed;
  }
  if (
    typeof node.transclusionId === 'string' &&
    node.transclusionId.length > 0
  ) {
    return node.transclusionId;
  }
  return null;
}

function collectIdsFromNodes(
  nodes: readonly unknown[],
  ids: Set<string>,
  cfg: ReturnType<typeof resolveNodeConfig>
): void {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const rec = node as Record<string, unknown>;
    const id = readTransclusionId(rec, cfg);
    if (id) ids.add(id);
    if (Array.isArray(rec.children)) {
      collectIdsFromNodes(rec.children, ids, cfg);
    }
  }
}

/** Collects all unique transclusion IDs referenced across a document and its roots. */
export function extractTransclusionIds(
  rawStored: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): string[] {
  const stored = unwrapTransclusionDocument(rawStored);
  if (!stored) return [];
  const cfg = resolveNodeConfig(config);
  const ids = new Set<string>();
  if (Array.isArray(stored)) {
    collectIdsFromNodes(stored, ids, cfg);
  } else if (typeof stored === 'object') {
    const doc = stored as TransclusionDocumentLike;
    if (Array.isArray(doc.children)) {
      collectIdsFromNodes(doc.children, ids, cfg);
    }
    if (doc.roots) {
      for (const rootNodes of Object.values(doc.roots)) {
        if (Array.isArray(rootNodes)) collectIdsFromNodes(rootNodes, ids, cfg);
      }
    }
  }
  return [...ids];
}

/** Collects all unique transclusion IDs referenced inside a `ContentSlice`. */
export function extractTransclusionIdsFromSlice(
  slice: ContentSlice,
  config?: TransclusionNodeConfig
): string[] {
  const cfg = resolveNodeConfig(config);
  const ids = new Set<string>();
  collectIdsFromNodes(slice.content, ids, cfg);
  if (slice.roots) {
    for (const [key, rootNodes] of Object.entries(slice.roots)) {
      if (parseTransclusionRootKey(key, cfg) !== null) continue;
      collectIdsFromNodes(rootNodes, ids, cfg);
    }
  }
  return [...ids];
}

/** Returns true when a document contains at least one transclusion root key. */
export function hasTransclusionRoots(
  rawDoc: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): boolean {
  const doc = unwrapTransclusionDocument(rawDoc);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
  const { roots } = doc as TransclusionDocumentLike;
  if (!roots) return false;
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  return Object.keys(roots).some((k) => k.startsWith(prefix));
}

/** Clones and injects referenced transclusion root bodies into a document value. */
export function injectTransclusionRoots<
  T extends DocumentValue | TransclusionPersistedDocumentLike,
>(
  doc: T,
  roots:
    | Readonly<Record<string, readonly Descendant[]>>
    | ReadonlyMap<string, readonly Descendant[]>,
  config?: TransclusionNodeConfig
): T {
  const referencedIds = extractTransclusionIds(doc, config);
  if (referencedIds.length === 0) return doc;
  const lookup = (id: string): readonly Descendant[] | undefined => {
    const rootKey = toTransclusionRootKey(id, config);
    if (roots instanceof Map) {
      return roots.get(id) ?? roots.get(rootKey);
    }
    const rec = roots as Readonly<Record<string, readonly Descendant[]>>;
    if (Object.hasOwn(rec, id)) return rec[id];
    if (Object.hasOwn(rec, rootKey)) return rec[rootKey];
    return undefined;
  };
  const injected: Record<string, readonly Descendant[]> = {};
  let added = 0;
  for (const id of referencedIds) {
    const content = lookup(id);
    if (content === undefined) continue;
    injected[toTransclusionRootKey(id, config)] = cloneValue(content);
    added += 1;
  }
  if (added === 0) return doc;
  if ('document' in doc && doc.document && typeof doc.document === 'object') {
    const inner = doc.document as DocumentValue;
    return {
      ...doc,
      document: {
        ...inner,
        roots: { ...inner.roots, ...injected },
      },
    };
  }
  const value = doc as DocumentValue;
  return {
    ...value,
    roots: { ...value.roots, ...injected },
  } as T;
}

function stripRootsFromDocument(
  value: DocumentValue,
  prefix: string
): DocumentValue | null {
  if (!value.roots) return null;
  let stripped = false;
  const nextRoots: Record<string, readonly Descendant[]> = {};
  for (const [k, v] of Object.entries(value.roots)) {
    if (k.startsWith(prefix)) stripped = true;
    else nextRoots[k] = v;
  }
  if (!stripped) return null;
  if (Object.keys(nextRoots).length === 0) {
    const { roots: _drop, ...rest } = value;
    return rest;
  }
  return { ...value, roots: nextRoots };
}

/** Removes all prefixed transclusion root entries from a document value. */
export function stripTransclusionRoots<
  T extends DocumentValue | TransclusionPersistedDocumentLike,
>(doc: T, config?: TransclusionNodeConfig): T {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  if ('document' in doc && doc.document && typeof doc.document === 'object') {
    const nextInner = stripRootsFromDocument(
      doc.document as DocumentValue,
      prefix
    );
    return nextInner ? { ...doc, document: nextInner } : doc;
  }
  const nextValue = stripRootsFromDocument(doc as DocumentValue, prefix);
  return (nextValue ?? doc) as T;
}
