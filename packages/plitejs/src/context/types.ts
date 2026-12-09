import type { DocumentChange } from '../core/change/document-change';
import type {
  MutationBudget,
  MutationBudgetResult,
} from '../core/mutation-budget';
import type {
  RelocateTextQuoteOptions,
  TextQuoteAnchor,
  TextQuoteNodesSchema,
} from '../core/text-quote-anchor';
import type {
  AnyEditor,
  Descendant,
  EditorDocumentValue,
  Element,
  NamedRootKey,
  Range,
} from '../interfaces';
import type { EditorIndex } from '../interfaces/index-engine';
import type { EditorJsonValue } from '../interfaces/json';
import type { EditorLens } from '../interfaces/lens';

/** Validation error thrown for invalid context chunking, packing, or patch options. */
export class ContextValidationError extends Error {
  override readonly name = 'ContextValidationError';
}

/** Pluggable deterministic token (or byte/cost) estimator over chunk text. */
export type TokenEstimator = (text: string) => number;

/**
 * Zero-indexed half-open `[startBlockIndex, endBlockIndex)` block location
 * compatible with Anthropic Citations `content_block_location`.
 */
export type ContentBlockLocation = Readonly<{
  /** Optional 0-based document index when multiple documents are packed together. */
  documentIndex?: number;
  /** Exclusive 0-based end index (`endBlockIndex > startBlockIndex`). */
  endBlockIndex: number;
  /** Inclusive 0-based start index. */
  startBlockIndex: number;
}>;

/** Single enclosing heading or container entry in a chunk's `ancestorBreadcrumb`. */
export type AncestorBreadcrumbItem = Readonly<{
  blockId?: string;
  depth: number;
  kind: 'container' | 'heading';
  label: string;
  type: string;
}>;

/** Structural AST chunk produced by the `cAST` split-then-merge chunker. */
export type DocumentChunk = Readonly<{
  /** Enclosing heading and structural container path making this chunk self-contained. */
  ancestorBreadcrumb: readonly AncestorBreadcrumbItem[];
  /** Native `#22` W3C `TextQuoteAnchor` spanning the chunk's text/void stream, or `null` when uncitable. */
  anchor: TextQuoteAnchor | null;
  /** Stable block IDs covered by this chunk in document order. */
  blockIds: readonly string[];
  /** True when this chunk carries a live `#22` anchor or stable block range suitable for citation mapping. */
  citable: boolean;
  /** Unique deterministic chunk identifier (`chk:<hashPrefix>:<ordinal>`). */
  chunkId: string;
  /** Zero-indexed half-open block location within the chunk snapshot. */
  contentBlockLocation: ContentBlockLocation;
  /** Canonical SHA-256 hex digest of this chunk's nodes and breadcrumb. */
  contentHash: string;
  /** Exclusive top-level child index in `root`. */
  endChildIndex: number;
  /** Structural AST nodes belonging to this chunk. */
  nodes: readonly Descendant[];
  /** Named root key (omitted for main root). */
  root?: NamedRootKey;
  /** Inclusive top-level child index in `root`. */
  startChildIndex: number;
  /** Extracted or custom-rendered text for this chunk. */
  text: string;
  /** Estimated token (or unit) count for this chunk. */
  tokens: number;
}>;

/** Snapshot returned by `defineChunkIndex` and `chunkNodes`. */
export type DocumentChunkSnapshot = Readonly<{
  chunks: readonly DocumentChunk[];
  /** Canonical SHA-256 digest of the root children (records/meta excluded). */
  rootHash: string;
  totalTokens: number;
}>;

/** Context supplied to custom `renderBlock` callbacks during chunking. */
export type ChunkBlockRenderContext = Readonly<{
  ancestorBreadcrumb: readonly AncestorBreadcrumbItem[];
  childIndex: number;
  maxDepth: number;
}>;

/** Options controlling `defineChunkIndex` and `chunkNodes`. */
export type ChunkOptions = Readonly<{
  /** UTF-16 prefix/suffix context characters for `#22` anchors (`0` disables anchor capture; default `32`). */
  anchorContextLength?: number;
  /** Pluggable token estimator (default `defaultTokenEstimator`). */
  estimateTokens?: TokenEstimator;
  /** Optional heading-level classifier (`1..6`, or `null` for non-headings). */
  getHeadingLevel?: (element: Element) => number | null;
  /** Optional container label classifier for nested structural elements. */
  getNodeLabel?: (element: Element) => string | null;
  /** Include breadcrumb header tokens when budgeting `maxChunkTokens` (default `true`). */
  includeBreadcrumbTokens?: boolean;
  /** Maximum tokens per merged chunk (integer >= 1; default `512`). */
  maxChunkTokens?: number;
  /** Maximum AST nesting depth before failing with `ContextValidationError` (default `64`). */
  maxDepth?: number;
  /** Optional custom block-to-text renderer (for example Markdown or XML formatting). */
  renderBlock?: (node: Descendant, context: ChunkBlockRenderContext) => string;
  /** Named root key (defaults to main root). */
  root?: NamedRootKey;
}>;

/** Options for detached `chunkNodes` calls. */
export type ChunkNodesOptions = ChunkOptions &
  Readonly<{
    schema?: TextQuoteNodesSchema;
  }>;

/** Result of relocating a `DocumentChunk` or `PackedContextItem` back onto live AST nodes. */
export type ChunkRelocation =
  | Readonly<{
      blockIds: readonly string[];
      range: Range | null;
      status: 'exact';
    }>
  | Readonly<{
      blockIds: readonly string[];
      distance: number;
      range: Range;
      status: 'fuzzy';
    }>
  | Readonly<{ status: 'orphaned' }>;

/** Single packed context item emitted by `packDocumentContext` or `packWorkspaceContext`. */
export type PackedContextItem = Readonly<{
  ancestorBreadcrumb: readonly AncestorBreadcrumbItem[];
  anchor: TextQuoteAnchor | null;
  blockIds: readonly string[];
  chunkId: string;
  citable: boolean;
  /** Emitted `content_block_location` scoped by `documentIndex` (Anthropic Citations contract). */
  contentBlockLocation: ContentBlockLocation;
  contentHash: string;
  detail: 'full' | 'outline';
  docId?: string;
  docTitle?: string;
  nodes?: readonly Descendant[];
  root?: NamedRootKey;
  score: number;
  text: string;
  tokens: number;
}>;

/** Packed token-budgeted context returned by `packDocumentContext` and `packWorkspaceContext`. */
export type PackedContext = Readonly<{
  droppedIds: readonly string[];
  items: readonly PackedContextItem[];
  maxTokens: number;
  totalTokens: number;
  truncated: boolean;
}>;

/** Options for single-document `packDocumentContext`. */
export type PackDocumentContextOptions = ChunkNodesOptions &
  Readonly<{
    /** Optional caller-owned `#2` chunk index (`defineChunkIndex`) to reuse on live editors. */
    chunkIndex?: EditorIndex<DocumentChunkSnapshot>;
    /** Optional document ID stamped onto emitted items. */
    docId?: string;
    /** Optional document title stamped onto emitted items. */
    docTitle?: string;
    /** Focus block IDs boosted during ranking. */
    focusBlockIds?: readonly string[];
    /** Optional `#4` lens confining reads when target is a live `Editor`. */
    lens?: EditorLens;
    /** Strict upper bound on `totalTokens` (integer >= 0). */
    maxTokens: number;
    /**
     * Optional non-additive whole-sequence measurer (e.g. post-escape XML wrapper).
     * When provided, packing falls back to an exact linear prefix check.
     */
    measureRendered?: (items: readonly PackedContextItem[]) => number;
    /** Fill remaining budget after full chunks with compact outline entries (default `false`). */
    outlineFallback?: boolean;
    /** Optional per-block relevance boosts (for example `#33` search scores). */
    scoreBoosts?: Readonly<Record<string, number>>;
  }>;

/** Target selector for a `StructuralPatchOp`. */
export type StructuralPatchTarget =
  | Readonly<{ blockId: string; kind: 'block'; root?: NamedRootKey }>
  | Readonly<{
      allowFuzzy?: boolean;
      anchor: TextQuoteAnchor;
      kind: 'anchor';
      maxErrorRatio?: number;
    }>;

/** Model-agnostic AST structural patch operation. */
export type StructuralPatchOp =
  | Readonly<{
      /** Required by default on block targets; canonical SHA-256 matching `hashBlock(node)`. */
      expectedHash?: string;
      nodes: readonly Descendant[];
      op: 'replace_block';
      target: StructuralPatchTarget;
    }>
  | Readonly<{
      expectedHash?: string;
      nodes: readonly Descendant[];
      op: 'insert_after' | 'insert_before';
      target: StructuralPatchTarget;
    }>
  | Readonly<{
      expectedHash?: string;
      op: 'delete_block';
      target: StructuralPatchTarget;
    }>
  | Readonly<{
      /** Expected hash of the targeted block (or map of `blockId -> hash` for multi-block anchors). */
      expectedBlockHashes?: Readonly<Record<string, string>>;
      expectedHash?: string;
      newText: string;
      occurrence?: number;
      oldText: string;
      op: 'replace_text';
      target: StructuralPatchTarget;
    }>
  | Readonly<{
      expectedHash?: string;
      op: 'set_props';
      props: Readonly<Record<string, EditorJsonValue | undefined>>;
      target: StructuralPatchTarget;
    }>;

/** Transactional structural patch set with optimistic CAS and optional `#37` budget. */
export type StructuralPatchSet = Readonly<{
  /** Allow ops targeting a `block` without `expectedHash` (default `false`; CAS is required by default). */
  allowUncheckedHash?: boolean;
  /** Optional payload-supplied `#37` budget (can only tighten caller policy `options.budget`). */
  budget?: MutationBudget;
  /** Optional optimistic CAS over the target view's root children (`hashRootChildren`). */
  expectedRootHash?: string;
  /** Ordered operations applied atomically inside one transaction. */
  ops: readonly StructuralPatchOp[];
  /** Target root for `expectedRootHash` (defaults to main root). */
  root?: NamedRootKey;
}>;

/** Discriminated refusal/conflict codes emitted by `applyStructuralPatch`. */
export type StructuralPatchConflictCode =
  | 'anchor-orphaned'
  | 'budget-exceeded'
  | 'hash-mismatch'
  | 'invalid-patch'
  | 'lens-blocked'
  | 'root-hash-mismatch'
  | 'schema-violation'
  | 'target-not-found'
  | 'text-ambiguous'
  | 'text-not-found';

/** Structured conflict reported when a patch op or budget fails validation. */
export type StructuralPatchConflict = Readonly<{
  actual?: string;
  blockId?: string;
  code: StructuralPatchConflictCode;
  docId?: string;
  expected?: string;
  message: string;
  opIndex: number;
}>;

/** Options for unified `applyStructuralPatch`. */
export type StructuralPatchOptions = Readonly<{
  /** Optional commit author attribution (`#14`). */
  author?: string;
  /** Optional `#24` authored review delivery policy (for example `{ authorId, intent: 'propose' }`). */
  authored?: Readonly<{
    authorId?: string;
    intent: 'edit' | 'propose';
  }>;
  /** Trusted caller `#37` mutation budget policy (tightened with `patchSet.budget`). */
  budget?: MutationBudget;
  /** When `true`, executes in a `#3` COW branch with full `#4` lens admission and zero live mutations. */
  dryRun?: boolean;
  /** Optional `#4` lens confining reads, CAS checks, and write admission. */
  lens?: EditorLens;
  /** Optional commit origin tag (`#14`). */
  origin?: string;
}>;

/** Result returned by `applyStructuralPatch` (for both `dryRun: true` and live apply). */
export type StructuralPatchResult = Readonly<{
  affectedAnchors: readonly TextQuoteAnchor[];
  affectedBlockIds: readonly string[];
  afterRootHash?: string;
  applied: boolean;
  beforeRootHash: string;
  budget?: MutationBudgetResult;
  change?: DocumentChange;
  conflicts: readonly StructuralPatchConflict[];
  ok: boolean;
  /** Projected view document after patch application (zero hidden canonical content). */
  previewDocument?: EditorDocumentValue;
}>;

/** Lifecycle state of a `#10` `SpeculativeLane`-backed `StructuralPatchSession`. */
export type StructuralPatchSessionStatus =
  | 'committed'
  | 'disposed'
  | 'idle'
  | 'invalid'
  | 'staged'
  | 'stale';

/** Immutable snapshot emitted by `StructuralPatchSession`. */
export type StructuralPatchSessionSnapshot = Readonly<{
  lastResult: StructuralPatchResult | null;
  patchSet: StructuralPatchSet | null;
  status: StructuralPatchSessionStatus;
}>;

/** Options configuring `createStructuralPatchSession`. */
export type StructuralPatchSessionOptions = Readonly<{
  budget?: MutationBudget;
  lens?: EditorLens;
  owner?: string;
}>;

/** Interactive `#10` `SpeculativeLane`-backed preview/staging session over one editor or lens view. */
export type StructuralPatchSession = Readonly<{
  commit: (
    options?: Omit<StructuralPatchOptions, 'dryRun' | 'lens'>
  ) => StructuralPatchResult;
  dispose: () => void;
  snapshot: () => StructuralPatchSessionSnapshot;
  stage: (patchSet: StructuralPatchSet) => StructuralPatchSessionSnapshot;
  subscribe: (
    listener: (snapshot: StructuralPatchSessionSnapshot) => void
  ) => () => void;
}>;

/** Target accepted by `relocateChunk` and `packDocumentContext`. */
export type ContextReadTarget = AnyEditor | readonly Descendant[];

export type { RelocateTextQuoteOptions, TextQuoteAnchor, TextQuoteNodesSchema };
