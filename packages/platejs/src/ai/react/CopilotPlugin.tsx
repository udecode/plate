'use client';

import React from 'react';

import {
  ContentSlice,
  createEditorView,
  type DefinitionOf,
  type Descendant,
  NodeApi,
  type NodeKey,
  PLUGINS,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
  defineUpdateAnnotation,
  editorCommands,
  locateAt,
  txLocate,
} from '../../core';
import {
  createSpeculativeDecorationSource,
  getSpeculativeLane,
  hasNonWritableAt,
  openSpeculativeLane,
  type SpeculativeLane,
  type SpeculativeLaneSnapshot,
  subscribeSharedEditorViewState,
} from '../../facade';
import {
  PROMPT_EDITOR_RECEIVE_TAG,
  PromptEditorPlugin,
} from '../../features/prompt-editor';
import { getCompiledPlateModel } from '../../internal/plugin/compilePlateModel';
import { debounce } from '../../internal/utils/debounce';
import { MarkdownPlugin, type MarkdownStream } from '../../markdown';
import { type Editor, definePlugin } from '../../react/core';
import type { AIVisibilityLens } from '../lib/aiPolicy.internal';
import { isAIPathNonWritable } from '../lib/lockedContext.internal';
import { AIPlugin } from './AIPlugin';
import {
  buildCopilotFIMPrompt,
  coalesceInlineNodes,
  getSuggestionPlainText,
  isCopilotCodeBlock,
  isSingleWordPlainMatch,
  matchCopilotTypeAhead,
  normalizeCopilotInlineNodes,
  normalizeTextMarks,
  preserveIntermediateTrailingSpace,
  splitNextSuggestionWord,
  subtractConsumedInlineNodes,
  truncateCopilotInlineText,
} from './copilotInline.internal';

const nonSpaceRegex = /^\s*(\S)/;
const cjkCharRegex =
  /[\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;
const cjkMatchRegex =
  /^(\s*)([\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF])([\u3000-\u303F\uFF00-\uFFEF])?/;
const nonCjkMatchRegex =
  /^(\s*\S+?)(?=[\s\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]|$)/;

/** Context passed to an in-process `CopilotPlugin` completion callback. */
export type CopilotCompleteContext = Readonly<{
  editor: Editor;
  prompt: string;
  signal: AbortSignal;
}>;

/** Return value accepted from an in-process `CopilotPlugin` completion callback. */
export type CopilotCompletionResult =
  | AsyncIterable<string>
  | Promise<AsyncIterable<string> | string | null | undefined>
  | string
  | null
  | undefined;

type CopilotCompleteCallbacks = {
  onError?: (error: Error) => void;
  onFinish?: (prompt: string, completion: string) => void;
};

type CopilotHttpCompleteOptions = CopilotCompleteCallbacks & {
  api: string;
  body?: Record<string, unknown> | (() => Record<string, unknown>);
  complete?: never;
  credentials?: RequestCredentials;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  headers?: HeadersInit;
  onResponse?: (response: Response) => Promise<void> | void;
};

type CopilotCallbackCompleteOptions = CopilotCompleteCallbacks & {
  api?: never;
  body?: never;
  complete: (context: CopilotCompleteContext) => CopilotCompletionResult;
  credentials?: never;
  fetch?: never;
  headers?: never;
  onResponse?: never;
};

/** Transport and callback configuration for `CopilotPlugin` completion requests. */
export type CopilotCompleteOptions =
  | CopilotCallbackCompleteOptions
  | CopilotHttpCompleteOptions;

type CallCompletionOptions = CopilotCompleteOptions & {
  editor: Editor;
  prompt: string;
  onChunk?: (delta: string, accumulated: string) => boolean;
};

const isAsyncIterable = (value: unknown): value is AsyncIterable<string> =>
  typeof value === 'object' && value !== null && Symbol.asyncIterator in value;

const hasIteratorReturn = (
  value: unknown
): value is { return: () => unknown } =>
  typeof value === 'object' &&
  value !== null &&
  'return' in value &&
  typeof value.return === 'function';

/** Reactive store state and configuration owned by `CopilotPlugin`. */
export type CopilotPluginState = {
  abortController: AbortController | null;
  autoTriggerQuery: (options: { editor: Editor }) => boolean;
  completeOptions: CopilotCompleteOptions | null;
  completion: string | null;
  debounceDelay: number;
  error: Error | null;
  getNextWord: (options: { text: string }) => {
    firstWord: string;
    remainingText: string;
  };
  getPrompt: (options: { editor: Editor }) => string;
  isLoading: boolean;
  lens: AIVisibilityLens;
  renderGhostText: (() => React.ReactNode) | null;
  shouldAbort: boolean;
  suggestionNodeKey: NodeKey | null;
  suggestionNodes: readonly Descendant[];
  suggestionText: string | null;
  triggerQuery: (options: { editor: Editor }) => boolean;
};

type CopilotLaneMeta = Readonly<{
  blockKey: NodeKey;
  clearStream?: boolean;
}>;

const EMPTY_NODES: readonly Descendant[] = Object.freeze([]);
const COPILOT_LANE_ID = 'copilot.suggestion';
const COPILOT_SKIP_ABORT_TAG = 'skip-copilot-abort';

const isCopilotLaneSnapshot = (
  lane: SpeculativeLaneSnapshot
): lane is SpeculativeLaneSnapshot<readonly Descendant[], CopilotLaneMeta> =>
  lane.id === COPILOT_LANE_ID;

const copilotConsumedAnnotation = defineUpdateAnnotation<readonly Descendant[]>(
  {
    combine: (previous, next) => coalesceInlineNodes([...previous, ...next]),
    key: 'copilot.consumed',
  }
);

const dependencies = [MarkdownPlugin] as const;

const parseInlineBlockText = (
  editor: Editor,
  rawText: string
): readonly Descendant[] => {
  const { text } = truncateCopilotInlineText(rawText);

  if (!text) return EMPTY_NODES;

  const parsed = editor.plugin(MarkdownPlugin).api.parseInline(text, {
    lossPolicy: 'allow',
  });

  if (parsed.ok) {
    return normalizeCopilotInlineNodes(parsed.slice.content);
  }

  return Object.freeze([{ text }]);
};

const initialState: CopilotPluginState = {
  abortController: null,
  completeOptions: null,
  completion: '',
  debounceDelay: 0,
  error: null,
  getNextWord: ({ text }) => {
    if (!text) return { firstWord: '', remainingText: '' };

    const firstNonSpaceCharacter = nonSpaceRegex.exec(text)?.[1];

    if (!firstNonSpaceCharacter) {
      return { firstWord: '', remainingText: '' };
    }

    const match = cjkCharRegex.test(firstNonSpaceCharacter)
      ? cjkMatchRegex.exec(text)
      : nonCjkMatchRegex.exec(text);

    if (!match) {
      return cjkCharRegex.test(firstNonSpaceCharacter)
        ? { firstWord: '', remainingText: text }
        : { firstWord: text, remainingText: '' };
    }

    const firstWord = match[0];

    return {
      firstWord,
      remainingText: text.slice(firstWord.length),
    };
  },
  isLoading: false,
  lens: 'allow-all',
  renderGhostText: null,
  shouldAbort: true,
  suggestionNodeKey: null,
  suggestionNodes: EMPTY_NODES,
  suggestionText: null,
  autoTriggerQuery: ({ editor }) => {
    const activeLane = getSpeculativeLane(editor, COPILOT_LANE_ID);

    if (
      activeLane &&
      activeLane.status === 'active' &&
      Array.isArray(activeLane.hypothesisTail) &&
      activeLane.hypothesisTail.length > 0
    ) {
      return false;
    }

    const block = editor.read.nodes.block();

    return (
      !!block &&
      !isCopilotCodeBlock(editor, block[0]) &&
      !editor.read.nodes.isEmpty(block[0]) &&
      NodeApi.string(block[0]).at(-1) === ' '
    );
  },
  getPrompt: ({ editor }) => {
    const lens = editor.plugin(CopilotPlugin).store.get('lens');

    return buildCopilotFIMPrompt(editor, lens);
  },
  triggerQuery: ({ editor }) => {
    const selection = editor.read.selection();

    if (
      !selection ||
      !editor.read.selection.isCollapsed() ||
      !editor.read.selection.isAtBlockEnd()
    ) {
      return false;
    }

    const selectionRoot = SelectionApi.root(selection);
    const view =
      selectionRoot !== undefined && selectionRoot !== editor.read.view.root()
        ? createEditorView(editor, { root: selectionRoot })
        : editor;
    const block = view.read.nodes.block({ at: selection });

    if (!block) return false;

    return (
      !isCopilotCodeBlock(view, block[0]) &&
      !isAIPathNonWritable(view, block[1])
    );
  },
};

type ActiveStreamSession = {
  abortController: AbortController;
  blockKey: NodeKey | null;
  consumedNodes: readonly Descendant[];
  lastGoodNodes: readonly Descendant[];
  markdownStream: MarkdownStream;
  point: Point | null;
  poisoned: boolean;
  rawAccepted: string;
  rootView: Editor;
  truncated: boolean;
};

/**
 * React plugin for inline ghost-text completions backed by `SpeculativeLane`,
 * streaming inline Markdown parsing, parsed-node word acceptance, mark-aware
 * type-ahead, and visibility-filtered FIM prompts.
 */
export const CopilotPlugin = definePlugin(PLUGINS.copilot, {
  dependencies,
  editOnly: { on: false },
  initialState,
})
  .extend((context) => {
    let activeStream: ActiveStreamSession | null = null;
    let activeLane: SpeculativeLane<
      readonly Descendant[],
      CopilotLaneMeta
    > | null = null;
    let unsubActiveLane: (() => void) | null = null;
    let debouncedTrigger: ReturnType<
      typeof debounce<typeof triggerImmediately>
    > | null = null;
    let debouncedDelay: number | null = null;
    const views = new Set<HTMLElement>();
    let mounted = false;
    let previousSelection: Range | null = null;
    const txDraftLanes = new WeakMap<
      object,
      {
        blockKey: NodeKey;
        lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>;
        nodes: readonly Descendant[];
      } | null
    >();

    const syncStoreFromSnapshot = (
      snap: SpeculativeLaneSnapshot<
        readonly Descendant[],
        CopilotLaneMeta
      > | null
    ) => {
      const nextNodes =
        snap && snap.status === 'active' && snap.hypothesisTail.length > 0
          ? snap.hypothesisTail
          : EMPTY_NODES;
      const nextKey = nextNodes.length > 0 && snap ? snap.meta.blockKey : null;
      const currentStore = context.store.get();

      if (
        currentStore.suggestionNodeKey !== nextKey ||
        currentStore.suggestionNodes !== nextNodes
      ) {
        const footnoteType =
          getCompiledPlateModel(context.editor).byName[PLUGINS.footnote]
            ?.elementType ?? 'footnoteReference';

        context.store.set({
          suggestionNodeKey: nextKey,
          suggestionNodes: nextNodes,
          suggestionText: getSuggestionPlainText(nextNodes, footnoteType),
        });
      }
    };

    const readLiveLane = () => {
      if (!activeLane) return null;
      const snap = activeLane.snapshot();

      if (snap.status !== 'active') {
        return null;
      }

      return { lane: activeLane, snap };
    };

    const readCurrentLane = () => {
      const live = readLiveLane();

      if (!live || live.snap.hypothesisTail.length === 0) {
        return null;
      }

      return live;
    };

    const readDraftLane = (tx: object) => {
      if (txDraftLanes.has(tx)) {
        return txDraftLanes.get(tx) ?? null;
      }
      const current = readCurrentLane();

      if (!current) return null;

      return {
        blockKey: current.snap.meta.blockKey,
        lane: current.lane,
        nodes: current.snap.hypothesisTail,
      };
    };

    const detachLane = () => {
      unsubActiveLane?.();
      unsubActiveLane = null;
      activeLane = null;
      syncStoreFromSnapshot(null);
    };

    const subscribeLane = (
      lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>,
      attachImmediately: boolean
    ) => {
      const unsub = lane.subscribe((snap) => {
        if (snap.status === 'active') {
          if (activeLane !== lane) {
            unsubActiveLane?.();
            activeLane = lane;
            unsubActiveLane = unsub;
          }
          syncStoreFromSnapshot(snap);
        } else if (activeLane === lane) {
          if (snap.status === 'stale') {
            lane.abort();
          }
          detachLane();
          if (snap.meta.clearStream) {
            stop();
            context.store.set({ completion: null });
          }
        } else {
          unsub();
          if (snap.meta.clearStream) {
            stop();
            context.store.set({ completion: null });
          }
        }
      });

      if (attachImmediately) {
        unsubActiveLane?.();
        activeLane = lane;
        unsubActiveLane = unsub;
        syncStoreFromSnapshot(lane.snapshot());
      }
    };

    const openOrUpdateLane = (
      targetView: Editor,
      blockKey: NodeKey,
      point: Point | null,
      nodes: readonly Descendant[],
      options?: {
        allowEmpty?: boolean;
        flush?: boolean;
        tx?: Parameters<SpeculativeLane['abort']>[0] extends
          | { tx?: infer T }
          | undefined
          ? T
          : never;
      }
    ): SpeculativeLane<readonly Descendant[], CopilotLaneMeta> | null => {
      if ((nodes.length === 0 && !options?.allowEmpty) || !point) {
        const draftToAbort = options?.tx
          ? txDraftLanes.get(options.tx)
          : undefined;

        if (draftToAbort && options?.tx) {
          draftToAbort.lane.abort({ tx: options.tx });
        } else if (activeLane) {
          if (options?.tx) {
            activeLane.abort({ tx: options.tx });
          } else {
            activeLane.abort();
            detachLane();
          }
        }
        return null;
      }

      const existingDraft = options?.tx
        ? txDraftLanes.get(options.tx)
        : undefined;
      const existingSnap = existingDraft ? null : activeLane?.snapshot();
      const targetRoot = point.root ?? targetView.read.view.root() ?? 'main';
      const samePoint =
        !existingDraft &&
        existingSnap &&
        existingSnap.status === 'active' &&
        existingSnap.anchor?.kind === 'point' &&
        PointApi.equals(existingSnap.anchor.at, point) &&
        (existingSnap.anchor.root ?? 'main') === targetRoot;

      if (activeLane && samePoint) {
        const nextSnap = activeLane.revise(
          { hypothesisTail: nodes, meta: { blockKey } },
          options?.tx ? { tx: options.tx } : undefined
        );
        if (!options?.tx) {
          if (options?.flush) activeLane.flush();
          syncStoreFromSnapshot(nextSnap);
        }
        return activeLane;
      }

      if (existingDraft && options?.tx) {
        existingDraft.lane.abort({ tx: options.tx });
      } else if (activeLane) {
        if (options?.tx) {
          activeLane.abort({ tx: options.tx });
        } else {
          activeLane.abort();
          detachLane();
        }
      }

      const lane = openSpeculativeLane<readonly Descendant[], CopilotLaneMeta>(
        targetView,
        {
          anchor: {
            association: 'forward',
            at: point,
            deletion: 'drop',
            kind: 'point',
            ...(point.root !== undefined ? { root: point.root } : {}),
            side: 1,
          },
          deferDuringComposition: true,
          hypothesisTail: nodes,
          id: COPILOT_LANE_ID,
          meta: { blockKey },
          onConflict: 'abort',
          scheduler: options?.flush ? 'sync' : 'microtask',
          ...(options?.tx ? { tx: options.tx } : {}),
        }
      );

      subscribeLane(lane, !options?.tx);
      return lane;
    };

    const isAIActive = () => {
      const ai = context.editor.plugin(AIPlugin);
      const aiState = ai.installed ? ai.store.get() : undefined;

      return (
        aiState?.status === 'streaming' ||
        aiState?.status === 'reviewing' ||
        aiState?.open === true
      );
    };

    const isPromptEditorSuppressed = () => {
      const promptEditor = context.editor.plugin(PromptEditorPlugin);

      if (!promptEditor.installed) return false;

      return (
        promptEditor.store.get('isReceiving') ||
        promptEditor.read.isTriggerActive()
      );
    };

    const isWritable = () => {
      if (context.editor.read.view.isReadOnly()) return false;

      const selection = context.editor.read.selection();

      if (selection && hasNonWritableAt(context.editor, selection)) {
        return false;
      }

      return (
        !mounted ||
        Array.from(views).some(
          (element) =>
            element.isConnected &&
            element.getAttribute('data-readonly') !== 'true' &&
            element.getAttribute('aria-readonly') !== 'true' &&
            element.getAttribute('aria-disabled') !== 'true'
        )
      );
    };

    const rejectOutsideTx = () => {
      const live = readLiveLane();
      const { abortController } = context.store.get();

      if (!live && !abortController) return false;

      if (live) {
        live.lane.abort();
        detachLane();
      }
      stop();
      context.store.set({ completion: null });

      return true;
    };

    const stop = () => {
      debouncedTrigger?.cancel();
      const { abortController } = context.store.get();

      activeStream = null;
      abortController?.abort();
      context.store.set({ abortController: null, isLoading: false });
    };

    const publishStreamNodes = (
      session: ActiveStreamSession,
      fullNodes: readonly Descendant[],
      flush = false
    ) => {
      if (activeStream !== session) return;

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

      const liveSelection = session.rootView.read.selection();
      const resolvedPoint =
        liveSelection && RangeApi.isCollapsed(liveSelection)
          ? liveSelection.anchor
          : session.point;

      if (!session.blockKey || !resolvedPoint) return;

      openOrUpdateLane(
        session.rootView,
        session.blockKey,
        resolvedPoint,
        remaining,
        {
          flush,
        }
      );
    };

    const attach = (element: HTMLElement) => {
      mounted = true;
      views.add(element);
      const refresh = () => {
        if (!isWritable()) stop();
      };
      const observer = new MutationObserver(refresh);
      observer.observe(element, {
        attributes: true,
        attributeFilter: ['data-readonly', 'aria-readonly', 'aria-disabled'],
      });
      refresh();

      return () => {
        observer.disconnect();
        views.delete(element);
        refresh();
      };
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
        activeStream === session &&
        context.store.get('abortController') === abortController &&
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
        context.store.set({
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
            context.store.set({ completion: text });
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
              context.store.set({ completion: text });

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
              context.store.set({ completion: text });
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
              context.store.set({ completion: text });

              if (onChunk && !onChunk(delta, text)) {
                await reader.cancel().catch(() => {});
                break;
              }
            }

            const tail = decoder.decode();

            if (tail && !session.truncated && isCurrent()) {
              text += tail;
              context.store.set({ completion: text });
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
        const failure =
          error instanceof Error ? error : new Error(String(error));
        context.store.set({ error: failure });
        options.onError?.(failure);
      } finally {
        abortController.signal.removeEventListener('abort', abortActive);
        void closeIterator();
        reader?.releaseLock();
        if (activeStream === session) {
          activeStream = null;
        }
        if (context.store.get('abortController') === abortController) {
          context.store.set({ abortController: null, isLoading: false });
        }
      }

      return undefined;
    };

    async function triggerImmediately(commandEditor: Editor) {
      const { completeOptions, getPrompt, isLoading, triggerQuery } =
        context.store.get();

      if (
        !isWritable() ||
        isLoading ||
        isAIActive() ||
        isPromptEditorSuppressed() ||
        commandEditor.read.view.isComposing() ||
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
        context.store.set({
          error: new Error(
            'CopilotPlugin requires completeOptions.api or completeOptions.complete before requesting a completion.'
          ),
        });

        return false;
      }

      if (hasApi && hasComplete) {
        context.store.set({
          error: new Error(
            'CopilotPlugin accepts either completeOptions.api or completeOptions.complete, not both.'
          ),
        });

        return false;
      }

      stop();

      const selection = commandEditor.read.selection();
      const selectionRoot = selection
        ? SelectionApi.root(selection)
        : undefined;
      const rootView =
        selectionRoot !== undefined &&
        selectionRoot !== commandEditor.read.view.root()
          ? createEditorView(commandEditor, { root: selectionRoot })
          : commandEditor;
      const block = selection
        ? rootView.read.nodes.block({ at: selection })
        : rootView.read.nodes.block();
      const blockKey = block ? rootView.key(block[1]) : null;

      if (!blockKey || hasNonWritableAt(rootView, blockKey)) return false;

      const session: ActiveStreamSession = {
        abortController: new AbortController(),
        blockKey,
        consumedNodes: EMPTY_NODES,
        lastGoodNodes: EMPTY_NODES,
        markdownStream: commandEditor.plugin(MarkdownPlugin).api.stream({
          incompleteLinks: 'text',
          lossPolicy: 'allow',
          mode: 'inline',
        }),
        point:
          selection && RangeApi.isCollapsed(selection)
            ? selection.anchor
            : block
              ? (rootView.read.points.end(block[1]) ?? null)
              : null,
        poisoned: false,
        rawAccepted: '',
        rootView,
        truncated: false,
      };

      activeStream = session;
      if (session.point && session.blockKey) {
        openOrUpdateLane(
          session.rootView,
          session.blockKey,
          session.point,
          EMPTY_NODES,
          { allowEmpty: true }
        );
      }

      const baseOptions = {
        editor: commandEditor,
        prompt,
        onChunk: (delta: string) => {
          if (
            activeStream !== session ||
            session.poisoned ||
            session.truncated
          ) {
            return false;
          }

          const { cut, text: safeDelta } = truncateCopilotInlineText(delta);

          if (cut) {
            session.truncated = true;
          }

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
          context.store.set({ error });
          completeOptions.onError?.(error);
        },
        onFinish: (sourcePrompt: string, completion: string) => {
          if (isAIActive() || isPromptEditorSuppressed()) return;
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
                isSingleWordPlainMatch(
                  session.lastGoodNodes,
                  normalizedFinished
                )
              ) {
                finalNodes = normalizedFinished;
              }
            }
          }

          if (finalNodes.length > 0) {
            publishStreamNodes(session, finalNodes, true);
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
      const rawDelay = context.store.get().debounceDelay;
      const delay =
        typeof rawDelay === 'number' &&
        Number.isFinite(rawDelay) &&
        rawDelay > 0
          ? rawDelay
          : 0;

      if (delay === 0) {
        if (debouncedTrigger) {
          debouncedTrigger.cancel();
          debouncedTrigger = null;
          debouncedDelay = null;
        }

        return triggerImmediately;
      }

      if (!debouncedTrigger || debouncedDelay !== delay) {
        debouncedTrigger?.cancel();
        debouncedTrigger = debounce(triggerImmediately, delay);
        debouncedDelay = delay;
      }

      return debouncedTrigger;
    };

    return {
      slots: {
        // oxlint-disable-next-line eslint/func-name-matching -- React hooks require a named component in this slot.
        wrapRoot: function CopilotIntegration({ children, editableRef }) {
          const attachment = React.useRef<{
            element: HTMLElement;
            detach: () => void;
          } | null>(null);
          React.useLayoutEffect(() => {
            const element = editableRef.current;

            if (attachment.current?.element !== element) {
              attachment.current?.detach();
              attachment.current = element
                ? { element, detach: attach(element) }
                : null;
            }
            if (!isWritable()) stop();
          });
          React.useLayoutEffect(() => {
            const unsubscribeReadOnly = subscribeSharedEditorViewState(
              context.editor,
              'readOnly',
              () => {
                if (!isWritable()) stop();
              }
            );

            return () => {
              unsubscribeReadOnly();
              attachment.current?.detach();
              attachment.current = null;
            };
          }, []);

          return children;
        },
      },
      update: ({ context: updateContext, editor, store, tx }) => ({
        accept: () => {
          const current = readDraftLane(tx);

          if (!current) return false;

          const selection = tx.selection();
          const block = selection
            ? tx.nodes.block({ at: selection })
            : undefined;
          const liveBlockKey = block ? tx.key(block[1]) : null;

          if (
            !selection ||
            liveBlockKey !== current.blockKey ||
            hasNonWritableAt(editor, selection)
          ) {
            current.lane.abort({ tx });
            txDraftLanes.set(tx, null);

            return false;
          }

          const promoteResult = current.lane.promote({
            apply: (targetTx, ctx) => {
              targetTx.slice.replace(ContentSlice.closed(ctx.payload));
            },
            history: 'new-batch',
            selection: 'unchanged',
            tx,
          });

          if (promoteResult.status !== 'staged') {
            return false;
          }

          updateContext.afterCommit(() => {
            stop();
          });
          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          txDraftLanes.set(tx, null);

          return undefined;
        },
        acceptNextWord: () => {
          const current = readDraftLane(tx);
          const { getNextWord, isLoading } = store.get();

          if (!getNextWord || !current) return false;

          const selection = tx.selection();
          const block = selection
            ? tx.nodes.block({ at: selection })
            : undefined;
          const liveBlockKey = block ? tx.key(block[1]) : null;

          if (
            !selection ||
            liveBlockKey !== current.blockKey ||
            hasNonWritableAt(editor, selection)
          ) {
            current.lane.abort({ tx });
            txDraftLanes.set(tx, null);

            return false;
          }

          const { accepted, remaining } = splitNextSuggestionWord(
            editor,
            current.nodes,
            getNextWord,
            { holdTrailing: isLoading }
          );

          if (accepted.length === 0) return false;

          tx.tags.add('history-push');
          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          tx.annotations.set(copilotConsumedAnnotation, accepted);
          tx.slice.replace(ContentSlice.closed(accepted));
          if (remaining.length > 0) {
            current.lane.revise({ hypothesisTail: remaining }, { tx });
            txDraftLanes.set(tx, {
              blockKey: current.blockKey,
              lane: current.lane,
              nodes: remaining,
            });
          } else {
            current.lane.abort({ tx });
            txDraftLanes.set(tx, null);
          }

          return undefined;
        },
        reject: () => {
          const hasDraft = txDraftLanes.has(tx);
          const draft = hasDraft ? txDraftLanes.get(tx) : undefined;
          const live = hasDraft
            ? draft
              ? { lane: draft.lane, meta: { blockKey: draft.blockKey } }
              : null
            : (() => {
                const existing = readLiveLane();
                return existing
                  ? { lane: existing.lane, meta: existing.snap.meta }
                  : null;
              })();
          const { abortController } = store.get();

          if (!live && (hasDraft || !abortController)) return false;

          if (live) {
            live.lane.revise(
              { meta: { ...live.meta, clearStream: true } },
              { tx }
            );
            live.lane.abort({ tx });
          } else {
            const firstBlock = tx.nodes.block();
            const fallbackPoint = firstBlock
              ? (tx.points.start(firstBlock[1]) ?? null)
              : null;
            const fallbackBlockKey = firstBlock ? tx.key(firstBlock[1]) : null;

            if (fallbackPoint && fallbackBlockKey) {
              const marker = openSpeculativeLane<
                readonly Descendant[],
                CopilotLaneMeta
              >(editor, {
                anchor: {
                  association: 'forward',
                  at: fallbackPoint,
                  deletion: 'drop',
                  kind: 'point',
                  side: 1,
                },
                hypothesisTail: EMPTY_NODES,
                id: COPILOT_LANE_ID,
                meta: { blockKey: fallbackBlockKey, clearStream: true },
                onConflict: 'abort',
                scheduler: 'sync',
                tx,
              });
              subscribeLane(marker, false);
              marker.abort({ tx });
            } else {
              updateContext.afterCommit(() => {
                stop();
                store.set({ completion: null });
              });
            }
          }
          txDraftLanes.set(tx, null);

          return undefined;
        },
        setBlockSuggestion: txLocate(
          locateAt(0, 'key'),
          ({
            key = readDraftLane(tx)?.blockKey ?? null,
            text,
          }: {
            text: string;
            key?: NodeKey | null;
          }) => {
            const block = tx.nodes.block();
            const blockKey = key ?? (block ? tx.key(block[1]) : null);

            if (!blockKey || hasNonWritableAt(editor, blockKey)) return;

            const nodes = parseInlineBlockText(editor, text);
            const liveSelection = tx.selection();
            const liveBlock = liveSelection
              ? tx.nodes.block({ at: liveSelection })
              : undefined;
            const liveBlockKey = liveBlock ? tx.key(liveBlock[1]) : null;
            const targetBlockPath =
              liveBlockKey === blockKey && liveBlock
                ? liveBlock[1]
                : (tx.nodes.get(blockKey)?.[1] ?? block?.[1]);
            const resolvedPoint =
              liveSelection &&
              RangeApi.isCollapsed(liveSelection) &&
              liveBlockKey === blockKey
                ? liveSelection.anchor
                : targetBlockPath
                  ? (tx.points.end(targetBlockPath) ?? null)
                  : null;

            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
            const lane = openOrUpdateLane(
              editor,
              blockKey,
              resolvedPoint,
              nodes,
              {
                flush: true,
                tx,
              }
            );
            txDraftLanes.set(
              tx,
              lane && nodes.length > 0 ? { blockKey, lane, nodes } : null
            );
          }
        ),
      }),
      api: ({ editor }) => ({
        stop,
        triggerSuggestion: () => resolveTrigger()(editor),
      }),
      decorate: (() => {
        let cachedGhostValue: Readonly<{
          lane: SpeculativeLaneSnapshot<readonly Descendant[], CopilotLaneMeta>;
          render: () => React.ReactNode;
        }> | null = null;

        const source = createSpeculativeDecorationSource<
          React.ReactNode,
          readonly Descendant[],
          CopilotLaneMeta
        >({
          filter: isCopilotLaneSnapshot,
          id: 'copilot-ghost',
          render: () => {
            const GhostText = context.store.get().renderGhostText;

            return GhostText ? <GhostText /> : null;
          },
        });

        return {
          observe: ({ editor, refresh, store }) => {
            const unsubSource =
              source.observe?.({ editor, refresh }) ?? (() => {});
            let lastRenderer = store.get().renderGhostText;
            const unsubStore = store.subscribe(() => {
              const nextRenderer = store.get().renderGhostText;

              if (nextRenderer === lastRenderer) return;
              lastRenderer = nextRenderer;
              const laneSnap = getSpeculativeLane(editor, COPILOT_LANE_ID);
              const key =
                laneSnap?.anchor?.kind === 'point'
                  ? laneSnap.anchor.nodeKey
                  : null;

              if (key) {
                refresh({ nodeKeys: [key] });
              }
            });

            return () => {
              unsubSource();
              unsubStore();
            };
          },
          read: ({ editor, entry, store }) => {
            const GhostText = store.get().renderGhostText;

            if (!GhostText) return [];

            const decorations = source.read({ editor, entry });

            if (decorations.length === 0) return decorations;

            return decorations.map((dec) => {
              if (dec.kind !== 'widget' || dec.block) return dec;
              const lane = dec.value as SpeculativeLaneSnapshot<
                readonly Descendant[],
                CopilotLaneMeta
              >;

              if (
                !cachedGhostValue ||
                cachedGhostValue.lane !== lane ||
                cachedGhostValue.render !== GhostText
              ) {
                cachedGhostValue = Object.freeze({
                  lane,
                  render: GhostText,
                });
              }

              return {
                ...dec,
                value: cachedGhostValue,
              };
            });
          },
          static: false,
        };
      })(),
      selectors: {
        isSuggested: (state, key: NodeKey) =>
          state.suggestionNodeKey === key && state.suggestionNodes.length > 0,
      },
      on: {
        blur: () => {
          rejectOutsideTx();
          stop();
        },
        commit({ commit }) {
          const consumed = commit.annotations[copilotConsumedAnnotation.key] as
            | readonly Descendant[]
            | undefined;

          if (consumed && activeStream) {
            activeStream.consumedNodes = coalesceInlineNodes([
              ...activeStream.consumedNodes,
              ...consumed,
            ]);
          }

          const isHistoryRestore = commit.tags.includes('history-restore');
          const isHistoric = commit.tags.includes('historic');
          const live = readLiveLane();

          if (
            commit.tags.includes(PROMPT_EDITOR_RECEIVE_TAG) ||
            isPromptEditorSuppressed()
          ) {
            if (live !== null || context.store.get().abortController) {
              rejectOutsideTx();
            }
            stop();
            syncStoreFromSnapshot(readCurrentLane()?.snap ?? null);
            previousSelection = context.editor.read.selection();

            return;
          }

          if (
            !isHistoryRestore &&
            (!commit.changes.empty || commit.selectionChanged) &&
            context.store.get().shouldAbort &&
            !commit.tags.includes(COPILOT_SKIP_ABORT_TAG)
          ) {
            if (live !== null || context.store.get().abortController) {
              rejectOutsideTx();
              stop();
            } else {
              debouncedTrigger?.cancel();
            }
          } else if (isHistoric && context.store.get().abortController) {
            stop();
          }

          syncStoreFromSnapshot(readCurrentLane()?.snap ?? null);

          if (!commit.selectionChanged || isHistoryRestore || isHistoric) {
            return;
          }

          const selection = context.editor.read.selection();

          if (
            selection &&
            (!previousSelection ||
              !RangeApi.equals(previousSelection, selection)) &&
            !context.editor.read.view.isComposing() &&
            context.store
              .get()
              .autoTriggerQuery?.({ editor: context.editor }) &&
            context.editor.api.dom.isFocused()
          ) {
            void resolveTrigger()(context.editor);
          }

          previousSelection = selection;
        },
        mouseDown: () => {
          rejectOutsideTx();
          stop();
        },
      },
      commands: ({ around }) => [
        around(editorCommands.insertText, ({ input, state, next }) => {
          const selection = state.selection();
          const at = input.options?.at;

          if (
            !input.text ||
            !selection ||
            context.editor.read.view.isComposing() ||
            !state.selection.isCollapsed() ||
            (at !== undefined &&
              !(
                (RangeApi.isRange(at) && RangeApi.equals(at, selection)) ||
                (PointApi.isPoint(at) && PointApi.equals(at, selection.anchor))
              ))
          ) {
            return next();
          }

          const current = readCurrentLane();

          if (!current) {
            return next();
          }

          const block = state.nodes.block({ at: selection });
          const liveBlockKey = block ? state.key(block[1]) : null;

          if (liveBlockKey !== current.snap.meta.blockKey) {
            return next();
          }

          const rawMarks = input.options?.marks;
          const effectiveMarks = normalizeTextMarks(
            rawMarks === false
              ? null
              : rawMarks === true || rawMarks === undefined
                ? state.marks()
                : rawMarks
          );
          const matched = matchCopilotTypeAhead(
            current.snap.hypothesisTail,
            input.text,
            effectiveMarks
          );

          if (!matched) return next();

          const prefix = state.transaction((tx) => {
            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
            tx.annotations.set(copilotConsumedAnnotation, matched.consumed);
            if (matched.remaining.length > 0) {
              current.lane.revise(
                { hypothesisTail: matched.remaining },
                { tx }
              );
            } else {
              current.lane.abort({ tx });
            }
          });

          return next.after(prefix);
        }),
      ],
    };
  })
  .extend({
    shortcuts: {
      accept: {
        keys: 'tab',
        priority: 20,
        target: 'update',
      },
      reject: {
        keys: 'escape',
        target: 'update',
      },
    },
  });

/** Type definition of `CopilotPlugin`. */
export type CopilotDefinition = DefinitionOf<typeof CopilotPlugin>;
