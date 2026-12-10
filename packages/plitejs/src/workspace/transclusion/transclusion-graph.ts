import {
  clampInt,
  cloneValue,
  type FlattenTransclusionsOptions,
  type FlattenTransclusionsResult,
  isPlainObject,
  isValidTransclusionId,
  readRoot,
  readTransclusionIdFromNode,
  resolveNodeConfig,
  toTransclusionRootKey,
  type TransclusionDocumentLike,
  type TransclusionGraphValidationOptions,
  type TransclusionGraphValidationResult,
} from './transclusion-types';

/** Default maximum nesting depth permitted by transclusion graph validation and flattening. */
const DEFAULT_MAX_TRANSCLUSION_DEPTH = 2;
/** Hard upper bound on transclusion nesting depth enforced by validation and flattening. */
const HARD_MAX_TRANSCLUSION_DEPTH = 8;
/** Default maximum connected-component size permitted during transclusion graph validation. */
const DEFAULT_MAX_TRANSCLUSION_COMPONENTS = 128;
/** Default unified node budget enforced while flattening nested transclusions. */
const DEFAULT_MAX_TRANSCLUSION_NODES = 10_000;

const createNullRecord = <V>(): Record<string, V> =>
  Object.create(null) as Record<string, V>;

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
