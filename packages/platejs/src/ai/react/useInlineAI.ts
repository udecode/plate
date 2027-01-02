'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { type Editor, hasPlugin } from '../../core';
import { createStateStore } from '../../core/stores';
import { focusEditor } from '../../dom';
import { useEditor, useEditorReadOnly, usePluginStore } from '../../react';
import { readAISelectionExcerpt, targetBelow } from '../context';
import type { AIDraft, AIRefusal } from '../types';
import {
  aiAccept,
  aiClose,
  aiFinish,
  AIPlugin,
  aiReject,
  aiSet,
  aiStart,
  draftOf,
  type InlineAIState,
  optionsOf,
  storeOf,
} from './AIPlugin';
import {
  type InlineAIIntent,
  type InlineContext,
  requestFor,
} from './inline-request';
import { useLatest } from './useEditorAI';

/** A question about the selection and its answer, which only the menu shows. */
export type InlineAIAsk = Readonly<{
  /** The answer so far, as Markdown. */
  answer: string;
  /** Empty while the menu waits for the question. */
  question: string;
  /** What the question is about, as Markdown. */
  selectionMarkdown: string;
  status: 'done' | 'prompt' | 'streaming';
}>;
/** Transport status of the inline AI chat request lifecycle. */
export type InlineAIChatStatus = 'error' | 'ready' | 'streaming' | 'submitted';
/** A comment that a model makes on a block. */
export type InlineAICommentPayload = Readonly<{
  blockRef: string;
  comment: string;
  /** The words that the comment is about. */
  content: string;
  model?: string;
}>;
/** Takes what the transport receives. Anything from a run that is over is ignored. */
export type InlineAIStreamSink = Readonly<{
  getActiveRunId(): number | null;
  onComment(item: InlineAICommentPayload, runId?: number | null): void;
  onError(error: Error, runId?: number | null): void;
  onFinish(
    info?: Readonly<{ isAbort?: boolean; isError?: boolean }>,
    runId?: number | null
  ): void;
  onTableCell(
    cell: Readonly<{ markdown: string; ref: string }>,
    runId?: number | null
  ): void;
  onTextDelta(delta: string, runId?: number | null): void;
}>;
/** What an inline AI menu shows and does. */
export type InlineAIChat = Readonly<{
  /** The open question about the selection, or null. */
  ask: InlineAIAsk | null;
  /** Has the menu wait for a question. */
  beginAsk(): void;
  demoMode: boolean;
  /** Stops an answer and drops the question. */
  endAsk(): void;
  /** Why the last request or answer failed, for the person. */
  error: string | null;
  /** Puts the answer under the selection. False when it was refused, and `error` says why. */
  insertAsk(options?: Readonly<{ suggest?: boolean }>): boolean;
  intent: InlineAIIntent | null;
  /** Drops the last answer and sends its prompt again. */
  reload(): boolean;
  /** Stops the request and closes the menu. */
  reset(): void;
  /** `submitted` until the first part of the answer comes. */
  status: InlineAIChatStatus;
  /** Stops the request and keeps what came in for review. */
  stop(): void;
  /** Sends a prompt about the selection, or one that refines the answer in review. False when it was refused. */
  submit(
    prompt: string,
    options?: Readonly<{ intent?: InlineAIIntent }>
  ): boolean;
}>;
type Options = Readonly<{
  /** Whether comments can be made. With the comments plugin when omitted. */
  canComment?: (editor: Editor) => boolean;
  demoMode?: boolean;
  /** `signal` ends with the run, for a comment that takes time to save. */
  onComment?: (
    item: InlineAICommentPayload,
    context: Readonly<{ editor: Editor; signal: AbortSignal }>
  ) => void;
  onReset?: () => void;
  previewThrottleMs?: number;
  /** What a question says that it is about. The selection as the lens shows it when omitted. */
  readSelectionExcerpt?: (editor: Editor) => string;
  send: (
    request: Readonly<{
      ctx: InlineContext;
      editor: Editor;
      runId: number;
      text: string;
    }>
  ) => void;
  /** The status of the transport, when it has one of its own. */
  status?: InlineAIChatStatus;
  stopTransport: () => unknown;
}>;

/** One request and what came back for it. */
interface Run {
  readonly abort: AbortController;
  readonly cells: Record<string, string>;
  /** Null for a question and for comments, which do not write. */
  readonly draft: AIDraft | null;
  readonly id: number;
  readonly intent: InlineAIIntent;
  isDone: boolean;
  readonly previousDraft: string | null;
  readonly prompt: string;
  text: string;
  timer: ReturnType<typeof setTimeout> | null;
}
interface ChatState {
  readonly ask: InlineAIAsk | null;
  readonly error: string | null;
  readonly intent: InlineAIIntent | null;
  readonly status: InlineAIChatStatus;
}

const THROTTLE = 32;
const START: ChatState = {
  ask: null,
  error: null,
  intent: null,
  status: 'ready',
};
/** The message in what a route answers with an error. */
function messageOf({ message }: Error): string {
  try {
    const { error } = JSON.parse(message) as { error?: unknown };
    if (typeof error === 'string') return error;
  } catch {
    // Not every error is JSON.
  }
  return message || 'The AI request failed.';
}
/** A refusal in words for a person. The reasons for a wrong or a late answer are written for a model. */
const reasonOf = ({ code, reason }: AIRefusal): string =>
  code === 'stale'
    ? 'The document changed while the AI was writing. Try again.'
    : code === 'invalid'
      ? 'The AI output could not be applied.'
      : reason;

/** Runs the requests of one editor. `now` gives the options of the last render, and whether its view only reads. */
function createInlineAI(
  editor: Editor,
  now: () => Options & Readonly<{ isReadOnly: boolean }>
) {
  const store = createStateStore<ChatState>(START);
  let last: Run | null = null;
  let count = 0;

  /** The run, unless it is over or another one is meant. */
  const current = (id?: number | null): Run | null =>
    last && !last.isDone && (id === undefined || id === last.id) ? last : null;
  const setAsk = (change: Partial<InlineAIAsk>): void =>
    store.set(({ ask }) => ({ ask: ask && { ...ask, ...change } }));
  const stopTransport = async (): Promise<void> => {
    try {
      await now().stopTransport();
    } catch {
      // A transport that is already closed cannot be stopped.
    }
  };
  const end = (run: Run, isStopped: boolean): void => {
    if (run.timer) clearTimeout(run.timer);
    run.isDone = true;
    if (isStopped) run.abort.abort();
    store.set({ status: 'ready' });
  };
  const show = (run: Run): void => {
    if (run.intent === 'ask') setAsk({ answer: run.text, status: 'streaming' });
    else aiSet(editor, run.intent === 'table' ? { ...run.cells } : run.text);
  };
  /** Shows the first part at once and the next ones in steps. */
  const arrive = (run: Run): void => {
    const isFirst = store.get('status') === 'submitted';
    store.set({ status: 'streaming' });
    if (isFirst) show(run);
    else {
      run.timer ??= setTimeout(() => {
        run.timer = null;
        show(run);
      }, now().previewThrottleMs ?? THROTTLE);
    }
  };
  /** Ends a run and keeps what came in. */
  const settle = (run: Run, isStopped: boolean): void => {
    end(run, isStopped);
    const { cells, intent, text } = run;
    if (intent === 'ask') {
      const answer = text.trim();
      setAsk({ answer, status: answer ? 'done' : 'prompt' });
      if (!answer && !isStopped) {
        store.set({ error: 'The AI returned no answer.' });
      }
    } else if (intent === 'comment') {
      if (!isStopped) aiClose(editor);
    } else if (isStopped && !text.trim() && !Object.keys(cells).length) {
      aiReject(editor);
    } else {
      show(run);
      aiFinish(editor);
    }
  };
  /** Ends a run that nobody waits for anymore. */
  const retire = (): void => {
    const run = current();
    if (!run) return;
    end(run, true);
    void stopTransport();
  };
  const selection = (): string =>
    now().readSelectionExcerpt?.(editor) ??
    readAISelectionExcerpt(editor, optionsOf(editor).lens).markdown;

  const send = (
    prompt: string,
    wanted?: InlineAIIntent,
    refined?: string | null
  ): boolean => {
    const text = prompt.trim();
    const isReadOnly = editor.readOnly || now().isReadOnly;
    if (!text || isReadOnly || !hasPlugin(editor, AIPlugin)) return false;
    const fail = (error: string): false => {
      store.set({ error });
      return false;
    };
    let intent = wanted;
    let previousDraft = refined ?? null;
    const { changeId, status } = storeOf(editor).get();
    if (status === 'review' && refined === undefined && last?.text.trim()) {
      previousDraft = last.text;
      intent ??= last.intent;
    }
    // The request reads the document without the last suggestion. An answer that is not in it can wait until a new one starts.
    const dropped = changeId === null ? null : aiReject(editor);
    if (dropped && !dropped.ok) return fail(reasonOf(dropped));
    const options = now();
    const { lens } = optionsOf(editor);
    const request = requestFor(editor, lens, {
      canComment: options.canComment,
      intent,
      previousDraft,
      prompt: text,
    });
    if (typeof request === 'string') return fail(request);
    const { ctx, start } = request;
    retire();
    const started = start ? aiStart(editor, start) : aiReject(editor);
    if (!started.ok) return fail(reasonOf(started));
    count += 1;
    last = {
      abort: new AbortController(),
      cells: {},
      draft: start ? draftOf(editor) : null,
      id: count,
      intent: ctx.intent,
      isDone: false,
      previousDraft,
      prompt: text,
      text: '',
      timer: null,
    };
    store.set({
      ask:
        ctx.intent === 'ask'
          ? {
              answer: '',
              question: text,
              selectionMarkdown: selection(),
              status: 'streaming',
            }
          : null,
      error: null,
      intent: ctx.intent,
      status: 'submitted',
    });
    options.send({ ctx, editor, runId: count, text });
    return true;
  };

  const stop = (): void => {
    const run = current();
    if (run) settle(run, true);
    void stopTransport();
  };
  const actions = {
    beginAsk: () =>
      store.set({
        ask: {
          answer: '',
          question: '',
          selectionMarkdown: selection(),
          status: 'prompt',
        },
      }),
    endAsk() {
      if (current()?.intent === 'ask') stop();
      store.set({ ask: null });
    },
    insertAsk({ suggest = false }: Readonly<{ suggest?: boolean }> = {}) {
      const { ask } = store.get();
      if (ask?.status !== 'done' || now().isReadOnly) return false;
      const target = targetBelow(editor, optionsOf(editor).lens);
      if (!target) return false;
      const delivery = suggest ? 'suggest' : 'direct';
      const started = aiStart(editor, { target });
      if (started.ok) aiSet(editor, ask.answer);
      const landed = started.ok
        ? aiAccept(editor, { delivery, place: 'below' })
        : started;
      if (!landed.ok) {
        aiReject(editor);
        store.set({ error: reasonOf(landed) });
        return false;
      }
      store.set({ ask: null });
      focusEditor(editor);
      return true;
    },
    reload: () => !!last && send(last.prompt, last.intent, last.previousDraft),
    reset() {
      stop();
      last = null;
      store.set(START);
      now().onReset?.();
      aiClose(editor);
    },
    stop,
    submit: (
      prompt: string,
      { intent }: Readonly<{ intent?: InlineAIIntent }> = {}
    ) => send(prompt, intent),
  };
  const sink: InlineAIStreamSink = {
    getActiveRunId: () => last?.id ?? null,
    onComment(item, id) {
      const run = current(id);
      if (!run) return;
      store.set({ status: 'streaming' });
      now().onComment?.(item, { editor, signal: run.abort.signal });
    },
    onError(error, id) {
      const run = current(id);
      if (!run) return;
      settle(run, true);
      store.set({ error: messageOf(error), status: 'error' });
    },
    onFinish(how, id) {
      const { isAbort = false, isError = false } = how ?? {};
      const run = current(id);
      if (run && !isError) settle(run, isAbort);
    },
    onTableCell({ markdown, ref }, id) {
      const run = current(id);
      if (run?.intent !== 'table') return;
      run.cells[ref] = markdown;
      arrive(run);
    },
    onTextDelta(delta, id) {
      const run = current(id);
      if (!run || run.intent === 'comment' || run.intent === 'table') return;
      run.text += delta;
      arrive(run);
    },
  };
  /** Follows the menu, which a person can close or stop without this. */
  const watch = (state: InlineAIState, before: InlineAIState): void => {
    const run = current();
    const isClosed = before.isOpen && !state.isOpen;
    const isLost =
      run?.draft &&
      (state.status !== 'streaming' || draftOf(editor) !== run.draft);
    if (isLost || (isClosed && run)) retire();
    if (isClosed) store.set({ ask: null, error: null });
  };
  return {
    actions,
    read: () => store.get(),
    retire,
    sink,
    stop,
    subscribe: store.subscribe,
    watch,
  };
}

/** Asks a model about the selection from an inline menu. `sink` takes what the transport of the app receives. */
export function useInlineAI(
  options: Options
): Readonly<{ chat: InlineAIChat; sink: InlineAIStreamSink }> {
  const editor = useEditor();
  const isReadOnly = useEditorReadOnly();
  const now = useLatest({ ...options, isReadOnly });
  const inline = useMemo(() => createInlineAI(editor, now), [editor, now]);
  const { actions, read, sink, subscribe } = inline;
  const state = useSyncExternalStore(subscribe, read, read);
  const refusal = usePluginStore(AIPlugin, 'refusal');
  const [mounts] = useState(() => new WeakMap<object, number>());

  useEffect(() => {
    if (isReadOnly) inline.stop();
  }, [inline, isReadOnly]);
  useEffect(() => {
    if (!hasPlugin(editor, AIPlugin)) return undefined;
    const id = (mounts.get(inline) ?? 0) + 1;
    mounts.set(inline, id);
    const unsubscribe = storeOf(editor).subscribe(inline.watch);
    return () => {
      unsubscribe();
      inline.retire();
      // Strict mode mounts again at once, and the menu that is open then has to stay.
      queueMicrotask(() => {
        if (mounts.get(inline) === id) aiClose(editor);
      });
    };
  }, [editor, inline, mounts]);

  const { ask, intent } = state;
  const { demoMode = false, status = state.status } = options;
  const error = state.error ?? (refusal && reasonOf(refusal));
  const chat = useMemo(
    (): InlineAIChat => ({ ...actions, ask, demoMode, error, intent, status }),
    [actions, ask, demoMode, error, intent, status]
  );
  return { chat, sink };
}
