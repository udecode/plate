import {
  binarySearchAdditivePrefix,
  chunkNodes,
  ContextValidationError,
  defaultTokenEstimator,
  defineChunkIndex,
  evaluateTokenEstimator,
  type ChunkOptions,
  type DocumentChunk,
  type DocumentChunkSnapshot,
  type PackedContext,
  type PackedContextItem,
  type TextQuoteNodesSchema,
} from '../context';
import { composeLenses } from '../core/lens-bootstrap';
import { projectDocumentWithLens } from '../core/lens-change-project';
import { createEditorViewRuntime } from '../editor-runtime-view';
import type { AnyEditor, Descendant, EditorDocumentValue } from '../interfaces';
import type { EditorIndex } from '../interfaces/index-engine';
import type { EditorLens } from '../interfaces/lens';
import type {
  DocId,
  DocSummary,
  Workspace,
  WorkspaceBranch,
  WorkspaceGraphReader,
  WorkspaceLinkKind,
} from './types';
import { getWorkspaceUndoHost } from './undo-host';

const DEFAULT_PAGERANK_DAMPING = 0.85;
const DEFAULT_PAGERANK_MAX_ITERATIONS = 30;
const DEFAULT_PAGERANK_TOLERANCE = 1e-6;
const DEFAULT_REVERSE_EDGE_WEIGHT = 0.5;
const DEFAULT_MAX_HYDRATED_DOCS = 16;

const DEFAULT_EDGE_WEIGHTS: Readonly<Record<WorkspaceLinkKind, number>> =
  Object.freeze({
    embed: 1.5,
    link: 1,
    relation: 1.2,
  });

/** Ranked document entry returned by `rankWorkspaceGraph`. */
export type RankedWorkspaceDoc = Readonly<{
  docId: DocId;
  score: number;
}>;

/** Options controlling Personalized PageRank over a workspace link graph. */
export type RankWorkspaceGraphOptions = Readonly<{
  /** Optional subset of document IDs; intersected strictly with authorized workspace docs. */
  candidateIds?: readonly DocId[];
  /** Damping factor strictly inside `(0, 1)` (default `0.85`). */
  damping?: number;
  /** Per-`WorkspaceLinkKind` finite non-negative edge weights (`embed`, `link`, `relation`). */
  edgeWeights?: Readonly<Partial<Record<WorkspaceLinkKind, number>>>;
  /** Maximum power-iteration steps (integer >= 1; default `30`). */
  maxIterations?: number;
  /** Weight multiplier for reverse backlink edges (finite >= 0; default `0.5`). */
  reverseEdgeWeight?: number;
  /** Seed personalization weights by `DocId` (normalized over authorized candidates; uniform if zero mass). */
  seeds?: Readonly<Record<DocId, number>>;
  /** L1 convergence tolerance (> 0; default `1e-6`). */
  tolerance?: number;
}>;

/** Options controlling authorized multi-document `packWorkspaceContext`. */
export type PackWorkspaceContextOptions = ChunkOptions &
  Readonly<{
    candidateIds?: readonly DocId[];
    /** Optional caller-owned `#2` chunk index (`defineChunkIndex`) reused on hydrated docs. */
    chunkIndex?: EditorIndex<DocumentChunkSnapshot>;
    damping?: number;
    edgeWeights?: Readonly<Partial<Record<WorkspaceLinkKind, number>>>;
    /** Optional `#4` lens composed with each document's handle lens (fail-closed). */
    lens?: EditorLens;
    /** Maximum documents whose bodies are chunked in full (integer >= 0; default `16`). */
    maxHydratedDocs?: number;
    /** Strict upper bound on `totalTokens` (integer >= 0). */
    maxTokens: number;
    /**
     * Optional non-additive whole-prompt measurement over candidate packed items.
     * When supplied, full chunks and outlines are validated directly against this
     * callback so wrapping/framing overhead never exceeds `maxTokens`.
     */
    measureRendered?: (items: readonly PackedContextItem[]) => number;
    /** Fill remaining budget after full chunks with outline summaries (default `true`). */
    outlineFallback?: boolean;
    reverseEdgeWeight?: number;
    /** Single weighted seed map combining active focus and search/query relevance boosts. */
    seeds?: Readonly<Record<DocId, number>>;
    signal?: AbortSignal;
  }>;

/** Packed workspace context returned by `packWorkspaceContext`. */
export type PackedWorkspaceContext = PackedContext &
  Readonly<{
    grantGeneration: number;
    rankings: readonly RankedWorkspaceDoc[];
  }>;

const isWorkspaceLike = (
  value: Workspace<any> | WorkspaceBranch<any> | WorkspaceGraphReader
): value is Workspace<any> =>
  'list' in value && typeof value.list === 'function';

const isWorkspaceBranchLike = (
  value: Workspace<any> | WorkspaceBranch<any> | WorkspaceGraphReader
): value is WorkspaceBranch<any> =>
  'merge' in value && 'graph' in value && !('list' in value);

const validateFiniteNonNegative = (name: string, value: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ContextValidationError(
      `${name} must be a finite non-negative number; received ${String(value)}.`
    );
  }

  return value;
};

/**
 * Pure-TS Personalized PageRank over a `#6` `Workspace` or `WorkspaceGraphReader`.
 *
 * - Strictly intersects `candidateIds` with authorized workspace documents so
 *   unauthorized or unresolved targets never receive rank mass or leak edges.
 * - Uses real `WorkspaceLinkKind` weights (`embed`, `link`, `relation`), finite
 *   non-negative validation, `damping` teleport to normalized personalization
 *   vector (falling back to uniform when authorized seed mass is `0`), and
 *   deterministic `(score desc, docId asc)` ordering.
 */
export const rankWorkspaceGraph = (
  target: Workspace<any> | WorkspaceBranch<any> | WorkspaceGraphReader,
  options?: RankWorkspaceGraphOptions
): readonly RankedWorkspaceDoc[] => {
  const damping = options?.damping ?? DEFAULT_PAGERANK_DAMPING;

  if (
    typeof damping !== 'number' ||
    !Number.isFinite(damping) ||
    damping <= 0 ||
    damping >= 1
  ) {
    throw new ContextValidationError(
      `damping must be strictly between 0 and 1; received ${String(damping)}.`
    );
  }

  const maxIterations =
    options?.maxIterations ?? DEFAULT_PAGERANK_MAX_ITERATIONS;

  if (
    typeof maxIterations !== 'number' ||
    !Number.isInteger(maxIterations) ||
    maxIterations < 1
  ) {
    throw new ContextValidationError(
      `maxIterations must be a positive integer; received ${String(maxIterations)}.`
    );
  }

  const tolerance = options?.tolerance ?? DEFAULT_PAGERANK_TOLERANCE;

  if (
    typeof tolerance !== 'number' ||
    !Number.isFinite(tolerance) ||
    tolerance <= 0
  ) {
    throw new ContextValidationError(
      `tolerance must be a finite positive number; received ${String(tolerance)}.`
    );
  }

  const reverseEdgeWeight = validateFiniteNonNegative(
    'reverseEdgeWeight',
    options?.reverseEdgeWeight ?? DEFAULT_REVERSE_EDGE_WEIGHT
  );

  const edgeWeights: Record<WorkspaceLinkKind, number> = {
    embed: validateFiniteNonNegative(
      'edgeWeights.embed',
      options?.edgeWeights?.embed ?? DEFAULT_EDGE_WEIGHTS.embed
    ),
    link: validateFiniteNonNegative(
      'edgeWeights.link',
      options?.edgeWeights?.link ?? DEFAULT_EDGE_WEIGHTS.link
    ),
    relation: validateFiniteNonNegative(
      'edgeWeights.relation',
      options?.edgeWeights?.relation ?? DEFAULT_EDGE_WEIGHTS.relation
    ),
  };

  let graph: WorkspaceGraphReader;
  let authorizedIds: DocId[];

  if (isWorkspaceLike(target)) {
    ({ graph } = target);
    const listed = target.list().map((s) => s.id);
    const listedSet = new Set(listed);

    if (options?.candidateIds) {
      const seen = new Set<DocId>();

      authorizedIds = [];
      for (const id of options.candidateIds) {
        if (listedSet.has(id) && !seen.has(id)) {
          seen.add(id);
          authorizedIds.push(id);
        }
      }
    } else {
      authorizedIds = listed;
    }
  } else {
    graph = isWorkspaceBranchLike(target) ? target.graph : target;
    const rawIds = options?.candidateIds ?? [];
    const seen = new Set<DocId>();

    authorizedIds = [];
    for (const id of rawIds) {
      if (!seen.has(id)) {
        seen.add(id);
        authorizedIds.push(id);
      }
    }
  }

  authorizedIds.sort();
  const n = authorizedIds.length;

  if (n === 0) return Object.freeze([]);

  const idToIndex = new Map<DocId, number>();

  for (const [i, id] of authorizedIds.entries()) {
    idToIndex.set(id, i);
  }

  // Build weighted adjacency strictly inside authorizedIds (zero leakage of unauthorized nodes).
  const adj: Array<Map<number, number>> = Array.from(
    { length: n },
    () => new Map()
  );

  const addWeight = (fromIdx: number, toIdx: number, w: number): void => {
    if (w <= 0 || fromIdx === toIdx) return;
    const map = adj[fromIdx];

    if (!map) return;
    map.set(toIdx, (map.get(toIdx) ?? 0) + w);
  };

  for (const [i, id] of authorizedIds.entries()) {
    for (const edge of graph.outgoing(id)) {
      const toIdx = idToIndex.get(edge.to);

      if (toIdx === undefined) continue;
      const w = edgeWeights[edge.kind] ?? 1;

      addWeight(i, toIdx, w);
      if (reverseEdgeWeight > 0) {
        addWeight(toIdx, i, w * reverseEdgeWeight);
      }
    }
  }

  const outTotals = new Float64Array(n);

  for (const [i, map] of adj.entries()) {
    let total = 0;

    for (const w of map.values()) total += w;
    outTotals[i] = total;
  }

  // Personalization vector over authorizedIds; falls back to uniform if authorized seed mass is 0.
  const personalization = new Float64Array(n);
  let seedSum = 0;

  if (options?.seeds) {
    for (const [rawId, rawWeight] of Object.entries(options.seeds)) {
      const w = validateFiniteNonNegative(`seeds[${rawId}]`, rawWeight);
      const idx = idToIndex.get(rawId as DocId);

      if (idx !== undefined && w > 0) {
        personalization[idx] = (personalization[idx] ?? 0) + w;
        seedSum += w;
      }
    }
  }

  if (seedSum > 0) {
    for (let i = 0; i < n; i += 1) {
      personalization[i] = (personalization[i] ?? 0) / seedSum;
    }
  } else {
    const uniform = 1 / n;

    personalization.fill(uniform);
  }

  let rank = Float64Array.from(personalization);
  let next = new Float64Array(n);

  for (let iter = 0; iter < maxIterations; iter += 1) {
    let danglingMass = 0;

    for (let i = 0; i < n; i += 1) {
      if ((outTotals[i] ?? 0) === 0) {
        danglingMass += rank[i] ?? 0;
      }
    }

    const baseTeleport = 1 - damping + damping * danglingMass;

    for (let i = 0; i < n; i += 1) {
      next[i] = baseTeleport * (personalization[i] ?? 0);
    }

    for (let i = 0; i < n; i += 1) {
      const total = outTotals[i] ?? 0;

      if (total === 0) continue;
      const contrib = (damping * (rank[i] ?? 0)) / total;
      const map = adj[i];

      if (!map) continue;
      for (const [toIdx, w] of map) {
        next[toIdx] = (next[toIdx] ?? 0) + contrib * w;
      }
    }

    let delta = 0;

    for (let i = 0; i < n; i += 1) {
      delta += Math.abs((next[i] ?? 0) - (rank[i] ?? 0));
    }

    const swap = rank;

    rank = next;
    next = swap;

    if (delta <= tolerance) break;
  }

  const ranked: RankedWorkspaceDoc[] = [];

  for (const [i, docId] of authorizedIds.entries()) {
    ranked.push(
      Object.freeze({
        docId,
        score: rank[i] ?? 0,
      })
    );
  }

  ranked.sort((a, b) => b.score - a.score || a.docId.localeCompare(b.docId));

  return Object.freeze(ranked);
};

export const composeOptionalLenses = (
  handleLens: EditorLens | undefined,
  callerLens: EditorLens | undefined
): EditorLens | undefined => {
  if (handleLens && callerLens) return composeLenses(handleLens, callerLens);

  return handleLens ?? callerLens;
};

export const assertNotAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw new DOMException('Operation aborted.', 'AbortError');
  }
};

const DEFAULT_WS_CHUNK_INDEX = defineChunkIndex('ws-pack:default');

const usesDefaultWsChunkOptions = (options: ChunkOptions): boolean =>
  options.anchorContextLength === undefined &&
  options.estimateTokens === undefined &&
  options.getHeadingLevel === undefined &&
  options.getNodeLabel === undefined &&
  options.includeBreadcrumbTokens === undefined &&
  options.maxChunkTokens === undefined &&
  options.maxDepth === undefined &&
  options.renderBlock === undefined &&
  options.root === undefined;

const workspaceSchemaCache = new WeakMap<object, TextQuoteNodesSchema>();

const schemaFromEditor = (editor: AnyEditor): TextQuoteNodesSchema => {
  const { schema } = editor.read;

  return {
    isInline: (el) => schema.isInline(el),
    isVoid: (el) => schema.isVoid(el),
  };
};

const readAuthorizedDocChunks = async (
  workspace: Workspace<any>,
  docId: DocId,
  callerLens: EditorLens | undefined,
  chunkOptions: ChunkOptions &
    Readonly<{ chunkIndex?: EditorIndex<DocumentChunkSnapshot> }>,
  signal?: AbortSignal
): Promise<readonly DocumentChunk[] | null> => {
  assertNotAborted(signal);
  const host = getWorkspaceUndoHost(workspace);
  const handleLens = host?.getHandleLens(docId);
  const effectiveLens = composeOptionalLenses(handleLens, callerLens);
  const handle = workspace.doc(docId);
  const liveEditor = handle.editor();

  if (liveEditor) {
    if (!workspaceSchemaCache.has(workspace)) {
      workspaceSchemaCache.set(workspace, schemaFromEditor(liveEditor));
    }
    const view = effectiveLens
      ? createEditorViewRuntime(liveEditor, { lens: effectiveLens })
      : liveEditor;

    if (chunkOptions.chunkIndex) {
      return view.read.index(chunkOptions.chunkIndex).chunks;
    }
    if (usesDefaultWsChunkOptions(chunkOptions)) {
      return view.read.index(DEFAULT_WS_CHUNK_INDEX).chunks;
    }

    const { root } = chunkOptions;
    const val = view.read.value();
    const rootNodes =
      root === undefined
        ? (val.children as readonly Descendant[])
        : ((val.roots && Object.hasOwn(val.roots, root)
            ? val.roots[root]
            : undefined) ?? ([] as readonly Descendant[]));

    return chunkNodes(rootNodes, {
      ...chunkOptions,
      schema: schemaFromEditor(view),
    }).chunks;
  }

  const rawDoc = await workspace.readDocument(docId);

  assertNotAborted(signal);
  if (!rawDoc) return null;

  let projectedDoc: EditorDocumentValue = rawDoc;
  let coldSchema = workspaceSchemaCache.get(workspace);

  if (effectiveLens || (!coldSchema && host)) {
    if (effectiveLens && !host) return null;
    if (host) {
      const scratch = host.createDetachedEditor(docId, rawDoc) as AnyEditor;

      try {
        if (!coldSchema) {
          coldSchema = schemaFromEditor(scratch);
          workspaceSchemaCache.set(workspace, coldSchema);
        }
        if (effectiveLens) {
          projectedDoc = projectDocumentWithLens(scratch, rawDoc, effectiveLens)
            .document as unknown as EditorDocumentValue;
        }
      } finally {
        scratch.destroy();
      }
    }
  }

  const { root } = chunkOptions;
  const rootNodes =
    root === undefined
      ? (projectedDoc.children as readonly Descendant[])
      : ((projectedDoc.roots && Object.hasOwn(projectedDoc.roots, root)
          ? projectedDoc.roots[root]
          : undefined) ?? ([] as readonly Descendant[]));

  return chunkNodes(rootNodes, {
    ...chunkOptions,
    ...(coldSchema ? { schema: coldSchema } : {}),
  }).chunks;
};

/**
 * Authorized multi-document workspace context packer combining Personalized
 * PageRank over `#6` `WorkspaceGraphReader` with monotonic two-phase packing:
 * 1. Binary search over independent full-chunk token costs under `maxTokens`.
 * 2. Greedy outline fill (`detail: 'outline'`, `citable: false`, `anchor: null`)
 *    for remaining ranked documents.
 *
 * Respects handle + caller `#4` lenses without hydrating cold handles or waking
 * live observers, and fences against `grantGeneration` changes across async reads.
 */
export const packWorkspaceContext = async (
  workspace: Workspace<any>,
  options: PackWorkspaceContextOptions
): Promise<PackedWorkspaceContext> => {
  const { maxTokens } = options;

  if (
    typeof maxTokens !== 'number' ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 0
  ) {
    throw new ContextValidationError(
      `maxTokens must be a non-negative integer; received ${String(maxTokens)}.`
    );
  }

  const maxHydratedDocs = options.maxHydratedDocs ?? DEFAULT_MAX_HYDRATED_DOCS;

  if (
    typeof maxHydratedDocs !== 'number' ||
    !Number.isInteger(maxHydratedDocs) ||
    maxHydratedDocs < 0
  ) {
    throw new ContextValidationError(
      `maxHydratedDocs must be a non-negative integer; received ${String(maxHydratedDocs)}.`
    );
  }

  assertNotAborted(options.signal);
  const host = getWorkspaceUndoHost(workspace);
  const startGrantGen = host?.getGrantGeneration() ?? 0;
  const summariesById = new Map<DocId, DocSummary>();

  for (const summary of workspace.list()) {
    summariesById.set(summary.id, summary);
  }

  const rankings = rankWorkspaceGraph(workspace, {
    ...(options.candidateIds ? { candidateIds: options.candidateIds } : {}),
    ...(options.damping !== undefined ? { damping: options.damping } : {}),
    ...(options.edgeWeights ? { edgeWeights: options.edgeWeights } : {}),
    ...(options.reverseEdgeWeight !== undefined
      ? { reverseEdgeWeight: options.reverseEdgeWeight }
      : {}),
    ...(options.seeds ? { seeds: options.seeds } : {}),
  });

  if (rankings.length === 0) {
    return Object.freeze({
      droppedIds: Object.freeze([]),
      grantGeneration: startGrantGen,
      items: Object.freeze([]),
      maxTokens,
      rankings,
      totalTokens: 0,
      truncated: false,
    });
  }

  const estimator = options.estimateTokens ?? defaultTokenEstimator;
  const fullCandidates: Array<{
    chunk: DocumentChunk;
    docId: DocId;
    docRankIndex: number;
    docTitle: string;
    score: number;
  }> = [];

  const hydratedLimit = Math.min(maxHydratedDocs, rankings.length);

  for (const [docIdx, ranked] of rankings.slice(0, hydratedLimit).entries()) {
    const summary = summariesById.get(ranked.docId);

    if (!summary) continue;

    const chunks = await readAuthorizedDocChunks(
      workspace,
      ranked.docId,
      options.lens,
      options,
      options.signal
    );

    if (!chunks) continue;

    for (const [ci, chunk] of chunks.entries()) {
      fullCandidates.push({
        chunk,
        docId: ranked.docId,
        docRankIndex: docIdx,
        docTitle: summary.title,
        score: ranked.score / (1 + ci * 0.01),
      });
    }
  }

  // Re-verify authorization after async cold reads: fail closed without leaking pre-rotation rankings or IDs.
  const endGrantGen = host?.getGrantGeneration() ?? startGrantGen;

  if (endGrantGen !== startGrantGen) {
    return Object.freeze({
      droppedIds: Object.freeze([]),
      grantGeneration: endGrantGen,
      items: Object.freeze([]),
      maxTokens,
      rankings: Object.freeze([]),
      totalTokens: 0,
      truncated: false,
    });
  }

  const authorizedNow = new Set(workspace.list().map((s) => s.id));
  const filteredCandidates = fullCandidates.filter((c) =>
    authorizedNow.has(c.docId)
  );

  filteredCandidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.docRankIndex - b.docRankIndex ||
      a.chunk.startChildIndex - b.chunk.startChildIndex
  );

  type WorkspaceFullEntry = (typeof filteredCandidates)[number];
  type WorkspaceOutlineEntry = {
    docId: DocId;
    docRankIndex: number;
    docTitle: string;
    score: number;
    text: string;
    tokens: number;
  };

  const materializeItems = (
    fullList: readonly WorkspaceFullEntry[],
    outlineList: readonly WorkspaceOutlineEntry[]
  ): readonly PackedContextItem[] => {
    const byDoc = new Map<
      DocId,
      {
        docRankIndex: number;
        full: WorkspaceFullEntry[];
        outline?: WorkspaceOutlineEntry;
      }
    >();

    for (const entry of fullList) {
      let bucket = byDoc.get(entry.docId);

      if (!bucket) {
        bucket = { docRankIndex: entry.docRankIndex, full: [] };
        byDoc.set(entry.docId, bucket);
      }
      bucket.full.push(entry);
    }

    for (const out of outlineList) {
      byDoc.set(out.docId, {
        docRankIndex: out.docRankIndex,
        full: [],
        outline: out,
      });
    }

    const orderedDocBuckets = [...byDoc.entries()].sort(
      (a, b) => a[1].docRankIndex - b[1].docRankIndex
    );
    const outItems: PackedContextItem[] = [];

    for (const [documentIndex, [, bucket]] of orderedDocBuckets.entries()) {
      bucket.full.sort(
        (a, b) => a.chunk.startChildIndex - b.chunk.startChildIndex
      );

      for (const [blockIdx, entry] of bucket.full.entries()) {
        outItems.push(
          Object.freeze({
            ancestorBreadcrumb: entry.chunk.ancestorBreadcrumb,
            anchor: entry.chunk.anchor,
            blockIds: entry.chunk.blockIds,
            chunkId: entry.chunk.chunkId,
            citable: entry.chunk.citable,
            contentBlockLocation: Object.freeze({
              documentIndex,
              endBlockIndex: blockIdx + 1,
              startBlockIndex: blockIdx,
            }),
            contentHash: entry.chunk.contentHash,
            detail: 'full' as const,
            docId: entry.docId,
            docTitle: entry.docTitle,
            nodes: entry.chunk.nodes,
            ...(entry.chunk.root !== undefined
              ? { root: entry.chunk.root }
              : {}),
            score: entry.score,
            text: entry.chunk.text,
            tokens: entry.chunk.tokens,
          })
        );
      }

      if (bucket.outline) {
        const out = bucket.outline;

        outItems.push(
          Object.freeze({
            ancestorBreadcrumb: Object.freeze([]),
            anchor: null,
            blockIds: Object.freeze([]),
            chunkId: `outline:${out.docId}`,
            citable: false,
            contentBlockLocation: Object.freeze({
              documentIndex,
              endBlockIndex: 1,
              startBlockIndex: 0,
            }),
            contentHash: '',
            detail: 'outline' as const,
            docId: out.docId,
            docTitle: out.docTitle,
            score: out.score,
            text: out.text,
            tokens: out.tokens,
          })
        );
      }
    }

    return Object.freeze(outItems);
  };

  const { measureRendered } = options;
  let selectedFull: WorkspaceFullEntry[];
  let usedTokens = 0;

  if (measureRendered) {
    selectedFull = [];
    for (const entry of filteredCandidates) {
      const trial = materializeItems([...selectedFull, entry], []);
      const cost = evaluateTokenEstimator(() => measureRendered(trial), '');

      if (cost <= maxTokens) {
        selectedFull.push(entry);
        usedTokens = cost;
      }
    }
  } else {
    // Phase 1: monotonic binary search over independent additive full-chunk costs.
    const feasible = filteredCandidates.filter(
      (c) => c.chunk.tokens <= maxTokens
    );
    const costs = feasible.map((c) => c.chunk.tokens);
    const fullCount = binarySearchAdditivePrefix(costs, maxTokens);

    selectedFull = feasible.slice(0, fullCount);
    for (const item of selectedFull) {
      usedTokens += item.chunk.tokens;
    }
  }

  const coveredDocs = new Set<DocId>(selectedFull.map((item) => item.docId));

  // Phase 2: greedy outline fallback for uncovered authorized docs in descending PageRank order.
  const outlineItems: WorkspaceOutlineEntry[] = [];

  if (options.outlineFallback ?? true) {
    for (const [docIdx, ranked] of rankings.entries()) {
      if (coveredDocs.has(ranked.docId) || !authorizedNow.has(ranked.docId)) {
        continue;
      }
      const summary = summariesById.get(ranked.docId);

      if (!summary) continue;

      const tagStr =
        summary.tags.length > 0 ? ` [${summary.tags.join(', ')}]` : '';
      const outlineText = `${summary.title || ranked.docId}${tagStr}`;
      const outlineTokens = evaluateTokenEstimator(estimator, outlineText);
      const candidateOutline: WorkspaceOutlineEntry = {
        docId: ranked.docId,
        docRankIndex: docIdx,
        docTitle: summary.title,
        score: ranked.score,
        text: outlineText,
        tokens: outlineTokens,
      };

      if (measureRendered) {
        const trial = materializeItems(selectedFull, [
          ...outlineItems,
          candidateOutline,
        ]);
        const cost = evaluateTokenEstimator(() => measureRendered(trial), '');

        if (cost <= maxTokens) {
          outlineItems.push(candidateOutline);
          usedTokens = cost;
          coveredDocs.add(ranked.docId);
        }
      } else if (usedTokens + outlineTokens <= maxTokens) {
        outlineItems.push(candidateOutline);
        usedTokens += outlineTokens;
        coveredDocs.add(ranked.docId);
      }
    }
  }

  const items = materializeItems(selectedFull, outlineItems);

  const droppedIds = rankings
    .map((r) => r.docId)
    .filter((id) => !coveredDocs.has(id));
  const truncated =
    selectedFull.length < filteredCandidates.length || droppedIds.length > 0;

  return Object.freeze({
    droppedIds: Object.freeze(droppedIds),
    grantGeneration: endGrantGen,
    items,
    maxTokens,
    rankings,
    totalTokens: usedTokens,
    truncated,
  });
};
