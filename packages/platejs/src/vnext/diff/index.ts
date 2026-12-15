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
  const hunks: DiffHunk[] = [];
  const max = Math.max(before.length, after.length);
  for (let i = 0; i < max; i += 1) {
    const b = before[i];
    const a = after[i];
    if (b === undefined && a !== undefined) {
      hunks.push({
        afterIndex: i,
        afterNode: a,
        beforeIndex: i,
        kind: 'added',
      });
    } else if (a === undefined && b !== undefined) {
      hunks.push({
        afterIndex: i,
        beforeIndex: i,
        beforeNode: b,
        kind: 'removed',
      });
    } else if (b !== undefined && a !== undefined && !sameValue(b, a)) {
      hunks.push({
        afterIndex: i,
        afterNode: a,
        beforeIndex: i,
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
    const bText = base[i] ? getPlainText([base[i]]) : '';
    const lText = left[i] ? getPlainText([left[i]]) : '';
    const rText = right[i] ? getPlainText([right[i]]) : '';
    if (lText !== bText && rText !== bText && lText !== rText) {
      conflicts.push({
        baseText: bText,
        index: i,
        leftText: lText,
        rightText: rText,
      });
    }
  }
  return conflicts;
}
