'use client';

import { classifyPromptChipKind } from 'platejs/ai/prompt';
import * as React from 'react';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type ChatMessage as ComposerMessage,
  keyedParts,
} from '@/registry/examples/values/agent-composer-presets';

export const USER_BUBBLE_CLASS =
  'max-w-[85%] self-end rounded-2xl rounded-ee-sm border bg-background px-3.5 py-1.5 text-sm leading-6 shadow-xs';

export const AgentAvatar = () => (
  <div className="flex size-6 shrink-0 items-center justify-center text-foreground">
    <PlateAiIcon className="size-5" />
  </div>
);

export function MessageChip({
  chipRef,
  label,
}: {
  chipRef: string;
  label: string;
}) {
  const kind = classifyPromptChipKind(chipRef);

  return (
    <span className="inline-block rounded-md border border-border/80 bg-muted/60 px-1.5 py-0.5 align-baseline text-[13px] leading-5 font-medium text-foreground shadow-2xs">
      {kind === 'skill' ? '$' : kind === 'ref' ? '#' : '@'}
      {label}
    </span>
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
      {keyedParts(message.text).map(({ key, part }) =>
        part.type === 'mention' ? (
          <MessageChip chipRef={part.ref} key={key} label={part.label} />
        ) : part.type === 'cite' ? (
          <React.Fragment key={key}>
            {part.cite.comment ?? part.cite.text}
          </React.Fragment>
        ) : (
          <React.Fragment key={key}>
            {part.text.replace(/\*\*|`/g, '')}
          </React.Fragment>
        )
      )}
      {message.attachments ? (
        <span className="ms-1.5 text-xs text-muted-foreground">
          +{message.attachments} attached
        </span>
      ) : null}
    </div>
  );
}
