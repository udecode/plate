'use client';

import { cn } from 'cn';
import {
  Copy,
  EyeIcon,
  EyeOffIcon,
  KeyboardIcon,
  LockIcon,
  PenLine,
  Play,
  RotateCcw,
  TriangleAlert,
  X,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  type AuthorshipBreakdown,
  type AuthorshipOrigin,
  type ChainVerificationResult,
  formatReplayClock,
  formatShortHash,
  type ReplayAuthor,
  type ReplayEvent,
} from './writing-replay-engine';
import type {
  WritingReplayFilter,
  WritingReplayMode,
} from './writing-replay-plugin';

export const ORIGIN_META: Readonly<
  Record<
    AuthorshipOrigin,
    Readonly<{
      badgeClassName: string;
      barClassName: string;
      dotClassName: string;
      label: string;
      shortLabel: string;
    }>
  >
> = {
  ai: {
    badgeClassName:
      'border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300',
    barClassName: 'bg-violet-500 dark:bg-violet-400',
    dotClassName: 'bg-violet-500',
    label: 'AI Generated',
    shortLabel: 'AI',
  },
  pasted: {
    badgeClassName:
      'border-amber-500/40 bg-amber-500/14 text-amber-800 dark:text-amber-300',
    barClassName: 'bg-amber-500 dark:bg-amber-400',
    dotClassName: 'bg-amber-500',
    label: 'Pasted Burst',
    shortLabel: 'Pasted',
  },
  typed: {
    badgeClassName:
      'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    barClassName: 'bg-emerald-500 dark:bg-emerald-400',
    dotClassName: 'bg-emerald-500',
    label: 'Human Typed',
    shortLabel: 'Typed',
  },
};

function OriginIcon({
  className,
  origin,
}: {
  readonly className?: string;
  readonly origin: AuthorshipOrigin;
}) {
  if (origin === 'pasted') {
    return <Copy className={className} />;
  }
  if (origin === 'ai') {
    return <PlateAiIcon className={className} />;
  }

  return <KeyboardIcon className={className} />;
}

export function WritingReplayHeader({
  eventCount,
  isModified,
  mode,
  onReset,
  onSwitchMode,
  onToggleReceipt,
  receiptOpen,
  verification,
}: {
  readonly eventCount: number;
  readonly isModified: boolean;
  readonly mode: WritingReplayMode;
  readonly onReset: () => void;
  readonly onSwitchMode: (mode: WritingReplayMode) => void;
  readonly onToggleReceipt: () => void;
  readonly receiptOpen: boolean;
  readonly verification: ChainVerificationResult;
}) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 py-1.5 backdrop-blur-xs">
      <div
        aria-label="Replay workspace mode"
        className="inline-flex items-center rounded-lg border bg-muted/50 p-0.5"
        role="tablist"
      >
        <button
          aria-selected={mode === 'replay'}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
            mode === 'replay'
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
          data-slot="writing-replay-mode-replay"
          onClick={() => onSwitchMode('replay')}
          role="tab"
          type="button"
        >
          <Play className="size-3" />
          Replay
        </button>
        <button
          aria-selected={mode === 'compose'}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
            mode === 'compose'
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
          data-slot="writing-replay-mode-compose"
          onClick={() => onSwitchMode('compose')}
          role="tab"
          type="button"
        >
          <PenLine className="size-3" />
          Write live
        </button>
      </div>

      <div className="flex items-center gap-1.5">
        <button
          aria-expanded={receiptOpen}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
            verification.status === 'verified'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/16 dark:text-emerald-300'
              : 'border-destructive/50 bg-destructive/12 text-destructive hover:bg-destructive/18'
          )}
          data-slot="writing-replay-receipt-trigger"
          data-state={verification.status}
          onClick={onToggleReceipt}
          type="button"
        >
          {verification.status === 'verified' ? (
            <LockIcon className="size-3.5 shrink-0" />
          ) : (
            <TriangleAlert className="size-3.5 shrink-0" />
          )}
          <span>
            {verification.status === 'verified'
              ? `Signed · ${verification.checkedCount}/${eventCount}`
              : `Tampered · #${verification.brokenAtIndex + 1}`}
          </span>
        </button>

        {isModified && (
          <Button
            aria-label="Reset demo timeline"
            className="size-7"
            onClick={onReset}
            size="icon"
            variant="ghost"
          >
            <RotateCcw className="size-3.5" />
          </Button>
        )}
      </div>
    </header>
  );
}

export function WritingReplayReceiptPanel({
  isTampered,
  onClose,
  onToggleTamper,
  signingKeyId,
  verification,
}: {
  readonly isTampered: boolean;
  readonly onClose: () => void;
  readonly onToggleTamper: () => void;
  readonly signingKeyId: string;
  readonly verification: ChainVerificationResult;
}) {
  return (
    <section
      aria-label="Signed authorship receipt"
      className="shrink-0 border-b bg-muted/35 px-3 py-2.5 text-xs"
      data-slot="writing-replay-receipt-panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            {verification.status === 'verified' ? (
              <LockIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <TriangleAlert className="size-3.5 text-destructive" />
            )}
            <span>
              {verification.status === 'verified'
                ? 'Authorship chain verified (HMAC-SHA256)'
                : `Tamper detected at frame #${verification.brokenAtIndex + 1} (${verification.reason})`}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs text-muted-foreground">
            <span>key: {signingKeyId}</span>
            <span>
              root:{' '}
              {verification.status === 'verified'
                ? formatShortHash(verification.rootHash)
                : formatShortHash(verification.foundHash)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            data-slot="writing-replay-tamper-toggle"
            onClick={onToggleTamper}
            size="sm"
            variant={isTampered ? 'default' : 'outline'}
          >
            {isTampered ? 'Restore signed chain' : 'Simulate tamper'}
          </Button>
          <Button
            aria-label="Close receipt"
            className="size-7"
            onClick={onClose}
            size="icon"
            variant="ghost"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
    </section>
  );
}

export function WritingReplayBreakdownBar({
  breakdown,
  filter,
  highlightEnabled,
  onToggleFilter,
  onToggleHighlight,
}: {
  readonly breakdown: AuthorshipBreakdown;
  readonly filter: WritingReplayFilter;
  readonly highlightEnabled: boolean;
  readonly onToggleFilter: (origin: AuthorshipOrigin) => void;
  readonly onToggleHighlight: () => void;
}) {
  return (
    <section
      aria-label="Authorship breakdown"
      className="shrink-0 space-y-1.5 border-b bg-card/60 px-3 py-1.5"
      data-slot="writing-replay-breakdown"
    >
      <div
        aria-hidden="true"
        className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="bg-emerald-500 transition-[width] duration-200 dark:bg-emerald-400"
          style={{ width: `${breakdown.typedPercent}%` }}
        />
        <div
          className="bg-amber-500 transition-[width] duration-200 dark:bg-amber-400"
          style={{ width: `${breakdown.pastedPercent}%` }}
        />
        <div
          className="bg-violet-500 transition-[width] duration-200 dark:bg-violet-400"
          style={{ width: `${breakdown.aiPercent}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['typed', breakdown.typedPercent],
              ['pasted', breakdown.pastedPercent],
              ['ai', breakdown.aiPercent],
            ] as const
          ).map(([origin, percent]) => {
            const meta = ORIGIN_META[origin];
            const selected = filter === origin;

            return (
              <button
                aria-pressed={selected}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums transition-colors',
                  selected
                    ? meta.badgeClassName
                    : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
                )}
                data-origin={origin}
                data-slot="writing-replay-filter-chip"
                key={origin}
                onClick={() => onToggleFilter(origin)}
                type="button"
              >
                <span
                  aria-hidden="true"
                  className={cn('size-2 rounded-full', meta.dotClassName)}
                />
                <span>{meta.shortLabel}</span>
                <span className="font-semibold text-foreground">
                  {percent}%
                </span>
              </button>
            );
          })}
        </div>

        <button
          aria-label={
            highlightEnabled
              ? 'Hide authorship highlights'
              : 'Show authorship highlights'
          }
          aria-pressed={highlightEnabled}
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors',
            highlightEnabled
              ? 'border-border bg-background text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          )}
          data-slot="writing-replay-highlight-toggle"
          onClick={onToggleHighlight}
          type="button"
        >
          {highlightEnabled ? (
            <EyeIcon className="size-3" />
          ) : (
            <EyeOffIcon className="size-3" />
          )}
          <span className="hidden sm:inline">Highlights</span>
        </button>
      </div>
    </section>
  );
}

export function WritingReplayCanvasBar({
  activeAuthor,
  activeEvent,
  isStreamingAi,
  mode,
  onInsertSamplePaste,
  onStreamSampleAi,
}: {
  readonly activeAuthor?: ReplayAuthor;
  readonly activeEvent?: ReplayEvent;
  readonly isStreamingAi: boolean;
  readonly mode: WritingReplayMode;
  readonly onInsertSamplePaste: () => void;
  readonly onStreamSampleAi: () => void;
}) {
  const activeMeta = activeEvent ? ORIGIN_META[activeEvent.origin] : null;

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
      {mode === 'replay' && activeEvent && activeMeta ? (
        <>
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold',
                activeMeta.badgeClassName
              )}
              data-slot="writing-replay-active-origin"
            >
              <OriginIcon className="size-3" origin={activeEvent.origin} />
              {activeMeta.label}
            </span>
            <span className="truncate font-medium text-foreground">
              {activeEvent.summary}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2 font-mono text-xs text-muted-foreground tabular-nums">
            <span>{activeAuthor?.name ?? activeEvent.authorId}</span>
            <span>{formatReplayClock(activeEvent.timestampMs)}</span>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <PenLine className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>
              Type or paste below. Every commit signs into the timeline.
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              className="h-6 px-2 text-xs"
              data-slot="writing-replay-insert-paste"
              onClick={onInsertSamplePaste}
              size="sm"
              variant="outline"
            >
              <Copy className="size-3 text-amber-600 dark:text-amber-400" />
              Paste quote
            </Button>
            <Button
              className="h-6 px-2 text-xs"
              data-slot="writing-replay-stream-ai"
              disabled={isStreamingAi}
              onClick={onStreamSampleAi}
              size="sm"
              variant="outline"
            >
              <PlateAiIcon className="size-3 text-violet-600 dark:text-violet-400" />
              {isStreamingAi ? 'Streaming…' : 'Stream AI'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
