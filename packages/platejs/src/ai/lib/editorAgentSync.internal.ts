import {
  composeLenses,
  createEditorView,
  defineLens,
  type Editor,
  type Element,
  type Path,
  type Range,
  type RootKey,
} from '../../core';
import { type MutationBudget, snapshotEditorJsonValue } from '../../facade';
import {
  type AIVisibilityLens,
  isAIVisibilityLens,
  tryResolveAILensView,
} from './aiPolicy.internal';
import type {
  EditorAgent,
  EditorAgentAccess,
  EditorAgentOptions,
  EditorAgentPresence,
  EditorAgentPresenceState,
  EditorAgentTraceEvent,
  EditorBlockToolAdapter,
  EditorBlockToolSchema,
  EditorIdempotencyStore,
  EditorToolDefinition,
  EditorToolErrorCode,
  EditorToolErrorResult,
  EditorToolResult,
  GetEditorToolsOptions,
} from './editorAgent';
import {
  canonicalJson,
  createAgentDispatcher,
  createDefaultIdempotencyStore,
  DEFAULT_PREFIX,
  hashString,
  PRESENCE_ACTIVE_TTL_MS,
  PRESENCE_IDLE_TTL_MS,
  type ShortToolName,
} from './editorAgentDispatcher.internal';
import {
  buildPresenceMeta,
  encodeRangeToWireSelection,
  resolveBlockPresenceRange,
  sanitizeLeaseId,
  withRangeRoot,
} from './editorAgentPresence.internal';
import { bindConfinedSuggestAgent } from './webmcpConfinement.internal';

/** Wire point reference used by `SyncServerAgentHost.setPresence`. */
export type SyncServerAgentPresencePoint = Readonly<{
  id: string;
  offset: number;
  root?: string;
}>;

/** Wire selection reference used by `SyncServerAgentHost.setPresence`. */
export type SyncServerAgentPresenceSelection = Readonly<{
  anchor: SyncServerAgentPresencePoint;
  focus: SyncServerAgentPresencePoint;
}>;

/** Ephemeral non-socket presence payload passed to `SyncServerAgentHost.setPresence`. */
export type SyncServerAgentPresenceInput = Readonly<{
  epoch?: string;
  followPeerId?: string;
  meta?: Readonly<Record<string, unknown>>;
  pointer?: Readonly<{
    surface?: string;
    x: number;
    y: number;
  }>;
  reservation?: Readonly<Record<string, unknown>>;
  selection?: SyncServerAgentPresenceSelection | null;
  ttlMs?: number;
  version?: number;
  viewport?: Readonly<Record<string, unknown>>;
}>;

/** Optional lease slot options passed to `SyncServerAgentHost.setPresence`. */
export type SyncServerAgentPresenceOptions = Readonly<{
  expectedGeneration?: number;
  leaseId?: string;
}>;

/** Grant passed to `SyncServerAgentHost` for every server-side agent turn. */
export type SyncServerAgentGrant = Readonly<{
  access: 'edit' | 'suggest';
  actor: string;
  decide: boolean;
  delegatedActors?: ReadonlyArray<
    | string
    | Readonly<{ access?: 'edit' | 'suggest'; actor: string }>
    | Readonly<{ access?: 'edit' | 'suggest'; prefix: string }>
  >;
  expiresAt?: number;
  meta?: Readonly<Record<string, unknown>>;
}>;

/** Minimal server receipt shape inspected by `createSyncServerAgent`. */
export type SyncServerAgentReceipt = Readonly<{
  code?: string;
  epoch?: string;
  reason?: string;
  seq?: number;
  status: string;
  version?: number;
  writer?: string;
}>;

/** Turn outcome shape returned by `createSyncServer().run(...)`. */
export type SyncServerAgentRunResult<T> =
  | Readonly<{
      duplicate?: false;
      epoch?: string;
      ok: true;
      receipt: SyncServerAgentReceipt | null;
      revision?: number;
      value: T;
      version?: number;
    }>
  | Readonly<{
      duplicate: true;
      epoch: string;
      ok: true;
      receipt: SyncServerAgentReceipt;
      revision?: number;
      version: number;
    }>
  | Readonly<{
      epoch?: string;
      ok: false;
      receipt: SyncServerAgentReceipt;
      revision?: number;
    }>;

/** Per-turn budget and soft-reservation enforcement options forwarded to `SyncServerAgentHost.run`. */
export type SyncServerAgentTurnOptions = Readonly<{
  budget?: MutationBudget;
  respectReservations?: boolean | Readonly<{ leaseId?: string }>;
}>;

/**
 * Structural sync server contract satisfied by `createSyncServer` from
 * `platejs/sync/server`.
 */
export type SyncServerAgentHost = Readonly<{
  run: <T>(
    name: string,
    grant: SyncServerAgentGrant,
    fn: (view: Editor) => T,
    options?: SyncServerAgentTurnOptions
  ) => Promise<SyncServerAgentRunResult<T>>;
  setPresence?: (
    name: string,
    grant: SyncServerAgentGrant,
    presence: SyncServerAgentPresenceInput | null,
    options?: SyncServerAgentPresenceOptions
  ) => Promise<unknown>;
}>;

/** Configuration for `createSyncServerAgent`. */
export type SyncServerAgentOptions = Readonly<{
  access?: EditorAgentAccess;
  allow?: EditorAgentOptions['allow'];
  allowRemoteMediaUrl?: EditorAgentOptions['allowRemoteMediaUrl'];
  authorId: string;
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
  /** Optional deterministic per-turn mutation ceiling forwarded to `server.run`. */
  budget?: MutationBudget;
  editorId?: string;
  /** Optional monotonic generation CAS fence forwarded to `server.setPresence`. */
  expectedGeneration?: number;
  expiresAt?: number;
  /** Optional 1-hop peer follow target forwarded to `server.setPresence`. */
  followPeerId?: string;
  grantMeta?: Readonly<Record<string, unknown>>;
  idempotencyStore?: EditorIdempotencyStore;
  ink?: boolean;
  /** Optional presence lease slot id and TTL forwarded to `server.setPresence`. */
  lease?: Readonly<{ id?: string; ttlMs?: number }>;
  lens: AIVisibilityLens;
  onTrace?: (event: EditorAgentTraceEvent) => void;
  prefix?: string;
  /** Optional soft block/range reservation forwarded to `server.setPresence`. */
  reservation?: Readonly<Record<string, unknown>>;
  /** When `true`, turns refuse with `'stale'` if touching blocks exclusively reserved by another peer's lease. */
  respectReservations?: boolean;
  room: string;
  root?: RootKey;
  /** Optional collaborative viewport forwarded to `server.setPresence`. */
  viewport?: Readonly<Record<string, unknown>>;
}>;

type EphemeralSyncRuntime = Readonly<{
  agent: EditorAgent;
  checkReplayWrite: (
    shortName: ShortToolName,
    input: Readonly<Record<string, unknown>>
  ) => EditorToolErrorResult | null;
  executeSync: (
    shortName: Exclude<ShortToolName, 'comment'>,
    input: Readonly<Record<string, unknown>>,
    forcedAccess?: EditorAgentAccess
  ) => EditorToolResult;
}>;

export type SyncServerAgentRuntimeDeps = Readonly<{
  createRuntime: (
    editor: Editor,
    options: EditorAgentOptions,
    runtimeConfig?: Readonly<{ ephemeral?: boolean }>
  ) => EphemeralSyncRuntime;
  findBlockById: (
    editor: Editor,
    id: string
  ) => readonly [Element, Path] | null;
  getEditorTools: (
    options?: GetEditorToolsOptions
  ) => readonly EditorToolDefinition[];
  validateAccess: (access: unknown) => EditorAgentAccess;
  validatePrefix: (prefix: string) => string;
  validateToolInput: (
    shortName: ShortToolName,
    input: Readonly<Record<string, unknown>>,
    editorId?: string,
    blocks?: Readonly<Record<string, EditorBlockToolSchema>>
  ) => string | null;
}>;

const PER_TURN_FRESH_LENS = defineLens({});

const mapSyncRefusalCode = (reason?: string): EditorToolErrorCode => {
  switch (reason) {
    case 'expired':
    case 'grant':
    case 'policy':
    case 'unauthorized': {
      return 'denied';
    }
    case 'ahead':
    case 'epoch':
    case 'lease':
    case 'lost':
    case 'room-head': {
      return 'stale';
    }
    default: {
      return 'invalid';
    }
  }
};

export const createSyncServerAgentInternal = (
  deps: SyncServerAgentRuntimeDeps,
  server: SyncServerAgentHost,
  options: SyncServerAgentOptions
): EditorAgent => {
  if (
    typeof options.authorId !== 'string' ||
    options.authorId.trim().length === 0
  ) {
    throw new TypeError('createSyncServerAgent requires a non-empty authorId.');
  }
  if (typeof options.room !== 'string' || options.room.trim().length === 0) {
    throw new TypeError('createSyncServerAgent requires a non-empty room.');
  }
  if (!isAIVisibilityLens(options.lens)) {
    throw new TypeError(
      'createSyncServerAgent requires lens to be "allow-all" or an EditorLens.'
    );
  }

  const access = deps.validateAccess(options.access);
  const { authorId, lens, room, root } = options;
  const inkEnabled = Boolean(options.ink);
  const prefix = deps.validatePrefix(options.prefix ?? DEFAULT_PREFIX);
  const leaseId = sanitizeLeaseId(options.lease?.id ?? options.editorId);
  const leaseTtlMs = options.lease?.ttlMs;
  const presenceOptions: SyncServerAgentPresenceOptions = Object.freeze({
    ...(options.expectedGeneration !== undefined
      ? { expectedGeneration: options.expectedGeneration }
      : {}),
    leaseId,
  });
  const runTurnOptions: SyncServerAgentTurnOptions | undefined =
    options.budget !== undefined || options.respectReservations === true
      ? Object.freeze({
          ...(options.budget === undefined ? {} : { budget: options.budget }),
          ...(options.respectReservations === true
            ? { respectReservations: Object.freeze({ leaseId }) }
            : {}),
        })
      : undefined;
  const tools = deps.getEditorTools({
    access,
    ...(options.blocks !== undefined ? { blocks: options.blocks } : {}),
    comments: false,
    ink: inkEnabled,
    prefix,
  });
  const suggestTools =
    access === 'suggest'
      ? tools
      : deps.getEditorTools({
          access: 'suggest',
          ...(options.blocks !== undefined ? { blocks: options.blocks } : {}),
          comments: false,
          ink: inkEnabled,
          prefix,
        });
  const idempotencyStore =
    options.idempotencyStore ?? createDefaultIdempotencyStore();
  const fixedGrant: SyncServerAgentGrant = Object.freeze({
    access,
    actor: authorId,
    decide: false,
    ...(options.expiresAt === undefined
      ? {}
      : { expiresAt: options.expiresAt }),
    ...(options.grantMeta === undefined ? {} : { meta: options.grantMeta }),
  });
  const fixedSuggestGrant: SyncServerAgentGrant =
    access === 'suggest'
      ? fixedGrant
      : Object.freeze({
          ...fixedGrant,
          access: 'suggest',
        });

  let disposed = false;
  let lastConfirmedEpoch: string | undefined;
  let lastConfirmedVersion: number | undefined;
  let cachedPresence: EditorAgentPresence | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const presenceListeners = new Set<() => void>();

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

  const pushServerPresence = (
    payload: SyncServerAgentPresenceInput | null
  ): Promise<void> => {
    if (!server.setPresence) return Promise.resolve();

    const enrichedPayload =
      payload === null
        ? null
        : {
            ...(options.followPeerId !== undefined
              ? { followPeerId: options.followPeerId }
              : {}),
            ...(options.reservation !== undefined
              ? { reservation: options.reservation }
              : {}),
            ...(leaseTtlMs !== undefined ? { ttlMs: leaseTtlMs } : {}),
            ...(options.viewport !== undefined
              ? { viewport: options.viewport }
              : {}),
            ...payload,
          };

    return server
      .setPresence(room, fixedGrant, enrichedPayload, presenceOptions)
      .then(
        () => undefined,
        () => undefined
      );
  };

  const clearOuterPresence = (notifyServer: boolean) => {
    clearIdleTimer();
    const hadPresence = cachedPresence !== null;

    cachedPresence = null;
    if (notifyServer) {
      void pushServerPresence(null);
    }
    if (hadPresence) {
      notifyPresenceListeners();
    }
  };

  const updateOuterPresence = (
    state: EditorAgentPresenceState,
    selection: Range | null,
    label?: string,
    tool?: string
  ): Readonly<Record<string, unknown>> => {
    clearIdleTimer();
    const meta = buildPresenceMeta(state, label, tool);

    cachedPresence = Object.freeze({
      actor: authorId,
      meta,
      selection: selection ? withRangeRoot(selection, root) : null,
      state,
    });
    notifyPresenceListeners();

    const ttlMs =
      state === 'idle' ? PRESENCE_IDLE_TTL_MS : PRESENCE_ACTIVE_TTL_MS;

    idleTimer = setTimeout(() => {
      idleTimer = null;
      clearOuterPresence(true);
    }, ttlMs);

    return meta;
  };

  const setPresence = (
    next: Readonly<{
      label?: string;
      selection: Range | null;
      state: EditorAgentPresenceState;
    }> | null
  ) => {
    if (disposed) return;

    if (next === null) {
      clearOuterPresence(true);

      return;
    }

    const meta = updateOuterPresence(next.state, next.selection, next.label);

    void pushServerPresence({
      ...(lastConfirmedEpoch !== undefined
        ? { epoch: lastConfirmedEpoch }
        : {}),
      meta,
      selection: null,
      ...(lastConfirmedVersion !== undefined
        ? { version: lastConfirmedVersion }
        : {}),
    });
  };

  const makeStatelessError = (
    code: EditorToolErrorCode,
    reason: string,
    preRevision = '',
    postRevision = preRevision,
    policyCode?: string
  ): EditorToolErrorResult =>
    Object.freeze({
      code,
      ok: false,
      ...(policyCode === undefined ? {} : { policyCode }),
      postRevision,
      preRevision,
      reason,
    });

  const createEphemeralRuntime = (
    roomView: Editor,
    effectiveAccess: EditorAgentAccess
  ) => {
    const targetEditor =
      root !== undefined ? createEditorView(roomView, { root }) : roomView;
    // Mint a fresh lens handle per server turn so live external ACL revocations
    // re-evaluate immediately instead of reusing a cached LensSession across turns.
    const turnLens =
      lens === 'allow-all' ? lens : composeLenses(lens, PER_TURN_FRESH_LENS);
    const runtime = deps.createRuntime(
      targetEditor,
      {
        access: effectiveAccess,
        ...(options.allowRemoteMediaUrl
          ? { allowRemoteMediaUrl: options.allowRemoteMediaUrl }
          : {}),
        authorId,
        ...(options.blocks !== undefined ? { blocks: options.blocks } : {}),
        ...(options.budget !== undefined ? { budget: options.budget } : {}),
        comments: false,
        ...(options.editorId !== undefined
          ? { editorId: options.editorId }
          : {}),
        ink: inkEnabled,
        lens: turnLens,
        prefix,
      },
      { ephemeral: true }
    );

    return { runtime, targetEditor };
  };

  const dispatcher = createAgentDispatcher({
    access,
    ...(options.allow ? { allow: options.allow } : {}),
    authorId,
    buildIdempotencyKey: ({
      effectiveAccess,
      effectiveDelivery,
      idempotencyKey,
      input,
      name,
      shortName,
    }) => {
      const scopeKey = options.editorId ?? `sync:${room}`;
      const rootScope = root ?? 'main';
      const modeScope =
        shortName === 'edit'
          ? `${effectiveAccess}:${effectiveDelivery}`
          : effectiveAccess;

      return {
        cacheKey: `${scopeKey}:${rootScope}:${authorId}:${name}:${modeScope}:${idempotencyKey}`,
        payloadHash: hashString(
          canonicalJson({
            effectiveAccess,
            ...(shortName === 'edit' ? { effectiveDelivery } : {}),
            input,
            name,
            room,
            rootScope,
            scopeKey,
          })
        ),
      };
    },
    checkReplay: async ({
      effectiveAccess,
      input,
      name,
      shortName,
      signal,
      tool,
    }) => {
      if (!tool.writes) return null;

      const grantForCall =
        effectiveAccess === 'suggest' ? fixedSuggestGrant : fixedGrant;
      const probe = await server.run<EditorToolErrorResult | null>(
        room,
        grantForCall,
        (roomView) => {
          if (disposed || signal?.aborted) {
            return makeStatelessError(
              'aborted',
              disposed
                ? 'Sync server agent has been disposed.'
                : 'Tool execution was aborted.'
            );
          }

          const { runtime } = createEphemeralRuntime(roomView, effectiveAccess);

          try {
            return runtime.checkReplayWrite(shortName, input);
          } finally {
            runtime.agent.dispose();
          }
        }
      );

      if (!probe.ok) {
        const { code: policyCode, reason } = probe.receipt;

        return makeStatelessError(
          mapSyncRefusalCode(reason),
          `Sync server refused "${name}" (${reason ?? probe.receipt.status}).`,
          '',
          '',
          policyCode
        );
      }
      if (probe.duplicate) {
        return makeStatelessError(
          mapSyncRefusalCode('lost'),
          `Sync server returned a duplicate turn receipt for "${name}".`,
          '',
          ''
        );
      }

      return probe.value;
    },
    disposedMessage: 'Sync server agent has been disposed.',
    ...(options.editorId !== undefined ? { editorId: options.editorId } : {}),
    execute: async ({ effectiveAccess, input, name, shortName, signal }) => {
      const grantForCall =
        effectiveAccess === 'suggest' ? fixedSuggestGrant : fixedGrant;

      type RunOutput = Readonly<{
        presenceRange: Range | null;
        presenceState: EditorAgentPresenceState | null;
        presenceTool?: string;
        result: EditorToolResult;
        wireSelection: SyncServerAgentPresenceSelection | null;
      }>;

      const outcome = await server.run<RunOutput>(
        room,
        grantForCall,
        (roomView) => {
          if (disposed || signal?.aborted) {
            return {
              presenceRange: null,
              presenceState: null,
              result: makeStatelessError(
                'aborted',
                disposed
                  ? 'Sync server agent has been disposed.'
                  : 'Tool execution was aborted.'
              ),
              wireSelection: null,
            };
          }

          const { runtime, targetEditor } = createEphemeralRuntime(
            roomView,
            effectiveAccess
          );

          try {
            const toolResult = runtime.executeSync(
              shortName as Exclude<ShortToolName, 'comment'>,
              input,
              effectiveAccess
            );

            let nextPresenceState: EditorAgentPresenceState | null = null;
            let nextPresenceTool: string | undefined;
            let targetBlockId: string | undefined;
            let placement: 'end' | 'start' = 'start';

            if (toolResult.ok) {
              if (toolResult.kind === 'read') {
                nextPresenceState = 'reading';
                targetBlockId = toolResult.blocks[0]?.id;
              } else if (toolResult.kind === 'find') {
                nextPresenceState = 'reading';
                targetBlockId = toolResult.matches[0]?.blockId;
              } else if (toolResult.kind === 'ink') {
                nextPresenceState = 'reading';
                nextPresenceTool = 'read_ink';
                targetBlockId = toolResult.passages[0]?.blockId;
              } else if (toolResult.kind === 'write') {
                nextPresenceState = 'writing';
                placement = 'end';
                for (
                  let i = toolResult.affectedBlockIds.length - 1;
                  i >= 0;
                  i -= 1
                ) {
                  const candidate = toolResult.affectedBlockIds[i];

                  if (
                    candidate &&
                    deps.findBlockById(targetEditor, candidate)
                  ) {
                    targetBlockId = candidate;
                    break;
                  }
                }
              }
            }

            let presenceRange: Range | null = null;
            let wireSelection: SyncServerAgentPresenceSelection | null = null;

            if (nextPresenceState !== null && targetBlockId) {
              const confinedTarget = tryResolveAILensView(
                targetEditor,
                lens,
                'createSyncServerAgent'
              );
              const visibleInLens =
                confinedTarget !== null &&
                deps.findBlockById(confinedTarget, targetBlockId) !== null;
              // Encode wire selection from `targetEditor` (roomView coordinates), never lens coordinates.
              const roomEntry = visibleInLens
                ? deps.findBlockById(targetEditor, targetBlockId)
                : null;

              if (roomEntry) {
                presenceRange = resolveBlockPresenceRange(
                  targetEditor,
                  roomEntry[1],
                  placement,
                  root
                );
                if (presenceRange) {
                  wireSelection = encodeRangeToWireSelection(
                    snapshotEditorJsonValue(
                      roomView.read.value(),
                      'Sync server agent presence'
                    ),
                    presenceRange,
                    root
                  );
                }
              }
            }

            return {
              presenceRange,
              presenceState: nextPresenceState,
              ...(nextPresenceTool !== undefined
                ? { presenceTool: nextPresenceTool }
                : {}),
              result: toolResult,
              wireSelection,
            };
          } finally {
            runtime.agent.dispose();
          }
        },
        runTurnOptions
      );

      let result: EditorToolResult;

      if (!outcome.ok) {
        const { code: policyCode, reason } = outcome.receipt;

        result = makeStatelessError(
          mapSyncRefusalCode(reason),
          `Sync server refused "${name}" (${reason ?? outcome.receipt.status}).`,
          '',
          '',
          policyCode
        );
      } else if (outcome.duplicate) {
        result = makeStatelessError(
          mapSyncRefusalCode('lost'),
          `Sync server returned a duplicate turn receipt for "${name}".`,
          '',
          ''
        );
      } else {
        ({ result } = outcome.value);

        const settledEpoch = outcome.epoch ?? outcome.receipt?.epoch;
        const settledVersion = outcome.receipt?.version ?? outcome.version;

        if (settledEpoch !== undefined) {
          lastConfirmedEpoch = settledEpoch;
        }
        if (settledVersion !== undefined) {
          lastConfirmedVersion = settledVersion;
        }

        if (outcome.value.presenceState !== null && !disposed) {
          const meta = updateOuterPresence(
            outcome.value.presenceState,
            outcome.value.presenceRange,
            undefined,
            outcome.value.presenceTool
          );

          await pushServerPresence({
            ...(lastConfirmedEpoch !== undefined
              ? { epoch: lastConfirmedEpoch }
              : {}),
            meta,
            selection: outcome.value.wireSelection,
            ...(lastConfirmedVersion !== undefined
              ? { version: lastConfirmedVersion }
              : {}),
          });
        }
      }

      return {
        cacheable: outcome.ok,
        result,
      };
    },
    idempotencyStore,
    isDisposed: () => disposed,
    makeError: (code, reason) => makeStatelessError(code, reason),
    ...(options.onTrace ? { onTrace: options.onTrace } : {}),
    prefix,
    tools,
    validateInput: (shortName, input, editorId) =>
      deps.validateToolInput(shortName, input, editorId, options.blocks),
  });

  const agent: EditorAgent = Object.freeze({
    access,
    authorId,
    comments: false,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      clearOuterPresence(true);
      presenceListeners.clear();
    },
    ...(options.editorId !== undefined ? { editorId: options.editorId } : {}),
    execute: dispatcher.execute,
    ink: inkEnabled,
    prefix,
    presence: () => cachedPresence,
    setPresence,
    subscribePresence: (listener: () => void) => {
      presenceListeners.add(listener);

      return () => {
        presenceListeners.delete(listener);
      };
    },
    tools,
  });

  bindConfinedSuggestAgent(agent, {
    executeSuggest: dispatcher.executeSuggest,
    tools: suggestTools,
  });

  return agent;
};
