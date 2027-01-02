import {
  byId,
  deleteRange,
  elementOf,
  insertText,
  point,
  type Transaction,
} from 'platejs';
import { diffWords, spansToHunks } from 'platejs/agent/artifacts';

export type PreviewViewTx = Transaction;

export type WordDiffHunk = Readonly<{
  end: number;
  insert: string;
  start: number;
}>;

export function plural(count: number, word: string, many = `${word}s`): string {
  return `${count} ${count === 1 ? word : many}`;
}

export function diffWordHunks(before: string, after: string): WordDiffHunk[] {
  return spansToHunks(diffWords(before, after)).map((hunk) => ({
    end: hunk.end,
    insert: hunk.insertText,
    start: hunk.start,
  }));
}

export function applyWordDiffHunks(
  tx: PreviewViewTx,
  blockId: string,
  hunks: readonly WordDiffHunk[],
  options?: { insertAt?: 'end' | 'start' }
): void {
  const insertAt = options?.insertAt ?? 'start';
  const pointAt = (offset: number) => {
    const key = byId(tx, blockId);
    const block = key ? elementOf(tx, key) : null;
    return block ? point(block.start + offset, block.root) : null;
  };

  for (const hunk of [...hunks].reverse()) {
    const start = pointAt(hunk.start);
    const end = pointAt(hunk.end);

    if (!start || !end) continue;
    if (hunk.end > hunk.start) {
      deleteRange(tx, { anchor: start, focus: end });
    }
    if (hunk.insert) {
      const target = pointAt(insertAt === 'end' ? hunk.end : hunk.start);
      if (target) {
        insertText(tx, hunk.insert, { anchor: target, focus: target });
      }
    }
  }
}
