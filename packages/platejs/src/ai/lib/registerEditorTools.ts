import { canonicalJson } from './editorAgentDispatcher.internal';
import type {
  EditorAgent,
  EditorToolCall,
  EditorToolDefinition,
  EditorToolErrorResult,
} from './editorAgentTypes.internal';
import { buildEditorToolDefinitions } from './editorToolSchema.internal';
import { readConfinedSuggestAgent } from './webmcpConfinement.internal';

/** WebMCP producer context capable of registering browser-callable tools. */
export type WebMCPProducerContext = Readonly<{
  registerTool: (
    tool: Readonly<{
      annotations?: Readonly<Record<string, unknown>>;
      description: string;
      execute: (
        input: Readonly<Record<string, unknown>>,
        ctx?: Readonly<{ signal?: AbortSignal }>
      ) => Promise<unknown>;
      inputSchema: Readonly<Record<string, unknown>>;
      name: string;
      title?: string;
    }>,
    options?: Readonly<{ exposedTo?: readonly string[]; signal?: AbortSignal }>
  ) => Promise<void> | void;
}>;

/** Options for registering an `EditorAgent` against one or more WebMCP contexts. */
export type RegisterEditorToolsOptions = Readonly<{
  allow: (
    call: EditorToolCall,
    ctx: Readonly<{ signal?: AbortSignal }>
  ) => boolean | Promise<boolean>;
  exposedTo?: readonly string[];
  modelContext?:
    | WebMCPProducerContext
    | null
    | ReadonlyArray<WebMCPProducerContext | null | undefined>;
  onError?: (error: unknown) => void;
}>;

type RegisteredAgentEntry = {
  agent: EditorAgent;
  allow: RegisterEditorToolsOptions['allow'];
  controller: AbortController;
  editorId?: string;
  notified?: boolean;
  onError?: (error: unknown) => void;
};

type PrefixDispatcher = {
  blocksFingerprint: string;
  comments: boolean;
  controller: AbortController;
  entries: RegisteredAgentEntry[];
  exposedToKey: string;
  failed: boolean;
  ink: boolean;
  prefix: string;
};

const getBlocksCatalogFingerprint = (
  prefix: string,
  tools: readonly EditorToolDefinition[]
): string => {
  const editTool = tools.find((tool) => tool.name === `${prefix}_edit`);
  const properties = editTool?.inputSchema?.properties;

  if (
    !properties ||
    typeof properties !== 'object' ||
    Array.isArray(properties)
  ) {
    return '';
  }

  const blockSchema = (properties as Readonly<Record<string, unknown>>).block;

  return blockSchema === undefined ? '' : canonicalJson(blockSchema);
};

const CONTEXT_DISPATCHERS = new WeakMap<
  WebMCPProducerContext,
  Map<string, PrefixDispatcher>
>();

const normalizeExposedTo = (
  exposedTo?: readonly string[]
): Readonly<{ key: string; values?: readonly string[] }> => {
  if (exposedTo === undefined) return { key: '__default__' };

  const uniqueSorted = [...new Set(exposedTo)].toSorted();

  return {
    key: JSON.stringify(uniqueSorted),
    values: uniqueSorted,
  };
};

const isWebMCPProducerContext = (
  value: unknown
): value is WebMCPProducerContext =>
  typeof value === 'object' &&
  value !== null &&
  'registerTool' in value &&
  typeof value.registerTool === 'function';

const resolveDefaultBrowserContext = (): WebMCPProducerContext | null => {
  if (typeof document !== 'undefined') {
    const docContext: unknown = Reflect.get(document, 'modelContext');

    if (isWebMCPProducerContext(docContext)) {
      return docContext;
    }
  }

  if (typeof navigator !== 'undefined') {
    const navContext: unknown = Reflect.get(navigator, 'modelContext');

    if (isWebMCPProducerContext(navContext)) {
      return navContext;
    }
  }

  return null;
};

const resolveTargetContexts = (
  modelContext: RegisterEditorToolsOptions['modelContext']
): WebMCPProducerContext[] => {
  if (modelContext === undefined) {
    const detected = resolveDefaultBrowserContext();

    return detected ? [detected] : [];
  }

  if (modelContext === null) return [];

  const list = Array.isArray(modelContext) ? modelContext : [modelContext];
  const unique: WebMCPProducerContext[] = [];

  for (const item of list) {
    if (
      item &&
      typeof item.registerTool === 'function' &&
      !unique.includes(item)
    ) {
      unique.push(item);
    }
  }

  return unique;
};

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

const stripReadInkPngs = (result: unknown): unknown => {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    return result;
  }

  const record = result as Record<string, unknown>;

  if (
    record.ok !== true ||
    record.kind !== 'ink' ||
    !Array.isArray(record.passages)
  ) {
    return result;
  }

  let changed = false;
  const passages = record.passages.map((rawPassage) => {
    if (
      typeof rawPassage !== 'object' ||
      rawPassage === null ||
      Array.isArray(rawPassage)
    ) {
      return rawPassage;
    }

    const passage = rawPassage as Record<string, unknown>;
    const rawImage = passage.image;

    if (
      typeof rawImage !== 'object' ||
      rawImage === null ||
      Array.isArray(rawImage)
    ) {
      return rawPassage;
    }

    const imageRecord = rawImage as Record<string, unknown>;
    const hasPng =
      (typeof imageRecord.inkOnText === 'string' &&
        imageRecord.inkOnText.startsWith(PNG_DATA_URL_PREFIX)) ||
      (typeof imageRecord.inkAlone === 'string' &&
        imageRecord.inkAlone.startsWith(PNG_DATA_URL_PREFIX));

    if (!hasPng) return rawPassage;

    changed = true;
    const { inkAlone: _alone, inkOnText: _onText, ...restImage } = imageRecord;

    if (Object.keys(restImage).length === 0) {
      const { image: _droppedImage, ...restPassage } = passage;

      return Object.freeze(restPassage);
    }

    return Object.freeze({
      ...passage,
      image: Object.freeze(restImage),
    });
  });

  if (!changed) return result;

  return Object.freeze({
    ...record,
    passages: Object.freeze(passages),
  });
};

const makeReceiptError = (
  code: EditorToolErrorResult['code'],
  reason: string
): EditorToolErrorResult =>
  Object.freeze({
    code,
    ok: false,
    postRevision: '',
    preRevision: '',
    reason,
  });

const composeAbortSignal = (signals: readonly AbortSignal[]): AbortSignal => {
  const [first] = signals;

  if (signals.length === 1 && first) return first;

  if (typeof AbortSignal !== 'undefined' && 'any' in AbortSignal) {
    return AbortSignal.any([...signals]);
  }

  const fallback = new AbortController();

  for (const signal of signals) {
    if (signal.aborted) {
      fallback.abort(signal.reason);

      return fallback.signal;
    }

    signal.addEventListener('abort', () => fallback.abort(signal.reason), {
      once: true,
    });
  }

  return fallback.signal;
};

/**
 * Register an `EditorAgent`'s tool catalog with one or more WebMCP producer
 * contexts, multiplexing multiple editors that share `(modelContext, prefix)`
 * behind a single dispatcher and returning an idempotent teardown function.
 */
export const registerEditorTools = (
  agent: EditorAgent,
  options: RegisterEditorToolsOptions
): (() => void) => {
  if (typeof options.allow !== 'function') {
    throw new TypeError('registerEditorTools requires an allow callback.');
  }

  const contexts = resolveTargetContexts(options.modelContext);

  if (contexts.length === 0) {
    return () => {};
  }

  const normalizedExposed = normalizeExposedTo(options.exposedTo);
  const cleanups: Array<() => void> = [];
  let disposed = false;
  let invocationFailed = false;

  const rollbackCleanups = () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      cleanup();
    }
  };

  for (const modelContext of contexts) {
    if (invocationFailed) break;

    let prefixMap = CONTEXT_DISPATCHERS.get(modelContext);

    if (!prefixMap) {
      prefixMap = new Map<string, PrefixDispatcher>();
      CONTEXT_DISPATCHERS.set(modelContext, prefixMap);
    }

    const registeredTools =
      readConfinedSuggestAgent(agent)?.tools ??
      (agent.tools.length > 0
        ? agent.tools
        : buildEditorToolDefinitions({
            access: 'suggest',
            comments: agent.comments,
            ink: agent.ink,
            prefix: agent.prefix,
          }));
    const blocksFingerprint = getBlocksCatalogFingerprint(
      agent.prefix,
      registeredTools
    );

    const existing = prefixMap.get(agent.prefix);

    if (existing) {
      if (existing.exposedToKey !== normalizedExposed.key) {
        rollbackCleanups();
        throw new Error(
          `Cannot multiplex agent under prefix "${agent.prefix}" with mismatched exposedTo policy. Use matching exposedTo values or a distinct prefix.`
        );
      }

      if (
        existing.comments !== agent.comments ||
        existing.ink !== agent.ink ||
        existing.blocksFingerprint !== blocksFingerprint
      ) {
        rollbackCleanups();
        throw new Error(
          `Cannot multiplex agent under prefix "${agent.prefix}" with mismatched catalog options (comments/ink/blocks). Use matching catalog options or a distinct prefix.`
        );
      }

      if (
        existing.entries.length > 0 &&
        (!agent.editorId || existing.entries.some((entry) => !entry.editorId))
      ) {
        rollbackCleanups();
        throw new Error(
          `Cannot multiplex multiple editors under prefix "${agent.prefix}" without a distinct non-empty editorId on every registered agent.`
        );
      }

      if (
        agent.editorId !== undefined &&
        existing.entries.some((entry) => entry.editorId === agent.editorId)
      ) {
        rollbackCleanups();
        throw new Error(
          `Editor "${agent.editorId}" is already registered under prefix "${agent.prefix}".`
        );
      }
    }

    const entry: RegisteredAgentEntry = {
      agent,
      allow: options.allow,
      controller: new AbortController(),
      ...(agent.editorId !== undefined ? { editorId: agent.editorId } : {}),
      ...(options.onError !== undefined ? { onError: options.onError } : {}),
    };

    if (existing) {
      existing.entries.push(entry);

      let tornDown = false;
      cleanups.push(() => {
        if (tornDown) return;
        tornDown = true;
        entry.controller.abort();
        const index = existing.entries.indexOf(entry);

        if (index !== -1) existing.entries.splice(index, 1);
        if (existing.entries.length === 0) {
          existing.controller.abort();
          if (prefixMap?.get(agent.prefix) === existing) {
            prefixMap.delete(agent.prefix);
          }
        }
      });

      continue;
    }

    const dispatcher: PrefixDispatcher = {
      blocksFingerprint,
      comments: agent.comments,
      controller: new AbortController(),
      entries: [entry],
      exposedToKey: normalizedExposed.key,
      failed: false,
      ink: agent.ink,
      prefix: agent.prefix,
    };

    prefixMap.set(agent.prefix, dispatcher);

    let tornDown = false;
    cleanups.push(() => {
      if (tornDown) return;
      tornDown = true;
      entry.controller.abort();
      const index = dispatcher.entries.indexOf(entry);

      if (index !== -1) dispatcher.entries.splice(index, 1);
      if (dispatcher.entries.length === 0) {
        dispatcher.controller.abort();
        if (prefixMap?.get(agent.prefix) === dispatcher) {
          prefixMap.delete(agent.prefix);
        }
      }
    });

    const teardownDispatcher = () => {
      if (dispatcher.failed) return;
      dispatcher.failed = true;
      dispatcher.controller.abort();
      for (const active of dispatcher.entries) {
        active.controller.abort();
      }
      dispatcher.entries.length = 0;
      if (prefixMap?.get(agent.prefix) === dispatcher) {
        prefixMap.delete(agent.prefix);
      }
    };

    const failRegistration = (error: unknown) => {
      const remaining = [...dispatcher.entries];

      if (disposed && remaining.length === 0) return;

      const alreadyFailed = invocationFailed || dispatcher.failed;

      if (!disposed) {
        invocationFailed = true;
      }

      teardownDispatcher();

      if (!disposed) {
        rollbackCleanups();
        if (!alreadyFailed) {
          entry.notified = true;
          options.onError?.(error);
        }
      }

      for (const active of remaining) {
        if (active === entry || active.notified) continue;
        active.notified = true;
        active.onError?.(error);
      }
    };

    const webmcpTools =
      readConfinedSuggestAgent(agent)?.tools ??
      (blocksFingerprint
        ? registeredTools.map((def) => {
            if (def.name !== `${agent.prefix}_edit`) return def;
            const rawProps = def.inputSchema.properties;
            if (
              !rawProps ||
              typeof rawProps !== 'object' ||
              Array.isArray(rawProps) ||
              !('delivery' in rawProps)
            ) {
              return def;
            }
            const { delivery: _delivery, ...suggestProps } = rawProps as Record<
              string,
              unknown
            >;
            return Object.freeze({
              ...def,
              inputSchema: Object.freeze({
                ...def.inputSchema,
                properties: Object.freeze(suggestProps),
              }),
              title: 'Suggest document edit',
            });
          })
        : buildEditorToolDefinitions({
            access: 'suggest',
            comments: agent.comments,
            ink: agent.ink,
            prefix: agent.prefix,
          }));

    for (const tool of webmcpTools) {
      if (dispatcher.failed) break;

      const execute = async (
        rawInput: Readonly<Record<string, unknown>>,
        ctx?: Readonly<{ signal?: AbortSignal }>
      ): Promise<unknown> => {
        let targetEntry: RegisteredAgentEntry | undefined;

        try {
          const input =
            rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
              ? rawInput
              : {};
          const activeEntries = [...dispatcher.entries];

          if (activeEntries.length === 0) {
            return makeReceiptError(
              'aborted',
              'No active editor is registered for this tool.'
            );
          }

          let requestedEditorId: string | undefined;

          if (input.editorId !== undefined) {
            if (
              typeof input.editorId !== 'string' ||
              input.editorId.length === 0
            ) {
              return makeReceiptError(
                'invalid',
                'No step ran: editorId must be a non-empty string.'
              );
            }

            requestedEditorId = input.editorId;
          }

          const [sole] = activeEntries;

          if (activeEntries.length === 1 && sole) {
            if (
              requestedEditorId !== undefined &&
              sole.editorId !== requestedEditorId
            ) {
              return makeReceiptError(
                'invalid',
                sole.editorId !== undefined
                  ? `Unknown editorId "${requestedEditorId}". Active editorId: ${sole.editorId}.`
                  : `No step ran: editorId "${requestedEditorId}" is not valid for an unnamed editor agent.`
              );
            }

            targetEntry = sole;
          } else {
            const activeIds = activeEntries
              .map((item) => item.editorId)
              .filter((id): id is string => typeof id === 'string');

            if (!requestedEditorId) {
              return makeReceiptError(
                'invalid',
                `Multiple editors registered; specify editorId: ${activeIds.join(', ')}.`
              );
            }

            targetEntry = activeEntries.find(
              (item) => item.editorId === requestedEditorId
            );

            if (!targetEntry) {
              return makeReceiptError(
                'invalid',
                `Unknown editorId "${requestedEditorId}". Specify one of: ${activeIds.join(', ')}.`
              );
            }
          }

          const signals: AbortSignal[] = [
            targetEntry.controller.signal,
            dispatcher.controller.signal,
          ];

          if (ctx?.signal) signals.push(ctx.signal);

          const signal = composeAbortSignal(signals);

          if (signal.aborted) {
            return makeReceiptError('aborted', 'Tool call was aborted.');
          }

          const call: EditorToolCall = Object.freeze({
            ...(targetEntry.editorId !== undefined
              ? { editorId: targetEntry.editorId }
              : {}),
            input,
            name: tool.name,
            readOnly: tool.readOnly,
            writes: tool.writes,
          });

          const allowed = await targetEntry.allow(call, { signal });

          if (signal.aborted) {
            return makeReceiptError('aborted', 'Tool call was aborted.');
          }

          if (!allowed) {
            return makeReceiptError(
              'denied',
              `Tool call "${tool.name}" was denied.`
            );
          }

          const confined = readConfinedSuggestAgent(targetEntry.agent);
          const isReadInk = tool.name === `${dispatcher.prefix}_read_ink`;
          const effectiveInput = isReadInk
            ? { ...input, includeImages: false }
            : input;

          if (confined) {
            const output = await confined.executeSuggest(
              tool.name,
              effectiveInput,
              { signal }
            );

            return isReadInk ? stripReadInkPngs(output) : output;
          }

          if (
            tool.name === `${dispatcher.prefix}_edit` &&
            (targetEntry.agent.access === 'edit' || input.delivery === 'direct')
          ) {
            return makeReceiptError(
              'denied',
              'Direct edits are not permitted over WebMCP.'
            );
          }

          if (
            tool.name === `${dispatcher.prefix}_comment` &&
            targetEntry.agent.access === 'edit' &&
            (input.action === 'resolve' || input.action === 'reopen')
          ) {
            return makeReceiptError(
              'denied',
              'Resolving or reopening comments on edit-access custom agents is not permitted over WebMCP.'
            );
          }

          const output = await targetEntry.agent.execute(
            tool.name,
            effectiveInput,
            { signal }
          );

          return isReadInk ? stripReadInkPngs(output) : output;
        } catch (error) {
          try {
            (targetEntry?.onError ?? options.onError)?.(error);
          } catch {
            // Ignore observer errors so raw exceptions never escape to the tool host.
          }

          return makeReceiptError(
            'invalid',
            'Tool execution failed unexpectedly.'
          );
        }
      };

      try {
        const maybePromise = modelContext.registerTool(
          {
            annotations: tool.annotations,
            description: tool.description,
            execute,
            inputSchema: tool.inputSchema,
            name: tool.name,
            ...(tool.title !== undefined ? { title: tool.title } : {}),
          },
          {
            ...(normalizedExposed.values !== undefined
              ? { exposedTo: normalizedExposed.values }
              : {}),
            signal: dispatcher.controller.signal,
          }
        );

        if (maybePromise && typeof maybePromise.then === 'function') {
          void Promise.resolve(maybePromise).catch((error: unknown) => {
            failRegistration(error);
          });
        }
      } catch (error) {
        failRegistration(error);
        break;
      }
    }
  }

  return () => {
    if (disposed) return;
    disposed = true;
    rollbackCleanups();
  };
};
