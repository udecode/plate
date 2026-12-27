import {
  type Descendant,
  type Editor,
  type NodeKey,
  nodesBlock,
  type Point,
  pointsEnd,
  rangeIsCollapsed,
  selectionGet,
  selectionRoot as plateSelectionRoot,
  type SpeculativeLane,
  type StateStore,
  type Transaction,
} from '../../core';
import { isEditorViewComposing } from '../../core/view-composition';
import { markdownStream } from '../../markdown';
import {
  createAIEditorView,
  hasNonWritableAt,
} from './aiDraftRuntime.internal';
import {
  isSingleWordPlainMatch,
  normalizeCopilotInlineNodes,
  preserveIntermediateTrailingSpace,
  subtractConsumedInlineNodes,
  truncateCopilotInlineText,
} from './copilotInline.internal';
import {
  type ActiveStreamSession,
  type BaseCopilotPluginState,
  type CallCompletionOptions,
  type CopilotEditorRuntime,
  type CopilotLaneMeta,
  debounce,
  EMPTY_COPILOT_NODES,
} from './copilotTypes.internal';

const isAsyncIterable = (value: unknown): value is AsyncIterable<string> =>
  typeof value === 'object' && value !== null && Symbol.asyncIterator in value;

const hasIteratorReturn = (
  value: unknown
): value is { return: () => unknown } =>
  typeof value === 'object' &&
  value !== null &&
  'return' in value &&
  typeof value.return === 'function';

export interface CopilotStreamDeps {
  readonly abortEmptyLane: () => void;
  readonly isAIActive: () => boolean;
  readonly isPromptEditorSuppressed: () => boolean;
  readonly isWritable: () => boolean;
  readonly openOrUpdateLane: (
    targetView: Editor,
    blockKey: NodeKey,
    point: Point | null,
    nodes: readonly Descendant[],
    options?: {
      allowEmpty?: boolean;
      flush?: boolean;
      tx?: Transaction;
    }
  ) => SpeculativeLane<readonly Descendant[], CopilotLaneMeta> | null;
  readonly rt: CopilotEditorRuntime;
  readonly stop: () => void;
  readonly store: StateStore<BaseCopilotPluginState>;
}

export function createCopilotStreamRunner(deps: CopilotStreamDeps) {
  const {
    abortEmptyLane,
    isAIActive,
    isPromptEditorSuppressed,
    isWritable,
    openOrUpdateLane,
    rt,
    stop,
    store,
  } = deps;

  const publishStreamNodes = (
    session: ActiveStreamSession,
    fullNodes: readonly Descendant[],
    flush = false
  ) => {
    if (rt.disposed || rt.activeStream !== session) return;

    const remaining = subtractConsumedInlineNodes(
      fullNodes,
      session.consumedNodes
    );
    if (remaining === null) {
      stop();
      return;
    }
    if (
      session.blockKey &&
      hasNonWritableAt(session.rootView, session.blockKey)
    ) {
      stop();
      return;
    }

    const liveSelection = selectionGet(session.rootView);
    const resolvedPoint =
      liveSelection && rangeIsCollapsed(liveSelection)
        ? liveSelection.anchor
        : session.point;
    if (!session.blockKey || !resolvedPoint) return;

    openOrUpdateLane(
      session.rootView,
      session.blockKey,
      resolvedPoint,
      remaining,
      { flush }
    );
  };

  const callCompletion = async (
    session: ActiveStreamSession,
    options: CallCompletionOptions
  ) => {
    const { abortController } = session;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let iterator: AsyncIterator<string> | undefined;
    let iteratorClosed = false;
    const closeIterator = () => {
      if (iteratorClosed || !iterator) return Promise.resolve();
      iteratorClosed = true;
      const target = iterator;
      return Promise.resolve()
        .then(() => target.return?.())
        .catch(() => {});
    };
    const isCurrent = () =>
      !rt.disposed &&
      rt.activeStream === session &&
      store.get('abortController') === abortController &&
      !abortController.signal.aborted &&
      isWritable() &&
      !isAIActive() &&
      !isPromptEditorSuppressed();
    const abortActive = () => {
      void reader?.cancel().catch(() => {});
      void closeIterator();
    };
    abortController.signal.addEventListener('abort', abortActive, {
      once: true,
    });

    try {
      store.set({
        abortController,
        completion: '',
        error: null,
        isLoading: true,
      });

      let text = '';

      if (options.complete) {
        const result = await options.complete({
          editor: options.editor,
          prompt: options.prompt,
          signal: abortController.signal,
        });

        if (!isCurrent()) {
          if (hasIteratorReturn(result)) {
            void Promise.resolve()
              .then(() => result.return())
              .catch(() => {});
          }
          return null;
        }

        if (typeof result === 'string') {
          text = result;
          store.set({ completion: text });
          if (text) options.onChunk?.(text, text);
        } else if (isAsyncIterable(result)) {
          iterator = result[Symbol.asyncIterator]();
          while (true) {
            const step = await iterator.next();
            if (!isCurrent()) {
              await closeIterator();
              return null;
            }
            if (step.done) {
              iteratorClosed = true;
              break;
            }
            const delta = step.value;
            if (typeof delta !== 'string' || !delta) continue;
            text += delta;
            store.set({ completion: text });
            if (options.onChunk && !options.onChunk(delta, text)) {
              await closeIterator();
              break;
            }
          }
        }
      } else {
        const {
          api,
          body,
          credentials,
          fetch: fetcher = fetch,
          headers,
          onChunk,
          onResponse,
          prompt,
        } = options;
        const requestHeaders: Record<string, string> = {};

        if (headers instanceof Headers) {
          headers.forEach((value, key) => {
            requestHeaders[key] = value;
          });
        } else if (Array.isArray(headers)) {
          for (const [key, value] of headers) {
            requestHeaders[key] = value;
          }
        } else if (headers) {
          Object.assign(requestHeaders, headers);
        }

        if (
          !Object.keys(requestHeaders).some(
            (key) => key.toLowerCase() === 'content-type'
          )
        ) {
          requestHeaders['Content-Type'] = 'application/json';
        }

        const response = await fetcher(api, {
          body: JSON.stringify({
            prompt,
            ...(typeof body === 'function' ? body() : body),
          }),
          credentials,
          headers: requestHeaders,
          method: 'POST',
          signal: abortController.signal,
        });

        if (!isCurrent()) {
          await response.body?.cancel();
          return null;
        }
        await onResponse?.(response);
        if (!isCurrent()) {
          await response.body?.cancel();
          return null;
        }
        if (!response.ok) {
          throw new Error(
            (await response.text()) ||
              'Failed to fetch the completion response.'
          );
        }

        if (
          response.headers.get('content-type')?.includes('application/json')
        ) {
          const payload: unknown = await response.json();
          if (!isCurrent()) return null;
          if (
            typeof payload === 'object' &&
            payload !== null &&
            'text' in payload &&
            typeof payload.text === 'string'
          ) {
            ({ text } = payload);
            store.set({ completion: text });
            if (text) onChunk?.(text, text);
          }
        } else if (response.body) {
          reader = response.body.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const { done, value } = await reader.read();
            if (!isCurrent()) {
              await reader.cancel().catch(() => {});
              return null;
            }
            if (done) break;
            const delta = decoder.decode(value, { stream: true });
            if (!delta) continue;
            text += delta;
            store.set({ completion: text });
            if (onChunk && !onChunk(delta, text)) {
              await reader.cancel().catch(() => {});
              break;
            }
          }
          const tail = decoder.decode();
          if (tail && !session.truncated && isCurrent()) {
            text += tail;
            store.set({ completion: text });
            onChunk?.(tail, text);
          }
        }
      }

      if (!isCurrent()) return null;
      options.onFinish?.(options.prompt, session.rawAccepted || text);
      return session.rawAccepted || text;
    } catch (error) {
      if (
        !isCurrent() ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        return null;
      }
      const failure = error instanceof Error ? error : new Error(String(error));
      store.set({ error: failure });
      options.onError?.(failure);
    } finally {
      abortController.signal.removeEventListener('abort', abortActive);
      void closeIterator();
      reader?.releaseLock();
      if (rt.activeStream === session) {
        if (session.lastGoodNodes.length === 0) {
          abortEmptyLane();
        } else {
          rt.activeStream = null;
        }
      }
      if (!rt.disposed && store.get('abortController') === abortController) {
        store.set({ abortController: null, isLoading: false });
      }
    }

    return undefined;
  };

  async function triggerImmediately(commandEditor: Editor) {
    if (rt.disposed) return false;
    const { completeOptions, getPrompt, isLoading, triggerQuery } = store.get();

    if (
      !isWritable() ||
      isLoading ||
      isAIActive() ||
      isPromptEditorSuppressed() ||
      isEditorViewComposing(commandEditor) ||
      !triggerQuery?.({ editor: commandEditor })
    ) {
      return false;
    }

    const prompt = getPrompt?.({ editor: commandEditor });
    if (!prompt) return false;

    const hasApi =
      typeof completeOptions?.api === 'string' &&
      completeOptions.api.length > 0;
    const hasComplete = typeof completeOptions?.complete === 'function';

    if (!completeOptions || (!hasApi && !hasComplete)) {
      store.set({
        error: new Error(
          'CopilotPlugin requires completeOptions.api or completeOptions.complete before requesting a completion.'
        ),
      });
      return false;
    }

    if (hasApi && hasComplete) {
      store.set({
        error: new Error(
          'CopilotPlugin accepts either completeOptions.api or completeOptions.complete, not both.'
        ),
      });
      return false;
    }

    stop();

    const selection = selectionGet(commandEditor);
    const selectionRoot = selection ? plateSelectionRoot(selection) : undefined;
    const rootView =
      selectionRoot !== undefined && selectionRoot !== commandEditor.state.root
        ? createAIEditorView(commandEditor, { root: selectionRoot })
        : commandEditor;
    const block = selection
      ? nodesBlock(rootView, { at: selection })
      : nodesBlock(rootView);
    const blockKey = block ? rootView.key(block[1]) : null;
    if (!blockKey || hasNonWritableAt(rootView, blockKey)) return false;

    const session: ActiveStreamSession = {
      abortController: new AbortController(),
      blockKey,
      consumedNodes: EMPTY_COPILOT_NODES,
      lastGoodNodes: EMPTY_COPILOT_NODES,
      markdownStream: markdownStream(commandEditor, {
        incompleteLinks: 'text',
        lossPolicy: 'allow',
        mode: 'inline',
      }),
      point:
        selection && rangeIsCollapsed(selection)
          ? selection.anchor
          : block
            ? (pointsEnd(rootView, block[1]) ?? null)
            : null,
      poisoned: false,
      rawAccepted: '',
      rootView,
      truncated: false,
    };

    rt.activeStream = session;
    if (session.point && session.blockKey) {
      openOrUpdateLane(
        session.rootView,
        session.blockKey,
        session.point,
        EMPTY_COPILOT_NODES,
        { allowEmpty: true }
      );
    }

    const baseOptions = {
      editor: commandEditor,
      prompt,
      onChunk: (delta: string) => {
        if (
          rt.activeStream !== session ||
          session.poisoned ||
          session.truncated
        ) {
          return false;
        }
        const { cut, text: safeDelta } = truncateCopilotInlineText(delta);
        if (cut) session.truncated = true;

        if (safeDelta) {
          session.rawAccepted += safeDelta;
          const snapshot = session.markdownStream.append(safeDelta);
          if (snapshot.ok) {
            const normalized = preserveIntermediateTrailingSpace(
              normalizeCopilotInlineNodes(snapshot.nodes),
              session.rawAccepted
            );
            session.lastGoodNodes = normalized;
            publishStreamNodes(session, normalized);
          } else {
            session.poisoned = true;
            session.truncated = true;
            publishStreamNodes(session, session.lastGoodNodes);
            return false;
          }
        }

        if (cut) {
          if (session.lastGoodNodes.length > 0) {
            publishStreamNodes(session, session.lastGoodNodes);
          }
          return false;
        }
        return true;
      },
      onError: (error: Error) => {
        if (rt.disposed) return;
        store.set({ error });
        completeOptions.onError?.(error);
      },
      onFinish: (sourcePrompt: string, completion: string) => {
        if (rt.disposed || isAIActive() || isPromptEditorSuppressed()) return;
        if (blockKey && hasNonWritableAt(rootView, blockKey)) return;

        let finalNodes = session.lastGoodNodes;
        if (!session.poisoned && session.rawAccepted) {
          const finished = session.markdownStream.finish();
          if (finished.ok) {
            const normalizedFinished = normalizeCopilotInlineNodes(
              finished.slice.content
            );
            if (
              session.lastGoodNodes.length === 0 ||
              isSingleWordPlainMatch(session.lastGoodNodes, normalizedFinished)
            ) {
              finalNodes = normalizedFinished;
            }
          }
        }
        if (finalNodes.length > 0) {
          session.lastGoodNodes = finalNodes;
          publishStreamNodes(session, finalNodes, true);
        } else if (rt.activeStream === session) {
          abortEmptyLane();
        }
        completeOptions.onFinish?.(sourcePrompt, completion);
      },
    };

    if (completeOptions.complete) {
      await callCompletion(session, {
        ...baseOptions,
        complete: completeOptions.complete,
      });
    } else {
      const { headers } = completeOptions;
      const isHeaderTupleList = (
        value: unknown
      ): value is ReadonlyArray<readonly [string, string]> =>
        Array.isArray(value);

      await callCompletion(session, {
        ...completeOptions,
        ...baseOptions,
        headers:
          headers instanceof Headers
            ? Object.fromEntries(headers.entries())
            : isHeaderTupleList(headers)
              ? Object.fromEntries(headers)
              : headers
                ? { ...headers }
                : undefined,
      });
    }

    return undefined;
  }

  const resolveTrigger = () => {
    const rawDelay = store.get().debounceDelay;
    const delay =
      typeof rawDelay === 'number' && Number.isFinite(rawDelay) && rawDelay > 0
        ? rawDelay
        : 0;

    if (delay === 0) {
      if (rt.debouncedTrigger) {
        rt.debouncedTrigger.cancel();
        rt.debouncedTrigger = null;
        rt.debouncedDelay = null;
      }
      return triggerImmediately;
    }

    if (!rt.debouncedTrigger || rt.debouncedDelay !== delay) {
      rt.debouncedTrigger?.cancel();
      const nextTrigger = debounce((commandEditor: Editor) => {
        if (rt.disposed) return;
        void triggerImmediately(commandEditor);
      }, delay);
      rt.debouncedTrigger = nextTrigger;
      rt.debouncedDelay = delay;
      return nextTrigger;
    }

    return rt.debouncedTrigger;
  };

  return { resolveTrigger };
}
