import React from 'react';

import {
  type Path,
  type PathRef,
  type SlateEditor,
  ElementApi,
  PathApi,
  RangeApi,
} from 'platejs';
import { useEditorRef, useEditorSelector, useReadOnly } from 'platejs/react';

import { getCellTypes, getSelectedCellIds } from '../../../lib';

const hasSameIds = (
  nextValue: string[] | null | undefined,
  prevValue: string[] | null | undefined
) => {
  if (nextValue === prevValue) return true;
  if (!nextValue || !prevValue) return !nextValue && !prevValue;
  if (nextValue.length !== prevValue.length) return false;

  for (const [index, nextId] of nextValue.entries()) {
    if (nextId !== prevValue[index]) return false;
  }

  return true;
};

const TABLE_CELL_SELECTED_ATTRIBUTE = 'data-table-cell-selected';
const TABLE_SELECTING_ATTRIBUTE = 'data-table-selecting';
const TABLE_CELL_SELECTOR = '[data-table-cell-id]';

const setTableSelectingAttribute = (
  table: HTMLTableElement,
  isSelecting: boolean
) => {
  if (isSelecting) {
    table.setAttribute(TABLE_SELECTING_ATTRIBUTE, 'true');

    return;
  }

  table.removeAttribute(TABLE_SELECTING_ATTRIBUTE);
};

const escapeForAttributeSelector = (value: string) =>
  globalThis.CSS?.escape
    ? globalThis.CSS.escape(value)
    : value.replaceAll('"', '\\"');

const createTableCellElementsById = (table: HTMLTableElement) => {
  const tableCellElementsById = new Map<string, HTMLElement>();

  table
    .querySelectorAll<HTMLElement>(TABLE_CELL_SELECTOR)
    .forEach((element) => {
      const cellId = element.getAttribute('data-table-cell-id');

      if (cellId) {
        tableCellElementsById.set(cellId, element);
      }
    });

  return tableCellElementsById;
};

const getSelectedCellElement = (
  table: HTMLTableElement,
  cellId: string,
  tableCellElementsById: Map<string, HTMLElement>
) => {
  const cachedElement = tableCellElementsById.get(cellId);

  if (cachedElement?.isConnected && table.contains(cachedElement)) {
    return cachedElement;
  }

  const element = table.querySelector<HTMLElement>(
    `[data-table-cell-id="${escapeForAttributeSelector(cellId)}"]`
  );

  if (element) {
    tableCellElementsById.set(cellId, element);
  } else {
    tableCellElementsById.delete(cellId);
  }

  return element;
};

const FIREFOX_UA_RE = /^(?!.*seamonkey)(?=.*firefox)/i;
const INTERACTIVE_SELECTOR =
  'button, input, textarea, select, a[href], summary, [draggable="true"], [role="button"], [role="menuitem"]';

const isFirefox = (win: Window | null) =>
  FIREFOX_UA_RE.test(win?.navigator?.userAgent ?? '');

const isNonEditable = (el: Element): boolean =>
  el.closest('[contenteditable]')?.getAttribute('contenteditable') === 'false';

const getCellFromTarget = (
  target: EventTarget | null,
  table: HTMLTableElement,
  ignoreInteractive = false
): HTMLTableCellElement | null => {
  const el =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  if (!el) return null;
  if (
    ignoreInteractive &&
    (isNonEditable(el) || el.closest(INTERACTIVE_SELECTOR))
  )
    return null;

  let cell = el.closest<HTMLTableCellElement>('td, th');
  if (!ignoreInteractive) {
    while (cell && cell.closest('table') !== table) {
      cell =
        cell.parentElement?.closest<HTMLTableCellElement>('td, th') ?? null;
    }
  }

  return !cell || isNonEditable(cell) || cell.closest('table') !== table
    ? null
    : cell;
};

const getCellPath = (
  editor: SlateEditor,
  cell: HTMLTableCellElement,
  cellTypes: string[],
  tablePath?: Path | null
): Path | null => {
  const node = editor.api.toSlateNode(cell);
  if (node && ElementApi.isElement(node) && cellTypes.includes(node.type)) {
    const path = editor.api.findPath(node);
    if (path) return path;
  }
  const cellId =
    cell.getAttribute('data-table-cell-id') ??
    cell.getAttribute('data-block-id');
  if (!cellId) return null;
  return (
    editor.api.node({
      at: tablePath ?? [],
      match: (n) =>
        ElementApi.isElement(n) &&
        cellTypes.includes(n.type) &&
        n.id === cellId,
    })?.[1] ?? null
  );
};

const syncDomSelection = (editor: SlateEditor, win: Window | null) => {
  const { selection } = editor;
  const domSelection = win?.getSelection();
  if (!selection || !domSelection) return;

  const domRange = editor.api.toDOMRange(selection);
  if (!domRange) return;

  domSelection.removeAllRanges();
  if (typeof domSelection.setBaseAndExtent === 'function') {
    if (RangeApi.isBackward(selection)) {
      domSelection.setBaseAndExtent(
        domRange.endContainer,
        domRange.endOffset,
        domRange.startContainer,
        domRange.startOffset
      );
    } else {
      domSelection.setBaseAndExtent(
        domRange.startContainer,
        domRange.startOffset,
        domRange.endContainer,
        domRange.endOffset
      );
    }
  } else {
    domSelection.addRange(domRange);
  }
};

export const useTableSelectionDom = (
  tableRef: React.RefObject<HTMLTableElement | null>
) => {
  const editor = useEditorRef();
  const readOnly = useReadOnly();
  const previousTableRef = React.useRef<HTMLTableElement | null>(null);
  const previousSelectedCellIdsRef = React.useRef<string[] | null>(null);
  const tableCellElementsByIdRef = React.useRef<Map<
    string,
    HTMLElement
  > | null>(null);
  const dragBindingRef = React.useRef<{
    cleanup: () => void;
    editor: SlateEditor;
    readOnly: boolean;
    table: HTMLTableElement;
  } | null>(null);
  const selectedCellIds = useEditorSelector(
    (editor) => getSelectedCellIds(editor),
    [],
    {
      equalityFn: hasSameIds,
    }
  );

  React.useEffect(() => {
    const table = tableRef.current;
    const prev = dragBindingRef.current;

    if (
      prev &&
      prev.table === table &&
      prev.editor === editor &&
      prev.readOnly === readOnly
    ) {
      return;
    }

    prev?.cleanup();
    dragBindingRef.current = null;

    if (!table || readOnly) return;

    const doc = table.ownerDocument;
    const win = doc.defaultView;
    if (!isFirefox(win)) return;

    const cellTypes = getCellTypes(editor);
    let drag: {
      anchorRef: PathRef;
      crossed: boolean;
      currentRef: PathRef;
      tableRef: PathRef;
    } | null = null;

    const selectCellRange = (anchorPath: Path, targetPath: Path) => {
      if (PathApi.equals(targetPath, anchorPath)) {
        const point = editor.api.start(anchorPath);
        if (point) editor.tf.select(point);
        return;
      }

      const backward = PathApi.compare(anchorPath, targetPath) > 0;
      const anchor = backward
        ? editor.api.end(anchorPath)
        : editor.api.start(anchorPath);
      const focus = backward
        ? editor.api.start(targetPath)
        : editor.api.end(targetPath);

      if (anchor && focus) editor.tf.select({ anchor, focus });
    };

    const stopDrag = (commit: boolean) => {
      if (!drag) return;
      const active = drag;
      drag = null;

      doc.removeEventListener('mousemove', onMouseMove);
      doc.removeEventListener('mouseup', onMouseUp);
      doc.removeEventListener('dragstart', onCancelDrag);
      doc.removeEventListener('dragend', onCancelDrag);
      doc.removeEventListener('drop', onCancelDrag);
      doc.removeEventListener('contextmenu', onCancelDrag);
      win?.removeEventListener('blur', onCancelDrag);

      const anchorPath = active.anchorRef.unref();
      const tablePath = active.tableRef.unref();
      const currentPath = active.currentRef.unref();

      if (
        commit &&
        active.crossed &&
        anchorPath &&
        tablePath &&
        currentPath &&
        currentPath.length >= 3 &&
        PathApi.equals(currentPath.slice(0, -2), tablePath)
      ) {
        selectCellRange(anchorPath, currentPath);
        syncDomSelection(editor, win);
      }
    };

    const onMouseUp = () => stopDrag(true);
    const onCancelDrag = () => stopDrag(false);

    const onMouseMove = (event: MouseEvent) => {
      if (!drag) return;
      if ((event.buttons & 1) === 0) return stopDrag(true);

      const anchorPath = drag.anchorRef.current;
      const tablePath = drag.tableRef.current;
      const currentPath = drag.currentRef.current;
      if (!anchorPath || !tablePath || !currentPath) return stopDrag(false);

      const hovered =
        getCellFromTarget(event.target, table) ??
        (typeof doc.elementFromPoint === 'function'
          ? getCellFromTarget(
              doc.elementFromPoint(event.clientX, event.clientY),
              table
            )
          : null);
      const nextPath = hovered
        ? getCellPath(editor, hovered, cellTypes, tablePath)
        : null;

      if (
        !nextPath ||
        nextPath.length < 3 ||
        !PathApi.equals(nextPath.slice(0, -2), tablePath) ||
        PathApi.equals(nextPath, currentPath)
      ) {
        return;
      }

      drag.currentRef.unref();
      drag.currentRef = editor.api.pathRef(nextPath);

      if (PathApi.equals(nextPath, anchorPath)) {
        if (drag.crossed) selectCellRange(anchorPath, anchorPath);
        return;
      }

      drag.crossed = true;
      selectCellRange(anchorPath, nextPath);
    };

    const onMouseDown = (event: MouseEvent) => {
      stopDrag(false);

      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.detail > 1 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Node) ||
        !table.contains(event.target)
      ) {
        return;
      }

      const cell = getCellFromTarget(event.target, table, true);
      const anchorPath = cell ? getCellPath(editor, cell, cellTypes) : null;
      if (!anchorPath || anchorPath.length < 3) return;

      drag = {
        anchorRef: editor.api.pathRef(anchorPath),
        crossed: false,
        currentRef: editor.api.pathRef(anchorPath),
        tableRef: editor.api.pathRef(anchorPath.slice(0, -2)),
      };
      doc.addEventListener('mousemove', onMouseMove);
      doc.addEventListener('mouseup', onMouseUp);
      doc.addEventListener('dragstart', onCancelDrag);
      doc.addEventListener('dragend', onCancelDrag);
      doc.addEventListener('drop', onCancelDrag);
      doc.addEventListener('contextmenu', onCancelDrag);
      win?.addEventListener('blur', onCancelDrag);
    };

    doc.addEventListener('mousedown', onMouseDown);
    dragBindingRef.current = {
      cleanup: () => {
        doc.removeEventListener('mousedown', onMouseDown);
        stopDrag(false);
      },
      editor,
      readOnly,
      table,
    };
  });

  React.useEffect(
    () => () => {
      dragBindingRef.current?.cleanup();
      dragBindingRef.current = null;
    },
    []
  );

  React.useLayoutEffect(() => {
    const table = tableRef.current;

    if (!table) return;

    const tableChanged = previousTableRef.current !== table;
    const previousSelectedCellIdsRefValue = previousSelectedCellIdsRef.current;

    if (
      !tableChanged &&
      hasSameIds(selectedCellIds, previousSelectedCellIdsRefValue)
    ) {
      return;
    }

    const previousSelectedCellIds: string[] = tableChanged
      ? []
      : (previousSelectedCellIdsRefValue ?? []);
    const nextSelectedCellIds: string[] = selectedCellIds ?? [];
    const tableCellElementsById =
      tableChanged || !tableCellElementsByIdRef.current
        ? createTableCellElementsById(table)
        : tableCellElementsByIdRef.current;

    tableCellElementsByIdRef.current = tableCellElementsById;

    if (previousSelectedCellIds.length === 0) {
      setTableSelectingAttribute(table, nextSelectedCellIds.length > 0);

      nextSelectedCellIds.forEach((cellId) => {
        getSelectedCellElement(
          table,
          cellId,
          tableCellElementsById
        )?.setAttribute(TABLE_CELL_SELECTED_ATTRIBUTE, 'true');
      });

      previousTableRef.current = table;
      previousSelectedCellIdsRef.current = nextSelectedCellIds;

      return;
    }

    if (nextSelectedCellIds.length === 0) {
      setTableSelectingAttribute(table, false);

      previousSelectedCellIds.forEach((cellId) => {
        getSelectedCellElement(
          table,
          cellId,
          tableCellElementsById
        )?.removeAttribute(TABLE_CELL_SELECTED_ATTRIBUTE);
      });

      previousTableRef.current = table;
      previousSelectedCellIdsRef.current = nextSelectedCellIds;

      return;
    }

    const nextSelectedCellIdsSet = new Set(nextSelectedCellIds);
    const previousSelectedCellIdsSet = new Set(previousSelectedCellIds);

    setTableSelectingAttribute(table, true);

    previousSelectedCellIds.forEach((cellId) => {
      if (nextSelectedCellIdsSet.has(cellId)) return;

      getSelectedCellElement(
        table,
        cellId,
        tableCellElementsById
      )?.removeAttribute(TABLE_CELL_SELECTED_ATTRIBUTE);
    });

    nextSelectedCellIds.forEach((cellId) => {
      if (previousSelectedCellIdsSet.has(cellId)) return;

      getSelectedCellElement(
        table,
        cellId,
        tableCellElementsById
      )?.setAttribute(TABLE_CELL_SELECTED_ATTRIBUTE, 'true');
    });

    previousTableRef.current = table;
    previousSelectedCellIdsRef.current = nextSelectedCellIds;
  });
};
