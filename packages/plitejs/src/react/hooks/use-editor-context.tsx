import type { EditorContextValue } from '../plugin/with-react';
import { useOptionalPliteViewContext } from '../view-context';

/**
 * Get the current editor object from the React context.
 */
export const useEditorContext = (): EditorContextValue => {
  const editor = useOptionalEditorContext();

  if (!editor) {
    throw new Error(
      `The \`useEditorContext\` hook must be used inside <EditorRoot>.`
    );
  }

  return editor;
};

/** Get the current editor object when a provider is mounted. */
export const useOptionalEditorContext = (): EditorContextValue | null =>
  useOptionalPliteViewContext()?.editor ?? null;
