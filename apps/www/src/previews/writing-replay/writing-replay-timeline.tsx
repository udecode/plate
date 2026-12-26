'use client';

import { cn } from 'cn';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

import {
  ControlButton,
  ORIGIN_META,
  type PatchReplayState,
  type ReplayState,
} from './writing-replay-kit';

const TRACK_INSET = 10;

const STEPS = [
  [-1, 'Previous edit', ChevronLeft],
  [1, 'Next edit', ChevronRight],
] as const;

/** Square-root scale: a paste towers over typing, and one keystroke still shows. */
const barHeight = (charDelta: number) =>
  Math.min(94, Math.max(12, Math.sqrt(Math.abs(charDelta)) * 8.4));

export function WritingReplayTimeline({
  brokenIndex,
  onReset,
  onSeek,
  patch,
  state,
}: {
  readonly brokenIndex: number | null;
  readonly onReset: (() => void) | null;
  readonly onSeek: (index: number) => void;
  readonly patch: PatchReplayState;
  readonly state: ReplayState;
}) {
  const { currentIndex, events, isPlaying, mode, speed } = state;
  const active = events[currentIndex];
  const last = events.length - 1;
  const replaying = mode === 'replay';
  const PlayIcon = isPlaying ? Pause : Play;
  const jumps = [
    ['paste', 'Paste', events.findIndex((e) => e.flag === 'paste-burst')],
    ['ai', 'AI', events.findIndex((e) => e.origin === 'ai')],
  ] as const;

  const togglePlay = () =>
    patch({
      currentIndex: !isPlaying && currentIndex === last ? 0 : currentIndex,
      isPlaying: !isPlaying,
      mode: 'replay',
      stream: null,
    });

  const seekToPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - left - TRACK_INSET;

    onSeek(Math.floor((x / (width - TRACK_INSET * 2)) * events.length));
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const target = {
      ArrowLeft: currentIndex - 1,
      ArrowRight: currentIndex + 1,
      End: last,
      Home: 0,
    }[event.key];

    if (event.key === ' ') togglePlay();
    else if (target === undefined) return;
    else onSeek(target);

    event.preventDefault();
  };

  return (
    <footer
      className="shrink-0 space-y-1.5 border-t px-3 py-2"
      data-slot="writing-replay-timeline"
    >
      <div
        aria-label="Writing timeline scrubber"
        aria-valuemax={events.length}
        aria-valuemin={1}
        aria-valuenow={currentIndex + 1}
        aria-valuetext={`Commit ${currentIndex + 1} of ${events.length}, ${ORIGIN_META[active.origin].label}: ${active.summary}`}
        className="flex h-10 cursor-ew-resize touch-none rounded-md border bg-muted/35 px-2.5 pt-1 select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        data-slot="writing-replay-scrubber"
        onKeyDown={handleKeyDown}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          seekToPointer(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons) seekToPointer(event);
        }}
        role="slider"
        tabIndex={0}
      >
        {events.map((event, i) => (
          <div
            aria-hidden="true"
            className="relative flex flex-1 items-end justify-center pt-2"
            key={event.id}
          >
            {i === currentIndex && (
              <span className="absolute inset-y-0 w-0.5 bg-foreground/75 before:absolute before:-inset-x-1 before:h-2 before:rounded-[3px] before:bg-foreground" />
            )}
            <span
              className={cn(
                'relative w-4/5 max-w-6 rounded-t-[3px] transition-opacity',
                i === brokenIndex
                  ? 'bg-red-700 dark:bg-red-400'
                  : ORIGIN_META[event.origin].bar,
                i > currentIndex && 'opacity-35'
              )}
              style={{ height: `${barHeight(event.charDelta)}%` }}
            />
          </div>
        ))}
      </div>

      <div className="flex min-h-9 flex-wrap items-center gap-1 md:min-h-7">
        {replaying && (
          <>
            <Button
              className="h-9 w-[76px] text-xs md:h-7"
              data-slot="writing-replay-play-toggle"
              onClick={togglePlay}
              size="sm"
            >
              <PlayIcon className="size-3" />
              {isPlaying ? 'Pause' : currentIndex === last ? 'Replay' : 'Play'}
            </Button>
            {STEPS.map(([offset, label, StepIcon]) => (
              <Button
                aria-label={label}
                className="size-9 md:size-7"
                disabled={!events[currentIndex + offset]}
                key={label}
                onClick={() => onSeek(currentIndex + offset)}
                size="icon"
                variant="ghost"
              >
                <StepIcon />
              </Button>
            ))}
            <ControlButton
              aria-label={`Playback speed ${speed}x`}
              className="w-9 font-mono"
              data-slot="writing-replay-speed"
              onClick={() => patch({ speed: speed === 4 ? 1 : speed * 2 })}
            >
              {speed}x
            </ControlButton>
          </>
        )}
        <span
          className={cn(
            'font-mono text-xs text-muted-foreground tabular-nums',
            replaying ? 'ml-1 max-sm:hidden' : 'mr-auto'
          )}
        >
          {replaying
            ? `${currentIndex + 1}/${events.length}`
            : `${events.length} signed commits`}
        </span>
        {onReset && (
          <ControlButton data-slot="writing-replay-reset" onClick={onReset}>
            <RotateCcw className="size-3" />
            Reset draft
          </ControlButton>
        )}
        {replaying && (
          <div className="ml-auto flex items-center gap-1">
            <span className="text-xs text-muted-foreground max-sm:hidden">
              Jump to
            </span>
            {jumps.map(([slot, label, index]) => (
              <ControlButton
                aria-label={`Jump to ${label} commit ${index + 1}`}
                aria-pressed={currentIndex === index}
                className="gap-1.5 max-sm:px-2"
                data-slot={`writing-replay-jump-${slot}`}
                key={slot}
                onClick={() => onSeek(index)}
              >
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    ORIGIN_META[events[index].origin].bar
                  )}
                />
                {label} #{index + 1}
              </ControlButton>
            ))}
          </div>
        )}
      </div>
    </footer>
  );
}
