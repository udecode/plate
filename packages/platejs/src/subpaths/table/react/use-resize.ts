import type * as React from 'react';
import { useCallback, useRef } from 'react';

import { nodeGet, nodeKey } from '../../../core';
import {
  type TableElement,
  TableMap,
  type TableResize,
  tableCreateResize,
  tableResize,
} from '../../../features/table';
import { isTableGridLocked } from '../../../features/table/presentation.internal';
import {
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../../react/primitives';
import {
  findTablePathByKeyOrElement,
  isRtlDomElement,
  readAuthoredViewState,
  useIsomorphicLayoutEffect,
} from './dom-utils';
import {
  getContentTableRowsDom,
  getElementTransformScale,
  measureTableWidths,
} from './surface/geometry';
import type { ResizeHandle, TableResizeOptions } from './types';

/** Previews a pointer resize and commits the last position in one undo step. */
export function useTableResize(options: TableResizeOptions) {
  return useResizeGesture(options);
}

export function useResizeGesture({
  containerRef,
  element,
  tableRef,
  onResize,
  onResizeEnd,
}: Omit<TableResizeOptions, 'element'> & { element: TableElement | null }) {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const key = element && (editor ? nodeKey(editor, element) : undefined);
  const intent = useEditorSelector(
    (ed) => {
      const state = readAuthoredViewState(ed);
      return state.previewMode ?? (state.suggesting ? 'suggesting' : 'editing');
    },
    { dependsOn: ['authored'] }
  );
  const cancel = useRef<(() => void) | null>(null);
  useIsomorphicLayoutEffect(
    () => () => cancel.current?.(),
    [editor, key, readOnly, intent, tableRef]
  );
  return useCallback(
    (event: React.PointerEvent<HTMLElement>, handle: ResizeHandle) => {
      const table = tableRef.current;
      const container = containerRef?.current ?? table;
      const win = table?.ownerDocument.defaultView;
      if (
        !editor ||
        !key ||
        readOnly ||
        editor.state.readOnly ||
        event.defaultPrevented ||
        !event.isPrimary ||
        event.button !== 0 ||
        !table?.isConnected ||
        !win ||
        !container?.contains(event.currentTarget)
      ) {
        return false;
      }
      const entry = findTablePathByKeyOrElement(editor, key);
      if (
        !entry ||
        isTableGridLocked(entry[0]) ||
        readAuthoredViewState(editor).authoredPreview
      ) {
        return false;
      }
      const [current, path] = entry;
      const isRow = handle.rowIndex !== undefined;
      const scale = getElementTransformScale(table);
      const rawHeight = isRow
        ? getContentTableRowsDom(table)[
            handle.rowIndex
          ]?.getBoundingClientRect().height
        : 0;
      const height = rawHeight
        ? Math.max(1, Math.round(rawHeight / scale.y))
        : 0;
      if (isRow && !height) return false;
      const storedWidths = current.columnWidths ?? current.colSizes;
      const measuredWidths = !isRow
        ? measureTableWidths(table, TableMap.get(current).width)
        : null;
      const widths = measuredWidths
        ? measuredWidths.map((width, index) => {
            const explicit = storedWidths?.[index];
            return typeof explicit === 'number' &&
              Number.isFinite(explicit) &&
              explicit > 0
              ? Math.max(1, Math.round(explicit))
              : Math.max(1, Math.round(width));
          })
        : null;
      const resize = tableCreateResize(
        editor,
        current,
        isRow
          ? { height, rowIndex: handle.rowIndex }
          : { colIndex: handle.colIndex, widths: widths ?? undefined }
      );
      const rtl = !isRow && isRtlDomElement(table);
      const start = isRow ? event.clientY : event.clientX;
      const value = (ev: PointerEvent): TableResize => {
        const delta = Math.round(
          (((isRow ? ev.clientY : ev.clientX) - start) /
            (isRow ? scale.y : scale.x)) *
            (rtl ? -1 : 1)
        );
        const next = resize(delta);
        if (next.columns && widths && !current.columnWidths) {
          const used = new Set(next.columns.map((c) => c.colIndex));
          return {
            columns: [
              next.columns[0],
              ...next.columns.slice(1),
              ...widths.flatMap((width, colIndex) =>
                used.has(colIndex) ? [] : [{ colIndex, width }]
              ),
            ],
          };
        }
        return next;
      };
      const valid = () =>
        tableRef.current === table &&
        table.isConnected &&
        !editor.state.readOnly &&
        nodeGet(editor, path) === current &&
        !readAuthoredViewState(editor).authoredPreview;
      const { pointerId } = event;
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (valid()) onResize(value(ev));
        else finish();
      };
      const end = (ev: PointerEvent) => {
        if (ev.pointerId === pointerId) {
          finish(ev.type === 'pointerup' ? ev : undefined);
        }
      };
      const blur = () => finish();
      const escape = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape') return;
        // native-override: cancel the active drag before Escape closes the surrounding UI.
        ev.preventDefault();
        ev.stopPropagation();
        finish();
      };
      const finish = (ev?: PointerEvent) => {
        win.removeEventListener('pointermove', move);
        win.removeEventListener('pointerup', end);
        win.removeEventListener('pointercancel', end);
        win.removeEventListener('blur', blur);
        win.removeEventListener('keydown', escape, true);
        cancel.current = null;
        try {
          if (ev && valid() && (isRow ? ev.clientY : ev.clientX) !== start) {
            tableResize(editor, { at: path, ...value(ev) });
          }
        } finally {
          onResizeEnd();
        }
      };
      cancel.current?.();
      cancel.current = blur;
      win.addEventListener('pointermove', move);
      win.addEventListener('pointerup', end);
      win.addEventListener('pointercancel', end);
      win.addEventListener('blur', blur);
      win.addEventListener('keydown', escape, true);
      // native-override: dragging a resize handle must not move the text selection.
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    [containerRef, editor, key, onResize, onResizeEnd, readOnly, tableRef]
  );
}
