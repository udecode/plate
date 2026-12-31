'use client';

import { useChat } from '@ai-sdk/react';
import {
  type ChatTransport,
  DefaultChatTransport,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import {
  blockOf,
  byId,
  elementOf,
  hasPlugin,
  isCollapsed,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  point,
  rangeOf,
  selectionOf,
  type Span,
  span,
  textOf,
} from 'platejs';
import {
  AIPlugin,
  type InlineAICommentPayload,
  type InlineAIStreamSink,
  useInlineAI,
} from 'platejs/ai/react';
import { commentsCreateThread, commentsSetActive } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { MarkdownPlugin, parseMarkdown } from 'platejs/markdown';
import { type Editor, useEditor } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  getAIState,
  getInlineAIUIState,
  resetInlineAIUIState,
  setInlineAIDraftMeta,
  setInlineAIError,
} from '@/registry/components/editor/ai-kit-core';
import { readAISelectionExcerpt } from '@/registry/components/editor/ai-lens';
import {
  getAIConfig,
  resolveAiGatewayModelId,
} from '@/registry/components/editor/ai-models';
import { createCommentValue } from '@/registry/components/editor/comment';
import type { UserProfile } from '@/registry/components/editor/user-directory';

import {
  type InlineAIAsk,
  type InlineAIChat,
  InlineAIChatContext,
  type InlineAIIntent,
} from './ai-toolbar-button';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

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

const canCommentOnEditor = (editor: Editor) =>
  hasPlugin(editor, CommentsPlugin);

const readSelectionExcerptMarkdown = (editor: Editor) =>
  readAISelectionExcerpt(editor).markdown;

const FRONT_MATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---$/;
const INLINE_HTML_TAG_RE =
  /<\/?(?:kbd|mark|span|sub|suggestion|sup|u)\b[^>]*>/gi;

const flattenNodeLines = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((node) =>
      isElementNode(node)
        ? flattenNodeLines(node.children)
        : isTextNode(node)
          ? node.text
          : ''
    )
    .join(nodes.some(isTextNode) ? '' : '\n');

const normalizeQuoteCandidates = (
  editor: Editor,
  rawContent: string
): readonly string[] => {
  const trimmed = rawContent.trim();

  if (!trimmed) return [];

  const candidates: string[] = [];
  const push = (value: string) => {
    const clean = value.trim();

    if (clean && !candidates.includes(clean)) candidates.push(clean);
  };

  const frontMatter = FRONT_MATTER_RE.exec(trimmed);
  const unwrapped = frontMatter ? frontMatter[1].trim() : trimmed;
  const tagStripped = unwrapped.replaceAll(INLINE_HTML_TAG_RE, '');

  if (hasPlugin(editor, MarkdownPlugin)) {
    for (const source of [tagStripped, unwrapped]) {
      const parsed = parseMarkdown(source, editor, {
        lossPolicy: 'allow',
        mode: 'slice',
      });

      if (parsed.ok && parsed.slice.content.length > 0) {
        push(flattenNodeLines(parsed.slice.content));
      }
    }
  }

  push(tagStripped);
  push(unwrapped);
  push(trimmed);

  return candidates;
};

type IndexedTextSegment = Readonly<{
  charEnd: number;
  charStart: number;
  posStart: number;
}>;

const buildRootTextIndex = (
  editor: Editor,
  root: string | undefined,
  startPos: number
): Readonly<{
  segments: readonly IndexedTextSegment[];
  text: string;
}> => {
  const size = editor.doc.size(root);
  const segments: IndexedTextSegment[] = [];
  const parts: string[] = [];
  let charCursor = 0;
  let lastBlockKey: NodeKey | null = null;

  for (const [key, at, node] of editor.doc.nodes(span(startPos, size, root))) {
    if (!isTextNode(node) || node.text.length === 0) continue;

    const ownerBlock = blockOf(editor, key);
    const blockKey = ownerBlock?.key ?? null;

    if (lastBlockKey !== null && blockKey !== lastBlockKey) {
      parts.push('\n');
      charCursor += 1;
    }
    lastBlockKey = blockKey;

    const charStart = charCursor;
    const charEnd = charStart + node.text.length;

    segments.push({ charEnd, charStart, posStart: at.pos });
    parts.push(node.text);
    charCursor = charEnd;
  }

  return { segments, text: parts.join('') };
};

const normalizeWithIndexMap = (
  text: string
): Readonly<{ map: readonly number[]; normalized: string }> => {
  const chars: string[] = [];
  const map: number[] = [];
  let inSpace = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (/\s/.test(ch)) {
      if (chars.length > 0 && !inSpace) {
        chars.push(' ');
        map.push(i);
        inSpace = true;
      }
      continue;
    }

    inSpace = false;
    chars.push(ch);
    map.push(i);
  }

  while (chars.length > 0 && chars.at(-1) === ' ') {
    chars.pop();
    map.pop();
  }

  return { map, normalized: chars.join('') };
};

const matchInIndex = (
  index: Readonly<{ segments: readonly IndexedTextSegment[]; text: string }>,
  candidates: readonly string[],
  root: string | undefined
): Span | null => {
  let normalizedHaystack: Readonly<{
    map: readonly number[];
    normalized: string;
  }> | null = null;

  for (const needle of candidates) {
    let startIdx = index.text.indexOf(needle);
    let endIdx = startIdx === -1 ? -1 : startIdx + needle.length;

    if (startIdx === -1) {
      const normalizedNeedle = normalizeWithIndexMap(needle).normalized;

      if (normalizedNeedle.length > 0) {
        normalizedHaystack ??= normalizeWithIndexMap(index.text);
        const normIdx = normalizedHaystack.normalized.indexOf(normalizedNeedle);

        if (normIdx !== -1) {
          const origStart = normalizedHaystack.map[normIdx];
          const origEnd =
            normalizedHaystack.map[normIdx + normalizedNeedle.length - 1];

          if (origStart !== undefined && origEnd !== undefined) {
            startIdx = origStart;
            endIdx = origEnd + 1;
          }
        }
      }
    }

    if (startIdx === -1 || endIdx <= startIdx) continue;

    let anchorPos: number | null = null;
    let focusPos: number | null = null;

    for (const seg of index.segments) {
      if (
        anchorPos === null &&
        startIdx >= seg.charStart &&
        startIdx < seg.charEnd
      ) {
        anchorPos = seg.posStart + (startIdx - seg.charStart);
      }
      if (endIdx > seg.charStart && endIdx <= seg.charEnd) {
        focusPos = seg.posStart + (endIdx - seg.charStart);
        break;
      }
    }

    if (anchorPos !== null && focusPos !== null) {
      return {
        anchor: point(anchorPos, root),
        focus: point(focusPos, root),
      };
    }
  }

  return null;
};

/**
 * Resolves a model-returned `{ blockRef, content }` quote to an exact document
 * range, handling Markdown syntax, inline elements, multi-block quotes, and
 * front-matter delimiters.
 */
export const findInlineAICommentRange = (
  editor: Editor,
  item: Readonly<{ blockRef?: string; content: string }>
): Span | null => {
  const candidates = normalizeQuoteCandidates(editor, item.content);

  if (candidates.length === 0) return null;

  const refKey = item.blockRef
    ? (byId(editor, item.blockRef) ?? (item.blockRef as NodeKey))
    : null;
  const refBlock = refKey ? elementOf(editor, refKey) : null;

  if (refBlock) {
    const fromBlock = matchInIndex(
      buildRootTextIndex(editor, refBlock.root, refBlock.start),
      candidates,
      refBlock.root
    );

    if (fromBlock) return fromBlock;
  }

  const root = refBlock?.root;

  return matchInIndex(buildRootTextIndex(editor, root, 0), candidates, root);
};

const readSourceTextForDiff = (editor: Editor): string => {
  const selection = selectionOf(editor);
  const range = rangeOf(selection);

  if (range && !isCollapsed(range)) {
    return textOf(editor, range);
  }
  if (selection?.kind === 'node' && selection.keys.length > 0) {
    return selection.keys
      .map((key) => textOf(editor, key))
      .filter((text) => text.length > 0)
      .join('\n');
  }

  return '';
};

const publishInlineAIComment = (
  item: InlineAICommentPayload,
  { editor, signal }: Readonly<{ editor: Editor; signal: AbortSignal }>
) => {
  const range = findInlineAICommentRange(editor, {
    blockRef: item.blockRef,
    content: item.content,
  });

  if (!range) {
    console.warn('No range found for AI comment');

    return;
  }

  void (async () => {
    try {
      const result = await commentsCreateThread(editor, {
        body: createCommentValue(item.comment),
        data: {
          ...(item.model ? { model: item.model } : {}),
          requestedBy: editor.userId,
        },
        excerpt: textOf(editor, range),
        history: 'skip',
        signal,
        target: { range, type: 'range' },
        userId: aiUser.id,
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
 * `InlineAITransportProvider` to `useInlineAI` from `platejs/ai/react`.
 */
export function useInlineAIChat(): InlineAIChat {
  const editor = useEditor();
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

  const controller = useInlineAI({
    canComment: canCommentOnEditor,
    demoMode: customTransport?.demoMode ?? false,
    onComment: publishInlineAIComment,
    onReset: () => {
      chatRef.current.setMessages([]);
      resetInlineAIUIState(editor);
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

  return React.useMemo<InlineAIChat>(
    () => ({
      ...controller.chat,
      reload: () => {
        const reloaded = controller.chat.reload();
        if (reloaded) setInlineAIError(editor, null);

        return reloaded;
      },
      reset: () => {
        resetInlineAIUIState(editor);
        controller.chat.reset();
      },
      submit: (prompt, options) => {
        const wasReview =
          hasPlugin(editor, AIPlugin) && getAIState(editor).status === 'review';
        const prevUI = getInlineAIUIState(editor);
        const sourceText = wasReview
          ? prevUI.sourceText
          : readSourceTextForDiff(editor);
        const submitted = controller.chat.submit(prompt, options);

        if (submitted) {
          setInlineAIError(editor, null);
          setInlineAIDraftMeta(editor, {
            ...(wasReview ? {} : { showChanges: false }),
            sourceText,
            turnCount: wasReview ? prevUI.turnCount + 1 : 1,
          });
        }

        return submitted;
      },
    }),
    [controller.chat, editor]
  );
}
