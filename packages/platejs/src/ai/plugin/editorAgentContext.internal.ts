import { authoredChanges } from '../../authored';
import {
  type Editor,
  type ElementNode,
  hasPlugin,
  span,
  type Span,
} from '../../core';
import type { EditorLens } from '../../lens';
import {
  type MutationBudget,
  recordBranchBaseDoc,
  validateMutationBudget,
} from './aiDraftRuntime.internal';
import {
  type AIVisibilityLens,
  getEditorEffectiveLens,
  isEditorLensView,
  tryResolveAILensView,
} from './aiPolicy.internal';
import type { AIContextRecordProvider } from './aiRecords.internal';
import { normalizeRoot, selectionRootOf } from './aiTree.internal';
import { findBlockById, getBlockRevision } from './editorAgentBlocks.internal';
import {
  createDefaultIdempotencyStore,
  DEFAULT_PREFIX,
  PRESENCE_ACTIVE_TTL_MS,
  PRESENCE_IDLE_TTL_MS,
} from './editorAgentDispatcher.internal';
import {
  buildPresenceMeta,
  rangesEqual,
  resolveBlockPresenceRange,
  withRangeRoot,
} from './editorAgentPresence.internal';
import type {
  EditorAgent,
  EditorAgentAccess,
  EditorAgentOptions,
  EditorAgentPresence,
  EditorAgentPresenceState,
  EditorAgentTraceEvent,
  EditorBlockToolAdapter,
  EditorIdempotencyStore,
  EditorToolDefinition,
  EditorToolErrorCode,
  EditorToolErrorResult,
} from './editorAgentTypes.internal';
import {
  buildEditorToolDefinitions,
  validateAccess,
  validatePrefix,
} from './editorToolSchema.internal';
import {
  getInkImageRenderer,
  type InkImageRenderer,
} from './inkRuntime.internal';

type RootKey = string;

export type EditorAgentRuntimeConfig = Readonly<{
  ephemeral?: boolean;
  pinnedRoot?: RootKey;
}>;

/**
 * Explicit typed runtime state shared across all editor agent tool handlers.
 */
export type EditorAgentRuntimeContext = Readonly<{
  access: EditorAgentAccess;
  allow?: EditorAgentOptions['allow'];
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  blockAdapters?: Readonly<Record<string, EditorBlockToolAdapter>>;
  budget?: MutationBudget;
  commentsEnabled: boolean;
  confinedEditor: Editor | null;
  dispose: () => void;
  editor: Editor;
  editorId?: string;
  effectiveLens: EditorLens | null;
  ephemeral: boolean;
  hasLens: boolean;
  idempotencyStore: EditorIdempotencyStore;
  inkEnabled: boolean;
  isDisposed: () => boolean;
  isRootHidden: boolean;
  lensOption?: AIVisibilityLens;
  makeError: (
    code: EditorToolErrorCode,
    reason: string,
    preRevision: string,
    policyCode?: string
  ) => EditorToolErrorResult;
  onTrace?: (event: EditorAgentTraceEvent) => void;
  pinnedRoot?: RootKey;
  prefix: string;
  presence: () => EditorAgentPresence | null;
  publishToolPresence: (
    state: EditorAgentPresenceState,
    blockId: string | undefined,
    placement: 'end' | 'full' | 'start',
    tool?: string
  ) => void;
  rawEditor: Editor;
  readBlockRevision: (node: ElementNode, blockId: string) => string;
  readCurrentRevision: () => string;
  recordProviders?: readonly AIContextRecordProvider[];
  renderInkImages?: InkImageRenderer;
  setPresence: EditorAgent['setPresence'];
  subscribePresence: EditorAgent['subscribePresence'];
  suggestTools: readonly EditorToolDefinition[];
  tools: readonly EditorToolDefinition[];
}>;

export const createEditorAgentContext = (
  rawEditor: Editor,
  options: EditorAgentOptions,
  runtimeConfig?: EditorAgentRuntimeConfig
): EditorAgentRuntimeContext => {
  if (
    typeof options.authorId !== 'string' ||
    options.authorId.trim().length === 0
  ) {
    throw new TypeError('createEditorAgent requires a non-empty authorId.');
  }

  const budget =
    options.budget !== undefined
      ? validateMutationBudget(options.budget)
      : undefined;
  recordBranchBaseDoc(rawEditor);
  const pinnedRoot =
    normalizeRoot(runtimeConfig?.pinnedRoot) ??
    selectionRootOf(rawEditor.selection);
  const confinedEditor = tryResolveAILensView(
    rawEditor,
    options.lens,
    'createEditorAgent',
    pinnedRoot
  );
  const editor = confinedEditor ?? rawEditor;
  const isRootHidden = confinedEditor === null;
  const readCurrentRevision = (): string => {
    if (isRootHidden) return '0';
    const base = String(editor.state.version);
    if (!hasPlugin(editor, 'authored')) return base;
    const pending = authoredChanges(editor, { state: 'pending' });
    if (pending.length === 0) return base;
    const sig = pending.map((c) => `${c.id}@${c.edits.length}`).join(',');
    return `${base}:${sig}`;
  };
  const effectiveLens = getEditorEffectiveLens(rawEditor, options.lens);
  const hasLens =
    effectiveLens !== null ||
    (options.lens !== undefined && options.lens !== 'allow-all') ||
    isEditorLensView(rawEditor);
  const access = validateAccess(options.access);
  const { authorId } = options;
  const commentsEnabled = Boolean(options.comments);
  const inkEnabled = Boolean(options.ink);
  const renderInkImages = getInkImageRenderer(options);
  const prefix = validatePrefix(options.prefix ?? DEFAULT_PREFIX);
  const ephemeral = Boolean(runtimeConfig?.ephemeral);
  const blockAdapters = options.blocks;
  const { allowRemoteMediaUrl, recordProviders } = options;
  const readBlockRevision = (node: ElementNode, blockId: string): string =>
    getBlockRevision(editor, node, blockId, blockAdapters);
  const tools = buildEditorToolDefinitions({
    access,
    ...(blockAdapters !== undefined ? { blocks: blockAdapters } : {}),
    comments: commentsEnabled,
    ink: inkEnabled,
    prefix,
  });
  const suggestTools =
    access === 'suggest'
      ? tools
      : buildEditorToolDefinitions({
          access: 'suggest',
          ...(blockAdapters !== undefined ? { blocks: blockAdapters } : {}),
          comments: commentsEnabled,
          ink: inkEnabled,
          prefix,
        });
  const idempotencyStore =
    options.idempotencyStore ?? createDefaultIdempotencyStore();

  let disposed = false;

  const presenceListeners = new Set<() => void>();
  let presenceState: EditorAgentPresenceState | null = null;
  let presenceLabel: string | undefined;
  let presenceTool: string | undefined;
  let presenceSelection: Span | null = null;
  let cachedPresence: EditorAgentPresence | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stopCommitSubscription: (() => void) | null = null;

  const notifyPresenceListeners = () => {
    for (const listener of [...presenceListeners]) {
      listener();
    }
  };

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const rebuildPresenceSnapshot = () => {
    if (presenceState === null) {
      cachedPresence = null;
      return;
    }

    cachedPresence = Object.freeze({
      actor: authorId,
      meta: buildPresenceMeta(presenceState, presenceLabel, presenceTool),
      selection: presenceSelection,
      state: presenceState,
    });
  };

  const clearPresenceInternal = () => {
    clearIdleTimer();

    const hadPresence = cachedPresence !== null;

    presenceState = null;
    presenceLabel = undefined;
    presenceTool = undefined;
    presenceSelection = null;
    cachedPresence = null;

    if (hadPresence) {
      notifyPresenceListeners();
    }
  };

  const ensureCommitSubscription = () => {
    if (ephemeral || disposed || stopCommitSubscription !== null) return;

    stopCommitSubscription = editor.subscribe((receipt) => {
      if (disposed) return;

      if (presenceState !== null && presenceSelection !== null) {
        const mappedAnchor =
          receipt.map(presenceSelection.anchor).pieces[0]?.anchor ?? null;
        const mappedFocus =
          receipt.map(presenceSelection.focus).pieces[0]?.anchor ?? null;
        const nextSelection =
          mappedAnchor && mappedFocus
            ? withRangeRoot(
                span(
                  mappedAnchor.pos,
                  mappedFocus.pos,
                  mappedAnchor.root ?? pinnedRoot
                ),
                pinnedRoot
              )
            : null;

        if (!rangesEqual(nextSelection, presenceSelection)) {
          presenceSelection = nextSelection;
          rebuildPresenceSnapshot();
          notifyPresenceListeners();
        }
      }
    });
  };

  const setPresenceInternal = (
    next: Readonly<{
      label?: string;
      selection: Span | null;
      state: EditorAgentPresenceState;
      tool?: string;
    }> | null
  ) => {
    if (disposed || ephemeral) return;

    if (next === null) {
      clearPresenceInternal();
      return;
    }

    clearIdleTimer();

    let nextSelection: Span | null = null;

    if (next.selection !== null) {
      const normalized = withRangeRoot(next.selection, pinnedRoot);
      ensureCommitSubscription();
      nextSelection = normalized;
    }

    presenceState = next.state;
    presenceLabel = next.label;
    presenceTool = next.tool;
    presenceSelection = nextSelection;
    rebuildPresenceSnapshot();
    notifyPresenceListeners();

    const ttlMs =
      next.state === 'idle' ? PRESENCE_IDLE_TTL_MS : PRESENCE_ACTIVE_TTL_MS;

    idleTimer = setTimeout(() => {
      idleTimer = null;
      clearPresenceInternal();
    }, ttlMs);
  };

  const setPresence: EditorAgent['setPresence'] = (next) => {
    setPresenceInternal(next);
  };

  const subscribePresence: EditorAgent['subscribePresence'] = (listener) => {
    if (disposed || ephemeral) return () => {};

    presenceListeners.add(listener);

    return () => {
      presenceListeners.delete(listener);
    };
  };

  const publishToolPresence = (
    state: EditorAgentPresenceState,
    blockId: string | undefined,
    placement: 'end' | 'full' | 'start',
    tool?: string
  ) => {
    if (ephemeral || disposed) return;

    if (blockId && !isRootHidden) {
      const entry = findBlockById(editor, blockId, pinnedRoot, options.lens);

      if (entry) {
        const range = resolveBlockPresenceRange(
          editor,
          entry[1],
          placement,
          pinnedRoot
        );

        setPresenceInternal({
          selection: range,
          state,
          ...(tool !== undefined ? { tool } : {}),
        });

        return;
      }
    }

    setPresenceInternal({
      selection: null,
      state,
      ...(tool !== undefined ? { tool } : {}),
    });
  };

  const makeError = (
    code: EditorToolErrorCode,
    reason: string,
    preRevision: string,
    policyCode?: string
  ): EditorToolErrorResult =>
    Object.freeze({
      code,
      ok: false,
      ...(policyCode === undefined ? {} : { policyCode }),
      postRevision: readCurrentRevision(),
      preRevision,
      reason,
    });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopCommitSubscription?.();
    stopCommitSubscription = null;
    clearPresenceInternal();
    presenceListeners.clear();
  };

  return Object.freeze({
    access,
    ...(options.allow ? { allow: options.allow } : {}),
    ...(allowRemoteMediaUrl ? { allowRemoteMediaUrl } : {}),
    authorId,
    ...(blockAdapters !== undefined ? { blockAdapters } : {}),
    ...(budget !== undefined ? { budget } : {}),
    commentsEnabled,
    confinedEditor,
    dispose,
    editor,
    ...(options.editorId !== undefined ? { editorId: options.editorId } : {}),
    effectiveLens,
    ephemeral,
    hasLens,
    idempotencyStore,
    inkEnabled,
    isDisposed: () => disposed,
    isRootHidden,
    ...(options.lens !== undefined ? { lensOption: options.lens } : {}),
    makeError,
    ...(options.onTrace ? { onTrace: options.onTrace } : {}),
    ...(pinnedRoot !== undefined ? { pinnedRoot } : {}),
    prefix,
    presence: () => cachedPresence,
    publishToolPresence,
    rawEditor,
    readBlockRevision,
    readCurrentRevision,
    ...(recordProviders !== undefined ? { recordProviders } : {}),
    ...(renderInkImages !== undefined ? { renderInkImages } : {}),
    setPresence,
    subscribePresence,
    suggestTools,
    tools,
  });
};
