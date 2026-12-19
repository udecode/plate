'use client';

import {
  type Editor,
  type ElementNode,
  type NodeKey,
  type PluginHandle,
  type Range,
  RangeApi,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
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
} from '../../../features/ai/aiDraftSession';
import { definePlugin } from '../../react';

const TABLE_PLUGIN_HANDLE = {
  key: 'table',
} as unknown as PluginHandle<
  'table',
  Record<string, unknown>,
  ElementNode,
  Record<string, never>,
  Readonly<{
    selection: () =>
      | Readonly<{
          cells?: ReadonlyArray<readonly [ElementNode, ...unknown[]]>;
        }>
      | null
      | undefined;
  }>
>;

type Value = readonly ElementNode[];

export type {
  AIDraftActionResult,
  AIDraftCommentMatch,
  AIDraftSnapshot,
  AIDraftTableCellRecord,
} from '../../../features/ai/aiDraftSession';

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

  const table = targetEditor.plugin(TABLE_PLUGIN_HANDLE);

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

interface AIPluginRuntime {
  activeSessionId: number;
  nextSessionId: number;
  rootStore: {
    readonly get: {
      (): AIPluginState;
      <K extends keyof AIPluginState>(key: K): AIPluginState[K];
    };
    readonly set: (patch: Partial<AIPluginState>) => void;
  } | null;
  session: AIDraftSession | null;
  sessionEditor: Editor | null;
  unsubscribeSession: (() => void) | null;
}

const AI_PLUGIN_RUNTIMES = new WeakMap<Editor, AIPluginRuntime>();

const getRootOwnerEditor = (editor: Editor): Editor => {
  let cur = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
};

const getAIPluginRuntime = (editor: Editor): AIPluginRuntime => {
  const owner = getRootOwnerEditor(editor);
  let rt = AI_PLUGIN_RUNTIMES.get(owner);
  if (!rt) {
    rt = {
      activeSessionId: 0,
      nextSessionId: 0,
      rootStore: null,
      session: null,
      sessionEditor: null,
      unsubscribeSession: null,
    };
    AI_PLUGIN_RUNTIMES.set(owner, rt);
  }
  return rt;
};

/**
 * React plugin holding the inline AI menu and streaming draft session store.
 * Manages draft parsing, detached previews, minimal-diff suggestions, and
 * comment range resolution.
 */
export const AIPlugin = definePlugin({
  activate: ({
    editor,
    onCleanup,
  }: {
    readonly editor: Editor;
    readonly onCleanup?: (fn: () => void) => void;
  }) => {
    const owner = getRootOwnerEditor(editor);
    const rt = getAIPluginRuntime(owner);
    if (editor === owner) {
      rt.rootStore = editor.plugin(AIPlugin).store;
    }
    const dispose = () => {
      if (editor !== owner) return;
      rt.unsubscribeSession?.();
      rt.unsubscribeSession = null;
      rt.session?.dispose();
      rt.session = null;
      rt.sessionEditor = null;
      rt.activeSessionId = 0;
    };
    if (typeof onCleanup === 'function') {
      onCleanup(dispose);
    }
    return dispose;
  },
  api: ({ editor: commandEditor, state }) => {
    const owner = getRootOwnerEditor(commandEditor);
    const rt = getAIPluginRuntime(owner);
    const localStore = state as unknown as NonNullable<
      AIPluginRuntime['rootStore']
    >;
    if (commandEditor === owner) {
      rt.rootStore = localStore;
    }
    const getStore = () => rt.rootStore ?? localStore;
    const setStore = (patch: Partial<AIPluginState>) => {
      const root = rt.rootStore;
      if (root) {
        root.set(patch);
      }
      if (localStore !== root) {
        localStore.set(patch);
      }
    };
    const store = {
      get: ((key?: keyof AIPluginState) =>
        key === undefined
          ? getStore().get()
          : getStore().get(key)) as NonNullable<
        AIPluginRuntime['rootStore']
      >['get'],
      set: setStore,
    };

    const disposeSession = () => {
      rt.unsubscribeSession?.();
      rt.unsubscribeSession = null;
      rt.session?.dispose();
      rt.session = null;
      rt.sessionEditor = null;
      rt.activeSessionId = 0;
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
      rt.session !== null &&
      (sessionId === undefined || sessionId === rt.activeSessionId);

    const isForeignReadOnlyView = (ed: Editor): boolean =>
      ed.read.view.isReadOnly() &&
      rt.session !== null &&
      rt.sessionEditor !== ed;

    const discardActiveSession = (): AIDraftActionResult => {
      if (!rt.session) return EMPTY_ACTION_RESULT;

      if (rt.session.getSnapshot().changeId !== null) {
        const rejectResult = rt.session.reject();

        if (rt.session.getSnapshot().changeId !== null) {
          syncFromSnapshot(rt.session.getSnapshot());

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

      rt.session.discard();
      disposeSession();

      return APPLIED_ACTION_RESULT;
    };

    const syncAfterFinalize = (result: AIDraftActionResult) => {
      if (!rt.session) return;

      const snap = rt.session.getSnapshot();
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
      /** Accept the active pending AI suggestion and close the menu on commit. */
      accept: (): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!rt.session) return EMPTY_ACTION_RESULT;

        const result = rt.session.accept();

        if (result.status === 'applied') {
          disposeSession();
          store.set(CLOSED_STORE_STATE);
        } else {
          syncFromSnapshot(rt.session.getSnapshot());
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
        if (!rt.session) return EMPTY_ACTION_RESULT;

        const result = rt.session.apply(options);

        if (result.status === 'applied') {
          disposeSession();
          store.set(CLOSED_STORE_STATE);
        } else {
          syncFromSnapshot(rt.session.getSnapshot());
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
        rt.session ? rt.session.findCommentRange(match) : null,
      /** Finalize the active stream and land either a reviewable draft or suggestion. */
      finish: (sessionId?: number): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!matchesSession(sessionId) || !rt.session) {
          return EMPTY_ACTION_RESULT;
        }

        const result = rt.session.finish();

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
          if (rt.session && rt.session.getSnapshot().changeId !== null) {
            store.set({ open: false });
          } else {
            rt.session?.discard();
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
        if (!matchesSession(sessionId) || !rt.session) return null;

        return rt.session.push(markdownDelta);
      },
      /** Apply one framed table cell replacement against the session allowlist. */
      pushTableCell: (
        record: AIDraftTableCellRecord,
        sessionId?: number
      ): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!matchesSession(sessionId) || !rt.session) {
          return EMPTY_ACTION_RESULT;
        }

        return rt.session.pushTableCell(record);
      },
      /** Reject the active pending AI suggestion and close the menu on commit. */
      reject: (): AIDraftActionResult => {
        if (commandEditor.read.view.isReadOnly()) {
          return READ_ONLY_ACTION_RESULT;
        }
        if (!rt.session) return EMPTY_ACTION_RESULT;

        const result = rt.session.reject();

        if (result.status === 'applied') {
          disposeSession();
          store.set(CLOSED_STORE_STATE);
        } else {
          syncFromSnapshot(rt.session.getSnapshot());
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
          if (rt.session && rt.session.getSnapshot().changeId === null) {
            rt.session.discard();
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
        if (!matchesSession(sessionId) || !rt.session) return null;

        return rt.session.set(accumulatedMarkdown);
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
      show: (
        options?: Readonly<{
          anchorKey?: NodeKey | null;
          mode?: AIDraftMode | null;
        }>
      ): boolean => {
        if (commandEditor.read.view.isReadOnly()) return false;

        const anchorKey =
          options?.anchorKey ??
          (rt.session
            ? rt.session.getSnapshot().anchorKey
            : resolveAnchorKey(commandEditor));

        store.set({
          anchorKey,
          ...(options?.mode !== undefined ? { mode: options.mode } : {}),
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

        rt.nextSessionId += 1;
        rt.activeSessionId = rt.nextSessionId;
        rt.session = nextSession;
        rt.sessionEditor = commandEditor;
        rt.unsubscribeSession = nextSession.subscribe(syncFromSnapshot);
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
          sessionId: rt.activeSessionId,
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
        if (!matchesSession(sessionId) || !rt.session) {
          return EMPTY_ACTION_RESULT;
        }

        if (commandEditor.read.view.isReadOnly()) {
          if (rt.sessionEditor !== commandEditor) {
            return READ_ONLY_ACTION_RESULT;
          }

          syncAfterFinalize(READ_ONLY_ACTION_RESULT);

          return READ_ONLY_ACTION_RESULT;
        }

        const result = rt.session.stop();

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
        if (!rt.session) return EMPTY_ACTION_RESULT;

        const result = rt.session.suggest(options);

        if (result.status === 'applied') {
          disposeSession();
          store.set(CLOSED_STORE_STATE);
        } else {
          syncFromSnapshot(rt.session.getSnapshot());
        }

        return result;
      },
    };
  },
  initialState,
  key: 'ai',
});

/** Type definition of `AIPlugin`. */
export type AIDefinition = typeof AIPlugin;
