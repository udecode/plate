import React from 'react';

import { type Path, type SlateEditor, ElementApi, PathApi } from 'platejs';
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

const NON_EDITABLE_SELECTOR = '[contenteditable="false"]';
const INTERACTIVE_SELECTOR = `${NON_EDITABLE_SELECTOR}, button, input, textarea, select, [role="button"], [role="menuitem"]`;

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
  if (!el || (ignoreInteractive && el.closest(INTERACTIVE_SELECTOR)))
    return null;
  const cell = el.closest<HTMLTableCellElement>('td, th');
  return !cell ||
    cell.closest(NON_EDITABLE_SELECTOR) ||
    cell.closest('table') !== table
    ? null
    : cell;
};

const getCellPath = (
  editor: SlateEditor,
  cell: HTMLTableCellElement,
  cellTypes: string[]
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
      at: [],
      match: (n) =>
        ElementApi.isElement(n) &&
        cellTypes.includes(n.type) &&
        n.id === cellId,
    })?.[1] ?? null
  );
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
  const selectedCellIds = useEditorSelector(
    (editor) => getSelectedCellIds(editor),
    [],
    {
      equalityFn: hasSameIds,
    }
  );

  React.useEffect(() => {
    const table = tableRef.current;
    if (!table || readOnly) return;

    const doc = table.ownerDocument;
    const win = doc.defaultView;
    const cellTypes = getCellTypes(editor);
    let drag: {
      anchorPath: Path;
      crossed: boolean;
      currentPath: Path;
      tablePath: Path;
    } | null = null;

    const stopDrag = () => {
      if (!drag) return;
      drag = null;
      doc.removeEventListener('mousemove', onMouseMove);
      doc.removeEventListener('mouseup', stopDrag);
      win?.removeEventListener('blur', stopDrag);
    };

    const onMouseMove = (event: MouseEvent) => {
      if (!drag) return;
      if ((event.buttons & 1) === 0) return stopDrag();

      const hovered =
        getCellFromTarget(event.target, table) ??
        (typeof doc.elementFromPoint === 'function'
          ? getCellFromTarget(
              doc.elementFromPoint(event.clientX, event.clientY),
              table
            )
          : null);
      const nextPath = hovered ? getCellPath(editor, hovered, cellTypes) : null;

      if (
        !nextPath ||
        nextPath.length < 3 ||
        !PathApi.equals(nextPath.slice(0, -2), drag.tablePath) ||
        PathApi.equals(nextPath, drag.currentPath)
      ) {
        if (drag.crossed) event.preventDefault();
        return;
      }

      drag.currentPath = nextPath;

      if (PathApi.equals(nextPath, drag.anchorPath)) {
        if (drag.crossed) {
          event.preventDefault();
          const point = editor.api.start(drag.anchorPath);
          if (point) editor.tf.select(point);
        }
        return;
      }

      drag.crossed = true;
      event.preventDefault();
      const backward = PathApi.compare(drag.anchorPath, nextPath) > 0;
      const anchor = backward
        ? editor.api.end(drag.anchorPath)
        : editor.api.start(drag.anchorPath);
      const focus = backward
        ? editor.api.start(nextPath)
        : editor.api.end(nextPath);
      if (anchor && focus) editor.tf.select({ anchor, focus });
    };

    const onMouseDown = (event: MouseEvent) => {
      if (
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const cell = getCellFromTarget(event.target, table, true);
      const anchorPath = cell ? getCellPath(editor, cell, cellTypes) : null;
      if (!anchorPath || anchorPath.length < 3) return;

      stopDrag();
      drag = {
        anchorPath,
        crossed: false,
        currentPath: anchorPath,
        tablePath: anchorPath.slice(0, -2),
      };
      doc.addEventListener('mousemove', onMouseMove);
      doc.addEventListener('mouseup', stopDrag);
      win?.addEventListener('blur', stopDrag);
    };

    table.addEventListener('mousedown', onMouseDown);
    return () => {
      table.removeEventListener('mousedown', onMouseDown);
      stopDrag();
    };
  }, [editor, readOnly, tableRef]);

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
