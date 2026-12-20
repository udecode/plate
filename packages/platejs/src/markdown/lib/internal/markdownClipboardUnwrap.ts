import type { CompiledMarkdownHost } from './vnextRuntimeAdapter';

export const getMarkdownClipboardUnwrapTypes = ({
  editor,
  kit,
}: CompiledMarkdownHost): ReadonlySet<string> => {
  const types = new Set<string>();
  const board = kit.pluginsByKey.get('board');
  if (editor && board) {
    for (const { name } of editor.plugin(board.handle).targetPlugins) {
      const entry = kit.pluginsByKey.get(name);
      if (entry) types.add(editor.plugin(entry.handle).schema.type);
    }
  }
  return types;
};
