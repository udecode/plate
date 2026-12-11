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

/** Result returned by `AIPlugin.api.start`, binding streaming writes to the started session. */
export type AIPluginStartResult =
  | Readonly<{
      sessionId: number;
      snapshot: AIDraftSnapshot;
      status: 'started';
    }>
  | Readonly<{
      refusal?: unknown;
      status: 'refused';
    }>;

const APPLIED_ACTION_RESULT: AIDraftActionResult = Object.freeze({
  status: 'applied',
});

const EMPTY_ACTION_RESULT: AIDraftActionResult = Object.freeze({
  status: 'empty',
});

const READ_ONLY_REFUSAL = Object.freeze({ reason: 'read-only' });

const READ_ONLY_ACTION_RESULT: AIDraftActionResult = Object.freeze({
  refusal: READ_ONLY_REFUSAL,
  status: 'refused',
});

const READ_ONLY_START_RESULT: AIPluginStartResult = Object.freeze({
  refusal: READ_ONLY_REFUSAL,
  status: 'refused',
});

const CLOSED_STORE_STATE: Omit<AIPluginState, 'authorId'> = {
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
};

const initialState: AIPluginState = {
  ...CLOSED_STORE_STATE,
  authorId: 'ai',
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
  let activeSessionId = 0;
  let nextSessionId = 0;
  let session: AIDraftSession | null = null;
  let sessionEditor: Editor | null = null;
  let unsubscribeSession: (() => void) | null = null;

  const disposeSession = () => {
    unsubscribeSession?.();
    unsubscribeSession = null;
    session?.dispose();
    session = null;
    sessionEditor = null;
    activeSessionId = 0;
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

  const matchesSession = (sessionId?: number): boolean =>
    session !== null &&
    (sessionId === undefined || sessionId === activeSessionId);

  const isForeignReadOnlyView = (commandEditor: Editor): boolean =>
    commandEditor.read.view.isReadOnly() &&
    session !== null &&
    sessionEditor !== commandEditor;

  const discardActiveSession = (): AIDraftActionResult => {
    if (!session) return EMPTY_ACTION_RESULT;

    if (session.getSnapshot().changeId !== null) {
      const rejectResult = session.reject();

      if (session.getSnapshot().changeId !== null) {
        syncFromSnapshot(session.getSnapshot());

        return rejectResult.status === 'refused'
          ? rejectResult
          : Object.freeze({
              refusal:
                rejectResult.status === 'applied'
                  ? undefined
                  : rejectResult.refusal,
              status: 'refused',
            });
      }
    }

    session.discard();
    disposeSession();

    return APPLIED_ACTION_RESULT;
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
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.accept();

        if (result.status === 'applied') {
          disposeSession();
          store.set(CLOSED_STORE_STATE);
        } else {
          syncFromSnapshot(session.getSnapshot());
        }

        return result;
      },
      /** Apply a detached AI draft into the document and close the menu on commit. */
      apply: (
        options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
      ): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.apply(options);

        if (result.status === 'applied') {
          disposeSession();
          store.set(CLOSED_STORE_STATE);
        } else {
          syncFromSnapshot(session.getSnapshot());
        }

        return result;
      },
      /** Discard the active draft or pending suggestion without closing the menu. */
      discard: (): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }

        const result = discardActiveSession();

        if (result.status === 'refused') return result;

        store.set({
          changeId: null,
          draftNodes: [],
          error: null,
          status: 'idle',
        });

        return result;
      },
      /** Locate a comment target range inside the active session's captured selection. */
      findCommentRange: (match: AIDraftCommentMatch): Range | null =>
        session ? session.findCommentRange(match) : null,
      /** Finalize the active stream and land either a reviewable draft or suggestion. */
      finish: (sessionId?: number): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!matchesSession(sessionId) || !session) return EMPTY_ACTION_RESULT;

        const result = session.finish();

        syncAfterFinalize(result);

        return result;
      },
      /**
       * Close the inline AI menu and discard unaccepted output when writable
       * and permitted. If the invoking view is a foreign read-only view, keep
       * the writable session untouched; if a guard refuses rejecting a pending
       * suggestion or the session's own editor became read-only, close the UI
       * while keeping the tracked suggestion session intact.
       */
      hide: (): AIDraftActionResult => {
        if (isForeignReadOnlyView(commandEditor)) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (commandEditor.read.view.isReadOnly()) {
          if (session && session.getSnapshot().changeId !== null) {
            store.set({ open: false });
          } else {
            session?.discard();
            disposeSession();
            store.set(CLOSED_STORE_STATE);
          }

          return READ_ONLY_ACTION_RESULT;
        }

        const result = discardActiveSession();

        if (result.status === 'refused') {
          store.set({ open: false });

          return result;
        }

        store.set(CLOSED_STORE_STATE);

        return result;
      },
      /** Append a Markdown delta to the active streaming draft session. */
      push: (
        markdownDelta: string,
        sessionId?: number
      ): AIDraftSnapshot | null => {
        if (commandEditor.read.view.isReadOnly()) return null;
        if (!matchesSession(sessionId) || !session) return null;

        return session.push(markdownDelta);
      },
      /** Apply one framed table cell replacement against the session allowlist. */
      pushTableCell: (
        record: AIDraftTableCellRecord,
        sessionId?: number
      ): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!matchesSession(sessionId) || !session) return EMPTY_ACTION_RESULT;

        return session.pushTableCell(record);
      },
      /** Reject the active pending AI suggestion and close the menu on commit. */
      reject: (): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.reject();

        if (result.status === 'applied') {
          disposeSession();
          store.set(CLOSED_STORE_STATE);
        } else {
          syncFromSnapshot(session.getSnapshot());
        }

        return result;
      },
      /**
       * Dispose the active session, discard unaccepted output when writable and
       * permitted, and reset store UI state. Never mutates a document from a
       * read-only view or closes another writable view's active session.
       */
      reset: (): AIDraftActionResult => {
        if (isForeignReadOnlyView(commandEditor)) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (commandEditor.read.view.isReadOnly()) {
          if (session && session.getSnapshot().changeId === null) {
            session.discard();
          }
          disposeSession();
          store.set(CLOSED_STORE_STATE);

          return READ_ONLY_ACTION_RESULT;
        }

        const result = discardActiveSession();

        if (result.status === 'refused') {
          store.set({ open: false });

          return result;
        }

        store.set(CLOSED_STORE_STATE);

        return result;
      },
      /** Replace the accumulated Markdown in the active streaming draft session. */
      set: (
        accumulatedMarkdown: string,
        sessionId?: number
      ): AIDraftSnapshot | null => {
        if (commandEditor.read.view.isReadOnly()) return null;
        if (!matchesSession(sessionId) || !session) return null;

        return session.set(accumulatedMarkdown);
      },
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
       * Refuses without touching the existing session when read-only or when a
       * transaction guard refuses discarding a pending suggestion.
       */
      start: (options: AIPluginStartOptions): AIPluginStartResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_START_RESULT;
        }

        const previousShowChanges = options.preserveShowChanges
          ? store.get('showChanges')
          : false;
        const nextTurnCount = options.preserveShowChanges
          ? store.get('turnCount') + 1
          : 1;

        const discardResult = discardActiveSession();

        if (discardResult.status === 'refused') {
          return Object.freeze({
            refusal: discardResult.refusal,
            status: 'refused',
          });
        }

        const nextSession = createAIDraftSession(commandEditor, {
          ...options,
          authorId: options.authorId ?? store.get('authorId'),
        });
        const initialSnapshot = nextSession.getSnapshot();

        nextSessionId += 1;
        activeSessionId = nextSessionId;
        session = nextSession;
        sessionEditor = commandEditor;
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

        return Object.freeze({
          sessionId: activeSessionId,
          snapshot: initialSnapshot,
          status: 'started',
        });
      },
      /** Toggle inline AI preview between clean result and inline redline diff without mutating document state. */
      toggleShowChanges: (): boolean => {
        const next = !store.get('showChanges');

        store.set({ showChanges: next });

        return next;
      },
      /** Stop an in-flight stream and retain any completed draft or suggestion for review. */
      stop: (sessionId?: number): AIDraftActionResult => {
        if (!matchesSession(sessionId) || !session) return EMPTY_ACTION_RESULT;

        if (commandEditor.read.view.isReadOnly()) {
          if (sessionEditor !== commandEditor) {
            return READ_ONLY_ACTION_RESULT;
          }

          syncAfterFinalize(READ_ONLY_ACTION_RESULT);

          return READ_ONLY_ACTION_RESULT;
        }

        const result = session.stop();

        syncAfterFinalize(result);

        return result;
      },
      /** Commit the active detached AI draft as an `AuthoredPlugin` suggestion and close the menu. */
      suggest: (
        options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
      ): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!session) return EMPTY_ACTION_RESULT;

        const result = session.suggest(options);

        if (result.status === 'applied') {
          disposeSession();
          store.set(CLOSED_STORE_STATE);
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
