'use client';

import { cn } from 'cn';
import { CheckIcon, ChevronRightIcon, XIcon } from 'lucide-react';
import { InkPlugin } from 'platejs/ink/react';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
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

export function SteerTurn({ turn }: { turn: InkSteerTurn }) {
  const [open, setOpen] = React.useState(false);
  const { outcome } = turn;
  const scopeLabel = turn.targets
    .map((target) => target.label.split(' · ').at(-1) ?? target.label)
    .join(' + ');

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
        <MessageContent className="gap-1.5">
          {outcome.editedBlockIds.length > 0 && (
            <Marker data-slot="ink-steer-trace">
              <MarkerIcon>
                <CheckIcon className="text-emerald-600 dark:text-emerald-400" />
              </MarkerIcon>
              <MarkerContent className="flex flex-col items-start gap-1">
                <button
                  aria-expanded={open}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                  type="button"
                  onClick={() => setOpen(!open)}
                >
                  Scoped to{' '}
                  {scopeLabel || `${outcome.editedBlockIds.length} blocks`} (
                  {outcome.editedBlockIds.length}{' '}
                  {outcome.editedBlockIds.length === 1 ? 'block' : 'blocks'}) ·{' '}
                  {outcome.untouchedSections}{' '}
                  {outcome.untouchedSections === 1 ? 'section' : 'sections'}{' '}
                  untouched
                  <ChevronRightIcon
                    className={cn(
                      'size-3 transition-transform',
                      open && 'rotate-90'
                    )}
                  />
                </button>
                {open && (
                  <span className="font-mono text-xs text-muted-foreground">
                    {outcome.editedBlockIds.join(' · ')}
                  </span>
                )}
              </MarkerContent>
            </Marker>
          )}
          <Bubble variant="ghost">
            <BubbleContent className="text-sm leading-relaxed">
              {outcome.summary}
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    </>
  );
}

export function ReviewDock({
  scoped,
  untouched,
}: {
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
          }}
        >
          <CheckIcon className="size-3.5" />
          Accept all
        </Button>
      </div>
    </div>
  );
}
