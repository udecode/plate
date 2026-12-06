import * as React from 'react';

import {
  type AuthoredChangeGroup,
  type AuthoredChangesDelta,
  type AuthoredGroupQuery,
  AuthoredPlugin,
} from '../../authored';
import {
  isDocumentView,
  subscribeEditorViewState,
  subscribePublishedCommits,
} from '../../facade';
import { useEditor, useViewStore } from '../stores';
import {
  AuthoredReactPlugin,
  setActiveAuthoredId,
} from './AuthoredReactPlugin';

const sameGroups = (
  left: readonly AuthoredChangeGroup[],
  right: readonly AuthoredChangeGroup[]
) =>
  left.length === right.length &&
  left.every(
    (group, index) =>
      group.id === right[index]?.id &&
      group.revision === right[index]?.revision &&
      group.authorId === right[index]?.authorId &&
      group.changeCount === right[index]?.changeCount
  );

/** Read and update the active authored review card owned by the mounted editor view. */
export const useActiveAuthored = () => {
  const editor = useEditor();

  if (!editor.plugin(AuthoredReactPlugin).installed) {
    throw new Error('Authored hooks require a mounted AuthoredReactPlugin.');
  }

  const storedActiveId = useViewStore(
    AuthoredReactPlugin,
    (state) => state.activeId
  );
  const activeId = isDocumentView(editor) ? null : storedActiveId;
  const setActiveId = React.useCallback(
    (next: string | null) => {
      setActiveAuthoredId(editor, next);
    },
    [editor]
  );

  return React.useMemo(
    () => ({ activeId, setActiveId }),
    [activeId, setActiveId]
  );
};

/**
 * Read pending review cards in document order, optionally scoped to a place
 * (`at`) and/or author (`authorId`). Omitting `query` reads all pending cards
 * across the document and refreshes on review deltas and document commits (such
 * as block reorders). Passing `{ at: blockKey }` keeps per-block subscription
 * locality and rereads when a review delta names that block or one of its
 * current cards, or when the authored view changes.
 */
export const useAuthoredGroups = (query?: AuthoredGroupQuery) => {
  const editor = useEditor();

  if (!editor.plugin(AuthoredPlugin).installed) {
    throw new Error('Authored hooks require a mounted AuthoredPlugin.');
  }

  const anchored = query?.anchored;
  const at = query?.at;
  const authorId = query?.authorId;
  const hasAt = at !== undefined;
  const nodeKey = typeof at === 'string' ? at : null;
  const last = React.useRef<{ value: readonly AuthoredChangeGroup[] } | null>(
    null
  );
  const subscribe = React.useCallback(
    (wake: () => void) => {
      const stopView = hasAt
        ? subscribeEditorViewState(editor, (change) => {
            if (change === 'authored') wake();
          })
        : null;

      if (nodeKey !== null) {
        const stopChanges = editor
          .plugin(AuthoredPlugin)
          .api.subscribeChanges((delta: AuthoredChangesDelta) => {
            if (
              delta.blocks.includes(nodeKey) ||
              last.current?.value.some((group) =>
                delta.groups.includes(group.id)
              )
            ) {
              wake();
            }
          });

        return () => {
          stopChanges();
          stopView?.();
        };
      }

      const stopChanges = editor
        .plugin(AuthoredPlugin)
        .api.subscribeChanges(() => {
          wake();
        });
      const stopCommits = subscribePublishedCommits(editor, (commit) => {
        if (commit.changed.hasAny('document')) wake();
      });

      return () => {
        stopCommits();
        stopChanges();
        stopView?.();
      };
    },
    [editor, hasAt, nodeKey]
  );
  const snapshot = () => {
    const resolvedQuery: AuthoredGroupQuery | undefined =
      anchored !== undefined || at !== undefined || authorId !== undefined
        ? {
            ...(anchored !== undefined ? { anchored } : {}),
            ...(at !== undefined ? { at } : {}),
            ...(authorId !== undefined ? { authorId } : {}),
          }
        : undefined;
    const next = editor.plugin(AuthoredPlugin).read.groups(resolvedQuery);

    if (!last.current || !sameGroups(last.current.value, next)) {
      last.current = { value: next };
    }

    return last.current.value;
  };

  return React.useSyncExternalStore(subscribe, snapshot, snapshot);
};
