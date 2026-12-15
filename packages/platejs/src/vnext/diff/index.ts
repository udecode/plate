import { type Descendant, getPlainText, sameValue } from '../core';

export interface DiffHunk {
  readonly afterIndex: number;
  readonly afterNode?: Descendant;
  readonly beforeIndex: number;
  readonly beforeNode?: Descendant;
  readonly kind: 'added' | 'modified' | 'removed';
}

export interface ConflictHunk {
  readonly baseText: string;
  readonly index: number;
  readonly leftText: string;
  readonly rightText: string;
}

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

  if (bLen * aLen <= 250_000) {
    const dp = new Int32Array((bLen + 1) * (aLen + 1));
    const stride = aLen + 1;
    for (let i = bLen - 1; i >= 0; i -= 1) {
      for (let j = aLen - 1; j >= 0; j -= 1) {
        if (sameValue(before[prefix + i], after[prefix + j])) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < bLen || j < aLen) {
      if (
        i < bLen &&
        j < aLen &&
        sameValue(before[prefix + i], after[prefix + j])
      ) {
        i += 1;
        j += 1;
      } else if (
        j < aLen &&
        (i === bLen || dp[i * stride + (j + 1)] >= dp[(i + 1) * stride + j])
      ) {
        hunks.push({
          afterIndex: prefix + j,
          afterNode: after[prefix + j],
          beforeIndex: prefix + i,
          kind: 'added',
        });
        j += 1;
      } else {
        hunks.push({
          afterIndex: prefix + j,
          beforeIndex: prefix + i,
          beforeNode: before[prefix + i],
          kind: 'removed',
        });
        i += 1;
      }
    }
    // Coalesce adjacent removed+added (or added+removed) pairs at same position into modified hunks
    const coalesced: DiffHunk[] = [];
    for (let k = 0; k < hunks.length; k += 1) {
      const cur = hunks[k];
      const nxt = hunks[k + 1];
      if (
        nxt &&
        cur.kind === 'removed' &&
        nxt.kind === 'added' &&
        cur.afterIndex === nxt.afterIndex
      ) {
        coalesced.push({
          afterIndex: nxt.afterIndex,
          afterNode: nxt.afterNode,
          beforeIndex: cur.beforeIndex,
          beforeNode: cur.beforeNode,
          kind: 'modified',
        });
        k += 1;
      } else if (
        nxt &&
        cur.kind === 'added' &&
        nxt.kind === 'removed' &&
        cur.beforeIndex === nxt.beforeIndex
      ) {
        coalesced.push({
          afterIndex: cur.afterIndex,
          afterNode: cur.afterNode,
          beforeIndex: nxt.beforeIndex,
          beforeNode: nxt.beforeNode,
          kind: 'modified',
        });
        k += 1;
      } else {
        coalesced.push(cur);
      }
    }
    return coalesced;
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
      hunks.push({
        afterIndex: prefix + k,
        afterNode: a,
        beforeIndex: prefix + k,
        beforeNode: b,
        kind: 'modified',
      });
    }
  }
  return hunks;
}

export function detectThreeWayConflicts(
  base: readonly Descendant[],
  left: readonly Descendant[],
  right: readonly Descendant[]
): ConflictHunk[] {
  const conflicts: ConflictHunk[] = [];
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
