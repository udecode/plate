'use client';

import {
  type DefinitionOf,
  type NodeKey,
  PLUGINS,
  type Range,
  RangeApi,
  type Value,
} from '../../core';
import { BaseTablePlugin } from '../../features/table';
import { type Editor, definePlugin } from '../../react/core';
import {
  type AIDraftActionResult,
  type AIDraftCommentMatch,
  type AIDraftMode,
  type AIDraftSession,
  type AIDraftSessionOptions,
  type AIDraftSnapshot,
  type AIDraftTableCellRecord,
  type AIPluginStatus,
  createAIDraftSession,
} from '../lib/aiDraftSession';

export type {
  AIDraftActionResult,
  AIDraftCommentMatch,
  AIDraftMode,
  AIDraftSnapshot,
  AIDraftTableCellRecord,
  AIPluginStatus,
} from '../lib/aiDraftSession';

/** Reactive store fields owned by `AIPlugin` for inline AI UI state. */
export type AIPluginState = {
  anchorKey: NodeKey | null;
  authorId: string;
  changeId: string | null;
  draftNodes: Value;
  error: string | null;
  mode: AIDraftMode | null;
  open: boolean;
  showChanges: boolean;
  sourceText: string;
  status: AIPluginStatus;
  turnCount: number;
};

/** Options accepted by `AIPlugin.api.start`, defaulting `authorId` to the plugin store value. */
export type AIPluginStartOptions = Omit<AIDraftSessionOptions, 'authorId'> &
  Readonly<{
    authorId?: string;
    /** Keep the active `showChanges` toggle and increment `turnCount` for a follow-up turn. */
    preserveShowChanges?: boolean;
  }>;

const EMPTY_ACTION_RESULT: AIDraftActionResult = Object.freeze({
  status: 'empty',
});

const initialState: AIPluginState = {
  anchorKey: null,
  authorId: 'ai',
  changeId: null,
  draftNodes: [],
  error: null,
  mode: null,
  open: false,
  showChanges: false,
  sourceText: '',
  status: 'idle',
  turnCount: 0,
};

const resolveAnchorKey = (targetEditor: Editor): NodeKey | null => {
  const selectedNodes = targetEditor.read.selection.nodes();
  const lastSelected = selectedNodes.at(-1);

  if (lastSelected) {
    return targetEditor.key(lastSelected[0]) ?? null;
  }

  const table = targetEditor.plugin(BaseTablePlugin);

  if (table.installed) {
    const lastCell = table.read.selection()?.cells?.at(-1);

    if (lastCell) {
      return targetEditor.key(lastCell[0]) ?? null;
    }
  }

  const selection = targetEditor.read.selection();

  if (selection) {
    const [, end] = RangeApi.edges(selection);
    const endBlock = targetEditor.read.nodes.block({ at: end });

    if (endBlock) {
      return targetEditor.key(endBlock[0]) ?? null;
    }
  }

  const block = targetEditor.read.nodes.block();

  return block ? (targetEditor.key(block[0]) ?? null) : null;
};

/**
 * React plugin holding the inline AI menu and streaming draft session store.
 * Manages draft parsing, detached previews, minimal-diff suggestions, and
 * comment range resolution.
 */
export const AIPlugin = definePlugin(PLUGINS.ai, {
  initialState,
}).extend(({ store }) => {
  let session: AIDraftSession | null = null;
  let unsubscribeSession: (() => void) | null = null;

  const disposeSession = () => {
    unsubscribeSession?.();
    unsubscribeSession = null;
    session?.dispose();
    session = null;
  };

  const syncFromSnapshot = (snapshot: AIDraftSnapshot) => {
    store.set({
      anchorKey: snapshot.anchorKey,
      changeId: snapshot.changeId,
      draftNodes: snapshot.draftNodes,
      error: snapshot.error,
      mode: snapshot.mode,
      sourceText: snapshot.sourceText,
      status: snapshot.status,
    });
  };

  const discardActiveSession = () => {
    if (!session) return;

    if (session.getSnapshot().changeId) {
      session.reject();
    }

    session.discard();
    disposeSession();
  };

  const syncAfterFinalize = (result: AIDraftActionResult) => {
    if (!session) return;

    const snap = session.getSnapshot();
    const hasPendingChange = snap.changeId !== null;
    const hasDetachedDraft =
      snap.mode === 'detached' && snap.draftNodes.length > 0;
    const nextStatus: AIPluginStatus =
      result.status === 'applied' || hasPendingChange || hasDetachedDraft
        ? 'reviewing'
        : 'idle';
    const nextDraftNodes: Value =
      snap.mode === 'suggestion' && !hasPendingChange ? [] : snap.draftNodes;

    store.set({
      anchorKey: snap.anchorKey,
      changeId: snap.changeId,
      draftNodes: nextDraftNodes,
      mode: snap.mode,
      sourceText: snap.sourceText,
      status: nextStatus,
    });
  };

  return {
    activate: ({ onCleanup }) => {
      onCleanup(disposeSession);
    },
    api: ({ editor: commandEditor }) => ({
      /** Accept the active pending AI suggestion and close the menu on commit. */
      accept: (): AIDraftActionResult => {
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.accept();

        if (result.status === 'applied') {
          disposeSession();
          store.set({
            anchorKey: null,
            changeId: null,
            draftNodes: [],
            error: null,
            mode: null,
            open: false,
            showChanges: false,
            sourceText: '',
            status: 'idle',
            turnCount: 0,
          });
        } else {
          syncFromSnapshot(session.getSnapshot());
        }

        return result;
      },
      /** Apply a detached AI draft into the document and close the menu on commit. */
      apply: (
        options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
      ): AIDraftActionResult => {
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.apply(options);

        if (result.status === 'applied') {
          disposeSession();
          store.set({
            anchorKey: null,
            changeId: null,
            draftNodes: [],
            error: null,
            mode: null,
            open: false,
            showChanges: false,
            sourceText: '',
            status: 'idle',
            turnCount: 0,
          });
        } else {
          syncFromSnapshot(session.getSnapshot());
        }

        return result;
      },
      /** Discard the active draft or pending suggestion without closing the menu. */
      discard: () => {
        discardActiveSession();
        store.set({
          changeId: null,
          draftNodes: [],
          error: null,
          status: 'idle',
        });
      },
      /** Locate a comment target range inside the active session's captured selection. */
      findCommentRange: (match: AIDraftCommentMatch): Range | null =>
        session ? session.findCommentRange(match) : null,
      /** Finalize the active stream and land either a reviewable draft or suggestion. */
      finish: (): AIDraftActionResult => {
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.finish();

        syncAfterFinalize(result);

        return result;
      },
      /** Close the inline AI menu, discard any unaccepted output, and reset store state. */
      hide: () => {
        discardActiveSession();
        store.set({
          anchorKey: null,
          changeId: null,
          draftNodes: [],
          error: null,
          mode: null,
          open: false,
          showChanges: false,
          sourceText: '',
          status: 'idle',
          turnCount: 0,
        });
      },
      /** Append a Markdown delta to the active streaming draft session. */
      push: (markdownDelta: string): AIDraftSnapshot | null =>
        session ? session.push(markdownDelta) : null,
      /** Apply one framed table cell replacement against the session allowlist. */
      pushTableCell: (record: AIDraftTableCellRecord): AIDraftActionResult =>
        session ? session.pushTableCell(record) : EMPTY_ACTION_RESULT,
      /** Reject the active pending AI suggestion and close the menu on commit. */
      reject: (): AIDraftActionResult => {
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.reject();

        if (result.status === 'applied') {
          disposeSession();
          store.set({
            anchorKey: null,
            changeId: null,
            draftNodes: [],
            error: null,
            mode: null,
            open: false,
            showChanges: false,
            sourceText: '',
            status: 'idle',
            turnCount: 0,
          });
        } else {
          syncFromSnapshot(session.getSnapshot());
        }

        return result;
      },
      /** Dispose the active session, discard unaccepted output, and reset all store state. */
      reset: () => {
        discardActiveSession();
        store.set({
          anchorKey: null,
          changeId: null,
          draftNodes: [],
          error: null,
          mode: null,
          open: false,
          showChanges: false,
          sourceText: '',
          status: 'idle',
          turnCount: 0,
        });
      },
      /** Replace the accumulated Markdown in the active streaming draft session. */
      set: (accumulatedMarkdown: string): AIDraftSnapshot | null =>
        session ? session.set(accumulatedMarkdown) : null,
      /** Record or clear an inline AI error and release `streaming` status if active. */
      setError: (message: string | null) => {
        const current = store.get();
        const hasRetainedOutput =
          current.changeId !== null || current.draftNodes.length > 0;
        const nextStatus: AIPluginStatus =
          current.status === 'streaming'
            ? hasRetainedOutput
              ? 'reviewing'
              : 'idle'
            : current.status;

        store.set({
          error: message,
          status: nextStatus,
        });
      },
      /** Switch inline AI preview between clean result and inline redline diff without mutating document state. */
      setShowChanges: (show: boolean) => {
        store.set({ showChanges: show });
      },
      /** Open the inline AI menu when the invoking editor view is writable. */
      show: (): boolean => {
        if (commandEditor.read.view.isReadOnly()) return false;

        const anchorKey = session
          ? session.getSnapshot().anchorKey
          : resolveAnchorKey(commandEditor);

        store.set({
          anchorKey,
          error: null,
          open: true,
        });

        return true;
      },
      /**
       * Start a fresh streaming draft session on the invoking editor view,
       * synchronously marking `status: 'streaming'` before the first chunk arrives.
       */
      start: (options: AIPluginStartOptions): AIDraftSnapshot => {
        const previousShowChanges = options.preserveShowChanges
          ? store.get('showChanges')
          : false;
        const nextTurnCount = options.preserveShowChanges
          ? store.get('turnCount') + 1
          : 1;

        discardActiveSession();

        const nextSession = createAIDraftSession(commandEditor, {
          ...options,
          authorId: options.authorId ?? store.get('authorId'),
        });
        const initialSnapshot = nextSession.getSnapshot();

        session = nextSession;
        unsubscribeSession = nextSession.subscribe(syncFromSnapshot);
        store.set({
          anchorKey: initialSnapshot.anchorKey,
          changeId: initialSnapshot.changeId,
          draftNodes: initialSnapshot.draftNodes,
          error: null,
          mode: options.mode,
          showChanges: previousShowChanges,
          sourceText: initialSnapshot.sourceText,
          status: 'streaming',
          turnCount: nextTurnCount,
        });

        return initialSnapshot;
      },
      /** Toggle inline AI preview between clean result and inline redline diff without mutating document state. */
      toggleShowChanges: (): boolean => {
        const next = !store.get('showChanges');

        store.set({ showChanges: next });

        return next;
      },
      /** Stop an in-flight stream and retain any completed draft or suggestion for review. */
      stop: (): AIDraftActionResult => {
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.stop();

        syncAfterFinalize(result);

        return result;
      },
      /** Commit the active detached AI draft as an `AuthoredPlugin` suggestion and close the menu. */
      suggest: (
        options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
      ): AIDraftActionResult => {
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.suggest(options);

        if (result.status === 'applied') {
          disposeSession();
          store.set({
            anchorKey: null,
            changeId: null,
            draftNodes: [],
            error: null,
            mode: null,
            open: false,
            showChanges: false,
            sourceText: '',
            status: 'idle',
            turnCount: 0,
          });
        } else {
          syncFromSnapshot(session.getSnapshot());
        }

        return result;
      },
    }),
  };
});

/** Type definition of `AIPlugin`. */
export type AIDefinition = DefinitionOf<typeof AIPlugin>;
