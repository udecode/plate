import * as React from 'react';

import { boardShape } from '..';
import {
  caretInto,
  chainAt,
  type Editor,
  elementOf,
  isCollapsed,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  nodeOf,
  point,
  select as selectTx,
  selectionOf,
  type Span,
  type Transaction,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import { blurEditor, focusEditor } from '../../dom';
import { shapeIdOf } from '../boardCopy.internal';
import { shapeSelectionMode } from '../boardGeometry.internal';
import type { BoardIndex, BoardShapeLayout } from '../boardIndex.internal';
import { findUniqueShapeHolder } from '../boardMember.internal';
import type { BoardViewCore } from './boardViewTypes.internal';
import {
  captureDOMSelection,
  isElementFocused,
  SHAPES_EDITABLE,
} from './boardWindow.internal';

export const createBoardSelection = ({
  editor,
  shapes,
  root,
  board,
  index,
  viewWritable,
  surface,
}: {
  editor: Editor;
  shapes: Editor;
  root: string;
  board: NodeKey;
  index: BoardIndex;
  rootView?: Editor;
  viewWritable: () => boolean;
  surface: () => HTMLElement | null;
}) => {
  const focusTarget = React.createRef<HTMLDivElement>();
  const keyOf = (node: NodeJSON): NodeKey => {
    if (isElementNode(node)) {
      const id = shapeIdOf(node);
      if (id) {
        const hit = index.byId(id);
        if (hit) return hit.key;
        const holder = findUniqueShapeHolder(editor, id)?.[0];
        if (holder) return holder.key;
      }
    }
    return '' as NodeKey;
  };
  const setShapeSelection = (tx: Transaction, keys: readonly NodeKey[]) => {
    const nodes = keys.flatMap((key) => {
      const node = nodeOf(tx, key);

      return node ? [node] : [];
    });

    selectTx(tx, {
      keys,
      kind: 'node',
      mode: shapeSelectionMode(tx.state, nodes),
    });
  };

  const shownLayoutOf = (node: NodeJSON | null | undefined) =>
    node && isElementNode(node) ? index.byId(shapeIdOf(node)) : undefined;

  const selectedNodes = (): Array<readonly [NodeJSON, NodeKey]> => {
    const sel = selectionOf(editor);
    if (sel?.kind !== 'node') return [];
    return sel.keys.flatMap((key) => {
      const node = nodeOf(editor, key);
      return node ? ([[node, key]] as const) : [];
    });
  };

  const selectedKeys = (): ReadonlySet<NodeKey> =>
    new Set(
      selectedNodes().flatMap(([node]) => shownLayoutOf(node)?.key ?? [])
    );

  const selectedShapes = (): BoardShapeLayout[] => {
    const keys = selectedKeys();
    if (keys.size === 0) return [];
    if (keys.size === 1) {
      const [key] = keys;
      const layout = index.layout(key);

      return layout ? [layout] : [];
    }

    return index.entries().flatMap((entry) => {
      const layout = keys.has(entry.key) && index.layout(entry.key);

      return layout ? [layout] : [];
    });
  };

  const textSelection = (): Span | undefined => {
    const sel = selectionOf(editor);
    if (sel?.kind !== 'text') return undefined;
    return sel.range.focus.root === root ? sel.range : undefined;
  };
  const editedKey = (): NodeKey | undefined => {
    const range = textSelection();
    if (!range) return undefined;
    return chainAt(editor, range.anchor)[0]?.key;
  };
  const editedShape = (): BoardShapeLayout | null => {
    const key = editedKey();

    return (key && shownLayoutOf(nodeOf(editor, key))) || null;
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

  const selectionEditor = () => (shapes.readOnly ? editor : shapes);

  const selectIds = (ids: readonly string[]) => {
    let sorted = ids;
    if (ids.length > 1) {
      const order = new Map(index.entries().map((entry, at) => [entry.id, at]));
      sorted = ids.toSorted(
        (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
      );
    }

    deselectOnBoard();
    selectionEditor().update(
      (tx) =>
        setShapeSelection(
          tx,
          sorted.flatMap((id) => findUniqueShapeHolder(tx, id)?.[0].key ?? [])
        ),
      { save: false }
    );
  };

  const select = (keys: readonly NodeKey[]) =>
    selectIds(keys.flatMap((key) => index.layout(key)?.id ?? []));

  const focusBoard = () => {
    const edited = editedShape();

    if (edited) select([edited.key]);
    else focusTarget.current?.focus({ preventScroll: true });

    return !!focusTarget.current;
  };

  const actions: Pick<
    BoardViewCore,
    'edit' | 'selectBoard' | 'leaveBoard' | 'boardSelected' | 'toggleSelected'
  > = {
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
    edit: (key, edge = 'end') => {
      const id = index.layout(key)?.id;

      if (!id || !boardShape(editor, id)) return;
      selectionEditor().update(
        (tx) => {
          const holder = findUniqueShapeHolder(tx, id)?.[0];
          const block = holder ? elementOf(tx, holder.key) : null;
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
    leaveBoard: (backward) => {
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
    toggleSelected: (key) => {
      const keys = selectedShapes().map((shape) => shape.key);

      select(
        keys.includes(key)
          ? keys.filter((held) => held !== key)
          : [...keys, key]
      );
    },
  };
  return {
    ...actions,
    keyOf,
    focusTarget,
    editedKey,
    editedShape,
    selectedNodes,
    selectedKeys,
    selectedShapes,
    setShapeSelection,
    deselectOnBoard,
    selectIds,
    select,
    focusBoard,
    textSelection,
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
      reveal: BoardViewCore['reveal'],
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
