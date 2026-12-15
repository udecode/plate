import {
  ElementApi,
  getInjectMatch,
  SelectionApi,
  type Editor,
  type Element,
  type Node,
  type NodeSetNodesOptions,
  type Path,
  type PluginTransaction,
  type WithNodeTarget,
} from '../../../core';
import { hasNonWritableAt } from '../../../facade';
import type { AnyBasePlugin } from '../../../lib/plugin/BasePlugin';

export const composeBlockStyleMatch = (
  editor: Editor,
  plugin: Pick<AnyBasePlugin, 'inject' | 'name' | 'targetPlugins'>,
  tx: PluginTransaction,
  options?: WithNodeTarget<NodeSetNodesOptions<Element>>
): WithNodeTarget<NodeSetNodesOptions<Element>> => {
  const injectMatch = getInjectMatch(editor, plugin);
  const userMatch = options?.match;
  const root = tx.view.root();

  return {
    ...options,
    match: (node: Node, path: Path) =>
      ElementApi.isElement(node) &&
      injectMatch(node) &&
      !hasNonWritableAt(
        editor,
        SelectionApi.nodes([path], {
          mode: 'block',
          ...(root ? { root } : {}),
        })
      ) &&
      (!userMatch || userMatch(node, path)),
  };
};
