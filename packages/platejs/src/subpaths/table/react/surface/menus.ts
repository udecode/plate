import { useCallback, useMemo } from 'react';

import {
  type Editor,
  elementOf,
  isElementNode,
  type NodeJSON,
  replace,
  select,
  setProps,
} from '../../../../core';
import {
  createEmptyCell,
  createEmptyRow,
  type TableCellElement,
  TableMap,
  tableCanMoveRow,
  tableInsertColumn,
  tableInsertRow,
  tableMoveRow,
  tableRemoveColumn,
  tableRemoveRow,
} from '../../../../features/table';
import {
  getGridColumnSlots,
  getGridRowSlots,
  getTableRowKeys,
  isRtlDomElement,
  keyOfElement,
  preserveTableEditorFocus,
} from '../dom-utils';
import type {
  ResolvedTableLocation,
  TableColumnMenuActions,
  TableColumnMenuState,
  TableControlsResult,
  TableRowMenuActions,
  TableRowMenuState,
} from '../types';
import { setDismissedTableToolbar } from '../use-toolbar';
import type { SurfaceRefs, TableSurfaceContext } from './context';
import {
  canMoveTableColumn,
  getContentTableRowsDom,
  getElementTransformScale,
  getTableAxisAnchor,
  isTableColumnSpanFree,
  moveTableColumnInEditor,
  parseTableSortableNumber,
  TABLE_SORT_COLLATOR,
  TABLE_SURFACE_MIN_COL_WIDTH,
} from './geometry';

export interface SurfaceMenus {
  readonly closeColumnMenu: () => void;
  readonly closeRowMenu: () => void;
  readonly columnActions: TableColumnMenuActions;
  readonly columnMenu: TableColumnMenuState | null;
  readonly getAxisAnchor: TableControlsResult['getAxisAnchor'];
  readonly moveColumnInEditor: (from: number, to: number) => boolean;
  readonly openRowMenu: (target: HTMLElement) => void;
  readonly rowActions: TableRowMenuActions;
  readonly rowMenu: TableRowMenuState | null;
}

function cloneNode<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneNode(item)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = cloneNode(v);
    return out as T;
  }
  return value;
}

function plainTextOf(node: NodeJSON): string {
  if (!isElementNode(node)) return node.text;
  let out = '';
  for (const child of node.children) out += plainTextOf(child);
  return out;
}

function buildTableColumnMenuActions(params: {
  readonly activeColIndex: number;
  readonly editor: Editor | null;
  readonly getTableLocation: () => ResolvedTableLocation | null;
  readonly moveColumnInEditor: (from: number, to: number) => boolean;
  readonly readOnly: boolean;
  readonly refs: SurfaceRefs;
}): TableColumnMenuActions {
  const {
    activeColIndex,
    editor,
    getTableLocation,
    moveColumnInEditor,
    readOnly,
    refs,
  } = params;
  const withLoc = (fn: (ed: Editor, loc: ResolvedTableLocation) => void) => {
    if (!editor || readOnly) return;
    const loc = getTableLocation();
    if (!loc) return;
    fn(editor, loc);
  };

  return {
    clearContents: () =>
      withLoc((ed, loc) => {
        const colIdx = activeColIndex;
        ed.update((tx) => {
          const slots = getGridColumnSlots(tx, loc.tableKey, colIdx);
          for (let i = slots.length - 1; i >= 0; i -= 1) {
            const block = elementOf(tx, slots[i].key);
            if (!block) continue;
            const cellType =
              block.node.type === 'td' || block.node.type === 'th'
                ? 'td'
                : 'tableCell';
            replace(tx, block.at, block.end + 1, block.root, [
              createEmptyCell('', cellType),
            ]);
          }
        });
      }),
    deleteColumn: () =>
      withLoc((ed, loc) => {
        if (!isTableColumnSpanFree(loc.element, activeColIndex)) return;
        tableRemoveColumn(ed, { at: loc.tableKey, index: activeColIndex });
      }),
    distributeColumns: () =>
      withLoc((ed, loc) => {
        const m = TableMap.get(loc.element);
        if (m.width <= 0) return;
        const tableElForDistribute = refs.get('table');
        const totalWidth =
          (tableElForDistribute
            ? tableElForDistribute.getBoundingClientRect().width /
              getElementTransformScale(tableElForDistribute).x
            : 0) || m.width * 120;
        const evenWidth = Math.max(
          TABLE_SURFACE_MIN_COL_WIDTH,
          Math.floor(totalWidth / m.width)
        );
        const widths = Array.from({ length: m.width }, () => evenWidth);
        ed.update((tx) => {
          setProps(tx, loc.tableKey, {
            colSizes: widths,
            columnWidths: widths,
          });
        });
      }),
    duplicate: () =>
      withLoc((ed, loc) => {
        const colIdx = activeColIndex;
        if (!isTableColumnSpanFree(loc.element, colIdx)) return;
        ed.update((tx) => {
          const slots = getGridColumnSlots(tx, loc.tableKey, colIdx);
          for (let i = slots.length - 1; i >= 0; i -= 1) {
            const block = elementOf(tx, slots[i].key);
            if (!block) continue;
            replace(tx, block.end + 1, block.end + 1, block.root, [
              cloneNode(block.node),
            ]);
          }
        });
      }),
    insertAfter: () =>
      withLoc((ed, loc) => {
        tableInsertColumn(ed, { at: loc.tableKey, index: activeColIndex + 1 });
      }),
    insertBefore: () =>
      withLoc((ed, loc) => {
        tableInsertColumn(ed, { at: loc.tableKey, index: activeColIndex });
      }),
    move: (direction) => {
      const targetCol =
        direction === 'next' ? activeColIndex + 1 : activeColIndex - 1;
      moveColumnInEditor(activeColIndex, targetCol);
    },
    select: () =>
      withLoc((ed, loc) => {
        const entries = getGridColumnSlots(ed, loc.tableKey, activeColIndex);
        const firstKey = entries[0]?.key;
        const lastKey = entries.at(-1)?.key ?? firstKey;
        if (!firstKey || !lastKey) return;
        ed.update((tx) =>
          select(tx, {
            anchor: firstKey,
            focus: lastKey,
            kind: 'grid',
            table: loc.tableKey,
          })
        );
        preserveTableEditorFocus(ed, loc.root);
      }),
    setBackground: (color) =>
      withLoc((ed, loc) => {
        ed.update((tx) => {
          for (const slot of getGridColumnSlots(
            tx,
            loc.tableKey,
            activeColIndex
          )) {
            setProps(tx, slot.key, {
              background: color,
              backgroundColor: color,
            });
          }
        });
      }),
    sort: (direction) =>
      withLoc((ed, loc) => {
        const rows = loc.element.children.filter(isElementNode);
        if (rows.length <= 1) return;
        let startIdx = 0;
        while (startIdx < rows.length) {
          const cells = rows[startIdx].children.filter(isElementNode);
          if (
            cells.length > 0 &&
            cells.every(
              (c) => c.type === 'th' || (c as TableCellElement).header === true
            )
          ) {
            startIdx += 1;
          } else {
            break;
          }
        }
        const sortable = rows.slice(startIdx);
        if (sortable.length <= 1) return;
        const entries = sortable.map((row, order) => {
          const cell = row.children[activeColIndex];
          const text = (cell ? plainTextOf(cell) : '').trim();
          return {
            blank: text.length === 0,
            order,
            parsed: text.length > 0 ? parseTableSortableNumber(text) : null,
            row,
            text,
          };
        });
        const nonEmpty = entries.filter((e) => !e.blank);
        const firstUnit = nonEmpty[0]?.parsed?.unit;
        const numericMode =
          nonEmpty.length > 0 &&
          firstUnit !== undefined &&
          nonEmpty.every(
            (e) => e.parsed !== null && e.parsed.unit === firstUnit
          );
        const sign = direction === 'desc' ? -1 : 1;
        const sorted = [...entries].sort((left, right) => {
          if (left.blank && right.blank) return left.order - right.order;
          if (left.blank) return 1;
          if (right.blank) return -1;
          const cmp =
            numericMode && left.parsed !== null && right.parsed !== null
              ? left.parsed.value - right.parsed.value
              : TABLE_SORT_COLLATOR.compare(left.text, right.text);
          if (cmp !== 0) return cmp * sign;
          return left.order - right.order;
        });
        if (!sorted.some((e, i) => e.order !== i)) return;
        ed.update((tx) => {
          const rowKeys = getTableRowKeys(tx, loc.tableKey);
          const firstKey = rowKeys[startIdx];
          const lastKey = rowKeys[startIdx + sortable.length - 1];
          const firstBlock = firstKey ? elementOf(tx, firstKey) : null;
          const lastBlock = lastKey ? elementOf(tx, lastKey) : null;
          if (!firstBlock || !lastBlock) return;
          replace(
            tx,
            firstBlock.at,
            lastBlock.end + 1,
            firstBlock.root,
            sorted.map((e) => cloneNode(e.row))
          );
        });
      }),
    toggleHeader: () =>
      withLoc((ed, loc) => {
        const entries = getGridColumnSlots(ed, loc.tableKey, activeColIndex);
        if (entries.length === 0) return;
        const singleColEntries = entries.filter((e) => e.colSpan === 1);
        const targetEntries =
          singleColEntries.length > 0 ? singleColEntries : entries;
        const allHeader = targetEntries.every((entry) => {
          const cell = elementOf(ed, entry.key)?.node;
          return (
            isElementNode(cell) &&
            (cell.type === 'th' || (cell as TableCellElement).header === true)
          );
        });
        const nextHeader = !allHeader;
        ed.update((tx) => {
          for (const entry of targetEntries) {
            const cell = elementOf(tx, entry.key)?.node;
            if (!isElementNode(cell)) continue;
            const isTdOrTh = cell.type === 'td' || cell.type === 'th';
            setProps(tx, entry.key, {
              header: nextHeader,
              ...(isTdOrTh ? { type: nextHeader ? 'th' : 'td' } : {}),
            });
          }
        });
      }),
  };
}

function buildTableRowMenuActions(params: {
  readonly activeRowIndex: number;
  readonly editor: Editor | null;
  readonly getTableLocation: () => ResolvedTableLocation | null;
  readonly readOnly: boolean;
  readonly setActiveRowIndex: (index: number) => void;
}): TableRowMenuActions {
  const {
    activeRowIndex,
    editor,
    getTableLocation,
    readOnly,
    setActiveRowIndex,
  } = params;
  const withLoc = (fn: (ed: Editor, loc: ResolvedTableLocation) => void) => {
    if (!editor || readOnly) return;
    const loc = getTableLocation();
    if (!loc) return;
    fn(editor, loc);
  };

  return {
    clearContents: () =>
      withLoc((ed, loc) => {
        const row = loc.element.children[activeRowIndex];
        if (!isElementNode(row)) return;
        ed.update((tx) => {
          const rowKey = getTableRowKeys(tx, loc.tableKey)[activeRowIndex];
          const block = rowKey ? elementOf(tx, rowKey) : null;
          if (!block) return;
          replace(tx, block.at, block.end + 1, block.root, [
            createEmptyRow(Math.max(1, row.children.length), {
              rowType: row.type === 'tr' ? 'tr' : 'tableRow',
            }),
          ]);
        });
      }),
    deleteRow: () =>
      withLoc((ed, loc) => {
        tableRemoveRow(ed, { at: loc.tableKey, index: activeRowIndex });
      }),
    duplicate: () =>
      withLoc((ed, loc) => {
        const row = loc.element.children[activeRowIndex];
        if (!isElementNode(row)) return;
        ed.update((tx) => {
          const rowKey = getTableRowKeys(tx, loc.tableKey)[activeRowIndex];
          const block = rowKey ? elementOf(tx, rowKey) : null;
          if (!block) return;
          replace(tx, block.end + 1, block.end + 1, block.root, [
            cloneNode(row),
          ]);
        });
      }),
    insertAfter: () =>
      withLoc((ed, loc) => {
        tableInsertRow(ed, { at: loc.tableKey, index: activeRowIndex + 1 });
      }),
    insertBefore: () =>
      withLoc((ed, loc) => {
        tableInsertRow(ed, { at: loc.tableKey, index: activeRowIndex });
      }),
    move: (direction) =>
      withLoc((ed, loc) => {
        const targetRow =
          direction === 'next' ? activeRowIndex + 1 : activeRowIndex - 1;
        if (
          !tableMoveRow(ed, {
            at: loc.tableKey,
            from: activeRowIndex,
            to: targetRow,
          })
        ) {
          return;
        }
        setActiveRowIndex(targetRow);
      }),
    select: () =>
      withLoc((ed, loc) => {
        const entries = getGridRowSlots(ed, loc.tableKey, activeRowIndex);
        const firstKey = entries[0]?.key;
        const lastKey = entries.at(-1)?.key ?? firstKey;
        if (!firstKey || !lastKey) return;
        ed.update((tx) =>
          select(tx, {
            anchor: firstKey,
            focus: lastKey,
            kind: 'grid',
            table: loc.tableKey,
          })
        );
        preserveTableEditorFocus(ed, loc.root);
      }),
    setBackground: (color) =>
      withLoc((ed, loc) => {
        ed.update((tx) => {
          for (const slot of getGridRowSlots(
            tx,
            loc.tableKey,
            activeRowIndex
          )) {
            setProps(tx, slot.key, {
              background: color,
              backgroundColor: color,
            });
          }
        });
      }),
    toggleHeader: () =>
      withLoc((ed, loc) => {
        const slots = getGridRowSlots(ed, loc.tableKey, activeRowIndex);
        if (slots.length === 0) return;
        const allHeader = slots.every((slot) => {
          const cell = elementOf(ed, slot.key)?.node;
          return (
            isElementNode(cell) &&
            (cell.type === 'th' || (cell as TableCellElement).header === true)
          );
        });
        const nextHeader = !allHeader;
        ed.update((tx) => {
          for (const slot of slots) {
            const cell = elementOf(tx, slot.key)?.node;
            if (!isElementNode(cell)) continue;
            const isTdOrTh = cell.type === 'td' || cell.type === 'th';
            setProps(tx, slot.key, {
              header: nextHeader,
              ...(isTdOrTh ? { type: nextHeader ? 'th' : 'td' } : {}),
            });
          }
        });
      }),
    toggleRepeatHeader: () =>
      withLoc((ed, loc) => {
        ed.update((tx) => {
          setProps(tx, loc.tableKey, {
            stickyHeader: !loc.element.stickyHeader,
          });
        });
      }),
  };
}

/** Provides row and column menu states, anchors, and mutation actions for a table surface. */
export function useSurfaceMenus(ctx: TableSurfaceContext): SurfaceMenus {
  const {
    activeColIndex,
    activeRowIndex,
    columnCount,
    columnMenuOpen,
    editor,
    element,
    enableSort,
    getTableLocation,
    hoveredRowKey,
    readOnly,
    refs,
    rowCount,
    rowMenuOpen,
    selectedSingleFullRow,
    setActiveColIndex,
    setActiveRowIndex,
    setColumnMenuOpen,
    setMenuOpen,
    setRowMenuOpen,
    tableEl,
  } = ctx;

  const closeColumnMenu = useCallback(() => {
    setColumnMenuOpen(false);
    setMenuOpen(false);
  }, [setColumnMenuOpen, setMenuOpen]);

  const closeRowMenu = useCallback(() => {
    setRowMenuOpen(false);
    setMenuOpen(false);
  }, [setMenuOpen, setRowMenuOpen]);

  const openRowMenu = useCallback(
    (target: HTMLElement) => {
      let resolvedRowIndex: number | null = null;
      const tr = target.closest('tr');
      if (tr && tableEl) {
        const rows = getContentTableRowsDom(tableEl);
        const idx = rows.indexOf(tr);
        if (idx !== -1) resolvedRowIndex = idx;
      } else if (hoveredRowKey && element && editor) {
        for (let r = 0; r < element.children.length; r += 1) {
          const child = element.children[r];
          if (
            isElementNode(child) &&
            String(keyOfElement(editor, child)) === String(hoveredRowKey)
          ) {
            resolvedRowIndex = r;
            break;
          }
        }
      }
      if (resolvedRowIndex === null && selectedSingleFullRow >= 0) {
        resolvedRowIndex = selectedSingleFullRow;
      }
      if (resolvedRowIndex !== null) {
        setActiveRowIndex(resolvedRowIndex);
        const loc = getTableLocation();
        if (editor && loc) {
          const entries = getGridRowSlots(
            editor,
            loc.tableKey,
            resolvedRowIndex
          );
          const firstKey = entries[0]?.key;
          const lastKey = entries.at(-1)?.key ?? firstKey;
          if (firstKey && lastKey) {
            editor.update((tx) =>
              select(tx, {
                anchor: firstKey,
                focus: lastKey,
                kind: 'grid',
                table: loc.tableKey,
              })
            );
            preserveTableEditorFocus(editor, loc.root);
          }
        }
      }
      if (editor) {
        setDismissedTableToolbar(editor, null);
      }
      setRowMenuOpen(true);
      setMenuOpen(true);
    },
    [
      editor,
      element,
      getTableLocation,
      hoveredRowKey,
      selectedSingleFullRow,
      setActiveRowIndex,
      setMenuOpen,
      setRowMenuOpen,
      tableEl,
    ]
  );

  const moveColumnInEditor = useCallback(
    (from: number, to: number): boolean => {
      if (readOnly) return false;
      if (!moveTableColumnInEditor(editor, getTableLocation(), from, to)) {
        return false;
      }
      setActiveColIndex(to);
      return true;
    },
    [editor, getTableLocation, readOnly, setActiveColIndex]
  );

  const columnActions = useMemo(
    () =>
      buildTableColumnMenuActions({
        activeColIndex,
        editor,
        getTableLocation,
        moveColumnInEditor,
        readOnly,
        refs,
      }),
    [
      activeColIndex,
      editor,
      getTableLocation,
      moveColumnInEditor,
      readOnly,
      refs,
    ]
  );

  const rowActions = useMemo(
    () =>
      buildTableRowMenuActions({
        activeRowIndex,
        editor,
        getTableLocation,
        readOnly,
        setActiveRowIndex,
      }),
    [activeRowIndex, editor, getTableLocation, readOnly, setActiveRowIndex]
  );

  const getAxisAnchor = useCallback<TableControlsResult['getAxisAnchor']>(
    (axis, index) =>
      getTableAxisAnchor(editor, getTableLocation(), axis, index),
    [editor, getTableLocation]
  );

  const colSpanFree = element
    ? isTableColumnSpanFree(element, activeColIndex)
    : false;
  const tableRtl = isRtlDomElement(tableEl);

  const columnMenu: TableColumnMenuState | null = columnMenuOpen
    ? {
        anchor: getAxisAnchor('column', activeColIndex),
        canClear: !readOnly,
        canColor: !readOnly,
        canDelete: !readOnly && columnCount > 1 && colSpanFree,
        canDistribute: !readOnly && columnCount > 1,
        canDuplicate: !readOnly && colSpanFree,
        canHeader: !readOnly,
        canInsertAfter: !readOnly,
        canInsertBefore: !readOnly,
        canSort:
          !readOnly && Boolean(enableSort) && rowCount > 1 && colSpanFree,
        colIndex: activeColIndex,
        isHeader: false,
        next:
          activeColIndex + 1 < columnCount &&
          Boolean(
            element &&
            canMoveTableColumn(element, activeColIndex, activeColIndex + 1)
          ),
        previous:
          activeColIndex > 0 &&
          Boolean(
            element &&
            canMoveTableColumn(element, activeColIndex, activeColIndex - 1)
          ),
        rtl: tableRtl,
      }
    : null;

  const rowMenuLoc = rowMenuOpen ? getTableLocation() : null;
  const rowMenu: TableRowMenuState | null = rowMenuOpen
    ? {
        canClear: !readOnly,
        canColor: !readOnly,
        canDelete: !readOnly && rowCount > 1,
        canDuplicate: !readOnly,
        canHeader: !readOnly,
        canInsert: !readOnly,
        canPinHeader: !readOnly && activeRowIndex === 0,
        isHeader: activeRowIndex === 0 && Boolean(element?.stickyHeader),
        isHeaderPinned: Boolean(element?.stickyHeader),
        next:
          activeRowIndex + 1 < rowCount &&
          Boolean(
            editor &&
            rowMenuLoc &&
            tableCanMoveRow(editor, {
              at: rowMenuLoc.tableKey,
              from: activeRowIndex,
              to: activeRowIndex + 1,
            })
          ),
        previous:
          activeRowIndex > 0 &&
          Boolean(
            editor &&
            rowMenuLoc &&
            tableCanMoveRow(editor, {
              at: rowMenuLoc.tableKey,
              from: activeRowIndex,
              to: activeRowIndex - 1,
            })
          ),
        rtl: tableRtl,
      }
    : null;

  return {
    closeColumnMenu,
    closeRowMenu,
    columnActions,
    columnMenu,
    getAxisAnchor,
    moveColumnInEditor,
    openRowMenu,
    rowActions,
    rowMenu,
  };
}
