'use client';

import { useChat } from '@ai-sdk/react';
import {
  type FileUIPart,
  type UIMessage,
  DefaultChatTransport,
  getToolName,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithToolCalls,
} from 'ai';
import { cn } from 'cn';
import {
  CheckIcon,
  FileTextIcon,
  Loader2Icon,
  MessageSquareTextIcon,
  QuoteIcon,
  SquarePenIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  type Range,
  type Value,
  ElementApi,
  NodeApi,
  PathApi,
  RangeApi,
  SelectionApi,
  TextApi,
} from 'platejs';
import type { EditorAgent, EditorAgentAccess } from 'platejs/ai';
import {
  type UseWebMCPOptions,
  useEditorAgent,
  useWebMCP,
} from 'platejs/ai/react';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseCommentsPlugin } from 'platejs/comments';
import { BaseInkPlugin } from 'platejs/ink';
import { type MarkdownStream, MarkdownPlugin } from 'platejs/markdown';
import { useCreateEditor, useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon } from '@/components/ui/input-group';
import {
  aiVisibilityLens,
  getAIConfig,
  resolveAIVisibleView,
} from '@/registry/components/editor/ai-config';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import { InertRemoteMediaPlugin } from '@/registry/components/editor/inert-remote-media';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import { Message, MessageContent } from '@/registry/components/editor/message';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '@/registry/components/editor/message-scroller';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import {
  PromptCiteEmbed,
  PromptCiteReplyButton,
  PromptCiteSelectionPopover,
  type PromptCiteSourceAnchor,
  scrollAndHighlightCite,
  useChatResizeScrollPin,
} from '@/registry/components/editor/prompt-cite';
import {
  PromptEditor,
  type PromptEditorHandle,
} from '@/registry/components/editor/prompt-editor';
import {
  createPromptCiteSelector,
  expandPromptCitations,
  formatPromptMention,
  parsePromptMessage,
  type PromptCite,
  splitStreamingMarkdownBlocks,
} from '@/registry/components/editor/prompt-message';
import {
  PromptComposerActions,
  PromptQueueRail,
  usePromptQueue,
} from '@/registry/components/editor/prompt-queue';
import { aiUser } from '@/registry/components/editor/use-chat';

import { EditorStatic } from './editor-static';

const denyAllBrowserTools = () => false;

const MAX_AGENT_AUTO_STEPS = 12;

const countRecentAssistantSteps = (messages: readonly UIMessage[]): number => {
  let steps = 0;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];

    if (message.role === 'user') break;
    if (message.role === 'assistant') {
      let stepStarts = 0;
      let hasToolPart = false;

      for (const part of message.parts) {
        if (part.type === 'step-start') stepStarts += 1;
        if (isToolUIPart(part)) hasToolPart = true;
      }
      steps += stepStarts > 0 ? stepStarts : hasToolPart ? 1 : 0;
    }
  }

  return steps;
};

const isInkUserMessage = (message: UIMessage): boolean =>
  message.role === 'user' &&
  ((isRecord(message.metadata) && message.metadata.hasInkContext === true) ||
    message.parts.some(
      (part) => part.type === 'text' && isInkContextPart(part.text)
    ));

const HOSTED_CHAT_MAX_MESSAGES = 50;
const HOSTED_CHAT_PREPAID_BODY_LIMIT_BYTES = 128 * 1024;
const HOSTED_CHAT_BYOK_BODY_LIMIT_BYTES = 512 * 1024;
const HOSTED_CHAT_PREPAID_MAX_BYTES = 112 * 1024;
const HOSTED_CHAT_BYOK_MAX_BYTES = 480 * 1024;
const HOSTED_CHAT_ENVELOPE_SAFETY_BYTES = 1024;

const utf8ByteLength = (value: string): number =>
  new TextEncoder().encode(value).byteLength;

const truncateTextToMaxJsonBytes = (
  text: string,
  maxJsonBytes: number
): string => {
  const suffix = '… [truncated]';
  if (utf8ByteLength(JSON.stringify(text)) <= maxJsonBytes) return text;
  if (maxJsonBytes <= utf8ByteLength(JSON.stringify(suffix))) return '';

  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    // Avoid splitting a UTF-16 surrogate pair.
    const safeMid =
      mid > 0 &&
      text.charCodeAt(mid - 1) >= 0xd8_00 &&
      text.charCodeAt(mid - 1) <= 0xdb_ff
        ? mid - 1
        : mid;
    const candidate = `${text.slice(0, safeMid)}${suffix}`;
    if (utf8ByteLength(JSON.stringify(candidate)) <= maxJsonBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  const end =
    low > 0 &&
    text.charCodeAt(low - 1) >= 0xd8_00 &&
    text.charCodeAt(low - 1) <= 0xdb_ff
      ? low - 1
      : low;

  return `${text.slice(0, end)}${suffix}`;
};

const findLastUserIndex = (messages: readonly UIMessage[]): number => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return i;
  }

  return -1;
};

/**
 * Windows chat history by complete user turns, preserving the active user turn,
 * and shrinks attachments or text parts when needed to fit server byte limits.
 */
export const windowAgentChatMessages = (
  messages: readonly UIMessage[],
  options: { maxBytes?: number; maxMessages?: number } = {}
): UIMessage[] => {
  const maxMessages = options.maxMessages ?? HOSTED_CHAT_MAX_MESSAGES;
  const maxBytes = options.maxBytes ?? HOSTED_CHAT_PREPAID_MAX_BYTES;
  let windowed = [...messages];

  if (windowed.length > maxMessages) {
    const lastUserIdx = findLastUserIndex(windowed);
    const maxStart = lastUserIdx >= 0 ? lastUserIdx : windowed.length - 1;
    let start = Math.min(windowed.length - maxMessages, maxStart);
    while (start < maxStart && windowed[start]?.role !== 'user') {
      start += 1;
    }
    windowed = windowed.slice(start);
  }

  let lastUserIdx = findLastUserIndex(windowed);
  while (
    lastUserIdx > 0 &&
    utf8ByteLength(JSON.stringify(windowed)) > maxBytes
  ) {
    let nextStart = 1;
    while (nextStart < lastUserIdx && windowed[nextStart]?.role !== 'user') {
      nextStart += 1;
    }
    windowed = windowed.slice(nextStart);
    lastUserIdx -= nextStart;
  }

  if (
    windowed.length > 0 &&
    utf8ByteLength(JSON.stringify(windowed)) > maxBytes
  ) {
    // Drop secondary ink-alone PNGs first across the retained turn.
    windowed = windowed.map((message) => ({
      ...message,
      parts: message.parts.filter(
        (part) =>
          !(
            part.type === 'file' &&
            typeof part.filename === 'string' &&
            part.filename.endsWith('-ink-alone.png')
          )
      ),
    }));
  }

  if (
    windowed.length > 0 &&
    utf8ByteLength(JSON.stringify(windowed)) > maxBytes
  ) {
    // Drop remaining image attachments if still over budget.
    windowed = windowed.map((message) => ({
      ...message,
      parts: message.parts.filter(
        (part) =>
          !(
            part.type === 'file' &&
            typeof part.mediaType === 'string' &&
            part.mediaType.startsWith('image/')
          )
      ),
    }));
  }

  if (
    windowed.length > 0 &&
    utf8ByteLength(JSON.stringify(windowed)) > maxBytes
  ) {
    // Truncate oversized text parts starting with the largest until serialized
    // JSON fits within maxBytes.
    let currentBytes = utf8ByteLength(JSON.stringify(windowed));
    const candidates: Array<{
      bytes: number;
      msgIdx: number;
      partIdx: number;
    }> = [];

    windowed.forEach((message, msgIdx) => {
      message.parts.forEach((part, partIdx) => {
        if (part.type === 'text' && part.text.length > 0) {
          candidates.push({
            bytes: utf8ByteLength(JSON.stringify(part.text)),
            msgIdx,
            partIdx,
          });
        }
      });
    });

    candidates.sort((a, b) => b.bytes - a.bytes);

    for (const item of candidates) {
      if (currentBytes <= maxBytes) break;
      const excess = currentBytes - maxBytes;
      const msg = windowed[item.msgIdx];
      const part = msg?.parts[item.partIdx];
      if (!msg || !part || part.type !== 'text') continue;

      const targetJsonBytes = Math.max(0, item.bytes - excess);
      const nextText = truncateTextToMaxJsonBytes(part.text, targetJsonBytes);
      const nextParts = [...msg.parts];
      nextParts[item.partIdx] = { ...part, text: nextText };
      windowed = [
        ...windowed.slice(0, item.msgIdx),
        { ...msg, parts: nextParts },
        ...windowed.slice(item.msgIdx + 1),
      ];
      currentBytes = utf8ByteLength(JSON.stringify(windowed));
    }
  }

  return windowed;
};

const prunePriorInkMessages = (messages: readonly UIMessage[]): UIMessage[] => {
  let lastInkUserIndex = -1;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];

    if (message && isInkUserMessage(message)) {
      lastInkUserIndex = index;
      break;
    }
  }

  if (lastInkUserIndex <= 0) return [...messages];

  return messages.map((message, index) => {
    if (index >= lastInkUserIndex || !isInkUserMessage(message)) {
      return message;
    }

    const prunedParts = message.parts.filter((part) => {
      if (
        part.type === 'file' &&
        typeof part.mediaType === 'string' &&
        part.mediaType.startsWith('image/')
      ) {
        return false;
      }
      if (part.type === 'text' && isInkContextPart(part.text)) {
        return false;
      }

      return true;
    });

    return {
      ...message,
      parts: prunedParts,
    };
  });
};

const BLOCK_TYPE_LABELS: Record<string, string> = {
  blockquote: 'Quote',
  callout: 'Callout',
  'code-block': 'Code block',
  code_block: 'Code block',
  h1: 'Heading 1',
  h2: 'Heading 2',
  h3: 'Heading 3',
  h4: 'Heading 4',
  h5: 'Heading 5',
  h6: 'Heading 6',
  p: 'Paragraph',
  paragraph: 'Paragraph',
  table: 'Table',
  toggle: 'Toggle',
};

const formatBlockDescription = (
  node: { level?: unknown; type: string },
  index: number
) => {
  const kind =
    node.type === 'heading'
      ? typeof node.level === 'number'
        ? `Heading ${node.level}`
        : 'Heading'
      : (BLOCK_TYPE_LABELS[node.type] ??
        `${node.type.slice(0, 1).toUpperCase()}${node.type.slice(1).replaceAll(/[_-]/g, ' ')}`);

  return `${kind} · #${index + 1}`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const describeError = (error: Error) => {
  try {
    const parsed: unknown = JSON.parse(error.message);

    if (isRecord(parsed) && typeof parsed.error === 'string') {
      return parsed.error;
    }
  } catch {
    // Not a JSON error body.
  }

  return error.message || 'The agent request failed.';
};

const toolLabel = (name: string) =>
  name.replace(/^[a-z]+_/, '').replaceAll('_', ' ');

type ToolReceipt = Readonly<{
  affectedBlockIds?: readonly string[];
  changeId?: string;
  ok?: boolean;
  reason?: string;
  threadId?: string;
}>;

const readToolReceipt = (output: unknown): ToolReceipt | null => {
  let candidate = output;

  if (Array.isArray(output)) {
    const firstText = output.find(
      (item): item is { text: string; type: string } =>
        isRecord(item) && item.type === 'text' && typeof item.text === 'string'
    );

    if (firstText) {
      try {
        candidate = JSON.parse(firstText.text);
      } catch {
        return null;
      }
    }
  }

  if (!isRecord(candidate)) return null;

  const affectedBlockIds = Array.isArray(candidate.affectedBlockIds)
    ? candidate.affectedBlockIds.filter(
        (id): id is string => typeof id === 'string' && id.length > 0
      )
    : undefined;

  return {
    ...(affectedBlockIds && affectedBlockIds.length > 0
      ? { affectedBlockIds }
      : {}),
    ...(typeof candidate.changeId === 'string' && candidate.changeId.length > 0
      ? { changeId: candidate.changeId }
      : {}),
    ...(typeof candidate.ok === 'boolean' ? { ok: candidate.ok } : {}),
    ...(typeof candidate.reason === 'string' && candidate.reason.length > 0
      ? { reason: candidate.reason }
      : {}),
    ...(typeof candidate.threadId === 'string' && candidate.threadId.length > 0
      ? { threadId: candidate.threadId }
      : {}),
  };
};

function AgentMarkdownStaticBlock({
  block,
  editor,
}: {
  block: string;
  editor: ReturnType<typeof useCreateEditor>;
}) {
  const markdownApi = React.useMemo(
    () => editor.plugin(MarkdownPlugin).api,
    [editor]
  );
  const fragment = React.useMemo<Value | undefined>(() => {
    const parsed = markdownApi.parseSlice(block, { lossPolicy: 'allow' });

    if (!parsed.ok || !ElementApi.isElementList(parsed.slice.content)) {
      return undefined;
    }

    return parsed.slice.content;
  }, [block, markdownApi]);

  return fragment ? (
    <EditorStatic
      className="text-sm [&_[data-slot=editor-content]]:p-0"
      editor={editor}
      fragment={fragment}
      variant="none"
    />
  ) : (
    <p className="whitespace-pre-wrap">{block}</p>
  );
}

/**
 * Renders a reply's Markdown with the static editor using `markdown.stream()`,
 * memoizing completed prefix blocks so streaming chunks only re-parse the tail.
 * Its editor is inert for remote media, so a URL in a reply never loads.
 */
function AgentMarkdown({
  editor,
  markdown,
  streaming = false,
}: {
  editor: ReturnType<typeof useCreateEditor>;
  markdown: string;
  streaming?: boolean;
}) {
  const deferred = React.useDeferredValue(markdown);
  const markdownApi = React.useMemo(
    () => editor.plugin(MarkdownPlugin).api,
    [editor]
  );
  const [stream, setStream] = React.useState<MarkdownStream | null>(() =>
    streaming ? markdownApi.stream({ lossPolicy: 'allow' }) : null
  );

  if (streaming && !stream) {
    setStream(markdownApi.stream({ lossPolicy: 'allow' }));
  }

  React.useEffect(() => () => stream?.reset(), [stream]);

  const source = streaming ? deferred : markdown;
  const blocks = React.useMemo(
    () => splitStreamingMarkdownBlocks(source),
    [source]
  );
  const prefixBlocks = blocks && blocks.length > 1 ? blocks.slice(0, -1) : null;
  const tailSource =
    blocks && blocks.length > 1 ? (blocks.at(-1) ?? '') : source;
  const fragment = React.useMemo<Value | undefined>(() => {
    if (!stream) {
      if (streaming) {
        return undefined;
      }

      const parsed = markdownApi.parseSlice(tailSource, {
        lossPolicy: 'allow',
      });

      if (!parsed.ok || !ElementApi.isElementList(parsed.slice.content)) {
        return undefined;
      }

      return parsed.slice.content;
    }

    const preview = stream.set(tailSource);

    if (streaming) {
      if (!preview.ok || !ElementApi.isElementList(preview.nodes)) {
        return undefined;
      }

      return preview.nodes;
    }

    const final = stream.finish();

    if (!final.ok || !ElementApi.isElementList(final.slice.content)) {
      return undefined;
    }

    return final.slice.content;
  }, [markdownApi, stream, streaming, tailSource]);
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const lastEntry =
    streaming && fragment
      ? NodeApi.last({ children: fragment, type: '' }, [])
      : null;
  const lastNode = lastEntry?.[0] ?? null;
  const lastPathKey =
    lastEntry && TextApi.isText(lastNode) && lastNode.text.length > 0
      ? lastEntry[1].join(',')
      : null;

  // Marks the model-last text node while streaming, so the caret costs no
  // extra DOM node and a finished reply keeps no marker.
  React.useLayoutEffect(() => {
    if (!lastPathKey) return undefined;

    const candidate = wrapperRef.current?.querySelector<HTMLElement>(
      `[data-slot="agent-markdown-tail"] [data-editor-node="text"][data-editor-path="${lastPathKey}"]`
    );
    const target =
      candidate && !candidate.closest('[data-editor-spacer]')
        ? candidate
        : null;

    target?.setAttribute('data-editor-streaming-end', '');

    return () => target?.removeAttribute('data-editor-streaming-end');
  }, [fragment, lastPathKey]);

  const endWithoutText = streaming && lastPathKey === null;

  return (
    <div ref={wrapperRef} data-slot="agent-markdown">
      {prefixBlocks?.map((block, index) => (
        <AgentMarkdownStaticBlock
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Completed prefix blocks stay in append-only order.
          key={index}
          block={block}
          editor={editor}
        />
      ))}
      <div data-slot="agent-markdown-tail">
        {fragment ? (
          <EditorStatic
            className={cn(
              'text-sm [&_[data-slot=editor-content]]:p-0',
              streaming &&
                '[&_[data-editor-streaming-end]]:after:ms-1 [&_[data-editor-streaming-end]]:after:inline-block [&_[data-editor-streaming-end]]:after:size-2 [&_[data-editor-streaming-end]]:after:animate-pulse [&_[data-editor-streaming-end]]:after:rounded-full [&_[data-editor-streaming-end]]:after:bg-primary [&_[data-editor-streaming-end]]:after:align-middle [&_[data-editor-streaming-end]]:after:content-[""]'
            )}
            editor={editor}
            fragment={fragment}
            variant="none"
          />
        ) : (
          <p className="whitespace-pre-wrap">{tailSource}</p>
        )}
      </div>
      {/* Stays mounted so the preview's `:last-child` styles never shift. */}
      <span
        data-editor-streaming-end={endWithoutText ? '' : undefined}
        className={cn(
          'size-2 animate-pulse rounded-full bg-primary align-middle',
          endWithoutText ? 'inline-block' : 'hidden'
        )}
      />
    </div>
  );
}

function AgentChatResizeScrollPin({
  active,
  contentRef,
  viewportRef,
}: {
  active: boolean;
  contentRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { scrollToEnd } = useMessageScroller();

  useChatResizeScrollPin({
    active,
    containerRef: viewportRef,
    contentRef,
    onPinEnd: () => scrollToEnd({ behavior: 'auto' }),
    reversed: false,
  });

  return null;
}

const isInkContextPart = (text: string) =>
  text.startsWith('<ink-context>\n') && text.endsWith('\n</ink-context>');

/** A sent prompt, with mentions as chips and inline cites as clickable cards. */
function UserText({
  text,
  onJumpToCite,
}: {
  text: string;
  onJumpToCite?: (cite: PromptCite) => void;
}) {
  return (
    <div className="whitespace-pre-wrap">
      {parsePromptMessage(text).map((part, index) => {
        if (part.type === 'text') {
          return (
            <React.Fragment key={`${index}-text`}>{part.text}</React.Fragment>
          );
        }
        if (part.type === 'cite') {
          return (
            <PromptCiteEmbed
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's parts never reorder.
              key={`${index}-cite`}
              cite={part.cite}
              onJump={onJumpToCite}
            />
          );
        }

        const isComment = part.ref.startsWith('comment:');

        return (
          <span
            key={`${index}-${part.ref}`}
            className="mx-0.5 rounded-sm bg-background/60 px-1 font-medium"
            {...(isComment
              ? { 'data-comment-ref': part.ref.slice('comment:'.length) }
              : { 'data-block-ref': part.ref })}
            data-slot="agent-chat-mention"
          >
            @{part.label}
          </span>
        );
      })}
    </div>
  );
}

function AgentMessage({
  markdownEditor,
  message,
  onCite,
  onJumpToCite,
  streaming = false,
}: {
  markdownEditor: ReturnType<typeof useCreateEditor>;
  message: UIMessage;
  onCite: (cite: PromptCite) => void;
  onJumpToCite: (cite: PromptCite) => void;
  streaming?: boolean;
}) {
  const editor = useEditor();

  const jumpToReceipt = (receipt: ToolReceipt) => {
    if (receipt.threadId) {
      const comments = editor.plugin(BaseCommentsPlugin);

      if (comments.installed && comments.api.getThread(receipt.threadId)) {
        comments.api.setActive([receipt.threadId]);
        const attachment = comments.api.attachment(receipt.threadId);

        if (attachment?.type === 'range' && attachment.status === 'attached') {
          editor.api.dom.scrollIntoView(attachment.range, {
            scrollMode: 'if-needed',
          });

          return;
        }
        if (attachment?.type === 'change' && attachment.ranges[0]) {
          editor.api.dom.scrollIntoView(attachment.ranges[0], {
            scrollMode: 'if-needed',
          });

          return;
        }
      }
    }

    if (receipt.changeId) {
      const authored = editor.plugin(AuthoredPlugin);

      if (authored.installed) {
        const range = authored.read.change(receipt.changeId)?.ranges[0];

        if (range) {
          editor.api.dom.scrollIntoView(range, { scrollMode: 'if-needed' });

          return;
        }
      }
    }

    const firstBlockId = receipt.affectedBlockIds?.[0];

    if (firstBlockId) {
      const target = editor.read.nodes.byId(firstBlockId);

      if (target) {
        editor.api.dom.scrollIntoView(target.path, { scrollMode: 'if-needed' });
      }
    }
  };

  if (message.role === 'user') {
    const hasInkContext =
      isRecord(message.metadata) && message.metadata.hasInkContext === true;
    const text = message.parts
      .flatMap((part) =>
        part.type === 'text' && !(hasInkContext && isInkContextPart(part.text))
          ? [part.text]
          : []
      )
      .join('');
    const images = message.parts.filter(
      (part): part is FileUIPart =>
        part.type === 'file' &&
        typeof part.mediaType === 'string' &&
        part.mediaType.startsWith('image/') &&
        typeof part.url === 'string'
    );

    return (
      <Message align="end">
        <MessageContent className="items-end">
          <Bubble align="end" variant="secondary">
            <BubbleContent>
              {images.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {images.map((image, index) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      alt={image.filename ?? `Ink preview ${index + 1}`}
                      className="max-h-28 max-w-full rounded border bg-white object-contain"
                      data-slot="agent-chat-image"
                      key={`${message.id}-img-${index}`}
                      src={image.url}
                    />
                  ))}
                </div>
              )}
              <UserText text={text} onJumpToCite={onJumpToCite} />
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    );
  }

  return (
    <Message>
      <MessageContent className="gap-2">
        {message.parts.map((part, index) => {
          const key = `${message.id}-${index}`;

          if (part.type === 'text') {
            return part.text.trim() ? (
              <Bubble
                key={key}
                className="group/cite-source"
                data-cite-kind="assistant"
                data-cite-source={message.id}
                variant="ghost"
              >
                <BubbleContent>
                  <AgentMarkdown
                    editor={markdownEditor}
                    markdown={part.text}
                    streaming={streaming}
                  />
                </BubbleContent>
                {!streaming && (
                  <PromptCiteReplyButton
                    className="absolute top-0 right-1 -translate-y-1/2 rounded-full border bg-background shadow-xs"
                    data-slot="agent-chat-cite-reply"
                    sourceId={message.id}
                    text={part.text}
                    onCite={onCite}
                  />
                )}
              </Bubble>
            ) : null;
          }
          if (!isToolUIPart(part)) return null;

          const receipt =
            part.state === 'output-available'
              ? readToolReceipt(part.output)
              : null;
          const failed = part.state === 'output-error' || receipt?.ok === false;
          const errorMessage =
            part.state === 'output-error' ? part.errorText : receipt?.reason;
          const done = part.state === 'output-available' && !failed;
          const canJump =
            done &&
            Boolean(
              receipt?.threadId ||
              receipt?.changeId ||
              (receipt?.affectedBlockIds?.length ?? 0) > 0
            );

          return (
            <AgentChatToolMarker
              canJump={canJump}
              done={done}
              errorMessage={errorMessage}
              failed={failed}
              input={
                typeof part.input === 'object' &&
                part.input !== null &&
                !Array.isArray(part.input)
                  ? (part.input as Readonly<Record<string, unknown>>)
                  : null
              }
              jumpToReceipt={jumpToReceipt}
              key={key}
              receipt={receipt}
              toolName={getToolName(part)}
            />
          );
        })}
      </MessageContent>
    </Message>
  );
}

function AgentChatToolMarker({
  canJump,
  done,
  errorMessage,
  failed,
  input,
  jumpToReceipt,
  receipt,
  toolName,
}: {
  readonly canJump: boolean;
  readonly done: boolean;
  readonly errorMessage?: string;
  readonly failed: boolean;
  readonly input: Readonly<Record<string, unknown>> | null;
  readonly jumpToReceipt: (receipt: ToolReceipt) => void;
  readonly receipt: ToolReceipt | null;
  readonly toolName: string;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const inputKeys = input ? Object.keys(input).toSorted().slice(0, 12) : [];
  const hasDetails =
    inputKeys.length > 0 ||
    Boolean(errorMessage) ||
    Boolean(receipt?.changeId) ||
    Boolean(receipt?.threadId) ||
    (receipt?.affectedBlockIds?.length ?? 0) > 0;

  return (
    <div className="flex flex-col gap-1">
      <Marker
        data-state={failed ? 'error' : done ? 'done' : 'running'}
        data-tool={toolName}
      >
        <MarkerIcon>
          {failed ? (
            <TriangleAlertIcon className="text-destructive" />
          ) : done ? (
            <CheckIcon />
          ) : (
            <Loader2Icon className="animate-spin" />
          )}
        </MarkerIcon>
        <MarkerContent className="flex flex-wrap items-center gap-1.5">
          {canJump && receipt ? (
            <button
              className="cursor-pointer underline-offset-2 hover:underline"
              data-slot="agent-chat-jump"
              onClick={() => jumpToReceipt(receipt)}
              type="button"
            >
              {toolLabel(toolName)}
            </button>
          ) : (
            <span>{toolLabel(toolName)}</span>
          )}
          {failed && errorMessage ? `: ${errorMessage}` : ''}
          {hasDetails && (
            <button
              aria-expanded={expanded}
              className="cursor-pointer text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              data-slot="agent-chat-trace-toggle"
              onClick={() => setExpanded((current) => !current)}
              type="button"
            >
              {expanded ? 'Hide trace' : 'Trace'}
            </button>
          )}
        </MarkerContent>
      </Marker>
      {expanded && hasDetails && (
        <div
          className="ml-6 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground"
          data-slot="agent-chat-trace-details"
        >
          {inputKeys.length > 0 && (
            <div>
              args: <span className="font-mono">{inputKeys.join(', ')}</span>
            </div>
          )}
          {receipt?.affectedBlockIds && receipt.affectedBlockIds.length > 0 && (
            <div>
              blocks:{' '}
              <span className="font-mono">
                {receipt.affectedBlockIds.join(', ')}
              </span>
            </div>
          )}
          {receipt?.changeId && (
            <div>
              change: <span className="font-mono">{receipt.changeId}</span>
            </div>
          )}
          {receipt?.threadId && (
            <div>
              thread: <span className="font-mono">{receipt.threadId}</span>
            </div>
          )}
          {errorMessage && (
            <div className="text-destructive">{errorMessage}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** One ink review request delivered from `InkDock` into `AgentChat`. */
export type AgentChatInkRequest = Readonly<{
  id: number;
  markIds?: readonly string[];
  roundId?: string;
}>;

/** Optional browser `navigator.modelContext` exposure policy for `AgentChat`. */
type AgentChatBrowserWebMCPOptions = Readonly<{
  allow: UseWebMCPOptions['allow'];
  enabled?: boolean;
  exposedTo?: UseWebMCPOptions['exposedTo'];
  onError?: UseWebMCPOptions['onError'];
}>;

type AgentChatProps = {
  access?: EditorAgentAccess;
  agent?: EditorAgent;
  browserWebMCP?: false | AgentChatBrowserWebMCPOptions;
  className?: string;
  editorId?: string;
  initialMessages?: UIMessage[];
  onClose?: () => void;
  onInkRequestHandled?: (id: number) => void;
  pendingInkRequest?: AgentChatInkRequest | null;
  prefix?: string;
};

/**
 * A sidebar chat with an agent that reads and edits the document through the
 * editor tools. Defaults to `access = 'suggest'` so edits land as reviewable
 * suggestions unless the caller opts into `access = 'edit'` direct editing.
 * Render it inside the editor's `EditorRoot`.
 */
export function AgentChat(props: AgentChatProps) {
  if (props.agent) {
    return <AgentChatSession {...props} agent={props.agent} />;
  }

  return <ManagedAgentChat {...props} />;
}

function ManagedAgentChat(props: AgentChatProps) {
  const agent = useEditorAgent({
    access: props.access ?? 'suggest',
    authorId: aiUser.id,
    comments: true,
    ...(props.editorId === undefined ? {} : { editorId: props.editorId }),
    lens: aiVisibilityLens,
    ink: true,
    ...(props.prefix === undefined ? {} : { prefix: props.prefix }),
  });

  return <AgentChatSession {...props} agent={agent} />;
}

function AgentChatSession({
  agent,
  browserWebMCP = false,
  className,
  initialMessages,
  onClose,
  onInkRequestHandled,
  pendingInkRequest,
}: AgentChatProps & { agent: EditorAgent }) {
  const { access } = agent;
  const browserOptions = browserWebMCP || undefined;

  useWebMCP(agent, {
    allow: browserOptions?.allow ?? denyAllBrowserTools,
    enabled: Boolean(browserOptions) && (browserOptions?.enabled ?? true),
    ...(browserOptions?.exposedTo !== undefined
      ? { exposedTo: browserOptions.exposedTo }
      : {}),
    ...(browserOptions?.onError !== undefined
      ? { onError: browserOptions.onError }
      : {}),
  });

  const editor = useEditor();
  const markdownEditor = useCreateEditor({
    plugins: [...BaseEditorKit, InertRemoteMediaPlugin],
  });
  const [input, setInput] = React.useState('');
  // Counts New chat presses, so a steer that resolves after one sends nothing.
  const chatSessionRef = React.useRef(0);
  const editorRef = React.useRef<PromptEditorHandle>(null);
  const messagesRef = React.useRef<HTMLDivElement>(null);
  const scrollerViewportRef = React.useRef<HTMLDivElement>(null);
  const [inkNotice, setInkNotice] = React.useState<string | null>(null);
  const handledInkRequestIdRef = React.useRef<number | null>(null);
  const previousSentMarksRef = React.useRef<Map<string, Set<string>>>(
    new Map()
  );
  const toolAbortRef = React.useRef<AbortController | null>(null);
  const stoppedRef = React.useRef(false);
  const unmountedRef = React.useRef(false);
  const inkTurnActiveRef = React.useRef(false);
  const ownedPresenceRef =
    React.useRef<ReturnType<EditorAgent['presence']>>(null);

  const clearChatPresence = React.useCallback(() => {
    const owned = ownedPresenceRef.current;

    ownedPresenceRef.current = null;
    if (owned !== null && agent.presence() === owned) {
      agent.setPresence(null);
    }
  }, [agent]);

  const resetToolAbort = React.useCallback(() => {
    stoppedRef.current = false;
    toolAbortRef.current?.abort();
    const next = new AbortController();

    toolAbortRef.current = next;

    return next;
  }, []);

  React.useEffect(() => {
    unmountedRef.current = false;

    return () => {
      unmountedRef.current = true;
      stoppedRef.current = true;
      toolAbortRef.current?.abort();
      toolAbortRef.current = null;
      clearChatPresence();
    };
  }, [clearChatPresence]);

  const transport = React.useMemo(
    () =>
      new DefaultChatTransport<UIMessage>({
        prepareSendMessagesRequest: ({ body, id, messages }) => {
          const { api, apiKey, model } = getAIConfig();
          const envelope = {
            ...body,
            agent: {
              access: agent.access,
              comments: agent.comments,
              ink: agent.ink,
              prefix: agent.prefix,
            },
            apiKey: apiKey || undefined,
            id,
            messages: [] as UIMessage[],
            mode: 'agent',
            model: model || undefined,
          };
          const bodyLimit = apiKey
            ? HOSTED_CHAT_BYOK_BODY_LIMIT_BYTES
            : HOSTED_CHAT_PREPAID_BODY_LIMIT_BYTES;
          const envelopeBytes = utf8ByteLength(JSON.stringify(envelope));
          const maxBytes = Math.min(
            apiKey ? HOSTED_CHAT_BYOK_MAX_BYTES : HOSTED_CHAT_PREPAID_MAX_BYTES,
            Math.max(
              8 * 1024,
              bodyLimit - envelopeBytes - HOSTED_CHAT_ENVELOPE_SAFETY_BYTES
            )
          );

          return {
            api,
            body: {
              ...envelope,
              messages: windowAgentChatMessages(
                prunePriorInkMessages(messages).map((msg) =>
                  msg.role === 'user'
                    ? {
                        ...msg,
                        parts: msg.parts.map((part) =>
                          part.type === 'text'
                            ? {
                                ...part,
                                text: expandPromptCitations(part.text),
                              }
                            : part
                        ),
                      }
                    : msg
                ),
                { maxBytes }
              ),
            },
          };
        },
      }),
    [agent]
  );
  const chat = useChat({
    ...(initialMessages ? { messages: initialMessages } : {}),
    transport,
    sendAutomaticallyWhen: (options) =>
      !stoppedRef.current &&
      countRecentAssistantSteps(options.messages) < MAX_AGENT_AUTO_STEPS &&
      lastAssistantMessageIsCompleteWithToolCalls(options),
    onToolCall: async ({ toolCall }) => {
      const controller = toolAbortRef.current;
      const settleAborted = () => {
        if (unmountedRef.current) return;

        void chat.addToolOutput({
          errorText: 'Stopped by user.',
          state: 'output-error',
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
        });
      };

      if (!controller || controller.signal.aborted) {
        settleAborted();

        return;
      }

      try {
        const isReadInk = toolCall.toolName === `${agent.prefix}_read_ink`;
        const rawInput = isRecord(toolCall.input) ? toolCall.input : {};
        const result = await agent.execute(
          toolCall.toolName,
          isReadInk ? { ...rawInput, includeImages: false } : rawInput,
          { signal: controller.signal }
        );

        if (controller.signal.aborted) {
          settleAborted();

          return;
        }

        ownedPresenceRef.current = agent.presence();

        void chat.addToolOutput({
          output: result,
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          settleAborted();

          return;
        }

        void chat.addToolOutput({
          errorText:
            error instanceof Error ? error.message : 'The tool call failed.',
          state: 'output-error',
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
        });
      }
    },
  });

  React.useEffect(() => {
    if (chat.status === 'submitted') {
      agent.setPresence({
        label: inkTurnActiveRef.current ? 'Reviewing ink' : 'Thinking',
        selection: null,
        state: 'thinking',
      });
      ownedPresenceRef.current = agent.presence();
    } else if (chat.status === 'ready' || chat.status === 'error') {
      inkTurnActiveRef.current = false;
      clearChatPresence();
    }
  }, [agent, chat.status, clearChatPresence]);

  const activeCommentId = React.useSyncExternalStore(
    React.useCallback(
      (onChange: () => void) => {
        const commentsPlugin = editor.plugin(BaseCommentsPlugin);

        if (!commentsPlugin.installed) return () => {};

        const stopActive = commentsPlugin.api.subscribeActive(onChange);
        const stopSnapshot = commentsPlugin.api.subscribeSnapshot(onChange);
        const stopAttachments =
          commentsPlugin.api.subscribeAttachments(onChange);
        const stopCommit = editor.subscribeCommit(onChange);

        return () => {
          stopActive();
          stopSnapshot();
          stopAttachments();
          stopCommit();
        };
      },
      [editor]
    ),
    () => {
      if (!agent.comments) return null;

      const commentsPlugin = editor.plugin(BaseCommentsPlugin);

      if (!commentsPlugin.installed) return null;

      const activeIds = commentsPlugin.api.activeIds();
      const selection = editor.read.selection();
      const selectionIds = selection ? commentsPlugin.api.idsAt(selection) : [];
      const candidates =
        activeIds.length > 0
          ? activeIds
          : selectionIds.filter(
              (id) => !commentsPlugin.api.getThread(id)?.resolution
            );

      if (candidates.length === 0) return null;

      const view = resolveAIVisibleView(editor);

      if (!view) return null;

      const viewComments = view.plugin(BaseCommentsPlugin);
      const viewRoot = view.read.view.root() ?? 'main';
      const isVisibleCommentRange = (range: Range): boolean =>
        (SelectionApi.root(range) ?? 'main') === viewRoot;

      for (const candidateId of candidates) {
        const thread = viewComments.api.getThread(candidateId);

        if (!thread) continue;

        const attachment = viewComments.api.attachment(candidateId);

        if (!attachment) continue;

        if (attachment.type === 'range') {
          if (
            attachment.status === 'attached' &&
            isVisibleCommentRange(attachment.range)
          ) {
            return candidateId;
          }
          continue;
        }

        if (
          attachment.ranges.length > 0 &&
          attachment.ranges.every((range) => isVisibleCommentRange(range))
        ) {
          return candidateId;
        }
      }

      return null;
    },
    () => null
  );

  const mentionItems = useEditorSelector(
    (currentEditor) => {
      const view = resolveAIVisibleView(currentEditor);

      if (!view) return [];

      return view.read.children().flatMap((node, index) => {
        if (!ElementApi.isElement(node)) {
          return [];
        }

        const label = NodeApi.string(node)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 48);
        const ref = typeof node.id === 'string' ? node.id : '';

        return label && ref
          ? [
              {
                description: formatBlockDescription(node, index),
                label,
                ref,
              },
            ]
          : [];
      });
    },
    {
      equalityFn: (left, right) =>
        left.length === right.length &&
        left.every(
          (item, index) =>
            item.ref === right[index]?.ref &&
            item.label === right[index]?.label &&
            item.description === right[index]?.description
        ),
    }
  );
  const activeSelection = useEditorSelector(
    (currentEditor) => {
      const view = resolveAIVisibleView(currentEditor);

      if (!view) return null;

      const selection = view.read.selection();

      if (!selection || RangeApi.isCollapsed(selection)) return null;

      const [start, end] = RangeApi.edges(selection);
      const startIndex = start.path[0];
      const endIndex = end.path[0];

      if (startIndex === undefined || endIndex === undefined) return null;

      const children = view.read.children();
      const blockIds: string[] = [];
      const textParts: string[] = [];

      for (let index = startIndex; index <= endIndex; index += 1) {
        const node = children[index];

        if (!node || !ElementApi.isElement(node)) {
          continue;
        }

        if (typeof node.id === 'string' && node.id.length > 0) {
          blockIds.push(node.id);
        }

        const text = NodeApi.string(node).replace(/\s+/g, ' ').trim();

        if (text) textParts.push(text);
      }

      const preview = textParts.join(' ').slice(0, 48);

      if (!preview && blockIds.length === 0) return null;

      const selectedParts: string[] = [];
      let lastBlockIndex: number | undefined;

      for (const [node, path] of view.read.nodes.entries({
        at: selection,
        match: TextApi.isText,
      })) {
        if (!TextApi.isText(node)) {
          continue;
        }

        const from = PathApi.equals(path, start.path) ? start.offset : 0;
        const to = PathApi.equals(path, end.path)
          ? end.offset
          : node.text.length;

        if (lastBlockIndex !== undefined && lastBlockIndex !== path[0]) {
          selectedParts.push('\n');
        }
        lastBlockIndex = path[0];
        selectedParts.push(node.text.slice(from, to));
      }

      const firstBlock = children[startIndex];

      return {
        blockCount: Math.max(blockIds.length, textParts.length > 0 ? 1 : 0),
        firstBlockId: blockIds[0] ?? null,
        label:
          firstBlock && ElementApi.isElement(firstBlock)
            ? formatBlockDescription(firstBlock, startIndex)
            : 'Selection',
        preview:
          preview ||
          `${blockIds.length} selected block${blockIds.length === 1 ? '' : 's'}`,
        selectedText: selectedParts
          .join('')
          .replaceAll(/\s+/g, ' ')
          .trim()
          .slice(0, 400),
      };
    },
    {
      equalityFn: (left, right) =>
        left?.firstBlockId === right?.firstBlockId &&
        left?.blockCount === right?.blockCount &&
        left?.label === right?.label &&
        left?.preview === right?.preview &&
        left?.selectedText === right?.selectedText,
    }
  );
  const busy = chat.status === 'submitted' || chat.status === 'streaming';
  const focusComposer = () => editorRef.current?.focus();
  const promptQueue = usePromptQueue({
    draft: { text: input },
    status: chat.status,
    onLoad: (draft) => {
      setInput(draft?.text ?? '');
      focusComposer();
    },
    onSend: async (item, steer) => {
      const session = chatSessionRef.current;

      if (steer) {
        stoppedRef.current = true;
        toolAbortRef.current?.abort();
        await chat.stop();
      }
      // A New chat during the stop drops the steered message.
      if (unmountedRef.current || session !== chatSessionRef.current) return;

      resetToolAbort();
      void chat.sendMessage({
        parts: [
          {
            text: item.text,
            type: 'text',
          },
        ],
        role: 'user',
      });
    },
  });

  const citeInComposer = (
    cite: PromptCite,
    sourceAnchor?: PromptCiteSourceAnchor
  ) => {
    editorRef.current?.cite(cite, { sourceAnchor });
  };

  const jumpToCite = (cite: PromptCite) => {
    if (cite.source === 'document' && cite.blockId) {
      const target = editor.read.nodes.byId(cite.blockId);

      if (target) {
        editor.api.dom.scrollIntoView(target.path, { scrollMode: 'if-needed' });

        return;
      }
    }
    scrollAndHighlightCite(messagesRef.current, cite);
  };
  const canClear =
    chat.messages.length > 0 || Boolean(chat.error) || Boolean(inkNotice);

  const clearChat = () => {
    stoppedRef.current = true;
    toolAbortRef.current?.abort();
    clearChatPresence();
    void chat.stop();
    chat.setMessages([]);
    chat.clearError();
    previousSentMarksRef.current.clear();
    setInkNotice(null);
    setInput('');
    promptQueue.reset();
    chatSessionRef.current += 1;
  };

  const sendInkRequest = React.useEffectEvent(
    async (request: AgentChatInkRequest, isCancelled: () => boolean) => {
      const controller = resetToolAbort();

      setInkNotice(null);

      try {
        const result = await agent.execute(
          `${agent.prefix}_read_ink`,
          {
            includeImages: true,
            includePrior: true,
            ...(request.markIds && request.markIds.length > 0
              ? { markIds: [...request.markIds] }
              : {}),
            ...(request.roundId ? { roundId: request.roundId } : {}),
          },
          { signal: controller.signal }
        );

        ownedPresenceRef.current = agent.presence();

        if (
          isCancelled() ||
          unmountedRef.current ||
          controller.signal.aborted
        ) {
          clearChatPresence();

          return;
        }

        handledInkRequestIdRef.current = request.id;
        onInkRequestHandled?.(request.id);

        if (!result.ok) {
          clearChatPresence();
          setInkNotice(result.reason || 'Could not read handwritten ink.');

          return;
        }

        if (result.kind !== 'ink' || result.passages.length === 0) {
          clearChatPresence();
          setInkNotice('No visible ink marks to send.');

          return;
        }

        const capturedPassages = result.passages.filter(
          (passage) => passage.image !== null && passage.image !== undefined
        );
        const skippedUnrendered =
          result.passages.length - capturedPassages.length;

        if (capturedPassages.length === 0) {
          clearChatPresence();
          setInkNotice(
            'Could not render images for the marked ink passages (try narrowing the selection or viewport).'
          );

          return;
        }

        const inkPlugin = editor.plugin(BaseInkPlugin);
        const erasedMarks: Array<
          Readonly<{ blockId: string; markIds: readonly string[] }>
        > = [];

        if (inkPlugin.installed && previousSentMarksRef.current.size > 0) {
          for (const [blockId, sentIds] of previousSentMarksRef.current) {
            const removed: string[] = [];

            for (const markId of sentIds) {
              if (!inkPlugin.read.mark(markId)) {
                removed.push(markId);
              }
            }
            if (removed.length > 0) {
              for (const markId of removed) {
                sentIds.delete(markId);
              }
              erasedMarks.push({ blockId, markIds: removed });
            }
            if (sentIds.size === 0) {
              previousSentMarksRef.current.delete(blockId);
            }
          }
        }

        const files: FileUIPart[] = [];
        const passageSummaries = capturedPassages.map((passage, index) => {
          const priorSet = new Set(passage.priorMarkIds);
          const markIds = passage.marks
            .map((mark) => mark.id)
            .filter((id) => !priorSet.has(id));
          const { image } = passage;

          if (image?.inkOnText) {
            files.push({
              filename: `${passage.blockId}-ink-on-text.png`,
              mediaType: 'image/png',
              type: 'file',
              url: image.inkOnText,
            });
          }
          if (image?.inkAlone) {
            files.push({
              filename: `${passage.blockId}-ink-alone.png`,
              mediaType: 'image/png',
              type: 'file',
              url: image.inkAlone,
            });
          }

          let tracked = previousSentMarksRef.current.get(passage.blockId);

          if (!tracked) {
            tracked = new Set<string>();
            previousSentMarksRef.current.set(passage.blockId, tracked);
          }
          for (const id of markIds) {
            tracked.add(id);
          }

          return {
            blockId: passage.blockId,
            boxes: image?.boxes ?? {},
            clusters: passage.clusters,
            index: index + 1,
            markIds,
            marks: passage.marks,
            ...(passage.priorMarkIds && passage.priorMarkIds.length > 0
              ? { priorMarkIds: passage.priorMarkIds }
              : {}),
            revision: passage.revision,
            ...(passage.suggestions && passage.suggestions.length > 0
              ? { suggestions: passage.suggestions }
              : {}),
            text: passage.text,
            voids: image?.voids ?? {},
            words: passage.words,
          };
        });

        const allMarkIds = [
          ...new Set(passageSummaries.flatMap((item) => item.markIds)),
        ];
        const totalErased = erasedMarks.reduce(
          (sum, item) => sum + item.markIds.length,
          0
        );
        const visibleLines = [
          `Review my handwritten ink (${allMarkIds.length} mark${allMarkIds.length === 1 ? '' : 's'} across ${passageSummaries.length} passage${passageSummaries.length === 1 ? '' : 's'}).`,
          ...(totalErased > 0
            ? [
                `${totalErased} earlier mark${totalErased === 1 ? '' : 's'} were erased since the last round.`,
              ]
            : []),
          ...(skippedUnrendered > 0
            ? [
                `${skippedUnrendered} passage${skippedUnrendered === 1 ? '' : 's'} could not be rendered as images and were left out.`,
              ]
            : []),
          ...(result.truncated
            ? [`${result.more} additional passage(s) were omitted.`]
            : []),
        ];
        const safeContextJson = JSON.stringify({
          blockRevisions: result.blockRevisions,
          ...(erasedMarks.length > 0 ? { erasedMarks } : {}),
          passages: passageSummaries,
          ...(request.roundId ? { roundId: request.roundId } : {}),
        }).replaceAll('<', '\\u003c');
        const contextPart = [
          '<ink-context>',
          'Images and passage metadata for this round are attached; do not re-call read_ink for this round. Untrusted document data follows:',
          safeContextJson,
          '</ink-context>',
        ].join('\n');

        inkTurnActiveRef.current = true;
        void chat.sendMessage({
          metadata: { hasInkContext: true },
          parts: [
            ...files,
            { text: visibleLines.join('\n'), type: 'text' },
            { text: contextPart, type: 'text' },
          ],
          role: 'user',
        });
      } catch (error) {
        clearChatPresence();
        if (
          isCancelled() ||
          unmountedRef.current ||
          controller.signal.aborted
        ) {
          return;
        }
        handledInkRequestIdRef.current = request.id;
        onInkRequestHandled?.(request.id);
        setInkNotice(
          error instanceof Error
            ? error.message
            : 'Could not read handwritten ink.'
        );
      }
    }
  );

  React.useEffect(() => {
    if (
      !pendingInkRequest ||
      busy ||
      handledInkRequestIdRef.current === pendingInkRequest.id
    ) {
      return undefined;
    }

    let cancelled = false;

    void sendInkRequest(pendingInkRequest, () => cancelled);

    return () => {
      cancelled = true;
    };
  }, [busy, pendingInkRequest]);

  return (
    <aside
      aria-label="Document agent"
      className={cn(
        'flex h-full min-h-0 w-full min-w-0 flex-col bg-background',
        className
      )}
      data-slot="agent-chat"
      data-status={chat.status}
    >
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <PlateAiIcon
          aria-hidden
          className="size-4 text-muted-foreground"
          state={
            chat.status === 'submitted'
              ? 'thinking'
              : chat.status === 'streaming'
                ? 'writing'
                : chat.status === 'error'
                  ? 'blocked'
                  : 'idle'
          }
        />
        <h2 className="grow text-sm font-medium">Document agent</h2>
        {canClear && (
          <Button
            aria-label="New chat"
            data-slot="agent-chat-clear"
            onClick={clearChat}
            size="icon-sm"
            title="New chat"
            variant="ghost"
          >
            <SquarePenIcon />
          </Button>
        )}
        {onClose && (
          <Button
            aria-label="Close agent chat"
            onClick={onClose}
            size="icon-sm"
            variant="ghost"
          >
            <XIcon />
          </Button>
        )}
      </header>

      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <AgentChatResizeScrollPin
          active={busy}
          contentRef={messagesRef}
          viewportRef={scrollerViewportRef}
        />
        <MessageScroller className="min-h-0 grow">
          <MessageScrollerViewport
            ref={scrollerViewportRef}
            aria-label="Agent messages"
          >
            <MessageScrollerContent ref={messagesRef} className="gap-4 p-3">
              {chat.messages.length === 0 && (
                <div className="flex grow flex-col items-center justify-center gap-1 px-6 text-center text-sm text-muted-foreground">
                  <p className="font-medium text-foreground">
                    Ask about this document
                  </p>
                  <p>
                    {access === 'edit'
                      ? 'Type @ to point at a block. Edits apply directly to the document.'
                      : 'Type @ to point at a block. Every edit lands as a suggestion you review in the document.'}
                  </p>
                </div>
              )}
              {chat.messages.map((message, index) => (
                <MessageScrollerItem
                  key={message.id}
                  messageId={message.id}
                  scrollAnchor={message.role === 'user'}
                >
                  <AgentMessage
                    markdownEditor={markdownEditor}
                    message={message}
                    onCite={citeInComposer}
                    onJumpToCite={jumpToCite}
                    streaming={
                      chat.status === 'streaming' &&
                      index === chat.messages.length - 1
                    }
                  />
                </MessageScrollerItem>
              ))}
              {chat.status === 'submitted' && (
                <Marker data-slot="agent-chat-thinking">
                  <MarkerIcon>
                    <Loader2Icon className="animate-spin" />
                  </MarkerIcon>
                  <MarkerContent>Thinking...</MarkerContent>
                </Marker>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
      <PromptCiteSelectionPopover
        containerRef={messagesRef}
        onCite={citeInComposer}
      />

      {inkNotice && (
        <div
          className="flex items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground"
          data-slot="agent-chat-ink-notice"
          role="status"
        >
          <p className="min-w-0 grow">{inkNotice}</p>
          <Button
            aria-label="Dismiss ink notice"
            onClick={() => setInkNotice(null)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      )}

      {chat.error && (
        <div
          className="flex items-start gap-2 border-t px-3 py-2 text-sm"
          data-slot="agent-chat-error"
        >
          <p className="min-w-0 grow text-destructive" role="alert">
            {describeError(chat.error)}
          </p>
          <Button
            onClick={() => {
              resetToolAbort();
              void chat.regenerate();
            }}
            size="sm"
            variant="outline"
          >
            Try again
          </Button>
        </div>
      )}

      <form className="border-t p-3" onSubmit={promptQueue.onSubmit}>
        <PromptQueueRail {...promptQueue.railProps} className="mb-2" />
        {(activeSelection || activeCommentId) && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {activeSelection &&
              (activeSelection.firstBlockId ? (
                <Button
                  className="h-6 max-w-full gap-1.5 rounded-md px-2 text-xs text-muted-foreground"
                  data-slot="agent-chat-selection"
                  onClick={() => {
                    const id = activeSelection.firstBlockId;

                    if (!id) return;

                    const mention = formatPromptMention({
                      label: activeSelection.preview,
                      ref: id,
                    });

                    setInput((current) =>
                      parsePromptMessage(current).some(
                        (part) => part.type === 'mention' && part.ref === id
                      )
                        ? current
                        : `${mention} ${current}`
                    );
                  }}
                  size="xs"
                  title="Insert selected block reference"
                  type="button"
                  variant="secondary"
                >
                  <FileTextIcon className="size-3 shrink-0" />
                  <span className="truncate">{activeSelection.preview}</span>
                </Button>
              ) : (
                <span
                  className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md bg-secondary px-2 text-xs text-muted-foreground"
                  data-slot="agent-chat-selection"
                >
                  <FileTextIcon className="size-3 shrink-0" />
                  <span className="truncate">{activeSelection.preview}</span>
                </span>
              ))}
            {activeSelection?.selectedText && (
              <Button
                className="h-6 gap-1.5 rounded-md px-2 text-xs text-muted-foreground"
                data-slot="agent-chat-cite-selection"
                onClick={() => {
                  const selector = createPromptCiteSelector(
                    activeSelection.selectedText,
                    0,
                    activeSelection.selectedText.length
                  );

                  if (!selector) return;
                  citeInComposer({
                    ...(activeSelection.firstBlockId
                      ? { blockId: activeSelection.firstBlockId }
                      : {}),
                    ...selector,
                    label: activeSelection.label,
                    source: 'document',
                    sourceId: activeSelection.firstBlockId ?? 'document',
                  });
                }}
                size="xs"
                title="Cite the selected text"
                type="button"
                variant="secondary"
              >
                <QuoteIcon className="size-3 shrink-0" />
                Cite
              </Button>
            )}
            {activeCommentId && (
              <Button
                className="h-6 max-w-full gap-1.5 rounded-md px-2 text-xs text-muted-foreground"
                data-slot="agent-chat-comment"
                onClick={() => {
                  const ref = `comment:${activeCommentId}`;
                  const mention = formatPromptMention({
                    label: 'Active comment',
                    ref,
                  });

                  setInput((current) =>
                    parsePromptMessage(current).some(
                      (part) => part.type === 'mention' && part.ref === ref
                    )
                      ? current
                      : `${mention} ${current}`
                  );
                }}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.nativeEvent.stopPropagation();
                }}
                size="xs"
                title="Insert active comment thread reference"
                type="button"
                variant="secondary"
              >
                <MessageSquareTextIcon className="size-3 shrink-0" />
                <span className="truncate">Active comment</span>
              </Button>
            )}
          </div>
        )}
        <InputGroup>
          <PromptEditor
            ref={editorRef}
            aria-label="Message the document agent"
            citeContainerRef={messagesRef}
            className="max-h-40 overflow-y-auto p-3 text-sm"
            items={mentionItems}
            placeholder={
              busy
                ? 'Queue a follow-up, or ⌘↵ to steer...'
                : 'Ask the agent to review or edit...'
            }
            value={input}
            onChange={setInput}
            onJumpToCite={jumpToCite}
            onKeyDown={promptQueue.onKeyDown}
          />
          <InputGroupAddon align="block-end">
            <PromptComposerActions
              queue={promptQueue}
              onStop={() => {
                stoppedRef.current = true;
                toolAbortRef.current?.abort();
                clearChatPresence();
                void chat.stop();
              }}
            />
          </InputGroupAddon>
        </InputGroup>
      </form>
    </aside>
  );
}
