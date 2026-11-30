import {
  definePluginPoint,
  type Editor,
  getPluginContributions,
} from '../../facade';

export const markdownClipboardUnwrap = definePluginPoint<
  () => readonly string[]
>('core:markdown-clipboard-unwrap');

export const getMarkdownClipboardUnwrapTypes = (
  editor: Editor
): ReadonlySet<string> => {
  const types = new Set<string>();

  for (const resolve of getPluginContributions(
    editor,
    markdownClipboardUnwrap
  )) {
    for (const type of resolve()) {
      types.add(type);
    }
  }

  return types;
};
