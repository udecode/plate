import { useCallback } from 'react';

import {
  type AuthoredChange,
  authoredChange,
  authoredChanges,
  AuthoredPlugin,
  type AuthoredQuery,
  type AuthoredThread,
  authoredThreads,
  type AuthoredView,
  type ThreadQuery,
} from '../../../authored';
import type { Editor } from '../../../core/editor';
import { useEditorSelector, usePluginStore } from '../../../react/selectors';

const isSameList = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((each, at) => each === b[at]);

/** What the views of this editor show of its suggestions. */
export const useAuthoredView = (): AuthoredView =>
  usePluginStore(AuthoredPlugin);
/** The suggestions in the order of the document. An edit that only moves them renders nothing again. */
export function useAuthoredChanges({
  state,
  author,
}: AuthoredQuery = {}): readonly AuthoredChange[] {
  const select = useCallback(
    (editor: Editor) =>
      authoredChanges(editor, {
        ...(state !== undefined && { state }),
        ...(author !== undefined && { author }),
      }),
    [state, author]
  );
  return useEditorSelector(select, { equalityFn: isSameList });
}
/** One suggestion, or null without an id or when there is none with it. */
export function useAuthoredChange(id: string | null): AuthoredChange | null {
  const select = useCallback(
    (editor: Editor) => (id === null ? null : authoredChange(editor, id)),
    [id]
  );
  return useEditorSelector(select);
}
/** The suggestion that the reader looks at. */
export const useActiveAuthored = (): AuthoredChange | null =>
  useAuthoredChange(usePluginStore(AuthoredPlugin, 'activeId'));
/** The comment threads, the oldest one first. */
export function useAuthoredThreads({
  changeId,
  resolved,
}: ThreadQuery = {}): readonly AuthoredThread[] {
  const select = useCallback(
    (editor: Editor) =>
      authoredThreads(editor, {
        ...(changeId !== undefined && { changeId }),
        ...(resolved !== undefined && { resolved }),
      }),
    [changeId, resolved]
  );
  return useEditorSelector(select, { equalityFn: isSameList });
}
