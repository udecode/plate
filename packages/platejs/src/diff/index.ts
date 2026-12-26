import {
  blockCount,
  cloneValue,
  type Descendant,
  getPlainText,
  isElementNode,
  isSafeObjectKey,
  nodesInsert,
  nodesReplaceChildren,
  sameValue,
  valueGet,
} from '../core';
import { computeBlockTokenOffsets, spansToBlockRange } from './diff-inline';
import {
  type ApplyDiffInput,
  type ApplyDiffResult,
  type ChangeBlockMeta,
  changeBlockMeta,
  type ComparedChange,
  type ComparisonDocument,
  createPreparedDiffHandle,
  type DiffHunk,
  preparedDiffPayloads,
  type PrepareDiffInput,
  type PrepareDiffResult,
  readRootNodes,
  type ThreeWayConflictHunk,
} from './diff-types';

export { compare } from './diff-blocks';
export {
  conflictHunkOf,
  conflictHunksOf,
  merge,
  mergeRegionText,
  rebaseChangeRequestBranch,
} from './diff-merge';
export type {
  ApplyDiffInput,
  ApplyDiffResult,
  ComparedChange,
  CompareInput,
  Comparison,
  ComparisonCorrespondence,
  ComparisonDiagnostic,
  ComparisonDocument,
  ComparisonDocumentChange,
  ComparisonEffect,
  ComparisonSnapshot,
  ComparisonSpan,
  ConflictHunk,
  ConflictHunkChoice,
  ConflictHunkResolution,
  DiffHunk,
  DiffSchemaInput,
  EditorSchemaIdentity,
  MergeConflict,
  MergeConflictProperty,
  MergeConflictReason,
  MergeInput,
  MergeRegion,
  MergeResolution,
  MergeResult,
  PreparedDiff,
  PrepareDiffInput,
  PrepareDiffResult,
  RebaseChangeRequestBranchResult,
  ThreeWayConflictHunk,
} from './diff-types';

/** Computes block-level diff hunks between two document node lists. */
export function diffDocumentBlocks(
  before: readonly Descendant[],
  after: readonly Descendant[]
): DiffHunk[] {
  const m = before.length;
  const n = after.length;
  // Use LCS DP when bounded, falling back to prefix/suffix trim + index diff for huge docs.
  let prefix = 0;
  while (prefix < m && prefix < n && sameValue(before[prefix], after[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    sameValue(before[m - 1 - suffix], after[n - 1 - suffix])
  ) {
    suffix += 1;
  }
  const bLen = m - prefix - suffix;
  const aLen = n - prefix - suffix;
  if (bLen === 0 && aLen === 0) return [];

  const hunks: DiffHunk[] = [];
  if (bLen === 0) {
    for (let j = 0; j < aLen; j += 1) {
      hunks.push({
        afterIndex: prefix + j,
        afterNode: after[prefix + j],
        beforeIndex: prefix,
        kind: 'added',
      });
    }
    return hunks;
  }
  if (aLen === 0) {
    for (let i = 0; i < bLen; i += 1) {
      hunks.push({
        afterIndex: prefix,
        beforeIndex: prefix + i,
        beforeNode: before[prefix + i],
        kind: 'removed',
      });
    }
    return hunks;
  }

  const blockIdOf = (node: Descendant | undefined): string | null =>
    node &&
    isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
      ? node.id
      : null;

  if (bLen * aLen <= 250_000) {
    const beforeIds = Array.from({ length: bLen }, (_, i) =>
      blockIdOf(before[prefix + i])
    );
    const afterIds = Array.from({ length: aLen }, (_, j) =>
      blockIdOf(after[prefix + j])
    );
    const countIds = (ids: ReadonlyArray<string | null>) => {
      const counts = new Map<string, number>();
      for (const id of ids) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      return counts;
    };
    const bCounts = countIds(beforeIds);
    const aCounts = countIds(afterIds);
    const matchWeight = (i: number, j: number): number => {
      if (sameValue(before[prefix + i], after[prefix + j])) return 3;
      const id = beforeIds[i];
      return id &&
        id === afterIds[j] &&
        bCounts.get(id) === 1 &&
        aCounts.get(id) === 1
        ? 2
        : 0;
    };
    const dp = new Int32Array((bLen + 1) * (aLen + 1));
    const stride = aLen + 1;
    for (let i = bLen - 1; i >= 0; i -= 1) {
      for (let j = aLen - 1; j >= 0; j -= 1) {
        const w = matchWeight(i, j);
        const diag = w > 0 ? dp[(i + 1) * stride + (j + 1)] + w : -1;
        const down = dp[(i + 1) * stride + j];
        const right = dp[i * stride + (j + 1)];
        dp[i * stride + j] =
          diag >= down && diag >= right ? diag : down >= right ? down : right;
      }
    }
    const flushGap = (removedRun: DiffHunk[], addedRun: DiffHunk[]): void => {
      const pairs =
        removedRun.length > 0 &&
        addedRun.length > 0 &&
        removedRun.every((r) => blockIdOf(r.beforeNode) === null) &&
        addedRun.every((a) => blockIdOf(a.afterNode) === null)
          ? Math.min(removedRun.length, addedRun.length)
          : 0;
      for (let p = 0; p < pairs; p += 1) {
        hunks.push({
          afterIndex: addedRun[p].afterIndex,
          afterNode: addedRun[p].afterNode,
          beforeIndex: removedRun[p].beforeIndex,
          beforeNode: removedRun[p].beforeNode,
          kind: 'modified',
        });
      }
      for (let p = pairs; p < removedRun.length; p += 1) {
        hunks.push(removedRun[p]);
      }
      for (let p = pairs; p < addedRun.length; p += 1) {
        hunks.push(addedRun[p]);
      }
      removedRun.length = 0;
      addedRun.length = 0;
    };
    const removedRun: DiffHunk[] = [];
    const addedRun: DiffHunk[] = [];
    let i = 0;
    let j = 0;
    while (i < bLen || j < aLen) {
      const w = i < bLen && j < aLen ? matchWeight(i, j) : 0;
      if (w > 0 && dp[i * stride + j] === dp[(i + 1) * stride + (j + 1)] + w) {
        flushGap(removedRun, addedRun);
        if (w < 3) {
          hunks.push({
            afterIndex: prefix + j,
            afterNode: after[prefix + j],
            beforeIndex: prefix + i,
            beforeNode: before[prefix + i],
            kind: 'modified',
          });
        }
        i += 1;
        j += 1;
      } else if (
        j < aLen &&
        (i === bLen || dp[i * stride + (j + 1)] >= dp[(i + 1) * stride + j])
      ) {
        addedRun.push({
          afterIndex: prefix + j,
          afterNode: after[prefix + j],
          beforeIndex: prefix + i,
          kind: 'added',
        });
        j += 1;
      } else {
        removedRun.push({
          afterIndex: prefix + j,
          beforeIndex: prefix + i,
          beforeNode: before[prefix + i],
          kind: 'removed',
        });
        i += 1;
      }
    }
    flushGap(removedRun, addedRun);
    return hunks;
  }

  const max = Math.max(bLen, aLen);
  for (let k = 0; k < max; k += 1) {
    const b = k < bLen ? before[prefix + k] : undefined;
    const a = k < aLen ? after[prefix + k] : undefined;
    if (b === undefined && a !== undefined) {
      hunks.push({
        afterIndex: prefix + k,
        afterNode: a,
        beforeIndex: prefix + k,
        kind: 'added',
      });
    } else if (a === undefined && b !== undefined) {
      hunks.push({
        afterIndex: prefix + k,
        beforeIndex: prefix + k,
        beforeNode: b,
        kind: 'removed',
      });
    } else if (b !== undefined && a !== undefined && !sameValue(b, a)) {
      const bId = blockIdOf(b);
      const aId = blockIdOf(a);
      if (bId && aId && bId !== aId) {
        hunks.push(
          {
            afterIndex: prefix + k,
            beforeIndex: prefix + k,
            beforeNode: b,
            kind: 'removed',
          },
          {
            afterIndex: prefix + k,
            afterNode: a,
            beforeIndex: prefix + k,
            kind: 'added',
          }
        );
      } else {
        hunks.push({
          afterIndex: prefix + k,
          afterNode: a,
          beforeIndex: prefix + k,
          beforeNode: b,
          kind: 'modified',
        });
      }
    }
  }
  return hunks;
}

/** Detects block-level three-way conflicts across base, left, and right node lists. */
export function detectThreeWayConflicts(
  base: readonly Descendant[],
  left: readonly Descendant[],
  right: readonly Descendant[]
): ThreeWayConflictHunk[] {
  const conflicts: ThreeWayConflictHunk[] = [];
  const max = Math.max(base.length, left.length, right.length);
  for (let i = 0; i < max; i += 1) {
    const bNode = base[i];
    const lNode = left[i];
    const rNode = right[i];
    const leftChanged = !sameValue(bNode, lNode);
    const rightChanged = !sameValue(bNode, rNode);
    if (leftChanged && rightChanged && !sameValue(lNode, rNode)) {
      conflicts.push({
        baseText: bNode ? getPlainText([bNode]) : '',
        index: i,
        leftText: lNode ? getPlainText([lNode]) : '',
        rightText: rNode ? getPlainText([rNode]) : '',
      });
    }
  }
  return conflicts;
}

function applySelectedRootChanges(
  beforeNodes: readonly Descendant[],
  afterNodes: readonly Descendant[],
  selectedChanges: readonly ComparedChange[]
): Descendant[] {
  if (selectedChanges.length === 0) {
    return beforeNodes.map((node) => cloneValue(node));
  }
  const beforeOffsets = computeBlockTokenOffsets(beforeNodes);
  const afterOffsets = computeBlockTokenOffsets(afterNodes);
  const resolveMeta = (change: ComparedChange): ChangeBlockMeta => {
    const known = changeBlockMeta.get(change);
    if (known) return known;
    const isMove = change.effects.some((effect) => effect.kind === 'move');
    const bRange = spansToBlockRange(beforeOffsets, change.before);
    const aRange = spansToBlockRange(afterOffsets, change.after);
    const beforeCount = bRange ? bRange[1] - bRange[0] : 0;
    const beforeIndex = bRange
      ? bRange[0]
      : Math.min(aRange ? aRange[0] : beforeNodes.length, beforeNodes.length);
    const afterCount = aRange ? aRange[1] - aRange[0] : 0;
    const afterIndex = aRange ? aRange[0] : afterNodes.length;
    const targetBeforeIndex = isMove
      ? Math.min(
          afterIndex > beforeIndex ? afterIndex + beforeCount : afterIndex,
          beforeNodes.length
        )
      : undefined;
    return {
      afterCount,
      afterIndex,
      beforeCount,
      beforeIndex,
      ...(isMove ? { isMove: true, targetBeforeIndex } : {}),
    };
  };

  const slots: Descendant[][] = beforeNodes.map((node) => [cloneValue(node)]);
  const gaps: Array<
    Array<{ readonly afterIndex: number; readonly nodes: Descendant[] }>
  > = Array.from({ length: beforeNodes.length + 1 }, () => []);

  for (const change of selectedChanges) {
    const meta = resolveMeta(change);
    const inserted =
      meta.afterCount > 0
        ? afterNodes
            .slice(meta.afterIndex, meta.afterIndex + meta.afterCount)
            .map((node) => cloneValue(node))
        : [];

    if (meta.isMove) {
      const srcStart = Math.max(0, Math.min(meta.beforeIndex, slots.length));
      const srcEnd = Math.min(srcStart + meta.beforeCount, slots.length);
      for (let i = srcStart; i < srcEnd; i += 1) {
        slots[i] = [];
      }
      const gapIdx = Math.max(
        0,
        Math.min(meta.targetBeforeIndex ?? meta.afterIndex, beforeNodes.length)
      );
      if (inserted.length > 0) {
        gaps[gapIdx].push({ afterIndex: meta.afterIndex, nodes: inserted });
      }
      continue;
    }

    if (meta.beforeCount === 0) {
      const gapIdx = Math.max(
        0,
        Math.min(meta.beforeIndex, beforeNodes.length)
      );
      if (inserted.length > 0) {
        gaps[gapIdx].push({ afterIndex: meta.afterIndex, nodes: inserted });
      }
      continue;
    }

    const start = Math.max(0, Math.min(meta.beforeIndex, slots.length));
    const end = Math.min(start + meta.beforeCount, slots.length);
    if (start < slots.length) {
      slots[start] = inserted;
      for (let i = start + 1; i < end; i += 1) {
        slots[i] = [];
      }
    } else if (inserted.length > 0) {
      gaps[beforeNodes.length].push({
        afterIndex: meta.afterIndex,
        nodes: inserted,
      });
    }
  }

  const result: Descendant[] = [];
  for (let i = 0; i <= beforeNodes.length; i += 1) {
    const gapItems = gaps[i];
    if (gapItems.length > 1) {
      gapItems.sort((a, b) => a.afterIndex - b.afterIndex);
    }
    for (const item of gapItems) {
      result.push(...item.nodes);
    }
    if (i < beforeNodes.length) {
      result.push(...slots[i]);
    }
  }
  return result;
}

/** Validates selected comparison changes and builds an applicable prepared diff. */
export function prepareDiff<
  V extends readonly Descendant[] = readonly Descendant[],
>(input: PrepareDiffInput<V>): PrepareDiffResult<V> {
  const { comparison, groupIds } = input;
  if (!comparison || typeof comparison !== 'object') {
    return Object.freeze({ kind: 'blocked', reason: 'comparison' });
  }
  const allIds = new Set(comparison.changes.map((c) => c.id));
  const selectedIds = groupIds ?? [...allIds];
  if (
    new Set(selectedIds).size !== selectedIds.length ||
    selectedIds.some((id) => !allIds.has(id))
  ) {
    return Object.freeze({ kind: 'blocked', reason: 'selection' });
  }
  const isEmpty = selectedIds.length === 0 || comparison.change.empty;
  let targetDoc: ComparisonDocument<V>;
  if (isEmpty) {
    targetDoc = comparison.before.document;
  } else if (selectedIds.length === comparison.changes.length) {
    targetDoc = comparison.after.document;
  } else {
    const selectedSet = new Set(selectedIds);
    const beforeChildren = comparison.before.document.children;
    const afterChildren = comparison.after.document.children;
    const beforeRoots = comparison.before.document.roots ?? {};
    const afterRoots = comparison.after.document.roots ?? {};
    const nextRoots: Record<string, readonly Descendant[]> = Object.create(
      null
    ) as Record<string, readonly Descendant[]>;
    for (const [k, v] of Object.entries(beforeRoots)) {
      if (!isSafeObjectKey(k)) continue;
      nextRoots[k] = v.map((n) => cloneValue(n));
    }

    const selectedMainChanges: ComparedChange[] = [];
    const selectedNamedRootChanges = new Map<string, ComparedChange[]>();
    for (const change of comparison.changes) {
      if (!selectedSet.has(change.id)) continue;
      const rootName = change.before[0]?.root ?? change.after[0]?.root ?? null;
      if (rootName === null) {
        selectedMainChanges.push(change);
        continue;
      }
      if (!isSafeObjectKey(rootName)) continue;
      let bucket = selectedNamedRootChanges.get(rootName);
      if (!bucket) {
        bucket = [];
        selectedNamedRootChanges.set(rootName, bucket);
      }
      bucket.push(change);
    }

    const nextChildren = applySelectedRootChanges(
      beforeChildren,
      afterChildren,
      selectedMainChanges
    );

    for (const [rootName, rootChanges] of selectedNamedRootChanges) {
      if (
        rootChanges.some((c) =>
          c.effects.some((effect) => effect.kind === 'root-delete')
        ) ||
        (!Object.hasOwn(afterRoots, rootName) &&
          rootChanges.some((c) => c.before.length > 0 && c.after.length === 0))
      ) {
        delete nextRoots[rootName];
        continue;
      }
      if (
        rootChanges.some((c) =>
          c.effects.some((effect) => effect.kind === 'root-create')
        )
      ) {
        if (Object.hasOwn(afterRoots, rootName)) {
          nextRoots[rootName] = afterRoots[rootName].map((n) => cloneValue(n));
        }
        continue;
      }
      nextRoots[rootName] = applySelectedRootChanges(
        readRootNodes(beforeRoots, rootName),
        readRootNodes(afterRoots, rootName),
        rootChanges
      );
    }

    targetDoc = Object.freeze({
      ...comparison.before.document,
      children: Object.freeze(nextChildren) as unknown as V,
      ...(Object.keys(nextRoots).length > 0
        ? { roots: Object.freeze(nextRoots) }
        : {}),
    });
  }
  const diff = createPreparedDiffHandle<V>(
    comparison.before,
    targetDoc,
    isEmpty
  );
  return Object.freeze({ diff, kind: 'ready' });
}

/** Applies a prepared diff to an editor while checking freshness and write policy. */
export function applyDiff<
  V extends readonly Descendant[] = readonly Descendant[],
>(input: ApplyDiffInput<V>): Promise<ApplyDiffResult> {
  const payload = preparedDiffPayloads.get(input.diff);
  if (!payload) {
    return Promise.resolve(
      Object.freeze({ kind: 'blocked', reason: 'invalid-diff' })
    );
  }
  if (payload.empty) {
    return Promise.resolve(Object.freeze({ kind: 'unchanged' }));
  }
  const { editor } = input;
  if (editor.state.readOnly) {
    return Promise.resolve(
      Object.freeze({ kind: 'blocked', reason: 'write-policy' })
    );
  }
  const liveValue = valueGet(editor);
  if (
    !sameValue(liveValue.children, payload.before.document.children) ||
    !sameValue(liveValue.roots ?? {}, payload.before.document.roots ?? {})
  ) {
    return Promise.resolve(
      Object.freeze({ kind: 'stale', reason: 'document' })
    );
  }
  const nextChildren = payload.after.children.map((n) => cloneValue(n));
  const curLen = blockCount(editor);
  const prevRoots = liveValue.roots ?? {};
  const nextRoots = payload.after.roots ?? {};
  const commit = editor.tx((tx) => {
    if (curLen > 0) {
      nodesReplaceChildren(tx, [], { at: [], count: curLen, index: 0 });
    }
    if (nextChildren.length > 0) nodesInsert(tx, nextChildren, { at: [0] });
    for (const rootName of Object.keys(prevRoots)) {
      if (!Object.hasOwn(nextRoots, rootName)) {
        tx.deleteRoot(rootName);
      }
    }
    for (const [rootName, nodes] of Object.entries(nextRoots)) {
      const prevRoot = Object.hasOwn(prevRoots, rootName)
        ? prevRoots[rootName]
        : undefined;
      if (!sameValue(prevRoot, nodes)) {
        tx.createRoot(
          rootName,
          nodes.map((n) => cloneValue(n))
        );
      }
    }
  });
  if (!commit) {
    return Promise.resolve(
      Object.freeze({ kind: 'blocked', reason: 'write-policy' })
    );
  }
  return Promise.resolve(Object.freeze({ kind: 'applied' }));
}
