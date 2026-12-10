import {
  canPlaceBlocksAtPath,
  getEditorUpdateRoot,
  hasNonWritableAt,
  isAuthoredPreview,
  isAuthoredProposing,
  NodeApi,
  PathApi,
} from '../../facade';
import { getCompiledPlatePlugin } from '../../internal/plugin/compilePlateModel';
import type { Editor } from '../../lib/editor/Editor';
import { PLUGINS } from '../plate-keys';
import {
  isPlainTrailingBlock,
  resolveTrailingBlockType,
} from './resolveTrailingBlockType.internal';
import { TrailingBlockPlugin } from './TrailingBlockPlugin';

/**
 * Focus an existing trailing empty plain block, or append and focus a new one
 * in a single local undoable transaction. Returns `false` when read-only,
 * unavailable, excluded by `TrailingBlockPlugin.match`, or blocked by schema
 * or writability constraints.
 */
export const focusOrAppendTrailingBlock = (editor: Editor): boolean => {
  if (!getCompiledPlatePlugin(editor, PLUGINS.trailingBlock)) return false;
  if (editor.read.view.isReadOnly() || isAuthoredPreview(editor)) return false;

  const { match, type } = editor.plugin(TrailingBlockPlugin).store.get();
  const trailingType = resolveTrailingBlockType(editor, type);

  if (!trailingType) return false;

  let handled = false;

  editor.update((tx) => {
    const root = tx.view.root();
    const lastChild = tx.nodes.last([], { level: 0 });
    const lastChildNode = lastChild?.[0];

    if (
      lastChild &&
      isPlainTrailingBlock(lastChildNode, trailingType) &&
      tx.nodes.isEmpty(lastChildNode) &&
      !hasNonWritableAt(editor, lastChild[1], { root })
    ) {
      const start = tx.points.start(lastChild[1]);

      if (!start) return;

      tx.selection.set({ anchor: start, focus: start });
      handled = true;

      return;
    }

    if (isAuthoredProposing(editor)) {
      if (!lastChild) return;
      if (
        hasNonWritableAt(editor, lastChild[1], { root }) ||
        !NodeApi.isElement(lastChildNode) ||
        tx.schema.isVoid(lastChildNode) ||
        tx.schema.isAtom(lastChildNode) ||
        tx.schema.isReadOnly(lastChildNode)
      ) {
        return;
      }

      const end = tx.points.end(lastChild[1]);

      if (
        !end ||
        hasNonWritableAt(editor, end.path, { root }) ||
        tx.nodes.above({
          at: end,
          match: (node) =>
            NodeApi.isElement(node) &&
            (tx.schema.isVoid(node) ||
              tx.schema.isAtom(node) ||
              tx.schema.isReadOnly(node)),
          voids: true,
        })
      ) {
        return;
      }

      tx.selection.set({ anchor: end, focus: end });
      handled = true;

      return;
    }

    if (
      lastChild &&
      match &&
      (!NodeApi.isDescendant(lastChildNode) ||
        !NodeApi.matches(lastChildNode, match, lastChild[1]))
    ) {
      return;
    }

    if (hasNonWritableAt(editor, [], { root })) return;

    const at = lastChild ? PathApi.next(lastChild[1]) : [0];
    const block = tx.schema.create(trailingType);

    if (
      !canPlaceBlocksAtPath(tx.schema, at, [block], {
        root: getEditorUpdateRoot(editor),
      })
    ) {
      return;
    }

    tx.nodes.insert(block, { at });

    const start = tx.points.start(at);

    if (start) {
      tx.selection.set({ anchor: start, focus: start });
    }

    handled = true;
  });

  return handled;
};
