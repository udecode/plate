'use client';

import {
  createStateStore,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  type Range,
  type StateStore,
  rangeEdges,
  nodeGet,
  nodesBlock,
  selectionGet,
  selectionNodeEntries,
  valueGet,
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
import { serializeMarkdown } from '../../../features/ai/copilotRuntime.internal';
import { definePlugin } from '../../react';

type Value = readonly ElementNode[];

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
type AIPluginStartOptions = Omit<AIDraftSessionOptions, 'authorId'> &
  Readonly<{
    authorId?: string;
    /** Keep the active `showChanges` toggle and increment `turnCount` for a follow-up turn. */
    preserveShowChanges?: boolean;
  }>;

/** Result returned by `AIPlugin.api.start`, binding streaming writes to the started session. */
type AIPluginStartResult =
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
  const selectedNodes = selectionNodeEntries(targetEditor);
  const lastSelected = selectedNodes.at(-1);

  if (lastSelected) {
    return targetEditor.key(lastSelected[0]) ?? null;
  }

  const selection = selectionGet(targetEditor);

  if (selection?.kind === 'grid') {
    const root = selection.root ?? undefined;
    const paths: readonly Path[] | undefined =
      'paths' in selection &&
      Array.isArray((selection as { readonly paths?: unknown }).paths)
        ? (selection as { readonly paths: readonly Path[] }).paths
        : undefined;
    const lastCellPath =
      paths && paths.length > 0
        ? paths.at(-1)
        : [
            ...selection.tablePath,
            Math.max(selection.anchorCell[0], selection.focusCell[0]),
            Math.max(selection.anchorCell[1], selection.focusCell[1]),
          ];
    const lastCell = lastCellPath
      ? nodeGet(targetEditor, lastCellPath, root)
      : null;
    if (lastCell && isElementNode(lastCell)) {
      return targetEditor.key(lastCell) ?? null;
    }
  }

  if (selection) {
    const [, end] = rangeEdges(selection);
    const endBlock = nodesBlock(targetEditor, { at: end });

    if (endBlock) {
      return targetEditor.key(endBlock[0]) ?? null;
    }
  }

  const block = nodesBlock(targetEditor);

  return block ? (targetEditor.key(block[0]) ?? null) : null;
};

type AIStoreLike = {
  readonly get: {
    (): AIPluginState;
    <K extends keyof AIPluginState>(key: K): AIPluginState[K];
  };
  readonly set: (patch: Partial<AIPluginState>) => void;
};

interface AIPluginRuntime {
  activeSessionId: number;
  nextSessionId: number;
  rootStore: AIStoreLike | null;
  session: AIDraftSession | null;
  sessionEditor: Editor | null;
  unsubscribeSession: (() => void) | null;
}

const AI_PLUGIN_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, AIPluginRuntime>();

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

const ensureAIRootStore = (editor: Editor): AIStoreLike => {
  const rt = getAIPluginRuntime(editor);
  if (!rt.rootStore) {
    const opts = editor.kit.pluginsByKey.get('ai')?.options as
      | { readonly initialState?: Partial<AIPluginState> }
      | undefined;
    rt.rootStore = createStateStore<AIPluginState>({
      ...initialState,
      ...opts?.initialState,
    }) as unknown as AIStoreLike;
  }
  return rt.rootStore;
};

const bindAIRootStore = (editor: Editor, state: AIStoreLike): void => {
  const owner = getRootOwnerEditor(editor);
  const rt = getAIPluginRuntime(owner);
  if (editor !== owner) return;
  if (rt.rootStore && rt.rootStore !== state) {
    state.set(rt.rootStore.get());
  }
  rt.rootStore = state;
};

/** Reads the current reactive state snapshot for `AIPlugin` on `editor`. */
export function getAIPluginState(editor: Editor): AIPluginState {
  return ensureAIRootStore(editor).get();
}

function createAIPluginOperations(
  commandEditor: Editor,
  localStore?: AIStoreLike
) {
  const owner = getRootOwnerEditor(commandEditor);
  const rt = getAIPluginRuntime(owner);
  if (localStore && commandEditor === owner) {
    bindAIRootStore(commandEditor, localStore);
  }
  const getStore = (): AIStoreLike =>
    rt.rootStore ?? localStore ?? ensureAIRootStore(commandEditor);
  const setStore = (patch: Partial<AIPluginState>) => {
    const root = rt.rootStore ?? ensureAIRootStore(commandEditor);
    root.set(patch);
    if (localStore && localStore !== root) {
      localStore.set(patch);
    }
  };
  const store: AIStoreLike = {
    get: ((key?: keyof AIPluginState) =>
      key === undefined
        ? getStore().get()
        : getStore().get(key)) as AIStoreLike['get'],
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
    ed.state.readOnly && rt.session !== null && rt.sessionEditor !== ed;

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
    accept: (): AIDraftActionResult => {
      if (commandEditor.state.readOnly) {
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
    apply: (
      options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
    ): AIDraftActionResult => {
      if (commandEditor.state.readOnly) {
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
    discard: (): AIDraftActionResult => {
      if (commandEditor.state.readOnly) {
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
    exportContextMarkdown: (): string => {
      const result = serializeMarkdown(valueGet(commandEditor), {
        lossPolicy: 'allow',
        projection: 'proposed',
      });
      return result.ok ? result.data : '';
    },
    findCommentRange: (match: AIDraftCommentMatch): Range | null =>
      rt.session ? rt.session.findCommentRange(match) : null,
    finish: (sessionId?: number): AIDraftActionResult => {
      if (commandEditor.state.readOnly) {
        return READ_ONLY_ACTION_RESULT;
      }
      if (!matchesSession(sessionId) || !rt.session) {
        return EMPTY_ACTION_RESULT;
      }

      const result = rt.session.finish();

      syncAfterFinalize(result);

      return result;
    },
    hide: (): AIDraftActionResult => {
      if (isForeignReadOnlyView(commandEditor)) {
        return READ_ONLY_ACTION_RESULT;
      }
      if (commandEditor.state.readOnly) {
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
    push: (
      markdownDelta: string,
      sessionId?: number
    ): AIDraftSnapshot | null => {
      if (commandEditor.state.readOnly) return null;
      if (!matchesSession(sessionId) || !rt.session) return null;

      return rt.session.push(markdownDelta);
    },
    pushTableCell: (
      record: AIDraftTableCellRecord,
      sessionId?: number
    ): AIDraftActionResult => {
      if (commandEditor.state.readOnly) {
        return READ_ONLY_ACTION_RESULT;
      }
      if (!matchesSession(sessionId) || !rt.session) {
        return EMPTY_ACTION_RESULT;
      }

      return rt.session.pushTableCell(record);
    },
    reject: (): AIDraftActionResult => {
      if (commandEditor.state.readOnly) {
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
    reset: (): AIDraftActionResult => {
      if (isForeignReadOnlyView(commandEditor)) {
        return READ_ONLY_ACTION_RESULT;
      }
      if (commandEditor.state.readOnly) {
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
    set: (
      accumulatedMarkdown: string,
      sessionId?: number
    ): AIDraftSnapshot | null => {
      if (commandEditor.state.readOnly) return null;
      if (!matchesSession(sessionId) || !rt.session) return null;

      return rt.session.set(accumulatedMarkdown);
    },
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
    setShowChanges: (show: boolean) => {
      store.set({ showChanges: show });
    },
    show: (
      options?: Readonly<{
        anchorKey?: NodeKey | null;
        mode?: AIDraftMode | null;
      }>
    ): boolean => {
      if (commandEditor.state.readOnly) return false;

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
    start: (options: AIPluginStartOptions): AIPluginStartResult => {
      if (commandEditor.state.readOnly) {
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
    stop: (sessionId?: number): AIDraftActionResult => {
      if (!matchesSession(sessionId) || !rt.session) {
        return EMPTY_ACTION_RESULT;
      }

      if (commandEditor.state.readOnly) {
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
    suggest: (
      options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
    ): AIDraftActionResult => {
      if (commandEditor.state.readOnly) {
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
    toggleShowChanges: (): boolean => {
      const next = !store.get('showChanges');

      store.set({ showChanges: next });

      return next;
    },
  };
}

/** Accepts the active pending AI suggestion and closes the menu on `editor`. */
export const aiAccept = (editor: Editor): AIDraftActionResult =>
  createAIPluginOperations(editor).accept();

/** Applies a detached AI draft into `editor` and closes the menu on commit. */
export const aiApply = (
  editor: Editor,
  options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
): AIDraftActionResult => createAIPluginOperations(editor).apply(options);

/** Discards the active AI draft or pending suggestion without closing the menu on `editor`. */
export const aiDiscard = (editor: Editor): AIDraftActionResult =>
  createAIPluginOperations(editor).discard();

/** Exports `editor`'s proposed document projection as Markdown context for AI prompts. */
export const aiExportContextMarkdown = (editor: Editor): string =>
  createAIPluginOperations(editor).exportContextMarkdown();

/** Locates a comment target range inside the active AI session's captured selection on `editor`. */
export const aiFindCommentRange = (
  editor: Editor,
  match: AIDraftCommentMatch
): Range | null => createAIPluginOperations(editor).findCommentRange(match);

/** Finalizes the active AI stream and lands a reviewable draft or suggestion on `editor`. */
export const aiFinish = (
  editor: Editor,
  sessionId?: number
): AIDraftActionResult => createAIPluginOperations(editor).finish(sessionId);

/** Closes the inline AI menu and discards unaccepted output when permitted on `editor`. */
export const aiHide = (editor: Editor): AIDraftActionResult =>
  createAIPluginOperations(editor).hide();

/** Appends a Markdown delta to the active streaming AI draft session on `editor`. */
export const aiPush = (
  editor: Editor,
  markdownDelta: string,
  sessionId?: number
): AIDraftSnapshot | null =>
  createAIPluginOperations(editor).push(markdownDelta, sessionId);

/** Applies one framed table cell replacement against the active AI session allowlist on `editor`. */
export const aiPushTableCell = (
  editor: Editor,
  record: AIDraftTableCellRecord,
  sessionId?: number
): AIDraftActionResult =>
  createAIPluginOperations(editor).pushTableCell(record, sessionId);

/** Rejects the active pending AI suggestion and closes the menu on `editor`. */
export const aiReject = (editor: Editor): AIDraftActionResult =>
  createAIPluginOperations(editor).reject();

/** Disposes the active AI session, discards unaccepted output, and resets UI state on `editor`. */
export const aiReset = (editor: Editor): AIDraftActionResult =>
  createAIPluginOperations(editor).reset();

/** Replaces the accumulated Markdown in the active streaming AI draft session on `editor`. */
export const aiSet = (
  editor: Editor,
  accumulatedMarkdown: string,
  sessionId?: number
): AIDraftSnapshot | null =>
  createAIPluginOperations(editor).set(accumulatedMarkdown, sessionId);

/** Records or clears an inline AI error message on `editor`. */
export const aiSetError = (editor: Editor, message: string | null): void => {
  createAIPluginOperations(editor).setError(message);
};

/** Switches inline AI preview between clean result and inline redline diff on `editor`. */
export const aiSetShowChanges = (editor: Editor, show: boolean): void => {
  createAIPluginOperations(editor).setShowChanges(show);
};

/** Opens the inline AI menu when the invoking editor view is writable on `editor`. */
export const aiShow = (
  editor: Editor,
  options?: Readonly<{
    anchorKey?: NodeKey | null;
    mode?: AIDraftMode | null;
  }>
): boolean => createAIPluginOperations(editor).show(options);

/** Starts a fresh streaming AI draft session on `editor`. */
export const aiStart = (
  editor: Editor,
  options: AIPluginStartOptions
): AIPluginStartResult => createAIPluginOperations(editor).start(options);

/** Stops an in-flight AI stream and retains any completed draft or suggestion on `editor`. */
export const aiStop = (
  editor: Editor,
  sessionId?: number
): AIDraftActionResult => createAIPluginOperations(editor).stop(sessionId);

/** Commits the active detached AI draft as an authored suggestion and closes the menu on `editor`. */
export const aiSuggest = (
  editor: Editor,
  options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
): AIDraftActionResult => createAIPluginOperations(editor).suggest(options);

/** Toggles inline AI preview between clean result and inline redline diff on `editor`. */
export const aiToggleShowChanges = (editor: Editor): boolean =>
  createAIPluginOperations(editor).toggleShowChanges();

/**
 * React plugin holding the inline AI menu and streaming draft session store.
 * Manages draft parsing, detached previews, minimal-diff suggestions, and
 * comment range resolution.
 */
export const AIPlugin = definePlugin({
  activate: ({
    editor,
    onCleanup,
    state,
  }: {
    readonly editor: Editor;
    readonly onCleanup?: (fn: () => void) => void;
    readonly state?: StateStore<AIPluginState>;
  }) => {
    const owner = getRootOwnerEditor(editor);
    const rt = getAIPluginRuntime(owner);
    if (editor === owner && state) {
      bindAIRootStore(editor, state);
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
  api: ({ editor: commandEditor, state }) =>
    createAIPluginOperations(commandEditor, state as unknown as AIStoreLike),
  initialState,
  key: 'ai',
});

/** Type definition of `AIPlugin`. */
export type AIDefinition = typeof AIPlugin;
