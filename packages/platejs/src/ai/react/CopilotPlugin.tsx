'use client';

import debounce from 'lodash/debounce.js';
import React from 'react';

import {
  type DefinitionOf,
  NodeApi,
  type NodeKey,
  PLUGINS,
  type Range,
  RangeApi,
  defineEffect,
  defineStateField,
  editorCommands,
  txLocate,
  locateAt,
} from '../../core';
import { hasNonWritableAt, subscribeSharedEditorViewState } from '../../facade';
import { markInnerWrapNodeChildren } from '../../internal/plugin/plateRuntime';
import { type MarkdownSerializeResult, MarkdownPlugin } from '../../markdown';
import { type Editor, definePlugin } from '../../react/core';
import { AIPlugin } from './AIPlugin';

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
  body?: Record<string, unknown>;
  credentials?: RequestCredentials;
  fetch?: typeof fetch;
  headers?: HeadersInit;
  onError?: (error: Error) => void;
  onFinish?: (prompt: string, completion: string) => void;
  onResponse?: (response: Response) => Promise<void> | void;
};

export type CopilotCompleteOptions = Omit<CallCompletionOptions, 'prompt'>;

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
  renderGhostText: (() => React.ReactNode) | null;
  shouldAbort: boolean;
  suggestionNodeKey: NodeKey | null;
  suggestionText: string | null;
  triggerQuery: (options: { editor: Editor }) => boolean;
};

type CopilotSuggestionState = {
  nodeKey: NodeKey | null;
  text: string | null;
};

const COPILOT_SKIP_ABORT_TAG = 'skip-copilot-abort';
const copilotSuggestionEffect = defineEffect<{
  next: CopilotSuggestionState;
  previous: CopilotSuggestionState;
}>({
  invert: ({ next, previous }) => ({ next: previous, previous: next }),
  key: 'copilot.suggestion',
});
const copilotSuggestionField = defineStateField<CopilotSuggestionState>({
  key: 'copilot.suggestion',
  collab: 'local',
  history: 'push',
  initial: () => ({ nodeKey: null, text: null }),
  reduce: (value, effect) =>
    effect.type === copilotSuggestionEffect ? effect.value.next : value,
});

const dependencies = [MarkdownPlugin] as const;

const requireMarkdownData = (result: MarkdownSerializeResult) => {
  if (result.ok) return result.data;

  throw new Error(result.diagnostics.map(({ message }) => message).join('\n'));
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
  renderGhostText: null,
  shouldAbort: true,
  suggestionNodeKey: null,
  suggestionText: null,
  autoTriggerQuery: ({ editor }) => {
    if (editor.read.getField(copilotSuggestionField).text) {
      return false;
    }

    const block = editor.read.nodes.block();

    return (
      !!block &&
      !editor.read.nodes.isEmpty(block[0]) &&
      NodeApi.string(block[0]).at(-1) === ' '
    );
  },
  getPrompt: ({ editor }) => {
    const block = editor.read.nodes.block({ mode: 'highest' });

    return block
      ? requireMarkdownData(
          editor.plugin(MarkdownPlugin).api.serialize({
            document: { children: [block[0]] },
          })
        )
      : '';
  },
  triggerQuery: ({ editor }) =>
    editor.read.selection.isCollapsed() && editor.read.selection.isAtBlockEnd(),
};

export const CopilotPlugin = definePlugin(PLUGINS.copilot, {
  dependencies,
  editOnly: { on: false },
  effectTypes: [copilotSuggestionEffect],
  stateFields: [copilotSuggestionField],
  initialState,
  update: ({ context, editor, store, tx }) => {
    const setSuggestion = (next: CopilotSuggestionState) => {
      tx.effects.emit(copilotSuggestionEffect, {
        next,
        previous: tx.getField(copilotSuggestionField),
      });
    };

    return {
      accept: () => {
        const { suggestionNodeKey, suggestionText } = store.get();

        if (!suggestionText?.length) return false;

        const selection = tx.selection();
        const block = selection ? tx.nodes.block({ at: selection }) : undefined;
        const liveBlockKey = block ? tx.key(block[1]) : null;

        if (
          !selection ||
          (suggestionNodeKey && liveBlockKey !== suggestionNodeKey) ||
          hasNonWritableAt(editor, selection)
        ) {
          tx.tags.add('history-skip');
          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          setSuggestion({ nodeKey: null, text: null });
          return false;
        }

        const parsed = editor.api.markdown.parseInline(suggestionText);

        if (!parsed.ok) return false;
        tx.tags.add(COPILOT_SKIP_ABORT_TAG);
        setSuggestion({ nodeKey: null, text: null });
        tx.slice.replace(parsed.slice);

        return undefined;
      },
      acceptNextWord: () => {
        const { getNextWord, suggestionNodeKey, suggestionText } = store.get();

        if (!getNextWord || !suggestionText?.length) return false;

        const selection = tx.selection();
        const block = selection ? tx.nodes.block({ at: selection }) : undefined;
        const liveBlockKey = block ? tx.key(block[1]) : null;

        if (
          !selection ||
          (suggestionNodeKey && liveBlockKey !== suggestionNodeKey) ||
          hasNonWritableAt(editor, selection)
        ) {
          tx.tags.add('history-skip');
          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          setSuggestion({ nodeKey: null, text: null });
          return false;
        }

        const { firstWord, remainingText } = getNextWord({
          text: suggestionText,
        });
        const parsed = editor.api.markdown.parseInline(firstWord);

        if (!parsed.ok) return false;
        tx.tags.add(COPILOT_SKIP_ABORT_TAG);
        setSuggestion({
          nodeKey: remainingText.length ? (suggestionNodeKey ?? null) : null,
          text: remainingText,
        });
        tx.slice.replace(parsed.slice);

        return undefined;
      },
      reject: () => {
        const { abortController, suggestionText } = store.get();

        if (!suggestionText?.length && !abortController) return false;

        context.afterCommit(() => {
          abortController?.abort();
          if (store.get('abortController') === abortController) {
            store.set({
              abortController: null,
              completion: null,
              isLoading: false,
            });
          }
        });

        tx.tags.add('history-skip');
        tx.tags.add(COPILOT_SKIP_ABORT_TAG);
        setSuggestion({ nodeKey: null, text: null });
        return undefined;
      },
      setBlockSuggestion: txLocate(
        locateAt(0, 'key'),
        ({
          key = store.get().suggestionNodeKey,
          text,
        }: {
          text: string;
          key?: NodeKey | null;
        }) => {
          tx.tags.add('history-skip');
          const block = tx.nodes.block();
          const blockKey = key ?? (block ? tx.key(block[1]) : null);

          if (!blockKey || hasNonWritableAt(editor, blockKey)) return;

          setSuggestion({ nodeKey: blockKey, text });
        }
      ),
      setSuggestion: txLocate(locateAt(0, 'nodeKey'), setSuggestion),
    };
  },
})
  .extend((context) => {
    let debouncedTrigger: ReturnType<
      typeof debounce<typeof triggerImmediately>
    > | null = null;
    const views = new Set<HTMLElement>();
    let mounted = false;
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
      abortController?.abort();
      context.store.set({ abortController: null, isLoading: false });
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
    const callCompletion = async ({
      api,
      body,
      credentials,
      fetch: fetcher = fetch,
      headers,
      prompt,
      onError,
      onFinish,
      onResponse,
    }: CallCompletionOptions) => {
      const abortController = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const isAIActive = () => {
        const ai = context.editor.plugin(AIPlugin);
        const aiState = ai.installed ? ai.store.get() : undefined;

        return (
          aiState?.status === 'streaming' ||
          aiState?.status === 'reviewing' ||
          aiState?.open === true
        );
      };
      const isCurrent = () =>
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
        context.store.set({ isLoading: true });
        context.store.set({ error: null });

        context.store.set({ abortController });
        context.store.set({ completion: '' });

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
          body: JSON.stringify({ prompt, ...body }),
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
        if (!response.body) throw new Error('The response body is empty.');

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
          }
        } else {
          reader = response.body.getReader();
          const decoder = new TextDecoder();

          while (true) {
            const { done, value } = await reader.read();
            if (!isCurrent()) {
              await reader.cancel().catch(() => {});
              return null;
            }

            if (done) break;

            text += decoder.decode(value, { stream: true });
            context.store.set({ completion: text });
          }

          const tail = decoder.decode();

          if (tail) {
            text += tail;
            context.store.set({ completion: text });
          }
        }

        if (!text) {
          throw new Error('The response does not contain completion text.');
        }

        onFinish?.(prompt, text);
        return text;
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
        if (context.store.get('abortController') === abortController) {
          context.store.set({ abortController: null, isLoading: false });
        }
      }
      return undefined;
    };
    async function triggerImmediately(commandEditor: Editor) {
      const { completeOptions, getPrompt, isLoading, triggerQuery } =
        context.store.get();
      const ai = context.editor.plugin(AIPlugin);
      const aiState = ai.installed ? ai.store.get() : undefined;

      if (
        !isWritable() ||
        isLoading ||
        aiState?.status === 'streaming' ||
        aiState?.status === 'reviewing' ||
        aiState?.open === true ||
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

      const block = commandEditor.read.nodes.block();
      const blockKey = block ? commandEditor.key(block[1]) : null;

      const { headers } = completeOptions;
      const isHeaderTupleList = (
        value: unknown
      ): value is ReadonlyArray<readonly [string, string]> =>
        Array.isArray(value);

      await callCompletion({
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
        onError: (error) => {
          context.store.set({ error });
          completeOptions.onError?.(error);
        },
        onFinish: (sourcePrompt, completion) => {
          const activeAI = context.editor.plugin(AIPlugin);
          const activeAIState = activeAI.installed
            ? activeAI.store.get()
            : undefined;

          if (
            activeAIState?.status === 'streaming' ||
            activeAIState?.status === 'reviewing' ||
            activeAIState?.open === true
          ) {
            return;
          }
          if (blockKey && hasNonWritableAt(commandEditor, blockKey)) return;

          context.update.setBlockSuggestion({
            key: blockKey,
            text: completion,
          });
          completeOptions.onFinish?.(sourcePrompt, completion);
        },
      });

      return undefined;
    }

    debouncedTrigger = context.store.get().debounceDelay
      ? debounce(triggerImmediately, context.store.get().debounceDelay)
      : null;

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
      api: ({ editor }) => ({
        stop,
        triggerSuggestion: () =>
          (debouncedTrigger ?? triggerImmediately)(editor),
      }),
    };
  })
  .extend((context) => {
    let previousSelection: Range | null = null;

    return {
      slots: {
        wrapNodeChildren: markInnerWrapNodeChildren(() => {
          const GhostText = context.store.get().renderGhostText;

          if (!GhostText) return undefined;

          return ({ children }) => (
            <>
              {children}
              <GhostText />
            </>
          );
        }),
      },
      selectors: {
        isSuggested: (state, key: NodeKey) => state.suggestionNodeKey === key,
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
          if (
            (!commit.changes.empty || commit.selectionChanged) &&
            context.store.get().shouldAbort &&
            !commit.tags.includes(COPILOT_SKIP_ABORT_TAG) &&
            (context.store.get().suggestionText?.length ||
              context.store.get().abortController)
          ) {
            context.api.stop();
            context.update.reject();
            context.store.set({
              completion: null,
              suggestionNodeKey: null,
              suggestionText: null,
            });
          }

          const next = commit.effects.findLast(
            (candidate) => candidate.type === copilotSuggestionEffect
          )?.value.next;

          if (next) {
            context.store.set({
              suggestionNodeKey: next.nodeKey,
              suggestionText: next.text,
            });
          }
          if (!commit.selectionChanged) return;

          const selection = context.editor.read.selection();

          if (
            selection &&
            (!previousSelection ||
              !RangeApi.equals(previousSelection, selection)) &&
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
          const { suggestionText } = context.store.get();

          if (!suggestionText?.startsWith(input.text)) return next();

          const prefix = state.transaction((tx) => {
            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
            tx.effects.emit(copilotSuggestionEffect, {
              next: {
                nodeKey: context.store.get().suggestionNodeKey ?? null,
                text: suggestionText.slice(input.text.length),
              },
              previous: tx.getField(copilotSuggestionField),
            });
          });

          return next.after(prefix);
        }),
      ],
    };
  });

export type CopilotDefinition = DefinitionOf<typeof CopilotPlugin>;
