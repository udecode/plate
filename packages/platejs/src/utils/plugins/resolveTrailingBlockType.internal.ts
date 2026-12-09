import { type Element, ElementApi } from '../../facade';
import type { Editor } from '../../lib/editor/Editor';
import type { PluginReference } from '../../lib/plugin';

export const isPlainTrailingBlock = (
  node: unknown,
  trailingType: string
): node is Element =>
  ElementApi.isElement(node) &&
  node.type === trailingType &&
  node.listType === undefined;

export const resolveTrailingBlockType = (
  editor: Editor,
  type: PluginReference
): string | undefined => {
  const portal = editor.plugin(type);

  if (!portal.installed || !portal.schema || !('type' in portal.schema)) {
    return undefined;
  }

  return portal.schema.type;
};
