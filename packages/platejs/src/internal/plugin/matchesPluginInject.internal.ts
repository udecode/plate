import { type Node, ElementApi } from '../../facade';
import type { Editor } from '../../lib/editor';
import type { AnyBasePlugin } from '../../lib/plugin';
import {
  getCompiledPlatePluginByType,
  getResolvedPluginTargetBinding,
} from './compilePlateModel';

export type InjectMatchPlugin = Pick<
  AnyBasePlugin,
  'inject' | 'name' | 'targetPlugins'
>;

/** Return whether a node matches a plugin's `inject` and `targetPlugins` filters. */
export const matchesPluginInject = (
  editor: Editor,
  plugin: InjectMatchPlugin,
  node: Node
): boolean => {
  const {
    isBlock: _isBlock,
    isElement: _isElement,
    isLeaf,
  } = plugin.inject ?? {};

  const element = ElementApi.isElement(node) ? node : undefined;

  if (plugin.targetPlugins.length > 0 && !element) return false;
  if (_isElement && !element) return false;
  if (_isBlock && (!element || !editor.read.schema.isBlock(element))) {
    return false;
  }
  if (isLeaf && element) return false;
  if (element?.type && plugin.targetPlugins.length > 0) {
    const elementPlugin = getCompiledPlatePluginByType(editor, element.type);
    const targetBinding = getResolvedPluginTargetBinding(editor, plugin);

    if (!elementPlugin || !targetBinding.names.includes(elementPlugin.name)) {
      return false;
    }
  }

  return true;
};
