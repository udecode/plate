import type { DocumentJSON, NodeJSON, Slice } from '../../core';
import { cloneValue } from '../value-utils.internal';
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

type UnwrappedTransclusionDoc =
  | DocumentJSON
  | TransclusionDocumentLike
  | readonly unknown[]
  | null
  | undefined;

export function unwrapTransclusionDocument(
  stored: TransclusionDocumentInput
): UnwrappedTransclusionDoc {
  if (
    stored &&
    typeof stored === 'object' &&
    !Array.isArray(stored) &&
    !('children' in stored) &&
    'document' in stored
  ) {
    return stored.document;
  }
  return stored as UnwrappedTransclusionDoc;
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
  return id && !id.includes(':') ? id : null;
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
  const parsed =
    typeof slotValue === 'string'
      ? parseTransclusionRootKey(slotValue, cfg)
      : null;
  if (parsed) return parsed;
  return typeof node.transclusionId === 'string' && node.transclusionId
    ? node.transclusionId
    : null;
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
    for (const rootNodes of Object.values(doc.roots ?? {})) {
      if (Array.isArray(rootNodes)) collectIdsFromNodes(rootNodes, ids, cfg);
    }
  }
  return [...ids];
}

/** Collects all unique transclusion IDs referenced inside a `Slice`. */
export function extractTransclusionIdsFromSlice(
  slice: Slice,
  config?: TransclusionNodeConfig
): string[] {
  const cfg = resolveNodeConfig(config);
  const ids = new Set<string>();
  collectIdsFromNodes(slice.value.children, ids, cfg);
  for (const [key, rootNodes] of Object.entries(slice.value.roots ?? {})) {
    if (parseTransclusionRootKey(key, cfg) === null) {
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

const mapInnerDocument = <
  T extends DocumentJSON | TransclusionPersistedDocumentLike,
>(
  doc: T,
  fn: (inner: DocumentJSON) => DocumentJSON | null
): T => {
  if ('document' in doc && doc.document && typeof doc.document === 'object') {
    const next = fn(doc.document as DocumentJSON);
    return next ? { ...doc, document: next } : doc;
  }
  return (fn(doc as DocumentJSON) ?? doc) as T;
};

/** Clones and injects referenced transclusion root bodies into a document value. */
export function injectTransclusionRoots<
  T extends DocumentJSON | TransclusionPersistedDocumentLike,
>(
  doc: T,
  roots:
    | Readonly<Record<string, readonly NodeJSON[]>>
    | ReadonlyMap<string, readonly NodeJSON[]>,
  config?: TransclusionNodeConfig
): T {
  const referencedIds = extractTransclusionIds(doc, config);
  if (referencedIds.length === 0) return doc;
  const injected: Record<string, readonly NodeJSON[]> = {};
  let added = 0;
  for (const id of referencedIds) {
    const rootKey = toTransclusionRootKey(id, config);
    const content =
      roots instanceof Map
        ? (roots.get(id) ?? roots.get(rootKey))
        : Object.hasOwn(roots, id)
          ? (roots as Readonly<Record<string, readonly NodeJSON[]>>)[id]
          : Object.hasOwn(roots, rootKey)
            ? (roots as Readonly<Record<string, readonly NodeJSON[]>>)[rootKey]
            : undefined;
    if (content !== undefined) {
      injected[rootKey] = cloneValue(content);
      added += 1;
    }
  }
  if (added === 0) return doc;
  return mapInnerDocument(doc, (inner) => ({
    ...inner,
    roots: { ...inner.roots, ...injected },
  }));
}

/** Removes all prefixed transclusion root entries from a document value. */
export function stripTransclusionRoots<
  T extends DocumentJSON | TransclusionPersistedDocumentLike,
>(doc: T, config?: TransclusionNodeConfig): T {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  return mapInnerDocument(doc, (value) => {
    if (!value.roots) return null;
    let stripped = false;
    const nextRoots: Record<string, readonly NodeJSON[]> = {};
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
  });
}
