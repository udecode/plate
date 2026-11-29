import type { Editor } from '../../lib/editor/Editor';
import type { PluginReference } from '../../lib/plugin';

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
