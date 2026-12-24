'use client';

import { type FileUIPart, type UIMessage, getToolName, isToolUIPart } from 'ai';
import { CheckIcon, Loader2Icon, TriangleAlertIcon } from 'lucide-react';
import type { Editor } from 'platejs';
import { nodesById, scrollEditorIntoView } from 'platejs';
import { AuthoredPlugin, authoredChange } from 'platejs/authored';
import {
  BaseCommentsPlugin,
  commentsAttachment,
  commentsGetThread,
  commentsSetActive,
} from 'platejs/comments';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import { Message, MessageContent } from '@/registry/components/editor/message';
import {
  PromptCiteEmbed,
  PromptCiteReplyButton,
} from '@/registry/components/editor/prompt-cite';
import {
  parsePromptMessage,
  type PromptCite,
} from '@/registry/components/editor/prompt-message';

import { isInkContextPart, isRecord } from './agent-chat-ink';
import { StreamingMarkdown } from './streaming-markdown';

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

/** A sent prompt, with mentions as chips and inline cites as clickable cards. */
function UserText({
  onJumpToCite,
  text,
}: {
  onJumpToCite?: (cite: PromptCite) => void;
  text: string;
}) {
  return (
    <div className="text-sm leading-5 whitespace-pre-wrap">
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
  const inputKeys = input ? Object.keys(input).sort().slice(0, 12) : [];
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

export function AgentMessage({
  markdownEditor,
  message,
  onCite,
  onJumpToCite,
  streaming = false,
}: {
  markdownEditor: Editor;
  message: UIMessage;
  onCite: (cite: PromptCite) => void;
  onJumpToCite: (cite: PromptCite) => void;
  streaming?: boolean;
}) {
  const editor = useEditor();

  const jumpToReceipt = (receipt: ToolReceipt) => {
    if (receipt.threadId) {
      const comments = editor.plugin(BaseCommentsPlugin);

      if (comments.installed && commentsGetThread(editor, receipt.threadId)) {
        commentsSetActive(editor, [receipt.threadId]);
        const attachment = commentsAttachment(editor, receipt.threadId);

        if (attachment?.type === 'range' && attachment.status === 'attached') {
          scrollEditorIntoView(editor, attachment.range, {
            scrollMode: 'if-needed',
          });

          return;
        }
        if (attachment?.type === 'change' && attachment.ranges[0]) {
          scrollEditorIntoView(editor, attachment.ranges[0], {
            scrollMode: 'if-needed',
          });

          return;
        }
      }
    }

    if (receipt.changeId) {
      const authored = editor.plugin(AuthoredPlugin);

      if (authored.installed) {
        const range = authoredChange(editor, receipt.changeId)?.ranges[0];

        if (range) {
          scrollEditorIntoView(editor, range, { scrollMode: 'if-needed' });

          return;
        }
      }
    }

    const firstBlockId = receipt.affectedBlockIds?.[0];

    if (firstBlockId) {
      const target = nodesById(editor, firstBlockId);

      if (target) {
        scrollEditorIntoView(editor, target.path, { scrollMode: 'if-needed' });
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
                    // eslint-disable-next-line @next/next/no-img-element -- Ink PNG previews are inline data URLs.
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
              <UserText onJumpToCite={onJumpToCite} text={text} />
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
                className="group/cite-source sm:pe-7 pointer-coarse:pe-0"
                data-cite-kind="assistant"
                data-cite-source={message.id}
                variant="ghost"
              >
                <BubbleContent>
                  <StreamingMarkdown
                    dataSlot="agent-markdown"
                    editor={markdownEditor}
                    markdown={part.text}
                    streaming={streaming}
                    streamingDot="primary"
                    tailSlot="agent-markdown-tail"
                  />
                </BubbleContent>
                {!streaming && (
                  <PromptCiteReplyButton
                    className="max-sm:self-start sm:absolute sm:top-0 sm:right-0 pointer-coarse:static pointer-coarse:self-start"
                    data-slot="agent-chat-cite-reply"
                    mobileLabel="Cite"
                    onCite={onCite}
                    sourceId={message.id}
                    text={part.text}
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
