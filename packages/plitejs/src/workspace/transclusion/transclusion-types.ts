import { cloneJson } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type {
  Editor,
  EditorDocumentValue,
  PersistedDocument,
  Value,
} from '../../interfaces/editor';
import type { Element } from '../../interfaces/element';
import type { Descendant } from '../../interfaces/node';
import type { DocId, DocUrl } from '../types';

/** Default element type name for shared-subtree transclusion portals. */
export const DEFAULT_TRANSCLUSION_ELEMENT_TYPE = 'synced_block' as const;
/** Default prefix for named roots backing shared-subtree transclusions. */
export const DEFAULT_TRANSCLUSION_ROOT_PREFIX = 'synced:' as const;
/** Default `childRoots` slot name pointing to a transclusion portal's shared body root. */
const DEFAULT_TRANSCLUSION_ROOT_SLOT = 'body' as const;
/** Default paragraph element type used when creating fallback blocks for transclusions. */
const DEFAULT_TRANSCLUSION_PARAGRAPH_TYPE = 'paragraph' as const;

export const DEFAULT_CYCLE_TRAVERSAL_BUDGET = 1024;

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
  skipHistory?: boolean;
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
  destroy: () => void;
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

export type ResolvedNodeConfig = Readonly<{
  elementType: string;
  paragraphType: string;
  rootPrefix: string;
  rootSlot: string;
}>;

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TRANSCLUSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const resolveNodeConfig = (
  config?: TransclusionNodeConfig
): ResolvedNodeConfig => ({
  elementType: config?.elementType ?? DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
  paragraphType: config?.paragraphType ?? DEFAULT_TRANSCLUSION_PARAGRAPH_TYPE,
  rootPrefix: config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX,
  rootSlot: config?.rootSlot ?? DEFAULT_TRANSCLUSION_ROOT_SLOT,
});

export const isPlainObject = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const clampInt = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;

  return Math.max(min, Math.min(max, Math.floor(value)));
};

export const cloneValue = <T>(value: T): T => cloneJson(value);

export const readRoot = <T>(
  roots: Readonly<Record<string, T>> | undefined,
  key: string
): T | undefined =>
  roots && Object.hasOwn(roots, key) ? roots[key] : undefined;

export const emptyParagraph = (paragraphType: string): Element[] => [
  { children: [{ text: '' }], type: paragraphType },
];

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

export const readTransclusionIdFromNode = (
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
