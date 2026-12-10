import { readAuthoredView } from '../core/authored-runtime';
import { canonicalJsonString } from '../core/canonical-digest';
import { cloneJson } from '../core/change/json';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import { getValueRecords, withValueRecords } from '../core/record-store';
import { isProposeOnlyView } from '../editor-runtime-view';
import type {
  ContentSlice,
  Editor,
  EditorDocumentValue,
  PersistedDocument,
  Value,
} from '../interfaces/editor';
import { type Element, ElementApi } from '../interfaces/element';
import type { Descendant } from '../interfaces/node';
import { SelectionApi } from '../interfaces/selection';
import type {
  DocId,
  DocUrl,
  ParsedDocUrl,
  Workspace,
  WorkspaceDocDelta,
} from './types';
import { formatDocUrl, parseDocId, parseDocUrl } from './url';

/** Commit origin stamped on replica writes emitted by `createWorkspaceTransclusion`. */
export const WORKSPACE_TRANSCLUSION_ORIGIN = 'workspace-transclusion' as const;

/** Default element type name for shared-subtree transclusion portals. */
export const DEFAULT_TRANSCLUSION_ELEMENT_TYPE = 'synced_block' as const;
/** Default prefix for named roots backing shared-subtree transclusions. */
export const DEFAULT_TRANSCLUSION_ROOT_PREFIX = 'synced:' as const;
/** Default `childRoots` slot name pointing to a transclusion portal's shared body root. */
export const DEFAULT_TRANSCLUSION_ROOT_SLOT = 'body' as const;
/** Default paragraph element type used when creating fallback blocks for transclusions. */
export const DEFAULT_TRANSCLUSION_PARAGRAPH_TYPE = 'paragraph' as const;

/** Default maximum nesting depth permitted by transclusion graph validation and flattening. */
export const DEFAULT_MAX_TRANSCLUSION_DEPTH = 2;
/** Hard upper bound on transclusion nesting depth enforced by validation and flattening. */
export const HARD_MAX_TRANSCLUSION_DEPTH = 8;
/** Default maximum connected-component size permitted during transclusion graph validation. */
export const DEFAULT_MAX_TRANSCLUSION_COMPONENTS = 128;
/** Default unified node budget enforced while flattening nested transclusions. */
export const DEFAULT_MAX_TRANSCLUSION_NODES = 10_000;

/** Canonical named root key (`<prefix><id>`) identifying a shared transclusion body root. */
export type TransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
> = `${TPrefix}${string}`;

/** Granularity of a cross-document transclusion target (`block`, `document`, or `section`). */
export type TransclusionScope = 'block' | 'document' | 'section';
/** Role played by a transclusion portal (`source` owner or linked `embed` reference). */
export type TransclusionRole = 'embed' | 'source';

/** Schema-neutral configuration for shared-subtree transclusion elements and roots. */
export type TransclusionNodeConfig = Readonly<{
  elementType?: string;
  paragraphType?: string;
  rootPrefix?: string;
  rootSlot?: string;
}>;

/** Structural document shape accepted by pure transclusion inspection and codec helpers. */
export type TransclusionDocumentLike = Readonly<{
  children: readonly unknown[];
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Accepted document, persisted envelope, or node-array input for transclusion codec helpers. */
export type TransclusionDocumentInput =
  | EditorDocumentValue
  | PersistedDocument
  | TransclusionDocumentLike
  | readonly unknown[]
  | null
  | undefined;

/** Block path or root-qualified location identifying a transclusion portal inside an editor. */
export type TransclusionLocation =
  | readonly number[]
  | Readonly<{ path: readonly number[]; root?: string }>;

/** Bounds configuring transclusion graph cycle, depth, and component-size validation. */
export type TransclusionGraphValidationOptions = Readonly<{
  maxComponents?: number;
  maxDepth?: number;
}>;

/** Validation outcome returned by `validateTransclusionGraph`. */
export type TransclusionGraphValidationResult =
  | Readonly<{
      componentCount: number;
      maxObservedDepth: number;
      ok: true;
    }>
  | Readonly<{
      cyclePath?: readonly string[];
      depth?: number;
      invalidId?: string;
      maxComponents?: number;
      maxDepth?: number;
      ok: false;
      path?: readonly string[];
      reason:
        | 'cycle'
        | 'invalid-id'
        | 'max-components-exceeded'
        | 'max-depth-exceeded';
    }>;

/** Options controlling bounded DFS expansion and fallback rendering in `flattenTransclusions`. */
export type FlattenTransclusionsOptions = Readonly<{
  config?: TransclusionNodeConfig;
  cycleText?: (id: string) => string;
  depthExceededText?: (id: string) => string;
  maxDepth?: number;
  maxTotalNodes?: number;
  paragraphType?: string;
  renderNode?: (
    node: Readonly<Record<string, unknown>>
  ) => ReadonlyArray<Record<string, unknown>> | null;
  unavailableText?: string;
}>;

/** Flattened document output and diagnostic counters returned by `flattenTransclusions`. */
export type FlattenTransclusionsResult = Readonly<{
  children: ReadonlyArray<Record<string, unknown>>;
  cyclesDetected: readonly string[];
  depthExceeded: readonly string[];
  expandedCount: number;
  nodeLimitReached: boolean;
  roots?: Readonly<Record<string, readonly unknown[]>>;
  unavailableIds: readonly string[];
}>;

/** Options controlling how `unwrapTransclusionsInSlice` resolves and replaces portal bodies. */
export type UnwrapTransclusionsSliceOptions = Readonly<{
  config?: TransclusionNodeConfig;
  fallbackRoot?: (rootKey: string) => readonly Descendant[] | undefined;
  paragraphType?: string;
}>;

/** Input describing a single transclusion portal insertion for `attachTransclusionPortal`. */
export type AttachTransclusionPortalInput = Readonly<{
  at?: readonly number[];
  canMutate?: (editor: Editor) => boolean;
  config?: TransclusionNodeConfig;
  content?: readonly Descendant[];
  docUrl?: string;
  id: string;
  sourceTitle?: string;
  transclusionRole?: TransclusionRole;
  transclusionScope?: TransclusionScope;
}>;

/** Options controlling single-portal unwrapping in `detachTransclusionPortal`. */
export type DetachTransclusionPortalOptions = Readonly<{
  canMutate?: (editor: Editor) => boolean;
  config?: TransclusionNodeConfig;
  paragraphType?: string;
  transformBody?: (nodes: readonly Descendant[]) => readonly Descendant[];
}>;

/** Input for creating a live cross-document transclusion via `WorkspaceTransclusionController.attach`. */
export type AttachWorkspaceTransclusionInput = Readonly<{
  at?: readonly number[];
  blockId?: string;
  id?: string;
  maxDepth?: number;
  scope?: TransclusionScope;
  sourceDocId: DocId;
  targetDocId: DocId;
}>;

/** Result union returned by `WorkspaceTransclusionController.attach`. */
export type AttachWorkspaceTransclusionResult =
  | Readonly<{ docUrl: DocUrl; id: string; ok: true }>
  | Readonly<{
      ok: false;
      reason:
        | 'cycle'
        | 'invalid-id'
        | 'max-depth-exceeded'
        | 'source-block-not-found'
        | 'source-conflict'
        | 'source-unavailable'
        | 'target-unavailable';
    }>;

/** Summary of one workspace document hosting a shared transclusion portal. */
export type WorkspaceTransclusionHost<TDocId extends string = DocId> =
  Readonly<{
    documentId: TDocId;
    isOriginal?: boolean;
    title: string;
  }>;

/** Truthful read of one transclusion portal node's identity, role, and origin. */
export type TransclusionPortalInfo = Readonly<{
  docUrl?: DocUrl;
  id: string;
  originDocId?: DocId;
  role?: TransclusionRole;
  scope?: TransclusionScope;
  sourceTitle?: string;
}>;

/** Options for `mergeTransclusionHosts`. */
export type MergeTransclusionHostsOptions<TDocId extends string = DocId> =
  Readonly<{
    active?: Readonly<{
      documentId: TDocId;
      isOriginal?: boolean;
      title?: string;
    }>;
    origin?: Readonly<{
      documentId: TDocId;
      title?: string;
    }>;
  }>;

/** Origin metadata stamped onto copied transclusion slices. */
export type TransclusionSliceOrigin = Readonly<{
  documentId?: string;
  title?: string;
}>;

/** Options for `normalizeTransclusionPasteSlice`. */
export type NormalizeTransclusionPasteSliceOptions = Readonly<{
  activeDocId?: string;
  config?: TransclusionNodeConfig;
  missingIds?: ReadonlySet<string>;
}>;

/** Canonical state and active host list for one transclusion ID in a workspace. */
export type WorkspaceTransclusionEntry = Readonly<{
  content: Value;
  hosts: readonly WorkspaceTransclusionHost[];
  id: string;
  revision: number;
  sourceUrl?: DocUrl;
  status: 'ready' | 'unavailable';
}>;

/** Immutable snapshot exposed by `WorkspaceTransclusionController.snapshot` for external stores. */
export type WorkspaceTransclusionSnapshot = Readonly<{
  entries: ReadonlyMap<string, WorkspaceTransclusionEntry>;
  revision: number;
}>;

/** Options configuring a live `createWorkspaceTransclusion` controller. */
export type WorkspaceTransclusionOptions<
  TEditor extends EditorRuntimeCarrier = Editor,
> = Readonly<{
  canMutate?: (editor: TEditor) => boolean;
  config?: TransclusionNodeConfig;
  maxCycleDepth?: number;
  transformDetachedBody?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
}>;

/** Live workspace controller synchronizing shared transclusion roots across hydrated documents. */
export type WorkspaceTransclusionController = Readonly<{
  attach: (
    input: AttachWorkspaceTransclusionInput
  ) => AttachWorkspaceTransclusionResult;
  detachAll: (id: string) => void;
  dispose: () => void;
  entries: () => ReadonlyMap<string, WorkspaceTransclusionEntry>;
  getHosts: (id: string) => readonly WorkspaceTransclusionHost[];
  snapshot: () => WorkspaceTransclusionSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncDoc: (docId: DocId) => void;
  syncRoot: (
    sourceDocId: DocId,
    id: string,
    content: readonly Descendant[]
  ) => readonly DocId[];
}>;

type ResolvedNodeConfig = Readonly<{
  elementType: string;
  paragraphType: string;
  rootPrefix: string;
  rootSlot: string;
}>;

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TRANSCLUSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_CYCLE_TRAVERSAL_BUDGET = 1024;

const resolveNodeConfig = (
  config?: TransclusionNodeConfig
): ResolvedNodeConfig => ({
  elementType: config?.elementType ?? DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
  paragraphType: config?.paragraphType ?? DEFAULT_TRANSCLUSION_PARAGRAPH_TYPE,
  rootPrefix: config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX,
  rootSlot: config?.rootSlot ?? DEFAULT_TRANSCLUSION_ROOT_SLOT,
});

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const clampInt = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;

  return Math.max(min, Math.min(max, Math.floor(value)));
};

const createNullRecord = <V>(): Record<string, V> =>
  Object.create(null) as Record<string, V>;

const cloneValue = <T>(value: T): T => cloneJson(value);

const readRoot = <T>(
  roots: Readonly<Record<string, T>> | undefined,
  key: string
): T | undefined =>
  roots && Object.hasOwn(roots, key) ? roots[key] : undefined;

const emptyParagraph = (paragraphType: string): Element[] => [
  { children: [{ text: '' }], type: paragraphType },
];

const pushReverse = (stack: unknown[], items: readonly unknown[]): void => {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    stack.push(items[i]);
  }
};

/** Validates a canonical shared-subtree transclusion identifier (no colons or prototype keys). */
export function isValidTransclusionId(id: string): boolean {
  if (typeof id !== 'string') return false;
  if (!TRANSCLUSION_ID_RE.test(id)) return false;
  if (PROTOTYPE_KEYS.has(id)) return false;
  if (id.includes(':')) return false;

  return true;
}

/** Builds a canonical named root key (`synced:<id>` by default) for a validated transclusion ID. */
export function toTransclusionRootKey(id: string): TransclusionRootKey;
export function toTransclusionRootKey(
  id: string,
  config: TransclusionNodeConfig | undefined
): string;
export function toTransclusionRootKey(
  id: string,
  config?: TransclusionNodeConfig
): string {
  if (!isValidTransclusionId(id)) {
    throw new Error(
      `Invalid transclusion id "${id}": must match ${TRANSCLUSION_ID_RE.source} and contain no ":"`
    );
  }
  const { rootPrefix } = resolveNodeConfig(config);

  return `${rootPrefix}${id}`;
}

/** Parses a named root key into its canonical transclusion ID, or returns `null`. */
export function parseTransclusionRootKey(
  rootKey: string,
  config?: TransclusionNodeConfig
): string | null {
  if (typeof rootKey !== 'string') return null;
  const { rootPrefix } = resolveNodeConfig(config);

  if (!rootKey.startsWith(rootPrefix)) return null;
  const id = rootKey.slice(rootPrefix.length);

  return isValidTransclusionId(id) ? id : null;
}

/** Type guard verifying whether `rootKey` is a canonical transclusion root key. */
export function isTransclusionRootKey(
  rootKey: string,
  config?: TransclusionNodeConfig
): rootKey is TransclusionRootKey {
  return parseTransclusionRootKey(rootKey, config) !== null;
}

/** Validates whether a value is a supported `TransclusionRole`. */
export function isValidTransclusionRole(
  value: unknown
): value is TransclusionRole {
  return value === 'source' || value === 'embed';
}

/** Validates whether a value is a supported `TransclusionScope`. */
export function isValidTransclusionScope(
  value: unknown
): value is TransclusionScope {
  return value === 'block' || value === 'section' || value === 'document';
}

const readTransclusionIdFromNode = (
  node: Record<string, unknown>,
  cfg: ResolvedNodeConfig
): string | null => {
  if (node.type !== cfg.elementType) return null;
  if (!isPlainObject(node.childRoots)) return null;
  const bodyKey = node.childRoots[cfg.rootSlot];

  if (typeof bodyKey === 'string') {
    return parseTransclusionRootKey(bodyKey, cfg);
  }
  for (const value of Object.values(node.childRoots)) {
    if (typeof value !== 'string') continue;
    const parsed = parseTransclusionRootKey(value, cfg);

    if (parsed !== null) return parsed;
  }

  return null;
};

const collectIdsFromNodes = (
  nodes: readonly unknown[],
  ids: Set<string>,
  cfg: ResolvedNodeConfig
): void => {
  const stack: unknown[] = [];

  pushReverse(stack, nodes);

  while (stack.length > 0) {
    const current = stack.pop();

    if (!isPlainObject(current)) continue;

    const id = readTransclusionIdFromNode(current, cfg);

    if (id !== null) ids.add(id);

    if (Array.isArray(current.children)) {
      pushReverse(stack, current.children);
    }
  }
};

const unwrapDocumentTarget = (
  stored: unknown
): {
  children?: readonly unknown[];
  roots?: Readonly<Record<string, readonly unknown[]>>;
} | null => {
  if (Array.isArray(stored)) {
    return { children: stored };
  }
  if (!isPlainObject(stored)) return null;
  if (isPlainObject(stored.document)) {
    return {
      children: Array.isArray(stored.document.children)
        ? stored.document.children
        : undefined,
      roots: isPlainObject(stored.document.roots)
        ? (stored.document.roots as Readonly<
            Record<string, readonly unknown[]>
          >)
        : undefined,
    };
  }

  return {
    children: Array.isArray(stored.children) ? stored.children : undefined,
    roots: isPlainObject(stored.roots)
      ? (stored.roots as Readonly<Record<string, readonly unknown[]>>)
      : undefined,
  };
};

/** Extracts all unique transclusion IDs referenced anywhere in a document, persisted envelope, or node array. */
export function extractTransclusionIds(
  stored: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): string[] {
  const doc = unwrapDocumentTarget(stored);

  if (!doc) return [];

  const cfg = resolveNodeConfig(config);
  const ids = new Set<string>();

  if (doc.children) {
    collectIdsFromNodes(doc.children, ids, cfg);
  }
  if (doc.roots) {
    for (const rootNodes of Object.values(doc.roots)) {
      if (Array.isArray(rootNodes)) {
        collectIdsFromNodes(rootNodes, ids, cfg);
      }
    }
  }

  return [...ids];
}

/** Extracts directed transclusion edges (`rootId -> referencedRootIds[]`) from a document's named roots. */
export function extractTransclusionEdges(
  stored: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): Record<string, string[]> {
  const doc = unwrapDocumentTarget(stored);
  const edges: Record<string, string[]> = {};

  if (!doc?.roots) return edges;

  const cfg = resolveNodeConfig(config);

  for (const [rootKey, rootNodes] of Object.entries(doc.roots)) {
    const sourceId = parseTransclusionRootKey(rootKey, cfg);

    if (sourceId === null || !Array.isArray(rootNodes)) continue;
    const refs = new Set<string>();

    collectIdsFromNodes(rootNodes, refs, cfg);
    edges[sourceId] = [...refs];
  }

  return edges;
}

/** Returns true when a document or persisted envelope contains at least one transclusion root key. */
export function hasTransclusionRoots(
  persisted:
    | EditorDocumentValue
    | PersistedDocument
    | TransclusionDocumentLike
    | null
    | undefined,
  config?: TransclusionNodeConfig
): boolean {
  const doc = unwrapDocumentTarget(persisted);

  if (!doc?.roots) return false;
  const { rootPrefix } = resolveNodeConfig(config);

  return Object.keys(doc.roots).some((key) => key.startsWith(rootPrefix));
}

/** Removes all transclusion roots from a document or persisted envelope while keeping other named roots intact. */
export function stripTransclusionRoots<
  T extends EditorDocumentValue | PersistedDocument | TransclusionDocumentLike,
>(persisted: T, config?: TransclusionNodeConfig): T {
  if (!isPlainObject(persisted)) return persisted;

  const persistedRecord = persisted as Record<string, unknown>;
  const isEnvelope = isPlainObject(persistedRecord.document);
  const targetDoc = isEnvelope
    ? (persistedRecord.document as Record<string, unknown>)
    : persistedRecord;
  const rawRoots = targetDoc.roots;

  if (!isPlainObject(rawRoots)) return persisted;

  const { rootPrefix } = resolveNodeConfig(config);
  const kept: Record<string, unknown> = {};
  let removed = false;
  let keptCount = 0;

  for (const [key, value] of Object.entries(rawRoots)) {
    if (key.startsWith(rootPrefix)) {
      removed = true;
    } else {
      kept[key] = value;
      keptCount += 1;
    }
  }

  if (!removed) return persisted;

  const { roots: _omitted, ...restDoc } = targetDoc;
  const rawNextDoc = keptCount > 0 ? { ...restDoc, roots: kept } : restDoc;
  const nextDoc = withValueRecords(
    rawNextDoc,
    getValueRecords(targetDoc)
  ) as Record<string, unknown>;

  if (isEnvelope) {
    return withValueRecords(
      { ...persisted, document: nextDoc },
      getValueRecords(persistedRecord)
    );
  }

  return nextDoc as T;
}

/** Injects external transclusion root payloads for every referenced transclusion ID in a document or envelope. */
export function injectTransclusionRoots<
  T extends EditorDocumentValue | PersistedDocument | TransclusionDocumentLike,
>(
  persisted: T,
  rows: ReadonlyMap<string, readonly unknown[]>,
  config?: TransclusionNodeConfig
): T {
  if (!isPlainObject(persisted) || rows.size === 0) return persisted;

  const cfg = resolveNodeConfig(config);
  const ids = extractTransclusionIds(persisted, cfg);

  if (ids.length === 0) return persisted;

  const persistedRecord = persisted as Record<string, unknown>;
  const isEnvelope = isPlainObject(persistedRecord.document);
  const targetDoc = isEnvelope
    ? (persistedRecord.document as Record<string, unknown>)
    : persistedRecord;
  const existingRoots = isPlainObject(targetDoc.roots) ? targetDoc.roots : {};

  let injected: Record<string, unknown> | undefined;

  for (const id of ids) {
    const content = rows.get(id);

    if (content === undefined) continue;
    injected ??= { ...existingRoots };
    injected[toTransclusionRootKey(id, cfg)] = content;
  }

  if (!injected) return persisted;

  const nextDoc = withValueRecords(
    { ...targetDoc, roots: injected },
    getValueRecords(targetDoc)
  ) as Record<string, unknown>;

  if (isEnvelope) {
    return withValueRecords(
      { ...persisted, document: nextDoc },
      getValueRecords(persistedRecord)
    );
  }

  return nextDoc as T;
}

/** Extracts all unique transclusion IDs referenced in a `ContentSlice` (excluding bodies of transclusion roots). */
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

/** Replaces referenced transclusion roots inside a `ContentSlice` with freshly resolved payloads. */
export function replaceTransclusionSliceRoots(
  slice: ContentSlice,
  rows: ReadonlyMap<string, readonly Descendant[]>,
  config?: TransclusionNodeConfig
): ContentSlice {
  if (rows.size === 0) return slice;

  const cfg = resolveNodeConfig(config);
  const ids = extractTransclusionIdsFromSlice(slice, cfg);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;

  for (const id of ids) {
    const content = rows.get(id);

    if (content === undefined) continue;
    nextRoots ??= { ...slice.roots };
    nextRoots[toTransclusionRootKey(id, cfg)] = content;
  }

  if (!nextRoots) return slice;

  return { ...slice, roots: nextRoots };
}

/** Unwraps specified transclusion portal nodes inside a `ContentSlice` into local copies of their body blocks. */
export function unwrapTransclusionsInSlice(
  slice: ContentSlice,
  idsToUnwrap: ReadonlySet<string>,
  options?: UnwrapTransclusionsSliceOptions
): ContentSlice {
  if (idsToUnwrap.size === 0) return slice;

  const cfg = resolveNodeConfig(options?.config);
  const paragraphType = options?.paragraphType ?? cfg.paragraphType;
  const fallbackRoot = options?.fallbackRoot;

  const getReplacement = (id: string): Descendant[] => {
    const bodyKey = toTransclusionRootKey(id, cfg);
    const source = readRoot(slice.roots, bodyKey) ?? fallbackRoot?.(bodyKey);

    if (!source || source.length === 0) return emptyParagraph(paragraphType);

    return cloneValue([...source]);
  };

  const unwrapNodes = (
    nodes: readonly Descendant[]
  ): { changed: boolean; nodes: Descendant[] } => {
    let changed = false;
    const out: Descendant[] = [];

    for (const node of nodes) {
      const id = isPlainObject(node)
        ? readTransclusionIdFromNode(node, cfg)
        : null;

      if (id !== null && idsToUnwrap.has(id)) {
        out.push(...getReplacement(id));
        changed = true;
        continue;
      }
      if (isPlainObject(node) && Array.isArray(node.children)) {
        const inner = unwrapNodes(node.children as readonly Descendant[]);

        if (inner.changed) {
          out.push({ ...node, children: inner.nodes });
          changed = true;
          continue;
        }
      }
      out.push(node);
    }

    return { changed, nodes: out };
  };

  const contentResult = unwrapNodes(slice.content);
  let rootsChanged = false;
  const nextRoots: Record<string, readonly Descendant[]> = {};

  if (slice.roots) {
    for (const [key, rootNodes] of Object.entries(slice.roots)) {
      const id = parseTransclusionRootKey(key, cfg);

      if (id !== null && idsToUnwrap.has(id)) {
        rootsChanged = true;
        continue;
      }
      if (id === null) {
        const inner = unwrapNodes(rootNodes);

        if (inner.changed) {
          rootsChanged = true;
          nextRoots[key] = inner.nodes;
          continue;
        }
      }
      nextRoots[key] = rootNodes;
    }
  }

  if (!contentResult.changed && !rootsChanged) return slice;

  const firstId = isPlainObject(slice.content[0])
    ? readTransclusionIdFromNode(slice.content[0], cfg)
    : null;
  const lastNode = slice.content.at(-1);
  const lastId = isPlainObject(lastNode)
    ? readTransclusionIdFromNode(lastNode, cfg)
    : null;
  const openStart =
    firstId !== null && idsToUnwrap.has(firstId) ? 0 : slice.openStart;
  const openEnd =
    lastId !== null && idsToUnwrap.has(lastId) ? 0 : slice.openEnd;

  const keptRootKeys = Object.keys(nextRoots);

  return keptRootKeys.length > 0
    ? {
        content: contentResult.nodes,
        openEnd,
        openStart,
        roots: nextRoots,
      }
    : {
        content: contentResult.nodes,
        openEnd,
        openStart,
      };
}

/**
 * Reads a transclusion portal node's identity, validated origin `docUrl`,
 * scope, and effective role relative to `activeDocId`.
 *
 * A portal carrying an external `docUrl` (`originDocId !== activeDocId`) always
 * resolves to `role: 'embed'`, overriding any stale stored `transclusionRole: 'source'`.
 */
export function readTransclusionPortal(
  node: unknown,
  activeDocId?: string,
  config?: TransclusionNodeConfig
): TransclusionPortalInfo | null {
  if (!isPlainObject(node)) return null;

  const cfg = resolveNodeConfig(config);
  const id = readTransclusionIdFromNode(node, cfg);

  if (id === null) return null;

  const parsed =
    typeof node.docUrl === 'string' ? parseDocUrl(node.docUrl) : null;
  const originDocId = parsed?.id;
  const docUrl = parsed ? formatDocUrl(parsed) : undefined;
  const storedRole = isValidTransclusionRole(node.transclusionRole)
    ? node.transclusionRole
    : undefined;
  const scope = isValidTransclusionScope(node.transclusionScope)
    ? node.transclusionScope
    : undefined;
  const rawTitle =
    typeof node.sourceTitle === 'string' ? node.sourceTitle.trim() : '';
  const sourceTitle = rawTitle.length > 0 ? rawTitle : undefined;

  let role: TransclusionRole | undefined;

  if (originDocId !== undefined) {
    role =
      activeDocId !== undefined && originDocId === activeDocId
        ? (storedRole ?? 'source')
        : 'embed';
  } else {
    role = storedRole;
  }

  return {
    ...(docUrl !== undefined ? { docUrl } : {}),
    id,
    ...(originDocId !== undefined ? { originDocId } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(sourceTitle !== undefined ? { sourceTitle } : {}),
  };
}

const pickPreferredHostTitle = <TDocId extends string>(
  documentId: TDocId,
  ...candidates: ReadonlyArray<string | undefined>
): string => {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();

    if (trimmed && trimmed !== documentId) return trimmed;
  }
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();

    if (trimmed) return trimmed;
  }

  return documentId;
};

/**
 * Deduplicates transclusion hosts by `documentId`, merges optional `active` and
 * `origin` host entries, and enforces the single-`isOriginal` invariant.
 */
export function mergeTransclusionHosts<TDocId extends string = DocId>(
  hosts: ReadonlyArray<WorkspaceTransclusionHost<TDocId>>,
  options?: MergeTransclusionHostsOptions<TDocId>
): ReadonlyArray<WorkspaceTransclusionHost<TDocId>> {
  const byId = new Map<
    TDocId,
    { documentId: TDocId; isOriginal: boolean; title: string }
  >();

  for (const host of hosts) {
    const existing = byId.get(host.documentId);

    if (existing) {
      existing.title = pickPreferredHostTitle(
        host.documentId,
        existing.title,
        host.title
      );
      if (host.isOriginal) existing.isOriginal = true;
    } else {
      byId.set(host.documentId, {
        documentId: host.documentId,
        isOriginal: Boolean(host.isOriginal),
        title: pickPreferredHostTitle(host.documentId, host.title),
      });
    }
  }

  const active = options?.active;

  if (active) {
    const existing = byId.get(active.documentId);

    if (existing) {
      existing.title = pickPreferredHostTitle(
        active.documentId,
        existing.title,
        active.title
      );
      if (active.isOriginal) existing.isOriginal = true;
    } else {
      byId.set(active.documentId, {
        documentId: active.documentId,
        isOriginal: Boolean(active.isOriginal),
        title: pickPreferredHostTitle(active.documentId, active.title),
      });
    }
  }

  const origin = options?.origin;

  if (origin) {
    const existingOrigin = byId.get(origin.documentId);

    byId.delete(origin.documentId);

    const originTitle = pickPreferredHostTitle(
      origin.documentId,
      existingOrigin?.title,
      origin.title
    );

    const rest = [...byId.values()].map((host) =>
      Object.freeze({
        documentId: host.documentId,
        title: host.title,
      })
    );

    return Object.freeze([
      Object.freeze({
        documentId: origin.documentId,
        isOriginal: true,
        title: originTitle,
      }),
      ...rest,
    ]);
  }

  let hasOriginal = false;

  return Object.freeze(
    [...byId.values()].map((host) => {
      const isOriginal = host.isOriginal && !hasOriginal;

      if (isOriginal) hasOriginal = true;

      return Object.freeze({
        documentId: host.documentId,
        ...(isOriginal ? { isOriginal: true } : {}),
        title: host.title,
      });
    })
  );
}

const mapTransclusionNodesInSlice = (
  slice: ContentSlice,
  cfg: ResolvedNodeConfig,
  transform: (
    node: Record<string, unknown>,
    id: string
  ) => Record<string, unknown>
): ContentSlice => {
  const mapNodes = (
    nodes: readonly Descendant[]
  ): { changed: boolean; nodes: readonly Descendant[] } => {
    let changed = false;
    const out: Descendant[] = [];

    for (const node of nodes) {
      if (isPlainObject(node)) {
        const id = readTransclusionIdFromNode(node, cfg);

        if (id !== null) {
          const next = transform(node, id);

          if (next !== node) changed = true;
          out.push(next as Descendant);
          continue;
        }
        if (Array.isArray(node.children)) {
          const inner = mapNodes(node.children as readonly Descendant[]);

          if (inner.changed) {
            changed = true;
            out.push({ ...node, children: [...inner.nodes] });
            continue;
          }
        }
      }
      out.push(node);
    }

    return changed ? { changed: true, nodes: out } : { changed: false, nodes };
  };

  const contentRes = mapNodes(slice.content);
  let rootsChanged = false;
  let nextRoots: Record<string, readonly Descendant[]> | undefined;

  if (slice.roots) {
    for (const [key, rootNodes] of Object.entries(slice.roots)) {
      if (parseTransclusionRootKey(key, cfg) !== null) continue;
      const inner = mapNodes(rootNodes);

      if (inner.changed) {
        rootsChanged = true;
        nextRoots ??= { ...slice.roots };
        nextRoots[key] = inner.nodes;
      }
    }
  }

  if (!contentRes.changed && !rootsChanged) return slice;

  return {
    ...slice,
    content: [...contentRes.nodes],
    ...(nextRoots ? { roots: nextRoots } : {}),
  };
};

/**
 * Stamps origin `docUrl` and `sourceTitle` onto transclusion portals in a
 * copied `ContentSlice` without mutating source document nodes.
 *
 * Preserves existing valid `docUrl`s and skips explicit `'embed'` portals that
 * have no `docUrl` so unknown-origin embeds never claim the copying page.
 */
export function stampTransclusionSliceOrigin(
  slice: ContentSlice,
  origin: TransclusionSliceOrigin,
  config?: TransclusionNodeConfig
): ContentSlice {
  const docId = origin.documentId ? parseDocId(origin.documentId) : null;

  if (!docId) return slice;

  const cfg = resolveNodeConfig(config);
  const fallbackTitle = origin.title?.trim() || undefined;

  return mapTransclusionNodesInSlice(slice, cfg, (node, id) => {
    if (typeof node.docUrl === 'string' && parseDocUrl(node.docUrl) !== null) {
      return node;
    }
    if (node.transclusionRole === 'embed') {
      return node;
    }

    const existingTitle =
      typeof node.sourceTitle === 'string' && node.sourceTitle.trim().length > 0
        ? node.sourceTitle.trim()
        : undefined;
    const sourceTitle = existingTitle ?? fallbackTitle;

    return {
      ...node,
      docUrl: formatDocUrl({ blockId: id, id: docId }),
      ...(sourceTitle ? { sourceTitle } : {}),
    };
  });
}

/**
 * Normalizes transclusion portals in a pasted or duplicated `ContentSlice` for
 * `activeDocId`: strips self `docUrl` and `sourceTitle` (restoring `'source'`
 * only when the node was `'embed'`), and rewrites cross-page `'source'` portals
 * to `'embed'`.
 */
export function normalizeTransclusionPasteSlice(
  slice: ContentSlice,
  options?: NormalizeTransclusionPasteSliceOptions
): ContentSlice {
  const cfg = resolveNodeConfig(options?.config);
  const activeDocId = options?.activeDocId;
  const missingIds = options?.missingIds;

  return mapTransclusionNodesInSlice(slice, cfg, (node, id) => {
    const parsed =
      typeof node.docUrl === 'string' ? parseDocUrl(node.docUrl) : null;

    if (parsed && activeDocId !== undefined && parsed.id === activeDocId) {
      const {
        docUrl: _selfDocUrl,
        sourceTitle: _selfSourceTitle,
        ...rest
      } = node;

      return node.transclusionRole === 'embed'
        ? { ...rest, transclusionRole: 'source' }
        : rest;
    }

    if (
      (parsed !== null || Boolean(missingIds?.has(id))) &&
      node.transclusionRole === 'source'
    ) {
      return { ...node, transclusionRole: 'embed' };
    }

    return node;
  });
}

/** Extracts the weakly connected component around `rootId` from a transclusion adjacency map. */
export function extractTransclusionSubgraph(
  edges: Readonly<Record<string, readonly string[]>>,
  rootId: string
): Record<string, readonly string[]> {
  const reverse = new Map<string, string[]>();

  for (const [src, targets] of Object.entries(edges)) {
    if (!Array.isArray(targets)) continue;
    for (const dst of targets) {
      if (typeof dst !== 'string') continue;
      let parents = reverse.get(dst);

      if (!parents) {
        parents = [];
        reverse.set(dst, parents);
      }
      parents.push(src);
    }
  }

  const visited = new Set<string>();
  const queue: string[] = [rootId];

  while (queue.length > 0) {
    const id = queue.shift();

    if (!id || visited.has(id)) continue;
    visited.add(id);
    const outgoing = Object.hasOwn(edges, id) ? edges[id] : undefined;

    if (Array.isArray(outgoing)) {
      for (const next of outgoing) {
        if (typeof next === 'string' && !visited.has(next)) {
          queue.push(next);
        }
      }
    }
    const incoming = reverse.get(id);

    if (incoming) {
      for (const prev of incoming) {
        if (!visited.has(prev)) queue.push(prev);
      }
    }
  }

  const subgraph = createNullRecord<readonly string[]>();

  for (const id of visited) {
    if (Object.hasOwn(edges, id) && edges[id] !== undefined) {
      subgraph[id] = edges[id];
    }
  }

  return subgraph;
}

/**
 * Validates a directed transclusion graph, permitting diamond DAG reuse while
 * rejecting cycles, invalid IDs, excessive nesting depth, and excessive component counts.
 */
export function validateTransclusionGraph(
  edges: Readonly<Record<string, readonly string[]>>,
  options?: TransclusionGraphValidationOptions
): TransclusionGraphValidationResult {
  const maxDepth = clampInt(
    options?.maxDepth ?? DEFAULT_MAX_TRANSCLUSION_DEPTH,
    0,
    HARD_MAX_TRANSCLUSION_DEPTH
  );
  const maxComponents = clampInt(
    options?.maxComponents ?? DEFAULT_MAX_TRANSCLUSION_COMPONENTS,
    1,
    4096
  );

  const normalized = createNullRecord<readonly string[]>();
  const allNodes = new Set<string>();

  for (const [rawFrom, rawTargets] of Object.entries(edges)) {
    if (!isValidTransclusionId(rawFrom)) {
      return { invalidId: rawFrom, ok: false, reason: 'invalid-id' };
    }
    allNodes.add(rawFrom);
    if (!Array.isArray(rawTargets)) {
      return { invalidId: rawFrom, ok: false, reason: 'invalid-id' };
    }
    const deduped: string[] = [];
    const seenTargets = new Set<string>();

    for (const rawTo of rawTargets) {
      if (typeof rawTo !== 'string' || !isValidTransclusionId(rawTo)) {
        return {
          invalidId: String(rawTo),
          ok: false,
          reason: 'invalid-id',
        };
      }
      allNodes.add(rawTo);
      if (!seenTargets.has(rawTo)) {
        seenTargets.add(rawTo);
        deduped.push(rawTo);
      }
    }
    normalized[rawFrom] = deduped;
  }

  if (allNodes.size > maxComponents) {
    return {
      maxComponents,
      ok: false,
      reason: 'max-components-exceeded',
    };
  }

  const state = createNullRecord<'done' | 'visiting'>();
  const memoDepth = createNullRecord<number>();
  const memoPath = createNullRecord<readonly string[]>();
  const activeStack: string[] = [];
  let maxObservedDepth = 0;

  const dfs = (
    node: string
  ):
    | { depth: number; ok: true; path: readonly string[] }
    | {
        cyclePath?: readonly string[];
        depth?: number;
        ok: false;
        path?: readonly string[];
        reason: 'cycle' | 'max-depth-exceeded';
      } => {
    const current = state[node];

    if (current === 'visiting') {
      const cycleStart = activeStack.indexOf(node);
      const cyclePath = [...activeStack.slice(Math.max(0, cycleStart)), node];

      return { cyclePath, ok: false, reason: 'cycle' };
    }
    if (current === 'done') {
      return {
        depth: memoDepth[node] ?? 0,
        ok: true,
        path: memoPath[node] ?? [node],
      };
    }

    state[node] = 'visiting';
    activeStack.push(node);

    let deepest = 0;
    let deepestPath: readonly string[] = [node];
    const children = normalized[node] ?? [];

    for (const child of children) {
      const res = dfs(child);

      if (!res.ok) return res;
      const candidateDepth = res.depth + 1;

      if (candidateDepth > deepest) {
        deepest = candidateDepth;
        deepestPath = [node, ...res.path];
      }
      if (candidateDepth > maxDepth) {
        return {
          depth: candidateDepth,
          ok: false,
          path: [node, ...res.path],
          reason: 'max-depth-exceeded',
        };
      }
    }

    activeStack.pop();
    state[node] = 'done';
    memoDepth[node] = deepest;
    memoPath[node] = deepestPath;
    if (deepest > maxObservedDepth) {
      maxObservedDepth = deepest;
    }

    return { depth: deepest, ok: true, path: deepestPath };
  };

  for (const node of allNodes) {
    const res = dfs(node);

    if (!res.ok) {
      return res.reason === 'cycle'
        ? { cyclePath: res.cyclePath, ok: false, reason: 'cycle' }
        : {
            depth: res.depth,
            maxDepth,
            ok: false,
            path: res.path,
            reason: 'max-depth-exceeded',
          };
    }
  }

  return {
    componentCount: allNodes.size,
    maxObservedDepth,
    ok: true,
  };
}

const makeParagraph = (
  paragraphType: string,
  text: string
): Record<string, unknown> => ({
  children: [{ text }],
  type: paragraphType,
});

const countTreeNodes = (node: unknown): number => {
  if (!isPlainObject(node)) return 0;
  let total = 1;

  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      total += countTreeNodes(child);
    }
  }

  return total;
};

/**
 * Recursively expands transclusion portals into a flat document under strict
 * cycle, depth, and unified node-budget bounds.
 */
export function flattenTransclusions(
  document: TransclusionDocumentLike,
  resolveRoot: (id: string) => readonly unknown[] | null | undefined,
  options?: FlattenTransclusionsOptions
): FlattenTransclusionsResult {
  const cfg = resolveNodeConfig(options?.config);
  const maxDepth = clampInt(
    options?.maxDepth ?? DEFAULT_MAX_TRANSCLUSION_DEPTH,
    0,
    HARD_MAX_TRANSCLUSION_DEPTH
  );
  const maxTotalNodes = clampInt(
    options?.maxTotalNodes ?? DEFAULT_MAX_TRANSCLUSION_NODES,
    1,
    100_000
  );
  const paragraphType = options?.paragraphType ?? cfg.paragraphType;
  const unavailableText = options?.unavailableText ?? '';
  const cycleText = options?.cycleText ?? (() => '');
  const depthExceededText = options?.depthExceededText ?? (() => '');
  const renderNode = options?.renderNode;

  const cyclesDetected = new Set<string>();
  const depthExceeded = new Set<string>();
  const unavailableIds = new Set<string>();
  let expandedCount = 0;
  let budgetUsed = 0;
  let nodeLimitReached = false;

  const consumeBudget = (count: number): boolean => {
    if (budgetUsed + count > maxTotalNodes) {
      nodeLimitReached = true;

      return false;
    }
    budgetUsed += count;

    return true;
  };

  const pushFallbackParagraph = (
    out: Array<Record<string, unknown>>,
    text: string
  ): void => {
    if (!consumeBudget(1)) return;
    out.push(makeParagraph(paragraphType, text));
  };

  const visitNodes = (
    nodes: readonly unknown[],
    ancestors: ReadonlySet<string>,
    depth: number
  ): Array<Record<string, unknown>> => {
    const out: Array<Record<string, unknown>> = [];

    for (const rawNode of nodes) {
      if (budgetUsed >= maxTotalNodes) {
        nodeLimitReached = true;
        break;
      }
      if (!isPlainObject(rawNode)) continue;

      if (renderNode) {
        const rendered = renderNode(rawNode);

        if (rendered !== null) {
          for (const block of rendered) {
            const cost = Math.max(1, countTreeNodes(block));

            if (!consumeBudget(cost)) break;
            out.push(block);
          }
          continue;
        }
      }

      const id = readTransclusionIdFromNode(rawNode, cfg);

      if (id !== null) {
        if (ancestors.has(id)) {
          cyclesDetected.add(id);
          pushFallbackParagraph(out, cycleText(id));
          continue;
        }
        if (depth > maxDepth) {
          depthExceeded.add(id);
          pushFallbackParagraph(out, depthExceededText(id));
          continue;
        }

        const resolvedFromCallback = resolveRoot(id);
        const resolved =
          resolvedFromCallback === undefined
            ? readRoot(document.roots, toTransclusionRootKey(id, cfg))
            : resolvedFromCallback;

        if (!resolved || !Array.isArray(resolved) || resolved.length === 0) {
          unavailableIds.add(id);
          pushFallbackParagraph(out, unavailableText);
          continue;
        }

        expandedCount += 1;
        const nextAncestors = new Set(ancestors);

        nextAncestors.add(id);
        const expanded = visitNodes(resolved, nextAncestors, depth + 1);

        out.push(...expanded);
        continue;
      }

      if (Array.isArray(rawNode.children)) {
        const hasElementChildren = rawNode.children.some(
          (child) => isPlainObject(child) && typeof child.type === 'string'
        );

        if (hasElementChildren) {
          if (!consumeBudget(1)) break;
          const nextChildren = visitNodes(rawNode.children, ancestors, depth);

          out.push({
            ...cloneValue(rawNode),
            children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
          });
          continue;
        }
      }

      const cloned = cloneValue(rawNode);
      const leafCost = Math.max(
        1,
        Array.isArray(cloned.children) ? cloned.children.length : 1
      );

      if (!consumeBudget(leafCost)) break;
      out.push(cloned);
    }

    return out;
  };

  const flattenedChildren = visitNodes(document.children, new Set(), 0);
  const keptRoots: Record<string, readonly unknown[]> = {};
  let keptRootCount = 0;

  if (document.roots) {
    for (const [key, value] of Object.entries(document.roots)) {
      if (key.startsWith(cfg.rootPrefix)) continue;
      keptRoots[key] = cloneValue(value);
      keptRootCount += 1;
    }
  }

  return {
    children:
      flattenedChildren.length > 0
        ? flattenedChildren
        : [makeParagraph(paragraphType, '')],
    cyclesDetected: [...cyclesDetected],
    depthExceeded: [...depthExceeded],
    expandedCount,
    nodeLimitReached,
    ...(keptRootCount > 0 ? { roots: keptRoots } : {}),
    unavailableIds: [...unavailableIds],
  };
}

/**
 * Returns true when `editor` is permitted to perform direct structural
 * transclusion mutations (not read-only, not propose-only, not actively
 * proposing authored suggestions, and allowed by optional `canMutate`).
 */
export function isTransclusionEditorMutable(
  editor: Editor,
  canMutate?: (editor: Editor) => boolean
): boolean {
  if (editor.read.view.isReadOnly()) return false;
  if (isProposeOnlyView(editor)) return false;
  const authored = readAuthoredView(editor);

  if (authored && authored.intent === 'propose') return false;
  if (canMutate && !canMutate(editor)) return false;

  return true;
}

/**
 * Attaches a shared-subtree transclusion portal in one undoable transaction
 * using `tx.roots.create` (when absent) + `tx.nodes.insert`, keeping the
 * canonical root key intact across shared rooms.
 */
export function attachTransclusionPortal(
  editor: Editor,
  input: AttachTransclusionPortalInput
): boolean {
  if (!isValidTransclusionId(input.id)) return false;
  if (!isTransclusionEditorMutable(editor, input.canMutate)) return false;

  const cfg = resolveNodeConfig(input.config);
  const rootKey = toTransclusionRootKey(input.id, cfg);

  // Refuse inserting a portal pointing at the root the active selection already resides in.
  if (!input.at) {
    const selection = editor.read.selection();
    const activeRoot = selection ? SelectionApi.root(selection) : undefined;

    if (activeRoot === rootKey) return false;
  }

  const existingRoots = new Set(editor.read.roots().map((r) => r.root));
  const content =
    input.content && input.content.length > 0
      ? (cloneValue([...input.content]) as Value)
      : (emptyParagraph(cfg.paragraphType) as Value);

  const validDocUrl =
    input.docUrl !== undefined && parseDocUrl(input.docUrl) !== null
      ? input.docUrl
      : undefined;

  editor.update((tx) => {
    if (!existingRoots.has(rootKey)) {
      tx.roots.create(rootKey, content);
    }
    const element: Record<string, unknown> = {
      childRoots: { [cfg.rootSlot]: rootKey },
      children: [{ text: '' }],
      ...(validDocUrl !== undefined ? { docUrl: validDocUrl } : {}),
      ...(input.sourceTitle ? { sourceTitle: input.sourceTitle } : {}),
      ...(input.transclusionRole
        ? { transclusionRole: input.transclusionRole }
        : {}),
      ...(input.transclusionScope
        ? { transclusionScope: input.transclusionScope }
        : {}),
      type: cfg.elementType,
    };

    if (input.at) {
      tx.nodes.insert(element as Descendant, { at: [...input.at] });
    } else {
      tx.nodes.insert(element as Descendant);
    }
  });

  return true;
}

const getNodeAtPath = (
  nodes: readonly Descendant[],
  path: readonly number[]
): Descendant | null => {
  let current: readonly Descendant[] = nodes;

  for (let i = 0; i < path.length; i += 1) {
    const index = path[i];

    if (index === undefined || index < 0 || index >= current.length) {
      return null;
    }
    const node = current[index];

    if (!node) return null;
    if (i === path.length - 1) return node;
    if (!ElementApi.isElement(node)) return null;
    current = node.children;
  }

  return null;
};

const replaceNodeAtPathInTree = (
  nodes: readonly Descendant[],
  path: readonly number[],
  replacements: readonly Descendant[]
): Descendant[] | null => {
  if (path.length === 0) return null;
  const index = path[0];

  if (index === undefined || index < 0 || index >= nodes.length) return null;

  if (path.length === 1) {
    return [
      ...nodes.slice(0, index),
      ...replacements,
      ...nodes.slice(index + 1),
    ];
  }

  const target = nodes[index];

  if (!target || !ElementApi.isElement(target)) return null;
  const updatedChildren = replaceNodeAtPathInTree(
    target.children,
    path.slice(1),
    replacements
  );

  if (!updatedChildren) return null;

  return [
    ...nodes.slice(0, index),
    { ...target, children: updatedChildren },
    ...nodes.slice(index + 1),
  ];
};

const normalizeLocation = (
  location: TransclusionLocation
): Readonly<{ path: readonly number[]; root?: string }> =>
  Array.isArray(location)
    ? { path: location }
    : (location as Readonly<{ path: readonly number[]; root?: string }>);

/**
 * Unwraps a single transclusion portal (in either the primary document or a
 * named root) into independent local copies of its body blocks in one undoable
 * transaction.
 */
export function detachTransclusionPortal(
  editor: Editor,
  location: TransclusionLocation,
  options?: DetachTransclusionPortalOptions
): boolean {
  if (!isTransclusionEditorMutable(editor, options?.canMutate)) return false;

  const cfg = resolveNodeConfig(options?.config);
  const paragraphType = options?.paragraphType ?? cfg.paragraphType;
  const { path, root } = normalizeLocation(location);

  if (path.length === 0) return false;

  const value = editor.read.value();
  const namedRootNodes =
    root !== undefined ? readRoot(value.roots, root) : undefined;
  const targetNode =
    root !== undefined
      ? namedRootNodes
        ? getNodeAtPath(namedRootNodes, path)
        : null
      : (editor.read.nodes.get(path)?.[0] ?? null);

  if (!targetNode || !ElementApi.isElement(targetNode)) return false;

  const id = readTransclusionIdFromNode(targetNode, cfg);

  if (id === null) return false;

  const rootKey = toTransclusionRootKey(id, cfg);
  const bodyNodes = readRoot(value.roots, rootKey);
  const rawBody: Descendant[] =
    bodyNodes && bodyNodes.length > 0
      ? cloneValue([...bodyNodes])
      : emptyParagraph(paragraphType);

  const finalBlocks: Descendant[] = options?.transformBody
    ? [...options.transformBody(rawBody)]
    : rawBody.map((node) => {
        if (isPlainObject(node) && 'id' in node) {
          const { id: _dropId, ...rest } = node;

          return rest;
        }

        return node;
      });

  const resolvedBlocks =
    finalBlocks.length > 0 ? finalBlocks : emptyParagraph(paragraphType);

  if (root !== undefined) {
    if (!namedRootNodes) return false;
    const replacedRoot = replaceNodeAtPathInTree(
      namedRootNodes,
      path,
      resolvedBlocks
    );

    if (!replacedRoot) return false;
    editor.update((tx) => {
      tx.roots.replace(root, replacedRoot as Value);
    });

    return true;
  }

  editor.update((tx) => {
    tx.nodes.remove({ at: [...path] });
    tx.nodes.insert(resolvedBlocks, { at: [...path] });
  });

  return true;
}

type PortalOccurrence = Readonly<{
  docUrl?: DocUrl;
  id: string;
  parsedDocUrl: ParsedDocUrl | null;
  path: readonly number[];
  role?: TransclusionRole;
  root?: string;
}>;

type BlockOccurrence = Readonly<{
  blockId: string;
  node: Element;
  path: readonly number[];
  root?: string;
}>;

const collectPortalOccurrencesInNodes = (
  nodes: readonly Descendant[],
  cfg: ResolvedNodeConfig,
  root: string | undefined,
  parentPath: readonly number[],
  out: PortalOccurrence[]
): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (!ElementApi.isElement(node)) continue;
    const path = [...parentPath, i];
    const record = node as Record<string, unknown>;
    const id = readTransclusionIdFromNode(record, cfg);

    if (id !== null) {
      const rawUrl =
        typeof record.docUrl === 'string' ? record.docUrl : undefined;
      const parsedDocUrl = rawUrl !== undefined ? parseDocUrl(rawUrl) : null;

      out.push({
        ...(parsedDocUrl !== null && rawUrl !== undefined
          ? { docUrl: formatDocUrl(parsedDocUrl) }
          : {}),
        id,
        parsedDocUrl,
        path,
        ...(isValidTransclusionRole(record.transclusionRole)
          ? { role: record.transclusionRole }
          : {}),
        ...(root !== undefined ? { root } : {}),
      });
    }

    if (Array.isArray(node.children) && node.children.length > 0) {
      collectPortalOccurrencesInNodes(node.children, cfg, root, path, out);
    }
  }
};

const collectDocPortals = (
  value: EditorDocumentValue,
  cfg: ResolvedNodeConfig
): PortalOccurrence[] => {
  const out: PortalOccurrence[] = [];

  collectPortalOccurrencesInNodes(value.children, cfg, undefined, [], out);
  if (value.roots) {
    for (const [rootKey, rootNodes] of Object.entries(value.roots)) {
      if (parseTransclusionRootKey(rootKey, cfg) !== null) continue;
      collectPortalOccurrencesInNodes(rootNodes, cfg, rootKey, [], out);
    }
  }

  return out;
};

const collectBlocksByIdInNodes = (
  nodes: readonly Descendant[],
  root: string | undefined,
  parentPath: readonly number[],
  out: Map<string, BlockOccurrence>
): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (!ElementApi.isElement(node)) continue;
    const path = [...parentPath, i];
    const blockId = (node as Record<string, unknown>).id;

    if (
      typeof blockId === 'string' &&
      blockId.length > 0 &&
      !out.has(blockId)
    ) {
      out.set(blockId, {
        blockId,
        node,
        path,
        ...(root !== undefined ? { root } : {}),
      });
    }

    if (Array.isArray(node.children) && node.children.length > 0) {
      collectBlocksByIdInNodes(node.children, root, path, out);
    }
  }
};

const collectDocBlocksById = (
  value: EditorDocumentValue,
  cfg: ResolvedNodeConfig
): Map<string, BlockOccurrence> => {
  const out = new Map<string, BlockOccurrence>();

  collectBlocksByIdInNodes(value.children, undefined, [], out);
  if (value.roots) {
    for (const [rootKey, rootNodes] of Object.entries(value.roots)) {
      if (parseTransclusionRootKey(rootKey, cfg) !== null) continue;
      collectBlocksByIdInNodes(rootNodes, rootKey, [], out);
    }
  }

  return out;
};

const sanitizeIdSegment = (raw: string): string =>
  raw.replaceAll(/[^A-Za-z0-9._-]/g, '-').replace(/^-+/, '') || 'ref';

const deriveTransclusionId = (
  sourceDocId: DocId,
  scope: TransclusionScope,
  blockId?: string
): string => {
  const raw =
    blockId !== undefined
      ? `${sanitizeIdSegment(sourceDocId)}--${sanitizeIdSegment(blockId)}`
      : `${sanitizeIdSegment(sourceDocId)}--${scope}`;

  return raw.slice(0, 128);
};

const comparePathsDesc = (
  a: readonly number[],
  b: readonly number[]
): number => {
  const len = Math.min(a.length, b.length);

  for (let i = 0; i < len; i += 1) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);

    if (diff !== 0) return diff;
  }

  return b.length - a.length;
};

const hasEmbedPath = (
  workspace: Workspace<EditorRuntimeCarrier>,
  fromId: DocId,
  targetId: DocId,
  cfg: ResolvedNodeConfig,
  maxDepth: number
): 'cycle' | 'exceeded' | 'ok' => {
  if (fromId === targetId) return 'cycle';

  // Fail-closed BFS combining workspace.graph embed edges + live hydrated portal docUrls.
  const visited = new Set<DocId>([fromId]);
  let frontier: DocId[] = [fromId];
  let depth = 0;
  let visitedEdges = 0;

  while (frontier.length > 0) {
    if (depth > maxDepth) return 'exceeded';
    const nextFrontier: DocId[] = [];

    for (const current of frontier) {
      const neighbors = new Set<DocId>();

      for (const edge of workspace.graph.outgoing(current, { kind: 'embed' })) {
        neighbors.add(edge.to);
      }

      const editor = workspace
        .doc(current)
        .editor() as unknown as Editor | null;

      if (editor) {
        for (const portal of collectDocPortals(editor.read.value(), cfg)) {
          if (portal.parsedDocUrl && portal.parsedDocUrl.id !== current) {
            neighbors.add(portal.parsedDocUrl.id);
          }
        }
      }

      for (const nextId of neighbors) {
        visitedEdges += 1;
        if (visitedEdges > DEFAULT_CYCLE_TRAVERSAL_BUDGET) {
          return 'exceeded';
        }
        if (nextId === targetId) return 'cycle';
        if (!visited.has(nextId)) {
          visited.add(nextId);
          nextFrontier.push(nextId);
        }
      }
    }

    frontier = nextFrontier;
    depth += 1;
  }

  return 'ok';
};

type CanonicalRecord = {
  content: Value;
  fingerprint: string;
  revision: number;
  sourceDocId?: DocId;
  sourceUrl?: DocUrl;
  status: 'ready' | 'unavailable';
};

/**
 * Creates a canonical live transclusion controller bound to a `Workspace`.
 *
 * Maintains authoritative shared-subtree revisions across hydrated documents,
 * reconciles LRU-rehydrated handles from canonical state, purges cached bodies
 * on grant invalidation/revocation, stamps replica writes with
 * `WORKSPACE_TRANSCLUSION_ORIGIN` + `history-skip`, respects read-only and
 * propose-only write authority, and exposes a stable `snapshot()`/`subscribe()`
 * store for React consumers.
 */
export function createWorkspaceTransclusion<
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  options?: WorkspaceTransclusionOptions<TEditor>
): WorkspaceTransclusionController {
  const cfg = resolveNodeConfig(options?.config);
  const maxCycleDepth = clampInt(
    options?.maxCycleDepth ?? 64,
    1,
    DEFAULT_CYCLE_TRAVERSAL_BUDGET
  );
  const rawCanMutate = options?.canMutate;
  const canMutateEditor = rawCanMutate
    ? (editor: Editor) => rawCanMutate(editor as unknown as TEditor)
    : undefined;
  const replicaPolicy = {
    origin: WORKSPACE_TRANSCLUSION_ORIGIN,
    tags: ['history-skip'] as const,
  };

  const canonical = new Map<string, CanonicalRecord>();
  const docRootFingerprints = new Map<string, string>();
  const docBlockFingerprints = new Map<string, string>();
  const handleUnsubscribers = new Map<DocId, () => void>();
  const handleLastStatus = new Map<DocId, string>();
  const listeners = new Set<() => void>();

  let disposed = false;
  let snapshotRevision = 0;
  let cachedSnapshot: WorkspaceTransclusionSnapshot = Object.freeze({
    entries: new Map(),
    revision: 0,
  });
  let cachedSnapshotKey = '';

  const getEditor = (docId: DocId): Editor | null =>
    workspace.doc(docId).editor() as unknown as Editor | null;

  const isMutable = (editor: Editor): boolean =>
    isTransclusionEditorMutable(editor, canMutateEditor);

  const notifyListeners = (): void => {
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      try {
        listener();
      } catch {
        // Isolate subscriber errors from peer listeners and sync passes.
      }
    }
  };

  const rebuildSnapshot = (forceNotify = false): void => {
    const hostsById = new Map<string, WorkspaceTransclusionHost[]>();
    const contentById = new Map<string, Value>();
    const sourceUrlById = new Map<string, DocUrl>();

    for (const summary of workspace.list()) {
      const editor = getEditor(summary.id);

      if (!editor) continue;
      const value = editor.read.value();
      const portals = collectDocPortals(value, cfg);
      const docPortalRole = new Map<string, TransclusionRole>();

      for (const portal of portals) {
        const isExternal =
          portal.parsedDocUrl !== null && portal.parsedDocUrl.id !== summary.id;
        const effectiveRole: TransclusionRole | undefined =
          portal.parsedDocUrl !== null
            ? isExternal
              ? 'embed'
              : 'source'
            : portal.role;

        if (effectiveRole === 'source') {
          docPortalRole.set(portal.id, 'source');
        } else if (!docPortalRole.has(portal.id) && effectiveRole) {
          docPortalRole.set(portal.id, effectiveRole);
        }
        if (portal.docUrl && isExternal && !sourceUrlById.has(portal.id)) {
          sourceUrlById.set(portal.id, portal.docUrl);
        }
      }

      const seenInDoc = new Set<string>();

      for (const [rootKey, rootValue] of Object.entries(value.roots ?? {})) {
        const id = parseTransclusionRootKey(rootKey, cfg);

        if (id === null) continue;
        seenInDoc.add(id);
        const hosts = hostsById.get(id) ?? [];

        hosts.push(
          Object.freeze({
            documentId: summary.id,
            ...(docPortalRole.get(id) === 'source' ? { isOriginal: true } : {}),
            title: summary.title || summary.id,
          })
        );
        hostsById.set(id, hosts);
        if (!contentById.has(id)) {
          contentById.set(id, rootValue);
        }
      }

      for (const portal of portals) {
        if (seenInDoc.has(portal.id)) continue;
        seenInDoc.add(portal.id);
        const hosts = hostsById.get(portal.id) ?? [];

        hosts.push(
          Object.freeze({
            documentId: summary.id,
            ...(docPortalRole.get(portal.id) === 'source'
              ? { isOriginal: true }
              : {}),
            title: summary.title || summary.id,
          })
        );
        hostsById.set(portal.id, hosts);
      }
    }

    const nextEntries = new Map<string, WorkspaceTransclusionEntry>();
    const allIds = new Set<string>([...hostsById.keys(), ...canonical.keys()]);
    const keyParts: string[] = [];

    for (const id of [...allIds].sort()) {
      const hosts = hostsById.get(id) ?? [];
      const rec = canonical.get(id);

      if (hosts.length === 0 && !rec) continue;
      if (hosts.length === 0 && rec && rec.status === 'ready') continue;

      const content = rec?.content ?? contentById.get(id);

      if (!content) continue;
      const rev = rec?.revision ?? 1;
      const status = rec?.status ?? 'ready';
      const sourceUrl = rec?.sourceUrl ?? sourceUrlById.get(id);
      const frozenHosts = mergeTransclusionHosts(hosts);

      nextEntries.set(
        id,
        Object.freeze({
          content,
          hosts: frozenHosts,
          id,
          revision: rev,
          ...(sourceUrl !== undefined ? { sourceUrl } : {}),
          status,
        })
      );
      keyParts.push(
        `${id}:${rev}:${status}:${sourceUrl ?? ''}:${frozenHosts
          .map((h) => `${h.documentId}:${h.isOriginal ? 1 : 0}:${h.title}`)
          .join(',')}`
      );
    }

    const nextKey = keyParts.join('|');

    if (nextKey === cachedSnapshotKey && !forceNotify) return;
    cachedSnapshotKey = nextKey;
    snapshotRevision += 1;
    cachedSnapshot = Object.freeze({
      entries: nextEntries,
      revision: snapshotRevision,
    });
    notifyListeners();
  };

  const clearDocTracking = (docId: DocId): void => {
    const rootPrefix = `${docId}::`;
    const blockPrefix = `${docId}#`;

    for (const key of [...docRootFingerprints.keys()]) {
      if (key.startsWith(rootPrefix)) docRootFingerprints.delete(key);
    }
    for (const key of [...docBlockFingerprints.keys()]) {
      if (key.startsWith(blockPrefix)) docBlockFingerprints.delete(key);
    }
  };

  const resolveCanonicalSourceUrl = (id: string): ParsedDocUrl | null => {
    const rec = canonical.get(id);

    if (rec?.sourceUrl) {
      return parseDocUrl(rec.sourceUrl);
    }
    for (const summary of workspace.list()) {
      const editor = getEditor(summary.id);

      if (!editor) continue;
      for (const portal of collectDocPortals(editor.read.value(), cfg)) {
        if (portal.id === id && portal.parsedDocUrl) {
          return portal.parsedDocUrl;
        }
      }
    }

    return null;
  };

  const recordCanonical = (
    id: string,
    content: readonly Descendant[],
    extra?: Readonly<{
      sourceDocId?: DocId;
      sourceUrl?: DocUrl;
      status?: 'ready' | 'unavailable';
    }>
  ): CanonicalRecord => {
    const cloned = cloneValue([...content]) as Value;
    const fp = canonicalJsonString(cloned);
    const existing = canonical.get(id);

    if (
      existing &&
      existing.fingerprint === fp &&
      (extra?.status === undefined || existing.status === extra.status)
    ) {
      if (extra?.sourceUrl && !existing.sourceUrl) {
        existing.sourceUrl = extra.sourceUrl;
      }
      if (extra?.sourceDocId && !existing.sourceDocId) {
        existing.sourceDocId = extra.sourceDocId;
      }

      return existing;
    }

    const next: CanonicalRecord = {
      content: cloned,
      fingerprint: fp,
      revision: (existing?.revision ?? 0) + 1,
      sourceDocId: extra?.sourceDocId ?? existing?.sourceDocId,
      sourceUrl: extra?.sourceUrl ?? existing?.sourceUrl,
      status: extra?.status ?? existing?.status ?? 'ready',
    };

    canonical.set(id, next);

    return next;
  };

  const writeRootToEditor = (
    docId: DocId,
    editor: Editor,
    rootKey: string,
    content: Value
  ): boolean => {
    if (!isMutable(editor)) return false;
    const currentRoot = readRoot(editor.read.value().roots, rootKey);

    if (currentRoot === undefined) return false;
    const targetFp = canonicalJsonString(content);

    if (canonicalJsonString(currentRoot) === targetFp) {
      docRootFingerprints.set(`${docId}::${rootKey}`, targetFp);

      return false;
    }
    const cloned = cloneValue(content);

    editor.update(replicaPolicy, (tx) => {
      tx.roots.replace(rootKey, cloned);
    });
    const postRoot = readRoot(editor.read.value().roots, rootKey);

    if (postRoot !== undefined) {
      docRootFingerprints.set(
        `${docId}::${rootKey}`,
        canonicalJsonString(postRoot)
      );
    }

    return true;
  };

  const writeBackToSourceBlock = (
    targetDocId: DocId,
    blockId: string,
    content: Value
  ): 'missing' | 'unchanged' | 'updated' => {
    const editor = getEditor(targetDocId);

    if (!editor) return 'unchanged';
    const blocks = collectDocBlocksById(editor.read.value(), cfg);
    const target = blocks.get(blockId);

    if (!target) return 'missing';
    if (content.length !== 1 || !ElementApi.isElement(content[0])) {
      return 'unchanged';
    }
    if (!isMutable(editor)) return 'unchanged';

    const incoming = {
      ...cloneValue(content[0]),
      id: blockId,
    } as Element;
    const incomingFp = canonicalJsonString(incoming);

    if (canonicalJsonString(target.node) === incomingFp) {
      docBlockFingerprints.set(`${targetDocId}#${blockId}`, incomingFp);

      return 'unchanged';
    }

    const { children: _incomingChildren, ...incomingProps } =
      incoming as Record<string, unknown>;

    if (target.root !== undefined) {
      const rootNodes = readRoot(editor.read.value().roots, target.root);

      if (!rootNodes) return 'missing';
      const replaced = replaceNodeAtPathInTree(rootNodes, target.path, [
        incoming,
      ]);

      if (!replaced) return 'unchanged';
      const rootKey = target.root;

      editor.update(replicaPolicy, (tx) => {
        tx.roots.replace(rootKey, replaced as Value);
      });
    } else {
      const atPath = [...target.path];

      editor.update(replicaPolicy, (tx) => {
        tx.nodes.set(incomingProps as Partial<Element>, { at: atPath });
        tx.nodes.replaceChildren(incoming.children, { at: atPath });
      });
    }

    const postBlocks = collectDocBlocksById(editor.read.value(), cfg);
    const postTarget = postBlocks.get(blockId);

    if (postTarget) {
      docBlockFingerprints.set(
        `${targetDocId}#${blockId}`,
        canonicalJsonString(postTarget.node)
      );
    }

    return 'updated';
  };

  const syncRoot = (
    sourceDocId: DocId,
    id: string,
    content: readonly Descendant[]
  ): readonly DocId[] => {
    if (disposed || !isValidTransclusionId(id)) return [];
    const rootKey = toTransclusionRootKey(id, cfg);
    const parsedSourceUrl = resolveCanonicalSourceUrl(id);

    // Block-scoped transclusions targeting a plain source block must remain a
    // single element; reject multi-block splits before mutating canonical or peers.
    if (parsedSourceUrl?.blockId !== undefined) {
      const sourceDocEditor = getEditor(parsedSourceUrl.id);
      const isPlainSourceBlock =
        sourceDocEditor !== null
          ? readRoot(sourceDocEditor.read.value().roots, rootKey) === undefined
          : parsedSourceUrl.blockId !== id;

      if (
        isPlainSourceBlock &&
        (content.length !== 1 || !ElementApi.isElement(content[0]))
      ) {
        const existingCanonical = canonical.get(id);
        const editingEditor = getEditor(sourceDocId);

        if (existingCanonical && editingEditor) {
          writeRootToEditor(
            sourceDocId,
            editingEditor,
            rootKey,
            existingCanonical.content
          );
        }

        return [];
      }
    }

    const rec = recordCanonical(id, content, {
      ...(parsedSourceUrl !== null
        ? {
            sourceDocId: parsedSourceUrl.id,
            sourceUrl: formatDocUrl(parsedSourceUrl),
          }
        : {}),
    });

    const updated: DocId[] = [];

    for (const summary of workspace.list()) {
      if (summary.id === sourceDocId) continue;
      const editor = getEditor(summary.id);

      if (!editor) continue;

      if (readRoot(editor.read.value().roots, rootKey) !== undefined) {
        if (writeRootToEditor(summary.id, editor, rootKey, rec.content)) {
          updated.push(summary.id);
        }
        continue;
      }

      if (
        parsedSourceUrl &&
        parsedSourceUrl.id === summary.id &&
        parsedSourceUrl.blockId
      ) {
        const res = writeBackToSourceBlock(
          summary.id,
          parsedSourceUrl.blockId,
          rec.content
        );

        if (res === 'updated') {
          updated.push(summary.id);
        } else if (res === 'missing') {
          rec.status = 'unavailable';
        }
      }
    }

    rebuildSnapshot();

    return updated;
  };

  const seedDoc = (docId: DocId, reconcileFromCanonical: boolean): void => {
    const editor = getEditor(docId);

    if (!editor) return;
    const value = editor.read.value();
    const portals = collectDocPortals(value, cfg);

    for (const portal of portals) {
      if (portal.docUrl) {
        const rec = canonical.get(portal.id);

        if (rec && !rec.sourceUrl) {
          rec.sourceUrl = portal.docUrl;
          rec.sourceDocId = portal.parsedDocUrl?.id;
        }
      }
    }

    for (const [rootKey, rootNodes] of Object.entries(value.roots ?? {})) {
      const id = parseTransclusionRootKey(rootKey, cfg);

      if (id === null) continue;
      const existing = canonical.get(id);

      if (reconcileFromCanonical && existing) {
        writeRootToEditor(docId, editor, rootKey, existing.content);
        const latestRoot =
          readRoot(editor.read.value().roots, rootKey) ?? rootNodes;

        docRootFingerprints.set(
          `${docId}::${rootKey}`,
          canonicalJsonString(latestRoot)
        );
      } else {
        const fp = canonicalJsonString(rootNodes);

        docRootFingerprints.set(`${docId}::${rootKey}`, fp);
        if (!existing) {
          const matchedPortal = portals.find((p) => p.id === id && p.docUrl);

          recordCanonical(id, rootNodes, {
            ...(matchedPortal?.docUrl
              ? {
                  sourceDocId: matchedPortal.parsedDocUrl?.id,
                  sourceUrl: matchedPortal.docUrl,
                }
              : {}),
          });
        }
      }
    }

    const blocks = collectDocBlocksById(editor.read.value(), cfg);

    for (const [blockId, occ] of blocks) {
      docBlockFingerprints.set(
        `${docId}#${blockId}`,
        canonicalJsonString(occ.node)
      );
    }
  };

  const syncDoc = (docId: DocId): void => {
    if (disposed) return;
    const editor = getEditor(docId);

    if (!editor) return;
    // Never leak unreviewed propose-mode edits into peer documents.
    if (!isMutable(editor)) {
      rebuildSnapshot();

      return;
    }

    const value = editor.read.value();
    const portals = collectDocPortals(value, cfg);

    for (const portal of portals) {
      if (portal.docUrl) {
        const rec = canonical.get(portal.id);

        if (rec && !rec.sourceUrl) {
          rec.sourceUrl = portal.docUrl;
          rec.sourceDocId = portal.parsedDocUrl?.id;
        }
      }
    }

    for (const [rootKey, rootNodes] of Object.entries(value.roots ?? {})) {
      const id = parseTransclusionRootKey(rootKey, cfg);

      if (id === null) continue;
      const fpKey = `${docId}::${rootKey}`;
      const fp = canonicalJsonString(rootNodes);

      if (docRootFingerprints.get(fpKey) === fp) continue;
      docRootFingerprints.set(fpKey, fp);
      syncRoot(docId, id, rootNodes);
    }

    const currentBlocks = collectDocBlocksById(value, cfg);
    const blockPrefix = `${docId}#`;

    // Detect deleted source blocks and mark dependent block-scoped transclusions unavailable.
    for (const trackedKey of [...docBlockFingerprints.keys()]) {
      if (!trackedKey.startsWith(blockPrefix)) continue;
      const blockId = trackedKey.slice(blockPrefix.length);

      if (currentBlocks.has(blockId)) continue;
      docBlockFingerprints.delete(trackedKey);

      for (const [, rec] of canonical) {
        const parsed = rec.sourceUrl ? parseDocUrl(rec.sourceUrl) : null;

        if (parsed && parsed.id === docId && parsed.blockId === blockId) {
          rec.status = 'unavailable';
        }
      }
    }

    // Forward-sync plain id-tagged source blocks into any embedded transclusion pointing at them.
    for (const [blockId, occ] of currentBlocks) {
      const blockFpKey = `${docId}#${blockId}`;
      const blockFp = canonicalJsonString(occ.node);

      if (docBlockFingerprints.get(blockFpKey) === blockFp) continue;
      docBlockFingerprints.set(blockFpKey, blockFp);

      const nextRoot = [cloneValue(occ.node)] as Value;

      for (const summary of workspace.list()) {
        if (summary.id === docId) continue;
        const targetEditor = getEditor(summary.id);

        if (!targetEditor) continue;
        const targetPortals = collectDocPortals(targetEditor.read.value(), cfg);

        for (const portal of targetPortals) {
          if (
            !portal.parsedDocUrl ||
            portal.parsedDocUrl.id !== docId ||
            portal.parsedDocUrl.blockId !== blockId
          ) {
            continue;
          }
          const rootKey = toTransclusionRootKey(portal.id, cfg);
          const rec = recordCanonical(portal.id, nextRoot, {
            sourceDocId: docId,
            sourceUrl: portal.docUrl,
            status: 'ready',
          });

          writeRootToEditor(summary.id, targetEditor, rootKey, rec.content);
        }
      }
    }

    rebuildSnapshot();
  };

  const trackHandle = (docId: DocId): void => {
    if (handleUnsubscribers.has(docId)) return;
    const handle = workspace.doc(docId);

    handleLastStatus.set(docId, handle.status());
    const unsub = handle.subscribe(() => {
      if (disposed) return;
      const prevStatus = handleLastStatus.get(docId);
      const nextStatus = handle.status();

      handleLastStatus.set(docId, nextStatus);

      if (prevStatus === 'ready' && nextStatus !== 'ready') {
        clearDocTracking(docId);
        rebuildSnapshot();
      } else if (prevStatus !== 'ready' && nextStatus === 'ready') {
        // Reconcile rehydrated doc from canonical state BEFORE seeding fingerprints.
        seedDoc(docId, true);
        rebuildSnapshot();
      }
    });

    handleUnsubscribers.set(docId, unsub);
  };

  const untrackHandle = (docId: DocId): void => {
    const unsub = handleUnsubscribers.get(docId);

    if (unsub) {
      unsub();
      handleUnsubscribers.delete(docId);
    }
    handleLastStatus.delete(docId);
    clearDocTracking(docId);
  };

  const purgeDocCanonicalCache = (docId: DocId): void => {
    clearDocTracking(docId);
    for (const [id, rec] of [...canonical.entries()]) {
      if (rec.sourceDocId === docId) {
        canonical.delete(id);
      }
    }
  };

  // Seed initial hydrated documents and attach handle lifecycle listeners.
  for (const summary of workspace.list()) {
    trackHandle(summary.id);
    if (getEditor(summary.id)) {
      seedDoc(summary.id, false);
    }
  }
  rebuildSnapshot(false);

  const handleDeltaEntry = (
    entry: WorkspaceDocDelta,
    isSelfOrigin: boolean
  ): void => {
    if (entry.kind === 'clear') {
      canonical.clear();
      docRootFingerprints.clear();
      docBlockFingerprints.clear();
      for (const id of [...handleUnsubscribers.keys()]) {
        untrackHandle(id);
      }
      rebuildSnapshot(true);

      return;
    }

    if (entry.kind === 'invalidate-content') {
      purgeDocCanonicalCache(entry.docId);
      rebuildSnapshot(true);

      return;
    }

    if (entry.kind === 'remove') {
      untrackHandle(entry.docId);
      if (entry.reason === 'revoked') {
        purgeDocCanonicalCache(entry.docId);
      } else {
        for (const [, rec] of canonical) {
          if (rec.sourceDocId === entry.docId) {
            rec.status = 'unavailable';
          }
        }
      }
      rebuildSnapshot(true);

      return;
    }

    // kind === 'upsert'
    trackHandle(entry.docId);
    if (isSelfOrigin) {
      rebuildSnapshot();

      return;
    }
    if (entry.bodyChanged) {
      syncDoc(entry.docId);
    } else if (entry.summaryChanged) {
      rebuildSnapshot();
    }
  };

  const unsubDeltas = workspace.subscribeDeltas((delta) => {
    if (disposed) return;
    const isSelfOrigin = delta.origin === WORKSPACE_TRANSCLUSION_ORIGIN;

    for (const entry of delta.entries) {
      handleDeltaEntry(entry, isSelfOrigin);
    }
  });

  const unsubCommit = workspace.subscribe((commit) => {
    if (disposed) return;
    for (const id of [...commit.added, ...commit.changed, ...commit.updated]) {
      trackHandle(id);
    }
    for (const id of [...commit.removed, ...commit.revoked]) {
      untrackHandle(id);
    }
    rebuildSnapshot();
  });

  const attach = (
    input: AttachWorkspaceTransclusionInput
  ): AttachWorkspaceTransclusionResult => {
    if (disposed) {
      return { ok: false, reason: 'target-unavailable' };
    }
    if (input.targetDocId === input.sourceDocId) {
      return { ok: false, reason: 'cycle' };
    }

    const cycleBudget = clampInt(
      input.maxDepth ?? maxCycleDepth,
      1,
      DEFAULT_CYCLE_TRAVERSAL_BUDGET
    );
    const cycleCheck = hasEmbedPath(
      workspace as unknown as Workspace<EditorRuntimeCarrier>,
      input.sourceDocId,
      input.targetDocId,
      cfg,
      cycleBudget
    );

    if (cycleCheck === 'cycle') {
      return { ok: false, reason: 'cycle' };
    }
    if (cycleCheck === 'exceeded') {
      return { ok: false, reason: 'max-depth-exceeded' };
    }
    if (
      workspace.graph.wouldCreateCycle(input.targetDocId, input.sourceDocId, {
        kind: 'embed',
        maxDepth: cycleBudget,
      })
    ) {
      return { ok: false, reason: 'cycle' };
    }

    const sourceHandle = workspace.doc(input.sourceDocId);
    const targetHandle = workspace.doc(input.targetDocId);
    const sourceEditor = sourceHandle.editor() as unknown as Editor | null;
    const targetEditor = targetHandle.editor() as unknown as Editor | null;

    if (!sourceEditor) return { ok: false, reason: 'source-unavailable' };
    if (!targetEditor || !isMutable(targetEditor)) {
      return { ok: false, reason: 'target-unavailable' };
    }

    const scope: TransclusionScope = input.scope ?? 'block';
    const derivedId =
      input.id ?? deriveTransclusionId(input.sourceDocId, scope, input.blockId);

    if (!isValidTransclusionId(derivedId)) {
      return { ok: false, reason: 'invalid-id' };
    }

    const docUrl = formatDocUrl(
      input.blockId !== undefined
        ? { blockId: input.blockId, id: input.sourceDocId }
        : { id: input.sourceDocId }
    );

    // Prevent binding one shared ID to two unrelated source URLs.
    const existingCanonical = canonical.get(derivedId);

    if (
      existingCanonical?.sourceUrl &&
      existingCanonical.sourceUrl !== docUrl
    ) {
      return { ok: false, reason: 'source-conflict' };
    }

    const sourceValue = sourceEditor.read.value();
    const rootKey = toTransclusionRootKey(derivedId, cfg);
    const existingSourceRoot = readRoot(sourceValue.roots, rootKey);
    let content: Value;

    if (existingSourceRoot) {
      content = cloneValue(existingSourceRoot);
    } else if (input.blockId !== undefined) {
      const blocks = collectDocBlocksById(sourceValue, cfg);
      const found = blocks.get(input.blockId);

      if (!found) return { ok: false, reason: 'source-block-not-found' };
      content = [cloneValue(found.node)] as Value;
    } else {
      const nonPortalBlocks = sourceValue.children.filter(
        (node) => !ElementApi.isElement(node) || node.type !== cfg.elementType
      );

      content =
        nonPortalBlocks.length > 0
          ? cloneValue(nonPortalBlocks)
          : emptyParagraph(cfg.paragraphType);
    }

    const sourceTitle = sourceHandle.summary()?.title ?? input.sourceDocId;

    recordCanonical(derivedId, content, {
      sourceDocId: input.sourceDocId,
      sourceUrl: docUrl,
      status: 'ready',
    });

    const attached = attachTransclusionPortal(targetEditor, {
      ...(input.at ? { at: input.at } : {}),
      canMutate: canMutateEditor,
      config: cfg,
      content,
      docUrl,
      id: derivedId,
      sourceTitle,
      transclusionRole: 'embed',
      transclusionScope: scope,
    });

    if (!attached) return { ok: false, reason: 'target-unavailable' };

    trackHandle(input.sourceDocId);
    trackHandle(input.targetDocId);
    seedDoc(input.targetDocId, false);
    rebuildSnapshot();

    return { docUrl, id: derivedId, ok: true };
  };

  const getHosts = (id: string): readonly WorkspaceTransclusionHost[] =>
    cachedSnapshot.entries.get(id)?.hosts ?? [];

  const detachAll = (id: string): void => {
    if (disposed || !isValidTransclusionId(id)) return;

    for (const summary of workspace.list()) {
      const editor = getEditor(summary.id);

      if (!editor || !isMutable(editor)) continue;
      const portals = collectDocPortals(editor.read.value(), cfg)
        .filter((portal) => portal.id === id)
        .sort((a, b) => {
          if ((a.root ?? '') !== (b.root ?? '')) {
            return (a.root ?? '').localeCompare(b.root ?? '');
          }

          return comparePathsDesc(a.path, b.path);
        });

      for (const portal of portals) {
        detachTransclusionPortal(
          editor,
          portal.root !== undefined
            ? { path: portal.path, root: portal.root }
            : portal.path,
          {
            canMutate: canMutateEditor,
            config: cfg,
            transformBody: options?.transformDetachedBody,
          }
        );
      }
    }

    canonical.delete(id);
    rebuildSnapshot(true);
  };

  const subscribe = (listener: () => void): (() => void) => {
    if (disposed) return () => {};
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unsubDeltas();
    unsubCommit();
    for (const unsub of handleUnsubscribers.values()) {
      unsub();
    }
    handleUnsubscribers.clear();
    handleLastStatus.clear();
    listeners.clear();
  };

  return Object.freeze({
    attach,
    detachAll,
    dispose,
    entries: () => cachedSnapshot.entries,
    getHosts,
    snapshot: () => cachedSnapshot,
    subscribe,
    syncDoc,
    syncRoot,
  });
}
