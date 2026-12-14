'use client';

import { cn } from 'cn';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  TriangleAlert,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import type {
  ChainVerificationResult,
  ReplayEvent,
} from './writing-replay-engine';
import { ORIGIN_META } from './writing-replay-panels';

export type PlaybackSpeed = 1 | 2 | 4;

export const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = [1, 2, 4];

export const nextFrameDelayMs = (
  event: ReplayEvent,
  speed: PlaybackSpeed
): number => {
  const baseMs =
    event.flag === 'paste-burst'
      ? 920
      : event.origin === 'ai'
        ? 460
        : event.charDelta < 0
          ? 420
          : 340;

  return Math.max(95, Math.round(baseMs / speed));
};

const computeBarHeightPercent = (event: ReplayEvent): number => {
  const magnitude = Math.abs(event.charDelta);

  if (event.flag === 'paste-burst') return 94;
  if (event.origin === 'ai') {
    return Math.min(
      86,
      Math.max(52, Math.round(34 + Math.log2(magnitude + 2) * 8))
    );
  }
  if (event.charDelta < 0) return 26;

  return Math.min(
    54,
    Math.max(20, Math.round(14 + Math.log2(magnitude + 2) * 7))
  );
};

export function WritingReplayTimeline({
  activeEvent,
  clampedIndex,
  events,
  firstAiIndex,
  firstPasteIndex,
  isPlaying,
  onCycleSpeed,
  onSeekTo,
  onTogglePlayback,
  speed,
  verification,
}: {
  readonly activeEvent?: ReplayEvent;
  readonly clampedIndex: number;
  readonly events: readonly ReplayEvent[];
  readonly firstAiIndex: number;
  readonly firstPasteIndex: number;
  readonly isPlaying: boolean;
  readonly onCycleSpeed: () => void;
  readonly onSeekTo: (index: number) => void;
  readonly onTogglePlayback: () => void;
  readonly speed: PlaybackSpeed;
  readonly verification: ChainVerificationResult;
}) {
  const scrubberRef = React.useRef<HTMLDivElement | null>(null);
  const draggingRef = React.useRef(false);
  const eventCountRef = React.useRef(events.length);

  React.useEffect(() => {
    eventCountRef.current = events.length;
  }, [events.length]);

  const indexFromPointer = React.useCallback((clientX: number): number => {
    const track = scrubberRef.current;
    const count = eventCountRef.current;

    if (!track || count <= 1) return 0;

    const rect = track.getBoundingClientRect();
    const ratio = Math.min(
      1,
      Math.max(0, (clientX - rect.left) / Math.max(1, rect.width))
    );

    return Math.round(ratio * (count - 1));
  }, []);

  const handleScrubberPointerDown = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    onSeekTo(indexFromPointer(event.clientX));
  };

  const handleScrubberPointerMove = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!draggingRef.current) return;
    onSeekTo(indexFromPointer(event.clientX));
  };

  const handleScrubberPointerUp = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleScrubberKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>
  ) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onSeekTo(clampedIndex - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onSeekTo(clampedIndex + 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSeekTo(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSeekTo(events.length - 1);
    } else if (event.key === ' ') {
      event.preventDefault();
      onTogglePlayback();
    }
  };

  const playheadPercent =
    events.length > 1 ? (clampedIndex / (events.length - 1)) * 100 : 100;

  return (
    <footer
      className="shrink-0 space-y-1.5 border-t bg-background px-3 py-2"
      data-slot="writing-replay-timeline"
    >
      <div
        aria-label="Writing timeline scrubber"
        aria-valuemax={events.length}
        aria-valuemin={1}
        aria-valuenow={clampedIndex + 1}
        aria-valuetext={
          activeEvent
            ? `Frame ${clampedIndex + 1} of ${events.length}: ${activeEvent.summary}`
            : undefined
        }
        className="relative flex h-9 w-full cursor-ew-resize touch-none items-end gap-[3px] rounded-lg border bg-muted/35 px-2.5 pt-1.5 pb-1 select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        data-slot="writing-replay-scrubber"
        onKeyDown={handleScrubberKeyDown}
        onPointerDown={handleScrubberPointerDown}
        onPointerMove={handleScrubberPointerMove}
        onPointerUp={handleScrubberPointerUp}
        ref={scrubberRef}
        role="slider"
        tabIndex={0}
      >
        {events.map((event, idx) => {
          const meta = ORIGIN_META[event.origin];
          const heightPct = computeBarHeightPercent(event);
          const past = idx <= clampedIndex;
          const current = idx === clampedIndex;
          const brokenHere =
            verification.status === 'tampered' &&
            verification.brokenAtIndex === idx;

          return (
            <div
              className="relative flex h-full flex-1 items-end justify-center"
              key={event.id}
            >
              {(event.flag === 'paste-burst' || brokenHere) && (
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute -top-0.5 size-1.5 rounded-full',
                    brokenHere ? 'bg-destructive' : 'bg-amber-500'
                  )}
                />
              )}
              <span
                aria-hidden="true"
                className={cn(
                  'w-full max-w-2.5 rounded-t-[2px] transition-all duration-100',
                  brokenHere ? 'bg-destructive' : meta.barClassName,
                  current
                    ? 'opacity-100 ring-1 ring-foreground/60'
                    : past
                      ? 'opacity-85'
                      : 'opacity-28'
                )}
                style={{ height: `${heightPct}%` }}
              />
            </div>
          );
        })}

        {/* Playhead needle */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1 bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground transition-[left] duration-75"
          style={{
            left: `calc(10px + (100% - 20px) * ${playheadPercent / 100})`,
          }}
        >
          <span className="absolute -top-1 left-1/2 size-2.5 -translate-x-1/2 rounded-full border-2 border-background bg-foreground shadow-xs" />
        </div>
      </div>

      {/* Transport controls + anomaly quick-jumps */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
            className="h-7 gap-1.5 rounded-full px-3 text-xs"
            data-slot="writing-replay-play-toggle"
            onClick={onTogglePlayback}
            size="sm"
          >
            {isPlaying ? (
              <>
                <Pause className="size-3" />
                Pause
              </>
            ) : (
              <>
                <Play className="size-3" />
                {clampedIndex >= events.length - 1 ? 'Replay' : 'Play'}
              </>
            )}
          </Button>

          <Button
            aria-label="Previous edit"
            className="size-7"
            disabled={clampedIndex <= 0}
            onClick={() => onSeekTo(clampedIndex - 1)}
            size="icon"
            variant="ghost"
          >
            <ChevronLeft className="size-3.5" />
          </Button>

          <Button
            aria-label="Next edit"
            className="size-7"
            disabled={clampedIndex >= events.length - 1}
            onClick={() => onSeekTo(clampedIndex + 1)}
            size="icon"
            variant="ghost"
          >
            <ChevronRight className="size-3.5" />
          </Button>

          <button
            aria-label={`Playback speed ${speed}x`}
            className="inline-flex h-7 items-center rounded-md border px-2 font-mono text-xs font-medium text-muted-foreground tabular-nums hover:text-foreground"
            data-slot="writing-replay-speed"
            onClick={onCycleSpeed}
            type="button"
          >
            {speed}x
          </button>

          <span className="ml-1 font-mono text-xs text-muted-foreground tabular-nums">
            {clampedIndex + 1}/{events.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {firstPasteIndex >= 0 && (
            <button
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors',
                clampedIndex === firstPasteIndex
                  ? ORIGIN_META.pasted.badgeClassName
                  : 'border-amber-500/35 bg-amber-500/8 text-amber-800 hover:bg-amber-500/16 dark:text-amber-300'
              )}
              data-slot="writing-replay-jump-paste"
              onClick={() => onSeekTo(firstPasteIndex)}
              type="button"
            >
              <TriangleAlert className="size-3" />
              <span>Paste burst</span>
            </button>
          )}

          {firstAiIndex >= 0 && (
            <button
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors',
                clampedIndex >= firstAiIndex && activeEvent?.origin === 'ai'
                  ? ORIGIN_META.ai.badgeClassName
                  : 'border-violet-500/35 bg-violet-500/8 text-violet-700 hover:bg-violet-500/16 dark:text-violet-300'
              )}
              data-slot="writing-replay-jump-ai"
              onClick={() => onSeekTo(firstAiIndex)}
              type="button"
            >
              <PlateAiIcon className="size-3" />
              <span>AI block</span>
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}
