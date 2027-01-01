import {
  ends,
  point,
  rangeOf,
  sliceOf,
  span,
  textblockAt,
  widthOf,
} from '../core/read';
import type { NodeJSON, Transaction } from '../core/types';
import { select } from '../core/verbs';
import type { InputIntent } from '../kernel/view';

/**
 * Edits a document of paragraphs, the only blocks of an editor without a plugin that adds others. Such a plugin brings
 * the commands of the core, which know about the rest, so a small editor does not download them.
 */
export function editParagraphs(intent: InputIntent, tx: Transaction): void {
  const range = rangeOf(tx.state.selection);
  if (!range) return;
  const { root, ...edges } = ends(range);
  let { from, to } = edges;
  const isCaret = from === to;
  const size = () => tx.state.doc.size(root);
  const blockAt = (pos: number) => textblockAt(tx.state, point(pos, root));
  const put = (children: readonly NodeJSON[]) => {
    if (from === to && !children.length) return;
    tx.step({
      kind: 'replace',
      range: span(from, to, root),
      insert: sliceOf(children),
      fit: 'fit',
    });
  };
  if (!from && to === size()) {
    // All of the document is selected, and an edit of that leaves one paragraph to go on in.
    put([{ type: 'paragraph', children: [{ text: '' }] }]);
    from = 1;
    to = 1;
  }
  const block = blockAt(from);
  if (!block) return;
  let children: readonly NodeJSON[] = [];
  const isBreak = intent.kind === 'break' && !intent.soft;
  if (intent.kind === 'paste') {
    const { openStart, value } = intent.slice;
    const [first, second] = value.children;
    // One open paragraph is a part of a line.
    children = (openStart && !second && first?.children) || value.children;
  } else if (intent.kind === 'delete') {
    if (isCaret) {
      // The text of the block beside this one is two positions away.
      const { backward } = intent;
      const beside = from + (backward ? -2 : 2);
      const isEdge = from === (backward ? block.start : block.end);
      if (!isEdge || beside < 1 || beside >= size() || !blockAt(beside)) return;
      if (backward) from = beside;
      else to = beside;
    }
  } else if (!isBreak) {
    // The marks of the text that this replaces, or else of the text before it.
    const first = from + (isCaret ? 0 : 1);
    const texts = block.node.children;
    let end = block.start;
    const near = texts.find(
      (each) => (end += widthOf(tx.state, each)) >= first
    );
    const text = intent.kind === 'insert' ? intent.text : '\n';
    children = [{ ...(near ?? texts.at(-1)), ...tx.state.storedMarks, text }];
  }
  const isBlocks = children.some(({ type }) => type);
  const isEnd = to === blockAt(to)?.end;
  // No edit changes what comes after the caret.
  let after = size() - to;
  put(isBlocks ? [] : children);
  if (isBreak || isBlocks) {
    const isStart = from === block.start;
    if (isBreak || !(isStart || isEnd)) {
      tx.step({ kind: 'split', at: point(from, root), depth: 1, props: {} });
    }
    if (isBlocks) {
      // Blocks go beside the block of the caret or between its halves, and take the place of an empty one.
      if (!isEnd) after += 2;
      from += isStart ? -1 : 1;
      to = isStart && isEnd ? from + 2 : from;
      put(children);
    }
  }
  select(tx, point(size() - after, root, -1));
}
