import {
  blockCount,
  type Editor,
  type ElementNode,
  nodesInsert,
  nodeText,
  pathEquals,
  type Point,
  rangeEdges,
  rangeIsCollapsed,
  selectionGet,
  selectionSet,
  textDeleteAt,
  textInsertAt,
  type Transaction,
} from '../../core';
import {
  isClosingFence,
  type MatchedBlockPrefix,
  matchBlockPrefix,
} from './block-state.internal';
import {
  blockElementAt,
  ensureDocScanCache,
  getPointOffsetInBlock,
} from './doc-cache.internal';
import {
  handleTableInsertBreak,
  handleTableTab,
  isEditableLiveMarkdown,
  toBlockPoint,
} from './table-commands.internal';
import {
  type BlockParserState,
  FENCE_OPEN_RE,
  firstLineOf,
  INITIAL_BLOCK_STATE,
  type LiveMarkdownMode,
  resolveOptions,
} from './types.internal';

function stripOneIndent(ws: string): number {
  if (ws.startsWith('\t')) return 1;
  if (ws.startsWith('  ')) return 2;
  return ws.startsWith(' ') ? 1 : 0;
}

function peelOneQuoteLevel(prefix: string): number {
  return /(>[ \t]?)$/.exec(prefix)?.[1].length ?? 0;
}

function deleteRangeAndSetCaret(
  tx: Transaction,
  block: ElementNode,
  blockIndex: number,
  start: number,
  len: number,
  nextCaret: number,
  root: string | undefined
): boolean {
  textDeleteAt(tx, toBlockPoint(block, [blockIndex], start), len, root);
  const updated = blockElementAt(tx, blockIndex, root);
  const pt = updated
    ? toBlockPoint(updated, [blockIndex], nextCaret)
    : { offset: nextCaret, path: [blockIndex, 0] };
  selectionSet(tx, { anchor: pt, focus: pt, root });
  return true;
}

function outdentOrClearPrefix(
  tx: Transaction,
  block: ElementNode,
  blockIndex: number,
  prefix: MatchedBlockPrefix,
  root: string | undefined
): boolean {
  if (prefix.kind === 'heading') {
    return deleteRangeAndSetCaret(
      tx,
      block,
      blockIndex,
      0,
      prefix.prefixLen,
      0,
      root
    );
  }
  if (prefix.kind === 'blockquote') {
    const peel =
      prefix.depth > 1 ? peelOneQuoteLevel(prefix.prefix) : prefix.prefixLen;
    const start = prefix.depth > 1 ? prefix.prefixLen - peel : 0;
    return deleteRangeAndSetCaret(
      tx,
      block,
      blockIndex,
      start,
      peel,
      start,
      root
    );
  }
  const cut = stripOneIndent(prefix.indent);
  return deleteRangeAndSetCaret(
    tx,
    block,
    blockIndex,
    0,
    cut > 0 ? cut : prefix.prefixLen,
    cut > 0 ? prefix.prefixLen - cut : 0,
    root
  );
}

function hasMatchingClosingFence(
  tx: Transaction,
  afterIndex: number,
  fenceChar: '`' | '~',
  fenceLen: number,
  root: string | undefined
): boolean {
  const count = blockCount(tx, root);
  const probeState: BlockParserState = {
    ...INITIAL_BLOCK_STATE,
    fenceChar,
    fenceLen,
    inFence: true,
  };
  for (let i = afterIndex + 1; i < count; i += 1) {
    const b = blockElementAt(tx, i, root);
    if (!b) continue;
    const line = firstLineOf(nodeText(b));
    if (isClosingFence(line, probeState)) return true;
    if (FENCE_OPEN_RE.test(line)) return false;
  }
  return false;
}

function runWithTx(
  editor: Editor,
  tx: Transaction | undefined,
  fn: (t: Transaction) => boolean
): boolean {
  if (tx) return fn(tx);
  let handled = false;
  editor.tx((nextTx) => {
    handled = fn(nextTx);
  });
  return handled;
}

function isCollapsedBackwardCharTarget(
  at: unknown,
  sel: { readonly anchor: Point; readonly focus: Point }
): boolean {
  if (at === undefined) return true;
  if (!at || typeof at !== 'object') return false;
  const range = at as { readonly anchor?: Point; readonly focus?: Point };
  if (
    !range.anchor ||
    !range.focus ||
    !pathEquals(range.anchor.path, sel.anchor.path) ||
    !pathEquals(range.focus.path, sel.anchor.path)
  ) {
    return false;
  }
  const end = Math.max(range.anchor.offset, range.focus.offset);
  const start = Math.min(range.anchor.offset, range.focus.offset);
  return end === sel.anchor.offset && start >= 0 && start < end;
}

export function handleLiveMarkdownInsertBreak(
  editor: Editor,
  tx: Transaction | undefined,
  getMode: (ed: Editor) => LiveMarkdownMode
): boolean {
  if (!isEditableLiveMarkdown(editor, getMode)) return false;
  return runWithTx(editor, tx, (activeTx) => {
    const sel = activeTx.selection();
    if (!sel || sel.kind !== 'text' || !rangeIsCollapsed(sel)) return false;
    const { root } = sel;
    const blockIndex = sel.anchor.path[0];
    const block = blockElementAt(activeTx, blockIndex, root);
    if (!block) return false;
    const text = nodeText(block);
    const offset = getPointOffsetInBlock(block, sel.anchor);
    const hasSoftBreak = text.includes('\n');
    const firstLine = hasSoftBreak ? firstLineOf(text) : text;

    const [cache] = ensureDocScanCache(editor, root, resolveOptions(editor));
    const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
    if (stateBefore.inFence || stateBefore.inMathBlock) return false;

    if (!hasSoftBreak) {
      const fenceMatch = FENCE_OPEN_RE.exec(text);
      if (fenceMatch && offset === text.length) {
        const fenceRun = fenceMatch[1] ?? fenceMatch[3] ?? '```';
        const fenceChar: '`' | '~' = fenceRun.startsWith('~') ? '~' : '`';
        if (
          hasMatchingClosingFence(
            activeTx,
            blockIndex,
            fenceChar,
            fenceRun.length,
            root
          )
        ) {
          return false;
        }
        nodesInsert(
          activeTx,
          [
            { children: [{ text: '' }], type: block.type },
            { children: [{ text: fenceRun }], type: block.type },
          ],
          { at: [blockIndex + 1], root }
        );
        selectionSet(activeTx, {
          anchor: { offset: 0, path: [blockIndex + 1, 0] },
          focus: { offset: 0, path: [blockIndex + 1, 0] },
          root,
        });
        return true;
      }
      if (
        handleTableInsertBreak(activeTx, block, blockIndex, text, cache, root)
      ) {
        return true;
      }
    }

    const prefix = matchBlockPrefix(firstLine);
    if (!prefix || prefix.kind === 'heading') return false;

    if (!hasSoftBreak && text.length === prefix.prefixLen) {
      return outdentOrClearPrefix(activeTx, block, blockIndex, prefix, root);
    }
    if (offset < prefix.prefixLen) return false;

    const nextPrefix =
      prefix.kind === 'blockquote'
        ? prefix.prefix.endsWith(' ') || prefix.prefix.endsWith('\t')
          ? prefix.prefix
          : `${prefix.prefix} `
        : prefix.kind === 'task'
          ? `${prefix.indent}${prefix.bullet}${prefix.sp1}[ ]${prefix.sp2}`
          : prefix.kind === 'list-unordered'
            ? `${prefix.indent}${prefix.bullet}${prefix.sp}`
            : `${prefix.indent}${Number.parseInt(prefix.numToken.slice(0, -1), 10) + 1}${prefix.numToken.at(-1) ?? '.'}${prefix.sp}`;

    const tail = text.slice(offset);
    if (tail.length > 0) {
      textDeleteAt(
        activeTx,
        toBlockPoint(block, [blockIndex], offset),
        tail.length,
        root
      );
    }
    nodesInsert(
      activeTx,
      { children: [{ text: `${nextPrefix}${tail}` }], type: block.type },
      { at: [blockIndex + 1], root }
    );
    selectionSet(activeTx, {
      anchor: { offset: nextPrefix.length, path: [blockIndex + 1, 0] },
      focus: { offset: nextPrefix.length, path: [blockIndex + 1, 0] },
      root,
    });
    return true;
  });
}

export function handleLiveMarkdownBackspace(
  editor: Editor,
  tx: Transaction | undefined,
  input:
    | {
        readonly at?: unknown;
        readonly direction?: string;
        readonly unit?: string;
      }
    | undefined,
  getMode: (ed: Editor) => LiveMarkdownMode
): boolean {
  if (
    !isEditableLiveMarkdown(editor, getMode, true) ||
    input?.direction === 'forward' ||
    (input?.unit !== undefined && input.unit !== 'character')
  ) {
    return false;
  }
  return runWithTx(editor, tx, (activeTx) => {
    const sel = activeTx.selection();
    if (
      !sel ||
      sel.kind !== 'text' ||
      !rangeIsCollapsed(sel) ||
      !isCollapsedBackwardCharTarget(input?.at, sel)
    ) {
      return false;
    }
    const { root } = sel;
    const blockIndex = sel.anchor.path[0];
    const block = blockElementAt(activeTx, blockIndex, root);
    if (!block) return false;
    const text = nodeText(block);
    const offset = getPointOffsetInBlock(block, sel.anchor);
    if (offset <= 0 || text.slice(0, offset).includes('\n')) return false;

    const [cache] = ensureDocScanCache(editor, root, resolveOptions(editor));
    const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
    if (stateBefore.inFence || stateBefore.inMathBlock || stateBefore.inTable) {
      return false;
    }

    const prefix = matchBlockPrefix(text);
    return prefix && offset === prefix.prefixLen
      ? outdentOrClearPrefix(activeTx, block, blockIndex, prefix, root)
      : false;
  });
}

export function handleLiveMarkdownTab(
  editor: Editor,
  shift: boolean,
  getMode: (ed: Editor) => LiveMarkdownMode
): boolean {
  if (!isEditableLiveMarkdown(editor, getMode)) return false;
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return false;
  const { root } = sel;
  const [cache] = ensureDocScanCache(editor, root, resolveOptions(editor));

  if (rangeIsCollapsed(sel)) {
    const blockIndex = sel.anchor.path[0];
    const block = blockElementAt(editor, blockIndex, root);
    if (
      block &&
      handleTableTab(editor, sel.anchor, block, blockIndex, shift, cache, root)
    ) {
      return true;
    }
  }

  const [from, to] = rangeEdges(sel);
  const targets: number[] = [];
  for (let i = from.path[0]; i <= to.path[0]; i += 1) {
    const stateBefore = cache.statesBefore[i] ?? INITIAL_BLOCK_STATE;
    if (stateBefore.inFence || stateBefore.inMathBlock) continue;
    const blk = blockElementAt(editor, i, root);
    if (!blk) continue;
    const prefix = matchBlockPrefix(firstLineOf(nodeText(blk)));
    if (
      prefix &&
      (prefix.kind === 'task' ||
        prefix.kind === 'list-unordered' ||
        prefix.kind === 'list-ordered')
    ) {
      targets.push(i);
    }
  }
  if (!targets.length) return false;

  const anchorIdx = sel.anchor.path[0];
  const focusIdx = sel.focus.path[0];
  const anchorBlock = blockElementAt(editor, anchorIdx, root);
  const focusBlock = blockElementAt(editor, focusIdx, root);
  let anchorOff = anchorBlock
    ? getPointOffsetInBlock(anchorBlock, sel.anchor)
    : sel.anchor.offset;
  let focusOff = focusBlock
    ? getPointOffsetInBlock(focusBlock, sel.focus)
    : sel.focus.offset;

  editor.tx(
    (tx) => {
      for (const idx of targets) {
        const blk = blockElementAt(tx, idx, root);
        if (!blk) continue;
        let delta = 0;
        if (!shift) {
          textInsertAt(tx, toBlockPoint(blk, [idx], 0), '  ', root);
          delta = 2;
        } else {
          const cut = stripOneIndent(nodeText(blk));
          if (cut > 0) {
            textDeleteAt(tx, toBlockPoint(blk, [idx], 0), cut, root);
            delta = -cut;
          }
        }
        if (idx === anchorIdx) anchorOff = Math.max(0, anchorOff + delta);
        if (idx === focusIdx) focusOff = Math.max(0, focusOff + delta);
      }
      const nextAnchorBlk = blockElementAt(tx, anchorIdx, root);
      const nextFocusBlk = blockElementAt(tx, focusIdx, root);
      selectionSet(tx, {
        anchor: nextAnchorBlk
          ? toBlockPoint(nextAnchorBlk, [anchorIdx], anchorOff)
          : { offset: anchorOff, path: sel.anchor.path },
        focus: nextFocusBlk
          ? toBlockPoint(nextFocusBlk, [focusIdx], focusOff)
          : { offset: focusOff, path: sel.focus.path },
        root,
      });
    },
    { merge: false }
  );
  return true;
}
