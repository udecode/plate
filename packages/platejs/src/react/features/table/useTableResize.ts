import * as React from 'react';

import { AuthoredPlugin } from '../../../authored';
import type {
  TableElement,
  TableResize,
  TableResizeTarget,
} from '../../../features/table';
import { useEditor, useEditorReadOnly, useEditorSelector } from '../../core';
import { bindPointerSession } from '../../utils/bindPointerSession.internal';
import {
  getContentTableRows,
  resolveMeasuredTableColumnWidths,
} from './measureTableColumnWidths.internal';
import { TablePlugin } from './TablePlugin';

/** Logical column or row handle passed to `useTableResize`. */
export type TableResizeHandle =
  | { colIndex: number; rowIndex?: never }
  | { colIndex?: never; rowIndex: number };

/**
 * Starts a table resize from a primary pointer on the supplied table.
 * Previews stay in the caller; pointerup commits once. Cancellation, blur,
 * read-only changes, a change of the view's authored intent, table
 * replacement and unmount discard the preview.
 * Returns false when the handle cannot start a resize.
 */
export const useTableResize = ({
  containerRef,
  element,
  tableRef,
  onResize,
  onResizeEnd,
}: {
  containerRef?: React.RefObject<HTMLElement | null>;
  element: TableElement;
  tableRef: React.RefObject<HTMLTableElement | null>;
  onResize: (resize: TableResize) => void;
  onResizeEnd: () => void;
}) => {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const authoredViewKey = useEditorSelector(
    editor,
    (current) => {
      const authored = current.plugin(AuthoredPlugin);
      const view = authored.installed ? authored.read.view() : null;

      if (!view) return null;

      return 'preview' in view ? `preview:${view.preview}` : view.intent;
    },
    { dependsOn: 'authored' }
  );
  const cancelRef = React.useRef<(() => void) | null>(null);
  const callbacksRef = React.useRef({ onResize, onResizeEnd });

  React.useLayoutEffect(() => {
    callbacksRef.current = { onResize, onResizeEnd };
  }, [onResize, onResizeEnd]);

  React.useLayoutEffect(
    () => () => {
      cancelRef.current?.();
    },
    [authoredViewKey, editor, element, readOnly, tableRef]
  );

  return React.useCallback(
    (event: React.PointerEvent<HTMLElement>, handle: TableResizeHandle) => {
      const table = tableRef.current;
      const container = containerRef?.current ?? table;
      const ownerWindow = table?.ownerDocument.defaultView;
      const key = editor.key(element);
      const currentElement = key
        ? editor.read.nodes.get(key, { type: TablePlugin })?.[0]
        : undefined;
      const authored = editor.plugin(AuthoredPlugin);
      const authoredView = authored.installed ? authored.read.view() : null;
      const isBlockedByAuthored = Boolean(
        authored.installed &&
        ((authoredView !== null && 'preview' in authoredView) ||
          (currentElement && authored.read.gridLocked(currentElement)))
      );

      if (
        event.defaultPrevented ||
        readOnly ||
        editor.read.view.isReadOnly() ||
        isBlockedByAuthored ||
        event.button !== 0 ||
        !event.isPrimary ||
        !table?.isConnected ||
        !container?.isConnected ||
        container.ownerDocument !== table.ownerDocument ||
        !container.contains(event.currentTarget) ||
        !ownerWindow ||
        !key ||
        !currentElement
      ) {
        return false;
      }

      const isRow = 'rowIndex' in handle && handle.rowIndex !== undefined;
      let target: TableResizeTarget;

      if (isRow) {
        const contentRows = getContentTableRows(table);
        const height =
          contentRows[handle.rowIndex]?.getBoundingClientRect().height;

        if (!height) return false;
        target = { height, rowIndex: handle.rowIndex };
      } else {
        const tablePlugin = editor.plugin(TablePlugin);
        const measured = resolveMeasuredTableColumnWidths({
          columnCount: tablePlugin.api.columnWidths(currentElement).length,
          defaultTableWidth: tablePlugin.store.get().defaultTableWidth,
          domTable: table,
          storedWidths: currentElement.columnWidths,
        });

        target = measured
          ? { colIndex: handle.colIndex, widths: measured }
          : { colIndex: handle.colIndex };
      }
      cancelRef.current?.();

      const callbacks = callbacksRef.current;
      const resize = editor
        .plugin(TablePlugin)
        .api.createResize(currentElement, target);
      const isRtl =
        !isRow && ownerWindow.getComputedStyle(table).direction === 'rtl';
      const position = (pointer: Pick<PointerEvent, 'clientX' | 'clientY'>) =>
        isRow ? pointer.clientY : pointer.clientX;
      const deltaFor = (pointer: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
        const raw = position(pointer) - initialPosition;

        return isRtl ? -raw : raw;
      };
      const initialPosition = position(event);
      const isCurrent = () => {
        if (
          editor.read.view.isReadOnly() ||
          tableRef.current !== table ||
          !table.isConnected
        ) {
          return false;
        }
        const liveElement = editor.read.nodes.get(key, {
          type: TablePlugin,
        })?.[0];

        if (liveElement !== currentElement) return false;
        if (!authored.installed) return true;
        const liveView = authored.read.view();

        return (
          !(liveView !== null && 'preview' in liveView) &&
          !authored.read.gridLocked(liveElement)
        );
      };

      cancelRef.current = bindPointerSession({
        ownerWindow,
        pointerId: event.pointerId,
        isCurrent,
        onMove: (pointer) => {
          callbacks.onResize(resize(deltaFor(pointer)));
        },
        onEnd: (pointer) => {
          cancelRef.current = null;
          try {
            if (pointer) {
              const delta = deltaFor(pointer);
              if (delta !== 0) {
                editor
                  .plugin(TablePlugin)
                  .update.resize({ at: key, ...resize(delta) });
              }
            }
          } finally {
            callbacks.onResizeEnd();
          }
        },
      });
      // native-override: active table resize drag owns pointerdown so the browser does not start text selection or move the caret across cells
      event.preventDefault();
      event.stopPropagation();

      return true;
    },
    [containerRef, editor, element, readOnly, tableRef]
  );
};
