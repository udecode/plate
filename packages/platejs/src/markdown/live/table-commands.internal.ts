import {
  blockCount,
  type Editor,
  type ElementNode,
  getEditorReadOnlyState,
  getEditorViewingState,
  nodesInsert,
  nodeText,
  nodeTexts,
  type Path,
  type Point,
  rangeEdges,
  rangeIsCollapsed,
  selectionGet,
  selectionSet,
  textDeleteAt,
  type Transaction,
} from '../../core';
import {
  blockElementAt,
  ensureDocScanCache,
  getPointOffsetInBlock,
} from './doc-cache.internal';
import {
  findTableCellIndex,
  getTableCells,
  hasUnescapedPipe,
  isGfmTableDelimiterRow,
  makeEmptyTableRow,
} from './table.internal';
import {
  type DocScanCache,
  firstLineOf,
  INITIAL_BLOCK_STATE,
  type LiveMarkdownMode,
  resolveOptions,
  type TableCellSpan,
} from './types.internal';

type TableBlockKind = 'delimiter' | 'header' | 'none' | 'row';

export function toBlockPoint(
  block: ElementNode,
  blockPath: Path,
  blockOffset: number
): Point {
  let offset = blockOffset;
  let path: Path = [0];
  for (const [node, textPath] of nodeTexts(block)) {
    path = textPath;
    if (offset <= node.text.length) break;
    offset -= node.text.length;
  }
  return { offset, path: [...blockPath, ...path] };
}

export function isEditableLiveMarkdown(
  editor: Editor,
  getMode: (ed: Editor) => LiveMarkdownMode,
  liveOnly = false
): boolean {
  const mode = getMode(editor);
  return (
    (liveOnly ? mode === 'live' : mode !== 'read') &&
    !getEditorReadOnlyState(editor) &&
    !getEditorViewingState(editor)
  );
}

function getTableBlockKind(
  target: Editor | Transaction,
  cache: DocScanCache,
  blockIndex: number,
  root: string | undefined
): TableBlockKind {
  const block = blockElementAt(target, blockIndex, root);
  if (!block) return 'none';
  const text = nodeText(block);
  if (text.includes('\n')) return 'none';
  const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
  if (stateBefore.inFence || stateBefore.inMathBlock) return 'none';
  if (stateBefore.inTable) {
    if (isGfmTableDelimiterRow(text)) return 'delimiter';
    if (text.trim().length > 0 && hasUnescapedPipe(text)) return 'row';
  }
  const nextBlock = blockElementAt(target, blockIndex + 1, root);
  const nextFirst = nextBlock ? firstLineOf(nodeText(nextBlock)) : '';
  return text.trim().length > 0 &&
    hasUnescapedPipe(text) &&
    isGfmTableDelimiterRow(nextFirst)
    ? 'header'
    : 'none';
}

function insertEmptyTableRow(
  tx: Transaction,
  blockType: string,
  atIndex: number,
  colCount: number,
  root: string | undefined
): void {
  nodesInsert(
    tx,
    { children: [{ text: makeEmptyTableRow(colCount) }], type: blockType },
    { at: [atIndex], root }
  );
  selectionSet(tx, {
    anchor: { offset: 2, path: [atIndex, 0] },
    focus: { offset: 2, path: [atIndex, 0] },
    root,
  });
}

function stepPastDelimiters(
  editor: Editor,
  cache: DocScanCache,
  startIdx: number,
  direction: -1 | 1,
  total: number,
  root: string | undefined
): number {
  let idx = startIdx;
  while (
    idx >= 0 &&
    idx < total &&
    getTableBlockKind(editor, cache, idx, root) === 'delimiter'
  ) {
    idx += direction;
  }
  return idx;
}

export function handleTableInsertBreak(
  activeTx: Transaction,
  block: ElementNode,
  blockIndex: number,
  text: string,
  cache: DocScanCache,
  root: string | undefined
): boolean {
  const kind = getTableBlockKind(activeTx, cache, blockIndex, root);
  if (kind === 'none') return false;
  const cells = getTableCells(text);
  if (!cells.length) return false;

  if (kind === 'header' || kind === 'delimiter') {
    const bodyIdx = kind === 'header' ? blockIndex + 2 : blockIndex + 1;
    const bodyBlock = blockElementAt(activeTx, bodyIdx, root);
    if (bodyBlock && hasUnescapedPipe(nodeText(bodyBlock))) {
      const pt = toBlockPoint(
        bodyBlock,
        [bodyIdx],
        getTableCells(nodeText(bodyBlock))[0]?.caret ?? 0
      );
      selectionSet(activeTx, { anchor: pt, focus: pt, root });
      return true;
    }
    insertEmptyTableRow(activeTx, block.type, bodyIdx, cells.length, root);
    return true;
  }

  if (cells.every((c) => c.empty)) {
    textDeleteAt(
      activeTx,
      toBlockPoint(block, [blockIndex], 0),
      text.length,
      root
    );
    selectionSet(activeTx, {
      anchor: { offset: 0, path: [blockIndex, 0] },
      focus: { offset: 0, path: [blockIndex, 0] },
      root,
    });
    return true;
  }
  insertEmptyTableRow(activeTx, block.type, blockIndex + 1, cells.length, root);
  return true;
}

export function handleTableTab(
  editor: Editor,
  anchor: Point,
  block: ElementNode,
  blockIndex: number,
  shift: boolean,
  cache: DocScanCache,
  root: string | undefined
): boolean {
  const kind = getTableBlockKind(editor, cache, blockIndex, root);
  if (kind !== 'header' && kind !== 'row') return false;
  const cells = getTableCells(nodeText(block));
  if (!cells.length) return false;

  const ci = findTableCellIndex(cells, getPointOffsetInBlock(block, anchor));
  const selectPoint = (pt: Point) => {
    editor.tx((tx) => {
      selectionSet(tx, { anchor: pt, focus: pt, root });
    });
    return true;
  };

  if (!shift) {
    if (ci + 1 < cells.length) {
      return selectPoint(
        toBlockPoint(block, [blockIndex], cells[ci + 1].caret)
      );
    }
    const total = blockCount(editor, root);
    const maybeDelim = blockElementAt(editor, blockIndex + 1, root);
    const nextIdx =
      maybeDelim && isGfmTableDelimiterRow(nodeText(maybeDelim))
        ? blockIndex + 2
        : blockIndex + 1;
    const nextRow =
      nextIdx < total ? blockElementAt(editor, nextIdx, root) : null;
    if (nextRow && hasUnescapedPipe(nodeText(nextRow))) {
      return selectPoint(
        toBlockPoint(
          nextRow,
          [nextIdx],
          getTableCells(nodeText(nextRow))[0]?.caret ?? 0
        )
      );
    }
    editor.tx((tx) => {
      insertEmptyTableRow(tx, block.type, nextIdx, cells.length, root);
    });
    return true;
  }

  if (ci > 0) {
    return selectPoint(toBlockPoint(block, [blockIndex], cells[ci - 1].caret));
  }
  // Header cell 0 is the first cell of the table; never jump into preceding non-table blocks.
  if (kind === 'header') return true;

  const maybePrevDelim =
    blockIndex > 0 ? blockElementAt(editor, blockIndex - 1, root) : null;
  const skippedDelimiter = Boolean(
    maybePrevDelim && isGfmTableDelimiterRow(nodeText(maybePrevDelim))
  );
  const prevIdx = blockIndex - (skippedDelimiter ? 2 : 1);
  const prevRow = prevIdx >= 0 ? blockElementAt(editor, prevIdx, root) : null;
  if (
    prevRow &&
    (skippedDelimiter || cache.statesBefore[prevIdx]?.inTable) &&
    hasUnescapedPipe(nodeText(prevRow))
  ) {
    const prevText = nodeText(prevRow);
    const lastCell = getTableCells(prevText).at(-1);
    return selectPoint(
      toBlockPoint(prevRow, [prevIdx], lastCell?.caret ?? prevText.length)
    );
  }
  return true;
}

function hasVisualLineInElement(
  event: unknown,
  selector: string,
  direction: -1 | 1
): boolean {
  const target =
    event && typeof event === 'object' && 'target' in event
      ? (event as { readonly target?: unknown }).target
      : undefined;
  if (!target || typeof target !== 'object' || !('ownerDocument' in target)) {
    return false;
  }
  const doc = (target as Node).ownerDocument;
  const domSel = doc?.defaultView?.getSelection?.();
  if (!doc || !domSel?.focusNode) return false;
  const focusEl =
    domSel.focusNode.nodeType === 1
      ? (domSel.focusNode as Element)
      : domSel.focusNode.parentElement;
  const container = focusEl?.closest(selector);
  if (!container) return false;

  const focusRange = doc.createRange();
  try {
    focusRange.setStart(domSel.focusNode, domSel.focusOffset);
    focusRange.collapse(true);
  } catch {
    return false;
  }
  const caretRect = Array.from(focusRange.getClientRects()).findLast(
    (r) => r.height > 0
  );
  if (!caretRect) return false;

  const containerRange = doc.createRange();
  containerRange.selectNodeContents(container);
  return Array.from(containerRange.getClientRects()).some(
    (r) =>
      r.height > 0 &&
      r.width > 0 &&
      (direction > 0
        ? r.top >= caretRect.bottom - 2
        : r.bottom <= caretRect.top + 2)
  );
}

function targetTableCellOffset(
  cells: readonly TableCellSpan[],
  colIndex: number,
  relOffset: number
): number {
  const cell = cells[Math.min(colIndex, cells.length - 1)];
  if (!cell) return 0;
  return cell.empty
    ? cell.caret
    : cell.contentStart +
        Math.min(relOffset, cell.contentEnd - cell.contentStart);
}

export function handleLiveMarkdownVerticalArrow(
  editor: Editor,
  direction: -1 | 1,
  shift: boolean,
  getMode: (ed: Editor) => LiveMarkdownMode,
  event?: unknown
): boolean {
  if (!isEditableLiveMarkdown(editor, getMode, true)) return false;
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return false;
  const { root } = sel;
  const collapsed = rangeIsCollapsed(sel);
  const [start, end] = rangeEdges(sel);
  const origin = shift ? sel.focus : direction > 0 ? end : start;
  const blockIndex = origin.path[0];
  const block = blockElementAt(editor, blockIndex, root);
  if (!block) return false;

  const options = resolveOptions(editor);
  const [cache] = ensureDocScanCache(editor, root, options);
  const kind = getTableBlockKind(editor, cache, blockIndex, root);
  const skipDelimiter = options.reveal !== 'always';
  const total = blockCount(editor, root);

  const commitMove = (targetPt: Point) => {
    editor.tx((tx) => {
      selectionSet(tx, {
        anchor: shift ? sel.anchor : targetPt,
        focus: targetPt,
        root,
      });
    });
    return true;
  };

  if (kind === 'none') {
    if (
      direction !== -1 ||
      !skipDelimiter ||
      blockIndex < 1 ||
      getTableBlockKind(editor, cache, blockIndex - 1, root) !== 'delimiter' ||
      ((collapsed || shift) &&
        hasVisualLineInElement(event, '[data-editor-node="element"]', -1))
    ) {
      return false;
    }
    const targetIdx = stepPastDelimiters(
      editor,
      cache,
      blockIndex - 1,
      -1,
      total,
      root
    );
    const targetBlock =
      targetIdx >= 0 ? blockElementAt(editor, targetIdx, root) : null;
    if (!targetBlock) return false;
    const targetText = nodeText(targetBlock);
    const targetKind = getTableBlockKind(editor, cache, targetIdx, root);
    const targetOffset =
      targetKind === 'header' || targetKind === 'row'
        ? targetTableCellOffset(
            getTableCells(targetText),
            0,
            getPointOffsetInBlock(block, origin)
          )
        : targetText.length;
    return commitMove(toBlockPoint(targetBlock, [targetIdx], targetOffset));
  }

  if (
    kind !== 'delimiter' &&
    (collapsed || shift) &&
    hasVisualLineInElement(
      event,
      '[data-live-markdown="table-cell"]',
      direction
    )
  ) {
    return false;
  }

  const text = nodeText(block);
  const cells = getTableCells(text);
  if (!cells.length) return false;
  const offset = getPointOffsetInBlock(block, origin);
  const ci = findTableCellIndex(cells, offset);
  const curCell = cells[ci];
  const relOffset =
    kind === 'delimiter' || curCell.empty
      ? 0
      : Math.max(
          0,
          Math.min(
            offset - curCell.contentStart,
            curCell.contentEnd - curCell.contentStart
          )
        );

  const targetIdx = skipDelimiter
    ? stepPastDelimiters(
        editor,
        cache,
        blockIndex + direction,
        direction,
        total,
        root
      )
    : blockIndex + direction;
  if (targetIdx < 0 || targetIdx >= total) {
    return commitMove(
      toBlockPoint(block, [blockIndex], direction > 0 ? text.length : 0)
    );
  }
  const targetBlock = blockElementAt(editor, targetIdx, root);
  if (!targetBlock) return false;
  const targetText = nodeText(targetBlock);
  const targetKind = getTableBlockKind(editor, cache, targetIdx, root);
  const targetOffset =
    targetKind !== 'none'
      ? targetTableCellOffset(getTableCells(targetText), ci, relOffset)
      : direction > 0
        ? 0
        : targetText.length;
  return commitMove(toBlockPoint(targetBlock, [targetIdx], targetOffset));
}
