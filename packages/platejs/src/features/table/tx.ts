import { nodesInsert, nodesSet, nodesReplaceChildren } from '../../core';
import { cloneValue } from '../../core/clone';
import { findAncestor } from '../../core/node-query';
import { isNumber, isString, asObject } from '../../core/plugin-utils';
import { definePlugin } from '../../core/plugins';
import { resolveScopePath } from '../../core/scope-coords';
import { TABLE_ROW_TYPES } from '../../core/selected-cells';
import { normalizeRoot } from '../../core/step-validate';
import { getNodeAtDoc } from '../../core/steps';
import { defineTxExtension } from '../../core/surfaces';
import { getTxDraft } from '../../core/tx';
import { assertOpen } from '../../core/tx-operations';
import type { Transaction } from '../../core/tx-types';
import {
  type ElementNode,
  type Path,
  type Point,
  type Selection,
  isElementNode,
} from '../../core/types';
import { getSelectionRoot } from '../../core/verbs/selection';
import { tableResize, tableSetCellBackground } from './api';
import type { TableResize } from './types';

/** Binds row, column and cell commands to the current transaction. */
export function tableCommands(tx: Transaction) {
  const draft = getTxDraft(tx);
  type TableAxisOpts = {
    readonly at?: Path | Point | Selection | null;
    readonly before?: boolean;
    readonly index?: number;
    readonly root?: string;
  };
  interface PlacedCell {
    readonly c: number;
    readonly cell: ElementNode;
    readonly col: number;
    readonly colSpan: number;
    readonly r: number;
    readonly rowSpan: number;
  }

  const getSpan = (
    cell: Readonly<Record<string, unknown>>,
    key: 'colSpan' | 'rowSpan'
  ): number => {
    const raw = cell[key];
    return isNumber(raw) && Number.isSafeInteger(raw) && raw > 1
      ? Math.min(1000, raw)
      : 1;
  };

  const buildGrid = (rows: readonly ElementNode[]) => {
    const height = rows.length;
    const occupied: PlacedCell[][] = Array.from({ length: height }, () => []);
    const rowType = rows[0].type;
    let cellType: string | undefined;
    let paraType = draft.activeSchema.nodes.has('paragraph')
      ? 'paragraph'
      : 'p';
    const byRow: PlacedCell[][] = Array.from({ length: height }, () => []);
    let width = 0;
    for (let r = 0; r < height; r += 1) {
      const row = rows[r];
      let col = 0;
      for (let c = 0; c < row.children.length; c += 1) {
        const child = row.children[c];
        if (!isElementNode(child)) continue;
        if (!cellType) {
          const inner = child.children[0];
          if (isElementNode(inner)) paraType = inner.type;
          if (
            child.type === 'td' ||
            child.type === 'tableCell' ||
            child.type === 'table-cell'
          ) {
            cellType = child.type;
          }
        }
        while (occupied[r][col]) col += 1;
        const cs = getSpan(child, 'colSpan');
        const rs = Math.min(height - r, getSpan(child, 'rowSpan'));
        const placed: PlacedCell = {
          c,
          cell: child,
          col,
          colSpan: cs,
          r,
          rowSpan: rs,
        };
        byRow[r].push(placed);
        for (let rr = r; rr < r + rs; rr += 1) {
          for (let cc = col; cc < col + cs; cc += 1) {
            occupied[rr][cc] ??= placed;
          }
        }
        if (col + cs > width) width = col + cs;
        col += cs;
      }
    }
    const emptyCell = (): ElementNode => ({
      children: [{ children: [{ text: '' }], type: paraType }],
      type: cellType ?? (rowType === 'tableRow' ? 'tableCell' : 'td'),
    });
    return { byRow, occupied, width, emptyCell, rowType };
  };

  const editAxis =
    (axis: 'row' | 'column', insert: boolean) =>
    (
      tablePathOrOpts?: Path | TableAxisOpts,
      explicitIndex?: number
    ): boolean => {
      const opts: TableAxisOpts | undefined = Array.isArray(tablePathOrOpts)
        ? undefined
        : asObject(tablePathOrOpts);
      const selRoot = normalizeRoot(
        opts?.root ?? getSelectionRoot(draft, draft.curSel)
      );
      const target = Array.isArray(tablePathOrOpts)
        ? tablePathOrOpts
        : (opts?.at ?? draft.curSel);
      let candidatePath: Path | undefined;
      if (Array.isArray(target)) candidatePath = target;
      else if (target && typeof target === 'object') {
        if ('path' in target && Array.isArray(target.path)) {
          candidatePath = target.path;
        } else if ('kind' in target) {
          if (target.kind === 'text') candidatePath = target.anchor.path;
          if (target.kind === 'node') candidatePath = target.paths[0];
          if (target.kind === 'grid') candidatePath = target.tablePath;
        }
      }
      if (!candidatePath?.length) return false;
      const rawCandidatePath = resolveScopePath(
        tx,
        candidatePath,
        'node',
        selRoot
      );

      const table = findAncestor(
        (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
        rawCandidatePath,
        selRoot,
        null,
        (node) => node.type === 'table',
        rawCandidatePath.length
      );
      if (!table) return false;
      let [containerNode, containerPath] = table;
      if (rawCandidatePath.length > containerPath.length) {
        const maybeSectionIdx = rawCandidatePath[containerPath.length];
        const maybeSection = containerNode.children[maybeSectionIdx];
        if (
          maybeSection &&
          isElementNode(maybeSection) &&
          (maybeSection.type === 'tbody' ||
            maybeSection.type === 'thead' ||
            maybeSection.type === 'tfoot')
        ) {
          containerPath = [...containerPath, maybeSectionIdx];
          containerNode = maybeSection;
        }
      }
      const rows: ElementNode[] = [];
      const rowChildIndices: number[] = [];
      for (let i = 0; i < containerNode.children.length; i += 1) {
        const child = containerNode.children[i];
        if (isElementNode(child) && TABLE_ROW_TYPES.has(child.type)) {
          rows.push(child);
          rowChildIndices.push(i);
        }
      }
      if (!rows.length) return false;
      const rowIdx = rowChildIndices.indexOf(
        rawCandidatePath[containerPath.length]
      );
      const after = insert && !opts?.before;
      const explicitIdx = isNumber(explicitIndex)
        ? explicitIndex
        : isNumber(opts?.index)
          ? opts.index
          : undefined;

      const validIndex = (index: number, size: number) =>
        Number.isSafeInteger(index) &&
        index >= 0 &&
        (insert || (size > 1 && index < size));
      const rowIndex =
        explicitIdx ??
        (rowIdx === -1 ? (insert ? rows.length : 0) : rowIdx + (after ? 1 : 0));
      if (axis === 'row' && !validIndex(rowIndex, rows.length)) {
        return false;
      }
      const { byRow, occupied, width, emptyCell, rowType } = buildGrid(rows);
      const rowPath = (r: number) => [...containerPath, rowChildIndices[r]];
      const changeSpan = (hit: PlacedCell, key: 'rowSpan' | 'colSpan') => {
        const span = hit[key] + (insert ? 1 : -1);
        nodesSet(
          tx,
          { [key]: span > 1 ? span : undefined },
          {
            at: [...containerPath, rowChildIndices[hit.r], hit.c],
            root: selRoot,
          }
        );
      };
      if (axis === 'column') {
        const cellIdx = rawCandidatePath[containerPath.length + 1];
        const cell =
          explicitIdx === undefined && cellIdx !== undefined
            ? byRow[rowIdx]?.find((p) => p.c === cellIdx)
            : undefined;
        const column =
          explicitIdx ??
          (cell ? cell.col + (after ? cell.colSpan : 0) : insert ? width : 0);
        if (!validIndex(column, width)) return false;
        const index = Math.min(column, width);
        for (let r = 0; r < rows.length; r += 1) {
          const hit = occupied[r][index];
          if (insert && (!hit || hit.col === index)) {
            const at = byRow[r].filter((p) => p.col < index).length;
            nodesInsert(tx, [emptyCell()], {
              at: [...rowPath(r), at],
              root: selRoot,
            });
          } else if (hit?.r === r) {
            if (hit.colSpan > 1) changeSpan(hit, 'colSpan');
            else {
              nodesReplaceChildren(tx, [], {
                at: rowPath(r),
                count: 1,
                index: hit.c,
                root: selRoot,
              });
            }
          }
        }
        return true;
      }
      const index = Math.min(rowIndex, rows.length);
      let spanningCols = 0;
      for (let r = 0; r < index; r += 1) {
        for (const cell of byRow[r]) {
          if (r + cell.rowSpan > index) {
            spanningCols += cell.colSpan;
            changeSpan(cell, 'rowSpan');
          }
        }
      }
      if (insert) {
        const at = rowChildIndices[index] ?? rowChildIndices[index - 1] + 1;
        const children = Array.from(
          { length: Math.max(1, width - spanningCols) },
          emptyCell
        );
        nodesInsert(tx, [{ children, type: rowType }], {
          at: [...containerPath, at],
          root: selRoot,
        });
      } else {
        const nextRow = byRow[index + 1];
        let inserted = 0;
        for (const carry of byRow[index]) {
          if (carry.rowSpan <= 1) continue;
          const cell = { ...cloneValue(carry.cell) };
          if (carry.rowSpan > 2) cell.rowSpan = carry.rowSpan - 1;
          else delete cell.rowSpan;
          if (carry.colSpan > 1) cell.colSpan = carry.colSpan;
          if (!isString(cell.type) || !cell.type) {
            cell.type = emptyCell().type;
          }
          if (!cell.children.length) cell.children = emptyCell().children;
          const at = nextRow.filter((p) => p.col < carry.col).length + inserted;
          nodesInsert(tx, [cell], {
            at: [...rowPath(index + 1), at],
            root: selRoot,
          });
          inserted += 1;
        }
        nodesReplaceChildren(tx, [], {
          at: containerPath,
          count: 1,
          index: rowChildIndices[index],
          root: selRoot,
        });
      }
      return true;
    };
  const removeColumn = editAxis('column', false);
  const removeRow = editAxis('row', false);
  const runTableCommand = (
    command: 'resize' | 'setCellBackground',
    input: unknown
  ): boolean => {
    assertOpen(draft);
    const editor = draft.params.editor as
      | import('../../core/editor-types').Editor
      | undefined;
    if (!editor?.kit.pluginsByKey.has('table')) return false;
    return command === 'resize'
      ? tableResize(tx, input as TableResize & { readonly at?: unknown })
      : tableSetCellBackground(
          tx,
          input as Readonly<{ at?: unknown; color: string | null }>
        );
  };

  return {
    deleteColumn: removeColumn,
    deleteRow: removeRow,
    insertColumn: editAxis('column', true),
    insertRow: editAxis('row', true),
    removeColumn,
    removeRow,
    resize: (input: unknown) => runTableCommand('resize', input),
    setCellBackground: (input: unknown) =>
      runTableCommand('setCellBackground', input),
  };
}

/** Adds the table command domain to transactions created with this kit. */
export const TableTx =
  /*#__PURE__*/
  definePlugin({
    key: '__tableTx',
    surfaces: [defineTxExtension('table', tableCommands)],
  });
