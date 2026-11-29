import { type Path, PathApi, TextApi } from '../../facade';
import type { Editor } from '../editor/Editor';

export const HARD_AFFINITY_SPACE = String.fromCodePoint(160);
export const HARD_AFFINITY_SPACER_STYLE = {
  fontSize: 0,
  lineHeight: 0,
} as const;

export const isActiveHardAffinityBoundary = (
  editor: Editor,
  path: Path | undefined
): boolean => {
  if (!path) return false;
  const match = editor.read((state) => {
    if (!state.selection.isCollapsed()) return undefined;

    const selection = state.selection();
    const focus = selection?.focus;

    if (!focus) return undefined;

    const selectedText = state.nodes.get(focus.path)?.[0];

    return selectedText ? { focus, selectedText } : undefined;
  });

  if (!match || !TextApi.isText(match.selectedText)) return false;
  if (!PathApi.equals(match.focus.path, path)) return false;

  return (
    match.focus.offset === 0 ||
    match.focus.offset === match.selectedText.text.length
  );
};
