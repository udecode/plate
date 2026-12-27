import type {
  Descendant,
  DocumentValue,
  Editor,
  ElementNode,
} from '../../core';
import type { DocUrl } from '../documents';
import type { DocId } from '../types';

/** Default element `type` string identifying transclusion portal nodes. */
export const DEFAULT_TRANSCLUSION_ELEMENT_TYPE = 'synced_block' as const;

/** Default document root key prefix used to store transclusion body roots. */
export const DEFAULT_TRANSCLUSION_ROOT_PREFIX = 'synced:' as const;

/** Role indicating whether a transclusion portal is the original source or an embed. */
export type TransclusionRole = 'embed' | 'source';

/** Granularity scope of a transcluded target (`block`, `section`, or `document`). */
export type TransclusionScope = 'block' | 'document' | 'section';

/** Prefixed document root key storing the body nodes of a transclusion. */
export type TransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
> = `${TPrefix}${string}`;

/** Overrides for transclusion element type, root prefix, root slot, and fallback paragraph type. */
export interface TransclusionNodeConfig {
  readonly elementType?: string;
  readonly paragraphType?: string;
  readonly rootPrefix?: string;
  readonly rootSlot?: string;
}

/** Minimal structural document shape accepted by transclusion inspection helpers. */
export interface TransclusionDocumentLike {
  readonly children: readonly unknown[];
  readonly roots?: Readonly<Record<string, readonly unknown[]>>;
}

/** Persisted document envelope wrapping an optional document value and schema. */
export interface TransclusionPersistedDocumentLike {
  readonly document?: DocumentValue | TransclusionDocumentLike;
  readonly schema?: unknown;
}

/** Document, persisted wrapper, or node array accepted by transclusion utilities. */
export type TransclusionDocumentInput =
  | DocumentValue
  | TransclusionDocumentLike
  | TransclusionPersistedDocumentLike
  | readonly unknown[]
  | null
  | undefined;

/** Path or rooted location addressing a transclusion portal node in a document. */
export type TransclusionLocation =
  | readonly number[]
  | Readonly<{ path: readonly number[]; root?: string }>;

/** Limits controlling maximum depth and component count during transclusion graph validation. */
export interface TransclusionGraphValidationOptions {
  readonly maxComponents?: number;
  readonly maxDepth?: number;
}

/** Result of validating a transclusion dependency graph for cycles and depth limits. */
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

/** Options customizing recursion limits, fallback text, and rendering when flattening transclusions. */
export interface FlattenTransclusionsOptions {
  readonly config?: TransclusionNodeConfig;
  readonly cycleText?: (id: string) => string;
  readonly depthExceededText?: (id: string) => string;
  readonly maxDepth?: number;
  readonly maxTotalNodes?: number;
  readonly paragraphType?: string;
  readonly renderNode?: (
    node: Readonly<Record<string, unknown>>
  ) => ReadonlyArray<Record<string, unknown>> | null;
  readonly unavailableText?: string;
}

/** Output of `flattenTransclusions` with expanded nodes and cycle or limit diagnostics. */
export interface FlattenTransclusionsResult {
  readonly children: ReadonlyArray<Record<string, unknown>>;
  readonly cyclesDetected: readonly string[];
  readonly depthExceeded: readonly string[];
  readonly expandedCount: number;
  readonly nodeLimitReached: boolean;
  readonly roots?: Readonly<Record<string, readonly unknown[]>>;
  readonly unavailableIds: readonly string[];
}

/** Options supplying custom config or fallback root lookup when unwrapping transclusion slices. */
export interface UnwrapTransclusionsSliceOptions {
  readonly config?: TransclusionNodeConfig;
  readonly fallbackRoot?: (
    rootKey: string
  ) => readonly Descendant[] | undefined;
  readonly paragraphType?: string;
}

/** Input parameters for inserting a transclusion portal and root into an editor. */
export interface AttachTransclusionPortalInput {
  readonly at?: readonly number[];
  readonly canMutate?: (editor: Editor) => boolean;
  readonly config?: TransclusionNodeConfig;
  readonly content?: readonly Descendant[];
  readonly docUrl?: string;
  readonly id: string;
  readonly sourceTitle?: string;
  readonly transclusionRole?: TransclusionRole;
  readonly transclusionScope?: TransclusionScope;
}

/** Options controlling mutability checks, history skipping, and body transforms on detach. */
export interface DetachTransclusionPortalOptions {
  readonly canMutate?: (editor: Editor) => boolean;
  readonly config?: TransclusionNodeConfig;
  readonly paragraphType?: string;
  readonly skipHistory?: boolean;
  readonly transformBody?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
}

/** Input specifying source and target documents when attaching a workspace transclusion. */
export interface AttachWorkspaceTransclusionInput {
  readonly at?: readonly number[];
  readonly blockId?: string;
  readonly id?: string;
  readonly maxDepth?: number;
  readonly scope?: TransclusionScope;
  readonly sourceDocId: DocId;
  readonly targetDocId: DocId;
}

/** Outcome returned after attaching a workspace transclusion or refusing on validation failure. */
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

/** Host document metadata listing where a transclusion portal is mounted. */
export interface WorkspaceTransclusionHost<TDocId extends string = DocId> {
  readonly documentId: TDocId;
  readonly isOriginal?: boolean;
  readonly title: string;
}

/** Parsed metadata extracted from a transclusion portal element node. */
export interface TransclusionPortalInfo {
  readonly docUrl?: DocUrl;
  readonly id: string;
  readonly originDocId?: DocId;
  readonly role?: TransclusionRole;
  readonly scope?: TransclusionScope;
  readonly sourceTitle?: string;
}

/** Active and origin host overrides merged into a transclusion host list. */
export interface MergeTransclusionHostsOptions<TDocId extends string = DocId> {
  readonly active?: Readonly<{
    documentId: TDocId;
    isOriginal?: boolean;
    title?: string;
  }>;
  readonly origin?: Readonly<{
    documentId: TDocId;
    title?: string;
  }>;
}

/** Source document ID and title stamped onto copied transclusion portal slices. */
export interface TransclusionSliceOrigin {
  readonly documentId?: string;
  readonly title?: string;
}

/** Options normalizing pasted transclusion portal roles relative to the target document. */
export interface NormalizeTransclusionPasteSliceOptions {
  readonly activeDocId?: string;
  readonly config?: TransclusionNodeConfig;
  readonly missingIds?: ReadonlySet<string>;
}

/** Live workspace transclusion entry tracking content, hosts, revision, and readiness. */
export interface WorkspaceTransclusionEntry {
  readonly content: readonly ElementNode[];
  readonly hosts: readonly WorkspaceTransclusionHost[];
  readonly id: string;
  readonly revision: number;
  readonly sourceUrl?: DocUrl;
  readonly status: 'ready' | 'unavailable';
}

/** Immutable snapshot of all tracked transclusion entries and current revision. */
export interface WorkspaceTransclusionSnapshot {
  readonly entries: ReadonlyMap<string, WorkspaceTransclusionEntry>;
  readonly revision: number;
}

/** Configuration options for creating a `WorkspaceTransclusionController`. */
export interface WorkspaceTransclusionOptions<TEditor = Editor> {
  readonly canMutate?: (editor: TEditor) => boolean;
  readonly config?: TransclusionNodeConfig;
  readonly maxCycleDepth?: number;
  readonly transformDetachedBody?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
}

/** Controller synchronizing live transclusion roots and portals across workspace documents. */
export interface WorkspaceTransclusionController {
  readonly attach: (
    input: AttachWorkspaceTransclusionInput
  ) => AttachWorkspaceTransclusionResult;
  readonly destroy: () => void;
  readonly detachAll: (id: string) => void;
  readonly entries: () => ReadonlyMap<string, WorkspaceTransclusionEntry>;
  readonly getHosts: (id: string) => readonly WorkspaceTransclusionHost[];
  readonly snapshot: () => WorkspaceTransclusionSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly syncDoc: (docId: DocId) => void;
  readonly syncRoot: (
    sourceDocId: DocId,
    id: string,
    content: readonly Descendant[]
  ) => readonly DocId[];
}
