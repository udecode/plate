'use client';

import type { PromptChipKind } from 'platejs/agent/prompt';
import * as React from 'react';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  PromptMessageContent,
  PromptTokenChip,
} from '@/registry/components/editor/prompt-token-chip';
import type { ChatMessage as ComposerMessage } from '@/registry/examples/values/agent-composer-presets';

export const USER_BUBBLE_CLASS =
  'max-w-[85%] self-end rounded-2xl rounded-ee-sm border bg-background px-3.5 py-1.5 text-sm leading-6 shadow-xs';

export const AgentAvatar = () => (
  <div className="flex size-6 shrink-0 items-center justify-center text-foreground">
    <PlateAiIcon className="size-5" />
  </div>
);

export function MessageChip({
  chipRef,
  kind,
  label,
}: {
  chipRef: string;
  kind?: PromptChipKind;
  label: string;
}) {
  return (
    <PromptTokenChip
      chipRef={chipRef}
      className="mx-0 leading-5"
      kind={kind}
      label={label}
      variant="composer"
    />
  );
}

export function ComposerMessageView({ message }: { message: ComposerMessage }) {
  if (message.role === 'assistant') {
    return (
      <div className="flex gap-2.5">
        <AgentAvatar />
        <div className="min-w-0 flex-1 rounded-xl border bg-background p-3 shadow-xs">
          <div className="text-sm font-semibold">{message.title}</div>
          <ul className="mt-2 flex flex-col gap-1.5">
            {message.points.map((point) => (
              <li className="flex gap-2.5 text-sm leading-5" key={point}>
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
                <span>{point}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className={USER_BUBBLE_CLASS}>
      {message.steer ? (
        <span className="me-1.5 text-xs font-medium text-primary">Steer</span>
      ) : null}
      <PromptMessageContent
        inline
        mentionClassName="mx-0 leading-5"
        mentionVariant="composer"
        renderText={(text) => text.replace(/\*\*|`/g, '')}
        showMetadata={false}
        text={message.text}
      />
      {message.attachments ? (
        <span className="ms-1.5 text-xs text-muted-foreground">
          +{message.attachments} attached
        </span>
      ) : null}
    </div>
  );
}
