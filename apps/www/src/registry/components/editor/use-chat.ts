'use client';

import { useChat } from '@ai-sdk/react';
import {
  type ChatStatus,
  type ChatTransport,
  type UIMessage,
  type UIMessageChunk,
  DefaultChatTransport,
} from 'ai';
import {
  type ElementNode,
  type Path,
  createView,
  isElementNode,
  rangeIsExpanded,
  rangeStart,
  selectionRoot,
  childrenGet,
  nodesBlock,
  nodesBlocks,
  selectionGet,
  selectionNodeEntries,
  textString,
  focusEditor,
  getPluginStore,
  hasPlugin,
} from 'platejs';
import {
  type AIContextRecordProvider,
  type AILockedBlockRef,
  createEditorAgent,
  hasEditableAISelection,
  serializeAIEditContext,
  serializeAISelectionMarkdown,
} from 'platejs/ai';
import {
  type AIDraftActionResult,
  type AIDraftMode,
  AIPlugin,
  aiFindCommentRange,
  aiPushTableCell,
  aiReset,
  aiSetError,
  aiApply,
  aiDiscard,
  aiFinish,
  aiSet,
  aiStart,
  aiStop,
  aiSuggest,
} from 'platejs/ai/react';
import { AuthoredPlugin } from 'platejs/authored';
import { commentsSetActive, commentsCreateThread } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useIsomorphicLayoutEffect,
  usePluginStore,
} from 'platejs/react';
import { BaseTablePlugin, tableSelection } from 'platejs/table';
import * as React from 'react';
import { toast } from 'sonner';

import {
  aiVisibilityLens,
  getAIConfig,
  readAISelectionExcerpt,
  resolveAiGatewayModelId,
  resolveAIVisibleView,
  serializeAIVisibleMarkdown,
} from '@/registry/components/editor/ai-config';
import { createCommentValue } from '@/registry/components/editor/comment';
import type { UserProfile } from '@/registry/components/editor/user-directory';

import {
  type InlineAIAsk,
  type InlineAIChat,
  InlineAIChatContext,
  type InlineAIIntent,
} from './ai-toolbar-button';

export {
  type InlineAIAsk,
  type InlineAIChat,
  InlineAIChatContext,
  type InlineAIIntent,
};

export const aiUser: UserProfile = {
  id: 'ai',
  name: 'AI',
};

type BlockRef = { markdown: string; ref: string };

type TableChunk =
  | { markdown: string; ref: string; status: 'streaming' }
  | { status: 'finished' };

type CommentChunk =
  | {
      blockRef: string;
      comment: string;
      content: string;
      model?: string;
      status: 'streaming';
    }
  | { status: 'finished' };

/** The message shape inline Ask AI streams; custom transports speak it too. */
export type InlineAIMessage = UIMessage<
  unknown,
  { 'ai-intent': InlineAIIntent; comment: CommentChunk; table: TableChunk }
>;

/**
 * Replaces the HTTP transport inline Ask AI uses, for example with a scripted
 * demo stream or an in-process model.
 */
export type InlineAITransportConfig = Readonly<{
  /** Marks the menu as a demo preview. */
  demoMode?: boolean;
  transport: ChatTransport<InlineAIMessage>;
}>;

export const InlineAITransportContext =
  React.createContext<InlineAITransportConfig | null>(null);

/** Routes inline Ask AI of every editor root below it through `transport`. */
export function InlineAITransportProvider({
  children,
  demoMode = false,
  transport,
}: {
  children: React.ReactNode;
  demoMode?: boolean;
  transport: ChatTransport<InlineAIMessage> | null;
}) {
  return React.createElement(
    InlineAITransportContext,
    { value: transport ? { demoMode, transport } : null },
    children
  );
}

type InlineAIRun = {
  comments: AbortController;
  editor: Editor;
  finished: boolean;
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

type InlineAIRequest =
  | Readonly<{ error: string; ok: false }>
  | Readonly<{
      ctx: Readonly<{
        blocks?: BlockRef[];
        intent: InlineAIIntent;
        lockedContext?: string;
        markdown?: string;
        /** The reviewed draft a follow-up prompt refines. */
        previousDraft?: string;
        prompt: string;
        selectionMarkdown?: string;
        tableCells?: BlockRef[];
      }>;
      lockedBlocks?: readonly AILockedBlockRef[];
      mode: AIDraftMode;
      ok: true;
      tableCells?: readonly AILockedBlockRef[];
    }>;

const isBusy = (status: ChatStatus) =>
  status === 'submitted' || status === 'streaming';

const elementEntries = (
  nodes: readonly unknown[],
  basePath: Path
): Array<readonly [ElementNode, Path]> => {
  const entries: Array<readonly [ElementNode, Path]> = [];

  nodes.forEach((node, index) => {
    if (isElementNode(node)) entries.push([node, [...basePath, index]]);
  });

  return entries;
};

const isSelecting = (editor: Editor) => {
  const selection = selectionGet(editor);

  return (
    (!!selection && rangeIsExpanded(selection)) ||
    selectionNodeEntries(editor).length > 0
  );
};

const selectedTableCells = (editor: Editor) =>
  hasPlugin(editor, BaseTablePlugin)
    ? (tableSelection(editor)?.cells ?? [])
    : [];

const blockRefOf = (editor: Editor, node: ElementNode) =>
  typeof node.id === 'string' ? node.id : String(editor.key(node) ?? '');

/** The visible blocks a comment request reviews: the selected ones, or all. */
const commentBlocks = (editor: Editor): BlockRef[] => {
  const selection = selectionGet(editor);
  const selectedNodes = selectionNodeEntries(editor);
  let entries: Array<readonly [ElementNode, Path]>;

  if (selectedNodes.length > 0) {
    entries = selectedNodes.flatMap(([node, path]) =>
      isElementNode(node) ? [[node, path] as const] : []
    );
  } else if (selection && rangeIsExpanded(selection)) {
    const selectedBlocks = [...nodesBlocks(editor, { at: selection })];

    entries =
      selectedBlocks.length > 0
        ? selectedBlocks
        : elementEntries(childrenGet(editor), []);
  } else {
    entries = elementEntries(childrenGet(editor), []);
  }

  const collect = (
    items: ReadonlyArray<readonly [ElementNode, Path]>
  ): BlockRef[] =>
    items.flatMap((entry) => {
      const markdown = serializeAIVisibleMarkdown(editor, [entry]);

      if (markdown) {
        return [{ markdown, ref: blockRefOf(editor, entry[0]) }];
      }

      const childEntries = elementEntries(entry[0].children, entry[1]);

      return childEntries.length > 0 ? collect(childEntries) : [];
    });

  return collect(entries);
};

const resolveIntent = (
  editor: Editor,
  requested: InlineAIIntent | undefined
): InlineAIIntent => {
  if (
    requested === 'ask' ||
    requested === 'comment' ||
    requested === 'generate'
  ) {
    return requested;
  }
  if (
    hasPlugin(editor, AuthoredPlugin) &&
    selectedTableCells(editor).length > 1
  ) {
    return 'table';
  }
  if (requested === 'edit' || isSelecting(editor)) return 'edit';

  return 'generate';
};

const DATABASE_RECORD_PROVIDER: AIContextRecordProvider = {
  extract: ({ blockId, node }) => {
    if (node.type !== 'database') return null;

    const { databaseId } = node as { databaseId?: unknown };

    if (typeof databaseId !== 'string' || databaseId.length === 0) return null;

    const { viewId } = node as { viewId?: unknown };

    return {
      blockId,
      id: databaseId,
      kind: 'database',
      ...(typeof viewId === 'string' && viewId.length > 0
        ? { metadata: { viewId } }
        : {}),
    };
  },
  kind: 'database',
};

/**
 * Builds the inline command context on the client from the visible document,
 * so the route never rebuilds an editor.
 */
const buildInlineRequest = (
  editor: Editor,
  prompt: string,
  requested: InlineAIIntent | undefined
): InlineAIRequest => {
  const intent = resolveIntent(editor, requested);
  const lens = aiVisibilityLens;
  const readAgent = createEditorAgent(editor, {
    authorId: 'ai:inline-read',
    lens,
    recordProviders: [DATABASE_RECORD_PROVIDER],
  });
  const readResult = readAgent.executeSync('editor_read', { limit: 200 });
  readAgent.dispose();
  const recordRefs =
    readResult.ok && readResult.kind === 'read'
      ? (readResult.recordRefs ?? [])
      : [];
  const withRecordRefs = recordRefs.length > 0 ? { recordRefs } : {};

  try {
    if (intent === 'comment') {
      if (!hasPlugin(editor, CommentsPlugin)) {
        return { error: 'AI comments need the comments plugin.', ok: false };
      }

      const blocks = commentBlocks(editor);

      if (blocks.length === 0) {
        return { error: 'There is nothing visible to comment on.', ok: false };
      }

      return {
        ctx: { blocks, intent, prompt, ...withRecordRefs },
        mode: 'detached',
        ok: true,
      };
    }

    if (intent === 'table') {
      const view = resolveAIVisibleView(editor);
      const lockedBlocks: AILockedBlockRef[] = [];
      const tableCells: BlockRef[] = [];

      if (view) {
        selectedTableCells(view).forEach(([cell, path], index) => {
          const ref = `c${index + 1}`;
          const cellRef = { path, ref };

          if (
            !hasEditableAISelection(editor, { lens, tableCells: [cellRef] })
          ) {
            return;
          }

          lockedBlocks.push(cellRef);
          tableCells.push({
            markdown: serializeAIVisibleMarkdown(
              view,
              elementEntries(cell.children, path)
            ),
            ref,
          });
        });
      }

      if (!hasEditableAISelection(editor, { lens, tableCells: lockedBlocks })) {
        return { error: 'AI cannot edit the selected cells.', ok: false };
      }

      return {
        ctx: { intent, prompt, tableCells, ...withRecordRefs },
        mode: 'suggestion',
        ok: true,
        tableCells: lockedBlocks,
      };
    }

    if (intent === 'edit') {
      if (!hasEditableAISelection(editor, { lens })) {
        return {
          error: 'AI cannot edit this selection: it is locked or hidden.',
          ok: false,
        };
      }

      const edit = serializeAIEditContext(editor, { lens });

      return {
        ctx: {
          intent,
          ...(edit.lockedContext ? { lockedContext: edit.lockedContext } : {}),
          prompt,
          selectionMarkdown: edit.markdown,
          ...withRecordRefs,
        },
        lockedBlocks: edit.refs,
        // Locked-clause edits align unlocked runs around immutable placeholders
        // inside one reviewable suggestion; ordinary edits preview detached.
        mode: edit.refs.length > 0 ? 'suggestion' : 'detached',
        ok: true,
      };
    }

    const block = nodesBlock(editor);
    const selectionMarkdown = isSelecting(editor)
      ? serializeAISelectionMarkdown(editor, {
          includeSelectionMarkers: true,
          lens,
        })
      : block
        ? serializeAIVisibleMarkdown(editor, [block])
        : '';
    const markdown = serializeAIVisibleMarkdown(
      editor,
      elementEntries(childrenGet(editor), [])
    );

    return {
      ctx: {
        intent,
        ...(markdown ? { markdown } : {}),
        prompt,
        ...(selectionMarkdown ? { selectionMarkdown } : {}),
        ...withRecordRefs,
      },
      mode: 'detached',
      ok: true,
    };
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : 'Could not read the document.',
      ok: false,
    };
  }
};

/** Asks the model to rewrite its reviewed draft by a follow-up instruction. */
const refinePrompt = (instruction: string, previousDraft: string) =>
  [
    'Refine your previous draft according to this follow-up instruction. Return the complete revised draft only, for the same selection and position.',
    `<follow-up>\n${instruction}\n</follow-up>`,
    `<previous-draft>\n${previousDraft}\n</previous-draft>`,
  ].join('\n\n');

const REFUSAL_MESSAGES: Record<string, string> = {
  'authored-not-installed': 'AI suggestions need the suggestion plugin.',
  'block-locked': 'The AI tried to change a locked block.',
  'hidden-content': 'AI cannot edit blocks that contain hidden content.',
  'read-only': 'The editor is read-only.',
  'remote-media-denied':
    'The AI output linked remote media, so it was removed.',
};

const describeResult = (result: AIDraftActionResult): string | null => {
  if (result.status === 'applied' || result.status === 'aborted') return null;
  if (result.status === 'empty') return 'The AI returned nothing to add.';
  if (result.status === 'stale') {
    return 'The document changed while the AI was writing. Try again.';
  }

  const reason =
    typeof result.refusal === 'object' &&
    result.refusal !== null &&
    'reason' in result.refusal &&
    typeof result.refusal.reason === 'string'
      ? result.refusal.reason
      : '';

  return REFUSAL_MESSAGES[reason] ?? 'The AI output could not be applied.';
};

const describeError = (error: Error) => {
  try {
    const parsed: unknown = JSON.parse(error.message);

    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof parsed.error === 'string'
    ) {
      return parsed.error;
    }
  } catch {
    // Not a JSON error body.
  }

  return error.message || 'The AI request failed.';
};

const stopChatSafely = (chat: Readonly<{ stop: () => unknown }>) => {
  try {
    void Promise.resolve(chat.stop()).catch(() => undefined);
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

const scheduleRunPreview = (run: InlineAIRun) => {
  if (!run.previewStarted) {
    run.previewStarted = true;
    flushRunPreview(run);

    return;
  }

  if (!run.previewTimer) {
    run.previewTimer = setTimeout(() => {
      run.previewTimer = null;
      flushRunPreview(run);
    }, 32);
  }
};

const createComment = (
  run: InlineAIRun,
  item: Readonly<{
    blockRef: string;
    comment: string;
    content: string;
    model?: string;
  }>
) => {
  const current = run.editor;
  const range = aiFindCommentRange(current, {
    blockRef: item.blockRef,
    content: item.content,
  });

  if (!range) {
    console.warn('No range found for AI comment');

    return;
  }

  const { signal } = run.comments;
  const root =
    selectionRoot(range) ?? rangeStart(range).root ?? current.state.root;
  const commentView = createView(current, {
    authorId: aiUser.id,
    ...(root !== undefined ? { root } : {}),
  });
  void (async () => {
    try {
      const result = await commentsCreateThread(commentView, {
        body: createCommentValue(item.comment),
        data: {
          ...(item.model ? { model: item.model } : {}),
          requestedBy: current.userId,
        },
        excerpt: textString(commentView, range),
        history: 'skip',
        signal,
        target: { range, type: 'range' },
      });

      if (result.status === 'aborted') return;
      if (result.status !== 'applied') {
        toast.error(
          'Could not save AI comment. Try generating comments again.'
        );

        return;
      }
      if (!signal.aborted) {
        commentsSetActive(current, [result.value]);
      }
    } catch (error) {
      if (!signal.aborted) {
        console.warn('Could not publish AI comment', error);
        toast.error(
          'Could not save AI comment. Try generating comments again.'
        );
      }
    }
  })();
};

/**
 * Runs inline Ask AI for the editor root it mounts in: builds the request
 * context on the client, starts the `AIPlugin` draft session before sending,
 * and lands the streamed text, table cells and comments.
 */
export function useInlineAIChat(): InlineAIChat {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const editorRef = React.useRef(editor);
  const runRef = React.useRef<InlineAIRun | null>(null);
  const customTransport = React.use(InlineAITransportContext);
  const customTransportRef = React.useRef(customTransport);
  const [intent, setIntent] = React.useState<InlineAIIntent | null>(null);
  const [ask, setAsk] = React.useState<InlineAIAsk | null>(null);
  const menuOpen = usePluginStore(AIPlugin, 'open');
  const aiStatus = usePluginStore(AIPlugin, 'status');
  const sessionError = usePluginStore(AIPlugin, 'error');

  useIsomorphicLayoutEffect(() => {
    editorRef.current = editor;
    customTransportRef.current = customTransport;
  });

  const [transport] = React.useState(() => {
    const http = new DefaultChatTransport<InlineAIMessage>({
      body: () => {
        const { apiKey, model } = getAIConfig();

        return {
          apiKey: apiKey || undefined,
          model: resolveAiGatewayModelId(model),
        };
      },
      prepareSendMessagesRequest: ({
        body,
        id,
        messageId,
        messages,
        trigger,
      }) => ({
        api: getAIConfig().api,
        body: { ...body, id, messageId, messages, trigger },
      }),
    });
    const current = () => customTransportRef.current?.transport ?? http;
    const observed: ChatTransport<InlineAIMessage> = {
      reconnectToStream: (options) => current().reconnectToStream(options),
      sendMessages: async (options) => {
        const owner = runRef.current;
        const stream = await current().sendMessages(options);

        return stream.pipeThrough(
          new TransformStream<UIMessageChunk, UIMessageChunk>({
            transform: (chunk, controller) => {
              controller.enqueue(chunk);

              if (
                chunk.type !== 'text-delta' ||
                !owner ||
                runRef.current !== owner ||
                (owner.intent !== 'ask' &&
                  owner.intent !== 'edit' &&
                  owner.intent !== 'generate')
              ) {
                return;
              }
              if (
                owner.intent !== 'ask' &&
                getPluginStore(owner.editor, AIPlugin).get('status') !==
                  'streaming'
              ) {
                return;
              }

              owner.text += chunk.delta;
              scheduleRunPreview(owner);
            },
          })
        );
      },
    };

    return observed;
  });

  const chat = useChat<InlineAIMessage>({
    transport,
    onData: (part) => {
      const run = runRef.current;

      if (!run || run.comments.signal.aborted || run.finished) return;
      if (part.type === 'data-table' && part.data.status === 'streaming') {
        const result = aiPushTableCell(
          run.editor,
          {
            markdown: part.data.markdown,
            ref: part.data.ref,
          },
          run.sessionId ?? undefined
        );

        if (result.status === 'refused') {
          console.warn('AI table cell refused', result.refusal);
        }

        return;
      }
      if (part.type === 'data-comment' && part.data.status === 'streaming') {
        createComment(run, part.data);
      }
    },
    onError: (caught) => {
      const run = runRef.current;

      if (!run || run.comments.signal.aborted || run.finished) return;

      aiSetError(run.editor, describeError(caught));
      if (run.intent === 'ask') {
        clearPreviewTimer(run);
        run.finished = true;
        setAsk((current) => current && { ...current, status: 'prompt' });
      }
    },
    onFinish: ({ isAbort, isError }) => {
      const run = runRef.current;

      if (!run || run.comments.signal.aborted || isAbort || isError) return;

      clearPreviewTimer(run);
      run.finished = true;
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
        // Comment threads land as they stream; the menu has nothing to review.
        aiReset(run.editor);

        return;
      }
      if (run.intent === 'table') {
        // Each cell already landed as a suggestion. Finishing would treat the
        // empty text stream as the edit and withdraw them.
        if (
          getPluginStore(run.editor, AIPlugin).get('status') === 'streaming'
        ) {
          aiSetError(run.editor, 'The AI did not update any cell.');
        }

        return;
      }

      aiSet(run.editor, run.text, run.sessionId ?? undefined);

      const message = describeResult(
        aiFinish(run.editor, run.sessionId ?? undefined)
      );

      if (message) aiSetError(run.editor, message);
    },
  });

  const chatRef = React.useRef(chat);

  useIsomorphicLayoutEffect(() => {
    chatRef.current = chat;
  });

  // Closing or stopping the session in the plugin (Escape, Discard, another
  // menu) ends the request with it.
  React.useEffect(() => {
    const run = runRef.current;

    if (!isBusy(chat.status) || aiStatus === 'streaming' || run?.finished) {
      return;
    }
    // An ask run holds no draft session; closing the menu ends it below.
    if (run?.intent === 'ask') return;
    if (run?.intent === 'table' && aiStatus === 'reviewing') return;

    run?.comments.abort();
    clearPreviewTimer(run);
    stopChatSafely(chat);
  }, [aiStatus, chat]);

  // Ask mode lives in the menu: closing it drops the question and its answer.
  if (!menuOpen && ask) setAsk(null);

  React.useEffect(() => {
    if (menuOpen) return;

    const run = runRef.current;

    if (run?.intent !== 'ask') return;

    clearPreviewTimer(run);
    run.comments.abort();
    runRef.current = null;
    stopChatSafely(chatRef.current);
  }, [menuOpen]);

  // Transitioning the view to read-only retires any active stream and fences
  // pending comment writes.
  React.useEffect(() => {
    if (!readOnly) return;

    const run = runRef.current;

    clearPreviewTimer(run);
    if (run && !run.comments.signal.aborted) {
      run.comments.abort();
    }
    if (isBusy(chatRef.current.status)) {
      stopChatSafely(chatRef.current);
    }
    if (
      hasPlugin(editorRef.current, AIPlugin) &&
      getPluginStore(editorRef.current, AIPlugin).get('status') === 'streaming'
    ) {
      aiStop(editorRef.current, run?.sessionId ?? undefined);
    }
  }, [readOnly]);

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
        stopChatSafely(chatRef.current);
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

  const send = (
    prompt: string,
    options: Readonly<{
      editor?: Editor;
      intent?: InlineAIIntent;
      preserveShowChanges?: boolean;
      previousDraft?: string | null;
    }>
  ) => {
    const text = prompt.trim();
    const targetEditor = options.editor ?? editor;
    if (
      !text ||
      !hasPlugin(targetEditor, AIPlugin) ||
      targetEditor.state.readOnly
    ) {
      return false;
    }

    const previous = runRef.current;

    let previousDraft = options.previousDraft ?? null;
    let requestedIntent = options.intent;
    let isFollowUp = false;

    if (getPluginStore(targetEditor, AIPlugin).get('status') === 'reviewing') {
      // A follow-up while reviewing refines the draft. Read it before discard
      // restores the selection the draft was anchored to.
      if (
        options.previousDraft === undefined &&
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
          describeResult(discarded) ??
            'Could not discard the pending AI suggestion.'
        );

        return false;
      }
    }

    const built = buildInlineRequest(targetEditor, text, requestedIntent);
    const request =
      built.ok && previousDraft
        ? {
            ...built,
            ctx: {
              ...built.ctx,
              previousDraft,
              prompt: refinePrompt(text, previousDraft),
            },
          }
        : built;

    if (!request.ok) {
      aiSetError(targetEditor, request.error);

      return false;
    }

    const asking = request.ctx.intent === 'ask';
    let sessionId: number | null = null;

    if (!asking) {
      const started = aiStart(targetEditor, {
        authorId: aiUser.id,
        lens: aiVisibilityLens,
        mode: request.mode,
        preserveShowChanges: options.preserveShowChanges ?? isFollowUp,
        ...(request.lockedBlocks ? { lockedBlocks: request.lockedBlocks } : {}),
        ...(request.tableCells ? { tableCells: request.tableCells } : {}),
      });

      if (started.status !== 'started') {
        aiSetError(
          targetEditor,
          describeResult(started) ?? 'Could not start the AI session.'
        );

        return false;
      }

      ({ sessionId } = started);
    }

    if (previous && !previous.comments.signal.aborted && !previous.finished) {
      clearPreviewTimer(previous);
      previous.comments.abort();
      stopChatSafely(chat);
    }

    runRef.current = {
      comments: new AbortController(),
      editor: targetEditor,
      finished: false,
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
        selectionMarkdown: readAISelectionExcerpt(targetEditor).markdown,
        status: 'streaming',
      });
    } else {
      setAsk(null);
    }
    setIntent(request.ctx.intent);
    chat.clearError();
    chat.setMessages([]);
    void chat.sendMessage(
      { text },
      { body: { ctx: request.ctx, mode: 'inline' } }
    );

    return true;
  };

  const submit: InlineAIChat['submit'] = (prompt, options) =>
    send(prompt, options ?? {});

  const stop = () => {
    const run = runRef.current;

    clearPreviewTimer(run);
    run?.comments.abort();
    stopChatSafely(chat);

    if (run?.intent === 'ask') {
      const answer = run.text.trim();

      run.finished = true;
      setAsk(
        (current) =>
          current && { ...current, answer, status: answer ? 'done' : 'prompt' }
      );

      return;
    }

    const targetEditor = run?.editor ?? editor;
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
      const message = describeResult(result);

      if (message) aiSetError(targetEditor, message);
    }
  };

  return {
    ask,
    beginAsk: () => {
      setAsk({
        answer: '',
        question: '',
        selectionMarkdown: readAISelectionExcerpt(editor).markdown,
        status: 'prompt',
      });
    },
    demoMode: customTransport?.demoMode ?? false,
    endAsk: () => {
      const run = runRef.current;

      if (run?.intent === 'ask') {
        stop();
        runRef.current = null;
      }

      setAsk(null);
    },
    error: sessionError,
    insertAsk: (options) => {
      const run = runRef.current;
      const answer = ask?.status === 'done' ? ask.answer : '';

      if (!answer || run?.intent !== 'ask') return false;
      if (!hasPlugin(run.editor, AIPlugin) || run.editor.state.readOnly) {
        return false;
      }

      // A draft session lands the answer the way a generated draft lands: it
      // drops what model output may not carry and anchors below the selection.
      const started = aiStart(run.editor, {
        authorId: aiUser.id,
        lens: aiVisibilityLens,
        mode: 'detached',
      });

      if (started.status !== 'started') {
        aiSetError(
          run.editor,
          describeResult(started) ?? 'The answer could not be inserted.'
        );

        return false;
      }

      aiSet(run.editor, answer, started.sessionId);
      aiFinish(run.editor, started.sessionId);

      const result = options?.suggest
        ? aiSuggest(run.editor, { mode: 'insert-below' })
        : aiApply(run.editor, { mode: 'insert-below' });

      if (result.status !== 'applied') {
        aiDiscard(run.editor);
        aiSetError(
          run.editor,
          describeResult(result) ?? 'The answer could not be inserted.'
        );

        return false;
      }

      runRef.current = null;
      setAsk(null);
      focusEditor(run.editor);

      return true;
    },
    intent,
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
            describeResult(discarded) ??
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
      chat.setMessages([]);
      aiReset(editor);
    },
    status: chat.status,
    stop,
    submit,
  };
}
