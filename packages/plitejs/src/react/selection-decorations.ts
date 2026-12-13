import type { ReactNode } from 'react';

import { getEditorRuntime, getEditorRuntimeRoot } from '../core/editor-runtime';
import { getSelectionGridInWindow } from '../core/state-selection-queries';
import type { NodeDecoration } from '../interfaces/decoration';
import type { NodeKey } from '../interfaces/editor';
import { PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import type { Decoration, DecorationSource } from './decoration-source';
import { getSnapshot as editorGetSnapshot } from './editable/runtime-editor-api';
import { readRuntimeSelection } from './editable/runtime-selection-state';
import type { ReactRuntimeEditor } from './plugin/react-editor';
import {
  getVirtualizedGridHostByKey,
  subscribeVirtualizedGridHostByKey,
} from './viewport-bridge';

const EMPTY_DECORATIONS: ReadonlyArray<Decoration<ReactNode>> = Object.freeze(
  []
);
const DEFAULT_MULTI_RANGE_CARET_RENDER = (): ReactNode => null;
const DECORATION_SOURCE_IDLE_CHECK = Symbol.for('editor.decoration.idleCheck');

const isSelectionInViewRoot = (
  editor: ReactRuntimeEditor<any>,
  selection: ReturnType<typeof readRuntimeSelection>
): boolean => {
  if (!selection) return false;

  return (
    (SelectionApi.root(selection) ?? 'main') === getEditorRuntimeRoot(editor)
  );
};

/**
 * Built-in `#5` `NodeDecoration` source painting default grid selection state
 * (`data-editor-grid-cell-selected`, `data-editor-grid-cell-anchor`,
 * `data-editor-grid-cell-focus`, and transparent caret on the anchor cell)
 * directly on bound cell hosts with zero React cell renders.
 */
export const createPliteGridSelectionDecorationSource = (
  editor: ReactRuntimeEditor<any>,
  id: string
): DecorationSource<unknown, ReactNode> => {
  const getActiveGridKey = (): NodeKey | null => {
    const selection = readRuntimeSelection(editor);

    if (
      !selection ||
      !SelectionApi.isGrid(selection) ||
      !isSelectionInViewRoot(editor, selection)
    ) {
      return null;
    }

    const gridPath = selection.anchorCellPath.slice(0, -2);

    if (gridPath.length === 0) return null;

    return editorGetSnapshot(editor).index.keyAt(gridPath);
  };

  return Object.freeze({
    [DECORATION_SOURCE_IDLE_CHECK]: () => {
      const selection = readRuntimeSelection(editor);

      return (
        !selection ||
        !SelectionApi.isGrid(selection) ||
        !isSelectionInViewRoot(editor, selection)
      );
    },
    id,
    observe: ({ refresh }) => {
      let previousGridKey = getActiveGridKey();
      let unsubscribeGridHost: (() => void) | null = null;

      const rebindGridHost = (gridKey: NodeKey | null) => {
        unsubscribeGridHost?.();
        unsubscribeGridHost = gridKey
          ? subscribeVirtualizedGridHostByKey(editor, gridKey, () => {
              refresh({ nodeKeys: [gridKey] });
            })
          : null;
      };

      rebindGridHost(previousGridKey);

      refresh({
        nodeKeys: previousGridKey ? [previousGridKey] : [],
      });

      const refreshAffectedGrids = () => {
        const nextGridKey = getActiveGridKey();
        const nodeKeys = new Set<NodeKey>();

        if (previousGridKey) nodeKeys.add(previousGridKey);
        if (nextGridKey) nodeKeys.add(nextGridKey);

        if (nextGridKey !== previousGridKey) {
          previousGridKey = nextGridKey;
          rebindGridHost(nextGridKey);
        }
        if (nodeKeys.size > 0) {
          refresh({ nodeKeys: [...nodeKeys] });
        }
      };

      const unsubRuntime = getEditorRuntime(editor).subscribe((commit) => {
        if (
          !commit.selectionChanged &&
          !commit.changed.hasAny('selection') &&
          !(previousGridKey && commit.changed.hasAny('structure'))
        ) {
          return;
        }
        refreshAffectedGrids();
      });

      return () => {
        unsubRuntime();
        unsubscribeGridHost?.();
        unsubscribeGridHost = null;
      };
    },
    read: ({ entry: [, path] }) => {
      const selection = readRuntimeSelection(editor);

      if (
        !selection ||
        !SelectionApi.isGrid(selection) ||
        !isSelectionInViewRoot(editor, selection)
      ) {
        return EMPTY_DECORATIONS;
      }

      const gridPath = selection.anchorCellPath.slice(0, -2);

      if (!PathApi.equals(gridPath, path)) {
        return EMPTY_DECORATIONS;
      }

      const snapshot = editorGetSnapshot(editor);
      const gridKey = snapshot.index.keyAt(path);
      const gridHost = getVirtualizedGridHostByKey(editor, gridKey);
      const resolved = gridHost
        ? (() => {
            const win = gridHost.getWindowSnapshot();

            return getSelectionGridInWindow(
              editor,
              selection,
              {
                hasSpans: gridHost.getSpans().length > 0,
                mountedCols: win.mountedCols,
                mountedRows: win.mountedRows,
              },
              undefined,
              getEditorRuntimeRoot(editor)
            );
          })()
        : editor.read((state) => state.selection.grid(selection));

      if (!resolved || !PathApi.equals(resolved.gridPath, path)) {
        return EMPTY_DECORATIONS;
      }

      const decorations: NodeDecoration[] = [];

      for (const cellPath of resolved.cellPaths) {
        const isAnchor = PathApi.equals(cellPath, resolved.anchorCellPath);
        const isFocus = PathApi.equals(cellPath, resolved.focusCellPath);

        decorations.push({
          at: cellPath,
          attributes: {
            'data-editor-grid-cell-selected': 'true',
            ...(isAnchor
              ? {
                  'data-editor-grid-cell-anchor': 'true',
                  style: { caretColor: 'transparent' },
                }
              : {}),
            ...(isFocus ? { 'data-editor-grid-cell-focus': 'true' } : {}),
          },
          key: `${id}:cell:${cellPath.join(',')}`,
          kind: 'node',
          ...(resolved.root !== undefined ? { root: resolved.root } : {}),
        });
      }

      return decorations;
    },
  });
};

/**
 * Built-in decoration source painting secondary ranges of a
 * `MultiRangeSelection` (`data-editor-multi-range-selection` marks for
 * expanded ranges and a default `data-editor-multi-range-caret` inline widget
 * for collapsed secondary carets, suppressed automatically when another
 * widget occupies the same point).
 */
export const createPliteMultiRangeSelectionDecorationSource = (
  editor: ReactRuntimeEditor<any>,
  id: string
): DecorationSource<unknown, ReactNode> => {
  const getSecondaryAnchorKeys = (): ReadonlySet<NodeKey> => {
    const selection = readRuntimeSelection(editor);

    if (
      !selection ||
      !SelectionApi.isMultiRange(selection) ||
      !isSelectionInViewRoot(editor, selection)
    ) {
      return new Set();
    }

    const snapshot = editorGetSnapshot(editor);
    const keys = new Set<NodeKey>();

    for (let index = 0; index < selection.ranges.length; index += 1) {
      if (index === selection.primaryIndex) continue;
      const range = selection.ranges[index];
      const startPath = RangeApi.edges(range)[0].path;
      const key = snapshot.index.keyAt(startPath);

      if (key) keys.add(key);
    }

    return keys;
  };

  return Object.freeze({
    [DECORATION_SOURCE_IDLE_CHECK]: () => {
      const selection = readRuntimeSelection(editor);

      return (
        !selection ||
        !SelectionApi.isMultiRange(selection) ||
        !isSelectionInViewRoot(editor, selection)
      );
    },
    id,
    observe: ({ refresh }) => {
      let previousKeys = getSecondaryAnchorKeys();

      refresh({ nodeKeys: [...previousKeys] });

      const refreshAffectedKeys = () => {
        const nextKeys = getSecondaryAnchorKeys();
        const nodeKeys = new Set<NodeKey>([...previousKeys, ...nextKeys]);

        previousKeys = nextKeys;
        if (nodeKeys.size > 0) {
          refresh({ nodeKeys: [...nodeKeys] });
        }
      };

      return getEditorRuntime(editor).subscribe((commit) => {
        if (!commit.selectionChanged && !commit.changed.hasAny('selection')) {
          return;
        }
        refreshAffectedKeys();
      });
    },
    read: ({ entry: [, path] }) => {
      const selection = readRuntimeSelection(editor);

      if (
        !selection ||
        !SelectionApi.isMultiRange(selection) ||
        !isSelectionInViewRoot(editor, selection)
      ) {
        return EMPTY_DECORATIONS;
      }

      const decorations: Array<Decoration<ReactNode>> = [];

      for (let index = 0; index < selection.ranges.length; index += 1) {
        if (index === selection.primaryIndex) continue;
        const range = selection.ranges[index];
        const startPath = RangeApi.edges(range)[0].path;

        if (!PathApi.equals(startPath, path)) continue;

        if (RangeApi.isCollapsed(range)) {
          decorations.push({
            at: range.focus,
            attributes: {
              'aria-hidden': 'true',
              'data-editor-multi-range-caret': '',
            },
            key: `${id}:caret:${index}`,
            kind: 'widget',
            render: DEFAULT_MULTI_RANGE_CARET_RENDER,
            side: 1,
          });
        } else {
          decorations.push({
            attributes: { 'data-editor-multi-range-selection': '' },
            key: `${id}:range:${index}`,
            range,
          });
        }
      }

      return decorations;
    },
  });
};
