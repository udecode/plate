import {
  AuthoredPolicyPort,
  type ContentSlice,
  definePlugin,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  type PluginExtendResult,
  pluginNodeType,
  type Selection,
  type Transaction,
} from '../../core';
import { isDeletedTableRow, isTableGridLocked } from './presentation.internal';
import { readTableSelectionInfo } from './queries-selection';
import { getTableSpanIndex } from './span-index.internal';
import {
  createEmptyCell,
  getColSpan,
  getRowSpan,
  inferTableRowAndCellTypes,
  isCellElement,
  isTableRowNode,
  TableMap,
} from './table-map';
import {
  defaultTableOptions,
  type TableCellElement,
  type TableElement,
  type TableRowElement,
} from './types';

const spanProperty = {
  placement: 'element',
  value: {
    kind: 'number',
    validate: (value: unknown) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
  },
};

function validTableBorders(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([side, border]) => {
    if (
      !['top', 'right', 'bottom', 'left'].includes(side) ||
      !border ||
      typeof border !== 'object' ||
      Array.isArray(border)
    ) {
      return false;
    }
    return Object.entries(border).every(([key, v]) =>
      key === 'width'
        ? typeof v === 'number' && Number.isFinite(v) && v >= 0
        : (key === 'style' || key === 'color') && typeof v === 'string'
    );
  });
}

/** Headless plugin defining table data and header cell nodes. */
export const BaseTableCellPlugin = definePlugin({
  __nodeType: pluginNodeType<TableCellElement>(),
  dom: {
    element: (el) => ({
      tag: el.type === 'th' || el.header === true ? 'th' : 'td',
      attrs: {
        ...(getColSpan(el) > 1 ? { colspan: String(getColSpan(el)) } : {}),
        ...(getRowSpan(el) > 1 ? { rowspan: String(getRowSpan(el)) } : {}),
      },
    }),
  },
  key: 'tableCell',
  node: {
    blockContent: false,
    content: 'block+',
    contentMin: 1,
    defaultChild: 'paragraph',
    structure: { kind: 'grid', role: 'cell' },
    type: 'tableCell',
    properties: {
      colSpan: spanProperty,
      rowSpan: spanProperty,
      borders: {
        placement: 'element',
        value: { kind: 'json', validate: validTableBorders },
      },
    },
  },
  options: defaultTableOptions,
});

/** Headless plugin defining table row nodes inside table elements. */
export const BaseTableRowPlugin = definePlugin({
  __nodeType: pluginNodeType<TableRowElement>(),
  dependencies: [BaseTableCellPlugin],
  dom: { element: () => ({ tag: 'tr' }) },
  key: 'tableRow',
  node: {
    blockContent: false,
    content: '(tableCell|td|th)*',
    contentMin: 0,
    defaultChild: 'tableCell',
    structure: { kind: 'grid', role: 'row' },
    type: 'tableRow',
  },
  options: defaultTableOptions,
});

export function repairTableGrid({
  node,
  path,
  root,
  tx,
}: {
  node: unknown;
  path: Path;
  root?: string;
  tx: Transaction;
}) {
  if (
    !isElementNode(node) ||
    node.type !== 'table' ||
    isTableGridLocked(node as TableElement, true)
  ) {
    return;
  }
  const rows = node.children;
  if (
    !rows.length ||
    !rows.every(
      (row): row is ElementNode => isElementNode(row) && isTableRowNode(row)
    )
  ) {
    return;
  }
  const map = TableMap.get(node);
  if (
    !map.width ||
    (!map.hasSpans && map.cellCount === map.width * map.height)
  ) {
    return;
  }
  const { cellType } = inferTableRowAndCellTypes(node);
  let ordinal = 0;
  for (const [rowIndex, row] of rows.entries()) {
    if (!row.children.every(isCellElement)) return;
    if (isDeletedTableRow(row)) {
      ordinal += row.children.length;
      continue;
    }
    const rowPath = [...path, rowIndex];
    for (const [cellIndex, cell] of row.children.entries()) {
      if (map.cellRows[ordinal] !== rowIndex) return;
      const colSpan = map.cellColSpans[ordinal];
      const rowSpan = map.cellRowSpans[ordinal];
      if (getColSpan(cell) !== colSpan || getRowSpan(cell) !== rowSpan) {
        tx.setNodeProps(
          [...rowPath, cellIndex],
          {
            colSpan: colSpan > 1 ? colSpan : undefined,
            rowSpan: rowSpan > 1 ? rowSpan : undefined,
          },
          root
        );
      }
      ordinal += 1;
    }
    let missing = 0;
    for (let col = 0; col < map.width; col++) {
      if (map.ordinalAt(rowIndex, col) < 0) missing += 1;
    }
    if (missing) {
      tx.insertNodes(
        rowPath,
        row.children.length,
        Array.from({ length: missing }, () => createEmptyCell('', cellType)),
        root
      );
    }
  }
}

export const tableClipboard: PluginExtendResult['readMiddleware'] = ({
  around,
}) => [
  around('slice.export', ({ editor, input, next }) => {
    const { selection } = input as { selection: Selection | null };
    const view = readTableSelectionInfo(editor, selection);
    const base: ContentSlice = next();
    if (
      selection?.kind === 'text' &&
      selection.anchor.path[0] !== selection.focus.path[0]
    ) {
      const content = base.content.map((block, index) => {
        if (!isElementNode(block) || block.type !== 'table') return block;
        const table = block as TableElement;
        if (!table.columnWidths && !table.colSizes) return block;
        const widths = TableMap.get(table).width;
        const start = index === 0 ? -widths : 0;
        const end = index === base.content.length - 1 ? widths : undefined;
        return {
          ...table,
          ...(table.columnWidths && {
            columnWidths: table.columnWidths.slice(start, end),
          }),
          ...(table.colSizes && { colSizes: table.colSizes.slice(start, end) }),
        };
      });
      return { ...base, content };
    }
    if (!view?.rectangular || !base.content.length) return base;
    const projected = base.content[0];
    const projectedTable =
      isElementNode(projected) && projected.type === 'table' ? projected : null;
    if (
      view.cells.length === 1 &&
      selection?.kind === 'text' &&
      projectedTable
    ) {
      const row = projectedTable.children[0];
      const cell = row && isElementNode(row) ? row.children[0] : null;
      if (
        cell &&
        isElementNode(cell) &&
        isCellElement(cell) &&
        cell.children.length > 1
      ) {
        return {
          ...base,
          content: cell.children,
          openStart: Math.max(0, base.openStart - 3),
          openEnd: Math.max(0, base.openEnd - 3),
        };
      }
    }
    if (view.cells.length < 2 && selection?.kind !== 'grid') return base;
    const [table] = view.table;
    const { minCol, maxCol, minRow, maxRow } = view.bounds;
    const selected = new Set(view.cells.map(([cell]) => cell));
    const rows = table.children.slice(minRow, maxRow + 1).map((row) => {
      if (!isElementNode(row)) return row;
      return {
        ...row,
        children: row.children.filter((cell) =>
          selected.has(cell as TableCellElement)
        ),
      };
    });
    const copied = {
      ...(projectedTable ?? table),
      children: rows,
      ...(table.columnWidths
        ? { columnWidths: table.columnWidths.slice(minCol, maxCol + 1) }
        : {}),
      ...(table.colSizes
        ? { colSizes: table.colSizes.slice(minCol, maxCol + 1) }
        : {}),
    };
    const authored = editor.getPort(AuthoredPolicyPort);
    const content = authored?.project({ children: [copied] }, 'proposed')
      .children ?? [copied];
    return { ...base, content, openStart: 0, openEnd: 0 };
  }),
];

export function vetoTableTransfer({
  edge,
  from,
  intent,
  payload,
  relation,
  target: [target, path],
}: {
  edge: 'after' | 'before' | 'inside';
  from: Editor;
  intent: 'copy' | 'move';
  payload: {
    kind: string;
    nodes: readonly ElementNode[];
    parentKeys: ReadonlyArray<NodeKey | null>;
  };
  relation: string;
  target: readonly [ElementNode, Path];
}) {
  if (payload.kind !== 'nodes') return false;
  const { nodes, parentKeys } = payload;
  if (nodes.some(isCellElement)) return true;
  if (!nodes.some(isTableRowNode)) return false;
  const parent = parentKeys[0];
  if (
    !parent ||
    relation !== 'document' ||
    edge === 'inside' ||
    !isTableRowNode(target) ||
    !nodes.every((node, i) => isTableRowNode(node) && parentKeys[i] === parent)
  ) {
    return true;
  }
  const table = from.read.nodes.get(parent)?.[0];
  const row = path.at(-1);
  if (
    !isElementNode(table) ||
    row === undefined ||
    table.children[row] !== target
  ) {
    return true;
  }
  const { rowIndex, spannedRows, spannedGaps } = getTableSpanIndex(
    table,
    from.read.revision()
  );
  return (
    spannedGaps.has(row + (edge === 'after' ? 1 : 0)) ||
    (intent === 'move' &&
      nodes.some((node) => spannedRows.has(rowIndex.get(node) ?? -1)))
  );
}
