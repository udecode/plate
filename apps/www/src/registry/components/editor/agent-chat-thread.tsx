'use client';

import { cn } from 'cn';
import { RotateCcwIcon } from 'lucide-react';
import * as React from 'react';

import { useChatResizeScrollPin } from '@/registry/components/editor/chat-cite-reader';
import {
  PlateAiIcon,
  type PlateAiIconState,
} from '@/registry/components/editor/plate-ai-icon';
import { PromptMessageContent } from '@/registry/components/editor/prompt-token-chip';

export function AgentChatMessageList({
  centered = false,
  children,
  className,
  contentClassName,
  insetAdjustment,
  ref,
  streaming = false,
}: {
  centered?: boolean;
  children: React.ReactNode;
  className?: string;
  contentClassName?: string;
  insetAdjustment?: number;
  ref?: React.Ref<HTMLDivElement>;
  streaming?: boolean;
}) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);

  const setContainerRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref]
  );

  useChatResizeScrollPin({
    active: streaming,
    containerRef,
    contentRef,
    insetAdjustment,
    reversed: true,
  });

  return (
    <div
      ref={setContainerRef}
      className={cn(
        'flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain px-3 py-3.5 sm:px-4',
        className
      )}
      data-slot="agent-workspace-messages"
    >
      <div
        ref={contentRef}
        className={cn(
          'mb-auto flex w-full flex-col gap-3.5',
          centered && 'mx-auto max-w-3xl',
          contentClassName
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function AgentChatMessageRow({
  actions,
  beforeBody,
  body,
  footer,
  iconState,
  kind,
  state,
  text,
}: {
  actions?: React.ReactNode;
  beforeBody?: React.ReactNode;
  body?: React.ReactNode;
  footer?: React.ReactNode;
  iconState?: PlateAiIconState;
  kind: 'agent' | 'event' | 'user';
  state?: string;
  text?: string;
}) {
  if (kind === 'event') {
    return (
      <div
        className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground"
        data-role="event"
        data-slot="agent-workspace-message"
        data-state={state}
        role="note"
      >
        <RotateCcwIcon className="size-3 shrink-0" />
        {body ?? text}
      </div>
    );
  }

  if (kind === 'user') {
    const bubble = body ?? (text ? <PromptMessageContent text={text} /> : null);

    return (
      <div
        className="flex max-w-[88%] min-w-0 flex-col items-end gap-1.5 self-end"
        data-role="user"
        data-slot="agent-workspace-message"
        data-state={state}
      >
        {beforeBody}
        {bubble ? (
          <div className="max-w-full rounded-2xl rounded-ee-sm bg-secondary px-3.5 py-2 text-sm leading-6 text-secondary-foreground">
            {bubble}
          </div>
        ) : null}
        {footer}
      </div>
    );
  }

  return (
    <div
      className="group/cite-source flex gap-2.5"
      data-role="agent"
      data-slot="agent-workspace-message"
      data-state={state}
    >
      <div className="flex size-6 shrink-0 items-center justify-center text-foreground">
        <PlateAiIcon className="size-5" state={iconState} />
      </div>
      <div
        className={cn(
          'relative min-w-0 flex-1 pt-0.5 text-sm leading-6',
          actions && 'pe-7'
        )}
      >
        {body ?? text}
        {actions}
        {footer}
      </div>
    </div>
  );
}

export function AgentChatComposerCard({
  children,
  className,
  footerLeft,
  footerRight,
  ref,
  top,
}: {
  children: React.ReactNode;
  className?: string;
  footerLeft?: React.ReactNode;
  footerRight?: React.ReactNode;
  ref?: React.Ref<HTMLDivElement>;
  top?: React.ReactNode;
}) {
  return (
    <div
      ref={ref}
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-xl border bg-background p-2.5 shadow-xs transition-shadow focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20',
        className
      )}
      data-slot="agent-prompt-composer"
    >
      {top}
      {children}
      <div
        className="flex min-w-0 items-center gap-0.5 sm:gap-1"
        data-slot="agent-composer-footer"
      >
        <div className="flex min-w-0 flex-1 items-center gap-0.5 sm:gap-1">
          {footerLeft}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          {footerRight}
        </div>
      </div>
    </div>
  );
}
