import { BoardImagePlugin } from '..';
import {
  byId,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  type NodeKey,
  nodeOf,
  pluginOptions,
  span,
} from '../../core';
import { BOARD_SHAPES_SLOT } from '../boardGeometry.internal';
import type { BoardIndex } from '../boardIndex.internal';

export const hasNonWritableContributors = (editor: Editor): boolean =>
  hasPlugin(editor, 'lock');

const isBoardRootNonWritable = (
  editor: Editor,
  _root: string,
  boardKey: NodeKey
): boolean => {
  if (!hasPlugin(editor, 'lock')) return false;
  const node = nodeOf(editor, boardKey);
  return Boolean(
    isElementNode(node) && (node as { locked?: boolean }).locked === true
  );
};

const hasNonWritableAt = (editor: Editor, target: NodeKey): boolean => {
  if (!hasPlugin(editor, 'lock')) return false;
  const node = nodeOf(editor, target);
  return Boolean(
    isElementNode(node) && (node as { locked?: boolean }).locked === true
  );
};

export const readAuthoredView = (
  _editor: Editor
):
  | Readonly<{
      intent?: 'edit' | 'propose';
      preview?: 'accepted' | 'proposed';
    }>
  | undefined => undefined;

export const resolveBoardElementRoot = (
  _editor: Editor,
  element: ElementNode
): string => {
  const fromChildRoots = element.childRoots?.[BOARD_SHAPES_SLOT];

  if (typeof fromChildRoots === 'string' && fromChildRoots.length > 0) {
    return fromChildRoots;
  }

  const fromContentRoots = (
    element as { readonly contentRoots?: Readonly<Record<string, unknown>> }
  ).contentRoots?.[BOARD_SHAPES_SLOT];

  if (typeof fromContentRoots === 'string' && fromContentRoots.length > 0) {
    return fromContentRoots;
  }

  return '';
};

export const findBoardOwnerKey = (
  editor: Editor,
  root: string,
  shownBoard: NodeKey,
  element: ElementNode
): NodeKey => {
  if (shownBoard && nodeOf(editor, shownBoard)) {
    return shownBoard;
  }
  if (typeof element.id === 'string' && element.id.length > 0) {
    const found = byId(editor, element.id);
    if (found) return found;
  }
  const { doc } = editor.state;
  const rootsToScan: Array<string | undefined> = [undefined, ...doc.roots()];
  for (const rName of rootsToScan) {
    if (rName === root) continue;
    const size = doc.size(rName);
    if (size <= 0) continue;
    for (const [key, , node] of doc.nodes(span(0, size, rName))) {
      if (!isElementNode(node)) continue;
      if (
        (root && resolveBoardElementRoot(editor, node) === root) ||
        (element.id && node.id === element.id)
      ) {
        return key;
      }
    }
  }

  return shownBoard;
};

export const boardAccess = (
  editor: Editor,
  shapes: Editor,
  root: string,
  board: NodeKey,
  readOnly: () => boolean
) => {
  const viewWritable = () => {
    const authored = readAuthoredView(shapes);

    return (
      !readOnly() && !shapes.readOnly && !(authored && 'preview' in authored)
    );
  };

  const rootNonWritable = () => isBoardRootNonWritable(editor, root, board);

  const writable = () => viewWritable() && !rootNonWritable();

  const shapeLocked = (key: NodeKey) =>
    hasNonWritableContributors(editor) &&
    (rootNonWritable() || hasNonWritableAt(editor, key));

  const shapeWritable = (key: NodeKey) => viewWritable() && !shapeLocked(key);

  const suggesting = () => {
    const authored = readAuthoredView(shapes);

    return !!authored && 'intent' in authored && authored.intent === 'propose';
  };

  const takesPictureFiles = () => {
    if (!writable() || !hasPlugin(editor, BoardImagePlugin)) {
      return false;
    }
    const opts = pluginOptions<{
      readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
    }>(editor, BoardImagePlugin);
    const targets = opts?.targetPlugins;
    const holds = (key: string) =>
      hasPlugin(editor, key) &&
      (!Array.isArray(targets) ||
        targets.some(
          (target) => (typeof target === 'string' ? target : target.key) === key
        ));
    return holds('upload') && (holds('image') || holds('img'));
  };

  const canRemove = (
    index: BoardIndex,
    _rootView: Editor,
    ids: readonly string[]
  ) => {
    if (!writable() || ids.length === 0) return false;
    const removing = index.withFrameMembers(ids);
    const keys = new Set<NodeKey>();
    for (const id of removing) {
      const layout = index.byId(id);

      if (layout) keys.add(layout.key);
      for (const arrowKey of index.arrowsTo(id) ?? []) {
        keys.add(arrowKey);
      }
    }
    if (keys.size === 0) return false;
    if (!hasNonWritableContributors(editor)) return true;

    return [...keys].every((key) => !hasNonWritableAt(editor, key));
  };
  return {
    canRemove,
    shapeLocked,
    shapeWritable,
    viewWritable,
    writable,
    suggesting,
    takesPictureFiles,
  };
};
