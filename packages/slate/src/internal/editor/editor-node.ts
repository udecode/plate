import {
  type DescendantOf,
  type EditorNodeOptions,
  type EditorNodesOptions,
  LocationApi,
  NodeApi,
  type ValueOf,
} from '../../interfaces';
import type { Editor } from '../../interfaces/editor/editor-type';
import type { NodeEntry } from '../../interfaces/node-entry';
import type { AtOrDescendant } from '../../types';
import { getAt } from '../../utils';

export const node = <N extends DescendantOf<E>, E extends Editor = Editor>(
  editor: E,
  atOrOptions: AtOrDescendant | EditorNodesOptions<ValueOf<E>>,
  nodeOptions?: EditorNodeOptions
): NodeEntry<N> | undefined => {
  try {
    if (LocationApi.isAt(atOrOptions)) {
      const at = getAt(editor, atOrOptions)!;

      const path = editor.api.path(at, nodeOptions);

      if (!path) return;

      // Not Slate's `Editor.node`: its `Node.get` throws on a missing path,
      // with the whole editor serialized into the error message.
      const found = NodeApi.getIf(editor, path);

      return found && ([found, path] as any);
    }

    const options = atOrOptions;

    const nodeEntries = editor.api.nodes<N>(options);

    return nodeEntries.next().value as any;
  } catch {
    return;
  }
};
