'use client';

import * as React from 'react';

import {
  type Editor,
  type ElementNode,
  getPluginStore,
  hasPlugin,
} from '../../core';
import { focusEditor } from '../../dom';
import { useEditor, useEditorReadOnly } from '../../react';
import type { AIContextRecordProvider, AIVisibilityLens } from '../plugin';
import type { AIDraftTableCellRecord } from '../plugin/aiDraftSession';
import type { IndexPath as Path } from '../plugin/aiTree.internal';
import {
  buildInlineAIRequest,
  describeInlineAIActionResult,
  describeInlineAIError,
  type InlineAIBlockRef,
  type InlineAIIntent,
  type InlineAIRequestContext,
  readAISelectionExcerpt,
} from '../plugin/inlineAIRequest.internal';
import {
  aiApply,
  aiDiscard,
  aiFinish,
  AIPlugin,
  type AIPluginState,
  aiPushTableCell,
  aiReset,
  aiSet,
  aiSetError,
  aiStart,
  aiStop,
  aiSuggest,
  getAIOwnerEditor,
} from './AIPlugin';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

export type { InlineAIBlockRef, InlineAIIntent, InlineAIRequestContext };

/** A question about the selection and its answer, shown in the menu only. */
export type InlineAIAsk = Readonly<{
  /** The Markdown answered so far; complete once `status` is `done`. */
  answer: string;
  /** Empty while the menu still waits for the question. */
  question: string;
  /** The selection the question is about, as Markdown. */
  selectionMarkdown: string;
  status: 'done' | 'prompt' | 'streaming';
}>;

/** Transport status of the active inline Ask AI request. */
export type InlineAIChatStatus = 'error' | 'ready' | 'streaming' | 'submitted';

/** Streamed table cell update delivered by an inline AI transport. */
export type InlineAITableCellPayload = Pick<
  AIDraftTableCellRecord,
  'markdown' | 'ref'
>;

/** Streamed review comment item delivered by an inline AI transport. */
export type InlineAICommentPayload = Readonly<{
  blockRef: string;
  comment: string;
  content: string;
  model?: string;
}>;

/** Payload passed to the transport's `send` handler when a run starts. */
export type InlineAIControllerSendPayload = Readonly<{
  ctx: InlineAIRequestContext;
  editor: Editor;
  runId: number;
  text: string;
}>;

/** Imperative sink that feeds transport stream events back into the controller. */
export type InlineAIStreamSink = Readonly<{
  getActiveRunId: () => number | null;
  onComment: (item: InlineAICommentPayload, runId?: number | null) => void;
  onError: (error: Error, runId?: number | null) => void;
  onFinish: (
    info?: Readonly<{ isAbort?: boolean; isError?: boolean }>,
    runId?: number | null
  ) => void;
  onTableCell: (cell: InlineAITableCellPayload, runId?: number | null) => void;
  onTextDelta: (delta: string, runId?: number | null) => void;
}>;

/** The inline Ask AI controller contract consumed by inline AI menu UIs. */
export type InlineAIChat = Readonly<{
  /** The open question about the selection, or `null` outside ask mode. */
  ask: InlineAIAsk | null;
  /** Puts the menu in ask mode; the next `ask` submit answers in the menu. */
  beginAsk: () => void;
  /** `true` when the active transport is marked as a demo preview. */
  demoMode: boolean;
  /** Stops any answer and leaves ask mode. The document is untouched. */
  endAsk: () => void;
  /** The latest error or refusal, shown in the menu. */
  error: string | null;
  /**
   * Inserts the answer below the selection, as a tracked suggestion with
   * `suggest`. `false` when refused; the menu then shows why.
   */
  insertAsk: (options?: Readonly<{ suggest?: boolean }>) => boolean;
  /** The intent of the latest request, or `null` before the first one. */
  intent: InlineAIIntent | null;
  /** Discards the latest output and sends its prompt again. */
  reload: () => boolean;
  /** Stops the request and closes the menu. */
  reset: () => void;
  /** `submitted` until the first chunk arrives, then `streaming`. */
  status: InlineAIChatStatus;
  /** Stops the request and keeps what already landed for review. */
  stop: () => void;
  /**
   * Sends `prompt` about the current selection; `false` when refused. While a
   * draft is in review, `prompt` refines that draft instead of starting over.
   */
  submit: (
    prompt: string,
    options?: Readonly<{ editor?: Editor; intent?: InlineAIIntent }>
  ) => boolean;
}>;

/** Options configuring the transport-agnostic inline Ask AI controller hook. */
export type UseInlineAIControllerOptions = Readonly<{
  authorId?: string;
  canComment?: (editor: Editor) => boolean;
  demoMode?: boolean;
  getSelectedTableCells?: (
    editor: Editor
  ) => ReadonlyArray<readonly [ElementNode, Path]>;
  lens?: AIVisibilityLens;
  onComment?: (
    item: InlineAICommentPayload,
    context: Readonly<{ editor: Editor; signal: AbortSignal }>
  ) => void;
  onReset?: () => void;
  previewThrottleMs?: number;
  readSelectionExcerpt?: (editor: Editor) => string;
  recordProviders?: readonly AIContextRecordProvider[];
  send: (payload: InlineAIControllerSendPayload) => void;
  /** Optional external status (e.g. from AI SDK `useChat`); tracked internally when omitted. */
  status?: InlineAIChatStatus;
  stopTransport: () => unknown;
}>;

/** Return value of `useInlineAIController`: the UI controller and transport event sink. */
export type UseInlineAIControllerResult = Readonly<{
  chat: InlineAIChat;
  sink: InlineAIStreamSink;
}>;

type InlineAIRun = {
  comments: AbortController;
  editor: Editor;
  finished: boolean;
  id: number;
  intent: InlineAIIntent;
  /** Receives the answer so far; an `ask` run shows it instead of a draft. */
  onAnswer: ((answer: string) => void) | null;
  previewStarted: boolean;
  previewTimer: ReturnType<typeof setTimeout> | null;
  /** The draft a follow-up refines; `reload` refines the same one again. */
  previousDraft: string | null;
  prompt: string;
  sessionId: number | null;
  text: string;
};

const isBusy = (status: InlineAIChatStatus) =>
  status === 'submitted' || status === 'streaming';

const stopTransportSafely = (stopTransport: () => unknown) => {
  try {
    void Promise.resolve(stopTransport()).catch(() => undefined);
  } catch {
    // Ignore synchronous adapter stop failures.
  }
};

const clearPreviewTimer = (run: InlineAIRun | null) => {
  if (!run?.previewTimer) return;

  clearTimeout(run.previewTimer);
  run.previewTimer = null;
};

const flushRunPreview = (run: InlineAIRun) => {
  clearPreviewTimer(run);

  if (run.finished || run.comments.signal.aborted) return;
  if (run.onAnswer) {
    run.onAnswer(run.text);
    return;
  }
  if (
    hasPlugin(run.editor, AIPlugin) &&
    getPluginStore(run.editor, AIPlugin).get('status') === 'streaming'
  ) {
    aiSet(run.editor, run.text, run.sessionId ?? undefined);
  }
};

const scheduleRunPreview = (run: InlineAIRun, throttleMs: number) => {
  if (!run.previewStarted) {
    run.previewStarted = true;
    flushRunPreview(run);
    return;
  }

  if (!run.previewTimer) {
    run.previewTimer = setTimeout(() => {
      run.previewTimer = null;
      flushRunPreview(run);
    }, throttleMs);
  }
};

const isRunActiveFor = (
  run: InlineAIRun | null,
  runId: number | null | undefined
): run is InlineAIRun => {
  if (!run || run.comments.signal.aborted || run.finished) return false;
  return runId === undefined || run.id === runId;
};

const clearRun = (run: InlineAIRun | null) => {
  clearPreviewTimer(run);
  run?.comments.abort();
};

const createStatusStore = () => {
  let current: InlineAIChatStatus = 'ready';
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next: InlineAIChatStatus) => {
      if (current === next) return;
      current = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

const settleStoppedRun = (
  run: InlineAIRun | null,
  fallbackEditor: Editor,
  setStatus: (next: InlineAIChatStatus) => void,
  setAsk: React.Dispatch<React.SetStateAction<InlineAIAsk | null>>
) => {
  clearRun(run);
  setStatus('ready');

  if (run?.intent === 'ask') {
    const answer = run.text.trim();
    run.finished = true;
    setAsk(
      (current) =>
        current && { ...current, answer, status: answer ? 'done' : 'prompt' }
    );
    return;
  }

  if (run) run.finished = true;

  const targetEditor = run?.editor ?? fallbackEditor;
  if (
    !hasPlugin(targetEditor, AIPlugin) ||
    getPluginStore(targetEditor, AIPlugin).get('status') !== 'streaming'
  ) {
    return;
  }

  if (run && (run.intent === 'edit' || run.intent === 'generate')) {
    aiSet(targetEditor, run.text, run.sessionId ?? undefined);
  }

  const result = aiStop(targetEditor, run?.sessionId ?? undefined);
  if (result.status === 'refused' || result.status === 'stale') {
    const message = describeInlineAIActionResult(result);
    if (message) aiSetError(targetEditor, message);
  }
};

const useAIPluginField = <K extends keyof AIPluginState>(
  editor: Editor,
  key: K,
  fallback: AIPluginState[K]
): AIPluginState[K] => {
  const owner = getAIOwnerEditor(editor);
  const store = hasPlugin(owner, AIPlugin)
    ? getPluginStore(owner, AIPlugin)
    : null;
  const subscribe = React.useCallback(
    (listener: () => void) => (store ? store.subscribe(listener) : () => {}),
    [store]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => (store ? store.get(key) : fallback),
    () => fallback
  );
};

/**
 * Transport-agnostic inline Ask AI controller for an editor root: builds
 * client request context, fences `AIPlugin` draft sessions, throttles
 * streaming previews, handles follow-up refinement, read-only and StrictMode
 * lifecycles, and lands answers, table cells, and comments.
 */
export function useInlineAIController(
  options: UseInlineAIControllerOptions
): UseInlineAIControllerResult {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const editorRef = React.useRef(editor);
  const optionsRef = React.useRef(options);
  const runRef = React.useRef<InlineAIRun | null>(null);
  const nextRunIdRef = React.useRef(0);
  const [intent, setIntent] = React.useState<InlineAIIntent | null>(null);
  const [ask, setAsk] = React.useState<InlineAIAsk | null>(null);
  const [statusStore] = React.useState(createStatusStore);
  const internalStatus = React.useSyncExternalStore(
    statusStore.subscribe,
    statusStore.get,
    statusStore.get
  );
  const menuOpen = useAIPluginField(editor, 'open', false);
  const aiStatus = useAIPluginField(editor, 'status', 'idle');
  const sessionError = useAIPluginField(editor, 'error', null);
  const status = options.status ?? internalStatus;
  const statusRef = React.useRef(status);

  useIsomorphicLayoutEffect(() => {
    editorRef.current = editor;
    optionsRef.current = options;
    statusRef.current = status;
  });

  const sink = React.useMemo<InlineAIStreamSink>(
    () => ({
      getActiveRunId: () => runRef.current?.id ?? null,
      onComment: (item, runId) => {
        const run = runRef.current;
        if (!isRunActiveFor(run, runId)) return;
        statusStore.set('streaming');
        optionsRef.current.onComment?.(item, {
          editor: run.editor,
          signal: run.comments.signal,
        });
      },
      onError: (caught, runId) => {
        const run = runRef.current;
        if (!isRunActiveFor(run, runId)) return;
        statusStore.set('error');
        aiSetError(run.editor, describeInlineAIError(caught));
        if (run.intent === 'ask') {
          clearPreviewTimer(run);
          run.finished = true;
          setAsk((current) => current && { ...current, status: 'prompt' });
        }
      },
      onFinish: (info, runId) => {
        const run = runRef.current;
        if (!isRunActiveFor(run, runId) || info?.isError) {
          return;
        }
        if (info?.isAbort) {
          settleStoppedRun(run, run.editor, statusStore.set, setAsk);
          return;
        }
        clearPreviewTimer(run);
        run.finished = true;
        statusStore.set('ready');

        if (run.intent === 'ask') {
          const answer = run.text.trim();
          if (!answer) aiSetError(run.editor, 'The AI returned no answer.');
          setAsk(
            (current) =>
              current && {
                ...current,
                answer,
                status: answer ? 'done' : 'prompt',
              }
          );
          return;
        }
        if (run.intent === 'comment') {
          aiReset(run.editor);
          return;
        }
        if (run.intent === 'table') {
          if (
            getPluginStore(run.editor, AIPlugin).get('status') === 'streaming'
          ) {
            aiSetError(run.editor, 'The AI did not update any cell.');
          }
          return;
        }

        aiSet(run.editor, run.text, run.sessionId ?? undefined);
        const message = describeInlineAIActionResult(
          aiFinish(run.editor, run.sessionId ?? undefined)
        );
        if (message) aiSetError(run.editor, message);
      },
      onTableCell: (cell, runId) => {
        const run = runRef.current;
        if (!isRunActiveFor(run, runId)) return;
        statusStore.set('streaming');
        const result = aiPushTableCell(
          run.editor,
          { markdown: cell.markdown, ref: cell.ref },
          run.sessionId ?? undefined
        );
        if (result.status === 'refused') {
          console.warn('AI table cell refused', result.refusal);
        }
      },
      onTextDelta: (delta, runId) => {
        const run = runRef.current;
        if (
          !isRunActiveFor(run, runId) ||
          (run.intent !== 'ask' &&
            run.intent !== 'edit' &&
            run.intent !== 'generate') ||
          (run.intent !== 'ask' &&
            getPluginStore(run.editor, AIPlugin).get('status') !== 'streaming')
        ) {
          return;
        }
        statusStore.set('streaming');
        run.text += delta;
        scheduleRunPreview(run, optionsRef.current.previewThrottleMs ?? 32);
      },
    }),
    [statusStore]
  );

  // Closing or stopping the session in the plugin (Escape, Discard, another
  // menu) ends the request with it.
  React.useEffect(() => {
    const run = runRef.current;
    if (!isBusy(status) || aiStatus === 'streaming' || run?.finished) return;
    // An ask run holds no draft session; closing the menu ends it below.
    if (run?.intent === 'ask') return;
    if (run?.intent === 'table' && aiStatus === 'reviewing') return;
    clearRun(run);
    statusStore.set('ready');
    stopTransportSafely(optionsRef.current.stopTransport);
  }, [aiStatus, status, statusStore]);

  // Ask mode lives in the menu: closing it drops the question and its answer.
  if (!menuOpen && ask) setAsk(null);

  React.useEffect(() => {
    if (menuOpen) return;
    const run = runRef.current;
    if (run?.intent !== 'ask') return;
    clearRun(run);
    runRef.current = null;
    statusStore.set('ready');
    stopTransportSafely(optionsRef.current.stopTransport);
  }, [menuOpen, statusStore]);

  // Transitioning the view to read-only retires any active stream and fences
  // pending comment writes.
  React.useEffect(() => {
    if (!readOnly) return;

    const run = runRef.current;

    clearPreviewTimer(run);
    if (run && !run.comments.signal.aborted) {
      run.comments.abort();
    }
    if (isBusy(statusRef.current)) {
      statusStore.set('ready');
      stopTransportSafely(optionsRef.current.stopTransport);
    }
    if (
      hasPlugin(editorRef.current, AIPlugin) &&
      getPluginStore(editorRef.current, AIPlugin).get('status') === 'streaming'
    ) {
      aiStop(editorRef.current, run?.sessionId ?? undefined);
    }
  }, [readOnly, statusStore]);

  const mountedEditorRef = React.useRef<Editor | null>(null);

  // Unmounting or replacing the editor root retires any in-flight request.
  React.useEffect(() => {
    const retiredEditor = editor;

    mountedEditorRef.current = editor;

    return () => {
      if (mountedEditorRef.current === retiredEditor) {
        mountedEditorRef.current = null;
      }

      const retiredRun = runRef.current;

      clearPreviewTimer(retiredRun);
      retiredRun?.comments.abort();
      if (retiredRun) {
        stopTransportSafely(optionsRef.current.stopTransport);
      }

      // Defer resetting the AI store by one microtask so React StrictMode's
      // synchronous mount-cleanup-remount on the same editor does not close
      // a newly opened menu, while real unmounts or editor switches reset it.
      queueMicrotask(() => {
        if (mountedEditorRef.current === retiredEditor) return;

        const targetEditor = retiredRun?.editor ?? retiredEditor;

        if (
          hasPlugin(targetEditor, AIPlugin) &&
          (getPluginStore(targetEditor, AIPlugin).get('status') !== 'idle' ||
            getPluginStore(targetEditor, AIPlugin).get('open'))
        ) {
          aiReset(targetEditor);
        }
      });
    };
  }, [editor]);

  const readSelectionMarkdown = (targetEditor: Editor) =>
    optionsRef.current.readSelectionExcerpt
      ? optionsRef.current.readSelectionExcerpt(targetEditor)
      : readAISelectionExcerpt(
          targetEditor,
          optionsRef.current.lens ?? 'allow-all'
        ).markdown;

  const send = (
    prompt: string,
    sendOptions: Readonly<{
      editor?: Editor;
      intent?: InlineAIIntent;
      preserveShowChanges?: boolean;
      previousDraft?: string | null;
    }>
  ): boolean => {
    const text = prompt.trim();
    const targetEditor = sendOptions.editor ?? editor;
    if (
      !text ||
      !hasPlugin(targetEditor, AIPlugin) ||
      targetEditor.readOnly ||
      (targetEditor === editor && readOnly)
    ) {
      return false;
    }
    const currentOptions = optionsRef.current;
    const authorId = currentOptions.authorId ?? 'ai';
    const lens = currentOptions.lens ?? 'allow-all';
    const previous = runRef.current;
    let previousDraft = sendOptions.previousDraft ?? null;
    let requestedIntent = sendOptions.intent;
    let isFollowUp = false;
    if (getPluginStore(targetEditor, AIPlugin).get('status') === 'reviewing') {
      // A follow-up while reviewing refines the draft. Read it before discard
      // restores the selection the draft was anchored to.
      if (
        sendOptions.previousDraft === undefined &&
        previous?.editor === targetEditor &&
        previous.text.trim()
      ) {
        previousDraft = previous.text;
        requestedIntent ??= previous.intent;
        isFollowUp = true;
      }
      const discarded = aiDiscard(targetEditor);
      if (discarded.status === 'refused') {
        aiSetError(
          targetEditor,
          describeInlineAIActionResult(discarded) ??
            'Could not discard the pending AI suggestion.'
        );
        return false;
      }
    }

    const request = buildInlineAIRequest(targetEditor, {
      canComment: currentOptions.canComment,
      getSelectedTableCells: currentOptions.getSelectedTableCells,
      intent: requestedIntent,
      lens,
      previousDraft,
      prompt: text,
      recordProviders: currentOptions.recordProviders,
    });
    if (!request.ok) {
      aiSetError(targetEditor, request.error);
      return false;
    }

    const asking = request.ctx.intent === 'ask';
    let sessionId: number | null = null;
    if (!asking) {
      const started = aiStart(targetEditor, {
        authorId,
        lens,
        mode: request.mode,
        preserveShowChanges: sendOptions.preserveShowChanges ?? isFollowUp,
        ...(request.lockedBlocks ? { lockedBlocks: request.lockedBlocks } : {}),
        ...(request.tableCells ? { tableCells: request.tableCells } : {}),
      });
      if (started.status !== 'started') {
        aiSetError(
          targetEditor,
          describeInlineAIActionResult(started) ??
            'Could not start the AI session.'
        );
        return false;
      }
      ({ sessionId } = started);
    }

    if (previous && !previous.comments.signal.aborted && !previous.finished) {
      clearPreviewTimer(previous);
      previous.comments.abort();
      stopTransportSafely(currentOptions.stopTransport);
    }

    const runId = nextRunIdRef.current + 1;
    nextRunIdRef.current = runId;

    runRef.current = {
      comments: new AbortController(),
      editor: targetEditor,
      finished: false,
      id: runId,
      intent: request.ctx.intent,
      onAnswer: asking
        ? (answer) =>
            setAsk(
              (current) =>
                current && { ...current, answer, status: 'streaming' }
            )
        : null,
      previewStarted: false,
      previewTimer: null,
      previousDraft,
      prompt: text,
      sessionId,
      text: '',
    };

    if (asking) {
      // The answer streams into the menu. No draft session starts, so nothing
      // reaches the document or the sync outbox.
      aiSetError(targetEditor, null);
      setAsk({
        answer: '',
        question: text,
        selectionMarkdown: readSelectionMarkdown(targetEditor),
        status: 'streaming',
      });
    } else {
      setAsk(null);
    }

    setIntent(request.ctx.intent);
    statusStore.set('submitted');
    currentOptions.send({
      ctx: request.ctx,
      editor: targetEditor,
      runId,
      text,
    });

    return true;
  };

  const stop = () => {
    settleStoppedRun(runRef.current, editor, statusStore.set, setAsk);
    stopTransportSafely(optionsRef.current.stopTransport);
  };

  const actions = {
    beginAsk: () => {
      setAsk({
        answer: '',
        question: '',
        selectionMarkdown: readSelectionMarkdown(editor),
        status: 'prompt',
      });
    },
    endAsk: () => {
      const run = runRef.current;
      if (run?.intent === 'ask') {
        stop();
        runRef.current = null;
      }
      setAsk(null);
    },
    insertAsk: (insertOptions?: Readonly<{ suggest?: boolean }>) => {
      const run = runRef.current;
      const answer = ask?.status === 'done' ? ask.answer : '';
      if (
        !answer ||
        run?.intent !== 'ask' ||
        !hasPlugin(run.editor, AIPlugin) ||
        run.editor.readOnly
      ) {
        return false;
      }

      const currentOptions = optionsRef.current;
      // A draft session lands the answer the way a generated draft lands: it
      // drops what model output may not carry and anchors below the selection.
      const started = aiStart(run.editor, {
        authorId: currentOptions.authorId ?? 'ai',
        lens: currentOptions.lens ?? 'allow-all',
        mode: 'detached',
      });
      if (started.status !== 'started') {
        aiSetError(
          run.editor,
          describeInlineAIActionResult(started) ??
            'The answer could not be inserted.'
        );
        return false;
      }

      aiSet(run.editor, answer, started.sessionId);
      aiFinish(run.editor, started.sessionId);

      const result = insertOptions?.suggest
        ? aiSuggest(run.editor, { mode: 'insert-below' })
        : aiApply(run.editor, { mode: 'insert-below' });
      if (result.status !== 'applied') {
        aiDiscard(run.editor);
        aiSetError(
          run.editor,
          describeInlineAIActionResult(result) ??
            'The answer could not be inserted.'
        );
        return false;
      }

      runRef.current = null;
      setAsk(null);
      focusEditor(run.editor);
      return true;
    },
    reload: () => {
      const run = runRef.current;
      if (!run) return false;
      if (
        hasPlugin(run.editor, AIPlugin) &&
        getPluginStore(run.editor, AIPlugin).get('status') === 'reviewing'
      ) {
        const discarded = aiDiscard(run.editor);
        if (discarded.status === 'refused') {
          aiSetError(
            run.editor,
            describeInlineAIActionResult(discarded) ??
              'Could not discard the pending AI suggestion.'
          );
          return false;
        }
      }
      return send(run.prompt, {
        editor: run.editor,
        intent: run.intent,
        preserveShowChanges: true,
        previousDraft: run.previousDraft,
      });
    },
    reset: () => {
      stop();
      runRef.current = null;
      setIntent(null);
      setAsk(null);
      optionsRef.current.onReset?.();
      aiReset(editor);
    },
    stop,
    submit: (
      prompt: string,
      submitOptions?: Readonly<{ editor?: Editor; intent?: InlineAIIntent }>
    ) => send(prompt, submitOptions ?? {}),
  };

  const actionsRef = React.useRef(actions);
  useIsomorphicLayoutEffect(() => {
    actionsRef.current = actions;
  });

  const demoMode = options.demoMode ?? false;
  const chat = React.useMemo<InlineAIChat>(
    () => ({
      ask,
      beginAsk: () => actionsRef.current.beginAsk(),
      demoMode,
      endAsk: () => actionsRef.current.endAsk(),
      error: sessionError,
      insertAsk: (insertOptions) => actionsRef.current.insertAsk(insertOptions),
      intent,
      reload: () => actionsRef.current.reload(),
      reset: () => actionsRef.current.reset(),
      status,
      stop: () => actionsRef.current.stop(),
      submit: (prompt, submitOptions) =>
        actionsRef.current.submit(prompt, submitOptions),
    }),
    [ask, demoMode, intent, sessionError, status]
  );

  return { chat, sink };
}
