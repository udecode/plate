import type { Descendant, Editor, Path } from '../../core';
import { openSpeculativeLane, type SpeculativeLane } from '../../facade';
import { normalizeEscapedAIEditNewlines } from './aiEditNewlines.internal';
import type {
  AIContextRecordProvider,
  AIContextRecordRef,
} from './aiRecords.internal';
import type {
  EditorAgentAccess,
  EditorAgentOptions,
  EditorBlockToolAdapter,
  EditorBlockToolSchema,
  EditorReadBlock,
  EditorReadResult,
  EditorReadSelection,
  EditorToolErrorCode,
  EditorToolResult,
  EditorVisibilityFilter,
  EditorWriteReceipt,
} from './editorAgent';

const MAX_PATCH_BATCH = 50;
const WORKSPACE_READ_AUTHOR_ID = 'ai:workspace-read';

/** Allowed block-edit modes for a structured `AIEditPatch`. */
export type AIEditPatchMode =
  | 'delete'
  | 'insert_after'
  | 'insert_before'
  | 'replace';

/** Write delivery mode for `applyAIEditPatches` and `AIEditPatchSession.commit`. */
export type AIEditPatchDelivery = 'direct' | 'suggest';

/** Structured block payload accepted by `AIEditPatch` when block adapters are registered. */
export type AIEditPatchBlockInput = Readonly<{
  input: unknown;
  type: string;
}>;

/**
 * Transport-agnostic block-addressed edit patch aligned 1:1 with `editor_edit`.
 * Every patch binds to the target block's `expectedRevision` from the snapshot
 * the model saw.
 */
export type AIEditPatch =
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      mode: 'delete';
    }>
  | Readonly<{
      block: AIEditPatchBlockInput;
      blockId: string;
      expectedRevision: string;
      mode: 'insert_after' | 'insert_before' | 'replace';
    }>
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      markdown: string;
      mode: 'insert_after' | 'insert_before' | 'replace';
    }>
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      mode?: 'replace';
      newText: string;
      occurrence?: number;
      oldText: string;
    }>;

/** Result of parsing untrusted JSON or model output into `AIEditPatch[]`. */
export type ParseAIEditPatchesResult =
  | Readonly<{ ok: true; patches: readonly AIEditPatch[] }>
  | Readonly<{ errors: readonly string[]; ok: false }>;

/** Block-addressed workspace context snapshot returned by `serializeAIWorkspaceContext`. */
export type AIWorkspaceContext = Readonly<{
  blocks: readonly EditorReadBlock[];
  more: number;
  nextCursor: string | null;
  recordRefs: readonly AIContextRecordRef[];
  revision: string;
  selection: EditorReadSelection | null;
  truncated: boolean;
}>;

/** Options for `serializeAIWorkspaceContext`. */
export type SerializeAIWorkspaceContextOptions = Readonly<{
  blockIds?: readonly string[];
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
  cursor?: string;
  filter: EditorVisibilityFilter;
  includeSelection?: boolean;
  limit?: number;
  maxChars?: number;
  offset?: number;
  outline?: boolean;
  recordProviders?: readonly AIContextRecordProvider[];
}>;

/** Options for `applyAIEditPatches`. */
export type ApplyAIEditPatchesOptions = Readonly<{
  access?: EditorAgentAccess;
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
  delivery?: AIEditPatchDelivery;
  filter: EditorVisibilityFilter;
  reason?: string;
}>;

/** Preview entry for one staged patch inside `AIEditPatchSession`. */
export type AIEditPatchPreview = Readonly<{
  afterText: string;
  beforeText: string;
  blockId: string;
  errorReason?: string;
  mode: AIEditPatchMode;
  status: 'ready' | EditorToolErrorCode;
}>;

/** Lifecycle status of an `AIEditPatchSession`. */
export type AIEditPatchSessionStatus =
  | 'committed'
  | 'discarded'
  | 'idle'
  | 'staged'
  | 'stale';

/** Immutable snapshot emitted by `AIEditPatchSession`. */
export type AIEditPatchSessionSnapshot = Readonly<{
  patches: readonly AIEditPatchPreview[];
  preRevision: string | null;
  receipt: EditorWriteReceipt | null;
  status: AIEditPatchSessionStatus;
}>;

/** Options for `createAIEditPatchSession`. */
export type CreateAIEditPatchSessionOptions = Readonly<{
  access?: EditorAgentAccess;
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
  filter: EditorVisibilityFilter;
}>;

/** Commit options for `AIEditPatchSession.commit`. */
export type CommitAIEditPatchSessionOptions = Readonly<{
  delivery?: AIEditPatchDelivery;
  reason?: string;
}>;

/**
 * Stateful patch staging session backed by ephemeral `SpeculativeLane` drafts
 * and `AuthoredPlugin`. Staged patches emit zero canonical mutations or sync
 * outbox commits, detect concurrent edits inside targeted blocks via singleton
 * `blocks` anchors, and promote atomically on `commit`.
 */
export type AIEditPatchSession = Readonly<{
  commit: (options?: CommitAIEditPatchSessionOptions) => EditorWriteReceipt;
  discard: () => void;
  dispose: () => void;
  getSnapshot: () => AIEditPatchSessionSnapshot;
  stage: (patches: readonly AIEditPatch[]) => AIEditPatchSessionSnapshot;
  subscribe: (
    listener: (snapshot: AIEditPatchSessionSnapshot) => void
  ) => () => void;
}>;

/** Metadata stored on each `SpeculativeLane` opened by `createAIEditPatchSession`. */
export type AIEditPatchLaneMeta = Readonly<{
  afterText: string;
  beforeText: string;
  blockId: string;
  kind: 'ai-patch';
  mode: AIEditPatchMode;
}>;

/**
 * Internal summary of one prepared patch item returned by `editorAgent.ts`'s
 * `prepareEdit` bridge for `SpeculativeLane` staging.
 *
 * @internal
 */
export type PreparedEditSummary = Readonly<{
  afterText: string;
  beforeText: string;
  blockId: string;
  mode: AIEditPatchMode;
  path: Path;
  previewNodes: readonly Descendant[];
}>;

/**
 * Internal runtime bridge passed from `editorAgent.ts` so the workspace
 * protocol reuses the single canonical `runRead` and `runEdit` engine.
 *
 * @internal
 */
export type WorkspaceProtocolBridge = Readonly<{
  buildEditItemSchema: (
    blocks?: Readonly<Record<string, EditorBlockToolSchema>>
  ) => Readonly<Record<string, unknown>>;
  createRuntime: (
    editor: Editor,
    options: EditorAgentOptions,
    runtimeConfig?: Readonly<{ ephemeral?: boolean }>
  ) => Readonly<{
    commitEditsWithLanes: (
      input: Readonly<Record<string, unknown>>,
      effectiveDelivery: AIEditPatchDelivery,
      lanes: ReadonlyArray<
        SpeculativeLane<readonly Descendant[], AIEditPatchLaneMeta>
      >
    ) => EditorWriteReceipt;
    executeSync: (
      shortName: 'edit' | 'read',
      input: Readonly<Record<string, unknown>>,
      forcedAccess?: EditorAgentAccess
    ) => EditorToolResult;
    prepareEditsSummary: (
      input: Readonly<Record<string, unknown>>,
      effectiveDelivery: AIEditPatchDelivery
    ) =>
      | Readonly<{
          items: readonly PreparedEditSummary[];
          ok: true;
          preRevision: string;
        }>
      | Readonly<{
          code: EditorToolErrorCode;
          ok: false;
          preRevision: string;
          reason: string;
        }>;
  }>;
  validateEditPayload: (
    item: Readonly<Record<string, unknown>>,
    label: string,
    blocks?: Readonly<Record<string, EditorBlockToolSchema>>
  ) => string | null;
}>;

const isPlainRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ALLOWED_PATCH_KEYS = new Set([
  'block',
  'blockId',
  'expectedRevision',
  'markdown',
  'mode',
  'newText',
  'occurrence',
  'oldText',
]);

const normalizePatch = (
  raw: Readonly<Record<string, unknown>>
): AIEditPatch => {
  const mode = (raw.mode ?? 'replace') as AIEditPatchMode;
  const blockId = raw.blockId as string;
  const expectedRevision = raw.expectedRevision as string;

  if (mode === 'delete') {
    return Object.freeze({ blockId, expectedRevision, mode });
  }

  if (raw.block !== undefined) {
    const rawBlock = raw.block as Readonly<{ input: unknown; type: string }>;

    return Object.freeze({
      block: Object.freeze({ input: rawBlock.input, type: rawBlock.type }),
      blockId,
      expectedRevision,
      mode,
    });
  }

  if (raw.markdown !== undefined) {
    return Object.freeze({
      blockId,
      expectedRevision,
      markdown: normalizeEscapedAIEditNewlines(raw.markdown as string),
      mode,
    });
  }

  return Object.freeze({
    blockId,
    expectedRevision,
    mode: 'replace' as const,
    newText: normalizeEscapedAIEditNewlines(raw.newText as string, {
      structuralOnly: true,
    }),
    ...(raw.occurrence !== undefined
      ? { occurrence: raw.occurrence as number }
      : {}),
    oldText: raw.oldText as string,
  });
};

export const getAIEditPatchSchemaInternal = (
  bridge: WorkspaceProtocolBridge,
  options?: Readonly<{
    blocks?: Readonly<Record<string, EditorBlockToolSchema>>;
  }>
): Readonly<Record<string, unknown>> => {
  const itemSchema = bridge.buildEditItemSchema(options?.blocks);

  return Object.freeze({
    additionalProperties: false,
    properties: Object.freeze({
      patches: Object.freeze({
        items: itemSchema,
        maxItems: MAX_PATCH_BATCH,
        minItems: 1,
        type: 'array',
      }),
      reason: Object.freeze({ type: 'string' }),
    }),
    required: Object.freeze(['patches']),
    type: 'object',
  });
};

export const parseAIEditPatchesInternal = (
  bridge: WorkspaceProtocolBridge,
  input: unknown,
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>
): ParseAIEditPatchesResult => {
  let rawList: unknown;

  if (Array.isArray(input)) {
    rawList = input;
  } else if (isPlainRecord(input)) {
    if (Array.isArray(input.patches)) {
      rawList = input.patches;
    } else if (Array.isArray(input.edits)) {
      rawList = input.edits;
    } else if (typeof input.blockId === 'string') {
      rawList = [input];
    }
  }

  if (!Array.isArray(rawList)) {
    return Object.freeze({
      errors: Object.freeze([
        'Expected an array of patches or an object with a patches/edits array.',
      ]),
      ok: false,
    });
  }

  if (rawList.length > MAX_PATCH_BATCH) {
    return Object.freeze({
      errors: Object.freeze([
        `Patch batch exceeds the maximum of ${MAX_PATCH_BATCH} items.`,
      ]),
      ok: false,
    });
  }

  const errors: string[] = [];
  const patches: AIEditPatch[] = [];

  for (let index = 0; index < rawList.length; index += 1) {
    const item = rawList[index];
    const label = `patches[${index}].`;

    if (!isPlainRecord(item)) {
      errors.push(`${label} must be an object.`);
      continue;
    }

    const unknownKeys = Object.keys(item).filter(
      (key) => !ALLOWED_PATCH_KEYS.has(key)
    );

    if (unknownKeys.length > 0) {
      errors.push(
        `${label} contains unexpected keys: ${unknownKeys.join(', ')}.`
      );
      continue;
    }

    // Structured-output models (Gemini/OpenAI) frequently emit `null` for
    // unset optional fields; strip nullish optional keys before validation so
    // required fields still fail closed while unset fields stay absent.
    const cleaned = Object.fromEntries(
      Object.entries(item).filter(
        ([, value]) => value !== undefined && value !== null
      )
    );

    const validationError = bridge.validateEditPayload(cleaned, label, blocks);

    if (validationError !== null) {
      errors.push(validationError);
      continue;
    }

    patches.push(normalizePatch(cleaned));
  }

  if (errors.length > 0) {
    return Object.freeze({
      errors: Object.freeze(errors),
      ok: false,
    });
  }

  return Object.freeze({
    ok: true,
    patches: Object.freeze(patches),
  });
};

export const serializeAIWorkspaceContextInternal = (
  bridge: WorkspaceProtocolBridge,
  editor: Editor,
  options: SerializeAIWorkspaceContextOptions
): AIWorkspaceContext => {
  const runtime = bridge.createRuntime(
    editor,
    {
      authorId: WORKSPACE_READ_AUTHOR_ID,
      ...(options.blocks !== undefined ? { blocks: options.blocks } : {}),
      filter: options.filter,
      ...(options.recordProviders !== undefined
        ? { recordProviders: options.recordProviders }
        : {}),
    },
    { ephemeral: true }
  );

  const readInput: Record<string, unknown> = {};

  if (options.blockIds !== undefined) readInput.blockIds = options.blockIds;
  if (options.cursor !== undefined) readInput.cursor = options.cursor;
  if (options.includeSelection !== undefined) {
    readInput.includeSelection = options.includeSelection;
  }
  if (options.limit !== undefined) readInput.limit = options.limit;
  if (options.maxChars !== undefined) readInput.maxChars = options.maxChars;
  if (options.offset !== undefined) readInput.offset = options.offset;
  if (options.outline !== undefined) readInput.outline = options.outline;

  const result = runtime.executeSync('read', readInput) as EditorReadResult;

  if (!result.ok) {
    return Object.freeze({
      blocks: Object.freeze([]),
      more: 0,
      nextCursor: null,
      recordRefs: Object.freeze([]),
      revision: result.postRevision,
      selection: null,
      truncated: false,
    });
  }

  return Object.freeze({
    blocks: result.blocks,
    more: result.more,
    nextCursor: result.nextCursor,
    recordRefs: result.recordRefs ?? Object.freeze([]),
    revision: result.postRevision,
    selection: result.selection ?? null,
    truncated: result.truncated,
  });
};

const toEditToolInput = (
  patches: readonly AIEditPatch[],
  delivery: AIEditPatchDelivery,
  reason?: string
): Readonly<Record<string, unknown>> => ({
  delivery,
  edits: patches.map((patch) => ({ ...patch })),
  ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
});

export const applyAIEditPatchesInternal = (
  bridge: WorkspaceProtocolBridge,
  editor: Editor,
  patches: readonly AIEditPatch[],
  options: ApplyAIEditPatchesOptions
): EditorWriteReceipt => {
  const preRevision = editor.read.revision();
  const parsed = parseAIEditPatchesInternal(bridge, patches, options.blocks);

  if (!parsed.ok) {
    return Object.freeze({
      code: 'invalid',
      ok: false,
      postRevision: editor.read.revision(),
      preRevision,
      reason: parsed.errors[0] ?? 'Invalid edit patches.',
    });
  }

  if (parsed.patches.length === 0) {
    return Object.freeze({
      code: 'unchanged',
      ok: false,
      postRevision: editor.read.revision(),
      preRevision,
      reason: 'No edit patches provided.',
    });
  }

  const access = options.access ?? 'suggest';
  const delivery = options.delivery ?? 'suggest';

  if (access === 'suggest' && delivery === 'direct') {
    return Object.freeze({
      code: 'denied',
      ok: false,
      postRevision: editor.read.revision(),
      preRevision,
      reason: 'Direct edits require access: "edit".',
    });
  }

  const runtime = bridge.createRuntime(
    editor,
    {
      access,
      ...(options.allowRemoteMediaUrl !== undefined
        ? { allowRemoteMediaUrl: options.allowRemoteMediaUrl }
        : {}),
      authorId: options.authorId,
      ...(options.blocks !== undefined ? { blocks: options.blocks } : {}),
      filter: options.filter,
    },
    { ephemeral: true }
  );

  return runtime.executeSync(
    'edit',
    toEditToolInput(parsed.patches, delivery, options.reason),
    access
  ) as EditorWriteReceipt;
};

type StagedLaneRecord = Readonly<{
  lane: SpeculativeLane<readonly Descendant[], AIEditPatchLaneMeta>;
  preview: AIEditPatchPreview;
  unsubscribe: () => void;
}>;

export const createAIEditPatchSessionInternal = (
  bridge: WorkspaceProtocolBridge,
  editor: Editor,
  options: CreateAIEditPatchSessionOptions
): AIEditPatchSession => {
  const access: EditorAgentAccess = options.access ?? 'suggest';
  const pinnedRoot = editor.read.view.root();
  const listeners = new Set<(snapshot: AIEditPatchSessionSnapshot) => void>();

  let disposed = false;
  let stagedPatches: readonly AIEditPatch[] = Object.freeze([]);
  let stagedLanes: StagedLaneRecord[] = [];
  let snapshot: AIEditPatchSessionSnapshot = Object.freeze({
    patches: Object.freeze([]),
    preRevision: null,
    receipt: null,
    status: 'idle',
  });

  const emit = () => {
    for (const listener of [...listeners]) {
      listener(snapshot);
    }
  };

  const setSnapshot = (next: AIEditPatchSessionSnapshot) => {
    snapshot = Object.freeze(next);
    emit();
  };

  const clearLanes = (abort: boolean) => {
    const previous = stagedLanes;

    stagedLanes = [];
    stagedPatches = Object.freeze([]);

    for (const entry of previous) {
      entry.unsubscribe();
      if (abort) {
        const laneStatus = entry.lane.snapshot(editor).status;

        if (laneStatus === 'active' || laneStatus === 'stale') {
          entry.lane.abort();
        }
      }
    }
  };

  const refreshStagedLaneState = () => {
    if (disposed || stagedLanes.length === 0) return;

    let anyStale = false;
    const nextPreviews: AIEditPatchPreview[] = stagedLanes.map((entry) => {
      const laneSnapshot = entry.lane.snapshot(editor);

      if (laneSnapshot.status === 'active') {
        return entry.preview;
      }

      anyStale = true;

      return Object.freeze({
        ...entry.preview,
        errorReason:
          laneSnapshot.staleReason === 'anchor-deleted'
            ? `Block "${entry.preview.blockId}" was removed while staged.`
            : `Block "${entry.preview.blockId}" changed while staged.`,
        status: 'stale' as const,
      });
    });

    const nextStatus: AIEditPatchSessionStatus = anyStale ? 'stale' : 'staged';

    if (
      snapshot.status !== nextStatus ||
      nextPreviews.some(
        (item, index) => item.status !== snapshot.patches[index]?.status
      )
    ) {
      setSnapshot({
        patches: Object.freeze(nextPreviews),
        preRevision: snapshot.preRevision,
        receipt: null,
        status: nextStatus,
      });
    }
  };

  const buildRuntime = () =>
    bridge.createRuntime(
      editor,
      {
        access,
        ...(options.allowRemoteMediaUrl !== undefined
          ? { allowRemoteMediaUrl: options.allowRemoteMediaUrl }
          : {}),
        authorId: options.authorId,
        ...(options.blocks !== undefined ? { blocks: options.blocks } : {}),
        filter: options.filter,
      },
      { ephemeral: true }
    );

  const stage = (
    patches: readonly AIEditPatch[]
  ): AIEditPatchSessionSnapshot => {
    if (disposed) return snapshot;

    clearLanes(true);

    const parsed = parseAIEditPatchesInternal(bridge, patches, options.blocks);
    const preRevision = editor.read.revision();

    if (!parsed.ok) {
      setSnapshot({
        patches: Object.freeze(
          patches.map((patch, index) =>
            Object.freeze({
              afterText: '',
              beforeText: '',
              blockId: typeof patch?.blockId === 'string' ? patch.blockId : '',
              errorReason: parsed.errors[index] ?? parsed.errors[0],
              mode: patch?.mode ?? 'replace',
              status: 'invalid' as const,
            })
          )
        ),
        preRevision,
        receipt: null,
        status: 'stale',
      });

      return snapshot;
    }

    if (parsed.patches.length === 0) {
      setSnapshot({
        patches: Object.freeze([]),
        preRevision,
        receipt: null,
        status: 'idle',
      });

      return snapshot;
    }

    const runtime = buildRuntime();
    const defaultDelivery: AIEditPatchDelivery =
      access === 'edit' ? 'direct' : 'suggest';
    const prepared = runtime.prepareEditsSummary(
      toEditToolInput(parsed.patches, defaultDelivery),
      defaultDelivery
    );

    if (!prepared.ok) {
      setSnapshot({
        patches: Object.freeze(
          parsed.patches.map((patch) =>
            Object.freeze({
              afterText: '',
              beforeText: '',
              blockId: patch.blockId,
              errorReason: prepared.reason,
              mode: patch.mode ?? 'replace',
              status: prepared.code,
            })
          )
        ),
        preRevision: prepared.preRevision,
        receipt: null,
        status: 'stale',
      });

      return snapshot;
    }

    const opened: StagedLaneRecord[] = [];
    const previews: AIEditPatchPreview[] = [];

    for (const item of prepared.items) {
      const preview: AIEditPatchPreview = Object.freeze({
        afterText: item.afterText,
        beforeText: item.beforeText,
        blockId: item.blockId,
        mode: item.mode,
        status: 'ready',
      });

      // Singleton `blocks` anchors trigger Plite's covered-node JSON comparison
      // on every commit, catching both in-block edits and target deletions.
      const lane = openSpeculativeLane<
        readonly Descendant[],
        AIEditPatchLaneMeta
      >(editor, {
        anchor: {
          from: item.path,
          kind: 'blocks',
          ...(pinnedRoot !== undefined && pinnedRoot !== 'main'
            ? { root: pinnedRoot }
            : {}),
          to: item.path,
        },
        meta: Object.freeze({
          afterText: item.afterText,
          beforeText: item.beforeText,
          blockId: item.blockId,
          kind: 'ai-patch' as const,
          mode: item.mode,
        }),
        onConflict: 'stale',
        scheduler: 'sync',
        stablePrefix: item.previewNodes,
      });

      const unsubscribe = lane.subscribe(() => {
        refreshStagedLaneState();
      });

      opened.push({ lane, preview, unsubscribe });
      previews.push(preview);
    }

    stagedPatches = parsed.patches;
    stagedLanes = opened;

    setSnapshot({
      patches: Object.freeze(previews),
      preRevision: prepared.preRevision,
      receipt: null,
      status: 'staged',
    });

    return snapshot;
  };

  const commit = (
    commitOptions: CommitAIEditPatchSessionOptions = {}
  ): EditorWriteReceipt => {
    const preRevision = editor.read.revision();

    if (disposed) {
      return Object.freeze({
        code: 'aborted',
        ok: false,
        postRevision: preRevision,
        preRevision,
        reason: 'Patch session has been disposed.',
      });
    }

    const delivery: AIEditPatchDelivery = commitOptions.delivery ?? 'suggest';

    if (access === 'suggest' && delivery === 'direct') {
      return Object.freeze({
        code: 'denied',
        ok: false,
        postRevision: preRevision,
        preRevision,
        reason: 'Direct edits require access: "edit".',
      });
    }

    if (stagedLanes.length === 0 || stagedPatches.length === 0) {
      return Object.freeze({
        code: 'unchanged',
        ok: false,
        postRevision: preRevision,
        preRevision,
        reason: 'No staged patches to commit.',
      });
    }

    refreshStagedLaneState();

    if (
      stagedLanes.some(
        (entry) => entry.lane.snapshot(editor).status !== 'active'
      )
    ) {
      return Object.freeze({
        code: 'stale',
        ok: false,
        postRevision: editor.read.revision(),
        preRevision,
        reason: 'One or more staged patches became stale before commit.',
      });
    }

    const runtime = buildRuntime();
    const receipt = runtime.commitEditsWithLanes(
      toEditToolInput(stagedPatches, delivery, commitOptions.reason),
      delivery,
      stagedLanes.map((entry) => entry.lane)
    );

    if (receipt.ok) {
      const committedPreviews = snapshot.patches;

      clearLanes(false);
      setSnapshot({
        patches: committedPreviews,
        preRevision: receipt.preRevision,
        receipt,
        status: 'committed',
      });
    }

    return receipt;
  };

  const discard = () => {
    if (disposed) return;

    clearLanes(true);
    setSnapshot({
      patches: Object.freeze([]),
      preRevision: null,
      receipt: null,
      status: 'discarded',
    });
  };

  const dispose = () => {
    if (disposed) return;

    disposed = true;
    clearLanes(true);
    listeners.clear();
  };

  return Object.freeze({
    commit,
    discard,
    dispose,
    getSnapshot: () => snapshot,
    stage,
    subscribe: (listener: (next: AIEditPatchSessionSnapshot) => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  });
};
