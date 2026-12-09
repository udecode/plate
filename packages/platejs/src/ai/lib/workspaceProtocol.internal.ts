import { type Editor, type EditorBranch, ElementApi } from '../../core';
import { createAuthoredEditorView } from '../../facade';
import { normalizeEscapedAIEditNewlines } from './aiEditNewlines.internal';
import {
  type AIVisibilityLens,
  tryResolveAILensView,
} from './aiPolicy.internal';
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
  EditorToolResult,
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

/** Write delivery mode for `applyAIEditPatches` and `commitAIEditBranch`. */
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
  includeSelection?: boolean;
  lens?: AIVisibilityLens;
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
  lens?: AIVisibilityLens;
  reason?: string;
}>;

/** Options for committing a staged `EditorBranch` onto a target editor via `commitAIEditBranch`. */
export type CommitAIEditBranchOptions = Readonly<{
  access?: EditorAgentAccess;
  authorId: string;
  delivery?: AIEditPatchDelivery;
  expectedRevisions?: Readonly<Record<string, string>>;
  lens?: AIVisibilityLens;
  reason?: string;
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
    executeSync: (
      shortName: 'edit' | 'read',
      input: Readonly<Record<string, unknown>>,
      forcedAccess?: EditorAgentAccess
    ) => EditorToolResult;
  }>;
  readBlockRevision: (editor: Editor, blockId: string) => string | null;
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
      ...(options.lens !== undefined ? { lens: options.lens } : {}),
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
      ...(options.lens !== undefined ? { lens: options.lens } : {}),
    },
    { ephemeral: true }
  );

  return runtime.executeSync(
    'edit',
    toEditToolInput(parsed.patches, delivery, options.reason),
    access
  ) as EditorWriteReceipt;
};

export const commitAIEditBranchInternal = (
  bridge: WorkspaceProtocolBridge,
  branch: EditorBranch,
  editor: Editor,
  options: CommitAIEditBranchOptions
): EditorWriteReceipt => {
  const preRevision = editor.read.revision();
  const access: EditorAgentAccess = options.access ?? 'suggest';
  const delivery: AIEditPatchDelivery = options.delivery ?? 'suggest';

  if (access === 'suggest' && delivery === 'direct') {
    return Object.freeze({
      code: 'denied',
      ok: false,
      postRevision: preRevision,
      preRevision,
      reason: 'Direct edits require access: "edit".',
    });
  }

  const confinedTarget = tryResolveAILensView(
    editor,
    options.lens,
    'commitAIEditBranch'
  );

  if (!confinedTarget) {
    return Object.freeze({
      code: 'denied',
      ok: false,
      postRevision: preRevision,
      preRevision,
      reason: 'Target root is hidden by the active lens.',
    });
  }

  // Enforce approval-time per-block revision staleness before 3-way merge.
  const expectedEntries = Object.entries(options.expectedRevisions ?? {});

  for (const [blockId, expectedRevision] of expectedEntries) {
    const liveRevision = bridge.readBlockRevision(confinedTarget, blockId);

    if (liveRevision === null || liveRevision !== expectedRevision) {
      return Object.freeze({
        code: 'stale',
        ok: false,
        postRevision: confinedTarget.read.revision(),
        preRevision,
        reason: `Block "${blockId}" changed before approval.`,
      });
    }
  }

  const beforeBlockRevisions = new Map<string, string>();
  const beforeBlockIds = new Set<string>();

  for (const child of confinedTarget.read.children()) {
    if (!ElementApi.isElement(child)) continue;
    const { id } = child as Readonly<{ id?: unknown }>;

    if (typeof id === 'string' && id.length > 0) {
      beforeBlockIds.add(id);
      const rev = bridge.readBlockRevision(confinedTarget, id);

      if (rev !== null) beforeBlockRevisions.set(id, rev);
    }
  }

  const targetRoot = confinedTarget.read.view.root();
  const mergeTarget =
    delivery === 'suggest'
      ? createAuthoredEditorView(confinedTarget, {
          authorId: options.authorId,
          authored: { intent: 'propose' },
          ...(targetRoot && targetRoot !== 'main' ? { root: targetRoot } : {}),
          writePolicy: 'propose-only',
        })
      : confinedTarget;

  const mergeResult = branch.merge({
    ...(delivery === 'suggest' && options.reason
      ? { proposal: { data: { reason: options.reason } } }
      : {}),
    target: mergeTarget,
  });

  if (mergeResult.status === 'conflict') {
    return Object.freeze({
      code: 'stale',
      ok: false,
      postRevision: confinedTarget.read.revision(),
      preRevision,
      reason: 'Staged branch conflicted with concurrent document edits.',
    });
  }

  if (mergeResult.status === 'blocked') {
    return Object.freeze({
      code: 'denied',
      ok: false,
      postRevision: confinedTarget.read.revision(),
      preRevision,
      reason: `Merge blocked by target policy (${mergeResult.reason}).`,
    });
  }

  if (mergeResult.status === 'unchanged') {
    return Object.freeze({
      code: 'unchanged',
      ok: false,
      postRevision: confinedTarget.read.revision(),
      preRevision,
      reason: 'Staged branch produced no changes.',
    });
  }

  // Build receipt from the landed target so reminted IDs and post-proposal revisions are exact.
  const postRevision = confinedTarget.read.revision();
  const affectedBlockIds: string[] = [];
  const blockRevisions: Record<string, string> = {};
  const afterBlockIds = new Set<string>();

  for (const child of confinedTarget.read.children()) {
    if (!ElementApi.isElement(child)) continue;
    const { id } = child as Readonly<{ id?: unknown }>;

    if (typeof id !== 'string' || id.length === 0) continue;
    afterBlockIds.add(id);
    const rev = bridge.readBlockRevision(confinedTarget, id);

    if (rev === null) continue;
    if (!beforeBlockIds.has(id) || beforeBlockRevisions.get(id) !== rev) {
      affectedBlockIds.push(id);
      blockRevisions[id] = rev;
    }
  }

  for (const id of beforeBlockIds) {
    if (!afterBlockIds.has(id)) {
      affectedBlockIds.push(id);
    }
  }

  return Object.freeze({
    affectedBlockIds: Object.freeze(affectedBlockIds),
    blockRevisions: Object.freeze(blockRevisions),
    ...(mergeResult.changeId !== undefined
      ? { changeId: mergeResult.changeId }
      : {}),
    code: 'applied' as const,
    delivery,
    kind: 'write' as const,
    ok: true as const,
    postRevision,
    preRevision,
  });
};
