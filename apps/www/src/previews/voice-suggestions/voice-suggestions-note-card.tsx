'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  FrameIcon,
  PauseIcon,
  PlayIcon,
  TypeIcon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

import {
  activeWordIndexAt,
  formatVoiceDuration,
  type VoiceLinkedSuggestion,
  type VoiceNoteRecord,
  type VoiceSuggestionStatus,
} from './voice-suggestions-engine';

export function VoiceNoteCard({
  active,
  note,
  onDecide,
  onFocus,
  onHoverSuggestion,
  resolveStatus,
}: {
  active: boolean;
  note: VoiceNoteRecord;
  onDecide: (
    suggestion: VoiceLinkedSuggestion,
    action: 'accept' | 'reject'
  ) => void;
  onFocus: () => void;
  onHoverSuggestion: (changeId: string | null) => void;
  resolveStatus: (suggestion: VoiceLinkedSuggestion) => VoiceSuggestionStatus;
}) {
  const [playing, setPlaying] = React.useState(false);
  const [playheadMs, setPlayheadMs] = React.useState(0);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const rafRef = React.useRef<number | null>(null);
  const clockOriginRef = React.useRef(0);

  const stopPlaybackLoop = React.useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    const audio = note.audioUrl ? new Audio(note.audioUrl) : null;
    audioRef.current = audio;

    return () => {
      stopPlaybackLoop();
      audio?.pause();
      audioRef.current = null;
    };
  }, [note.audioUrl, stopPlaybackLoop]);

  const startPlaybackFrom = React.useCallback(
    (startMs: number) => {
      onFocus();
      stopPlaybackLoop();

      const clamped = Math.max(0, Math.min(note.durationMs - 50, startMs));
      setPlayheadMs(clamped);
      setPlaying(true);
      clockOriginRef.current = performance.now() - clamped;

      const audio = audioRef.current;

      if (audio) {
        audio.currentTime = clamped / 1000;
        void audio.play().catch(() => {
          // Headless or muted browsers may block audio autoplay; the rAF clock
          // below keeps the waveform and karaoke words synced smoothly.
        });
      }

      const tick = () => {
        const currentAudio = audioRef.current;
        const nextMs =
          currentAudio && !currentAudio.paused && currentAudio.currentTime > 0
            ? currentAudio.currentTime * 1000
            : performance.now() - clockOriginRef.current;

        if (nextMs >= note.durationMs) {
          setPlayheadMs(note.durationMs);
          setPlaying(false);
          currentAudio?.pause();
          rafRef.current = null;
          return;
        }

        setPlayheadMs(nextMs);
        rafRef.current = window.requestAnimationFrame(tick);
      };

      rafRef.current = window.requestAnimationFrame(tick);
    },
    [note.durationMs, onFocus, stopPlaybackLoop]
  );

  const togglePlayback = () => {
    if (playing) {
      stopPlaybackLoop();
      audioRef.current?.pause();
      setPlaying(false);
      return;
    }

    const startAt = playheadMs >= note.durationMs - 80 ? 0 : playheadMs;
    startPlaybackFrom(startAt);
  };

  const activeWord =
    playing || playheadMs > 0 ? activeWordIndexAt(note.words, playheadMs) : -1;
  const progressRatio =
    note.durationMs > 0 ? Math.min(1, playheadMs / note.durationMs) : 0;

  return (
    <article
      className={cn(
        'rounded-xl border bg-background p-3 shadow-2xs transition-colors',
        active
          ? 'border-red-500/45 ring-1 ring-red-500/15'
          : 'border-border/80 hover:border-border'
      )}
      data-active={active ? 'true' : undefined}
      data-slot="voice-note-card"
      data-voice-note={note.id}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <button
          className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-medium text-foreground hover:bg-muted/80"
          onClick={onFocus}
          type="button"
        >
          {note.target.kind === 'board-frame' ? (
            <FrameIcon className="size-3 text-amber-600" />
          ) : (
            <TypeIcon className="size-3 text-muted-foreground" />
          )}
          {note.target.label}
        </button>

        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {formatVoiceDuration(playheadMs)} /{' '}
          {formatVoiceDuration(note.durationMs)}
        </span>
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <Button
          aria-label={playing ? 'Pause voice note' : 'Play voice note'}
          className="size-7 shrink-0 rounded-full bg-foreground text-background hover:bg-foreground/90"
          data-slot="voice-play-button"
          onClick={(event) => {
            event.stopPropagation();
            togglePlayback();
          }}
          size="icon"
          type="button"
        >
          {playing ? (
            <PauseIcon className="size-3.5 fill-current" />
          ) : (
            <PlayIcon className="ms-0.5 size-3.5 fill-current" />
          )}
        </Button>

        <div
          aria-label="Voice waveform scrubber"
          aria-valuemax={Math.round(note.durationMs)}
          aria-valuemin={0}
          aria-valuenow={Math.round(playheadMs)}
          className="flex h-7 flex-1 cursor-pointer items-center gap-[2px]"
          data-slot="voice-waveform"
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = Math.max(
              0,
              Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))
            );
            startPlaybackFrom(ratio * note.durationMs);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight') {
              event.preventDefault();
              startPlaybackFrom(playheadMs + 500);
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault();
              startPlaybackFrom(playheadMs - 500);
            }
          }}
          role="slider"
          tabIndex={0}
        >
          {note.waveform.map((amplitude, index) => {
            const barRatio = (index + 0.5) / note.waveform.length;
            const passed = barRatio <= progressRatio;

            return (
              <span
                className={cn(
                  'flex-1 rounded-full transition-colors duration-75',
                  passed ? 'bg-red-500' : 'bg-muted-foreground/30'
                )}
                key={index}
                style={{ height: `${Math.round(5 + amplitude * 20)}px` }}
              />
            );
          })}
        </div>
      </div>

      <p
        className="mt-2.5 flex flex-wrap gap-x-1 gap-y-0.5 text-base leading-snug text-muted-foreground"
        data-slot="voice-transcript"
      >
        {note.words.map((word) => {
          const isCurrent = word.index === activeWord;
          const isPassed = activeWord >= 0 && word.index < activeWord;
          const linkedSuggestion = note.suggestions.find(
            (suggestion) =>
              word.index >= suggestion.phraseStartWord &&
              word.index <= suggestion.phraseEndWord
          );

          return (
            <button
              className={cn(
                'rounded-xs px-0.5 text-left transition-colors',
                isCurrent
                  ? 'bg-red-500/15 font-semibold text-foreground'
                  : isPassed
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                linkedSuggestion &&
                  !isCurrent &&
                  'underline decoration-red-500/40 decoration-dotted underline-offset-2'
              )}
              data-active-word={isCurrent ? 'true' : undefined}
              data-word-index={word.index}
              key={word.index}
              onClick={(event) => {
                event.stopPropagation();
                startPlaybackFrom(word.startMs);
                if (linkedSuggestion?.changeIds[0]) {
                  onHoverSuggestion(linkedSuggestion.changeIds[0]);
                }
              }}
              type="button"
            >
              {word.text}
            </button>
          );
        })}
      </p>

      {note.suggestions.length > 0 && (
        <div
          className="mt-2.5 space-y-1.5 border-t pt-2"
          data-slot="voice-suggestion-list"
        >
          {note.suggestions.map((suggestion) => {
            const status = resolveStatus(suggestion);
            const isSpeakingThis =
              activeWord >= suggestion.phraseStartWord &&
              activeWord <= suggestion.phraseEndWord;

            return (
              <div
                className={cn(
                  'flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-base transition-colors',
                  isSpeakingThis
                    ? 'bg-red-500/12 ring-1 ring-red-500/30'
                    : 'bg-muted/45'
                )}
                data-speaking={isSpeakingThis ? 'true' : undefined}
                data-suggestion-status={status}
                data-voice-suggestion={suggestion.id}
                key={suggestion.id}
              >
                <button
                  className="min-w-0 truncate text-left font-medium text-foreground hover:underline"
                  onClick={() =>
                    onHoverSuggestion(suggestion.changeIds[0] ?? null)
                  }
                  type="button"
                >
                  {suggestion.label}
                </button>

                {status === 'pending' ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      aria-label={`Accept ${suggestion.label}`}
                      className="size-5 rounded-full text-emerald-600 hover:bg-emerald-500/15 hover:text-emerald-700"
                      data-voice-action="accept"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDecide(suggestion, 'accept');
                      }}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <CheckIcon className="size-3" />
                    </Button>
                    <Button
                      aria-label={`Reject ${suggestion.label}`}
                      className="size-5 rounded-full text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                      data-voice-action="reject"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDecide(suggestion, 'reject');
                      }}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <XIcon className="size-3" />
                    </Button>
                  </div>
                ) : (
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium capitalize',
                      status === 'accepted'
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-muted text-muted-foreground line-through'
                    )}
                  >
                    {status}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}
