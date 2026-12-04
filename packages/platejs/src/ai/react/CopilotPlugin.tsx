'use client';

import debounce from 'lodash/debounce.js';
import React from 'react';

import {
  ContentSlice,
  createEditorView,
  type DefinitionOf,
  type Descendant,
  NodeApi,
  type NodeKey,
  PathApi,
  PLUGINS,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
  TextApi,
  defineStateField,
  defineUpdateAnnotation,
  editorCommands,
  locateAt,
  txLocate,
} from '../../core';
import { hasNonWritableAt, subscribeSharedEditorViewState } from '../../facade';
import { MarkdownPlugin, type MarkdownStream } from '../../markdown';
import { type Editor, definePlugin } from '../../react/core';
import type { EditorVisibilityFilter } from '../lib/editorAgent';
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

type CallCompletionOptions = {
  api: string;
  prompt: string;
  body?: Record<string, unknown> | (() => Record<string, unknown>);
  credentials?: RequestCredentials;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  headers?: HeadersInit;
  onChunk?: (delta: string, accumulated: string) => boolean;
  onError?: (error: Error) => void;
  onFinish?: (prompt: string, completion: string) => void;
  onResponse?: (response: Response) => Promise<void> | void;
};

/** Transport and callback configuration for `CopilotPlugin` completion requests. */
export type CopilotCompleteOptions = Omit<
  CallCompletionOptions,
  'onChunk' | 'prompt'
>;

/** Reactive store state and configuration owned by `CopilotPlugin`. */
export type CopilotPluginState = {
  abortController: AbortController | null;
  autoTriggerQuery: (options: { editor: Editor }) => boolean;
  completeOptions: CopilotCompleteOptions | null;
  completion: string | null;
  debounceDelay: number;
  error: Error | null;
  filter: EditorVisibilityFilter;
  getNextWord: (options: { text: string }) => {
    firstWord: string;
    remainingText: string;
  };
  getPrompt: (options: { editor: Editor }) => string;
  isLoading: boolean;
  renderGhostText: (() => React.ReactNode) | null;
  shouldAbort: boolean;
  suggestionNodeKey: NodeKey | null;
  suggestionNodes: readonly Descendant[];
  suggestionText: string | null;
  triggerQuery: (options: { editor: Editor }) => boolean;
};

type CopilotSuggestionState = Readonly<{
  nodeKey: NodeKey | null;
  nodes: readonly Descendant[];
  point: Point | null;
  textNodeKey: NodeKey | null;
}>;

const EMPTY_NODES: readonly Descendant[] = Object.freeze([]);
const EMPTY_SUGGESTION_STATE: CopilotSuggestionState = Object.freeze({
  nodeKey: null,
  nodes: EMPTY_NODES,
  point: null,
  textNodeKey: null,
});

const COPILOT_SKIP_ABORT_TAG = 'skip-copilot-abort';

const copilotSuggestionField = defineStateField<CopilotSuggestionState>({
  collab: 'local',
  history: 'skip',
  initial: () => EMPTY_SUGGESTION_STATE,
  key: 'copilot.suggestion',
});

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
  filter: 'allow-all',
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
  renderGhostText: null,
  shouldAbort: true,
  suggestionNodeKey: null,
  suggestionNodes: EMPTY_NODES,
  suggestionText: null,
  autoTriggerQuery: ({ editor }) => {
    if (editor.read.getField(copilotSuggestionField).nodes.length > 0) {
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
    const filter = editor.plugin(CopilotPlugin).store.get('filter');

    return buildCopilotFIMPrompt(editor, filter);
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
  pendingPublish: readonly Descendant[] | null;
  point: Point | null;
  poisoned: boolean;
  rawAccepted: string;
  truncated: boolean;
};

/**
 * React plugin for inline ghost-text completions backed by `tx.setField`,
 * streaming inline Markdown parsing, parsed-node word acceptance, mark-aware
 * type-ahead, and visibility-filtered FIM prompts.
 */
export const CopilotPlugin = definePlugin(PLUGINS.copilot, {
  dependencies,
  editOnly: { on: false },
  stateFields: [copilotSuggestionField],
  initialState,
})
  .extend((context) => {
    let activeStream: ActiveStreamSession | null = null;
    let debouncedTrigger: ReturnType<
      typeof debounce<typeof triggerImmediately>
    > | null = null;
    let debouncedDelay: number | null = null;
    const views = new Set<HTMLElement>();
    let mounted = false;

    const isAIActive = () => {
      const ai = context.editor.plugin(AIPlugin);
      const aiState = ai.installed ? ai.store.get() : undefined;

      return (
        aiState?.status === 'streaming' ||
        aiState?.status === 'reviewing' ||
        aiState?.open === true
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

    const stop = () => {
      debouncedTrigger?.cancel();
      const { abortController } = context.store.get();

      activeStream = null;
      abortController?.abort();
      context.store.set({ abortController: null, isLoading: false });
    };

    const publishStreamNodes = (
      session: ActiveStreamSession,
      fullNodes: readonly Descendant[]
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

      if (context.editor.read.view.isComposing()) {
        session.pendingPublish = fullNodes;

        return;
      }

      session.pendingPublish = null;

      if (
        session.blockKey &&
        hasNonWritableAt(context.editor, session.blockKey)
      ) {
        stop();

        return;
      }

      context.editor.update((tx) => {
        tx.tags.add('history-skip');
        tx.tags.add(COPILOT_SKIP_ABORT_TAG);
        const liveSelection = tx.selection();
        const resolvedPoint =
          liveSelection && RangeApi.isCollapsed(liveSelection)
            ? liveSelection.anchor
            : session.point;
        const textNodeKey = resolvedPoint
          ? (tx.key(resolvedPoint.path) ?? null)
          : null;
        tx.setField(
          copilotSuggestionField,
          remaining.length > 0 && session.blockKey
            ? Object.freeze({
                nodeKey: session.blockKey,
                nodes: remaining,
                point: resolvedPoint,
                textNodeKey,
              })
            : EMPTY_SUGGESTION_STATE
        );
      });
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
      {
        api,
        body,
        credentials,
        fetch: fetcher = fetch,
        headers,
        prompt,
        onChunk,
        onError,
        onFinish,
        onResponse,
      }: CallCompletionOptions
    ) => {
      const { abortController } = session;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const isCurrent = () =>
        activeStream === session &&
        context.store.get('abortController') === abortController &&
        !abortController.signal.aborted &&
        isWritable() &&
        !isAIActive();
      const abortReader = () => {
        void reader?.cancel().catch(() => {});
      };
      abortController.signal.addEventListener('abort', abortReader, {
        once: true,
      });

      try {
        context.store.set({
          abortController,
          completion: '',
          error: null,
          isLoading: true,
        });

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

        let text = '';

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

        if (!isCurrent()) return null;

        onFinish?.(prompt, session.rawAccepted || text);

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
        onError?.(failure);
      } finally {
        abortController.signal.removeEventListener('abort', abortReader);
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
        commandEditor.read.view.isComposing() ||
        !triggerQuery?.({ editor: commandEditor })
      ) {
        return false;
      }

      const prompt = getPrompt?.({ editor: commandEditor });

      if (!prompt) return false;

      if (!completeOptions) {
        context.store.set({
          error: new Error(
            'CopilotPlugin requires completeOptions.api before requesting a completion.'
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
        pendingPublish: null,
        point:
          selection && RangeApi.isCollapsed(selection)
            ? selection.anchor
            : block
              ? (rootView.read.points.end(block[1]) ?? null)
              : null,
        poisoned: false,
        rawAccepted: '',
        truncated: false,
      };

      activeStream = session;

      const { headers } = completeOptions;
      const isHeaderTupleList = (
        value: unknown
      ): value is ReadonlyArray<readonly [string, string]> =>
        Array.isArray(value);

      await callCompletion(session, {
        prompt,
        ...completeOptions,
        headers:
          headers instanceof Headers
            ? Object.fromEntries(headers.entries())
            : isHeaderTupleList(headers)
              ? Object.fromEntries(headers)
              : headers
                ? { ...headers }
                : undefined,
        onChunk: (delta) => {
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
        onError: (error) => {
          context.store.set({ error });
          completeOptions.onError?.(error);
        },
        onFinish: (sourcePrompt, completion) => {
          if (isAIActive()) return;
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
            publishStreamNodes(session, finalNodes);
          }

          completeOptions.onFinish?.(sourcePrompt, completion);
        },
      });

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
          const current = tx.getField(copilotSuggestionField);

          if (current.nodes.length === 0) return false;

          const selection = tx.selection();
          const block = selection
            ? tx.nodes.block({ at: selection })
            : undefined;
          const liveBlockKey = block ? tx.key(block[1]) : null;

          if (
            !selection ||
            (current.nodeKey && liveBlockKey !== current.nodeKey) ||
            hasNonWritableAt(editor, selection)
          ) {
            tx.tags.add('history-skip');
            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
            tx.setField(copilotSuggestionField, EMPTY_SUGGESTION_STATE);

            return false;
          }

          updateContext.afterCommit(() => {
            stop();
          });

          tx.tags.add('history-push');
          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          tx.setField(copilotSuggestionField, EMPTY_SUGGESTION_STATE);
          tx.slice.replace(ContentSlice.closed(current.nodes));

          return undefined;
        },
        acceptNextWord: () => {
          const current = tx.getField(copilotSuggestionField);
          const { getNextWord, isLoading } = store.get();

          if (!getNextWord || current.nodes.length === 0) return false;

          const selection = tx.selection();
          const block = selection
            ? tx.nodes.block({ at: selection })
            : undefined;
          const liveBlockKey = block ? tx.key(block[1]) : null;

          if (
            !selection ||
            (current.nodeKey && liveBlockKey !== current.nodeKey) ||
            hasNonWritableAt(editor, selection)
          ) {
            tx.tags.add('history-skip');
            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
            tx.setField(copilotSuggestionField, EMPTY_SUGGESTION_STATE);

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
          const postSelection = tx.selection();
          const nextPoint =
            postSelection && RangeApi.isCollapsed(postSelection)
              ? postSelection.anchor
              : current.point;
          const nextTextNodeKey = nextPoint
            ? (tx.key(nextPoint.path) ?? null)
            : null;
          tx.setField(
            copilotSuggestionField,
            remaining.length > 0
              ? Object.freeze({
                  nodeKey: current.nodeKey,
                  nodes: remaining,
                  point: nextPoint,
                  textNodeKey: nextTextNodeKey,
                })
              : EMPTY_SUGGESTION_STATE
          );

          return undefined;
        },
        reject: () => {
          const current = tx.getField(copilotSuggestionField);
          const { abortController } = store.get();

          if (current.nodes.length === 0 && !abortController) return false;

          updateContext.afterCommit(() => {
            stop();
            store.set({ completion: null });
          });

          tx.tags.add('history-skip');
          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          tx.setField(copilotSuggestionField, EMPTY_SUGGESTION_STATE);

          return undefined;
        },
        setBlockSuggestion: txLocate(
          locateAt(0, 'key'),
          ({
            key = tx.getField(copilotSuggestionField).nodeKey,
            text,
          }: {
            text: string;
            key?: NodeKey | null;
          }) => {
            tx.tags.add('history-skip');
            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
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

            const resolvedTextNodeKey = resolvedPoint
              ? (tx.key(resolvedPoint.path) ?? null)
              : null;

            tx.setField(
              copilotSuggestionField,
              nodes.length > 0
                ? Object.freeze({
                    nodeKey: blockKey,
                    nodes,
                    point: resolvedPoint,
                    textNodeKey: resolvedTextNodeKey,
                  })
                : EMPTY_SUGGESTION_STATE
            );
          }
        ),
      }),
      api: ({ editor }) => ({
        stop,
        triggerSuggestion: () => resolveTrigger()(editor),
      }),
      on: {
        compositionEnd: () => {
          const session = activeStream;

          if (session?.pendingPublish) {
            const pending = session.pendingPublish;

            session.pendingPublish = null;
            publishStreamNodes(session, pending);
          }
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
        },
      },
    };
  })
  .extend((context) => {
    let previousSelection: Range | null = null;
    let cachedGhostValue: Readonly<{
      nodes: readonly Descendant[];
      render: () => React.ReactNode;
    }> | null = null;

    return {
      decorate: {
        observe: ({ editor, refresh, store }) => {
          const getActiveTextKey = (
            field: CopilotSuggestionState
          ): NodeKey | null => {
            if (field.nodes.length === 0 || !field.point) return null;
            if (
              (field.point.root ?? 'main') !==
              (editor.read.view.root() ?? 'main')
            ) {
              return null;
            }

            return field.textNodeKey ?? editor.key(field.point.path) ?? null;
          };

          let lastField = editor.read.getField(copilotSuggestionField);
          let lastRenderer = store.get().renderGhostText;
          let lastTextKey = getActiveTextKey(lastField);

          const sync = () => {
            const nextField = editor.read.getField(copilotSuggestionField);
            const nextRenderer = store.get().renderGhostText;
            const nextTextKey = getActiveTextKey(nextField);

            if (
              nextField === lastField &&
              nextRenderer === lastRenderer &&
              nextTextKey === lastTextKey
            ) {
              return;
            }

            const keys: NodeKey[] = [];

            if (lastTextKey) keys.push(lastTextKey);
            if (nextTextKey && nextTextKey !== lastTextKey) {
              keys.push(nextTextKey);
            }
            lastField = nextField;
            lastRenderer = nextRenderer;
            lastTextKey = nextTextKey;
            if (keys.length > 0) {
              refresh({ nodeKeys: keys });
            }
          };

          const unsubCommit = editor.subscribeCommit(() => {
            sync();
          });
          const unsubStore = store.subscribe(() => {
            sync();
          });

          return () => {
            unsubCommit();
            unsubStore();
          };
        },
        read: ({ editor, entry: [node, path], store }) => {
          if (!TextApi.isText(node)) return [];

          const field = editor.read.getField(copilotSuggestionField);

          if (field.nodes.length === 0 || !field.point) return [];
          if (
            (field.point.root ?? 'main') !== (editor.read.view.root() ?? 'main')
          ) {
            return [];
          }
          const entryKey = editor.key(path);

          if (
            field.textNodeKey
              ? entryKey !== field.textNodeKey
              : !PathApi.equals(field.point.path, path)
          ) {
            return [];
          }

          const GhostText = store.get().renderGhostText;

          if (!GhostText) return [];

          if (
            !cachedGhostValue ||
            cachedGhostValue.nodes !== field.nodes ||
            cachedGhostValue.render !== GhostText
          ) {
            cachedGhostValue = Object.freeze({
              nodes: field.nodes,
              render: GhostText,
            });
          }

          const offset = Math.max(
            0,
            Math.min(node.text.length, field.point.offset)
          );

          return [
            {
              at: {
                offset,
                path,
                ...(field.point.root !== undefined
                  ? { root: field.point.root }
                  : {}),
              },
              key: 'copilot-ghost',
              kind: 'widget',
              render: () => <GhostText />,
              side: 1,
              value: cachedGhostValue,
            },
          ];
        },
        static: false,
      },
      selectors: {
        isSuggested: (state, key: NodeKey) =>
          state.suggestionNodeKey === key && state.suggestionNodes.length > 0,
      },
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
      on: {
        blur: () => {
          context.api.stop();
          context.update.reject();
        },
        commit({ commit }) {
          const isHistoryRestore = commit.tags.includes('history-restore');
          const isHistoric = commit.tags.includes('historic');

          const currentField = context.editor.read.getField(
            copilotSuggestionField
          );

          if (
            !isHistoryRestore &&
            (!commit.changes.empty || commit.selectionChanged) &&
            context.store.get().shouldAbort &&
            !commit.tags.includes(COPILOT_SKIP_ABORT_TAG) &&
            (currentField.nodes.length > 0 ||
              context.store.get().abortController)
          ) {
            context.api.stop();

            if (currentField.nodes.length > 0) {
              context.update.reject();
            } else {
              context.store.set({ completion: null });
            }
          } else if (isHistoric && context.store.get().abortController) {
            context.api.stop();
          }

          const field = context.editor.read.getField(copilotSuggestionField);
          const currentStore = context.store.get();

          if (
            currentStore.suggestionNodeKey !== field.nodeKey ||
            currentStore.suggestionNodes !== field.nodes
          ) {
            context.store.set({
              suggestionNodeKey: field.nodeKey,
              suggestionNodes: field.nodes,
              suggestionText: getSuggestionPlainText(field.nodes),
            });
          }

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
            void context.api.triggerSuggestion();
          }

          previousSelection = selection;
        },
        mouseDown: () => {
          context.api.stop();
          context.update.reject();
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

          const current = state.getField(copilotSuggestionField);

          if (current.nodes.length === 0 || !current.nodeKey) {
            return next();
          }

          const block = state.nodes.block({ at: selection });
          const liveBlockKey = block ? state.key(block[1]) : null;

          if (liveBlockKey !== current.nodeKey) {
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
            current.nodes,
            input.text,
            effectiveMarks
          );

          if (!matched) return next();

          const prefix = state.transaction((tx) => {
            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
            tx.annotations.set(copilotConsumedAnnotation, matched.consumed);
            tx.setField(
              copilotSuggestionField,
              matched.remaining.length > 0
                ? Object.freeze({
                    nodeKey: current.nodeKey,
                    nodes: matched.remaining,
                    point: {
                      ...selection.anchor,
                      offset: selection.anchor.offset + input.text.length,
                    },
                    textNodeKey:
                      tx.key(selection.anchor.path) ?? current.textNodeKey,
                  })
                : EMPTY_SUGGESTION_STATE
            );
          });

          return next.after(prefix);
        }),
      ],
    };
  });

/** Type definition of `CopilotPlugin`. */
export type CopilotDefinition = DefinitionOf<typeof CopilotPlugin>;
