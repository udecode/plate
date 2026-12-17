'use client';

import { cn } from 'cn';
import { CheckIcon, ChevronRightIcon, Undo2Icon, XIcon } from 'lucide-react';
import { InkPlugin } from 'platejs/ink/react';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import { Message, MessageContent } from '@/registry/components/editor/message';

import {
  acceptAllSteerChanges,
  countPendingSteer,
  type InkSteerTarget,
  type InkSteerTurn,
  rejectAllSteerChanges,
} from './ink-steer-chat-engine';

function GestureIcon({ gesture }: { gesture: InkSteerTarget['gesture'] }) {
  if (gesture === 'circle') {
    return (
      <svg
        aria-hidden
        className="size-3 shrink-0 text-red-600 dark:text-red-400"
        fill="none"
        viewBox="0 0 12 12"
      >
        <rect
          height="7.5"
          rx="3"
          stroke="currentColor"
          strokeWidth="1.4"
          width="9.5"
          x="1.25"
          y="2.25"
        />
      </svg>
    );
  }
  if (gesture === 'scratch') {
    return (
      <svg
        aria-hidden
        className="size-3 shrink-0 text-red-600 dark:text-red-400"
        fill="none"
        viewBox="0 0 12 12"
      >
        <path
          d="M1.5 6h9"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="1.5"
        />
      </svg>
    );
  }

  return (
    <span
      aria-hidden
      className="size-1.5 shrink-0 rounded-full bg-red-600 dark:bg-red-400"
    />
  );
}

function InkPreviewThumb({ preview }: { preview: InkSteerTurn['preview'] }) {
  if (!preview) return null;

  return (
    <svg
      aria-hidden
      className="h-12 w-auto max-w-44 rounded-md border bg-background p-1 dark:border-white/10 dark:bg-white/5 dark:[&_path]:stroke-red-400"
      data-slot="ink-steer-preview"
      viewBox={preview.viewBox}
    >
      {preview.paths.map((path) => (
        <path
          key={path.id}
          d={path.d}
          fill="none"
          stroke={path.color}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.75}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

export function TargetChip({
  onClear,
  target,
}: {
  onClear?: () => void;
  target: InkSteerTarget;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-border bg-background ps-1.5 text-[11px] font-medium whitespace-nowrap text-foreground shadow-2xs dark:bg-muted/40',
        onClear ? 'pe-0.5' : 'pe-2'
      )}
      data-gesture={target.gesture}
      data-slot="ink-steer-target"
    >
      <GestureIcon gesture={target.gesture} />
      {target.label}
      {onClear && (
        <button
          aria-label={`Clear ${target.label}`}
          className="extend-touch-target grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          type="button"
          onClick={onClear}
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

const formatDuration = (durationMs: number) => {
  const seconds = Math.max(0.1, durationMs / 1000);

  return seconds >= 10 ? `${Math.round(seconds)}s` : `${seconds.toFixed(1)}s`;
};

const RESOLUTION_LABELS: Readonly<
  Record<NonNullable<InkSteerTurn['resolution']>, string>
> = {
  accepted: 'Accepted',
  rejected: 'Rejected',
  undone: 'Undone',
};

export function SteerTurn({
  canUndo,
  onUndo,
  turn,
}: {
  canUndo: boolean;
  onUndo: () => void;
  turn: InkSteerTurn;
}) {
  const [open, setOpen] = React.useState(false);
  const { outcome, resolution } = turn;
  const editedCount = outcome.editedBlockIds.length;
  const undone = resolution === 'undone';

  return (
    <>
      <Message align="end">
        <MessageContent className="items-end">
          <Bubble align="end" variant="secondary">
            <BubbleContent className="flex flex-col items-end gap-1.5">
              <InkPreviewThumb preview={turn.preview} />
              {turn.targets.length > 0 && (
                <div className="flex flex-wrap justify-end gap-1">
                  {turn.targets.map((target) => (
                    <TargetChip key={target.label} target={target} />
                  ))}
                </div>
              )}
              <span className="text-sm">
                {turn.note || 'Steer marked sections'}
              </span>
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
      <Message>
        <MessageContent className="w-full gap-1.5">
          {editedCount > 0 ? (
            <div
              className={cn(
                'rounded-xl border bg-card px-3 py-2.5 shadow-2xs transition-opacity duration-150',
                undone && 'opacity-70'
              )}
              data-slot="ink-steer-receipt"
              data-state={resolution ?? 'pending'}
            >
              <p
                className={cn(
                  'text-sm leading-snug text-foreground',
                  undone && 'line-through decoration-muted-foreground/60'
                )}
              >
                {outcome.summary}
              </p>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                <button
                  aria-expanded={open}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground tabular-nums hover:text-foreground"
                  data-slot="ink-steer-trace"
                  type="button"
                  onClick={() => setOpen(!open)}
                >
                  {undone ? (
                    <Undo2Icon className="size-3 shrink-0 text-muted-foreground" />
                  ) : (
                    <CheckIcon className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  )}
                  <span>
                    {editedCount} {editedCount === 1 ? 'block' : 'blocks'} ·{' '}
                    {formatDuration(turn.durationMs)} ·{' '}
                    {outcome.untouchedSections} untouched
                  </span>
                  <ChevronRightIcon
                    className={cn(
                      'size-3 transition-transform duration-150',
                      open && 'rotate-90'
                    )}
                  />
                </button>
                {resolution ? (
                  <span
                    className={cn(
                      'inline-flex h-6 items-center rounded-full border px-2 text-[11px] font-medium',
                      resolution === 'accepted'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-border bg-muted/60 text-muted-foreground'
                    )}
                    data-slot="ink-steer-turn-status"
                  >
                    {RESOLUTION_LABELS[resolution]}
                  </span>
                ) : (
                  <Button
                    className="h-6 gap-1 rounded-full px-2.5 text-[11px] transition-[color,background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
                    data-slot="ink-steer-turn-undo"
                    disabled={!canUndo}
                    size="xs"
                    title={
                      canUndo ? 'Undo this turn' : 'Undo newer turns first'
                    }
                    type="button"
                    variant="outline"
                    onClick={onUndo}
                  >
                    <Undo2Icon className="size-3" />
                    Undo
                  </Button>
                )}
              </div>
              {open && (
                <p className="mt-1.5 font-mono text-[11px] text-muted-foreground">
                  {outcome.editedBlockIds.join(' · ')}
                </p>
              )}
            </div>
          ) : (
            <Bubble variant="ghost">
              <BubbleContent className="text-sm leading-relaxed">
                {outcome.summary}
              </BubbleContent>
            </Bubble>
          )}
        </MessageContent>
      </Message>
    </>
  );
}

export function ReviewDock({
  onDecide,
  scoped,
  untouched,
}: {
  onDecide?: (action: 'accepted' | 'rejected') => void;
  scoped: number;
  untouched: number;
}) {
  const editor = useEditor();
  const pending = useEditorSelector((current) => countPendingSteer(current));

  if (pending === 0) return null;

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/40 px-3 py-2 sm:px-4"
      data-slot="ink-steer-review"
    >
      <span className="text-xs text-muted-foreground tabular-nums">
        <span className="font-medium text-foreground">
          {scoped} scoped {scoped === 1 ? 'edit' : 'edits'}
        </span>{' '}
        · {untouched} {untouched === 1 ? 'section' : 'sections'} untouched
      </span>
      <div className="flex items-center gap-1">
        <Button
          className="h-7 rounded-full px-3 text-xs"
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => {
            rejectAllSteerChanges(editor);
            editor.plugin(InkPlugin).api.setDigitizedMode('dim');
            onDecide?.('rejected');
          }}
        >
          Reject all
        </Button>
        <Button
          className="h-7 gap-1 rounded-full px-3 text-xs"
          data-slot="ink-steer-accept-all"
          size="sm"
          type="button"
          onClick={() => {
            acceptAllSteerChanges(editor);
            editor.plugin(InkPlugin).api.setDigitizedMode('hide');
            onDecide?.('accepted');
          }}
        >
          <CheckIcon className="size-3.5" />
          Accept all
        </Button>
      </div>
    </div>
  );
}
