import {
  type ContentSlice,
  AuthoredPolicyPort,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type NodeKey,
  type Path,
  type Selection,
  type Transaction,
  pointEquals,
  rangeEdges,
  selectionGrid,
  selectionRoot,
  InsertText,
  nodeGet,
  nodesReplace,
  pointsEnd,
  pointsStart,
  readClipboardSlice,
  ReplaceSlice,
  selectionGet,
  selectionIsCollapsed,
  sliceDelete,
  sliceReplace,
  nodesInsert,
  nodesReplaceChildren,
} from '../../core';
import { htmlParseSlice } from '../../core/api-html';
import {
  clearTableCellsInTx,
  deleteBesideTable,
  deleteCellSelection,
} from './cell-ops';
import { buildTableSlotGrid } from './grid-layout.internal';
import { applyTablePasteInTx, copyTableTile } from './grid-ops.internal';
import { isTableGridLocked } from './presentation.internal';
import { readTableSelectionInfo } from './queries-selection';
import { createEmptyCell, inferTableRowAndCellTypes } from './table-map';
import type { TablePluginOptions } from './types';

function tableFromTsv(text: string, explicit: boolean): ElementNode | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const input = text.replaceAll(/\r\n?/g, '\n').replace(/\n+$/, '');
  for (let i = 0; i <= input.length; i += 1) {
    const ch = input[i];
    if (ch === '"' && (quoted || !field)) {
      if (quoted && input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (!quoted && (ch === '\t' || ch === '\n' || ch === undefined)) {
      row.push(field);
      field = '';
      if (ch !== '\t') {
        rows.push(row);
        row = [];
      }
    } else field += ch;
  }
  if (quoted || !rows.length) return null;
  const width = rows.reduce((max, fields) => Math.max(max, fields.length), 0);
  if (width < 2 || width * rows.length > 1000) return null;
  if (
    !explicit &&
    (rows.length < 2 ||
      rows.every((fields) => !fields.at(-1)) ||
      rows.some(
        (fields) =>
          fields.length !== width ||
          /^(?: {4}|[>|]|(?:[-*+•]|\d+[.)]|#{1,6})\s)/.test(fields.join('\t'))
      ) ||
      rows.every((fields) => !fields[0]))
  ) {
    return null;
  }
  return {
    type: 'table',
    children: rows.map((fields) => ({
      type: 'tableRow',
      children: fields.map((value) => ({
        type: 'tableCell',
        children: value
          .split('\n')
          .map((line) => ({ type: 'paragraph', children: [{ text: line }] })),
      })),
    })),
  };
}

export function pasteCells(
  editor: Editor,
  input: Pick<DataTransfer, 'getData'>,
  view = readTableSelectionInfo(editor),
  transfer = readClipboardSlice(editor, input),
  activeTx?: Transaction
) {
  if (!view?.rectangular || view.cells.length < 2) return null;
  if (
    transfer.kind !== 'slice' &&
    (input.getData('application/x-editor-fragment') ||
      input.getData('text/html')?.includes('data-editor-fragment='))
  ) {
    return null;
  }
  let slice: ContentSlice;
  if (transfer.kind === 'slice') {
    ({ slice } = transfer);
  } else if (transfer.kind === 'html' && /<table\b/i.test(transfer.html)) {
    const parsed = htmlParseSlice(editor, transfer.html);
    if (!parsed?.ok) return null;
    ({ slice } = parsed);
  } else if (transfer.kind === 'text' && transfer.text.includes('\t')) {
    if (
      input.getData('vscode-editor-data') ||
      editor.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting'
    ) {
      return null;
    }
    const table = tableFromTsv(transfer.text, true);
    if (!table) return null;
    slice = { content: [table], openStart: 0, openEnd: 0 };
  } else return null;

  const [table] = slice.content;
  if (
    slice.content.length !== 1 ||
    slice.openStart ||
    slice.openEnd ||
    !isElementNode(table) ||
    table.type !== 'table'
  ) {
    return null;
  }
  const grid = buildTableSlotGrid(table);
  if (!grid) return null;
  const inserted =
    !editor.state.readOnly &&
    !isTableGridLocked(view.table[0]) &&
    (activeTx
      ? activeTx.run(ReplaceSlice, { slice })
      : editor.update((tx) => {
          tx.run(ReplaceSlice, { slice });
        }) !== null);
  const { minRow, maxRow, minCol, maxCol } = view.bounds;
  const omitted = grid.cells.filter(
    ({ r, c }) => r > maxRow - minRow || c > maxCol - minCol
  ).length;
  const diagnostics = [];
  if (inserted && omitted) {
    diagnostics.push({
      impact: 'lossy' as const,
      message:
        transfer.kind === 'text'
          ? `Left out ${omitted} pasted ${omitted === 1 ? 'field that does' : 'fields that do'} not fit the selected cells.`
          : 'Some content did not fit here and was left out.',
    });
  }
  return { diagnostics, inserted };
}

export function aroundTableInsertBreak({
  input,
  next,
  tx,
}: {
  readonly input?: { readonly at?: unknown };
  readonly next: () => unknown;
  readonly tx?: Transaction;
}) {
  const selection = tx?.selection();
  if (
    !tx ||
    input?.at ||
    selection?.kind !== 'text' ||
    selection.anchor.path[0] === selection.focus.path[0]
  ) {
    return next();
  }
  const root = selectionRoot(selection) ?? undefined;
  if (getNodeAtDoc(tx.getValue(), [0], root)?.type !== 'table') {
    return next();
  }
  const [start, end] = rangeEdges(selection);
  const first = pointsStart(tx, [], root);
  const last = pointsEnd(tx, [], root);
  if (first && last && pointEquals(first, start) && pointEquals(last, end)) {
    sliceDelete(tx);
  }
  return next();
}

export function aroundTableInsertData({
  config,
  editor,
  input,
  next,
  tx: activeTx,
}: {
  readonly config: TablePluginOptions;
  readonly editor: Editor;
  readonly input?: Pick<DataTransfer, 'getData'>;
  readonly next: () => unknown;
  readonly tx?: Transaction;
}) {
  if (!input?.getData) return next();
  const transfer = readClipboardSlice(editor, input);
  const view = readTableSelectionInfo(editor);
  if (pasteCells(editor, input, view, transfer, activeTx)) return true;
  if (
    view &&
    isTableGridLocked(view.table[0]) &&
    ((transfer.kind === 'html' && /<table\b/i.test(transfer.html)) ||
      (transfer.kind === 'slice' &&
        transfer.slice.content[0]?.type === 'table'))
  ) {
    return true;
  }
  if (transfer.kind === 'slice') return next();
  const multiple = !!view && view.cells.length > 1;
  if (
    multiple &&
    (input.getData('application/x-editor-fragment') ||
      input.getData('text/html')?.includes('data-editor-fragment='))
  ) {
    return true;
  }
  if (transfer.kind !== 'text' && transfer.kind !== 'markdown') {
    return next();
  }
  const text: string =
    transfer.kind === 'text' ? transfer.text : transfer.markdown;
  const selection = selectionGet(editor);
  if (!selection || !text || input.getData('vscode-editor-data')) {
    return next();
  }
  const block =
    selection.kind === 'text'
      ? nodeGet(editor, selection.anchor.path.slice(0, -1), selection.root)
      : null;
  if (
    block &&
    isElementNode(block) &&
    block.type === 'codeBlock' &&
    text.includes('\t')
  ) {
    if (activeTx) {
      return activeTx.run(InsertText, { text });
    }
    return (
      editor.update((tx) => {
        tx.run(InsertText, { text });
      }) !== null
    );
  }
  if (
    transfer.kind === 'text' &&
    text.includes('\t') &&
    (!view || view.rectangular) &&
    (multiple || config.expandOnPaste !== false) &&
    editor.getPort(AuthoredPolicyPort)?.getMode() !== 'suggesting'
  ) {
    const parsed = tableFromTsv(text, multiple);
    if (parsed) {
      if (
        !view &&
        block &&
        isElementNode(block) &&
        block.type === 'paragraph' &&
        selection.kind === 'text' &&
        block.children.every((child) => 'text' in child && child.text === '')
      ) {
        if (activeTx) {
          nodesReplace(activeTx, parsed, {
            at: selection.anchor.path.slice(0, -1),
            root: selection.root,
          });
          return true;
        }
        return (
          editor.tx((tx) =>
            nodesReplace(tx, parsed, {
              at: selection.anchor.path.slice(0, -1),
              root: selection.root,
            })
          ) !== null
        );
      }
      const slice = {
        content: [parsed],
        openEnd: 0,
        openStart: 0,
      };
      if (activeTx) {
        return activeTx.run(ReplaceSlice, { slice });
      }
      return (
        editor.update((tx) => {
          tx.run(ReplaceSlice, { slice });
        }) !== null
      );
    }
  }
  if (!multiple) return next();
  const slice = {
    content: text
      .replace(/(?:\r?\n)+$/, '')
      .split(/\r?\n/)
      .map((line) => ({ type: 'paragraph', children: [{ text: line }] })),
    openEnd: 0,
    openStart: 0,
  };
  if (activeTx) {
    return activeTx.run(ReplaceSlice, { slice });
  }
  return (
    editor.update((tx) => {
      tx.run(ReplaceSlice, { slice });
    }) !== null
  );
}

export function aroundTableReplaceSlice({
  config,
  editor,
  input,
  next,
  runTx,
}: {
  readonly config: TablePluginOptions;
  readonly editor: Editor;
  readonly input?: { readonly at?: unknown; readonly slice?: unknown };
  readonly next: () => unknown;
  readonly runTx: (fn: (tx: Transaction) => unknown) => unknown;
}) {
  if (input?.at !== undefined || !input?.slice) return next();
  const slice = input.slice as ContentSlice;
  const view = readTableSelectionInfo(editor);
  if (!view || !slice.content?.length) return next();
  const hasEndMatter = (node: Descendant): boolean =>
    isElementNode(node) &&
    (editor.state.schema.getElementSlicePolicy?.(node.type)?.endMatter ===
      true ||
      node.children.some(hasEndMatter));
  if (slice.content.some(hasEndMatter)) return next();
  const [table, path] = view.table;
  if (isTableGridLocked(table)) return false;
  const [source] = slice.content;
  if (isElementNode(source) && source.type === 'table') {
    if (!view.rectangular || slice.content.length !== 1) return next();
    const grid = buildTableSlotGrid(table);
    if (!grid) return false;
    if (slice.openStart || slice.openEnd) {
      const selection = selectionGet(editor);
      const sourceGrid = buildTableSlotGrid(source);
      if (
        !sourceGrid ||
        sourceGrid.w !== 1 ||
        sourceGrid.h < 2 ||
        sourceGrid.cells.length !== sourceGrid.h ||
        !slice.openStart ||
        !slice.openEnd ||
        selection?.kind !== 'text' ||
        !selectionIsCollapsed(editor) ||
        view.cells.length !== 1 ||
        selection.anchor.offset !== 0
      ) {
        return next();
      }
      const { minRow, minCol } = view.bounds;
      const cell = grid.cells[grid.slots[minRow][minCol]];
      const start: { path: Path } | null = pointsStart(
        editor,
        view.cells[0][1],
        view.root
      );
      if (
        !start ||
        start.path.some((n, i) => n !== selection.anchor.path[i]) ||
        cell.cs !== 1 ||
        cell.rs !== 1
      ) {
        return next();
      }
      const { cellType, rowType } = inferTableRowAndCellTypes(table);
      const rows = sourceGrid.cells.slice(0, -1).map((item) => ({
        type: rowType,
        children: Array.from({ length: grid.w }, (_, c) =>
          c === minCol ? item.node : createEmptyCell('', cellType)
        ),
      }));
      return runTx((tx) => {
        const last = sourceGrid.cells[sourceGrid.h - 1];
        sliceReplace(tx, {
          content: last.node.children,
          openStart: 1,
          openEnd: 1,
        });
        nodesInsert(tx, copyTableTile(tx, rows), {
          at: [...path, minRow],
          root: view.root,
        });
        return true;
      });
    }
    const { minCol, maxCol, minRow, maxRow } = view.bounds;
    return runTx((tx) =>
      applyTablePasteInTx(
        tx,
        table,
        path,
        grid,
        { c0: minCol, c1: maxCol + 1, r0: minRow, r1: maxRow + 1 },
        source,
        view.root,
        config.expandOnPaste !== false,
        slice.roots
      )
    );
  }
  if (view.cells.length === 1 && selectionGet(editor)?.kind === 'text') {
    return next();
  }
  const blocks: ContentSlice['content'] = slice.content.every(
    (node) => !isElementNode(node)
  )
    ? [{ type: 'paragraph', children: slice.content }]
    : slice.content;
  return runTx((tx) => {
    const rootCopies = new Map<string, string>();
    for (const [cell, cellPath] of view.cells) {
      nodesReplaceChildren(tx, [], {
        at: cellPath,
        count: cell.children.length,
        index: 0,
        root: view.root,
      });
      const afterCell = getNodeAtDoc(tx.getValue(), cellPath, view.root);
      const insertAt =
        afterCell && isElementNode(afterCell) ? afterCell.children.length : 0;
      nodesInsert(tx, copyTableTile(tx, blocks, slice.roots, rootCopies), {
        at: [...cellPath, insertAt],
        root: view.root,
      });
    }
    return true;
  });
}

export function aroundTableDelete({
  activeTx,
  command,
  editor,
  input,
  next,
  runTx,
}: {
  readonly activeTx?: Transaction;
  readonly command: 'delete' | 'deleteSlice';
  readonly editor: Editor;
  readonly input?: {
    readonly at?: Selection & { readonly kind?: string };
    readonly direction?: string;
  };
  readonly next: () => unknown;
  readonly runTx: (fn: (tx: Transaction) => unknown) => unknown;
}) {
  if (input?.at !== undefined && !input.at?.kind) return next();
  const view = deleteCellSelection(editor, input?.at);
  if (!view && activeTx && command === 'delete' && input?.at === undefined) {
    return (
      deleteBesideTable(editor, activeTx, input?.direction === 'forward') ??
      next()
    );
  }
  if (!view) return next();
  if (!view.rectangular) return false;
  return runTx((tx) => {
    if (!clearTableCellsInTx(tx, editor, view)) return false;
    const pathOf = (key: NodeKey) =>
      view.cells.find(([cell]) => editor.key(cell) === key)?.[1];
    tx.setSelection(
      selectionGrid({
        anchorCellPath: pathOf(view.anchor) ?? view.cells[0][1],
        focusCellPath:
          pathOf(view.focus) ?? view.cells.at(-1)?.[1] ?? view.cells[0][1],
        root: view.root,
      })
    );
    return true;
  });
}
