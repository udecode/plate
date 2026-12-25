import {
  isElementNode,
  nodesById,
  textDelete,
  textInsert,
  type Transaction,
} from 'platejs';
import { diffWords, pointAtOffset, spansToHunks } from 'platejs/ai/artifacts';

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
    const entry = nodesById(tx, blockId);
    const point =
      entry && isElementNode(entry.node)
        ? pointAtOffset(entry.node, entry.path, offset)
        : null;

    return point ? { offset: point.offset, path: [...point.path] } : null;
  };

  for (const hunk of [...hunks].reverse()) {
    const start = pointAt(hunk.start);
    const end = pointAt(hunk.end);

    if (!start || !end) continue;
    if (hunk.end > hunk.start) {
      textDelete(tx, { at: { anchor: start, focus: end } });
    }
    if (hunk.insert) {
      const target = pointAt(insertAt === 'end' ? hunk.end : hunk.start);
      if (target) textInsert(tx, hunk.insert, { at: target });
    }
  }
}
