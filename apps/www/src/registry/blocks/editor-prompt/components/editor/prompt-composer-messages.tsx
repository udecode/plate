'use client';

import { cn } from 'cn';
import {
  parsePromptMessage,
  promptChipPrefix,
  promptCiteLabel,
} from 'platejs/agent/prompt';
import * as React from 'react';

import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  PromptAttachmentChipIcon,
  PromptMessageContent,
} from '@/registry/components/editor/prompt-token-chip';

import type {
  PromptChatMessage,
  PromptSuggestion,
} from './prompt-composer-defaults';

export const SAMPLE_REPLY_CAPTION =
  'Sample reply · Wire onSubmitPrompt to connect your model endpoint.';

/** Builds the default demo reply summarizing mentions, cites, and attachments. */
export function buildSimulatedPromptReply(
  message: string,
  files: readonly File[]
): string {
  const parsedParts = parsePromptMessage(message);
  const mentions = parsedParts.filter((segment) => segment.type === 'mention');
  const cites = parsedParts.filter((segment) => segment.type === 'cite');
  const summaryParts: string[] = [];

  if (mentions.length > 0) {
    summaryParts.push(
      `Context: ${mentions.map((m) => `${promptChipPrefix(m.kind)}${m.label}`).join(', ')}`
    );
  }
  if (cites.length > 0) {
    summaryParts.push(
      `Quoted: ${cites.map((c) => `"${promptCiteLabel(c.cite)}"`).join(', ')}`
    );
  }
  if (files.length > 0) {
    summaryParts.push(
      `Attachments: ${files.map((file) => file.name).join(', ')}`
    );
  }

  const details =
    summaryParts.length > 0 ? ` (${summaryParts.join(' · ')})` : '';

  return `Prompt received${details}. Wire onSubmitPrompt to connect your model endpoint.`;
}

/** Matches preloaded draft or suggestion chips to sample replies; falls back to the stub for free-form prompts. */
export function resolveSimulatedPromptReply({
  files,
  initialSampleReply,
  initialValue,
  message,
  suggestions,
}: {
  files: readonly File[];
  initialSampleReply?: string;
  initialValue: string;
  message: string;
  suggestions: readonly PromptSuggestion[];
}): { caption?: string; text: string } {
  const normalized = message.trim();

  if (initialSampleReply && normalized === initialValue.trim()) {
    return { caption: SAMPLE_REPLY_CAPTION, text: initialSampleReply };
  }

  const matchedSuggestion = suggestions.find(
    (suggestion) =>
      suggestion.sampleReply && suggestion.prompt.trim() === normalized
  );
  if (matchedSuggestion?.sampleReply) {
    return {
      caption: SAMPLE_REPLY_CAPTION,
      text: matchedSuggestion.sampleReply,
    };
  }

  return { text: buildSimulatedPromptReply(message, files) };
}

/** Transcript message list rendered above `PromptComposer`'s input form. */
export function PromptMessageList({
  canScrollUp,
  listRef,
  messages,
  scrollRef,
  status,
}: {
  canScrollUp: boolean;
  listRef: React.RefObject<HTMLOListElement | null>;
  messages: readonly PromptChatMessage[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  status: 'ready' | 'streaming';
}) {
  return (
    <div
      ref={scrollRef}
      className={cn(
        'min-h-0 flex-1 overflow-y-auto overscroll-contain',
        canScrollUp &&
          '[mask-image:linear-gradient(to_bottom,transparent,black_1.75rem)]'
      )}
    >
      <ol
        ref={listRef}
        aria-live="polite"
        className="flex min-h-full flex-col justify-end gap-3 pt-3 pb-1 text-sm"
        data-slot="prompt-messages"
      >
        {messages.map((message) =>
          message.role === 'assistant' ? (
            <li key={message.id} className="flex items-start gap-2.5">
              <div className="flex size-7 shrink-0 items-center justify-center text-foreground">
                <PlateAiIcon
                  blink={message === messages.at(-1)}
                  className="size-5"
                  still={message !== messages.at(-1)}
                />
              </div>
              <div className="min-w-0 flex-1 rounded-xl border bg-card px-3.5 py-2.5 leading-6 text-card-foreground shadow-2xs">
                <p className="whitespace-pre-wrap">{message.text}</p>
                {message.caption ? (
                  <p className="mt-2 border-t pt-1.5 text-xs leading-4 text-muted-foreground">
                    {message.caption}
                  </p>
                ) : null}
              </div>
            </li>
          ) : (
            <li
              key={message.id}
              className="flex w-full min-w-0 flex-col items-end gap-1.5"
            >
              <div className="max-w-[85%] min-w-0 rounded-xl rounded-ee-sm bg-muted px-3.5 py-2 leading-6 wrap-break-word whitespace-pre-wrap text-foreground">
                <PromptMessageContent
                  inline
                  mentionClassName="mx-0 rounded-md border border-border/70 bg-background/90 px-1.5 py-0.5 text-xs shadow-none"
                  mentionVariant="composer"
                  showMetadata={false}
                  text={message.text}
                />
              </div>
              {message.attachments && message.attachments.length > 0 ? (
                <div className="flex flex-wrap justify-end gap-1.5">
                  {message.attachments.map((filename, index) => (
                    <span
                      // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Sent message attachments are immutable.
                      key={`${filename}-${index}`}
                      className="inline-flex max-w-48 items-center gap-1 rounded-md border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                    >
                      <PromptAttachmentChipIcon
                        attachment={{ name: filename }}
                      />
                      <MiddleTruncate>{filename}</MiddleTruncate>
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          )
        )}
        {status === 'streaming' ? (
          <li className="flex items-center gap-2.5 text-xs text-muted-foreground">
            <div className="flex size-7 shrink-0 items-center justify-center text-foreground">
              <PlateAiIcon className="size-5" state="thinking" />
            </div>
            <span>Working... Send another prompt to queue or steer.</span>
          </li>
        ) : null}
      </ol>
    </div>
  );
}

/** One-click starter prompt chips displayed above the composer form. */
export function PromptSuggestionsStrip({
  suggestions,
  onPick,
}: {
  suggestions: readonly PromptSuggestion[];
  onPick: (prompt: string) => void;
}) {
  if (suggestions.length === 0) return null;

  return (
    <div
      className={cn(
        'mb-2 no-scrollbar flex flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible',
        suggestions.length > 3 &&
          'max-sm:pe-4 max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)]'
      )}
      data-slot="prompt-suggestions"
    >
      {suggestions.map((suggestion) => (
        <button
          key={suggestion.label}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg border bg-background px-2.5 text-xs font-medium whitespace-nowrap text-foreground shadow-2xs transition-colors hover:bg-muted motion-reduce:transition-none pointer-coarse:h-9 pointer-coarse:px-3"
          type="button"
          onClick={() => onPick(suggestion.prompt)}
        >
          {suggestion.label}
        </button>
      ))}
    </div>
  );
}

/** Compact shortcut keycap badge for the composer footer hint. */
export function PromptComposerKbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm border bg-muted px-1 font-sans text-[10px] leading-none font-medium text-muted-foreground">
      {children}
    </kbd>
  );
}
