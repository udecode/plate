import {
  blockAt,
  blockCount,
  type Editor,
  type ElementNode,
  getEditorReadOnlyState,
  getEditorViewingState,
  isElementNode,
  nodesInsert,
  nodeText,
  nodeTexts,
  type Path,
  pathEquals,
  pathIsBefore,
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
  BLOCKQUOTE_RE,
  type BlockParserState,
  type DocScanCache,
  ensureDocScanCache,
  FENCE_OPEN_RE,
  firstLineOf,
  getTableCells,
  hasUnescapedPipe,
  HEADING_RE,
  INITIAL_BLOCK_STATE,
  isClosingFence,
  isGfmTableDelimiterRow,
  type LiveMarkdownMode,
  makeEmptyTableRow,
  ORDERED_LIST_RE,
  resolveOptions,
  TASK_RE,
  UNORDERED_LIST_RE,
} from './scanner.internal';

function toBlockPoint(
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

function toBlockOffset(block: ElementNode, point: Point): number {
  let { offset } = point;
  for (const [node, textPath] of nodeTexts(block)) {
    if (!pathIsBefore(textPath, point.path.slice(1))) break;
    offset += node.text.length;
  }
  return offset;
}

function stripOneIndent(ws: string): number {
  if (ws.startsWith('\t')) return 1;
  if (ws.startsWith('  ')) return 2;
  if (ws.startsWith(' ')) return 1;
  return 0;
}

function peelOneQuoteLevel(prefix: string): number {
  const m = /(>[ \t]?)$/.exec(prefix);
  return m ? m[1].length : 0;
}

function isEditableLiveMarkdown(
  editor: Editor,
  getMode: (ed: Editor) => LiveMarkdownMode
): boolean {
  return (
    getMode(editor) !== 'read' &&
    !getEditorReadOnlyState(editor) &&
    !getEditorViewingState(editor)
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
    const b = blockAt(tx, i, root);
    if (!b || !isElementNode(b)) continue;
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
  if (!range.anchor || !range.focus) return false;
  if (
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
    const block = blockAt(activeTx, blockIndex, root);
    if (!block || !isElementNode(block)) return false;
    const text = nodeText(block);
    const offset = toBlockOffset(block, sel.anchor);
    const hasSoftBreak = text.includes('\n');
    const firstLine = hasSoftBreak ? firstLineOf(text) : text;

    const options = resolveOptions(editor);
    const [cache] = ensureDocScanCache(editor, root, options);
    const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
    if (stateBefore.inFence || stateBefore.inMathBlock) return false;

    if (!hasSoftBreak) {
      const fenceMatch = FENCE_OPEN_RE.exec(text);
      if (fenceMatch && offset === text.length) {
        const fenceRun = fenceMatch[1] ?? fenceMatch[3] ?? '```';
        const fenceChar: '`' | '~' = fenceRun.startsWith('~') ? '~' : '`';
        if (
          !hasMatchingClosingFence(
            activeTx,
            blockIndex,
            fenceChar,
            fenceRun.length,
            root
          )
        ) {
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
        return false;
      }

      const nextBlock = blockAt(activeTx, blockIndex + 1, root);
      const nextFirst =
        nextBlock && isElementNode(nextBlock)
          ? firstLineOf(nodeText(nextBlock))
          : '';
      const isTableHeader =
        text.trim().length > 0 &&
        hasUnescapedPipe(text) &&
        isGfmTableDelimiterRow(nextFirst);
      const isTableDelimiter =
        stateBefore.inTable && isGfmTableDelimiterRow(text);
      const isTableRow =
        stateBefore.inTable && !isTableDelimiter && hasUnescapedPipe(text);

      if (isTableHeader || isTableDelimiter) {
        const cells = getTableCells(text);
        if (!cells.length) return false;
        const bodyIdx = isTableHeader ? blockIndex + 2 : blockIndex + 1;
        const bodyBlock = blockAt(activeTx, bodyIdx, root);
        if (
          bodyBlock &&
          isElementNode(bodyBlock) &&
          hasUnescapedPipe(nodeText(bodyBlock))
        ) {
          const bodyCells = getTableCells(nodeText(bodyBlock));
          const target = bodyCells[0]?.caret ?? 0;
          const pt = toBlockPoint(bodyBlock, [bodyIdx], target);
          selectionSet(activeTx, { anchor: pt, focus: pt, root });
          return true;
        }
        const rowText = makeEmptyTableRow(cells.length);
        nodesInsert(
          activeTx,
          { children: [{ text: rowText }], type: block.type },
          { at: [bodyIdx], root }
        );
        selectionSet(activeTx, {
          anchor: { offset: 2, path: [bodyIdx, 0] },
          focus: { offset: 2, path: [bodyIdx, 0] },
          root,
        });
        return true;
      }

      if (isTableRow) {
        const cells = getTableCells(text);
        if (!cells.length) return false;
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
        const rowText = makeEmptyTableRow(cells.length);
        nodesInsert(
          activeTx,
          { children: [{ text: rowText }], type: block.type },
          { at: [blockIndex + 1], root }
        );
        selectionSet(activeTx, {
          anchor: { offset: 2, path: [blockIndex + 1, 0] },
          focus: { offset: 2, path: [blockIndex + 1, 0] },
          root,
        });
        return true;
      }
    }

    const splitWithPrefix = (nextPrefix: string) => {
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
    };

    const clearOrOutdentList = (indent: string, prefixLen: number) => {
      const cut = stripOneIndent(indent);
      if (cut > 0) {
        textDeleteAt(activeTx, toBlockPoint(block, [blockIndex], 0), cut, root);
        const nextOff = Math.max(0, prefixLen - cut);
        const updated = blockAt(activeTx, blockIndex, root);
        const pt =
          updated && isElementNode(updated)
            ? toBlockPoint(updated, [blockIndex], nextOff)
            : { offset: nextOff, path: [blockIndex, 0] };
        selectionSet(activeTx, { anchor: pt, focus: pt, root });
        return true;
      }
      textDeleteAt(
        activeTx,
        toBlockPoint(block, [blockIndex], 0),
        prefixLen,
        root
      );
      selectionSet(activeTx, {
        anchor: { offset: 0, path: [blockIndex, 0] },
        focus: { offset: 0, path: [blockIndex, 0] },
        root,
      });
      return true;
    };

    const taskMatch = TASK_RE.exec(firstLine);
    if (taskMatch) {
      const [, indent, bullet, sp1, , sp2] = taskMatch;
      const prefixLen =
        indent.length + bullet.length + sp1.length + 3 + sp2.length;
      if (!hasSoftBreak && text.length === prefixLen) {
        return clearOrOutdentList(indent, prefixLen);
      }
      if (offset >= prefixLen) {
        return splitWithPrefix(`${indent}${bullet}${sp1}[ ]${sp2}`);
      }
      return false;
    }

    const ulMatch = UNORDERED_LIST_RE.exec(firstLine);
    if (ulMatch) {
      const [, indent, bullet, sp] = ulMatch;
      const prefixLen = indent.length + bullet.length + sp.length;
      if (!hasSoftBreak && text.length === prefixLen) {
        return clearOrOutdentList(indent, prefixLen);
      }
      if (offset >= prefixLen) {
        return splitWithPrefix(`${indent}${bullet}${sp}`);
      }
      return false;
    }

    const olMatch = ORDERED_LIST_RE.exec(firstLine);
    if (olMatch) {
      const [, indent, numToken, sp] = olMatch;
      const prefixLen = indent.length + numToken.length + sp.length;
      if (!hasSoftBreak && text.length === prefixLen) {
        return clearOrOutdentList(indent, prefixLen);
      }
      if (offset >= prefixLen) {
        const delim = numToken.at(-1) ?? '.';
        const nextNum = Number.parseInt(numToken.slice(0, -1), 10) + 1;
        return splitWithPrefix(`${indent}${nextNum}${delim}${sp}`);
      }
      return false;
    }

    const quoteMatch = BLOCKQUOTE_RE.exec(firstLine);
    if (quoteMatch) {
      const [, prefix] = quoteMatch;
      const prefixLen = prefix.length;
      if (!hasSoftBreak && text.length === prefixLen) {
        const depth = (prefix.match(/>/g) ?? []).length;
        const peel = depth > 1 ? peelOneQuoteLevel(prefix) : prefixLen;
        const delAt = depth > 1 ? prefixLen - peel : 0;
        textDeleteAt(
          activeTx,
          toBlockPoint(block, [blockIndex], delAt),
          peel,
          root
        );
        const nextOff = Math.max(0, prefixLen - peel);
        selectionSet(activeTx, {
          anchor: { offset: nextOff, path: [blockIndex, 0] },
          focus: { offset: nextOff, path: [blockIndex, 0] },
          root,
        });
        return true;
      }
      if (offset >= prefixLen) {
        const nextPrefix =
          prefix.endsWith(' ') || prefix.endsWith('\t') ? prefix : `${prefix} `;
        return splitWithPrefix(nextPrefix);
      }
      return false;
    }

    return false;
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
    getMode(editor) !== 'live' ||
    getEditorReadOnlyState(editor) ||
    getEditorViewingState(editor)
  ) {
    return false;
  }
  if (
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
    const block = blockAt(activeTx, blockIndex, root);
    if (!block || !isElementNode(block)) return false;
    const text = nodeText(block);
    const offset = toBlockOffset(block, sel.anchor);
    if (offset <= 0 || text.slice(0, offset).includes('\n')) return false;

    const options = resolveOptions(editor);
    const [cache] = ensureDocScanCache(editor, root, options);
    const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
    if (stateBefore.inFence || stateBefore.inMathBlock || stateBefore.inTable) {
      return false;
    }

    const deleteRange = (start: number, len: number, nextCaret: number) => {
      textDeleteAt(
        activeTx,
        toBlockPoint(block, [blockIndex], start),
        len,
        root
      );
      const updated = blockAt(activeTx, blockIndex, root);
      const pt =
        updated && isElementNode(updated)
          ? toBlockPoint(updated, [blockIndex], nextCaret)
          : { offset: nextCaret, path: [blockIndex, 0] };
      selectionSet(activeTx, { anchor: pt, focus: pt, root });
      return true;
    };

    const headingMatch = HEADING_RE.exec(text);
    if (headingMatch) {
      const prefixLen = headingMatch[1].length + headingMatch[2].length;
      if (offset === prefixLen) return deleteRange(0, prefixLen, 0);
      return false;
    }

    const taskMatch = TASK_RE.exec(text);
    if (taskMatch) {
      const [, indent, bullet, sp1, , sp2] = taskMatch;
      const prefixLen =
        indent.length + bullet.length + sp1.length + 3 + sp2.length;
      if (offset === prefixLen) {
        const cut = stripOneIndent(indent);
        return cut > 0
          ? deleteRange(0, cut, prefixLen - cut)
          : deleteRange(0, prefixLen, 0);
      }
      return false;
    }

    const ulMatch = UNORDERED_LIST_RE.exec(text);
    if (ulMatch) {
      const [, indent, bullet, sp] = ulMatch;
      const prefixLen = indent.length + bullet.length + sp.length;
      if (offset === prefixLen) {
        const cut = stripOneIndent(indent);
        return cut > 0
          ? deleteRange(0, cut, prefixLen - cut)
          : deleteRange(0, prefixLen, 0);
      }
      return false;
    }

    const olMatch = ORDERED_LIST_RE.exec(text);
    if (olMatch) {
      const [, indent, numToken, sp] = olMatch;
      const prefixLen = indent.length + numToken.length + sp.length;
      if (offset === prefixLen) {
        const cut = stripOneIndent(indent);
        return cut > 0
          ? deleteRange(0, cut, prefixLen - cut)
          : deleteRange(0, prefixLen, 0);
      }
      return false;
    }

    const quoteMatch = BLOCKQUOTE_RE.exec(text);
    if (quoteMatch) {
      const prefixLen = quoteMatch[1].length;
      if (offset === prefixLen) {
        const depth = (quoteMatch[1].match(/>/g) ?? []).length;
        if (depth > 1) {
          const peel = peelOneQuoteLevel(quoteMatch[1]);
          return deleteRange(prefixLen - peel, peel, prefixLen - peel);
        }
        return deleteRange(0, prefixLen, 0);
      }
      return false;
    }

    return false;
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
  const options = resolveOptions(editor);
  const [cache] = ensureDocScanCache(editor, root, options);

  if (rangeIsCollapsed(sel)) {
    const blockIndex = sel.anchor.path[0];
    const block = blockAt(editor, blockIndex, root);
    if (block && isElementNode(block)) {
      const text = nodeText(block);
      const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
      const nextBlock = blockAt(editor, blockIndex + 1, root);
      const nextFirst =
        nextBlock && isElementNode(nextBlock)
          ? firstLineOf(nodeText(nextBlock))
          : '';
      const isHeader =
        !stateBefore.inFence &&
        !stateBefore.inMathBlock &&
        text.trim().length > 0 &&
        hasUnescapedPipe(text) &&
        isGfmTableDelimiterRow(nextFirst);
      const isRow =
        stateBefore.inTable &&
        !isGfmTableDelimiterRow(text) &&
        hasUnescapedPipe(text);
      if (isHeader || isRow) {
        const cells = getTableCells(text);
        if (cells.length > 0) {
          const offset = toBlockOffset(block, sel.anchor);
          let ci = cells.findIndex(
            (c) => offset >= c.segStart && offset <= c.segEnd
          );
          if (ci === -1) {
            ci = offset <= cells[0].segStart ? 0 : cells.length - 1;
          }
          if (!shift) {
            if (ci + 1 < cells.length) {
              const pt = toBlockPoint(block, [blockIndex], cells[ci + 1].caret);
              editor.tx((tx) => {
                selectionSet(tx, { anchor: pt, focus: pt, root });
              });
              return true;
            }
            const total = blockCount(editor, root);
            let nextIdx = blockIndex + 1;
            if (nextIdx < total) {
              const maybeDelim = blockAt(editor, nextIdx, root);
              if (
                maybeDelim &&
                isElementNode(maybeDelim) &&
                isGfmTableDelimiterRow(nodeText(maybeDelim))
              ) {
                nextIdx += 1;
              }
            }
            const nextRow =
              nextIdx < total ? blockAt(editor, nextIdx, root) : null;
            if (
              nextRow &&
              isElementNode(nextRow) &&
              hasUnescapedPipe(nodeText(nextRow))
            ) {
              const nextCells = getTableCells(nodeText(nextRow));
              const pt = toBlockPoint(
                nextRow,
                [nextIdx],
                nextCells[0]?.caret ?? 0
              );
              editor.tx((tx) => {
                selectionSet(tx, { anchor: pt, focus: pt, root });
              });
              return true;
            }
            const rowText = makeEmptyTableRow(cells.length);
            editor.tx((tx) => {
              nodesInsert(
                tx,
                { children: [{ text: rowText }], type: block.type },
                { at: [nextIdx], root }
              );
              selectionSet(tx, {
                anchor: { offset: 2, path: [nextIdx, 0] },
                focus: { offset: 2, path: [nextIdx, 0] },
                root,
              });
            });
            return true;
          }

          if (ci > 0) {
            const pt = toBlockPoint(block, [blockIndex], cells[ci - 1].caret);
            editor.tx((tx) => {
              selectionSet(tx, { anchor: pt, focus: pt, root });
            });
            return true;
          }
          // Header cell 0 is the first cell of the table; never jump into preceding non-table blocks.
          if (isHeader && !isRow) return true;
          let prevIdx = blockIndex - 1;
          let skippedDelimiter = false;
          if (prevIdx >= 0) {
            const maybeDelim = blockAt(editor, prevIdx, root);
            if (
              maybeDelim &&
              isElementNode(maybeDelim) &&
              isGfmTableDelimiterRow(nodeText(maybeDelim))
            ) {
              prevIdx -= 1;
              skippedDelimiter = true;
            }
          }
          const prevRow = prevIdx >= 0 ? blockAt(editor, prevIdx, root) : null;
          const prevInSameTable =
            prevIdx >= 0 &&
            (skippedDelimiter || Boolean(cache.statesBefore[prevIdx]?.inTable));
          if (
            prevInSameTable &&
            prevRow &&
            isElementNode(prevRow) &&
            hasUnescapedPipe(nodeText(prevRow))
          ) {
            const prevCells = getTableCells(nodeText(prevRow));
            const lastCell = prevCells.at(-1);
            const pt = toBlockPoint(
              prevRow,
              [prevIdx],
              lastCell?.caret ?? nodeText(prevRow).length
            );
            editor.tx((tx) => {
              selectionSet(tx, { anchor: pt, focus: pt, root });
            });
            return true;
          }
          return true;
        }
      }
    }
  }

  const [from, to] = rangeEdges(sel);
  const targets: number[] = [];
  for (let i = from.path[0]; i <= to.path[0]; i += 1) {
    const stateBefore = cache.statesBefore[i] ?? INITIAL_BLOCK_STATE;
    if (stateBefore.inFence || stateBefore.inMathBlock) continue;
    const blk = blockAt(editor, i, root);
    if (!blk || !isElementNode(blk)) continue;
    const first = firstLineOf(nodeText(blk));
    if (
      TASK_RE.test(first) ||
      UNORDERED_LIST_RE.test(first) ||
      ORDERED_LIST_RE.test(first)
    ) {
      targets.push(i);
    }
  }
  if (!targets.length) return false;

  const anchorIdx = sel.anchor.path[0];
  const focusIdx = sel.focus.path[0];
  const anchorBlock = blockAt(editor, anchorIdx, root);
  const focusBlock = blockAt(editor, focusIdx, root);
  let anchorOff =
    anchorBlock && isElementNode(anchorBlock)
      ? toBlockOffset(anchorBlock, sel.anchor)
      : sel.anchor.offset;
  let focusOff =
    focusBlock && isElementNode(focusBlock)
      ? toBlockOffset(focusBlock, sel.focus)
      : sel.focus.offset;

  editor.tx(
    (tx) => {
      for (const idx of targets) {
        const blk = blockAt(tx, idx, root);
        if (!blk || !isElementNode(blk)) continue;
        const text = nodeText(blk);
        let delta = 0;
        if (!shift) {
          textInsertAt(tx, toBlockPoint(blk, [idx], 0), '  ', root);
          delta = 2;
        } else {
          const cut = stripOneIndent(text);
          if (cut > 0) {
            textDeleteAt(tx, toBlockPoint(blk, [idx], 0), cut, root);
            delta = -cut;
          }
        }
        if (idx === anchorIdx) anchorOff = Math.max(0, anchorOff + delta);
        if (idx === focusIdx) focusOff = Math.max(0, focusOff + delta);
      }
      const nextAnchorBlk = blockAt(tx, anchorIdx, root);
      const nextFocusBlk = blockAt(tx, focusIdx, root);
      const nextAnchor =
        nextAnchorBlk && isElementNode(nextAnchorBlk)
          ? toBlockPoint(nextAnchorBlk, [anchorIdx], anchorOff)
          : { offset: anchorOff, path: sel.anchor.path };
      const nextFocus =
        nextFocusBlk && isElementNode(nextFocusBlk)
          ? toBlockPoint(nextFocusBlk, [focusIdx], focusOff)
          : { offset: focusOff, path: sel.focus.path };
      selectionSet(tx, { anchor: nextAnchor, focus: nextFocus, root });
    },
    { merge: false }
  );
  return true;
}

type TableBlockKind = 'delimiter' | 'header' | 'none' | 'row';

function getTableBlockKind(
  editor: Editor,
  cache: DocScanCache,
  blockIndex: number,
  root: string | undefined
): TableBlockKind {
  const block = blockAt(editor, blockIndex, root);
  if (!block || !isElementNode(block)) return 'none';
  const text = nodeText(block);
  if (text.includes('\n')) return 'none';
  const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
  if (stateBefore.inFence || stateBefore.inMathBlock) return 'none';
  if (stateBefore.inTable) {
    if (isGfmTableDelimiterRow(text)) return 'delimiter';
    if (text.trim().length > 0 && hasUnescapedPipe(text)) return 'row';
  }
  const nextBlock = blockAt(editor, blockIndex + 1, root);
  const nextFirst =
    nextBlock && isElementNode(nextBlock)
      ? firstLineOf(nodeText(nextBlock))
      : '';
  if (
    text.trim().length > 0 &&
    hasUnescapedPipe(text) &&
    isGfmTableDelimiterRow(nextFirst)
  ) {
    return 'header';
  }
  return 'none';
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
  if (!doc) return false;
  const domSel = doc.defaultView?.getSelection?.();
  if (!domSel?.focusNode) return false;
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
  const rects = Array.from(containerRange.getClientRects()).filter(
    (r) => r.height > 0 && r.width > 0
  );
  return rects.some((r) =>
    direction > 0
      ? r.top >= caretRect.bottom - 2
      : r.bottom <= caretRect.top + 2
  );
}

function targetTableCellOffset(
  cells: ReturnType<typeof getTableCells>,
  colIndex: number,
  relOffset: number
): number {
  const cell = cells[Math.min(colIndex, cells.length - 1)];
  if (!cell) return 0;
  if (cell.empty) return cell.caret;
  return (
    cell.contentStart + Math.min(relOffset, cell.contentEnd - cell.contentStart)
  );
}

export function handleLiveMarkdownVerticalArrow(
  editor: Editor,
  direction: -1 | 1,
  shift: boolean,
  getMode: (ed: Editor) => LiveMarkdownMode,
  event?: unknown
): boolean {
  if (
    getMode(editor) !== 'live' ||
    getEditorReadOnlyState(editor) ||
    getEditorViewingState(editor)
  ) {
    return false;
  }
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return false;
  const { root } = sel;
  const collapsed = rangeIsCollapsed(sel);
  const [start, end] = rangeEdges(sel);
  const origin = shift ? sel.focus : direction > 0 ? end : start;
  const blockIndex = origin.path[0];
  const block = blockAt(editor, blockIndex, root);
  if (!block || !isElementNode(block)) return false;

  const options = resolveOptions(editor);
  const [cache] = ensureDocScanCache(editor, root, options);
  const kind = getTableBlockKind(editor, cache, blockIndex, root);
  const skipDelimiter = options.reveal !== 'always';
  const total = blockCount(editor, root);

  if (kind === 'none') {
    if (
      direction !== -1 ||
      !skipDelimiter ||
      blockIndex < 1 ||
      getTableBlockKind(editor, cache, blockIndex - 1, root) !== 'delimiter'
    ) {
      return false;
    }
    if (
      (collapsed || shift) &&
      hasVisualLineInElement(event, '[data-editor-node="element"]', -1)
    ) {
      return false;
    }
    let targetIdx = blockIndex - 1;
    while (
      targetIdx >= 0 &&
      getTableBlockKind(editor, cache, targetIdx, root) === 'delimiter'
    ) {
      targetIdx -= 1;
    }
    if (targetIdx < 0) return false;
    const targetBlock = blockAt(editor, targetIdx, root);
    if (!targetBlock || !isElementNode(targetBlock)) return false;
    const targetText = nodeText(targetBlock);
    const targetKind = getTableBlockKind(editor, cache, targetIdx, root);
    const targetOffset =
      targetKind === 'header' || targetKind === 'row'
        ? targetTableCellOffset(
            getTableCells(targetText),
            0,
            toBlockOffset(block, origin)
          )
        : targetText.length;
    const targetPt = toBlockPoint(targetBlock, [targetIdx], targetOffset);
    editor.tx((tx) => {
      selectionSet(tx, {
        anchor: shift ? sel.anchor : targetPt,
        focus: targetPt,
        root,
      });
    });
    return true;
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
  const offset = toBlockOffset(block, origin);
  let ci = cells.findIndex((c) => offset >= c.segStart && offset <= c.segEnd);
  if (ci === -1) {
    ci = offset <= cells[0].segStart ? 0 : cells.length - 1;
  }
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

  let targetIdx = blockIndex + direction;
  if (skipDelimiter) {
    while (
      targetIdx >= 0 &&
      targetIdx < total &&
      getTableBlockKind(editor, cache, targetIdx, root) === 'delimiter'
    ) {
      targetIdx += direction;
    }
  }

  let targetPt: Point;
  if (targetIdx < 0 || targetIdx >= total) {
    targetPt = toBlockPoint(
      block,
      [blockIndex],
      direction > 0 ? text.length : 0
    );
  } else {
    const targetBlock = blockAt(editor, targetIdx, root);
    if (!targetBlock || !isElementNode(targetBlock)) return false;
    const targetText = nodeText(targetBlock);
    const targetKind = getTableBlockKind(editor, cache, targetIdx, root);
    const targetOffset =
      targetKind === 'header' ||
      targetKind === 'row' ||
      targetKind === 'delimiter'
        ? targetTableCellOffset(getTableCells(targetText), ci, relOffset)
        : direction > 0
          ? 0
          : targetText.length;
    targetPt = toBlockPoint(targetBlock, [targetIdx], targetOffset);
  }

  editor.tx((tx) => {
    selectionSet(tx, {
      anchor: shift ? sel.anchor : targetPt,
      focus: targetPt,
      root,
    });
  });
  return true;
}
