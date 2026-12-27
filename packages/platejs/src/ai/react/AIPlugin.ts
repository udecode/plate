'use client';

import {
  definePlugin,
  type Editor,
  type ElementNode,
  getPluginStore,
  isElementNode,
  lifecycleFacet,
  type NodeKey,
  type Path,
  pluginStoreFacet,
  provide,
  type Range,
  rangeEdges,
  nodeGet,
  nodesBlock,
  selectionGet,
  selectionNodeEntries,
} from '../../core';
import { getRootOwner } from '../plugin/aiDraftRuntime.internal';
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
} from '../plugin/aiDraftSession';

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

/** Options passed when starting a new AI draft session through `aiStart`. */
export type AIPluginStartOptions = Omit<AIDraftSessionOptions, 'authorId'> &
  Readonly<{
    authorId?: string;
    /** Keep the active `showChanges` toggle and increment `turnCount` for a follow-up turn. */
    preserveShowChanges?: boolean;
  }>;

/** Result returned when starting an AI draft session, either started or refused. */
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

type AIStore = ReturnType<typeof getPluginStore<AIPluginState>>;

interface AIPluginRuntime {
  activeSessionId: number;
  erroredSessionId: number | null;
  nextSessionId: number;
  rootStore: AIStore | null;
  owner: Editor;
  session: AIDraftSession | null;
  sessionEditor: Editor | null;
  unsubscribeSession: (() => void) | null;
}

const AI_PLUGIN_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, AIPluginRuntime>();

/** Returns the root owner editor for `editor` by climbing view parent links. */
export const getAIOwnerEditor = (editor: Editor): Editor =>
  getRootOwner(editor);

const getAIPluginRuntime = (editor: Editor): AIPluginRuntime => {
  const owner = getRootOwner(editor);
  let rt = AI_PLUGIN_RUNTIMES.get(owner);
  if (!rt) {
    rt = {
      activeSessionId: 0,
      erroredSessionId: null,
      nextSessionId: 0,
      owner,
      rootStore: null,
      session: null,
      sessionEditor: null,
      unsubscribeSession: null,
    };
    AI_PLUGIN_RUNTIMES.set(owner, rt);
  }
  return rt;
};

const rootStore = (rt: AIPluginRuntime): AIStore =>
  (rt.rootStore ??= getPluginStore<AIPluginState>(rt.owner, 'ai'));

/** Reads the current reactive state snapshot for `AIPlugin` on `editor`. */
export function getAIPluginState(editor: Editor): AIPluginState {
  return rootStore(getAIPluginRuntime(editor)).get();
}

const disposeSession = (rt: AIPluginRuntime) => {
  rt.unsubscribeSession?.();
  rt.unsubscribeSession = null;
  rt.session?.dispose();
  rt.session = null;
  rt.sessionEditor = null;
  rt.activeSessionId = 0;
  rt.erroredSessionId = null;
};

const syncFromSnapshot = (rt: AIPluginRuntime, snapshot: AIDraftSnapshot) => {
  rootStore(rt).set({
    anchorKey: snapshot.anchorKey,
    changeId: snapshot.changeId,
    draftNodes: snapshot.draftNodes,
    error: snapshot.error,
    mode: snapshot.mode,
    sourceText: snapshot.sourceText,
    status: snapshot.status,
  });
};

function activeStream(rt: AIPluginRuntime, sessionId?: number) {
  if (
    rt.activeSessionId === rt.erroredSessionId ||
    (sessionId !== undefined && sessionId !== rt.activeSessionId)
  ) {
    return null;
  }
  return rt.session;
}

const discardActiveSession = (rt: AIPluginRuntime): AIDraftActionResult => {
  if (!rt.session) return EMPTY_ACTION_RESULT;

  if (rt.session.getSnapshot().changeId !== null) {
    const rejectResult = rt.session.reject();

    if (rt.session.getSnapshot().changeId !== null) {
      syncFromSnapshot(rt, rt.session.getSnapshot());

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
  disposeSession(rt);

  return APPLIED_ACTION_RESULT;
};

const syncAfterFinalize = (
  rt: AIPluginRuntime,
  result: AIDraftActionResult
) => {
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

  rootStore(rt).set({
    anchorKey: snap.anchorKey,
    changeId: snap.changeId,
    draftNodes: nextDraftNodes,
    mode: snap.mode,
    sourceText: snap.sourceText,
    status: nextStatus,
  });
};

function reviewDraft(
  editor: Editor,
  action: (session: AIDraftSession) => AIDraftActionResult
): AIDraftActionResult {
  if (editor.state.readOnly) return READ_ONLY_ACTION_RESULT;
  const rt = getAIPluginRuntime(editor);
  if (!rt.session) return EMPTY_ACTION_RESULT;
  const result = action(rt.session);
  if (result.status === 'applied') {
    disposeSession(rt);
    rootStore(rt).set(CLOSED_STORE_STATE);
  } else {
    syncFromSnapshot(rt, rt.session.getSnapshot());
  }
  return result;
}

function closeDraft(editor: Editor, reset: boolean): AIDraftActionResult {
  const rt = getAIPluginRuntime(editor);
  if (editor.state.readOnly) {
    if (rt.session && rt.sessionEditor !== editor) {
      return READ_ONLY_ACTION_RESULT;
    }
    if (rt.session && rt.session.getSnapshot().changeId !== null) {
      if (!reset) {
        rootStore(rt).set({ open: false });
        return READ_ONLY_ACTION_RESULT;
      }
    } else {
      rt.session?.discard();
    }
    disposeSession(rt);
    rootStore(rt).set(CLOSED_STORE_STATE);
    return READ_ONLY_ACTION_RESULT;
  }
  const result = discardActiveSession(rt);
  rootStore(rt).set(
    result.status === 'refused' ? { open: false } : CLOSED_STORE_STATE
  );
  return result;
}

/** Accepts the active pending AI suggestion and closes the menu on `editor`. */
export const aiAccept = (editor: Editor): AIDraftActionResult =>
  reviewDraft(editor, (session) => session.accept());

/** Applies a detached AI draft into `editor` and closes the menu on commit. */
export const aiApply = (
  editor: Editor,
  options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
): AIDraftActionResult =>
  reviewDraft(editor, (session) => session.apply(options));

/** Discards the active AI draft or pending suggestion without closing the menu on `editor`. */
export const aiDiscard = (editor: Editor): AIDraftActionResult => {
  const rt = getAIPluginRuntime(editor);

  if (editor.state.readOnly) {
    return READ_ONLY_ACTION_RESULT;
  }

  const result = discardActiveSession(rt);

  if (result.status === 'refused') return result;

  rootStore(rt).set({
    changeId: null,
    draftNodes: [],
    error: null,
    status: 'idle',
  });

  return result;
};

/** Locates a comment target range inside the active AI session's captured selection on `editor`. */
export const aiFindCommentRange = (
  editor: Editor,
  match: AIDraftCommentMatch
): Range | null =>
  getAIPluginRuntime(editor).session?.findCommentRange(match) ?? null;

/** Finalizes the active AI stream and lands a reviewable draft or suggestion on `editor`. */
export const aiFinish = (
  editor: Editor,
  sessionId?: number
): AIDraftActionResult => {
  if (editor.state.readOnly) return READ_ONLY_ACTION_RESULT;
  const rt = getAIPluginRuntime(editor);
  const session = activeStream(rt, sessionId);
  if (!session) return EMPTY_ACTION_RESULT;
  const result = session.finish();
  syncAfterFinalize(rt, result);
  return result;
};

/** Closes the inline AI menu and discards unaccepted output when permitted on `editor`. */
export const aiHide = (editor: Editor): AIDraftActionResult =>
  closeDraft(editor, false);

/** Appends a Markdown delta to the active streaming AI draft session on `editor`. */
export const aiPush = (
  editor: Editor,
  markdownDelta: string,
  sessionId?: number
): AIDraftSnapshot | null =>
  editor.state.readOnly
    ? null
    : (activeStream(getAIPluginRuntime(editor), sessionId)?.push(
        markdownDelta
      ) ?? null);

/** Applies one framed table cell replacement against the active AI session allowlist on `editor`. */
export const aiPushTableCell = (
  editor: Editor,
  record: AIDraftTableCellRecord,
  sessionId?: number
): AIDraftActionResult =>
  editor.state.readOnly
    ? READ_ONLY_ACTION_RESULT
    : (activeStream(getAIPluginRuntime(editor), sessionId)?.pushTableCell(
        record
      ) ?? EMPTY_ACTION_RESULT);

/** Rejects the active pending AI suggestion and closes the menu on `editor`. */
export const aiReject = (editor: Editor): AIDraftActionResult =>
  reviewDraft(editor, (session) => session.reject());

/** Disposes the active AI session, discards unaccepted output, and resets UI state on `editor`. */
export const aiReset = (editor: Editor): AIDraftActionResult =>
  closeDraft(editor, true);

/** Replaces the accumulated Markdown in the active streaming AI draft session on `editor`. */
export const aiSet = (
  editor: Editor,
  accumulatedMarkdown: string,
  sessionId?: number
): AIDraftSnapshot | null =>
  editor.state.readOnly
    ? null
    : (activeStream(getAIPluginRuntime(editor), sessionId)?.set(
        accumulatedMarkdown
      ) ?? null);

/** Records or clears an inline AI error message on `editor`. */
export const aiSetError = (editor: Editor, message: string | null): void => {
  const rt = getAIPluginRuntime(editor);

  const current = rootStore(rt).get();
  const hasRetainedOutput =
    current.changeId !== null || current.draftNodes.length > 0;
  const nextStatus: AIPluginStatus =
    current.status === 'streaming'
      ? hasRetainedOutput
        ? 'reviewing'
        : 'idle'
      : current.status;

  rt.erroredSessionId =
    message !== null && rt.activeSessionId > 0 ? rt.activeSessionId : null;

  rootStore(rt).set({
    error: message,
    status: nextStatus,
  });
};

/** Opens the inline AI menu when the invoking editor view is writable on `editor`. */
export const aiShow = (
  editor: Editor,
  options?: Readonly<{
    anchorKey?: NodeKey | null;
    mode?: AIDraftMode | null;
  }>
): boolean => {
  const rt = getAIPluginRuntime(editor);

  if (editor.state.readOnly) return false;

  const anchorKey =
    options?.anchorKey ??
    (rt.session
      ? rt.session.getSnapshot().anchorKey
      : (resolveAnchorKey(editor) ??
        (editor !== rt.owner ? resolveAnchorKey(rt.owner) : null)));

  rootStore(rt).set({
    anchorKey,
    ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    error: null,
    open: true,
  });

  return true;
};

/** Starts a fresh streaming AI draft session on `editor`. */
export const aiStart = (
  editor: Editor,
  options: AIPluginStartOptions
): AIPluginStartResult => {
  const rt = getAIPluginRuntime(editor);

  if (editor.state.readOnly) {
    return READ_ONLY_START_RESULT;
  }

  const previousShowChanges = options.preserveShowChanges
    ? rootStore(rt).get('showChanges')
    : false;
  const nextTurnCount = options.preserveShowChanges
    ? rootStore(rt).get('turnCount') + 1
    : 1;

  const discardResult = discardActiveSession(rt);

  if (discardResult.status === 'refused') {
    return Object.freeze({
      refusal: discardResult.refusal,
      status: 'refused',
    });
  }

  const nextSession = createAIDraftSession(editor, {
    ...options,
    authorId: options.authorId ?? rootStore(rt).get('authorId'),
  });
  const initialSnapshot = nextSession.getSnapshot();

  rt.nextSessionId += 1;
  rt.activeSessionId = rt.nextSessionId;
  rt.erroredSessionId = null;
  rt.session = nextSession;
  rt.sessionEditor = editor;
  rt.unsubscribeSession = nextSession.subscribe((snapshot) =>
    syncFromSnapshot(rt, snapshot)
  );
  rootStore(rt).set({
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
};

/** Stops an in-flight AI stream and retains any completed draft or suggestion on `editor`. */
export const aiStop = (
  editor: Editor,
  sessionId?: number
): AIDraftActionResult => {
  const rt = getAIPluginRuntime(editor);
  const session = activeStream(rt, sessionId);
  if (!session) return EMPTY_ACTION_RESULT;
  if (editor.state.readOnly && rt.sessionEditor !== editor) {
    return READ_ONLY_ACTION_RESULT;
  }
  const result = editor.state.readOnly
    ? READ_ONLY_ACTION_RESULT
    : session.stop();
  syncAfterFinalize(rt, result);
  return result;
};

/** Commits the active detached AI draft as an authored suggestion and closes the menu on `editor`. */
export const aiSuggest = (
  editor: Editor,
  options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
): AIDraftActionResult =>
  reviewDraft(editor, (session) => session.suggest(options));

/** Toggles inline AI preview between clean result and inline redline diff on `editor`. */
export const aiToggleShowChanges = (editor: Editor): boolean => {
  const rt = getAIPluginRuntime(editor);

  const next = !rootStore(rt).get('showChanges');

  rootStore(rt).set({ showChanges: next });

  return next;
};

/**
 * React plugin holding the inline AI menu and streaming draft session store.
 * Manages draft parsing, detached previews, minimal-diff suggestions, and
 * comment range resolution.
 */
export const AIPlugin = definePlugin({
  build: () => [
    provide(pluginStoreFacet, { initialState, key: 'ai' }),
    provide(lifecycleFacet, {
      key: 'ai',
      mount: ({ editor }) => {
        const rt = getAIPluginRuntime(editor);
        if (editor !== rt.owner) return undefined;
        const state = getPluginStore<AIPluginState>(editor, 'ai');
        if (rt.rootStore && rt.rootStore !== state) {
          state.set(rt.rootStore.get());
        }
        rt.rootStore = state;
        return () => disposeSession(rt);
      },
    }),
  ],
  key: 'ai',
});
