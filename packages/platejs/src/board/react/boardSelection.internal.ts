import * as React from 'react';

import {
  caretInto,
  chainAt,
  type Editor,
  elementOf,
  isCollapsed,
  type NodeKey,
  nodeOf,
  point,
  select as selectTx,
  selectionOf,
  type Transaction,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import { blurEditor, focusEditor } from '../../dom';
import { shapeSelectionMode } from '../boardGeometry.internal';
import type { BoardIndex, BoardShapeLayout } from '../boardIndex.internal';
import type { createBoardCamera } from './boardCamera.internal';
import {
  captureDOMSelection,
  isElementFocused,
  SHAPES_EDITABLE,
} from './boardWindow.internal';

export const createBoardSelection = ({
  editor,
  root,
  board,
  index,
  viewWritable,
  surface,
}: {
  editor: Editor;
  root: string;
  board: NodeKey;
  index: BoardIndex;
  viewWritable: () => boolean;
  surface: () => HTMLElement | null;
}) => {
  const focusTarget = React.createRef<HTMLDivElement>();
  const setShapeSelection = (tx: Transaction, keys: readonly NodeKey[]) => {
    const nodes = keys.flatMap((key) => nodeOf(tx, key) ?? []);

    selectTx(tx, {
      keys,
      kind: 'node',
      mode: shapeSelectionMode(tx.state, nodes),
    });
  };

  const selectedKeys = () => {
    const sel = selectionOf(editor);
    return new Set(
      sel?.kind === 'node' ? sel.keys.filter((key) => index.layout(key)) : []
    );
  };
  const selectedEntries = () => index.ordered(selectedKeys());
  const selectedShapes = () =>
    selectedEntries().flatMap(({ key }) => index.layout(key) ?? []);
  function textSelection() {
    const sel = selectionOf(editor);
    return sel?.kind === 'text' && sel.range.focus.root === root
      ? sel.range
      : undefined;
  }
  const editedKey = (): NodeKey | undefined => {
    const range = textSelection();
    if (!range) return undefined;
    return chainAt(editor, range.anchor)[0]?.key;
  };
  const editedShape = (): BoardShapeLayout | null => {
    const key = editedKey();

    return (key && index.layout(key)) || null;
  };

  const focusRoot = () => {
    if (!focusEditor(editor, { root })) {
      surface()
        ?.querySelector<HTMLElement>(SHAPES_EDITABLE)
        ?.focus({ preventScroll: true });
    }
  };

  const parentEditable = () =>
    surface()?.parentElement?.closest<HTMLElement>('[contenteditable="true"]');

  const focusDocument = () => {
    parentEditable()?.focus({ preventScroll: true });
  };

  const deselectOnBoard = () => {
    if (!focusTarget.current) return false;
    focusTarget.current.focus({ preventScroll: true });
    blurEditor(editor);
    editor.update((tx) => selectTx(tx, null), { save: false });

    return true;
  };

  const selectIds = (ids: readonly string[]) => {
    index.update();
    const keys = index
      .ordered(new Set(ids.flatMap((id) => index.byId(id)?.key ?? [])))
      .map(({ key }) => key);
    deselectOnBoard();
    editor.update((tx) => setShapeSelection(tx, keys), {
      save: false,
    });
  };
  const select = (keys: readonly NodeKey[]) =>
    selectIds(keys.flatMap((key) => index.layout(key)?.id ?? []));

  const focusBoard = () => {
    const edited = editedShape();

    if (edited) select([edited.key]);
    else focusTarget.current?.focus({ preventScroll: true });

    return !!focusTarget.current;
  };

  return {
    focusTarget,
    editedKey,
    editedShape,
    selectedKeys,
    selectedEntries,
    selectedShapes,
    setShapeSelection,
    deselectOnBoard,
    selectIds,
    select,
    focusBoard,
    textSelection,
    boardSelected: () => {
      const sel = selectionOf(editor);
      if (!sel) return false;
      if (sel.kind === 'node') {
        return sel.keys.length === 1 && sel.keys[0] === board;
      }
      if (sel.kind !== 'text' || !isCollapsed(sel.range)) return false;

      if (
        chainAt(editor, sel.range.anchor).some((block) => block.key === board)
      ) {
        return true;
      }
      const target = elementOf(editor, board);
      return (
        target !== null &&
        target.root === (sel.range.anchor.root ?? 'main') &&
        sel.range.anchor.pos === target.at
      );
    },
    edit: (key: NodeKey, edge: 'start' | 'end' = 'end') => {
      if (!index.layout(key)) return;
      editor.update(
        (tx) => {
          const block = elementOf(tx, key);
          if (!block) return;
          const entered = caretInto(
            tx,
            edge === 'start' ? block.start : block.end,
            block.root,
            edge === 'start' ? 1 : -1
          );
          if (!entered) {
            selectTx(tx, point(block.start, block.root));
          }
        },
        { save: false }
      );
      focusRoot();
    },
    selectBoard: () => {
      if (!editor.readOnly) {
        editor.update(
          (tx) => selectTx(tx, { keys: [board], kind: 'node', mode: 'block' }),
          { save: false }
        );
      }
      if (viewWritable()) focusDocument();
    },
    leaveBoard: (backward: boolean) => {
      if (!viewWritable()) {
        if (!editor.readOnly) {
          editor.update((tx) => selectTx(tx, null), { save: false });
        }

        return false;
      }

      const block = elementOf(editor, board);
      if (!block) return false;
      let moved = false;
      editor.update(
        (tx) => {
          moved = caretInto(
            tx,
            backward ? block.at : block.end + 1,
            block.root,
            backward ? -1 : 1
          );
        },
        { save: false }
      );
      if (!moved) return false;
      focusDocument();

      return true;
    },
    toggleSelected: (key: NodeKey) => {
      const keys = selectedShapes().map((shape) => shape.key);

      select(
        keys.includes(key)
          ? keys.filter((held) => held !== key)
          : [...keys, key]
      );
    },
    focusAfterReplay: () => {
      const { current } = focusTarget;
      if (!current || !isElementFocused(current)) return;
      const selection = selectionOf(editor);
      if (!selection) return;
      let page = parentEditable();
      if (!page) return;
      for (;;) {
        const outer: HTMLElement | null | undefined =
          page.parentElement?.closest<HTMLElement>('[data-editor="true"]');
        if (!outer) break;
        page = outer;
      }
      const name =
        selection.kind === 'text'
          ? (selectionRoot(selection.range) ?? 'main')
          : selection.kind === 'node' && selection.keys[0]
            ? (elementOf(editor, selection.keys[0])?.root ?? 'main')
            : 'main';
      const target =
        page.dataset.editorRoot === name
          ? page
          : Array.from(
              page.querySelectorAll<HTMLElement>('[data-editor="true"]')
            ).find((el) => el.dataset.editorRoot === name);
      if (!target) return;
      const restore =
        selection.kind === 'node' && selection.mode === 'object'
          ? target
              .closest('[data-board]')
              ?.querySelector<HTMLElement>(':scope > [data-board-focus]')
          : target;
      restore?.focus({ preventScroll: true });
    },
    onShapeMounted: (
      id: string,
      shapeElement: HTMLElement | null,
      reveal: ReturnType<typeof createBoardCamera>['reveal'],
      scheduleCaretPan: () => void
    ) => {
      if (!shapeElement || editedShape()?.id !== id) return;
      const sel = textSelection();
      if (!sel) return;
      const tree = shapeElement.getRootNode();
      const snap = captureDOMSelection(
        tree.nodeType === 9 || tree.nodeType === 11
          ? (tree as Document | ShadowRoot)
          : shapeElement.ownerDocument
      );

      if (
        snap &&
        shapeElement.contains(snap.anchorNode) &&
        shapeElement.contains(snap.focusNode)
      ) {
        return;
      }

      focusEditor(editor, { root });
      const located = editor.doc.path(sel.anchor);
      if (located && located.path.length > 0) {
        reveal([located.path[0]], 'auto');
      }
      scheduleCaretPan();
    },
  };
};
