import {
  contributionFacet,
  correctionFacet,
  definePlugin,
  Delete,
  type Doc,
  type DocumentJSON,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  getPluginStore,
  gridFacet,
  InsertSlice,
  InsertText,
  isElementNode,
  keymap,
  lifecycleFacet,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  override,
  pluginStoreFacet,
  point,
  provide,
  renderStaticFacet,
  replace,
  select,
  selectionOf,
  sliceOf,
  span,
  type Step,
  type Transaction,
} from '../../core';
import { viewFacet } from '../../core/mounted';
import { registerTableConfigGetter, resolveTableConfig } from './api';
import { readTableGrid, tableAndCellAtPoint, uncrossedGridRect } from './grid';
import { highlightTableSelection } from './highlight';
import { clearCellsTx, copyGridSelection, pasteSliceIntoGrid } from './ops';
import { gridSelectionCellSpans, readTableSelectionInfo } from './queries';
import { getTableRows, isCellElement } from './table-map';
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
  _state: unknown,
  value: DocumentJSON
): DocumentJSON {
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

function nodeText(node: NodeJSON): string {
  if (!isElementNode(node)) return node.text;
  return node.children.map(nodeText).join('');
}

function stripNodeIds(nodes: readonly NodeJSON[]): readonly NodeJSON[] {
  return nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const { id: _id, children, ...rest } = node;
    return { ...rest, children: stripNodeIds(children) };
  });
}

/**
 * Text put over a range that starts in one cell and ends in another takes out the cells between them. Does it as a grid
 * edit, with the text in the last cell. With no cell between them the table is whole, and an undo can look the same.
 */
function repairCrossCellInsertText(
  old: Doc,
  next: Doc,
  dirty: readonly NodeKey[]
): readonly Step[] {
  const changed = new Map<NodeKey, Set<NodeKey>>();
  for (const key of dirty) {
    const was = old.node(key);
    if (!was || !isCellElement(was.value)) continue;
    const now = next.node(key)?.value;
    if (!now || !isElementNode(now) || now.children === was.value.children) {
      continue;
    }
    const table = old
      .resolve(was.at)
      .findLast((around) => isTableAt(old, around.key))?.key;
    if (!table) continue;
    const cells = changed.get(table);
    if (cells) cells.add(key);
    else changed.set(table, new Set([key]));
  }
  const steps: Step[] = [];
  for (const [tableKey, cells] of changed) {
    if (cells.size !== 2) continue;
    const oldEntry = old.node(tableKey);
    const nextEntry = next.node(tableKey);
    if (
      !oldEntry ||
      !isElementNode(oldEntry.value) ||
      !nextEntry ||
      !isElementNode(nextEntry.value) ||
      nextEntry.value.type !== 'table'
    ) {
      continue;
    }
    const oldNode = oldEntry.value;
    const { root } = oldEntry.at;
    const oldGrid = readTableGrid(old, tableKey);
    if (!oldGrid) continue;

    const oldCells: Array<{
      readonly col: number;
      readonly colSpan: number;
      readonly key: NodeKey;
      readonly node: ElementNode;
      readonly row: number;
      readonly rowSpan: number;
    }> = [];
    const seen = new Set<NodeKey>();
    for (let r = 0; r < oldGrid.rows; r += 1) {
      for (let c = 0; c < oldGrid.columns; c += 1) {
        const slot = oldGrid.cell(r, c);
        if (!slot || seen.has(slot.key)) continue;
        seen.add(slot.key);
        const cellEntry = old.node(slot.key);
        if (cellEntry && isElementNode(cellEntry.value)) {
          oldCells.push({
            col: slot.column,
            colSpan: slot.colSpan,
            key: slot.key,
            node: cellEntry.value,
            row: slot.row,
            rowSpan: slot.rowSpan,
          });
        }
      }
    }
    if (oldCells.length < 2) continue;

    const deletedIdx = new Set<number>();
    const modified: number[] = [];
    for (const [i, { key }] of oldCells.entries()) {
      if (cells.has(key)) modified.push(i);
      else if (!next.node(key)) deletedIdx.add(i);
    }
    const [firstMod, lastMod] = modified;
    if (firstMod === undefined || lastMod === undefined || !deletedIdx.size) {
      continue;
    }

    let matchesCutPattern = true;
    for (let i = 0; i < oldCells.length; i += 1) {
      if (i > firstMod && i < lastMod) {
        if (!deletedIdx.has(i)) {
          matchesCutPattern = false;
          break;
        }
      } else if (deletedIdx.has(i)) {
        matchesCutPattern = false;
        break;
      }
    }
    if (!matchesCutPattern) continue;

    const anchorCell = oldCells[firstMod];
    const focusCell = oldCells[lastMod];
    const nextAnchor = next.node(anchorCell.key)?.value;
    const nextFocus = next.node(focusCell.key)?.value;
    if (
      !nextAnchor ||
      !isElementNode(nextAnchor) ||
      !nextFocus ||
      !isElementNode(nextFocus)
    ) {
      continue;
    }
    const typedText = nodeText(nextAnchor);
    const oldAnchorText = nodeText(anchorCell.node);
    const oldFocusText = nodeText(focusCell.node);
    const nextFocusText = nodeText(nextFocus);
    if (
      !typedText ||
      typedText === oldAnchorText ||
      !oldFocusText ||
      nextFocusText !== ''
    ) {
      continue;
    }

    const rect = uncrossedGridRect(
      oldGrid,
      Math.min(anchorCell.row, focusCell.row),
      Math.max(
        anchorCell.row + anchorCell.rowSpan - 1,
        focusCell.row + focusCell.rowSpan - 1
      ),
      Math.min(anchorCell.col, focusCell.col),
      Math.max(
        anchorCell.col + anchorCell.colSpan - 1,
        focusCell.col + focusCell.colSpan - 1
      )
    );
    const coveredKeys = new Set<NodeKey>();
    for (let r = rect.minRow; r <= rect.maxRow; r += 1) {
      for (let c = rect.minCol; c <= rect.maxCol; c += 1) {
        const slot = oldGrid.cell(r, c);
        if (slot) coveredKeys.add(slot.key);
      }
    }

    const cellKeyByNode = new Map<ElementNode, NodeKey>();
    const oldRows = getTableRows(oldNode);
    let cellIdx = 0;
    for (const row of oldRows) {
      for (const child of row.children) {
        if (isCellElement(child)) {
          const match = oldCells[cellIdx];
          if (match) cellKeyByNode.set(child, match.key);
          cellIdx += 1;
        }
      }
    }

    const typedChildren = stripNodeIds(nextAnchor.children);
    const repairedRows: ElementNode[] = oldRows.map((row) => ({
      ...stripNodeIds([{ ...row, children: [] }])[0],
      children: row.children.filter(isCellElement).map((cell) => {
        const key = cellKeyByNode.get(cell);
        const cleanShell = stripNodeIds([
          { ...cell, children: [] },
        ])[0] as ElementNode;
        if (key === focusCell.key) {
          return { ...cleanShell, children: typedChildren };
        }
        if (key && coveredKeys.has(key)) {
          return {
            ...cleanShell,
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
          };
        }
        return { ...cleanShell, children: stripNodeIds(cell.children) };
      }),
    })) as ElementNode[];

    const nextTableEnd = nextEntry.at.pos + widthOfNode(nextEntry.value);
    steps.push({
      fit: 'fit',
      insert: sliceOf(repairedRows),
      kind: 'replace',
      range: span(nextEntry.at.pos + 1, nextTableEnd - 1, root),
    });
  }
  return steps;
}

/** The selected cells, when there is more than one. A caret, or a range inside one cell, needs no look at the grid. */
function cellsAcross({ state }: Transaction): TableSelection | null {
  const { selection } = state;
  if (selection?.kind === 'text') {
    const { anchor, focus } = selection.range;
    if (anchor.pos === focus.pos) return null;
    const first = tableAndCellAtPoint(state, anchor)?.cell.key;
    if (!first || first === tableAndCellAtPoint(state, focus)?.cell.key) {
      return null;
    }
  }
  const cells = readTableSelectionInfo(state);
  return cells && (selection?.kind === 'grid' || cells.anchor !== cells.focus)
    ? cells
    : null;
}

const isTableAt = (doc: Doc, key: NodeKey) => {
  const node = doc.node(key)?.value;
  return !!node && isElementNode(node) && node.type === 'table';
};

function widthOfNode(node: NodeJSON): number {
  if (!isElementNode(node)) return node.text.length;
  let total = 2;
  for (const child of node.children) total += widthOfNode(child);
  return total;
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
      }),
      provide(correctionFacet, {
        builtin: 'table-rect',
        check: repairCrossCellInsertText,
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
      override(InsertText, ({ input, next, tx }) => {
        const sel = cellsAcross(tx);
        if (sel) {
          const ed = editorOf(tx);
          clearCellsTx({ config: resolveTableConfig(ed), ed, tx });
          const focusCell = elementOf(tx, sel.focus);
          if (focusCell) {
            replace(tx, focusCell.start, focusCell.end, focusCell.root, [
              { children: [{ text: input }], type: 'paragraph' },
            ]);
            const updated = elementOf(tx, sel.focus);
            if (updated) {
              select(tx, point(updated.start + 1 + input.length, updated.root));
            }
          }
          return true;
        }
        return next();
      }),
      override(InsertSlice, ({ input, next, tx }) => {
        if (pasteSliceIntoGrid(tx, input)) return true;
        return next();
      }),
    ],
    key: 'table',
    options: defaultTableOptions,
    requires: [TableRowPlugin],
  });
