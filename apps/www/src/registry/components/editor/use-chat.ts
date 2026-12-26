'use client';

import { useChat } from '@ai-sdk/react';
import {
  type ChatTransport,
  DefaultChatTransport,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import {
  createView,
  hasPlugin,
  rangeStart,
  selectionRoot,
  textString,
} from 'platejs';
import {
  aiFindCommentRange,
  type InlineAICommentPayload,
  type InlineAIStreamSink,
  useInlineAIController,
} from 'platejs/ai/react';
import { commentsCreateThread, commentsSetActive } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { type Editor, useIsomorphicLayoutEffect } from 'platejs/react';
import { TablePlugin, tableSelection } from 'platejs/table';
import * as React from 'react';
import { toast } from 'sonner';

import {
  aiVisibilityLens,
  getAIConfig,
  readAISelectionExcerpt,
  resolveAiGatewayModelId,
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

const getSelectedTableCells = (editor: Editor) =>
  hasPlugin(editor, TablePlugin) ? (tableSelection(editor)?.cells ?? []) : [];

const canCommentOnEditor = (editor: Editor) =>
  hasPlugin(editor, CommentsPlugin);

const readSelectionExcerptMarkdown = (editor: Editor) =>
  readAISelectionExcerpt(editor).markdown;

const publishInlineAIComment = (
  item: InlineAICommentPayload,
  { editor, signal }: Readonly<{ editor: Editor; signal: AbortSignal }>
) => {
  const range = aiFindCommentRange(editor, {
    blockRef: item.blockRef,
    content: item.content,
  });

  if (!range) {
    console.warn('No range found for AI comment');

    return;
  }

  const root =
    selectionRoot(range) ?? rangeStart(range).root ?? editor.state.root;
  const commentView = createView(editor, {
    authorId: aiUser.id,
    ...(root !== undefined ? { root } : {}),
  });

  void (async () => {
    try {
      const result = await commentsCreateThread(commentView, {
        body: createCommentValue(item.comment),
        data: {
          ...(item.model ? { model: item.model } : {}),
          requestedBy: editor.userId,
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
        commentsSetActive(editor, [result.value]);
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

const createObservedInlineTransport = (
  getCustomTransport: () => InlineAITransportConfig | null,
  getSink: () => InlineAIStreamSink | null,
  recordMessageRun: (messageId: string, runId: number) => void,
  recordEndedRun: (runId: number) => void
): ChatTransport<InlineAIMessage> => {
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

  const current = () => getCustomTransport()?.transport ?? http;

  return {
    reconnectToStream: (options) => current().reconnectToStream(options),
    sendMessages: async (options) => {
      const runId = getSink()?.getActiveRunId() ?? null;
      let stream: ReadableStream<UIMessageChunk>;
      try {
        stream = await current().sendMessages(options);
      } catch (error) {
        if (runId !== null) recordEndedRun(runId);
        throw error;
      }

      let ended = false;
      const markEnded = () => {
        if (ended || runId === null) return;
        ended = true;
        recordEndedRun(runId);
      };

      if (options.abortSignal?.aborted) {
        markEnded();
      } else {
        options.abortSignal?.addEventListener('abort', markEnded, {
          once: true,
        });
      }

      return stream.pipeThrough(
        new TransformStream<UIMessageChunk, UIMessageChunk>({
          flush: markEnded,
          transform: (chunk, controller) => {
            controller.enqueue(chunk);

            if (chunk.type === 'start' && chunk.messageId && runId !== null) {
              recordMessageRun(chunk.messageId, runId);
            } else if (chunk.type === 'text-delta' && runId !== null) {
              getSink()?.onTextDelta(chunk.delta, runId);
            }
          },
        })
      );
    },
  };
};

const createInlineTransportBridge = () => {
  let customTransport: InlineAITransportConfig | null = null;
  let sink: InlineAIStreamSink | null = null;
  const endedRunIds: number[] = [];
  const messageRunIds = new Map<string, number>();

  return {
    consumeFinishedRunId: (messageId?: string): number | undefined => {
      if (messageId) {
        const mapped = messageRunIds.get(messageId);
        if (mapped !== undefined) {
          messageRunIds.delete(messageId);
          const idx = endedRunIds.indexOf(mapped);
          if (idx !== -1) endedRunIds.splice(idx, 1);
          return mapped;
        }
      }
      return endedRunIds.length > 0 ? endedRunIds.shift() : undefined;
    },
    getSink: () => sink,
    setCustomTransport: (next: InlineAITransportConfig | null) => {
      customTransport = next;
    },
    setSink: (next: InlineAIStreamSink | null) => {
      sink = next;
    },
    transport: createObservedInlineTransport(
      () => customTransport,
      () => sink,
      (messageId, runId) => {
        messageRunIds.set(messageId, runId);
      },
      (runId) => {
        endedRunIds.push(runId);
      }
    ),
  };
};

/**
 * AI SDK v7 adapter for inline Ask AI: connects `useChat` and
 * `InlineAITransportProvider` to `useInlineAIController` from `platejs/ai/react`.
 */
export function useInlineAIChat(): InlineAIChat {
  const customTransport = React.use(InlineAITransportContext);
  const [bridge] = React.useState(createInlineTransportBridge);

  useIsomorphicLayoutEffect(() => {
    bridge.setCustomTransport(customTransport);
  }, [bridge, customTransport]);

  const chat = useChat<InlineAIMessage>({
    transport: bridge.transport,
    onData: (part) => {
      if (part.type === 'data-table' && part.data.status === 'streaming') {
        bridge.getSink()?.onTableCell(part.data);
      } else if (
        part.type === 'data-comment' &&
        part.data.status === 'streaming'
      ) {
        bridge.getSink()?.onComment(part.data);
      }
    },
    onError: (caught) => {
      bridge.getSink()?.onError(caught);
    },
    onFinish: (info) => {
      const runId = bridge.consumeFinishedRunId(info.message?.id);
      bridge.getSink()?.onFinish(info, runId);
    },
  });

  const chatRef = React.useRef(chat);

  useIsomorphicLayoutEffect(() => {
    chatRef.current = chat;
  });

  const controller = useInlineAIController({
    authorId: aiUser.id,
    canComment: canCommentOnEditor,
    demoMode: customTransport?.demoMode ?? false,
    getSelectedTableCells,
    lens: aiVisibilityLens,
    onComment: publishInlineAIComment,
    onReset: () => {
      chatRef.current.setMessages([]);
    },
    readSelectionExcerpt: readSelectionExcerptMarkdown,
    send: ({ ctx, text }) => {
      chatRef.current.clearError();
      chatRef.current.setMessages([]);
      void chatRef.current.sendMessage(
        { text },
        { body: { ctx, mode: 'inline' } }
      );
    },
    status: chat.status,
    stopTransport: () => chatRef.current.stop(),
  });

  useIsomorphicLayoutEffect(() => {
    bridge.setSink(controller.sink);
  }, [bridge, controller.sink]);

  return controller.chat;
}
