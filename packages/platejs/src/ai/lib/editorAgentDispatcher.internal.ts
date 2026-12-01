import type {
  EditorAgentAccess,
  EditorAgentExecuteOptions,
  EditorAgentOptions,
  EditorIdempotencyEntry,
  EditorIdempotencyStore,
  EditorToolCall,
  EditorToolDefinition,
  EditorToolErrorCode,
  EditorToolErrorResult,
  EditorToolResult,
} from './editorAgent';

export type ShortToolName =
  | 'comment'
  | 'debug_inspect'
  | 'edit'
  | 'find'
  | 'list_comments'
  | 'list_suggestions'
  | 'read'
  | 'read_ink'
  | 'set_ink_digitized'
  | 'withdraw_suggestion';

export type EditDelivery = 'direct' | 'suggest';

export const DEFAULT_PREFIX = 'editor';
export const DEFAULT_IDEMPOTENCY_CAPACITY = 256;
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

export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }

  const keys = Object.keys(value).toSorted();
  const record = value as Readonly<Record<string, unknown>>;

  return `{${keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
};

export const hashString = (input: string): string => {
  let hash = 0x81_1c_9d_c5;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }

  return (hash >>> 0).toString(16).padStart(8, '0');
};

export type AgentDispatchContext = Readonly<{
  effectiveAccess: EditorAgentAccess;
  effectiveDelivery: EditDelivery;
  input: Readonly<Record<string, unknown>>;
  name: string;
  shortName: ShortToolName;
  signal?: AbortSignal;
  tool: EditorToolDefinition;
}>;

export type AgentDispatchOutcome = Readonly<{
  cacheable: boolean;
  result: EditorToolResult;
}>;

export type AgentDispatcherHost = Readonly<{
  access: EditorAgentAccess;
  allow?: EditorAgentOptions['allow'];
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
  prefix: string;
  readRevision?: () => string;
  tools: readonly EditorToolDefinition[];
  validateInput: (
    shortName: ShortToolName,
    input: Readonly<Record<string, unknown>>,
    editorId?: string
  ) => string | null;
}>;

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

    if (
      shortName === 'edit' &&
      effectiveAccess === 'suggest' &&
      input.delivery === 'direct'
    ) {
      return host.makeError(
        'denied',
        'Direct edits require access: "edit".',
        preRevision
      );
    }

    const effectiveDelivery: EditDelivery =
      shortName === 'edit' &&
      effectiveAccess === 'edit' &&
      input.delivery !== 'suggest'
        ? 'direct'
        : 'suggest';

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
