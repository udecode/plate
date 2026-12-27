import * as React from 'react';

import { boardShape } from '..';
import {
  createView,
  type Descendant,
  deselectEditor,
  type Editor,
  isElementNode,
  nodeKey,
  type NodeKey,
  nodesGet,
  nodesPath,
  pathIsAncestor,
  pointsAfter,
  pointsBefore,
  pointsEnd,
  pointsStart,
  resolveDOMPoint,
  selectionGet,
  selectionIsCollapsed,
  selectionNodeEntries,
  selectionNodeMode,
  selectionRoot,
  selectionSet,
  selectionSetNodes,
  type Transaction,
} from '../../core';
import { shapeIdOf } from '../boardCopy.internal';
import { shapeSelectionMode } from '../boardGeometry.internal';
import type { BoardIndex, BoardShapeLayout } from '../boardIndex.internal';
import { findUniqueShapeHolder } from '../boardMember.internal';
import type { BoardViewCore } from './boardViewTypes.internal';
import {
  captureDOMSelection,
  isElementFocused,
  SHAPES_EDITABLE,
  writeEditableDOMSelection,
} from './boardWindow.internal';

export const createBoardSelection = ({
  editor,
  shapes,
  root,
  board,
  index,
  rootView,
  viewWritable,
  surface,
}: {
  editor: Editor;
  shapes: Editor;
  root: string;
  board: NodeKey;
  index: BoardIndex;
  rootView: Editor;
  viewWritable: () => boolean;
  surface: () => HTMLElement | null;
}) => {
  const focusTarget = React.createRef<HTMLDivElement>();
  const keyOf = (node: Descendant): NodeKey => {
    const raw = nodeKey(editor, node);

    return raw == null ? '' : String(raw);
  };
  const setShapeSelection = (tx: Transaction, keys: readonly NodeKey[]) => {
    const nodes = keys.flatMap((key) => {
      const entry = nodesGet(tx, key);

      return entry ? [entry[0]] : [];
    });

    selectionSetNodes(tx, keys, {
      mode: shapeSelectionMode(tx.schema, nodes),
      root,
    });
  };

  const shownLayoutOf = (node: Descendant | undefined) =>
    isElementNode(node) ? index.byId(shapeIdOf(node)) : undefined;

  const selectedNodes = () =>
    selectionNodeMode(editor) ? selectionNodeEntries(editor) : [];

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

  const textSelection = () => {
    const range = selectionGet(editor);
    if (!range || selectionNodeMode(editor)) return undefined;
    const owner =
      range.root ?? (range.anchor as { readonly root?: string }).root;
    return owner === root ? range : undefined;
  };
  const editedKey = () => {
    const range = textSelection();
    return range ? rootView.key([range.anchor.path[0]]) : undefined;
  };
  const editedShape = (): BoardShapeLayout | null => {
    const key = editedKey();

    return (key && shownLayoutOf(nodesGet(editor, key)?.[0])) || null;
  };

  const resolveDOMPointInShape = (
    shapeElement: HTMLElement,
    point: Readonly<{ offset: number; path: readonly number[] }>
  ): readonly [globalThis.Node, number] | null => {
    const fromApi = resolveDOMPoint(shapes, {
      ...point,
      root,
    });

    if (fromApi && shapeElement.contains(fromApi[0])) return fromApi;

    let scope: globalThis.Element = shapeElement;

    if (point.path.length >= 2) {
      const blocks = Array.from(
        shapeElement.querySelectorAll('[data-editor-node="element"]')
      );
      const block = blocks[point.path[1]];

      if (block) scope = block;
    }

    const leaves = Array.from(
      scope.querySelectorAll('[data-editor-node="text"]')
    );
    const leafIdx = point.path.length >= 3 ? (point.path.at(-1) ?? 0) : 0;
    const leaf = leaves[leafIdx] ?? leaves[0] ?? scope;
    const stringHost = leaf.querySelector('[data-editor-string="true"]');

    if (stringHost) {
      const textNode = Array.from(stringHost.childNodes).find(
        (child): child is Text => child.nodeType === 3
      );

      if (textNode) {
        return [
          textNode,
          Math.max(0, Math.min(point.offset, textNode.data.length)),
        ];
      }
    }

    const zwHost = leaf.querySelector('[data-editor-zero-width]');

    if (zwHost?.firstChild && zwHost.firstChild.nodeType === 3) {
      return [zwHost.firstChild, 0];
    }

    return [leaf, 0];
  };

  const focusRoot = () => {
    surface()
      ?.querySelector<HTMLElement>(SHAPES_EDITABLE)
      ?.focus({ preventScroll: true });
  };

  const parentEditable = () =>
    surface()?.parentElement?.closest<HTMLElement>('[contenteditable="true"]');

  const focusDocument = () => {
    parentEditable()?.focus({ preventScroll: true });
  };

  const deselectOnBoard = () => {
    if (!focusTarget.current) return false;
    focusTarget.current.focus({ preventScroll: true });
    // Chrome and Firefox keep the editable's caret after focus leaves it.
    deselectEditor(editor);

    return true;
  };

  // A read-only root view rejects `.update()` even for selection-only changes;
  // writable views select through the shapes root view so node selections park there.
  const selectionEditor = () => (shapes.state.readOnly ? editor : shapes);

  const selectIds = (ids: readonly string[]) => {
    let sorted = ids;
    if (ids.length > 1) {
      const order = new Map(index.entries().map((entry, at) => [entry.id, at]));
      sorted = ids.toSorted(
        (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
      );
    }

    deselectOnBoard();
    selectionEditor().update((tx) =>
      setShapeSelection(
        tx,
        sorted.flatMap((id) => findUniqueShapeHolder(tx, id)?.[0].key ?? [])
      )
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
      const nodes = selectionNodeEntries(editor);
      const range = selectionGet(editor);

      if (nodes.length > 0) {
        return nodes.length === 1 && keyOf(nodes[0][0]) === board;
      }
      if (!range || !selectionIsCollapsed(editor)) return false;

      const path = nodesPath(
        createView(editor, {
          root: selectionRoot(range),
        }),
        board
      );

      return !!path && pathIsAncestor(path, range.anchor.path);
    },
    edit: (key, edge = 'end') => {
      const id = index.layout(key)?.id;

      if (!id || !boardShape(editor, id)) return;
      selectionEditor().update((tx) => {
        const holder = findUniqueShapeHolder(tx, id)?.[0];
        const point =
          holder &&
          (edge === 'start'
            ? pointsStart(tx, holder.path, holder.root)
            : pointsEnd(tx, holder.path, holder.root));

        if (point) {
          selectionSet(tx, {
            anchor: point,
            focus: point,
            kind: 'text',
            root: holder.root,
          });
        }
      });
      focusRoot();
    },
    selectBoard: () => {
      if (!editor.state.readOnly) {
        editor.update((tx) =>
          selectionSetNodes(tx, [board], { mode: 'block' })
        );
      }
      if (viewWritable()) focusDocument();
    },
    leaveBoard: (backward) => {
      if (!viewWritable()) {
        if (!editor.state.readOnly) {
          editor.update((tx) => selectionSet(tx, null));
        }

        return false;
      }

      const path = nodesPath(editor, board);
      const point =
        path &&
        (backward ? pointsBefore(editor, path) : pointsAfter(editor, path));

      if (!point) return false;
      focusDocument();
      editor.update((tx) => selectionSet(tx, point));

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
      const selection = selectionGet(editor);
      if (!selection) return;
      let page = parentEditable();
      if (!page) return;
      for (;;) {
        const outer: HTMLElement | null | undefined =
          page.parentElement?.closest<HTMLElement>('[data-editor="true"]');
        if (!outer) break;
        page = outer;
      }
      const name = selection.root ?? 'main';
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

      const shapesEditable = shapeElement.closest<HTMLElement>(
        '[data-editor="true"]'
      );

      if (!shapesEditable) return;
      const anchor = resolveDOMPointInShape(shapeElement, sel.anchor);
      const focus = resolveDOMPointInShape(shapeElement, sel.focus);

      if (!anchor || !focus) return;
      if (shapeElement.ownerDocument.activeElement !== shapesEditable) {
        shapesEditable.focus({ preventScroll: true });
      }
      writeEditableDOMSelection(shapesEditable, { anchor, focus });
      if (sel.anchor.path.length > 0) {
        reveal([sel.anchor.path[0]], 'auto');
      }
      scheduleCaretPan();
    },
  };
};
