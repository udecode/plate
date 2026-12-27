import {
  AuthoredPolicyPort,
  cloneValue,
  type ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  InsertText,
  isElementNode,
  isTextNode,
  nodeGet,
  type NodeKey,
  nodesInsert,
  nodesReplace,
  nodesReplaceChildren,
  type Path,
  pathEquals,
  pointEquals,
  pointsEnd,
  pointsStart,
  rangeEdges,
  rangeIsCollapsed,
  readClipboardSlice,
  ReplaceSlice,
  type Selection,
  selectionGet,
  selectionGrid,
  selectionIsCollapsed,
  selectionRoot,
  sliceDelete,
  sliceReplace,
  type Transaction,
} from '../../core';
import { htmlParseSlice } from '../../core/api-html';
import {
  clearTableCellsInTx,
  deleteBesideTable,
  deleteCellSelection,
} from './cell-ops';
import {
  planPreparedTablePaste,
  prepareTablePaste,
} from './paste-plan.internal';
import { isTableGridLocked } from './presentation.internal';
import { readTableSelectionInfo } from './queries-selection';
import {
  buildRowsFromSlots,
  createEmptyCell,
  inferTableRowAndCellTypes,
  isCellElement,
  MAX_TABLE_GRID_CELLS,
  readPositiveTableWidths,
  replaceTableRowsInTx,
  TableMap,
} from './table-map';
import type { TablePluginOptions, TableRect } from './types';

function cloneWithoutIds<T extends Descendant>(node: T): T {
  if (isTextNode(node)) return { ...node };
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'id') continue;
    copy[k] =
      k === 'children' && Array.isArray(v)
        ? v.map((c) => cloneWithoutIds(c as Descendant))
        : v && typeof v === 'object'
          ? cloneValue(v)
          : v;
  }
  return copy as T;
}

/** Copies a tile of nodes, regenerating unique property IDs and remapping internal references. */
export function copyTableTile<T extends Descendant>(
  tx: Transaction,
  nodes: readonly T[],
  roots?: ContentSlice['roots'],
  rootCopies = new Map<string, string>()
): T[] {
  const copies = nodes.map((n) => cloneWithoutIds(n));
  const renamed = new Map<string, Map<unknown, unknown>>();
  const refs: Array<() => void> = [];
  const visit = (node: Descendant) => {
    if (!isElementNode(node)) return;
    const props = node as Record<string, unknown>;
    if (roots && node.childRoots && typeof node.childRoots === 'object') {
      const owned = node.childRoots as Record<string, string>;
      for (const [slot, name] of Object.entries(owned)) {
        if (!Object.hasOwn(roots, name)) continue;
        let copy = rootCopies.get(name);
        if (!copy) {
          let suffix = 1;
          while (
            Object.hasOwn(tx.getValue().roots ?? {}, `${name}:copy:${suffix}`)
          ) {
            suffix += 1;
          }
          copy = `${name}:copy:${suffix}`;
          rootCopies.set(name, copy);
          tx.createRoot(
            copy,
            copyTableTile(tx, roots[name], roots, rootCopies)
          );
        }
        owned[slot] = copy;
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'children' || key === 'type') continue;
      const desc = tx.schema.property(node.type, key);
      const generate = desc?.value?.opts?.generate;
      if (desc?.unique && typeof generate === 'function') {
        const ids = renamed.get(key) ?? new Map();
        const value = generate();
        ids.set(props[key], value);
        renamed.set(key, ids);
        props[key] = value;
      }
      const ref = desc?.references;
      if (typeof ref?.map === 'function') {
        refs.push(() => {
          props[key] = ref.map(props[key], (id: unknown) =>
            renamed.get(ref.key)?.get(id)
          );
        });
      }
    }
    node.children.forEach(visit);
  };
  copies.forEach(visit);
  for (const resolve of refs) resolve();
  return copies;
}

function applyTablePasteInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  map: TableMap,
  rect: TableRect,
  pastedTable: ElementNode,
  root?: string,
  expand = true,
  roots?: ContentSlice['roots']
): boolean {
  const { cellType, rowType } = inferTableRowAndCellTypes(table);
  const multiple =
    map.ordinalAt(rect.startRow, rect.startCol) !==
    map.ordinalAt(rect.endRow - 1, rect.endCol - 1);
  const source = prepareTablePaste(
    { content: [pastedTable] },
    {
      createCell: () => createEmptyCell('', cellType),
      createRow: () => ({ children: [], type: rowType }),
      tableType: 'table',
      ...(multiple
        ? {
            maxHeight: rect.endRow - rect.startRow,
            maxWidth: rect.endCol - rect.startCol,
          }
        : {}),
    }
  );
  if (!source) return false;
  const endRow = multiple ? rect.endRow : rect.startRow + source.height;
  const endCol = multiple ? rect.endCol : rect.startCol + source.width;
  const height = Math.max(map.height, endRow);
  const width = Math.max(map.width, endCol);
  if (
    (!expand && (width > map.width || height > map.height)) ||
    height * width > MAX_TABLE_GRID_CELLS
  ) {
    return false;
  }
  const cells = Array.from(
    { length: map.cellCount },
    (_, ord) => map.cellNode(table, ord) ?? createEmptyCell('', cellType)
  );
  const plan = planPreparedTablePaste(map, tablePath, source, {
    endCol,
    endRow,
    startCol: rect.startCol,
    startRow: rect.startRow,
  });
  const slots = Array.from({ length: height }, (_, r) =>
    Array.from({ length: width }, (__, c) => {
      const ord = map.ordinalAt(r, c);
      return ord < 0 ? -1 - r * width - c : ord;
    })
  );
  for (const { path, columns } of plan.operations) {
    const row = path[tablePath.length];
    for (const col of columns) slots[row][col] = -1 - row * width - col;
  }
  for (const { placements } of plan.placementGroups) {
    const offset = cells.length;
    cells.push(...copyTableTile(tx, source.cells, roots));
    for (const { at, sourceIndex } of placements) {
      slots[at[tablePath.length]][at[tablePath.length + 1]] =
        offset + sourceIndex;
    }
  }
  const nextRows = buildRowsFromSlots(table, slots, (id) =>
    id < 0 ? createEmptyCell('', cellType) : cells[id]
  );
  const posWidths =
    width > map.width ? readPositiveTableWidths(table, map.width) : null;
  const widths = posWidths
    ? [
        ...posWidths,
        ...Array.from(
          { length: width - posWidths.length },
          () => posWidths[map.width - 1]
        ),
      ]
    : null;
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root, widths);
  const nextMap = TableMap.compute({ ...table, children: nextRows });
  if (nextMap.width > 0) {
    const first = nextMap.ordinalAt(rect.startRow, rect.startCol);
    const last = nextMap.ordinalAt(endRow - 1, endCol - 1);
    if (first >= 0 && last >= 0) {
      const focus = pointsEnd(
        tx,
        [...tablePath, nextMap.cellRows[last], nextMap.cellPhysCols[last]],
        root
      );
      const anchor =
        first === last
          ? focus
          : pointsStart(
              tx,
              [
                ...tablePath,
                nextMap.cellRows[first],
                nextMap.cellPhysCols[first],
              ],
              root
            );
      if (anchor && focus) {
        tx.setSelection({
          anchor,
          focus,
          kind: 'text',
          ...(root ? { root } : {}),
        });
      }
    }
  }
  return true;
}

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
  const width = rows.reduce((max, f) => Math.max(max, f.length), 0);
  if (width < 2 || width * rows.length > 1000) return null;
  if (
    !explicit &&
    (rows.length < 2 ||
      rows.every((f) => !f.at(-1)) ||
      rows.every((f) => !f[0]) ||
      rows.some(
        (f) =>
          f.length !== width ||
          /^(?: {4}|[>|]|(?:[-*+•]|\d+[.)]|#{1,6})\s)/.test(f.join('\t'))
      ))
  ) {
    return null;
  }
  return {
    children: rows.map((fields) => ({
      children: fields.map((value) => ({
        children: value
          .split('\n')
          .map((line) => ({ children: [{ text: line }], type: 'paragraph' })),
        type: 'tableCell',
      })),
      type: 'tableRow',
    })),
    type: 'table',
  };
}

const hasForeignFragment = (input: Pick<DataTransfer, 'getData'>) =>
  Boolean(
    input.getData('application/x-editor-fragment') ||
    input.getData('text/html')?.includes('data-editor-fragment=')
  );

export function pasteCells(
  editor: Editor,
  input: Pick<DataTransfer, 'getData'>,
  view = readTableSelectionInfo(editor),
  transfer = readClipboardSlice(editor, input),
  activeTx?: Transaction
) {
  if (!view?.rectangular || view.cells.length < 2) return null;
  if (transfer.kind !== 'slice' && hasForeignFragment(input)) return null;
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
      editor.getPort(AuthoredPolicyPort)?.getView().intent === 'propose'
    ) {
      return null;
    }
    const table = tableFromTsv(transfer.text, true);
    if (!table) return null;
    slice = { content: [table], openEnd: 0, openStart: 0 };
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
  const map = TableMap.get(table);
  if (!map.width) return null;
  const inserted =
    !editor.state.readOnly &&
    !isTableGridLocked(view.table[0]) &&
    (activeTx
      ? activeTx.run(ReplaceSlice, { slice })
      : editor.update((tx) => tx.run(ReplaceSlice, { slice })) !== null);
  const { minRow, maxRow, minCol, maxCol } = view.bounds;
  let omitted = 0;
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (
      map.cellRows[ord] > maxRow - minRow ||
      map.cellCols[ord] > maxCol - minCol
    ) {
      omitted += 1;
    }
  }
  return {
    diagnostics:
      inserted && omitted
        ? [
            {
              impact: 'lossy' as const,
              message:
                transfer.kind === 'text'
                  ? `Left out ${omitted} pasted ${omitted === 1 ? 'field that does' : 'fields that do'} not fit the selected cells.`
                  : 'Some content did not fit here and was left out.',
            },
          ]
        : [],
    inserted,
  };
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
  const sel = tx?.selection();
  if (
    !tx ||
    input?.at ||
    sel?.kind !== 'text' ||
    sel.anchor.path[0] === sel.focus.path[0]
  ) {
    return next();
  }
  const root = selectionRoot(sel) ?? undefined;
  if (getNodeAtDoc(tx.getValue(), [0], root)?.type !== 'table') return next();
  const [start, end] = rangeEdges(sel);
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
  const multiple = Boolean(view && view.cells.length > 1);
  if (multiple && hasForeignFragment(input)) return true;
  if (transfer.kind !== 'text' && transfer.kind !== 'markdown') return next();
  const text = transfer.kind === 'text' ? transfer.text : transfer.markdown;
  const sel = selectionGet(editor);
  if (!sel || !text || input.getData('vscode-editor-data')) return next();

  const runCmd = <T>(fn: (tx: Transaction) => T) =>
    activeTx ? fn(activeTx) : editor.update(fn) !== null;
  const block =
    sel.kind === 'text'
      ? nodeGet(editor, sel.anchor.path.slice(0, -1), sel.root)
      : null;
  if (
    isElementNode(block) &&
    block.type === 'codeBlock' &&
    text.includes('\t')
  ) {
    return runCmd((tx) => tx.run(InsertText, { text }));
  }
  if (
    transfer.kind === 'text' &&
    text.includes('\t') &&
    (!view || view.rectangular) &&
    (multiple || config.expandOnPaste !== false) &&
    editor.getPort(AuthoredPolicyPort)?.getView().intent !== 'propose'
  ) {
    const parsed = tableFromTsv(text, multiple);
    if (parsed) {
      if (
        !view &&
        isElementNode(block) &&
        block.type === 'paragraph' &&
        sel.kind === 'text' &&
        block.children.every((c) => 'text' in c && c.text === '')
      ) {
        const at = sel.anchor.path.slice(0, -1);
        return activeTx
          ? (nodesReplace(activeTx, parsed, { at, root: sel.root }), true)
          : editor.tx((tx) =>
              nodesReplace(tx, parsed, { at, root: sel.root })
            ) !== null;
      }
      return runCmd((tx) =>
        tx.run(ReplaceSlice, {
          slice: { content: [parsed], openEnd: 0, openStart: 0 },
        })
      );
    }
  }
  if (!multiple) return next();
  return runCmd((tx) =>
    tx.run(ReplaceSlice, {
      slice: {
        content: text
          .replace(/(?:\r?\n)+$/, '')
          .split(/\r?\n/)
          .map((line) => ({ children: [{ text: line }], type: 'paragraph' })),
        openEnd: 0,
        openStart: 0,
      },
    })
  );
}

export function aroundTableReplaceSlice({
  activeTx,
  config,
  editor,
  input,
  next,
  runTx,
}: {
  readonly activeTx?: Transaction;
  readonly config: TablePluginOptions;
  readonly editor: Editor;
  readonly input?: { readonly at?: unknown; readonly slice?: unknown };
  readonly next: () => unknown;
  readonly runTx: (fn: (tx: Transaction) => unknown) => unknown;
}) {
  if (input?.at !== undefined || !input?.slice) return next();
  const slice = input.slice as ContentSlice;
  const sel = activeTx?.selection() ?? selectionGet(editor);
  const view = readTableSelectionInfo(editor, sel);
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
    const map = TableMap.get(table);
    if (!map.width) return false;
    if (slice.openStart || slice.openEnd) {
      const sMap = TableMap.get(source);
      if (
        sMap.width !== 1 ||
        sMap.height < 2 ||
        sMap.cellCount !== sMap.height ||
        !slice.openStart ||
        !slice.openEnd ||
        sel?.kind !== 'text' ||
        !selectionIsCollapsed(editor) ||
        view.cells.length !== 1 ||
        sel.anchor.offset !== 0
      ) {
        return next();
      }
      const { minRow, minCol } = view.bounds;
      const ord = map.ordinalAt(minRow, minCol);
      const start = pointsStart(editor, view.cells[0][1], view.root);
      if (
        ord < 0 ||
        !start ||
        !pathEquals(start.path, sel.anchor.path) ||
        map.cellColSpans[ord] !== 1 ||
        map.cellRowSpans[ord] !== 1
      ) {
        return next();
      }
      const { cellType, rowType } = inferTableRowAndCellTypes(table);
      const rows = Array.from({ length: sMap.height - 1 }, (_, i) => {
        const srcCell =
          sMap.cellNode(source, i) ?? createEmptyCell('', cellType);
        return {
          children: Array.from({ length: map.width }, (__, c) =>
            c === minCol ? srcCell : createEmptyCell('', cellType)
          ),
          type: rowType,
        };
      });
      return runTx((tx) => {
        const lastCell = sMap.cellNode(source, sMap.height - 1);
        if (lastCell) {
          sliceReplace(tx, {
            content: lastCell.children,
            openEnd: 1,
            openStart: 1,
          });
        }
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
        map,
        {
          endCol: maxCol + 1,
          endRow: maxRow + 1,
          startCol: minCol,
          startRow: minRow,
        },
        source,
        view.root,
        config.expandOnPaste !== false,
        slice.roots
      )
    );
  }
  if (view.cells.length === 1 && sel?.kind === 'text') return next();
  const blocks: ContentSlice['content'] = slice.content.every(
    (n) => !isElementNode(n)
  )
    ? [{ children: slice.content, type: 'paragraph' }]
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
      const after = getNodeAtDoc(tx.getValue(), cellPath, view.root);
      nodesInsert(tx, copyTableTile(tx, blocks, slice.roots, rootCopies), {
        at: [...cellPath, isElementNode(after) ? after.children.length : 0],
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
  const activeSel = input?.at ?? activeTx?.selection() ?? undefined;
  const view = deleteCellSelection(editor, activeSel);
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

export function guardTableCellEdgeDelete({
  activeTx,
  input,
  next,
}: {
  readonly activeTx: Transaction;
  readonly input?: {
    readonly at?: Selection & { readonly kind?: string };
    readonly direction?: string;
    readonly reverse?: boolean;
  };
  readonly next: () => unknown;
}) {
  if (input?.at !== undefined) return next();
  const sel = activeTx.selection();
  if (sel?.kind !== 'text' || !rangeIsCollapsed(sel)) return next();
  const root = selectionRoot(sel) ?? undefined;
  const doc = activeTx.getValue();
  for (let depth = sel.anchor.path.length; depth >= 3; depth -= 1) {
    const cellPath = sel.anchor.path.slice(0, depth);
    if (!isCellElement(getNodeAtDoc(doc, cellPath, root))) continue;
    const tableNode = getNodeAtDoc(doc, cellPath.slice(0, depth - 2), root);
    if (!isElementNode(tableNode) || tableNode.type !== 'table') return next();
    const edge =
      input?.direction === 'forward' || input?.reverse === false
        ? pointsEnd(activeTx, cellPath, root)
        : pointsStart(activeTx, cellPath, root);
    if (edge && pointEquals(edge, sel.anchor)) return true;
    return next();
  }
  return next();
}
