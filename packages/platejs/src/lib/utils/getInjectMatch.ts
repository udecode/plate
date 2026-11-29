import type { Node } from '../../facade';
import {
  type InjectMatchPlugin,
  matchesPluginInject,
} from '../../internal/plugin/matchesPluginInject.internal';
import type { Editor } from '../editor';

/**
 * Create a node predicate matching a plugin's `targetPlugins` and `inject`
 * node-kind filters (`isBlock`, `isElement`, `isLeaf`).
 */
export const getInjectMatch =
  (editor: Editor, plugin: InjectMatchPlugin) =>
  (node: Node): boolean =>
    matchesPluginInject(editor, plugin, node);
