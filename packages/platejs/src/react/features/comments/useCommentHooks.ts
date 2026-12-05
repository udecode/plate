import * as React from 'react';

import {
  BaseCommentsPlugin,
  type CommentThread,
  type PendingComment,
} from '../../../features/comments';
import { useEditor } from '../../core';
import { usePlateModelRevision } from '../../internal/usePlateModelRevision';

const EMPTY_COMMENT_IDS: readonly string[] = Object.freeze([]);
const noopSubscribe = () => () => {};

const useCommentsApi = () => {
  const editor = useEditor();
  const modelRevision = usePlateModelRevision(editor);

  return React.useMemo(() => {
    void modelRevision;
    const portal = editor.plugin(BaseCommentsPlugin);

    return portal.installed ? portal.api : null;
  }, [editor, modelRevision]);
};

/**
 * Active unresolved comment thread IDs for the mounted editor view's
 * presentation. Returns an empty array in document views or when
 * `BaseCommentsPlugin` is not installed.
 */
export const useActiveCommentIds = (): readonly string[] => {
  const comments = useCommentsApi();
  const subscribe = React.useCallback(
    (listener: () => void) =>
      comments?.subscribeActive(listener) ?? noopSubscribe(),
    [comments]
  );
  const getSnapshot = React.useCallback(
    () => comments?.activeIds() ?? EMPTY_COMMENT_IDS,
    [comments]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/**
 * Pending comment composer shared by the editor owner, masked to `null` in
 * document views, propose-only views, or when `BaseCommentsPlugin` is not
 * installed.
 */
export const usePendingComment = (): PendingComment | null => {
  const comments = useCommentsApi();
  const subscribe = React.useCallback(
    (listener: () => void) =>
      comments?.subscribeSnapshot(listener) ?? noopSubscribe(),
    [comments]
  );
  const getSnapshot = React.useCallback(
    () => comments?.getSnapshot().pending ?? null,
    [comments]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/**
 * Immutable comment thread record by ID shared across the editor, or
 * `undefined` when missing or when `BaseCommentsPlugin` is not installed.
 */
export const useCommentThread = (id: string): CommentThread | undefined => {
  const comments = useCommentsApi();
  const subscribe = React.useCallback(
    (listener: () => void) =>
      comments?.subscribeThread(id, listener) ?? noopSubscribe(),
    [comments, id]
  );
  const getSnapshot = React.useCallback(
    () => comments?.getThread(id),
    [comments, id]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/**
 * All unresolved comment thread IDs shared across the editor regardless of
 * current-view coverage or attachment. Returns an empty array when
 * `BaseCommentsPlugin` is not installed.
 */
export const useOpenCommentThreadIds = (): readonly string[] => {
  const comments = useCommentsApi();
  const subscribe = React.useCallback(
    (listener: () => void) =>
      comments?.subscribeSnapshot(listener) ?? noopSubscribe(),
    [comments]
  );
  const getSnapshot = React.useCallback(
    () => comments?.getSnapshot().visibleThreadIds ?? EMPTY_COMMENT_IDS,
    [comments]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};
