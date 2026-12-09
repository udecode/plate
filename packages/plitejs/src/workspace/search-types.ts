import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import {
  type Editor,
  type EditorLens,
  type NamedRootKey,
  type NodeKey,
  type NodeTextRangeView,
  type Path,
  PathApi,
  type Range,
  type RootKey,
} from '../index';
import {
  type CompiledSearchQuery,
  compileSearchQuery,
  type NodePattern,
  type NodePatternMatch,
  type SearchMatch,
  type SearchOptions,
} from '../search/internal-bridge';
import type {
  DocumentBlockBatch,
  DocumentBlockQuery,
  DocumentSkeletonBlock,
} from '../sync/wire/skeleton';
import type { CreateMultiBufferOptions, MultiBuffer } from './multibuffer';
import { evaluateShapeFilter } from './shape-filter';
import type { DocId, ShapeFilter, Workspace } from './types';
import { parseDocId, parseDocUrl } from './url';
import {
  assertWorkspaceNotAborted,
  composeOptionalLenses,
  projectColdDocumentWithLens,
} from './workspace-host';

export const DEFAULT_SKELETON_BATCH_SIZE = 64;
export const DEFAULT_REPLACE_MAX_DOCS = 64;
const SYNTHETIC_SKELETON_ID_RE = /^__idx_\d+_[0-9a-f]{8}$/i;
const SAFE_FTS_WHOLE_WORD_RE = /^[\p{L}\p{N}_]+(?:\s+[\p{L}\p{N}_]+)*$/u;

/** Thrown by `createSkeletonSearchCursor` when a `#27` skeleton revision drifts, is null, or is revoked mid-stream. */
export class SearchRevisionMismatchError extends Error {
  readonly actualRevision: string | null;
  readonly expectedRevision: string;

  constructor(
    expectedRevision: string,
    actualRevision: string | null,
    message?: string
  ) {
    super(
      message ??
        `Skeleton revision mismatch: expected "${expectedRevision}", got "${actualRevision ?? 'null'}".`
    );
    this.name = 'SearchRevisionMismatchError';
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

/** Structural skeleton block source satisfied by `#27` `DocumentSkeletonView`. */
export type SkeletonBlockSource = Readonly<{
  blocks: (
    query: DocumentBlockQuery,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<DocumentBlockBatch | null>;
  getCachedBlock: (blockId: string) => unknown;
  skeletonBlockAt: (index: number) => DocumentSkeletonBlock | null;
  snapshot: () => Readonly<{
    blockCount: number;
    status?: string;
    viewRevision: string | null;
  }>;
}>;

/** Match yielded by `createSkeletonSearchCursor` in main-root document coordinates `[blockIndex, ...inBlockPath]`. */
export type SkeletonSearchMatch = Readonly<{
  blockId: string;
  blockIndex: number;
  groups?: ReadonlyArray<string | undefined>;
  namedGroups?: Readonly<Record<string, string | undefined>>;
  /** Document-root main-root coordinates `[blockIndex, ...inBlockPath]`. */
  range: Range;
  text: string;
  viewRevision: string;
}>;

/** Options for streaming search across a `#27` `DocumentSkeletonView`. */
export type SkeletonSearchCursorOptions = Readonly<{
  batchSize?: number;
  endBlock?: number;
  limit?: number;
  maxBatchBytes?: number;
  maxMatchesPerRun?: number;
  schema?: NodeTextRangeView['schema'];
  signal?: AbortSignal;
  startBlock?: number;
}>;

/** Query union accepted by `searchWorkspace`. */
export type WorkspaceSearchQuery =
  | Readonly<{
      kind: 'text';
      options?: SearchOptions;
      query: string;
    }>
  | Readonly<{
      kind: 'pattern';
      pattern: NodePattern;
    }>;

/** Sound candidate-narrowing prefilter port satisfied by `#9`/`#20` `WorkspaceQueryStore` or a custom index. */
export type WorkspaceSearchPrefilter = Readonly<{
  /** Optional custom superset candidate iterator; return `null` to fall back to a full authoritative scan. */
  candidates?: (
    query: CompiledSearchQuery,
    options: Readonly<{ signal?: AbortSignal; where?: ShapeFilter }>
  ) => AsyncIterable<DocId> | Promise<readonly DocId[] | null> | null;
  flush?: () => Promise<void>;
  searchDocs?: (
    spec: Readonly<{
      cursor?: string;
      limit?: number;
      prefix?: boolean;
      query: string;
      signal?: AbortSignal;
      where?: ShapeFilter;
    }>
  ) => Promise<
    Readonly<{
      items: ReadonlyArray<Readonly<{ docId: DocId }>>;
      nextCursor: string | null;
    }>
  >;
  status?: () => Promise<
    Readonly<{
      bodyTextExtractorVersion?: string | null;
      fts: boolean;
      tokenizer?: string;
    }>
  >;
}>;

/** Options for streaming cross-document search via `searchWorkspace`. */
export type WorkspaceSearchOptions = Readonly<{
  batchSize?: number;
  contentOnly?: boolean;
  docIds?: readonly DocId[];
  lens?: EditorLens;
  limit?: number;
  limitPerDoc?: number;
  prefilter?: WorkspaceSearchPrefilter;
  signal?: AbortSignal;
  useSkeletons?: boolean;
  where?: ShapeFilter;
}>;

/** Single cross-document match yielded by `searchWorkspace`. */
export type WorkspaceSearchHit = Readonly<{
  blockId?: string;
  blockIndex: number;
  docId: DocId;
  kind: 'pattern' | 'text';
  patternMatch?: NodePatternMatch;
  range: Range | null;
  root?: NamedRootKey;
  textMatch?: SearchMatch;
}>;

/** Options for projecting `WorkspaceSearchHit[]` into a live editable `#16` `MultiBuffer`. */
export type WorkspaceSearchMultiBufferOptions<
  TSourceEditor extends EditorRuntimeCarrier = Editor,
  TCompositeEditor extends Editor = Editor,
> = Omit<
  CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>,
  'excerpts'
> &
  Readonly<{
    authored?: Readonly<{ authorId: string; intent: 'propose' }>;
    contextAfter?: number;
    contextBefore?: number;
    fallbackToFullDoc?: boolean;
    lens?: EditorLens;
    maxExcerpts?: number;
  }>;

/** Result returned by `createWorkspaceSearchMultiBuffer`. */
export type WorkspaceSearchMultiBufferResult<
  TCompositeEditor extends Editor = Editor,
> = Readonly<{
  excerptCount: number;
  multiBuffer: MultiBuffer<TCompositeEditor>;
  skippedHits: readonly WorkspaceSearchHit[];
}>;

/** Declarative edit returned by structural `replaceInWorkspace` pattern callbacks. */
export type StructuralNodeEdit =
  | Readonly<{ kind: 'setProps'; props: Readonly<Record<string, unknown>> }>
  | Readonly<{ kind: 'unsetProps'; keys: readonly string[] }>
  | Readonly<{ kind: 'replaceText'; range?: Range; text: string }>
  | Readonly<{ kind: 'remove' }>;

/** Text or structural replacement specification for `replaceInWorkspace`. */
export type WorkspaceReplaceSpec =
  | Readonly<{
      expandCaptures?: boolean;
      kind: 'text';
      options?: SearchOptions;
      preserveCase?: boolean;
      query: string;
      replacement: string | ((hit: WorkspaceSearchHit) => string | null);
    }>
  | Readonly<{
      kind: 'pattern';
      pattern: NodePattern;
      replace: (
        context: Readonly<{
          docId: DocId;
          match: NodePatternMatch;
        }>
      ) => StructuralNodeEdit | null;
    }>;

/** Options controlling atomicity, lens confinement, proposing mode, undo origin, and guards for `replaceInWorkspace`. */
export type WorkspaceReplaceOptions = Readonly<{
  atomic?: boolean;
  authorId?: string;
  canWrite?: (
    context: Readonly<{
      docId: DocId;
      path?: Path;
      range: Range | null;
      root?: NamedRootKey;
    }>
  ) => boolean;
  docIds?: readonly DocId[];
  dryRun?: boolean;
  intent?: 'edit' | 'propose';
  lens?: EditorLens;
  limit?: number;
  limitPerDoc?: number;
  maxDocs?: number;
  origin?: string;
  signal?: AbortSignal;
  where?: ShapeFilter;
}>;

/** Per-document status returned by `replaceInWorkspace`. */
export type WorkspaceReplaceDocStatus =
  | 'applied'
  | 'conflict'
  | 'dry-run'
  | 'lens-denied'
  | 'read-only'
  | 'refused'
  | 'skipped';

/** Per-document outcome returned by `replaceInWorkspace`. */
export type WorkspaceReplaceDocOutcome = Readonly<{
  docId: DocId;
  previewedCount: number;
  reason?: string;
  replacedCount: number;
  skippedCount: number;
  status: WorkspaceReplaceDocStatus;
}>;

/** Aggregated result returned by `replaceInWorkspace`. */
export type WorkspaceReplaceResult = Readonly<{
  committed: boolean;
  docs: readonly WorkspaceReplaceDocOutcome[];
  dryRun: boolean;
  previewedCount: number;
  reason?: string;
  replacedCount: number;
  skippedCount: number;
  status: 'committed' | 'conflict' | 'dry-run' | 'no-op' | 'refused';
}>;

export type PlannedStructuralEdit = Readonly<{
  edit: StructuralNodeEdit;
  key: NodeKey;
  path: Path;
  range: Range | null;
  root: RootKey;
}>;

export const hasOverlappingStructuralPaths = (
  edits: readonly PlannedStructuralEdit[]
): boolean => {
  const byRoot = new Map<RootKey, PlannedStructuralEdit[]>();

  for (const item of edits) {
    let list = byRoot.get(item.root);

    if (!list) {
      list = [];
      byRoot.set(item.root, list);
    }
    list.push(item);
  }

  for (const list of byRoot.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];

        if (PathApi.equals(a.path, b.path)) return true;
        if (
          (a.edit.kind === 'remove' || a.edit.kind === 'replaceText') &&
          PathApi.isAncestor(a.path, b.path)
        ) {
          return true;
        }
        if (
          (b.edit.kind === 'remove' || b.edit.kind === 'replaceText') &&
          PathApi.isAncestor(b.path, a.path)
        ) {
          return true;
        }
      }
    }
  }

  return false;
};

export const assertNotAborted = (signal?: AbortSignal): void =>
  assertWorkspaceNotAborted(
    signal,
    'The workspace search operation was aborted.'
  );

export { composeOptionalLenses, projectColdDocumentWithLens };

const normalizeDocIdInput = (idOrUrl: string): DocId | null => {
  const parsed = parseDocUrl(idOrUrl);

  return parsed ? parsed.id : parseDocId(idOrUrl);
};

export const isPersistedBlockId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  !SYNTHETIC_SKELETON_ID_RE.test(value);

export const isLensOrReadOnlyError = (
  error: unknown
): 'lens-denied' | 'read-only' | null => {
  if (!(error instanceof Error)) return null;
  const { name } = error;

  if (name === 'EditorLensError') return 'lens-denied';
  if (name === 'EditorReadOnlyError') return 'read-only';

  return null;
};

export const resolveCandidateDocIds = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  query: WorkspaceSearchQuery,
  options?: WorkspaceSearchOptions
): Promise<readonly DocId[]> => {
  const summaries = workspace.list();
  const byId = new Map(summaries.map((s) => [s.id, s]));

  let baseIds: DocId[];

  if (options?.docIds !== undefined) {
    baseIds = [];
    const seen = new Set<DocId>();

    for (const rawId of options.docIds) {
      const id = normalizeDocIdInput(rawId);

      if (!id || seen.has(id)) continue;
      const summary = byId.get(id);

      if (!summary) continue;
      seen.add(id);
      if (options.where && !evaluateShapeFilter(summary, options.where)) {
        continue;
      }
      baseIds.push(id);
    }
  } else {
    baseIds = summaries
      .filter((s) => !options?.where || evaluateShapeFilter(s, options.where))
      .map((s) => s.id);
  }

  const prefilter = options?.prefilter;

  if (!prefilter || baseIds.length === 0 || query.kind !== 'text') {
    return baseIds;
  }

  const compiled = compileSearchQuery(query.query, query.options);
  const baseSet = new Set(baseIds);

  if (prefilter.candidates) {
    const raw = await prefilter.candidates(compiled, {
      signal: options?.signal,
      where: options?.where,
    });

    if (raw === null) return baseIds;
    const narrowed = new Set<DocId>();

    if (
      typeof raw === 'object' &&
      raw !== null &&
      Symbol.asyncIterator in raw
    ) {
      for await (const docId of raw) {
        assertNotAborted(options?.signal);
        if (baseSet.has(docId)) narrowed.add(docId);
      }
    } else {
      for (const docId of raw) {
        if (baseSet.has(docId)) narrowed.add(docId);
      }
    }
    for (const docId of baseIds) {
      if (workspace.doc(docId)?.editor()) narrowed.add(docId);
    }

    return baseIds.filter((id) => narrowed.has(id));
  }

  // Gate FTS5 narrowing strictly to provably sound superset queries:
  // non-regex whole-word literal with positive word tokens on default FTS5 extractor.
  if (
    !prefilter.searchDocs ||
    query.options?.regexp ||
    !query.options?.wholeWord ||
    !SAFE_FTS_WHOLE_WORD_RE.test(query.query.trim())
  ) {
    return baseIds;
  }

  if (prefilter.status) {
    const st = await prefilter.status();

    if (!st.fts || st.bodyTextExtractorVersion) {
      return baseIds;
    }
  }

  if (prefilter.flush) {
    await prefilter.flush();
  }

  const ftsQuery = `"${query.query.trim().replace(/"/g, '""')}"`;
  const narrowed = new Set<DocId>();
  let cursor: string | undefined;

  for (;;) {
    assertNotAborted(options?.signal);
    const page = await prefilter.searchDocs({
      ...(cursor !== undefined ? { cursor } : {}),
      limit: 500,
      prefix: false,
      query: ftsQuery,
      signal: options?.signal,
      where: options?.where,
    });

    for (const item of page.items) {
      if (baseSet.has(item.docId)) narrowed.add(item.docId);
    }
    if (!page.nextCursor || page.items.length === 0) break;
    cursor = page.nextCursor;
  }

  // Always union hydrated open handles so unflushed local edits are never missed.
  for (const docId of baseIds) {
    if (workspace.doc(docId)?.editor()) narrowed.add(docId);
  }

  return baseIds.filter((id) => narrowed.has(id));
};
