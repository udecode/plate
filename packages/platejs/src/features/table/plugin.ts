import {
  contributionFacet,
  correctionFacet,
  definePlugin,
  Delete,
  type DocumentJSON,
  domElementSpecFacet,
  draw,
  type Editor,
  type EditorState,
  editorOf,
  elementOf,
  ends,
  getPluginStore,
  gridFacet,
  InsertSlice,
  InsertText,
  isElementNode,
  keymap,
  lifecycleFacet,
  marksAt,
  type NodeJSON,
  nodeSchema,
  override,
  pluginStoreFacet,
  point,
  provide,
  renderStaticFacet,
  replace,
  runsIn,
  select,
  selectionOf,
  type Span,
  type Transaction,
} from '../../core';
import { viewFacet } from '../../core/mounted';
import { hasAnyType } from '../../kernel/model/slice';
import { registerTableConfigGetter, resolveTableConfig } from './api';
import { highlightTableSelection } from './highlight';
import {
  clearCellsTx,
  copyGridSelection,
  insertTableTx,
  pasteSliceIntoGrid,
} from './ops';
import { gridSelectionCellSpans, tableSelectionAt } from './queries';
import { tableAndCellAtPoint } from './table-map';
import {
  defaultTableOptions,
  type TablePluginOptions,
  type TableSelection,
} from './types';

const stripped = new WeakMap<readonly NodeJSON[], readonly NodeJSON[]>();
/** The same nodes, with rows that hold only empty text left without children. Copies only what has such a row in it. */
function stripEmptyRowTextNodes(
  nodes: readonly NodeJSON[]
): readonly NodeJSON[] {
  const known = stripped.get(nodes);
  if (known) return known;
  let out: NodeJSON[] | undefined;
  for (const [i, node] of nodes.entries()) {
    if (!isElementNode(node) || !node.children.length) continue;
    let { children } = node;
    if (children.some(isElementNode)) {
      children = stripEmptyRowTextNodes(children);
    } else if (
      (node.type === 'tableRow' || node.type === 'tr') &&
      children.every((child) => !isElementNode(child) && child.text === '')
    ) {
      children = [];
    }
    if (children === node.children) continue;
    out ??= [...nodes];
    out[i] = { ...node, children };
  }
  if (Object.isFrozen(nodes)) stripped.set(nodes, out ?? nodes);
  return out ?? nodes;
}

function stripEmptyTableRowsExport(
  state: EditorState,
  value: DocumentJSON
): DocumentJSON {
  if (state?.doc && !hasAnyType(state.doc, state.schema, ['tableRow', 'tr'])) {
    return value;
  }
  let out = value;
  const children = stripEmptyRowTextNodes(value.children);
  if (children !== value.children) out = { ...out, children };
  for (const [name, nodes] of Object.entries(value.roots ?? {})) {
    const cleaned = stripEmptyRowTextNodes(nodes);
    if (cleaned === nodes) continue;
    out = { ...out, roots: { ...out.roots, [name]: cleaned } };
  }
  return out;
}

/** The selected cells, when there is more than one. A caret, or a range inside one cell, needs no look at the grid. */
function cellsAcross(
  { state }: Transaction,
  selection = state.selection
): TableSelection | null {
  if (selection?.kind === 'text') {
    const { anchor, focus } = selection.range;
    if (anchor.pos === focus.pos) return null;
    const first = tableAndCellAtPoint(state, anchor)?.cell.key;
    if (!first || first === tableAndCellAtPoint(state, focus)?.cell.key) {
      return null;
    }
  }
  const cells = tableSelectionAt(state, selection);
  return cells && (selection?.kind === 'grid' || cells.anchor !== cells.focus)
    ? cells
    : null;
}
/** Clears the cells of a selection or a range over more than one, and puts text in the one that it ends in. */
function typeOverCells(tx: Transaction, text: string, target?: Span): boolean {
  const cells = cellsAcross(tx, target && { kind: 'text', range: target });
  if (!cells) return false;
  const range =
    target ??
    (tx.state.selection?.kind === 'text'
      ? tx.state.selection.range
      : undefined);
  let marks: Record<string, unknown> = {};
  if (range) {
    const { from, root } = ends(range);
    const [first] = runsIn(tx.state.doc, range);
    marks = first?.marks ?? marksAt(tx.state, point(from, root));
  }
  if (target) select(tx, target);
  const ed = editorOf(tx);
  clearCellsTx({ config: resolveTableConfig(ed), ed, tx });
  const last = elementOf(tx, cells.focus);
  if (!last) return true;
  replace(tx, last.start, last.end, last.root, [
    { children: [{ ...marks, text }], type: 'paragraph' },
  ]);
  select(tx, point(last.start + 1 + text.length, last.root));
  return true;
}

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
            background: { kind: 'string' },
            backgroundColor: { kind: 'string' },
            borders: { kind: 'object' },
            colSpan: { kind: 'number' },
            header: { kind: 'boolean' },
            rowSpan: { kind: 'number' },
            verticalAlign: {
              kind: 'enum',
              values: ['top', 'middle', 'bottom'],
            },
          },
          type: 'tableCell',
        },
        'tableCell'
      ),
      provide(
        domElementSpecFacet,
        {
          renderer: (el) => {
            const attrs: Record<string, string> = {};
            if (typeof el.colSpan === 'number' && el.colSpan > 1) {
              attrs.colspan = String(el.colSpan);
            }
            if (typeof el.rowSpan === 'number' && el.rowSpan > 1) {
              attrs.rowspan = String(el.rowSpan);
            }
            const style: Record<string, string> = {};
            const bg = el.background ?? el.backgroundColor;
            if (typeof bg === 'string' && bg) style.backgroundColor = bg;
            if (typeof el.verticalAlign === 'string' && el.verticalAlign) {
              style.verticalAlign = el.verticalAlign;
            }
            return draw({
              ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
              ...(Object.keys(style).length > 0 ? { style } : {}),
              tag: el.header === true ? 'th' : 'td',
            });
          },
          type: 'tableCell',
        },
        { precedence: 'low' }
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
          properties: {
            height: { kind: 'number' },
            size: { kind: 'number' },
          },
          type: 'tableRow',
        },
        'tableRow'
      ),
      provide(contributionFacet, {
        id: 'core.exportValue',
        pluginKey: 'tableRow',
        value: stripEmptyTableRowsExport,
      }),
      provide(
        domElementSpecFacet,
        {
          renderer: (el) => {
            const height =
              typeof el.height === 'number'
                ? el.height
                : typeof el.size === 'number'
                  ? el.size
                  : undefined;
            return draw({
              ...(height !== undefined
                ? { style: { height: `${height}px` } }
                : {}),
              tag: 'tr',
            });
          },
          type: 'tableRow',
        },
        { precedence: 'low' }
      ),
    ],
    key: 'tableRow',
    requires: [TableCellPlugin],
  });

/** Edit tables directly over Wave 1's live kernel `readGrid` / `GridPlan` and `gridFacet`. */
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
                value.every(
                  (w) =>
                    w === null ||
                    (typeof w === 'number' && Number.isFinite(w) && w > 0)
                ),
            },
            density: { kind: 'enum', values: ['comfortable', 'compact'] },
            layout: { kind: 'enum', values: ['default', 'full', 'wide'] },
            marginLeft: {
              kind: 'number',
              validate: (v) =>
                typeof v === 'number' && Number.isFinite(v) && v >= 0,
            },
            stickyColumn: { kind: 'boolean' },
            stickyHeader: { kind: 'boolean' },
            striped: { kind: 'boolean' },
          },
          type: 'table',
        },
        'table'
      ),
      provide(
        domElementSpecFacet,
        {
          renderer: () =>
            draw({ children: [{ children: [0], tag: 'tbody' }], tag: 'table' }),
          type: 'table',
        },
        { precedence: 'low' }
      ),
      provide(pluginStoreFacet, {
        initialState: () => ({ ...options }),
        key: 'table',
      }),
      provide(contributionFacet, {
        id: 'table.hasCellSelection',
        pluginKey: 'table',
        value: (editor: Editor): boolean => {
          const sel = selectionOf(editor);
          const cells =
            sel?.kind === 'node' ? (tableSelectionAt(editor)?.cells ?? []) : [];
          if (cells.length < 2 || sel?.kind !== 'node') return false;
          const cellKeys = new Set(cells.map(([, key]) => key));
          return sel.keys.every((key) => cellKeys.has(key));
        },
      }),
      provide(contributionFacet, {
        id: 'table.upsert',
        pluginKey: 'table',
        value: (editor: Editor, tx: Transaction) =>
          insertTableTx(
            { config: resolveTableConfig(editor), ed: editor, tx },
            { header: true },
            { select: true }
          ),
      }),
      provide(lifecycleFacet, {
        key: 'table',
        mount: ({ editor }) => {
          const st = getPluginStore(editor, 'table');
          return registerTableConfigGetter(editor, () => ({
            ...options,
            ...(st.get() as TablePluginOptions),
          }));
        },
      }),
      provide(viewFacet, highlightTableSelection),
      provide(gridFacet, {
        cells: gridSelectionCellSpans,
        copy: copyGridSelection,
        paste: pasteSliceIntoGrid,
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
          handler: ({ editor }: { readonly editor: Editor }): boolean => {
            if (selectionOf(editor)?.kind !== 'grid') return false;
            let cleared = false;
            return (
              editor.update(
                (tx) => {
                  cleared = clearCellsTx({
                    config: resolveTableConfig(editor),
                    ed: editor,
                    tx,
                  });
                },
                { merge: false, tags: ['table:clearCells'] }
              ) !== null && cleared
            );
          },
          keys: ['backspace', 'delete'],
        },
      }),
      override(Delete, ({ next, tx }) => {
        if (cellsAcross(tx)) {
          const ed = editorOf(tx);
          return clearCellsTx({
            config: resolveTableConfig(ed),
            ed,
            tx,
          });
        }
        return next();
      }),
      override(
        InsertText,
        ({ input, next, tx }) => typeOverCells(tx, input) || next()
      ),
      override(InsertSlice, ({ input, next, tx }) => {
        if (pasteSliceIntoGrid(tx, input)) return true;
        return next();
      }),
    ],
    key: 'table',
    options: defaultTableOptions,
    requires: [TableRowPlugin],
  });
