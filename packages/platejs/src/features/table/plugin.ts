import {
  contributionFacet,
  correctionFacet,
  definePlugin,
  Delete,
  type DocumentJSON,
  domElementSpecFacet,
  draw,
  type Drawn,
  type Editor,
  type EditorState,
  type ElementNode,
  elementOf,
  ends,
  gridFacet,
  InsertSlice,
  InsertText,
  isCollapsed,
  isElementNode,
  keymap,
  marksAt,
  type NodeJSON,
  nodeSchema,
  override,
  pluginStoreFacet,
  point,
  provide,
  rangeOf,
  renderStaticFacet,
  replace,
  runsIn,
  select,
  selectionOf,
  span,
  type Span,
  type Transaction,
} from '../../core';
import { viewFacet } from '../../core/mounted';
import { hasAnyType } from '../../kernel/model/query';
import { range } from '../../kernel/model/table';
import { copyCells, pasteSlice } from './clipboard';
import { highlightTableSelection } from './highlight';
import { tableClearCells, tableInsert } from './ops';
import {
  areaAt,
  blocksOf,
  edit,
  isWidth,
  sum,
  type TableArea,
} from './queries';
import {
  getColSpan,
  getRowSpan,
  readStoredTableWidths,
  TableMap,
} from './table-map';
import type { TablePluginOptions } from './types';

const stripped = new WeakMap<readonly NodeJSON[], readonly NodeJSON[]>();
/** The same nodes, with rows that hold only empty text left without children. Copies only what has such a row in it. */
function stripRows(nodes: readonly NodeJSON[]): readonly NodeJSON[] {
  const known = stripped.get(nodes);
  if (known) return known;
  let out: NodeJSON[] | undefined;
  for (const [i, node] of nodes.entries()) {
    if (!isElementNode(node) || !node.children.length) continue;
    const isRow = node.type === 'tableRow' || node.type === 'tr';
    const isBlank = isRow && node.children.every((child) => child.text === '');
    const hasElements = node.children.some(isElementNode);
    const kept = hasElements ? stripRows(node.children) : node.children;
    if (isBlank || kept !== node.children) {
      out ??= [...nodes];
      out[i] = { ...node, children: isBlank ? [] : kept };
    }
  }
  if (Object.isFrozen(nodes)) stripped.set(nodes, out ?? nodes);
  return out ?? nodes;
}
function exportRows(state: EditorState, value: DocumentJSON): DocumentJSON {
  if (state?.doc && !hasAnyType(state.doc, state.schema, ['tableRow', 'tr'])) {
    return value;
  }
  let out = value;
  const children = stripRows(value.children);
  if (children !== value.children) out = { ...out, children };
  for (const [name, nodes] of Object.entries(value.roots ?? {})) {
    const kept = stripRows(nodes);
    if (kept !== nodes) out = { ...out, roots: { ...out.roots, [name]: kept } };
  }
  return out;
}
/** The selected cells, when there is more than one. */
function cellsAcross(
  { state }: Transaction,
  selection = state.selection
): TableArea | null {
  const isCaret = selection?.kind === 'text' && isCollapsed(selection.range);
  const area = selection && !isCaret ? areaAt(state, selection) : null;
  const isMany = selection?.kind === 'grid' || area?.anchor !== area?.focus;
  return isMany ? area : null;
}
/** Clears the cells of a selection or a range over more than one, and puts text in the one that it ends in. */
function typeOverCells(tx: Transaction, text: string, target?: Span): boolean {
  const area = cellsAcross(tx, target && { kind: 'text', range: target });
  if (!area) return false;
  const over = target ?? rangeOf(tx.state.selection);
  const [first] = over ? runsIn(tx.state.doc, over) : [];
  const from = over && point(ends(over).from, ends(over).root);
  const marks = first?.marks ?? (from ? marksAt(tx.state, from) : {});
  if (target) select(tx, target);
  tableClearCells(tx);
  const last = elementOf(tx, area.focus);
  if (last) {
    const typed = { children: [{ ...marks, text }], type: 'paragraph' };
    replace(tx, last.start, last.end, last.root, [typed]);
    select(tx, point(last.start + 1 + text.length, last.root));
  }
  return true;
}
/** The widths that a table draws its columns with once it has stored any, so that none of them disappears. */
function drawnWidths(table: ElementNode, least = 0): number[] | null {
  const stored = readStoredTableWidths(table);
  if (!stored?.length) return null;
  const length = Math.max(TableMap.get(table).width, stored.length);
  return range(0, length - 1).map((i) =>
    isWidth(stored[i]) ? stored[i] : Math.max(100, least)
  );
}
const px = (size: unknown) =>
  typeof size === 'number' ? `${size}px` : undefined;
const textOr = (v: unknown) => (typeof v === 'string' ? v : undefined);
/** How an element looks where no component draws it. */
const drawAs = (
  type: string,
  renderer: (node: ElementNode) => Drawn,
  reads?: readonly string[]
) =>
  provide(
    domElementSpecFacet,
    { ...(reads && { reads }), renderer, type },
    { precedence: 'low' }
  );
const BOOLEAN = { kind: 'boolean' } as const;
const NUMBER = { kind: 'number' } as const;
const STRING = { kind: 'string' } as const;
/** Table cell plugin registering isolating cell elements (`tableCell`). */
export const TableCellPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      nodeSchema(
        {
          content: 'block+',
          group: '',
          isolating: true,
          properties: {
            background: STRING,
            backgroundColor: STRING,
            borders: { kind: 'object' },
            colSpan: NUMBER,
            header: BOOLEAN,
            rowSpan: NUMBER,
            verticalAlign: {
              kind: 'enum',
              values: ['top', 'middle', 'bottom'],
            },
          },
          type: 'tableCell',
        },
        'tableCell'
      ),
      drawAs(
        'tableCell',
        (cell) => {
          const [colSpan, rowSpan] = [getColSpan(cell), getRowSpan(cell)];
          return draw({
            attrs: {
              colspan: colSpan > 1 ? String(colSpan) : undefined,
              rowspan: rowSpan > 1 ? String(rowSpan) : undefined,
            },
            style: {
              backgroundColor: textOr(cell.background ?? cell.backgroundColor),
              verticalAlign: textOr(cell.verticalAlign),
            },
            tag: cell.header === true ? 'th' : 'td',
          });
        },
        [
          'colspan',
          'colSpan',
          'rowspan',
          'rowSpan',
          'background',
          'backgroundColor',
          'verticalAlign',
          'header',
        ]
      ),
    ],
    key: 'tableCell',
  });
/** Table row plugin registering row container elements (`tableRow`). */
export const TableRowPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      nodeSchema(
        {
          content: '(tableCell|td|th)*',
          group: '',
          properties: { height: NUMBER, size: NUMBER },
          type: 'tableRow',
        },
        'tableRow'
      ),
      provide(contributionFacet, {
        id: 'core.exportValue',
        pluginKey: 'tableRow',
        value: exportRows,
      }),
      drawAs(
        'tableRow',
        ({ height, size }) =>
          draw({ style: { height: px(height) ?? px(size) }, tag: 'tr' }),
        ['height', 'size']
      ),
    ],
    key: 'tableRow',
    requires: [TableCellPlugin],
  });
/** Table plugin registering tables, their commands and the selection of their cells. */
export const TablePlugin =
  /*#__PURE__*/
  definePlugin<TablePluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        {
          content: '(tableRow|tr)+',
          properties: {
            borderStyle: {
              kind: 'enum',
              values: ['grid', 'horizontal', 'none'],
            },
            colSizes: { kind: 'array' },
            columnWidths: {
              kind: 'array',
              validate: (value) =>
                Array.isArray(value) &&
                value.every((width) => width === null || isWidth(width)),
            },
            density: { kind: 'enum', values: ['comfortable', 'compact'] },
            layout: { kind: 'enum', values: ['default', 'full', 'wide'] },
            marginLeft: {
              kind: 'number',
              validate: (margin) => margin === 0 || isWidth(margin),
            },
            stickyColumn: BOOLEAN,
            stickyHeader: BOOLEAN,
            striped: BOOLEAN,
          },
          type: 'table',
        },
        'table'
      ),
      drawAs('table', (table) => {
        const body = { children: [0] as const, tag: 'tbody' };
        const widths = drawnWidths(table, options.minColumnWidth);
        if (!widths) return draw({ children: [body], tag: 'table' });
        const cols = widths.map((width) => ({
          children: [],
          style: { width: px(width) },
          tag: 'col',
        }));
        const drawn = {
          children: [{ children: cols, tag: 'colgroup' }, body],
          style: { tableLayout: 'fixed', width: px(sum(widths)) },
          tag: 'table',
        };
        return draw({
          attrs: { 'data-table-scroll': 'true' },
          children: [drawn],
          style: { overflowX: 'auto' },
          tag: 'div',
        });
      }),
      provide(pluginStoreFacet, {
        initialState: () => ({ ...options }),
        key: 'table',
      }),
      provide(contributionFacet, {
        id: 'table.hasCellSelection',
        pluginKey: 'table',
        value: (editor: Editor): boolean => {
          const selection = selectionOf(editor);
          const count = selection?.kind === 'node' ? selection.keys.length : 0;
          return count > 1 && areaAt(editor)?.slots.length === count;
        },
      }),
      provide(contributionFacet, {
        id: 'table.upsert',
        pluginKey: 'table',
        value: (_editor: Editor, tx: Transaction) =>
          tableInsert(tx, { header: true }, { select: true }),
      }),
      provide(viewFacet, highlightTableSelection),
      provide(gridFacet, {
        cells: (state) => {
          const area = state.selection?.kind === 'grid' && areaAt(state);
          if (!area) return null;
          return blocksOf(state, area.slots).map(({ end, root, start }) =>
            span(start, end, root)
          );
        },
        copy: copyCells,
        paste: pasteSlice,
        type: typeOverCells,
      }),
      provide(correctionFacet, {
        builtin: 'table-rect',
        check: () => [],
        id: 'table-rect',
        type: 'table',
      }),
      provide(renderStaticFacet, {
        options,
        render: (_node, childrenHtml) =>
          `<table><tbody>${childrenHtml}</tbody></table>`,
        type: 'table',
      }),
      keymap('table', {
        clearCells: {
          handler: ({ editor }) =>
            selectionOf(editor)?.kind === 'grid' &&
            edit(editor, tableClearCells, {
              merge: false,
              tags: ['table:clearCells'],
            }),
          keys: ['backspace', 'delete'],
        },
      }),
      override(Delete, ({ next, tx }) =>
        cellsAcross(tx) ? tableClearCells(tx) : next()
      ),
      override(
        InsertText,
        ({ input, next, tx }) => typeOverCells(tx, input) || next()
      ),
      override(
        InsertSlice,
        ({ input, next, tx }) => pasteSlice(tx, input) || next()
      ),
    ],
    key: 'table',
    options: {},
    requires: [TableRowPlugin],
  });
