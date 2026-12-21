import { useCallback, useMemo } from 'react';

import {
  cloneValue,
  type Editor,
  getPlainText,
  isElementNode,
} from '../../../../core';
import {
  BaseTablePlugin,
  createEmptyCell,
  createEmptyRow,
  type TableCellElement,
  TableMap,
} from '../../../../features/table';
import {
  buildGridSelection,
  clearNativeSelectionPreservingFocus,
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
import type { TableSurfaceContext } from './context';
import {
  canMoveTableColumn,
  getColumnEntriesFromMap,
  getContentTableRowsDom,
  getElementTransformScale,
  getRowEntriesFromMap,
  isRtlDomElement,
  isTableColumnSpanFree,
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
            String(editor.read.key(child)) === String(hoveredRowKey)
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
          const entries = getRowEntriesFromMap(
            loc.element,
            loc.tablePath,
            resolvedRowIndex
          );
          const paths = entries.map((e) => e.path);
          if (paths.length > 0) {
            const lastPath = paths.at(-1) ?? paths[0];
            editor.tx((tx) => {
              tx.setSelection(
                buildGridSelection(loc.tablePath, paths, paths[0], lastPath)
              );
            });
            clearNativeSelectionPreservingFocus(
              editor.api?.dom?.editable?.() ?? null
            );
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
      if (!editor || readOnly) return false;
      const loc = getTableLocation();
      if (!loc || !canMoveTableColumn(loc.element, from, to)) return false;
      editor.tx((tx) => {
        for (let r = 0; r < loc.element.children.length; r += 1) {
          const row = loc.element.children[r];
          if (
            !isElementNode(row) ||
            from >= row.children.length ||
            to >= row.children.length
          ) {
            continue;
          }
          tx.moveNode([...loc.tablePath, r, from], [...loc.tablePath, r, to]);
        }
        const stored = loc.element.columnWidths ?? loc.element.colSizes;
        if (Array.isArray(stored) && stored.length > Math.max(from, to)) {
          const next = [...stored];
          const [moved] = next.splice(from, 1);
          next.splice(to, 0, moved);
          tx.setNodeProps(loc.tablePath, {
            colSizes: next,
            columnWidths: next,
          });
        }
      });
      setActiveColIndex(to);
      return true;
    },
    [editor, getTableLocation, readOnly, setActiveColIndex]
  );

  const columnActions = useMemo<TableColumnMenuActions>(() => {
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
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (!isElementNode(row) || colIdx >= row.children.length) {
                continue;
              }
              tx.removeNodes([...loc.tablePath, r], colIdx, 1);
              tx.insertNodes([...loc.tablePath, r], colIdx, [
                createEmptyCell('', row.type === 'tr' ? 'td' : 'tableCell'),
              ]);
            }
          });
        }),
      deleteColumn: () =>
        withLoc((ed, loc) => {
          if (!isTableColumnSpanFree(loc.element, activeColIndex)) return;
          ed.use(BaseTablePlugin).do.deleteColumn(
            loc.tablePath,
            activeColIndex
          );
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
          ed.tx((tx) => {
            tx.setNodeProps(loc.tablePath, {
              colSizes: widths,
              columnWidths: widths,
            });
          });
        }),
      duplicate: () =>
        withLoc((ed, loc) => {
          const colIdx = activeColIndex;
          if (!isTableColumnSpanFree(loc.element, colIdx)) return;
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (!isElementNode(row) || colIdx >= row.children.length) {
                continue;
              }
              tx.insertNodes([...loc.tablePath, r], colIdx + 1, [
                cloneValue(row.children[colIdx]),
              ]);
            }
          });
        }),
      insertAfter: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.insertColumn(
            loc.tablePath,
            activeColIndex + 1
          );
        }),
      insertBefore: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.insertColumn(
            loc.tablePath,
            activeColIndex
          );
        }),
      move: (direction) => {
        const targetCol =
          direction === 'next' ? activeColIndex + 1 : activeColIndex - 1;
        moveColumnInEditor(activeColIndex, targetCol);
      },
      select: () =>
        withLoc((ed, loc) => {
          const entries = getColumnEntriesFromMap(
            loc.element,
            loc.tablePath,
            activeColIndex
          );
          const paths = entries.map((e) => e.path);
          if (paths.length === 0) return;
          const lastPath = paths.at(-1) ?? paths[0];
          ed.tx((tx) => {
            tx.setSelection(
              buildGridSelection(loc.tablePath, paths, paths[0], lastPath)
            );
          });
          clearNativeSelectionPreservingFocus(
            ed.api?.dom?.editable?.() ?? null
          );
        }),
      setBackground: (color) =>
        withLoc((ed, loc) => {
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (
                !isElementNode(row) ||
                activeColIndex >= row.children.length
              ) {
                continue;
              }
              tx.setNodeProps([...loc.tablePath, r, activeColIndex], {
                background: color ?? undefined,
                backgroundColor: color ?? undefined,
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
                (c) =>
                  c.type === 'th' || (c as TableCellElement).header === true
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
            const text = (cell ? getPlainText([cell]) : '').trim();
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
          ed.tx((tx) => {
            tx.removeNodes(loc.tablePath, startIdx, sortable.length);
            tx.insertNodes(
              loc.tablePath,
              startIdx,
              sorted.map((e) => cloneValue(e.row))
            );
          });
        }),
      toggleHeader: () =>
        withLoc((ed, loc) => {
          const entries = getColumnEntriesFromMap(
            loc.element,
            loc.tablePath,
            activeColIndex
          );
          if (entries.length === 0) return;
          const singleColEntries = entries.filter((e) => e.colSpan === 1);
          const targetEntries =
            singleColEntries.length > 0 ? singleColEntries : entries;
          const allHeader = targetEntries.every((entry) => {
            const row = loc.element.children[entry.physRow];
            if (!isElementNode(row)) return false;
            const cell = row.children[entry.physCol];
            return (
              isElementNode(cell) &&
              (cell.type === 'th' || (cell as TableCellElement).header === true)
            );
          });
          const nextHeader = !allHeader;
          ed.tx((tx) => {
            for (const entry of targetEntries) {
              const row = loc.element.children[entry.physRow];
              if (!isElementNode(row)) continue;
              const cell = row.children[entry.physCol];
              if (!isElementNode(cell)) continue;
              const isTdOrTh = cell.type === 'td' || cell.type === 'th';
              tx.setNodeProps(entry.path, {
                header: nextHeader,
                ...(isTdOrTh ? { type: nextHeader ? 'th' : 'td' } : {}),
              });
            }
          });
        }),
    };
  }, [
    activeColIndex,
    editor,
    getTableLocation,
    moveColumnInEditor,
    readOnly,
    refs,
  ]);

  const rowActions = useMemo<TableRowMenuActions>(() => {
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
          ed.tx((tx) => {
            tx.removeNodes(loc.tablePath, activeRowIndex, 1);
            tx.insertNodes(loc.tablePath, activeRowIndex, [
              createEmptyRow(Math.max(1, row.children.length), {
                rowType: row.type === 'tr' ? 'tr' : 'tableRow',
              }),
            ]);
          });
        }),
      deleteRow: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.deleteRow(loc.tablePath, activeRowIndex);
        }),
      duplicate: () =>
        withLoc((ed, loc) => {
          const row = loc.element.children[activeRowIndex];
          if (!isElementNode(row)) return;
          ed.tx((tx) => {
            tx.insertNodes(loc.tablePath, activeRowIndex + 1, [
              cloneValue(row),
            ]);
          });
        }),
      insertAfter: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.insertRow(
            loc.tablePath,
            activeRowIndex + 1
          );
        }),
      insertBefore: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.insertRow(loc.tablePath, activeRowIndex);
        }),
      move: (direction) =>
        withLoc((ed, loc) => {
          const targetRow =
            direction === 'next' ? activeRowIndex + 1 : activeRowIndex - 1;
          if (targetRow < 0 || targetRow >= loc.element.children.length) return;
          ed.tx((tx) => {
            tx.moveNode(
              [...loc.tablePath, activeRowIndex],
              [...loc.tablePath, targetRow]
            );
          });
          setActiveRowIndex(targetRow);
        }),
      select: () =>
        withLoc((ed, loc) => {
          const entries = getRowEntriesFromMap(
            loc.element,
            loc.tablePath,
            activeRowIndex
          );
          const paths = entries.map((e) => e.path);
          if (paths.length === 0) return;
          const lastPath = paths.at(-1) ?? paths[0];
          ed.tx((tx) => {
            tx.setSelection(
              buildGridSelection(loc.tablePath, paths, paths[0], lastPath)
            );
          });
          clearNativeSelectionPreservingFocus(
            ed.api?.dom?.editable?.() ?? null
          );
        }),
      setBackground: (color) =>
        withLoc((ed, loc) => {
          const row = loc.element.children[activeRowIndex];
          if (!isElementNode(row)) return;
          ed.tx((tx) => {
            for (let c = 0; c < row.children.length; c += 1) {
              tx.setNodeProps([...loc.tablePath, activeRowIndex, c], {
                background: color ?? undefined,
                backgroundColor: color ?? undefined,
              });
            }
          });
        }),
      toggleHeader: () =>
        withLoc((ed, loc) => {
          const row = loc.element.children[activeRowIndex];
          if (!isElementNode(row)) return;
          const cells = row.children.filter(isElementNode);
          if (cells.length === 0) return;
          const allHeader = cells.every(
            (cell) =>
              cell.type === 'th' || (cell as TableCellElement).header === true
          );
          const nextHeader = !allHeader;
          ed.tx((tx) => {
            for (let c = 0; c < row.children.length; c += 1) {
              const cell = row.children[c];
              if (!isElementNode(cell)) continue;
              const isTdOrTh = cell.type === 'td' || cell.type === 'th';
              tx.setNodeProps([...loc.tablePath, activeRowIndex, c], {
                header: nextHeader,
                ...(isTdOrTh ? { type: nextHeader ? 'th' : 'td' } : {}),
              });
            }
          });
        }),
      toggleRepeatHeader: () =>
        withLoc((ed, loc) => {
          ed.tx((tx) => {
            tx.setNodeProps(loc.tablePath, {
              stickyHeader: !loc.element.stickyHeader,
            });
          });
        }),
    };
  }, [activeRowIndex, editor, getTableLocation, readOnly, setActiveRowIndex]);

  const getAxisAnchor = useCallback<TableControlsResult['getAxisAnchor']>(
    (axis, index) => {
      if (!editor) return null;
      const loc = getTableLocation();
      if (!loc) return null;
      const path =
        axis === 'row'
          ? [...loc.tablePath, index]
          : [...loc.tablePath, 0, index];
      const key = editor.read.key(path);
      return key !== null
        ? { colOffset: axis === 'column' ? index : 0, key }
        : null;
    },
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
        next: activeRowIndex + 1 < rowCount,
        previous: activeRowIndex > 0,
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
