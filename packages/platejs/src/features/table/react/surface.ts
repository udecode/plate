import type * as React from 'react';

import {
  measureDomColumnWidths,
  openTableGrid,
  tableCreateResize,
  type TableElement,
  tableInsertColumn,
  tableInsertRow,
  type TableLockState,
  tableLockState,
  TableMap,
  tableResize,
  tableSelect,
  type TableSortDirection,
  UNLOCKED_TABLE_LOCK_STATE,
} from '..';
import { type Editor, type NodeKey, setProps } from '../../../core';
import { sameJson } from '../../../core/json';
import type { Mounted } from '../../../dom';
import { nodeKeyOf } from '../../../dom/node-key';
import { findSlot } from '../queries';
import {
  bandAt,
  cutFor,
  readPositiveTableWidths,
  readStoredTableWidths,
  type TableAxis,
  type TableBand,
} from '../table-map';
import {
  extendTable,
  moveTableBand,
  readBandMenu,
  sortTableRows,
  type TableBandMenu,
} from './bands';
import {
  cellKeyOf,
  isRtlDomElement,
  preserveTableEditorFocus,
  tableBlockOf,
  type TableDom,
  tableDomOf,
  type TableFacts,
} from './dom-utils';
import { cellsOf } from './navigate';
import {
  columnVariable,
  paintTableColumns,
  syncTableDom,
} from './passive-table';

const EDGE = 8;
const LEAVE_MS = 200;
const KEY_STEP = 16;
const MIN_ROW_HEIGHT = 24;
const ROW_HEIGHT = '--tableRowMinHeight';
const LIVE_CELLS = 400;
const SIDE = { column: 'left', row: 'top' } as const;
const EXTEND_STEP = { column: 80, row: 36 };
const ARROWS = {
  column: ['ArrowLeft', 'ArrowRight'],
  row: ['ArrowUp', 'ArrowDown'],
};
const CHROME = '[data-editor-root-chrome-ignore="true"]';

type PerAxis<T> = Record<TableAxis, T>;
type Press = React.PointerEvent<HTMLElement>;
/** The lines around the cell under the pointer, and the row or column between them that the pointer is on. */
type Lane = Readonly<
  Record<'from' | 'index' | 'to', number> & { isAtStart: boolean }
>;

const NONE: PerAxis<null> = { column: null, row: null };
const START = {
  /** What the pointer does in a drag. */
  cursor: null as 'col-resize' | 'grabbing' | 'row-resize' | null,
  /** New rows or columns that the drag of an extend bar adds so far. */
  extend: null as Readonly<{ axis: TableAxis; count: number }> | null,
  handle: NONE as PerAxis<Readonly<{
    isSelected: boolean;
    /** The row that the handle drags. */
    key?: string;
    style: React.CSSProperties;
  }> | null>,
  hovered: null as NodeKey | null,
  insert: NONE as PerAxis<React.CSSProperties | null>,
  /** Where the dragged rows or columns land. */
  line: NONE as PerAxis<React.CSSProperties | null>,
  menu: null as TableBandMenu | null,
  resize: NONE as PerAxis<React.CSSProperties | null>,
};

type Target = TableDom & TableFacts & { element: TableElement; map: TableMap };

const clamp = (value: number, from: number, to: number) =>
  Math.max(from, Math.min(to, value));
const sumOf = (sizes: readonly number[]) =>
  sizes.reduce((sum, size) => sum + size, 0);
const isMain = ({ button, isPrimary }: Press) => button === 0 && isPrimary;
/** The line that an insert button is on. */
const gapOf = ({ from, isAtStart, to }: Lane) => (isAtStart ? from : to);
/** What a resize handle changes: the one before the cell at its start, or else the last one in it. */
const edgeOf = ({ from, isAtStart, to }: Lane) =>
  (isAtStart && from ? from : to) - 1;

/** Tracks the pointer over the tables of one view, places the controls of one table, and runs its drags. */
export function createTableSurface(editor: Editor, mounted: Mounted | null) {
  const listeners = new Set<() => void>();
  let view = START;
  let table: Target | null = null;
  let hovered: TableDom | null = null;
  let pointer: PointerEvent | null = null;
  let grip: PerAxis<Lane> | null = null;
  /** The rows of the document, without the ones that a component adds. */
  let rows: HTMLElement[] = [];
  /** The lines between rows or columns, as distances from the start of the table. */
  let lines: PerAxis<number[]> = { column: [0], row: [0] };
  /** The space above the text of each row that starts a page. It lies inside of the row. */
  let spaces: number[] = [];
  /** Which cells the table has and where. A drag that started over other ones has nothing to commit. */
  let shape = '';
  const locksOf = new Map<NodeKey, TableLockState>();
  let isRtl = false;
  let guide: HTMLElement | null = null;
  let isDragging = false;
  let cancel = () => {};
  let leaving: ReturnType<typeof setTimeout> | undefined;
  let observer: ResizeObserver | undefined;

  const setView = (next: Partial<typeof view>) => {
    const merged = { ...view, ...next };
    if (sameJson(view, merged)) return;
    view = merged;
    for (const listener of listeners) listener();
  };
  /** Moves the line along a column edge without a render, because it follows each step of a resize. */
  const showGuide = (left: number | null) => {
    if (!guide) return;
    guide.style.display = left === null ? 'none' : 'block';
    guide.style.left = `${left ?? 0}px`;
  };
  const shapeOf = (key?: NodeKey) =>
    JSON.stringify(key ? cellsOf(editor, key) : []);
  /** What `LockPlugin` keeps from edits around a cell. */
  const locksAt = (row: number, column: number) => {
    const key =
      table?.locks.tableContainsLocked &&
      openTableGrid(editor, table.key)?.cell(row, column)?.key;
    if (!key) return UNLOCKED_TABLE_LOCK_STATE;
    const locks = locksOf.get(key) ?? tableLockState(editor, { at: key });
    locksOf.set(key, locks);
    return locks;
  };
  const canResize = (axis: TableAxis) => {
    if (!table || !grip || table.isLocked) return false;
    if (axis === 'column') return !table.suggesting;
    const row = table.element.children[edgeOf(grip.row)];
    return !('locked' in row && row.locked);
  };

  /** How far a pointer is from the start of the table. */
  const distanceOf = (
    axis: TableAxis,
    { clientX, clientY }: Pick<PointerEvent, 'clientX' | 'clientY'>
  ) => {
    if (!table) return 0;
    const { offsetHeight, offsetWidth } = table.tableEl;
    const box = table.tableEl.getBoundingClientRect();
    return axis === 'row'
      ? (clientY - box.top) / (box.height / offsetHeight || 1)
      : (isRtl ? box.right - clientX : clientX - box.left) /
          (box.width / offsetWidth || 1);
  };
  const indexAt = (axis: TableAxis, distance: number) => {
    const index = lines[axis].findLastIndex((line) => line <= distance);
    return clamp(index, 0, lines[axis].length - 2);
  };
  /** Where a distance from the start of the table is in its wrapper. */
  const offsetOf = (axis: TableAxis, distance: number) => {
    if (!table) return 0;
    const { offsetLeft, offsetTop, offsetWidth } = table.tableEl;
    if (axis === 'row') return offsetTop + distance;
    return offsetLeft + (isRtl ? offsetWidth - distance : distance);
  };

  const measure = () => {
    if (!table) return;
    const { map, tableEl } = table;
    rows = [...tableEl.children]
      .flatMap((section) => [...section.children] as HTMLElement[])
      .filter(nodeKeyOf);
    const widths =
      measureDomColumnWidths(tableEl, map.width) ??
      // A table without widths shares its own one out evenly.
      new Array<number>(map.width).fill(tableEl.offsetWidth / map.width || 120);
    let end = 0;
    isRtl = isRtlDomElement(tableEl);
    lines = {
      column: [0, ...widths.map((width) => (end += width))],
      row: [
        ...rows.map((row) => row.offsetTop),
        tableEl.tFoot?.offsetTop ?? tableEl.offsetHeight,
      ],
    };
    spaces = rows.map((row) => {
      const start = row.querySelector<HTMLElement>('[data-page-row]');
      return Number(start?.dataset.pageSpace) || 0;
    });
  };

  const indexOf = (axis: TableAxis) =>
    view.menu?.axis === axis
      ? view.menu.start
      : (grip?.[axis].index ?? table?.selected[axis] ?? -1);

  const place = () => {
    const target = isDragging || table?.locks.tableLocked ? null : table;
    const handleOf = (axis: TableAxis) => {
      const index = indexOf(axis);
      if (!target || index < 0) return null;
      const locks = axis === 'row' ? locksAt(index, 0) : locksAt(0, index);
      if (locks[`${axis}DeleteLocked`]) return null;
      const [from, to] = lines[axis].slice(index);
      const space = axis === 'row' ? spaces[index] : 0;
      return {
        isSelected: view.menu?.axis === axis || target.selected[axis] === index,
        key: (axis === 'row' && nodeKeyOf(rows[index])) || undefined,
        style: { [SIDE[axis]]: offsetOf(axis, (from + to + space) / 2) },
      };
    };
    const handle = { column: handleOf('column'), row: handleOf('row') };
    const menu = view.menu && handle[view.menu.axis] ? view.menu : null;
    if (!target || !grip) {
      if (!isDragging) showGuide(null);
      setView({ handle, insert: NONE, menu, resize: NONE });
      return;
    }
    const lanes = grip;
    const { column, row } = lanes;
    const { isMulti, map } = target;
    const xOf = (line: number) => offsetOf('column', lines.column[line]);
    // A row that starts a page has its space above the text, where nothing may sit.
    const yOf = (line: number) =>
      offsetOf('row', lines.row[line]) +
      (line === row.from ? spaces[line] : spaces[line] ? -EDGE / 2 : 0);
    const locks = locksAt(row.from, column.from);
    const isOpen = (axis: TableAxis, gap: number, size: number) =>
      !isMulti &&
      gap < size &&
      bandAt(map, axis, gap).start === gap &&
      !locks[
        `${axis}Insert${lanes[axis].isAtStart ? 'Before' : 'After'}Locked`
      ];
    const [x, y] = [gapOf(column), gapOf(row)];
    const top = yOf(row.from);
    setView({
      handle,
      insert: {
        column: isOpen('column', x, map.width)
          ? { left: xOf(x), top: offsetOf('row', 0) }
          : null,
        row: isOpen('row', y, map.height)
          ? { left: offsetOf('column', 0), top: yOf(y) }
          : null,
      },
      menu,
      resize: {
        column: canResize('column')
          ? { height: yOf(row.to) - top, left: xOf(edgeOf(column) + 1), top }
          : null,
        row: canResize('row')
          ? {
              left: xOf(isRtl ? column.to : column.from),
              top: yOf(edgeOf(row) + 1),
              width: lines.column[column.to] - lines.column[column.from],
            }
          : null,
      },
    });
  };

  /** A control with the focus of the keyboard stays, and so does a table with an open menu. */
  const isBusy = () =>
    isDragging ||
    !!view.menu ||
    !!table?.wrapperEl.querySelector('[data-table-overlay] :focus-visible');

  const track = () => {
    if (!pointer || !table || isBusy()) return;
    const target = pointer.target as Element;
    const x = distanceOf('column', pointer);
    const y = distanceOf('row', pointer);
    if (!target.closest(CHROME)) {
      const grid = openTableGrid(editor, table.key);
      const key = cellKeyOf(target);
      const slot = grid && key && findSlot(grid, key);
      const laneOf = (
        axis: TableAxis,
        at: number,
        from: number,
        span: number
      ): Lane => {
        const space = axis === 'row' ? spaces[from] : 0;
        const isNear = Math.abs(at - lines[axis][from] - space) <= EDGE;
        return {
          from,
          index: clamp(indexAt(axis, at), from, from + span - 1),
          isAtStart: isNear && !(from && space),
          to: from + span,
        };
      };
      grip = slot
        ? {
            column: laneOf('column', x, slot.col, slot.colSpan),
            row: laneOf('row', y, slot.row, slot.rowSpan),
          }
        : null;
      place();
    }
    const edge = grip && lines.column[edgeOf(grip.column) + 1];
    const isOnEdge =
      edge !== null && canResize('column') && Math.abs(x - edge) <= EDGE / 2;
    showGuide(isOnEdge ? offsetOf('column', edge) : null);
  };

  const hover = (next: TableDom | null) => {
    clearTimeout(leaving);
    leaving = undefined;
    if (next?.tableEl === hovered?.tableEl) return;
    delete hovered?.wrapperEl.dataset.tableHovered;
    hovered = next;
    if (next) next.wrapperEl.dataset.tableHovered = 'true';
    setView({ hovered: next?.key ?? null });
  };
  const leave = (event?: PointerEvent) => {
    // A finger leaves the page after each tap, and then drags the edge that it tapped.
    if (event?.pointerType === 'touch') return;
    pointer = null;
    leaving ??= setTimeout(() => {
      leaving = undefined;
      if (isBusy()) return;
      grip = null;
      hover(null);
      place();
    }, LEAVE_MS);
  };
  const settle = () => {
    measure();
    place();
    if (pointer) track();
    else leave();
  };

  /**
   * Follows one pointer along an axis until it lets go, by its distance from the start of the table. Escape, another
   * window, the next drag and an edit of the rows or columns cancel it. That ends with null, as does a press that never
   * moved as far as `threshold`.
   */
  const drag = (
    axis: TableAxis,
    press: Press,
    threshold: number,
    onMove: (to: number, from: number) => void,
    onEnd: (to: number | null, from: number) => void
  ) => {
    const win = press.currentTarget.ownerDocument.defaultView ?? window;
    const { clientX, clientY, pointerId } = press;
    const from = distanceOf(axis, press);
    const stop = new AbortController();
    const { signal } = stop;
    cancel();
    shape = shapeOf(table?.key);
    const end = (at: PointerEvent | null) => {
      if (signal.aborted) return;
      stop.abort();
      // React may not have shown an edit from a moment ago yet.
      const isHeld = at && isDragging && shape === shapeOf(table?.key);
      const to = isHeld ? distanceOf(axis, at) : null;
      if (isDragging) {
        // The handle still gets a click after the drag, which would open its menu.
        const swallow = (click: Event) => click.stopPropagation();
        win.addEventListener('click', swallow, true);
        setTimeout(() => win.removeEventListener('click', swallow, true), 0);
      }
      isDragging = false;
      onEnd(to, from);
      setView({ cursor: null, extend: null, line: NONE });
      settle();
    };
    cancel = () => end(null);
    const follow = (at: PointerEvent) => {
      if (at.pointerId !== pointerId) return;
      const moved = Math.hypot(at.clientX - clientX, at.clientY - clientY);
      if (!isDragging && moved >= threshold) {
        isDragging = true;
        place();
      }
      if (at.type !== 'pointermove') end(at.type === 'pointerup' ? at : null);
      else if (isDragging) onMove(distanceOf(axis, at), from);
    };
    for (const type of ['pointermove', 'pointerup', 'pointercancel'] as const) {
      win.addEventListener(type, follow, { signal });
    }
    win.addEventListener('blur', cancel, { signal });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // native-override: Escape cancels the drag and nothing else
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    win.addEventListener('keydown', onKeyDown, { capture: true, signal });
  };

  /** Takes the widths of a drag back out, so the table shows the document again. */
  const repaint = () => {
    const element = table && tableBlockOf(editor, table.key)?.node;
    if (table && element) syncTableDom(editor, table.tableEl, element);
  };
  /** Resizes from the sizes on the page right now, so each step of a drag starts from the same ones. */
  const resizerOf = (axis: TableAxis) => {
    if (!table || !grip || !canResize(axis)) return null;
    measure();
    const { element, key, tableEl } = table;
    const index = edgeOf(grip[axis]);
    const sizes = lines[axis].slice(1).map((line, i) => line - lines[axis][i]);
    if (axis === 'row') {
      const { style } = rows[index];
      const rowKey = nodeKeyOf(rows[index]) as NodeKey;
      const last = style.getPropertyValue(ROW_HEIGHT);
      const own = sizes[index] - spaces[index];
      const heightOf = (delta: number) =>
        Math.max(MIN_ROW_HEIGHT, Math.round(own + delta));
      return {
        commit: (delta: number) =>
          editor.update((tx) =>
            setProps(tx, rowKey, { height: heightOf(delta) })
          ),
        preview: (delta: number) =>
          style.setProperty(ROW_HEIGHT, `${heightOf(delta)}px`),
        reset: () => style.setProperty(ROW_HEIGHT, last),
        size: own,
      };
    }
    const own = readPositiveTableWidths(element, sizes.length);
    const fullWidth = sumOf(sizes);
    // A table that fills the page shows wider columns than it stores, and the pointer drags the ones on the page.
    const isStretched = !!own && fullWidth > sumOf(own) + 1;
    const stored = isStretched ? null : readStoredTableWidths(element);
    const widths = sizes.map((size, i) => stored?.[i] || Math.round(size) || 1);
    const start = sumOf(widths.slice(0, index));
    // The end of such a table stays where it is when its last column shrinks.
    const isEnd = isStretched && index === widths.length - 1;
    const resize = tableCreateResize(editor, element, {
      colIndex: index,
      widths,
    });
    // A large table moves only the line while the user drags, and takes the width at the end.
    const isLive = element.children.length * widths.length <= LIVE_CELLS;
    return {
      commit: (delta: number) =>
        tableResize(editor, { at: key, ...resize(Math.round(delta)) }),
      preview: (delta: number) => {
        const { columns } = resize(Math.round(delta));
        if (!columns) return;
        const edge = start + columns[0].width;
        showGuide(offsetOf('column', isEnd ? Math.max(edge, fullWidth) : edge));
        if (!isLive) return;
        if (!isDragging) paintTableColumns(tableEl, element, widths, true);
        for (const { colIndex, width } of columns) {
          tableEl.style.setProperty(columnVariable(colIndex), `${width}px`);
        }
      },
      reset: repaint,
      size: widths[index],
    };
  };
  const startResize = (axis: TableAxis, press: Press) => {
    const resizer = isMain(press) && resizerOf(axis);
    // The second press of a double click fits the column instead.
    if (!resizer || press.detail > 1) return;
    resizer.preview(0);
    setView({ cursor: axis === 'row' ? 'row-resize' : 'col-resize' });
    drag(
      axis,
      press,
      1,
      (to, from) => resizer.preview(to - from),
      (to, from) => {
        resizer.reset();
        if (to !== null) resizer.commit(to - from);
      }
    );
  };

  const move = (band: TableBand, cut: number | null) => {
    if (!table || cut === null) return;
    const { key } = table;
    editor.update((tx) => moveTableBand(tx, key, band, cut), { merge: false });
  };
  const startMove = (axis: TableAxis, press: Press) => {
    const index = indexOf(axis);
    const isNative = press.currentTarget.draggable;
    if (!table || table.isLocked || isNative || !isMain(press)) return;
    measure();
    const { map } = table;
    const band = bandAt(map, axis, index);
    const cutAt = (to: number) => cutFor(map, band, indexAt(axis, to));
    drag(
      axis,
      press,
      EDGE / 2,
      (to) => {
        const cut = cutAt(to);
        const spot =
          cut === null
            ? null
            : { [SIDE[axis]]: offsetOf(axis, lines[axis][cut]) };
        setView({ cursor: 'grabbing', line: { ...NONE, [axis]: spot } });
      },
      (to) => move(band, to === null ? null : cutAt(to))
    );
  };

  const extend = (axis: TableAxis, count: number) => {
    if (table && count > 0) extendTable(editor, table.key, axis, count);
  };
  const startExtend = (axis: TableAxis, press: Press) => {
    if (!isMain(press)) return;
    const countOf = (to: number | null, from: number) =>
      to === null
        ? 0
        : Math.max(0, Math.round((to - from) / EXTEND_STEP[axis]));
    drag(
      axis,
      press,
      EDGE,
      (to, from) => setView({ extend: { axis, count: countOf(to, from) } }),
      (to, from) => extend(axis, countOf(to, from))
    );
  };

  const openMenu = (axis: TableAxis) => {
    const index = indexOf(axis);
    if (!table || index < 0) return;
    const { key, map } = table;
    const menu = readBandMenu(editor, key, bandAt(map, axis, index));
    if (!menu) return;
    tableSelect(editor, menu.range);
    preserveTableEditorFocus(mounted);
    setView({ menu });
    place();
  };

  /** Gives a column the width of its content on one line, which the table measures without widths of its own. */
  const fitColumn = () => {
    const resizer = resizerOf('column');
    const grid = table && openTableGrid(editor, table.key);
    if (!table || !grip || !resizer || !grid) return;
    const { element, tableEl, wrapperEl } = table;
    const index = edgeOf(grip.column);
    const single = rows
      .map((_, row) => grid.cell(row, index))
      .find((slot) => slot?.colSpan === 1);
    const cell = single && mounted?.view.elementOf(single.key);
    if (!cell) return;
    paintTableColumns(tableEl, element, null);
    const { cssText } = tableEl.style;
    tableEl.style.cssText +=
      ';table-layout:auto;white-space:nowrap;width:max-content';
    const limit = Math.min(480, wrapperEl.clientWidth * 0.65 || 480);
    const width = clamp(cell.offsetWidth + EDGE, 48, limit);
    tableEl.style.cssText = cssText;
    repaint();
    resizer.commit(width - resizer.size);
  };

  const resizeByKey = (axis: TableAxis, event: React.KeyboardEvent) => {
    const { altKey, ctrlKey, key, metaKey, shiftKey } = event;
    const step = ARROWS[axis].indexOf(key);
    if (step === -1 || altKey || ctrlKey || metaKey || shiftKey) return;
    // native-override: arrows resize from a focused separator and do not scroll
    event.preventDefault();
    event.stopPropagation();
    const isForward = (step === 1) !== (axis === 'column' && isRtl);
    resizerOf(axis)?.commit(isForward ? KEY_STEP : -KEY_STEP);
  };

  const insert = (axis: TableAxis) => {
    const index = grip && gapOf(grip[axis]);
    if (!table || index === null) return;
    grip = null;
    const run = axis === 'row' ? tableInsertRow : tableInsertColumn;
    run(editor, { at: table.key, index });
    place();
  };

  const closeMenu = () => {
    setView({ menu: null });
    settle();
  };

  const controlsOf = (axis: TableAxis) => ({
    extend: {
      'data-table-extend-bar': axis,
      onClick: () => extend(axis, 1),
      onPointerDown: (press: Press) => startExtend(axis, press),
    },
    handle: {
      onClick: () => openMenu(axis),
      onPointerDown: (press: Press) => startMove(axis, press),
    },
    insert: { 'data-table-insert-line': axis, onClick: () => insert(axis) },
    resize: {
      'aria-orientation':
        axis === 'row' ? ('horizontal' as const) : ('vertical' as const),
      'data-table-resize-handle': `${axis}-end`,
      onDoubleClick: axis === 'column' ? fitColumn : undefined,
      onKeyDown: (event: React.KeyboardEvent) => resizeByKey(axis, event),
      onPointerDown: (press: Press) => startResize(axis, press),
      role: 'separator',
      tabIndex: 0,
    },
  });

  return {
    actions: {
      closeMenu,
      /** Moves the rows or columns of the open menu to one of the lines that it names. */
      moveBand: (cut: number | null) => view.menu && move(view.menu, cut),
      setGuide: (el: HTMLElement | null) => {
        guide = el;
      },
      sort: (direction: TableSortDirection) => {
        if (!table || !view.menu) return;
        sortTableRows(editor, table.key, view.menu.start, direction);
      },
    },
    controls: {
      column: controlsOf('column'),
      overlay: {
        'data-foreign-surface': 'table-controls',
        onMouseDown: (event: React.MouseEvent<HTMLElement>) => {
          const target = event.target as HTMLElement;
          const isOwn = event.currentTarget.contains(target);
          if (!isOwn || target.closest('[draggable="true"]')) return;
          // native-override: the editor keeps its focus and selection
          event.preventDefault();
        },
      },
      row: controlsOf('row'),
    },
    mount: () => {
      if (!mounted) return undefined;
      const { host } = mounted;
      const stop = new AbortController();
      const options = { passive: true, signal: stop.signal };
      const onPointer = (event: PointerEvent) => {
        const dom = tableDomOf(event.target as Element);
        if (!dom) {
          leave();
          return;
        }
        pointer = event;
        if (!isBusy()) hover(dom);
        // A mouse drag across cells selects them, so the controls stay away until it ends.
        if (!event.buttons || event.pointerType === 'touch') track();
        else if (grip && !isBusy()) {
          grip = null;
          place();
        }
      };
      host.addEventListener('pointerover', onPointer, options);
      host.addEventListener('pointermove', onPointer, options);
      host.addEventListener('pointerleave', leave, options);
      const win = host.ownerDocument.defaultView ?? window;
      const onKeyDown = (event: KeyboardEvent) => {
        const isOwn = event.composedPath().includes(host);
        if (event.key !== 'Escape' || !view.menu || !isOwn) return;
        // native-override: the editor can keep the focus under the menu, and a dialog around both stays open
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
      };
      win.addEventListener('keydown', onKeyDown, {
        capture: true,
        signal: stop.signal,
      });
      observer = new win.ResizeObserver(() => {
        if (isDragging) return;
        measure();
        place();
      });
      return () => {
        cancel();
        hover(null);
        stop.abort();
        observer?.disconnect();
      };
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Takes the table that shows its controls and what the document says about it. */
    sync: (dom: TableDom | null, { element, ...facts }: TableFacts) => {
      const isNew = dom?.tableEl !== table?.tableEl;
      const next = shapeOf(dom?.key);
      const isMoved = isNew || next !== shape;
      if (isMoved || facts.isLocked) cancel();
      shape = next;
      locksOf.clear();
      table =
        dom && element
          ? { ...dom, ...facts, element, map: TableMap.get(element) }
          : null;
      if (isMoved) grip = null;
      if (isNew) {
        observer?.disconnect();
        if (dom) observer?.observe(dom.tableEl);
        if (dom) observer?.observe(dom.wrapperEl);
      }
      const menu = isNew ? null : view.menu;
      setView({ menu: table && menu && readBandMenu(editor, table.key, menu) });
      if (isDragging) return;
      measure();
      place();
      if (isMoved) track();
    },
    view: () => view,
  };
}
