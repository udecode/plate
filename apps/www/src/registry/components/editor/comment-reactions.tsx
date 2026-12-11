'use client';

import { cn } from 'cn';
import * as React from 'react';

export const DEFAULT_COMMENT_REACTIONS = [
  '👍',
  '❤️',
  '👀',
  '🎉',
  '😂',
  '🚀',
] as const;

export type CommentReactionItem = Readonly<{
  count: number;
  emoji: string;
  mine: boolean;
  title?: string;
}>;

export function CommentReactionPickerOptions({
  className,
  disabled,
  emojis = DEFAULT_COMMENT_REACTIONS,
  inkPassthrough,
  isSelected,
  itemClassName,
  onSelect,
}: {
  onSelect: (emoji: string) => void;
  className?: string;
  disabled?: boolean;
  emojis?: readonly string[];
  inkPassthrough?: boolean;
  isSelected?: (emoji: string) => boolean;
  itemClassName?: string;
}) {
  return (
    <div
      className={cn('flex items-center gap-0.5', className)}
      data-slot="comment-reaction-options"
      role="group"
    >
      {emojis.map((emoji) => {
        const selected = isSelected?.(emoji);

        return (
          <button
            aria-label={`React with ${emoji}`}
            aria-pressed={selected}
            className={cn(
              'inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-sm leading-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
              selected && 'bg-accent',
              itemClassName
            )}
            data-ink-passthrough={inkPassthrough ? '' : undefined}
            disabled={disabled}
            key={emoji}
            onClick={() => onSelect(emoji)}
            type="button"
          >
            {emoji}
          </button>
        );
      })}
    </div>
  );
}

export function CommentReactionPills({
  activeClassName,
  className,
  dataSlot = 'comment-reactions',
  disabled,
  getAriaLabel,
  inactiveClassName,
  inkPassthrough,
  onToggle,
  pillClassName,
  reactions,
}: {
  onToggle: (emoji: string) => void;
  reactions: readonly CommentReactionItem[];
  activeClassName?: string;
  className?: string;
  dataSlot?: string;
  disabled?: boolean;
  getAriaLabel?: (reaction: CommentReactionItem) => string;
  inactiveClassName?: string;
  inkPassthrough?: boolean;
  pillClassName?: string;
}) {
  if (reactions.length === 0) return null;

  return (
    <div
      className={cn('flex flex-wrap items-center gap-1', className)}
      data-slot={dataSlot}
    >
      {reactions.map((reaction) => (
        <button
          aria-label={
            getAriaLabel
              ? getAriaLabel(reaction)
              : `Toggle ${reaction.emoji} reaction (${reaction.count})`
          }
          aria-pressed={reaction.mine}
          className={cn(
            'inline-flex cursor-pointer items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs leading-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
            reaction.mine
              ? (activeClassName ??
                  'border-amber-500/40 bg-amber-500/10 text-foreground dark:border-amber-400/40 dark:bg-amber-400/15')
              : (inactiveClassName ??
                  'border-border bg-muted/40 text-muted-foreground'),
            pillClassName
          )}
          data-ink-passthrough={inkPassthrough ? '' : undefined}
          disabled={disabled}
          key={reaction.emoji}
          onClick={() => onToggle(reaction.emoji)}
          title={reaction.title}
          type="button"
        >
          <span>{reaction.emoji}</span>
          <span className="tabular-nums">{reaction.count}</span>
        </button>
      ))}
    </div>
  );
}
