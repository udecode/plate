import {
  type ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type NodeKey,
  type Path,
  PointApi,
  RangeApi,
  type Selection,
  SelectionApi,
  type Transaction,
} from '../../core';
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
  transfer = editor.api.dom.clipboard.readSlice(input)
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
    const parsed = editor.api.html?.parseSlice(transfer.html);
    if (!parsed?.ok) return null;
    ({ slice } = parsed);
  } else if (transfer.kind === 'text' && transfer.text.includes('\t')) {
    const authored = editor.api.authored as
      | { view?: () => { intent?: string } }
      | undefined;
    if (
      input.getData('vscode-editor-data') ||
      authored?.view?.()?.intent === 'propose'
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
    !editor.read.view.isReadOnly() &&
    !isTableGridLocked(view.table[0]) &&
    editor.update.slice.replace(slice) !== null;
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
  const root = SelectionApi.root(selection) ?? undefined;
  if (getNodeAtDoc(tx.getValue(), [0], root)?.type !== 'table') {
    return next();
  }
  const [start, end] = RangeApi.edges(selection);
  const first = tx.points.start([], root);
  const last = tx.points.end([], root);
  if (
    first &&
    last &&
    PointApi.equals(first, start) &&
    PointApi.equals(last, end)
  ) {
    tx.slice.delete();
  }
  return next();
}

export function aroundTableInsertData({
  config,
  editor,
  input,
  next,
}: {
  readonly config: TablePluginOptions;
  readonly editor: Editor;
  readonly input?: Pick<DataTransfer, 'getData'>;
  readonly next: () => unknown;
}) {
  if (!input?.getData) return next();
  const transfer = editor.api.dom.clipboard.readSlice(input);
  const view = readTableSelectionInfo(editor);
  if (pasteCells(editor, input, view, transfer)) return true;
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
  const selection = editor.read.selection();
  if (!selection || !text || input.getData('vscode-editor-data')) {
    return next();
  }
  const block =
    selection.kind === 'text'
      ? editor.read.node(selection.anchor.path.slice(0, -1), selection.root)
      : null;
  if (
    block &&
    isElementNode(block) &&
    block.type === 'codeBlock' &&
    text.includes('\t')
  ) {
    return editor.update.text.insert(text) !== null;
  }
  const authored = editor.api.authored as
    | { view?: () => { intent?: string } }
    | undefined;
  if (
    transfer.kind === 'text' &&
    text.includes('\t') &&
    (!view || view.rectangular) &&
    (multiple || config.expandOnPaste !== false) &&
    authored?.view?.()?.intent !== 'propose'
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
        return (
          editor.tx((tx) =>
            tx.nodes.replace(parsed, {
              at: selection.anchor.path.slice(0, -1),
              root: selection.root,
            })
          ) !== null
        );
      }
      return (
        editor.update.slice.replace({
          content: [parsed],
          openEnd: 0,
          openStart: 0,
        }) !== null
      );
    }
  }
  if (!multiple) return next();
  return (
    editor.update.slice.replace({
      content: text
        .replace(/(?:\r?\n)+$/, '')
        .split(/\r?\n/)
        .map((line) => ({ type: 'paragraph', children: [{ text: line }] })),
      openEnd: 0,
      openStart: 0,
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
    (editor.read.schema.getElementSlicePolicy?.(node.type)?.endMatter ===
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
      const selection = editor.read.selection();
      const sourceGrid = buildTableSlotGrid(source);
      if (
        !sourceGrid ||
        sourceGrid.w !== 1 ||
        sourceGrid.h < 2 ||
        sourceGrid.cells.length !== sourceGrid.h ||
        !slice.openStart ||
        !slice.openEnd ||
        selection?.kind !== 'text' ||
        !editor.read.selection.isCollapsed() ||
        view.cells.length !== 1 ||
        selection.anchor.offset !== 0
      ) {
        return next();
      }
      const { minRow, minCol } = view.bounds;
      const cell = grid.cells[grid.slots[minRow][minCol]];
      const start: { path: Path } | null = editor.read.points.start(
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
        tx.slice.replace({
          content: last.node.children,
          openStart: 1,
          openEnd: 1,
        });
        tx.insertNodes(path, minRow, copyTableTile(tx, rows), view.root);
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
  if (view.cells.length === 1 && editor.read.selection()?.kind === 'text') {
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
      tx.removeNodes(cellPath, 0, cell.children.length, view.root);
      const afterCell = getNodeAtDoc(tx.getValue(), cellPath, view.root);
      const insertAt =
        afterCell && isElementNode(afterCell) ? afterCell.children.length : 0;
      tx.insertNodes(
        cellPath,
        insertAt,
        copyTableTile(tx, blocks, slice.roots, rootCopies),
        view.root
      );
    }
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
      SelectionApi.grid({
        anchorCellPath: pathOf(view.anchor) ?? view.cells[0][1],
        focusCellPath:
          pathOf(view.focus) ?? view.cells.at(-1)?.[1] ?? view.cells[0][1],
        root: view.root,
      })
    );
    return true;
  });
}
