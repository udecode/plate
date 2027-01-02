import type { DocumentJSON, NodeJSON, Slice } from '../../core';
import { cloneValue, isPlainRecord } from '../value-utils.internal';

/** Default element `type` of transclusion portals. */
export const DEFAULT_TRANSCLUSION_ELEMENT_TYPE = 'synced_block' as const;

/** Default prefix of the document roots that hold transcluded bodies. */
export const DEFAULT_TRANSCLUSION_ROOT_PREFIX = 'synced:' as const;

/** Whether a portal shows its own document's content or another document's. */
export type TransclusionRole = 'embed' | 'source';

/** How much of the source document a portal shows. */
export type TransclusionScope = 'block' | 'document' | 'section';

/** Name of the document root that holds the body of a transclusion. */
export type TransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
> = `${TPrefix}${string}`;

/** Names to use when a schema does not have the default portal element, root prefix, slot or paragraph. */
export interface TransclusionNodeConfig {
  readonly elementType?: string;
  readonly paragraphType?: string;
  readonly rootPrefix?: string;
  readonly rootSlot?: string;
}

/** The parts of a document that hold content, from any version of the format. */
export interface TransclusionDocumentLike {
  readonly children: readonly unknown[];
  readonly roots?: Readonly<Record<string, readonly unknown[]>>;
}

/** A document as a host stores it, next to its schema. */
export interface TransclusionPersistedDocumentLike {
  readonly document?: DocumentJSON | TransclusionDocumentLike;
  readonly schema?: unknown;
}

/** A document, its stored form, or only its nodes. */
export type TransclusionDocumentInput =
  | DocumentJSON
  | TransclusionDocumentLike
  | TransclusionPersistedDocumentLike
  | readonly unknown[]
  | null
  | undefined;

function readContent(
  stored: TransclusionDocumentInput
): TransclusionDocumentLike | null {
  if (!stored) return null;
  if ('children' in stored) return stored;
  if ('document' in stored) return stored.document ?? null;
  return Array.isArray(stored) ? { children: stored } : null;
}

/** Fills in the default names of a node config. */
export function resolveNodeConfig(
  config?: TransclusionNodeConfig
): Required<TransclusionNodeConfig> {
  return {
    elementType: config?.elementType ?? DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
    paragraphType: config?.paragraphType ?? 'paragraph',
    rootPrefix: config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX,
    rootSlot: config?.rootSlot ?? 'body',
  };
}

/** Whether a value is a `TransclusionRole`. */
export const isValidTransclusionRole = (
  value: unknown
): value is TransclusionRole => value === 'embed' || value === 'source';

/** Whether a value is a `TransclusionScope`. */
export const isValidTransclusionScope = (
  value: unknown
): value is TransclusionScope =>
  value === 'block' || value === 'document' || value === 'section';

/** The root key of a transclusion id. */
export function toTransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
>(id: string, config?: TransclusionNodeConfig): TransclusionRootKey<TPrefix> {
  const prefix = (config?.rootPrefix ??
    DEFAULT_TRANSCLUSION_ROOT_PREFIX) as TPrefix;
  return `${prefix}${id}`;
}

/** The transclusion id of a root key, or null for any other root. */
export function parseTransclusionRootKey(
  key: string,
  config?: TransclusionNodeConfig
): string | null {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  if (!key.startsWith(prefix)) return null;
  const id = key.slice(prefix.length);
  return id && !id.includes(':') ? id : null;
}

/** The transclusion id of a portal node, or null for any other node. */
export function readTransclusionId(
  node: unknown,
  config?: TransclusionNodeConfig
): string | null {
  const { elementType, rootSlot } = resolveNodeConfig(config);
  if (!isPlainRecord(node) || node.type !== elementType) return null;
  const { childRoots } = node;
  const key =
    isPlainRecord(childRoots) && Object.hasOwn(childRoots, rootSlot)
      ? childRoots[rootSlot]
      : null;
  return typeof key === 'string' ? parseTransclusionRootKey(key, config) : null;
}

function collectIds(
  nodes: unknown,
  ids: Set<string>,
  config?: TransclusionNodeConfig
): void {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    const id = readTransclusionId(node, config);
    if (id) ids.add(id);
    if (isPlainRecord(node)) collectIds(node.children, ids, config);
  }
}

function idsIn(
  doc: TransclusionDocumentLike | null,
  config: TransclusionNodeConfig | undefined,
  isRead: (root: string) => boolean
): string[] {
  const ids = new Set<string>();
  collectIds(doc?.children, ids, config);
  for (const [key, nodes] of Object.entries(doc?.roots ?? {})) {
    if (isRead(key)) collectIds(nodes, ids, config);
  }
  return [...ids];
}

/** The ids of all transclusions a document has portals to, each once, in document order. */
export const extractTransclusionIds = (
  stored: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): string[] => idsIn(readContent(stored), config, () => true);

/** The ids of all transclusions a slice has portals to, leaving out portals inside transcluded bodies. */
export const extractTransclusionIdsFromSlice = (
  slice: Slice,
  config?: TransclusionNodeConfig
): string[] =>
  idsIn(slice.value, config, (key) => !parseTransclusionRootKey(key, config));

/** Whether a document stores transcluded bodies itself. */
export function hasTransclusionRoots(
  stored: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): boolean {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  return Object.keys(readContent(stored)?.roots ?? {}).some((key) =>
    key.startsWith(prefix)
  );
}

function withRoots<T extends DocumentJSON | TransclusionPersistedDocumentLike>(
  stored: T,
  change: (
    roots: Readonly<Record<string, readonly NodeJSON[]>>
  ) => Readonly<Record<string, readonly NodeJSON[]>>
): T {
  const update = (doc: DocumentJSON): DocumentJSON => {
    const { roots: before = {}, ...rest } = doc;
    const roots = change(before);
    if (roots === before) return doc;
    return Object.keys(roots).length > 0 ? { ...rest, roots } : rest;
  };
  if ('document' in stored && stored.document) {
    const before = stored.document as DocumentJSON;
    const document = update(before);
    return document === before ? stored : { ...stored, document };
  }
  return update(stored as DocumentJSON) as T;
}

/** Adds the bodies that a document has portals to, from a lookup by transclusion id or root key. */
export function injectTransclusionRoots<
  T extends DocumentJSON | TransclusionPersistedDocumentLike,
>(
  stored: T,
  bodies:
    | Readonly<Record<string, readonly NodeJSON[]>>
    | ReadonlyMap<string, readonly NodeJSON[]>,
  config?: TransclusionNodeConfig
): T {
  const byKey = new Map<string, readonly NodeJSON[]>(
    bodies instanceof Map ? bodies : Object.entries(bodies)
  );
  const injected: Record<string, readonly NodeJSON[]> = {};
  for (const id of extractTransclusionIds(stored, config)) {
    const key = toTransclusionRootKey(id, config);
    const body = byKey.get(id) ?? byKey.get(key);
    if (body) injected[key] = cloneValue(body);
  }
  return withRoots(stored, (roots) =>
    Object.keys(injected).length > 0 ? { ...roots, ...injected } : roots
  );
}

/** Takes the transcluded bodies out of a document and leaves its portals. */
export function stripTransclusionRoots<
  T extends DocumentJSON | TransclusionPersistedDocumentLike,
>(stored: T, config?: TransclusionNodeConfig): T {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  return withRoots(stored, (roots) => {
    const kept = Object.entries(roots).filter(
      ([key]) => !key.startsWith(prefix)
    );
    return kept.length === Object.keys(roots).length
      ? roots
      : Object.fromEntries(kept);
  });
}
