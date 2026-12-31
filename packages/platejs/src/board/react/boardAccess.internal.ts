import {
  byId,
  type Editor,
  type ElementNode,
  hasPlugin,
  type NodeKey,
  nodeOf,
  pluginOptions,
} from '../../core';
import { boardLocked, boardOwnerOf } from '../boardGeometry.internal';
import type { BoardIndex } from '../boardIndex.internal';

export const hasNonWritableContributors = (editor: Editor): boolean =>
  hasPlugin(editor, 'lock');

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
  return boardOwnerOf(editor.state, root, element) ?? shownBoard;
};

export const boardAccess = (
  editor: Editor,
  board: NodeKey,
  readOnly: () => boolean
) => {
  const viewWritable = () => !readOnly() && !editor.readOnly;
  const writable = () => viewWritable() && !boardLocked(editor, board);
  const shapeLocked = (key: NodeKey) =>
    boardLocked(editor, board) || boardLocked(editor, key);
  const shapeWritable = (key: NodeKey) => viewWritable() && !shapeLocked(key);
  const takesPictureFiles = () => {
    if (!writable() || !hasPlugin(editor, 'boardImage')) {
      return false;
    }
    const opts = pluginOptions<{
      readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
    }>(editor, 'boardImage');
    const targets = opts?.targetPlugins;
    const holds = (key: string) =>
      hasPlugin(editor, key) &&
      (!Array.isArray(targets) ||
        targets.some(
          (target) => (typeof target === 'string' ? target : target.key) === key
        ));
    return holds('upload') && (holds('image') || holds('img'));
  };

  const canRemove = (index: BoardIndex, ids: readonly string[]) => {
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

    return [...keys].every((key) => !boardLocked(editor, key));
  };
  return {
    canRemove,
    shapeLocked,
    shapeWritable,
    viewWritable,
    writable,
    takesPictureFiles,
  };
};
