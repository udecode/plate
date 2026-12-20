'use client';

import { cn } from 'cn';
import {
  AudioLinesIcon,
  CheckIcon,
  FrameIcon,
  GitBranchIcon,
  KeyboardIcon,
  MicIcon,
  PauseIcon,
  PlayIcon,
  SquareIcon,
  TypeIcon,
  XIcon,
} from 'lucide-react';
import { useActiveAuthored, useAuthoredGroups } from 'platejs/authored/react';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import type { VoiceRecorderState } from './use-voice-recorder';
import {
  type VoiceDemoTake,
  type VoiceLinkedSuggestion,
  type VoiceNoteRecord,
  type VoiceSuggestionStatus,
  type VoiceTarget,
  activeWordIndexAt,
  decideVoiceSuggestion,
  formatVoiceDuration,
  hasPendingVoiceChanges,
} from './voice-suggestions-engine';

const LIVE_BARS = Array.from({ length: 16 }, (_, i) => i);

const targetIcon = (kind?: VoiceTarget['kind'], crossDoc?: boolean) =>
  crossDoc ? (
    <GitBranchIcon className="size-3 text-amber-600 dark:text-amber-400" />
  ) : kind === 'board-frame' ? (
    <FrameIcon className="size-3 text-amber-600" />
  ) : (
    <TypeIcon className="size-3 text-muted-foreground" />
  );

export function VoiceRecorderDock(
  props: Readonly<{
    activeTarget: VoiceTarget | null;
    branchOpen: boolean;
    crossDocTake: Readonly<{ id: string; label: string; transcript: string }>;
    onCycleTarget: () => void;
    recorder: VoiceRecorderState;
    takes: readonly VoiceDemoTake[];
  }>
) {
  const { activeTarget, branchOpen, crossDocTake, recorder } = props;
  const { phase } = recorder;
  return (
    <div
      className="flex flex-col gap-1.5 border-b bg-muted/30 px-2 py-1.5 text-xs sm:px-3"
      data-slot="voice-recorder-dock"
    >
      {phase.kind === 'recording' ? (
        <div
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-full border border-red-500/35 bg-red-500/5 px-2.5 py-1"
          data-slot="voice-live-bar"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-red-600 tabular-nums dark:text-red-400">
            <span className="size-2 animate-pulse rounded-full bg-red-500" />
            {formatVoiceDuration(phase.elapsedMs)}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-background/90 px-2 py-0.5 font-medium text-foreground shadow-xs">
            {targetIcon(phase.target.kind, phase.crossDoc)}
            {phase.crossDoc ? '2 vault docs' : phase.target.label}
          </span>
          <div
            aria-hidden
            className="flex h-5 items-center gap-0.5"
            data-slot="voice-live-waveform"
          >
            {LIVE_BARS.map((i) => (
              <span
                className="w-0.5 rounded-full bg-red-500/80 transition-[height] duration-75"
                key={i}
                style={{
                  height: `${Math.round(7 + 10 * Math.abs(Math.sin(phase.elapsedMs / 170 + i * 0.55)))}px`,
                }}
              />
            ))}
          </div>
          <span
            aria-live="polite"
            className="min-w-0 flex-1 truncate font-medium text-foreground"
            data-slot="voice-live-transcript"
          >
            {phase.transcript ? `"${phase.transcript}"` : 'Listening...'}
          </span>
          <div className="ms-auto flex items-center gap-1">
            {phase.live && (
              <button
                className="inline-flex h-6 items-center gap-1 rounded-full bg-destructive px-2.5 font-medium text-white hover:bg-destructive/90"
                data-slot="voice-stop-button"
                onClick={recorder.stopLiveRecording}
                type="button"
              >
                <SquareIcon className="size-2.5 fill-current" />
                Stop & Suggest
              </button>
            )}
            <button
              aria-label="Cancel voice recording"
              className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={recorder.cancelRecording}
              type="button"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        </div>
      ) : (
        <div
          className="flex flex-wrap items-center gap-1.5"
          data-slot="voice-action-strip"
        >
          <button
            className="inline-flex h-7 items-center gap-1.5 rounded-full bg-red-600 ps-2.5 pe-2 font-medium text-white shadow-xs hover:bg-red-700 disabled:opacity-50 dark:bg-red-500"
            data-slot="voice-record-button"
            disabled={!activeTarget || branchOpen}
            onClick={recorder.startLiveRecording}
            type="button"
          >
            <MicIcon className="size-3.5" />
            <span>Record</span>
            <kbd className="hidden rounded-full bg-white/20 px-1.5 font-sans sm:inline">
              Hold Space
            </kbd>
          </button>

          {activeTarget && (
            <button
              aria-label="Voice note target"
              className="inline-flex h-7 max-w-36 items-center gap-1 truncate rounded-full border border-border bg-background px-2.5 font-medium text-foreground hover:bg-muted disabled:opacity-50"
              data-slot="voice-target-select"
              disabled={branchOpen}
              onClick={props.onCycleTarget}
              title="Click to cycle target block or board frame"
              type="button"
            >
              <span className="truncate">{activeTarget.label}</span>
            </button>
          )}

          {branchOpen ? (
            <span
              className="inline-flex items-center gap-1.5 text-muted-foreground"
              data-slot="voice-branch-hint"
            >
              <GitBranchIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
              Review both files, then merge or discard.
            </span>
          ) : (
            <>
              <button
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/10 px-3 font-semibold text-amber-900 shadow-2xs hover:bg-amber-500/20 dark:text-amber-200"
                data-voice-take={crossDocTake.id}
                onClick={recorder.runCrossDocTake}
                title={crossDocTake.transcript}
                type="button"
              >
                <GitBranchIcon className="size-3.5" />
                {crossDocTake.label}
              </button>
              {props.takes.map((take) => (
                <button
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-background px-2.5 font-medium text-foreground shadow-2xs hover:border-red-500/40 hover:bg-red-500/5"
                  data-voice-take={take.id}
                  key={take.id}
                  onClick={() => recorder.runDemoTake(take)}
                  title={take.transcript}
                  type="button"
                >
                  <AudioLinesIcon className="size-3.5 text-red-500" />
                  {take.label}
                </button>
              ))}
            </>
          )}

          <div className="ms-auto flex items-center gap-1">
            {recorder.statusMessage && (
              <span
                aria-live="polite"
                className="hidden max-w-64 truncate rounded-full bg-foreground/5 px-2.5 py-0.5 font-medium text-foreground lg:inline"
                data-slot="voice-status"
              >
                {recorder.statusMessage}
              </span>
            )}
            <button
              aria-label="Type spoken command"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              data-slot="voice-type-toggle"
              disabled={branchOpen}
              onClick={() => recorder.setManualOpen((c) => !c)}
              type="button"
            >
              <KeyboardIcon className="size-3.5" />
              <span className="hidden xl:inline">Type</span>
            </button>
          </div>
        </div>
      )}

      {!branchOpen && recorder.manualOpen && (
        <form
          className="flex flex-wrap items-center gap-1.5"
          data-slot="voice-manual-form"
          onSubmit={(e) => {
            e.preventDefault();
            const raw = new FormData(e.currentTarget).get('cmd');
            if (typeof raw === 'string') recorder.submitManual(raw);
            e.currentTarget.reset();
          }}
        >
          <input
            aria-label="Spoken voice command"
            className="h-7 min-w-48 flex-1 rounded-md border border-input bg-background px-2.5 text-xs outline-none focus:ring-1 focus:ring-ring"
            name="cmd"
            placeholder={`e.g. ${crossDocTake.transcript}`}
          />
          <button
            className="inline-flex h-7 items-center rounded-md bg-primary px-2.5 font-medium text-primary-foreground hover:bg-primary/90"
            type="submit"
          >
            Suggest
          </button>
          {recorder.statusMessage && phase.kind === 'recording' && (
            <span className="w-full text-muted-foreground">
              {recorder.statusMessage}
            </span>
          )}
        </form>
      )}
    </div>
  );
}

export function VoiceNoteCard(
  props: Readonly<{
    active: boolean;
    decisions: Readonly<Record<string, VoiceSuggestionStatus>>;
    note: VoiceNoteRecord;
    onDecide: (id: string, status: 'accepted' | 'rejected') => void;
    onFocus: () => void;
    onStatus: (msg: string) => void;
  }>
) {
  const { note } = props;
  const editor = useEditor();
  const { setActiveId } = useActiveAuthored();
  const authoredGroups = useAuthoredGroups();
  const [playing, setPlaying] = React.useState(false);
  const [playheadMs, setPlayheadMs] = React.useState(0);
  const originRef = React.useRef(0);

  const decide = (s: VoiceLinkedSuggestion, action: 'accept' | 'reject') => {
    if (!decideVoiceSuggestion(editor, s.changeIds, action)) return;
    props.onDecide(s.id, action === 'accept' ? 'accepted' : 'rejected');
    props.onStatus(
      `${action === 'accept' ? 'Accepted' : 'Rejected'}: ${s.label}`
    );
  };

  // Check live AuthoredPlugin state first so Undo restores pending buttons.
  const statusOf = (s: VoiceLinkedSuggestion): VoiceSuggestionStatus =>
    authoredGroups.length > 0 && hasPendingVoiceChanges(editor, s.changeIds)
      ? 'pending'
      : (props.decisions[s.id] ?? 'resolved');

  React.useEffect(() => {
    if (!playing) return undefined;
    let id = 0;
    const tick = () => {
      const next = performance.now() - originRef.current;
      if (next >= note.durationMs) {
        setPlayheadMs(note.durationMs);
        setPlaying(false);
        return;
      }
      setPlayheadMs(next);
      id = window.requestAnimationFrame(tick);
    };
    id = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(id);
  }, [note.durationMs, playing]);

  const startFrom = (startMs: number) => {
    props.onFocus();
    const clamped = Math.max(0, Math.min(note.durationMs - 50, startMs));
    originRef.current = performance.now() - clamped;
    setPlayheadMs(clamped);
    setPlaying(true);
  };

  const activeWord =
    playing || playheadMs > 0 ? activeWordIndexAt(note.words, playheadMs) : -1;
  const progress =
    note.durationMs > 0 ? Math.min(1, playheadMs / note.durationMs) : 0;

  return (
    <article
      className={cn(
        'rounded-xl border bg-background p-3 shadow-2xs transition-colors',
        props.active
          ? 'border-red-500/45 ring-1 ring-red-500/15'
          : 'border-border/80 hover:border-border'
      )}
      data-active={props.active ? 'true' : undefined}
      data-slot="voice-note-card"
      data-voice-note={note.id}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <button
          className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-medium text-foreground hover:bg-muted/80"
          onClick={props.onFocus}
          type="button"
        >
          {targetIcon(note.target.kind)}
          {note.target.label}
        </button>
        <span className="font-mono text-muted-foreground tabular-nums">
          {formatVoiceDuration(playheadMs)} /{' '}
          {formatVoiceDuration(note.durationMs)}
        </span>
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <button
          aria-label={playing ? 'Pause voice note' : 'Play voice note'}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground text-background hover:bg-foreground/90"
          data-slot="voice-play-button"
          onClick={() =>
            playing
              ? setPlaying(false)
              : startFrom(playheadMs >= note.durationMs - 80 ? 0 : playheadMs)
          }
          type="button"
        >
          {playing ? (
            <PauseIcon className="size-3.5 fill-current" />
          ) : (
            <PlayIcon className="ms-0.5 size-3.5 fill-current" />
          )}
        </button>

        <div
          aria-label="Voice waveform scrubber"
          aria-valuemax={Math.round(note.durationMs)}
          aria-valuemin={0}
          aria-valuenow={Math.round(playheadMs)}
          className="flex h-7 flex-1 cursor-pointer items-center gap-[2px]"
          data-slot="voice-waveform"
          onClick={(e) => {
            const { left, width } = e.currentTarget.getBoundingClientRect();
            startFrom(
              Math.max(
                0,
                Math.min(1, (e.clientX - left) / Math.max(1, width))
              ) * note.durationMs
            );
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              startFrom(playheadMs + (e.key === 'ArrowRight' ? 500 : -500));
            }
          }}
          role="slider"
          tabIndex={0}
        >
          {note.waveform.map((amp, i) => (
            <span
              className={cn(
                'flex-1 rounded-full transition-colors duration-75',
                (i + 0.5) / note.waveform.length <= progress
                  ? 'bg-red-500'
                  : 'bg-muted-foreground/30'
              )}
              key={i}
              style={{ height: `${Math.round(5 + amp * 20)}px` }}
            />
          ))}
        </div>
      </div>

      <p
        className="mt-2.5 flex flex-wrap gap-x-1 gap-y-0.5 text-base leading-snug text-muted-foreground"
        data-slot="voice-transcript"
      >
        {note.words.map((word) => {
          const isCurrent = word.index === activeWord;
          const linked = note.suggestions.find(
            (s) =>
              word.index >= s.phraseStartWord && word.index <= s.phraseEndWord
          );
          return (
            <button
              className={cn(
                'rounded-xs px-0.5 text-left transition-colors',
                isCurrent
                  ? 'bg-red-500/15 font-semibold text-foreground'
                  : activeWord >= 0 && word.index < activeWord
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                linked &&
                  !isCurrent &&
                  'underline decoration-red-500/40 decoration-dotted underline-offset-2'
              )}
              data-active-word={isCurrent ? 'true' : undefined}
              data-word-index={word.index}
              key={word.index}
              onClick={() => {
                startFrom(word.startMs);
                if (linked?.changeIds[0]) setActiveId(linked.changeIds[0]);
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
          {note.suggestions.map((s) => {
            const status = statusOf(s);
            const isSpeaking =
              activeWord >= s.phraseStartWord && activeWord <= s.phraseEndWord;
            return (
              <div
                className={cn(
                  'flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-base transition-colors',
                  isSpeaking
                    ? 'bg-red-500/12 ring-1 ring-red-500/30'
                    : 'bg-muted/45'
                )}
                data-speaking={isSpeaking ? 'true' : undefined}
                data-suggestion-status={status}
                data-voice-suggestion={s.id}
                key={s.id}
              >
                <button
                  className="min-w-0 truncate text-left font-medium text-foreground hover:underline"
                  onClick={() => s.changeIds[0] && setActiveId(s.changeIds[0])}
                  type="button"
                >
                  {s.label}
                </button>
                {status === 'pending' ? (
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      aria-label={`Accept ${s.label}`}
                      className="inline-flex size-5 items-center justify-center rounded-full text-emerald-600 hover:bg-emerald-500/15"
                      data-voice-action="accept"
                      onClick={() => decide(s, 'accept')}
                      type="button"
                    >
                      <CheckIcon className="size-3" />
                    </button>
                    <button
                      aria-label={`Reject ${s.label}`}
                      className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                      data-voice-action="reject"
                      onClick={() => decide(s, 'reject')}
                      type="button"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                ) : (
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium capitalize',
                      status === 'accepted'
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : status === 'rejected'
                          ? 'bg-muted text-muted-foreground line-through'
                          : 'bg-muted text-muted-foreground'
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
