import { type Descendant, isElementNode, sameValue } from '../../core';

export interface DiffSegmentEntry {
  readonly blockId: string;
  readonly projectedNode: Descendant;
  readonly rawIndex: number;
}

export type BranchDiffOp =
  | {
      readonly blockId: string;
      readonly kind: 'delete';
      readonly rawIndex: number;
    }
  | {
      readonly anchorAfterBlockId?: string;
      readonly anchorBeforeBlockId?: string;
      readonly blockIds: readonly string[];
      readonly kind: 'insert';
      readonly nodes: readonly Descendant[];
      readonly rawIndex: number;
    }
  | {
      readonly blockId: string;
      readonly kind: 'replace';
      readonly node: Descendant;
      readonly rawIndex: number;
    };

const nonEmptyId = (node: Descendant | undefined): string | null =>
  node &&
  isElementNode(node) &&
  typeof node.id === 'string' &&
  node.id.length > 0
    ? node.id
    : null;

function uniqueIdIndex(
  nodes: readonly Descendant[],
  start: number,
  len: number
): Map<string, number> {
  const seen = new Map<string, number>();
  for (let i = 0; i < len; i += 1) {
    const id = nonEmptyId(nodes[start + i]);
    if (id) seen.set(id, seen.has(id) ? -1 : i);
  }
  for (const [id, idx] of seen) if (idx < 0) seen.delete(id);
  return seen;
}

function computeMiddleAnchors(
  segEntries: readonly DiffSegmentEntry[],
  segBranch: readonly Descendant[],
  pre: number,
  m: number,
  n: number
): Array<readonly [number, number]> {
  const oldNodes = segEntries.slice(pre, pre + m).map((e) => e.projectedNode);
  const oldIds = uniqueIdIndex(oldNodes, 0, m);
  const newIds = uniqueIdIndex(segBranch, pre, n);

  if (m * n > 250_000) {
    const out: Array<readonly [number, number]> = [];
    let lastJ = -1;
    for (const [id, oI] of oldIds) {
      const nI = newIds.get(id);
      if (nI !== undefined && nI > lastJ) {
        out.push([pre + oI, pre + nI]);
        lastJ = nI;
      }
    }
    return out;
  }

  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);
  const score = (i: number, j: number): number => {
    const a = oldNodes[i];
    if (sameValue(a, segBranch[pre + j])) return 1001;
    const id = nonEmptyId(a);
    return id && oldIds.get(id) === i && newIds.get(id) === j ? 1000 : 0;
  };
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      const s = score(i, j);
      dp[i * stride + j] = Math.max(
        dp[(i + 1) * stride + j],
        dp[i * stride + j + 1],
        s > 0 ? s + dp[(i + 1) * stride + j + 1] : 0
      );
    }
  }
  const pairs: Array<readonly [number, number]> = [];
  for (let i = 0, j = 0; i < m && j < n;) {
    const s = score(i, j);
    if (s > 0 && dp[i * stride + j] === s + dp[(i + 1) * stride + j + 1]) {
      pairs.push([pre + i, pre + j]);
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

/**
 * Computes positioned block-level delete, replace, and insert operations for a
 * visible segment using exact prefix/suffix trimming plus weighted LCS anchors.
 */
export function diffBlockSegment<TEntry extends DiffSegmentEntry, TError>(
  params: Readonly<{
    readonly allocateInsertBlockId: (node: Descendant, index: number) => string;
    readonly nextVisibleBlockId?: string;
    readonly onAffected: (blockId: string) => void;
    readonly ops: BranchDiffOp[];
    readonly segBranch: readonly Descendant[];
    readonly segEntries: readonly TEntry[];
    readonly segmentInsertRawIndex: number;
    readonly validateEntry: (entry: TEntry) => TError | null;
  }>
): TError | null {
  const {
    allocateInsertBlockId,
    nextVisibleBlockId,
    onAffected,
    ops,
    segBranch,
    segEntries,
    segmentInsertRawIndex,
    validateEntry,
  } = params;

  let pre = 0;
  const maxPre = Math.min(segEntries.length, segBranch.length);
  while (
    pre < maxPre &&
    sameValue(segEntries[pre].projectedNode, segBranch[pre])
  ) {
    pre += 1;
  }
  let suf = 0;
  const maxSuf = Math.min(segEntries.length - pre, segBranch.length - pre);
  while (
    suf < maxSuf &&
    sameValue(
      segEntries[segEntries.length - 1 - suf].projectedNode,
      segBranch[segBranch.length - 1 - suf]
    )
  ) {
    suf += 1;
  }

  const m = segEntries.length - pre - suf;
  const n = segBranch.length - pre - suf;
  if (m === 0 && n === 0) return null;

  const anchors: Array<readonly [number, number]> = [
    ...computeMiddleAnchors(segEntries, segBranch, pre, m, n),
    [segEntries.length - suf, segBranch.length - suf],
  ];
  const emitMutation = (entry: TEntry, node?: Descendant): TError | null => {
    const err = validateEntry(entry);
    if (err) return err;
    onAffected(entry.blockId);
    ops.push(
      node === undefined
        ? { blockId: entry.blockId, kind: 'delete', rawIndex: entry.rawIndex }
        : {
            blockId: entry.blockId,
            kind: 'replace',
            node,
            rawIndex: entry.rawIndex,
          }
    );
    return null;
  };

  let prevO = pre - 1;
  let prevN = pre - 1;
  let insertCounter = 0;
  for (const [curO, curN] of anchors) {
    const oStart = prevO + 1;
    const nStart = prevN + 1;
    const oldCount = curO - oStart;
    const newCount = curN - nStart;
    const pairCount = Math.min(oldCount, newCount);

    for (let k = 0; k < oldCount; k += 1) {
      const err = emitMutation(
        segEntries[oStart + k],
        k < pairCount ? segBranch[nStart + k] : undefined
      );
      if (err) return err;
    }

    if (newCount > pairCount) {
      const nodes = segBranch.slice(nStart + pairCount, curN);
      const blockIds = nodes.map((node) => {
        const id = allocateInsertBlockId(node, insertCounter);
        insertCounter += 1;
        onAffected(id);
        return id;
      });
      const nextEntry = curO < segEntries.length ? segEntries[curO] : undefined;
      const anchorAfterBlockId =
        pairCount > 0
          ? segEntries[oStart + pairCount - 1].blockId
          : oStart > 0
            ? segEntries[oStart - 1].blockId
            : undefined;
      const anchorBeforeBlockId = nextEntry
        ? nextEntry.blockId
        : nextVisibleBlockId;
      ops.push({
        ...(anchorAfterBlockId ? { anchorAfterBlockId } : {}),
        ...(anchorBeforeBlockId ? { anchorBeforeBlockId } : {}),
        blockIds,
        kind: 'insert',
        nodes,
        rawIndex: nextEntry
          ? nextEntry.rawIndex
          : pairCount > 0
            ? segEntries[oStart + pairCount - 1].rawIndex + 1
            : segmentInsertRawIndex,
      });
    }

    if (
      curO < segEntries.length - suf &&
      !sameValue(segEntries[curO].projectedNode, segBranch[curN])
    ) {
      const err = emitMutation(segEntries[curO], segBranch[curN]);
      if (err) return err;
    }
    prevO = curO;
    prevN = curN;
  }
  return null;
}
