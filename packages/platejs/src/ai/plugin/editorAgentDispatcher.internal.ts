import type {
  EditorAgent,
  EditorAgentAccess,
  EditorAgentExecuteOptions,
  EditorAgentOptions,
  EditorAgentTraceEvent,
  EditorIdempotencyEntry,
  EditorIdempotencyStore,
  EditorToolCall,
  EditorToolDefinition,
  EditorToolErrorCode,
  EditorToolErrorResult,
  EditorToolResult,
} from './editorAgentTypes.internal';

type ConfinedSuggestBinding = Readonly<{
  executeSuggest: (
    name: string,
    input: Readonly<Record<string, unknown>>,
    options?: EditorAgentExecuteOptions
  ) => Promise<EditorToolResult>;
  tools: readonly EditorToolDefinition[];
}>;

const CONFINED_SUGGEST_BINDINGS = new WeakMap<
  EditorAgent,
  ConfinedSuggestBinding
>();

export const bindConfinedSuggestAgent = (
  agent: EditorAgent,
  binding: ConfinedSuggestBinding
): void => {
  CONFINED_SUGGEST_BINDINGS.set(agent, binding);
};

export const readConfinedSuggestAgent = (
  agent: EditorAgent
): ConfinedSuggestBinding | null =>
  CONFINED_SUGGEST_BINDINGS.get(agent) ?? null;

export type ShortToolName =
  | 'comment'
  | 'edit'
  | 'find'
  | 'list_comments'
  | 'list_suggestions'
  | 'read'
  | 'read_ink'
  | 'set_ink_digitized'
  | 'withdraw_suggestion';

export type EditDelivery = 'direct' | 'suggest';

export const resolveEditDelivery = (
  effectiveAccess: EditorAgentAccess,
  delivery: unknown
):
  | Readonly<{ delivery: EditDelivery; ok: true }>
  | Readonly<{ ok: false; reason: string }> => {
  if (effectiveAccess === 'suggest' && delivery === 'direct') {
    return {
      ok: false,
      reason: 'Direct edits require access: "edit".',
    };
  }

  return {
    delivery:
      effectiveAccess === 'edit' && delivery !== 'suggest'
        ? 'direct'
        : 'suggest',
    ok: true,
  };
};

export const DEFAULT_PREFIX = 'editor';
const DEFAULT_IDEMPOTENCY_CAPACITY = 256;
export const PRESENCE_ACTIVE_TTL_MS = 30_000;
export const PRESENCE_IDLE_TTL_MS = 10_000;

export const createDefaultIdempotencyStore = (): EditorIdempotencyStore => {
  const entries = new Map<string, EditorIdempotencyEntry>();

  return {
    get: (key) => entries.get(key),
    set: (key, entry) => {
      if (entries.has(key)) entries.delete(key);
      entries.set(key, entry);

      while (entries.size > DEFAULT_IDEMPOTENCY_CAPACITY) {
        const oldest = entries.keys().next().value;

        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
  };
};

export const hashString = (input: string): string => {
  let hash = 0x81_1c_9d_c5;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }

  return (hash >>> 0).toString(16).padStart(8, '0');
};

type AgentDispatchContext = Readonly<{
  effectiveAccess: EditorAgentAccess;
  effectiveDelivery: EditDelivery;
  input: Readonly<Record<string, unknown>>;
  name: string;
  shortName: ShortToolName;
  signal?: AbortSignal;
  tool: EditorToolDefinition;
}>;

type AgentDispatchOutcome = Readonly<{
  cacheable: boolean;
  result: EditorToolResult;
}>;

export type AgentDispatcherHost = Readonly<{
  access: EditorAgentAccess;
  allow?: EditorAgentOptions['allow'];
  authorId: string;
  buildIdempotencyKey: (
    ctx: AgentDispatchContext & Readonly<{ idempotencyKey: string }>
  ) => Readonly<{ cacheKey: string; payloadHash: string }>;
  checkReplay: (
    ctx: AgentDispatchContext
  ) => EditorToolErrorResult | null | Promise<EditorToolErrorResult | null>;
  disposedMessage: string;
  editorId?: string;
  execute: (ctx: AgentDispatchContext) => Promise<AgentDispatchOutcome>;
  idempotencyStore: EditorIdempotencyStore;
  isDisposed: () => boolean;
  makeError: (
    code: EditorToolErrorCode,
    reason: string,
    preRevision?: string
  ) => EditorToolErrorResult;
  onTrace?: (event: EditorAgentTraceEvent) => void;
  prefix: string;
  readRevision?: () => string;
  tools: readonly EditorToolDefinition[];
  validateInput: (
    shortName: ShortToolName,
    input: Readonly<Record<string, unknown>>,
    editorId?: string
  ) => string | null;
}>;

const MAX_TRACE_SUMMARY_CHARS = 160;
const MAX_TRACE_INPUT_KEYS = 24;
const MAX_TRACE_KEY_CHARS = 64;
const MAX_TRACE_TOOL_CHARS = 128;
const MAX_TRACE_REASON_CHARS = 512;
const MAX_TRACE_AFFECTED_BLOCKS = 32;

const truncateTraceText = (text: string, maxChars: number): string =>
  text.length > maxChars ? text.slice(0, maxChars) : text;

const extractTraceInputKeys = (input: unknown): readonly string[] => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return Object.freeze([]);
  }

  return Object.freeze(
    Object.keys(input)
      .toSorted()
      .slice(0, MAX_TRACE_INPUT_KEYS)
      .map((key) => truncateTraceText(key, MAX_TRACE_KEY_CHARS))
  );
};

const extractTraceSummary = (input: unknown): string | undefined => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return undefined;
  }

  const rawReason = (input as Record<string, unknown>).reason;

  if (typeof rawReason !== 'string') return undefined;

  const trimmed = rawReason.trim();

  if (trimmed.length === 0) return undefined;

  return truncateTraceText(trimmed, MAX_TRACE_SUMMARY_CHARS);
};

const emitTraceSafe = (
  onTrace: AgentDispatcherHost['onTrace'],
  event: EditorAgentTraceEvent
): void => {
  if (!onTrace) return;

  try {
    const invoke: (traceEvent: EditorAgentTraceEvent) => unknown = onTrace;
    const returned = invoke(Object.freeze(event));

    if (
      returned !== null &&
      (typeof returned === 'object' || typeof returned === 'function') &&
      typeof (returned as PromiseLike<unknown>).then === 'function'
    ) {
      void Promise.resolve(returned).catch(() => {
        // Async trace observer rejections must never surface as unhandled rejections.
      });
    }
  } catch {
    // Trace observers must never interrupt tool execution or presence cleanup.
  }
};

const buildTerminalTrace = (
  actor: string,
  tool: string,
  inputKeys: readonly string[],
  summary: string | undefined,
  startedAt: number,
  result: EditorToolResult
): EditorAgentTraceEvent => {
  const now = Date.now();
  const durationMs = Math.max(0, now - startedAt);
  const safeTool = truncateTraceText(tool, MAX_TRACE_TOOL_CHARS);

  if (result.ok) {
    const affectedBlockIds =
      result.kind === 'write' && result.affectedBlockIds.length > 0
        ? Object.freeze(
            result.affectedBlockIds
              .slice(0, MAX_TRACE_AFFECTED_BLOCKS)
              .map((id) => truncateTraceText(id, MAX_TRACE_KEY_CHARS))
          )
        : undefined;

    return {
      actor,
      ...(affectedBlockIds ? { affectedBlockIds } : {}),
      ...(result.kind === 'write' && result.changeId
        ? { changeId: result.changeId }
        : {}),
      durationMs,
      inputKeys,
      status: 'done',
      ...(summary ? { summary } : {}),
      ...(result.kind === 'write' && result.threadId
        ? { threadId: result.threadId }
        : {}),
      tool: safeTool,
      ts: now,
    };
  }

  return {
    actor,
    durationMs,
    errorCode: result.code,
    inputKeys,
    ...(result.policyCode ? { policyCode: result.policyCode } : {}),
    reason: truncateTraceText(result.reason, MAX_TRACE_REASON_CHARS),
    status: result.code === 'denied' ? 'denied' : 'error',
    ...(summary ? { summary } : {}),
    tool: safeTool,
    ts: now,
  };
};

export const createAgentDispatcher = (host: AgentDispatcherHost) => {
  const shortNameByTool = new Map<string, ShortToolName>();
  const toolByName = new Map<string, EditorToolDefinition>();

  for (const tool of host.tools) {
    toolByName.set(tool.name, tool);
    shortNameByTool.set(
      tool.name,
      tool.name.slice(host.prefix.length + 1) as ShortToolName
    );
  }

  let turnTail: Promise<void> = Promise.resolve();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = turnTail.then(fn);

    turnTail = run.then(
      () => undefined,
      () => undefined
    );

    return run;
  };

  const executeSerialized = async (
    name: string,
    input: Readonly<Record<string, unknown>>,
    executeOptions?: EditorAgentExecuteOptions,
    forcedAccess?: EditorAgentAccess
  ): Promise<EditorToolResult> => {
    const startedAt = Date.now();
    const safeTool = truncateTraceText(
      typeof name === 'string' ? name : String(name),
      MAX_TRACE_TOOL_CHARS
    );
    const inputKeys = host.onTrace ? extractTraceInputKeys(input) : [];
    const summary = host.onTrace ? extractTraceSummary(input) : undefined;

    emitTraceSafe(host.onTrace, {
      actor: host.authorId,
      inputKeys,
      status: 'running',
      ...(summary ? { summary } : {}),
      tool: safeTool,
      ts: startedAt,
    });

    try {
      const result = await executeSerializedInner(
        name,
        input,
        executeOptions,
        forcedAccess
      );

      emitTraceSafe(
        host.onTrace,
        buildTerminalTrace(
          host.authorId,
          safeTool,
          inputKeys,
          summary,
          startedAt,
          result
        )
      );

      return result;
    } catch (error) {
      const now = Date.now();

      emitTraceSafe(host.onTrace, {
        actor: host.authorId,
        durationMs: Math.max(0, now - startedAt),
        errorCode: 'invalid',
        inputKeys,
        reason: 'Tool execution failed.',
        status: 'error',
        ...(summary ? { summary } : {}),
        tool: safeTool,
        ts: now,
      });

      throw error;
    }
  };

  const executeSerializedInner = async (
    name: string,
    input: Readonly<Record<string, unknown>>,
    executeOptions?: EditorAgentExecuteOptions,
    forcedAccess?: EditorAgentAccess
  ): Promise<EditorToolResult> => {
    const preRevision = host.readRevision?.();
    const signal = executeOptions?.signal;
    const effectiveAccess = forcedAccess ?? host.access;

    if (host.isDisposed() || signal?.aborted) {
      return host.makeError(
        'aborted',
        host.isDisposed()
          ? host.disposedMessage
          : 'Tool execution was aborted.',
        preRevision
      );
    }

    const tool = toolByName.get(name);
    const shortName = shortNameByTool.get(name);

    if (!tool || !shortName) {
      return host.makeError(
        'invalid',
        `No step ran: unknown tool "${name}".`,
        preRevision
      );
    }

    const validationError = host.validateInput(shortName, input, host.editorId);

    if (validationError) {
      return host.makeError('invalid', validationError, preRevision);
    }

    let effectiveDelivery: EditDelivery = 'suggest';

    if (shortName === 'edit') {
      const resolvedDelivery = resolveEditDelivery(
        effectiveAccess,
        input.delivery
      );

      if (!resolvedDelivery.ok) {
        return host.makeError('denied', resolvedDelivery.reason, preRevision);
      }

      effectiveDelivery = resolvedDelivery.delivery;
    }

    if (host.allow) {
      const call: EditorToolCall = Object.freeze({
        ...(host.editorId !== undefined ? { editorId: host.editorId } : {}),
        input,
        name,
        readOnly: tool.readOnly,
        writes: tool.writes,
      });

      const allowed = await host.allow(call, signal ? { signal } : {});

      if (host.isDisposed() || signal?.aborted) {
        return host.makeError(
          'aborted',
          'Tool execution was aborted.',
          preRevision
        );
      }

      if (!allowed) {
        return host.makeError(
          'denied',
          `Tool call "${name}" was denied by allow policy.`,
          preRevision
        );
      }
    }

    if (host.isDisposed() || signal?.aborted) {
      return host.makeError(
        'aborted',
        'Tool execution was aborted.',
        preRevision
      );
    }

    const ctx: AgentDispatchContext = {
      effectiveAccess,
      effectiveDelivery,
      input,
      name,
      shortName,
      ...(signal ? { signal } : {}),
      tool,
    };

    const liveRevision = host.readRevision?.();
    const idempotencyKey =
      tool.writes &&
      typeof executeOptions?.idempotencyKey === 'string' &&
      executeOptions.idempotencyKey.length > 0
        ? executeOptions.idempotencyKey
        : undefined;

    let cacheKey: string | undefined;
    let payloadHash: string | undefined;

    if (idempotencyKey) {
      ({ cacheKey, payloadHash } = host.buildIdempotencyKey({
        ...ctx,
        idempotencyKey,
      }));

      const cached = await host.idempotencyStore.get(cacheKey);

      if (host.isDisposed() || signal?.aborted) {
        return host.makeError(
          'aborted',
          'Tool execution was aborted.',
          liveRevision
        );
      }

      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          return host.makeError(
            'conflict',
            `Idempotency key "${idempotencyKey}" was already used with a different payload.`,
            host.readRevision?.()
          );
        }

        const replayError = await host.checkReplay(ctx);

        if (host.isDisposed() || signal?.aborted) {
          return host.makeError(
            'aborted',
            'Tool execution was aborted.',
            host.readRevision?.()
          );
        }

        if (replayError) {
          return replayError;
        }

        return cached.result;
      }
    }

    const outcome = await host.execute(ctx);

    if (
      cacheKey &&
      payloadHash &&
      outcome.cacheable &&
      outcome.result.code !== 'aborted'
    ) {
      await host.idempotencyStore.set(cacheKey, {
        payloadHash,
        result: outcome.result,
      });
    }

    return outcome.result;
  };

  return {
    execute: (
      name: string,
      input: Readonly<Record<string, unknown>>,
      executeOptions?: EditorAgentExecuteOptions
    ): Promise<EditorToolResult> =>
      enqueue(() => executeSerialized(name, input, executeOptions)),
    executeSuggest: (
      name: string,
      input: Readonly<Record<string, unknown>>,
      executeOptions?: EditorAgentExecuteOptions
    ): Promise<EditorToolResult> =>
      enqueue(() => executeSerialized(name, input, executeOptions, 'suggest')),
  };
};
