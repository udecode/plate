'use client';

import {
  contributionFacet,
  type Editor,
  facet,
  getPluginStore,
  hasPlugin,
  type NodeKey,
  selectionOf,
  type StateStore,
  type Transaction,
} from 'platejs';
import * as React from 'react';

type AuthoredViewShape = Readonly<{
  activeId?: string | null;
  intent?: string;
  mode?: string;
}>;

type AuthoredReviewEntry = Readonly<{
  parts: ReadonlyArray<Readonly<{ kind?: string; node?: NodeKey }>>;
}>;

type AuthoredChangesApi = Readonly<{
  groupOf: (id: string) => AuthoredReviewEntry | null;
  ledger?: Readonly<{
    proposals?: () => Iterable<Readonly<{ id: string }>>;
  }>;
}>;

type CommentsActiveApi = Readonly<{
  activeIds: () => readonly string[];
  subscribe: (listener: () => void) => () => void;
}>;

const alwaysFalse = () => false;

const findContribution = <T>(editor: Editor, id: string): T | undefined =>
  facet(editor, contributionFacet).find((entry) => entry.id === id)?.value as
    | T
    | undefined;

/** Returns whether an installed review plugin is currently in a non-`all` preview mode. */
export function isEditorPreviewMode(editor: Editor): boolean {
  const readView = findContribution<(ed: Editor) => AuthoredViewShape>(
    editor,
    'authored.view'
  );
  if (!readView) return false;
  const view = readView(editor);
  return view !== null && view.mode !== undefined && view.mode !== 'all';
}

/** Returns whether an installed review plugin is currently showing accepted or original preview. */
export function isEditorReviewReadOnlyMode(editor: Editor): boolean {
  const readView = findContribution<(ed: Editor) => AuthoredViewShape>(
    editor,
    'authored.view'
  );
  if (!readView) return false;
  const view = readView(editor);
  return view.mode === 'accepted' || view.mode === 'original';
}

const subscribeAuthoredStore = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  let stopStore: (() => void) | undefined;
  const bind = () => {
    stopStore?.();
    stopStore = undefined;
    if (!hasPlugin(editor, 'authored')) return;
    const store = getPluginStore(
      editor,
      'authored'
    ) as StateStore<AuthoredViewShape>;
    stopStore = store.subscribe(() => listener());
  };
  bind();
  const stopConfig = editor.onConfigure(() => {
    bind();
    listener();
  });
  return () => {
    stopStore?.();
    stopConfig();
  };
};

function useAuthoredView(editor: Editor, read: (editor: Editor) => boolean) {
  const subscribe = React.useCallback(
    (listener: () => void) => subscribeAuthoredStore(editor, listener),
    [editor]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => hasPlugin(editor, 'authored') && read(editor),
    alwaysFalse
  );
}

/** Subscribes to review preview mode without importing `platejs/authored`. */
export function useIsEditorPreviewMode(editor: Editor): boolean {
  return useAuthoredView(editor, isEditorPreviewMode);
}

const isEditorSuggesting = (editor: Editor) =>
  findContribution<(ed: Editor) => AuthoredViewShape>(
    editor,
    'authored.view'
  )?.(editor)?.intent === 'propose';

/** Subscribes to whether edits become suggestions, without importing `platejs/authored`. */
export function useIsEditorSuggesting(editor: Editor): boolean {
  return useAuthoredView(editor, isEditorSuggesting);
}

const entryDeletesNode = (entry: AuthoredReviewEntry, key: NodeKey): boolean =>
  entry.parts.some((part) => part.kind === 'delete' && part.node === key);

/** Returns whether `key` carries a pending authored delete review without importing `platejs/authored`. */
export function hasAuthoredDeleteReview(editor: Editor, key: NodeKey): boolean {
  const readReview = findContribution<
    (ed: Editor, nodeKey: NodeKey) => readonly AuthoredReviewEntry[]
  >(editor, 'authored.reviewOf');
  if (readReview) {
    return readReview(editor, key).some((change) =>
      entryDeletesNode(change, key)
    );
  }
  const readChanges = findContribution<(ed: Editor) => AuthoredChangesApi>(
    editor,
    'authored.changes'
  );
  if (!readChanges) return false;
  const changes = readChanges(editor);
  const proposals = changes.ledger?.proposals?.();
  if (!proposals) return false;
  for (const proposal of proposals) {
    const group = changes.groupOf(proposal.id);
    if (group && entryDeletesNode(group, key)) return true;
  }
  return false;
}

const subscribeDiscussionOverlay = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  let unsubs: Array<() => void> = [];
  const bind = () => {
    for (const unsub of unsubs) unsub();
    unsubs = [];
    if (hasPlugin(editor, 'comment')) {
      const readComments = findContribution<(ed: Editor) => CommentsActiveApi>(
        editor,
        'comments.active'
      );
      if (readComments) {
        unsubs.push(readComments(editor).subscribe(listener));
      }
    }
    if (hasPlugin(editor, 'authored')) {
      const store = getPluginStore(
        editor,
        'authored'
      ) as StateStore<AuthoredViewShape>;
      unsubs.push(store.subscribe(() => listener()));
      unsubs.push(editor.subscribe(() => listener()));
    }
  };
  bind();
  const stopConfig = editor.onConfigure(() => {
    bind();
    listener();
  });
  return () => {
    for (const unsub of unsubs) unsub();
    stopConfig();
  };
};

const readDiscussionOverlayActive = (editor: Editor): boolean => {
  if (hasPlugin(editor, 'comment')) {
    const readComments = findContribution<(ed: Editor) => CommentsActiveApi>(
      editor,
      'comments.active'
    );
    if (readComments && readComments(editor).activeIds().length > 0) {
      return true;
    }
  }
  if (hasPlugin(editor, 'authored')) {
    const store = getPluginStore(
      editor,
      'authored'
    ) as StateStore<AuthoredViewShape>;
    const { activeId } = store.get();
    if (typeof activeId === 'string' && activeId.length > 0) {
      const readChanges = findContribution<(ed: Editor) => AuthoredChangesApi>(
        editor,
        'authored.changes'
      );
      if (!readChanges || readChanges(editor).groupOf(activeId) !== null) {
        return true;
      }
    }
  }
  return false;
};

/**
 * Returns whether an active comment or authored suggestion currently owns the selection,
 * without importing `platejs/comments/react` or `platejs/authored/react`.
 */
export function useHasActiveDiscussionOverlay(editor: Editor): boolean {
  const subscribe = React.useCallback(
    (listener: () => void) => subscribeDiscussionOverlay(editor, listener),
    [editor]
  );

  const getSnapshot = React.useCallback(
    () => readDiscussionOverlayActive(editor),
    [editor]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, alwaysFalse);
}

/** Returns whether `editor` currently has a multi-cell table selection without importing `platejs/table` or `platejs/dnd`. */
export function hasTableCellSelection(editor: Editor): boolean {
  if (hasPlugin(editor, 'dnd')) {
    return selectionOf(editor)?.kind === 'grid';
  }
  const check = findContribution<(ed: Editor) => boolean>(
    editor,
    'table.hasCellSelection'
  );
  return check ? check(editor) : false;
}

/** Opens the installed inline AI menu without importing `platejs/ai/react`. */
export function openOptionalAI(editor: Editor): void {
  const open = findContribution<(ed: Editor) => void>(editor, 'ai.open');
  open?.(editor);
}

/** Inserts an AI block through the installed `BaseAiBlockPlugin` without importing `platejs/ai`. */
export function insertOptionalAIBlock(
  editor: Editor,
  tx: Transaction
): boolean {
  const insert = findContribution<(t: Transaction) => boolean | void>(
    editor,
    'ai.insertBlock'
  );
  return insert ? insert(tx) !== false : false;
}

/** Inserts a header table through the installed `TablePlugin` without importing `platejs/table`. */
export function upsertOptionalTable(editor: Editor, tx: Transaction): boolean {
  const upsert = findContribution<
    (ed: Editor, t: Transaction) => boolean | void
  >(editor, 'table.upsert');
  return upsert ? upsert(editor, tx) !== false : false;
}

/** Inserts a board block through the installed `BoardKit` without importing `platejs/labs/board`. */
export function insertOptionalBoard(editor: Editor, tx: Transaction): boolean {
  const insert = findContribution<(t: Transaction) => boolean>(
    editor,
    'board.insert'
  );
  return insert ? insert(tx) : false;
}

/** Inserts a form field through the installed `FieldPlugin` without importing `platejs/field`. */
export function insertOptionalField(
  editor: Editor,
  tx: Transaction,
  kind: string,
  label: string
): boolean {
  const insert = findContribution<
    (ed: Editor, t: Transaction, fieldKind: string, fieldLabel: string) => void
  >(editor, 'field.insertDefault');
  if (!insert) return false;
  insert(editor, tx, kind, label);
  return true;
}

export function hasOptionalContribution(editor: Editor, id: string): boolean {
  return findContribution<unknown>(editor, id) !== undefined;
}
