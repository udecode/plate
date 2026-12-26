'use client';

import { cn } from 'cn';
import {
  AudioLinesIcon,
  CheckIcon,
  ChevronDownIcon,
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
import type { DocId } from 'platejs/labs/workspace';
import { useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { VoiceTranscriptWord } from '@/registry/lib/spoken-feedback';

import type { VoiceRecorderState } from './use-voice-recorder';
import {
  type VoiceNoteRecord,
  type VoiceSampleTake,
  type VoiceSuggestionStatus,
  type VoiceTarget,
  activeWordIndexAt,
  formatVoiceDuration,
  generateSpeechWaveform,
  readVoiceSuggestionStatus,
} from './voice-suggestions-engine';

const STATUS_PILLS: Readonly<
  Record<VoiceSuggestionStatus, Readonly<{ className: string; label: string }>>
> = {
  accepted: {
    className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    label: 'Accepted',
  },
  pending: {
    className: 'bg-amber-500/12 text-amber-800 dark:text-amber-300',
    label: 'Pending',
  },
  rejected: {
    className: 'bg-destructive/10 text-destructive',
    label: 'Rejected',
  },
  undone: { className: 'bg-muted text-muted-foreground', label: 'Undone' },
};

const targetIcon = (kind: VoiceTarget['kind']) =>
  kind === 'board-frame' ? (
    <FrameIcon className="size-3 text-muted-foreground" />
  ) : (
    <TypeIcon className="size-3 text-muted-foreground" />
  );

function SourceBadge({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <Badge
      className="px-1.5 py-0 font-medium text-muted-foreground"
      data-slot="voice-source-badge"
      variant="outline"
    >
      {children}
    </Badge>
  );
}

function RecordingStrip({
  hint,
  phase,
  onCancel,
}: Readonly<{
  hint: string;
  onCancel: () => void;
  phase: Extract<VoiceRecorderState['phase'], { kind: 'recording' }>;
}>) {
  const { sample } = phase;
  const spoken = phase.transcript ? phase.transcript.split(' ').length : 0;
  const bars = sample
    ? generateSpeechWaveform(sample.take.transcript, phase.levels.length)
    : phase.levels;
  const progress = sample
    ? spoken / sample.take.transcript.split(' ').length
    : 1;

  return (
    <>
      <span className="shrink-0 font-medium text-red-600 tabular-nums dark:text-red-400">
        {formatVoiceDuration(phase.elapsedMs)}
      </span>
      <span
        aria-hidden
        className={cn(
          'flex h-5 shrink-0 items-center gap-0.5',
          sample && 'max-sm:hidden'
        )}
        data-slot="voice-live-waveform"
      >
        {bars.map((level, i) => (
          <span
            className={cn(
              'w-0.5 rounded-full',
              (i + 0.5) / bars.length <= progress
                ? 'bg-red-500'
                : 'bg-muted-foreground/30'
            )}
            key={i}
            style={{ height: `${Math.round(3 + level * 15)}px` }}
          />
        ))}
      </span>
      {sample && (
        <SourceBadge>
          <span className="sm:hidden">Sample</span>
          <span className="max-sm:hidden">{sample.badge}</span>
        </SourceBadge>
      )}
      {/* Long transcripts overflow at the start, so the newest words show. */}
      <span
        aria-live="polite"
        className="flex min-w-0 flex-1 justify-end overflow-hidden"
        data-slot="voice-live-transcript"
      >
        <span
          className={cn(
            'min-w-full shrink-0 whitespace-nowrap',
            phase.transcript ? 'font-medium' : 'text-muted-foreground'
          )}
        >
          {phase.transcript ||
            (sample
              ? sample.take.label
              : phase.listening
                ? `Try “${hint}”`
                : 'Waiting for mic')}
        </span>
      </span>
      <Button
        aria-label="Cancel voice recording"
        className="extend-touch-target text-muted-foreground"
        onClick={onCancel}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <XIcon className="size-4" />
      </Button>
    </>
  );
}

/** One fixed-height row in every state, so starting a take never moves the page. */
export function VoiceRecorderDock(
  props: Readonly<{
    branchOpen: boolean;
    hint: string;
    recorder: VoiceRecorderState;
    samples: ReadonlyArray<
      Readonly<{ enabled: boolean; take: VoiceSampleTake }>
    >;
  }>
) {
  const { hint, recorder } = props;
  const { phase, status } = recorder;
  const recording = phase.kind === 'recording';

  return (
    <div
      className={cn(
        'flex h-11 shrink-0 items-center gap-2 border-b px-3 text-xs transition-colors',
        recording ? 'bg-red-500/5' : 'bg-muted/30'
      )}
      data-slot="voice-recorder-dock"
      data-state={
        props.branchOpen
          ? 'branch'
          : recording
            ? 'recording'
            : recorder.manualOpen
              ? 'typing'
              : 'idle'
      }
    >
      {props.branchOpen ? (
        <p
          className="flex min-w-0 items-center gap-2 text-muted-foreground"
          data-slot="voice-branch-hint"
        >
          <GitBranchIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="truncate">
            Merge or discard the voice branch to record again.
          </span>
        </p>
      ) : recorder.manualOpen ? (
        <form
          className="flex min-w-0 flex-1 items-center gap-1.5"
          data-slot="voice-manual-form"
          onSubmit={(event) => {
            event.preventDefault();
            const raw = new FormData(event.currentTarget).get('command');
            if (typeof raw === 'string') recorder.submitManual(raw);
          }}
        >
          <input
            aria-label="Voice command"
            className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:max-w-md sm:text-xs"
            name="command"
            onKeyDown={(event) => {
              if (event.key === 'Escape') recorder.setManualOpen(false);
            }}
            placeholder={hint}
            ref={(input) => input?.focus()}
          />
          <Button size="sm" type="submit">
            Suggest
          </Button>
          <Button
            aria-label="Close command input"
            className="extend-touch-target text-muted-foreground"
            onClick={() => recorder.setManualOpen(false)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon className="size-4" />
          </Button>
        </form>
      ) : (
        <>
          <Button
            className="extend-touch-target w-24 bg-red-600 text-white hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-700"
            data-slot={recording ? 'voice-stop-button' : 'voice-record-button'}
            onClick={recording ? recorder.stop : recorder.record}
            size="sm"
            type="button"
          >
            {recording ? (
              <SquareIcon className="size-3 fill-current" />
            ) : (
              <MicIcon className="size-4" />
            )}
            {recording ? 'Stop' : 'Record'}
          </Button>

          {recording ? (
            <RecordingStrip
              hint={hint}
              onCancel={recorder.cancel}
              phase={phase}
            />
          ) : (
            <>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    className="extend-touch-target text-foreground/80"
                    data-slot="voice-sample-menu"
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    Try a sample
                    <ChevronDownIcon className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="w-72 max-w-[calc(100vw-1rem)]"
                  onCloseAutoFocus={(event) => event.preventDefault()}
                >
                  {props.samples.map(({ enabled, take }) => (
                    <DropdownMenuItem
                      className="items-start"
                      data-voice-take={take.id}
                      disabled={!enabled}
                      key={take.id}
                      onSelect={() => recorder.playSample(take)}
                    >
                      {take.target ? (
                        <AudioLinesIcon className="mt-0.5" />
                      ) : (
                        <GitBranchIcon className="mt-0.5" />
                      )}
                      <span className="min-w-0">
                        <span className="block font-medium">{take.label}</span>
                        <span
                          className={cn(
                            'block text-xs',
                            enabled
                              ? 'text-muted-foreground'
                              : 'text-foreground'
                          )}
                        >
                          {enabled
                            ? take.transcript
                            : 'Already applied. Reset to replay it.'}
                        </span>
                      </span>
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    data-slot="voice-type-toggle"
                    onSelect={() => recorder.setManualOpen(true)}
                  >
                    <KeyboardIcon />
                    <span className="font-medium">Type a command…</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {!status?.failed && (
                <span
                  className="hidden min-w-0 truncate text-muted-foreground md:block"
                  data-slot="voice-hint"
                >
                  Say “{hint}”. It lands as a tracked edit.
                </span>
              )}
            </>
          )}
        </>
      )}
      <p
        aria-live="polite"
        className={cn(
          status?.failed && !recording && !props.branchOpen
            ? 'min-w-0 truncate text-muted-foreground'
            : 'sr-only'
        )}
        data-slot="voice-status"
      >
        {status?.text}
      </p>
    </div>
  );
}

export function VoiceBranchCard(
  props: Readonly<{
    activeId: DocId;
    badge: string | null;
    docs: ReadonlyArray<
      Readonly<{ docId: DocId; labels: readonly string[]; name: string }>
    >;
    onDiscard: () => void;
    onMerge: () => void;
    onSelectDoc: (docId: DocId) => void;
    transcript: string;
  }>
) {
  const { docs } = props;
  const editCount = docs.reduce((sum, doc) => sum + doc.labels.length, 0);

  return (
    <section
      aria-label="Voice branch review"
      className="space-y-2 rounded-xl border border-amber-500/40 bg-background p-2.5 text-xs shadow-2xs lg:space-y-2.5 lg:p-3"
      data-slot="voice-branch-card"
    >
      <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
        <GitBranchIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
        Voice branch
        {props.badge && <SourceBadge>{props.badge}</SourceBadge>}
      </div>
      <p className="text-[13px] leading-snug text-foreground lg:leading-relaxed">
        {`“${props.transcript}”`}
      </p>
      <div className="space-y-1">
        {docs.map((doc) => (
          <button
            aria-current={doc.docId === props.activeId ? 'page' : undefined}
            className="flex w-full flex-col gap-0.5 rounded-lg bg-muted/50 px-2.5 py-1 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-amber-500/10 lg:py-1.5"
            data-voice-branch-doc={doc.docId}
            key={doc.docId}
            onClick={() => props.onSelectDoc(doc.docId)}
            type="button"
          >
            <span className="font-medium text-foreground">{doc.name}</span>
            <span className="text-muted-foreground">
              {doc.labels.join(', ')}
            </span>
          </button>
        ))}
      </div>
      <p className="leading-snug text-muted-foreground lg:leading-relaxed">
        Merges {editCount} staged branch {editCount === 1 ? 'edit' : 'edits'}{' '}
        across {docs.map((doc) => doc.name).join(' and ')}. Pending edits stay
        untouched.
      </p>
      <div className="flex items-center justify-end gap-1.5">
        <Button
          className="text-xs"
          data-slot="voice-branch-discard"
          onClick={props.onDiscard}
          size="sm"
          type="button"
          variant="ghost"
        >
          Discard
        </Button>
        <Button
          className="text-xs"
          data-slot="voice-branch-merge"
          onClick={props.onMerge}
          size="sm"
          type="button"
        >
          <GitBranchIcon />
          Merge branch
        </Button>
      </div>
    </section>
  );
}

export function MergedVoiceBranchCard(
  props: Readonly<{
    activeId: DocId;
    badge: string | null;
    docs: ReadonlyArray<
      Readonly<{ docId: DocId; labels: readonly string[]; name: string }>
    >;
    durationMs: number;
    onSelectDoc: (docId: DocId) => void;
    waveform: readonly number[];
    words: readonly VoiceTranscriptWord[];
  }>
) {
  const [playing, setPlaying] = React.useState(false);
  const [playheadMs, setPlayheadMs] = React.useState(0);
  const originRef = React.useRef(0);

  React.useEffect(() => {
    if (!playing) return undefined;
    let id = 0;
    const tick = () => {
      const next = performance.now() - originRef.current;
      if (next >= props.durationMs) {
        setPlayheadMs(props.durationMs);
        setPlaying(false);
        return;
      }
      setPlayheadMs(next);
      id = window.requestAnimationFrame(tick);
    };
    id = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(id);
  }, [playing, props.durationMs]);

  const startFrom = (startMs: number) => {
    const clamped = Math.max(0, Math.min(props.durationMs - 50, startMs));
    originRef.current = performance.now() - clamped;
    setPlayheadMs(clamped);
    setPlaying(true);
  };

  const activeWord =
    playing || playheadMs > 0 ? activeWordIndexAt(props.words, playheadMs) : -1;
  const progress =
    props.durationMs > 0 ? Math.min(1, playheadMs / props.durationMs) : 0;

  return (
    <article
      className="rounded-xl border border-emerald-500/35 bg-background p-3 text-xs shadow-2xs"
      data-slot="voice-merged-branch-card"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 font-medium text-foreground">
          <GitBranchIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          Voice branch
        </span>
        {props.badge && <SourceBadge>{props.badge}</SourceBadge>}
      </div>

      <div className="mt-2 flex items-center gap-2">
        <Button
          aria-label={playing ? 'Pause voice branch' : 'Play voice branch'}
          className="extend-touch-target size-7 rounded-full"
          onClick={() =>
            playing
              ? setPlaying(false)
              : startFrom(playheadMs >= props.durationMs - 80 ? 0 : playheadMs)
          }
          size="icon-sm"
          type="button"
        >
          {playing ? (
            <PauseIcon className="size-3.5 fill-current" />
          ) : (
            <PlayIcon className="ms-0.5 size-3.5 fill-current" />
          )}
        </Button>
        <div
          aria-label="Voice branch waveform scrubber"
          aria-valuemax={Math.round(props.durationMs)}
          aria-valuemin={0}
          aria-valuenow={Math.round(playheadMs)}
          className="flex h-7 flex-1 cursor-pointer items-center gap-[2px] rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={(event) => {
            const { left, width } = event.currentTarget.getBoundingClientRect();
            startFrom(
              ((event.clientX - left) / Math.max(1, width)) * props.durationMs
            );
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault();
              startFrom(playheadMs + (event.key === 'ArrowRight' ? 500 : -500));
            }
          }}
          role="slider"
          tabIndex={0}
        >
          {props.waveform.map((level, i) => (
            <span
              className={cn(
                'flex-1 rounded-full transition-colors duration-75',
                (i + 0.5) / props.waveform.length <= progress
                  ? 'bg-emerald-600 dark:bg-emerald-400'
                  : 'bg-muted-foreground/30'
              )}
              key={i}
              style={{ height: `${Math.round(4 + level * 18)}px` }}
            />
          ))}
        </div>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatVoiceDuration(
            playing || playheadMs > 0 ? playheadMs : props.durationMs
          )}
        </span>
      </div>

      <p className="mt-2 flex flex-wrap gap-x-0.5 text-[13px] leading-relaxed">
        {props.words.map((word) => {
          const isCurrent = word.index === activeWord;
          return (
            <button
              className={cn(
                'rounded-xs px-0.5 text-left text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
                isCurrent && 'bg-emerald-500/15 hover:bg-emerald-500/15'
              )}
              key={word.index}
              onClick={() => startFrom(word.startMs)}
              type="button"
            >
              {word.text}
            </button>
          );
        })}
      </p>

      <div className="mt-2 space-y-1 border-t pt-2">
        {props.docs.map((doc) => (
          <button
            aria-current={doc.docId === props.activeId ? 'page' : undefined}
            className="flex w-full items-start gap-2 rounded-lg bg-muted/45 px-2 py-1.5 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-emerald-500/8"
            key={doc.docId}
            onClick={() => props.onSelectDoc(doc.docId)}
            type="button"
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-foreground">
                {doc.name}
              </span>
              <span className="block text-muted-foreground">
                {doc.labels.join(', ')}
              </span>
            </span>
            <span className="shrink-0 rounded-full bg-emerald-500/12 px-1.5 font-medium text-emerald-700 dark:text-emerald-300">
              Merged
            </span>
          </button>
        ))}
      </div>
    </article>
  );
}

export function VoiceMergeReceipt(
  props: Readonly<{
    detail: string;
    ok: boolean;
    onDismiss: () => void;
    title: string;
  }>
) {
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-xl border py-2 ps-3 pe-1.5 text-xs leading-relaxed',
        props.ok
          ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-800 dark:text-emerald-300'
          : 'border-destructive/30 bg-destructive/5 text-destructive'
      )}
      data-slot="voice-merge-receipt"
      role="status"
    >
      {props.ok ? (
        <CheckIcon className="mt-0.5 size-3.5 shrink-0" />
      ) : (
        <XIcon className="mt-0.5 size-3.5 shrink-0" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{props.title}</span>
        {props.detail}
      </span>
      <Button
        aria-label="Dismiss"
        className="extend-touch-target shrink-0 hover:bg-transparent"
        onClick={props.onDismiss}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <XIcon />
      </Button>
    </div>
  );
}

export function VoiceNoteCard({
  highlightCurrent = true,
  note,
  onReveal,
}: Readonly<{
  highlightCurrent?: boolean;
  note: VoiceNoteRecord;
  onReveal: (changeId: string) => void;
}>) {
  const { activeId } = useActiveAuthored();
  const groups = useAuthoredGroups();
  const currentGroupId = highlightCurrent
    ? activeId && groups.some((group) => group.id === activeId)
      ? activeId
      : (groups[0]?.id ?? null)
    : null;
  const statuses = useEditorSelector(
    (editor) =>
      note.suggestions.map((suggestion) =>
        readVoiceSuggestionStatus(editor, suggestion)
      ),
    {
      dependsOn: ['document', 'authored'],
      equalityFn: (left, right) => left.join(',') === right.join(','),
    }
  );
  const [playing, setPlaying] = React.useState(false);
  const [playheadMs, setPlayheadMs] = React.useState(0);
  const originRef = React.useRef(0);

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
    const clamped = Math.max(0, Math.min(note.durationMs - 50, startMs));
    originRef.current = performance.now() - clamped;
    setPlayheadMs(clamped);
    setPlaying(true);
  };

  const activeWord =
    playing || playheadMs > 0 ? activeWordIndexAt(note.words, playheadMs) : -1;
  const progress =
    note.durationMs > 0 ? Math.min(1, playheadMs / note.durationMs) : 0;
  const speakingChangeIds =
    activeWord >= 0
      ? note.suggestions.flatMap((suggestion) =>
          activeWord >= suggestion.phraseStartWord &&
          activeWord <= suggestion.phraseEndWord
            ? suggestion.changeIds
            : []
        )
      : [];
  const speakingCss = speakingChangeIds
    .map((id) => {
      const escaped = id.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
      return `[data-slot="voice-suggestions-demo"] [data-editor-authored-change][data-editor-authored-groups~="${escaped}"]{background-color:color-mix(in oklab,var(--color-red-500) 20%,var(--background))!important;box-shadow:0 0 0 1.5px color-mix(in oklab,var(--color-red-500) 55%,transparent);border-radius:3px;}`;
    })
    .join('');

  return (
    <article
      className="rounded-xl border bg-background p-3 shadow-2xs"
      data-slot="voice-note-card"
      data-voice-note={note.id}
    >
      {speakingCss && <style data-voice-speaking-target>{speakingCss}</style>}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground">
          {targetIcon(note.target.kind)}
          <span className="truncate">{note.target.label}</span>
        </span>
        {note.badge && <SourceBadge>{note.badge}</SourceBadge>}
      </div>

      <div className="mt-2 flex items-center gap-2">
        <Button
          aria-label={playing ? 'Pause voice note' : 'Play voice note'}
          className="extend-touch-target size-7 rounded-full"
          data-slot="voice-play-button"
          onClick={() =>
            playing
              ? setPlaying(false)
              : startFrom(playheadMs >= note.durationMs - 80 ? 0 : playheadMs)
          }
          size="icon-sm"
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
          className="flex h-7 flex-1 cursor-pointer items-center gap-[2px] rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-slot="voice-waveform"
          onClick={(event) => {
            const { left, width } = event.currentTarget.getBoundingClientRect();
            startFrom(
              ((event.clientX - left) / Math.max(1, width)) * note.durationMs
            );
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault();
              startFrom(playheadMs + (event.key === 'ArrowRight' ? 500 : -500));
            }
          }}
          role="slider"
          tabIndex={0}
        >
          {note.waveform.map((level, i) => (
            <span
              className={cn(
                'flex-1 rounded-full transition-colors duration-75',
                (i + 0.5) / note.waveform.length <= progress
                  ? 'bg-red-500'
                  : 'bg-muted-foreground/30'
              )}
              key={i}
              style={{ height: `${Math.round(4 + level * 18)}px` }}
            />
          ))}
        </div>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatVoiceDuration(
            playing || playheadMs > 0 ? playheadMs : note.durationMs
          )}
        </span>
      </div>

      <p
        className="mt-2 flex flex-wrap gap-x-0.5 text-[13px] leading-relaxed"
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
                'rounded-xs px-0.5 text-left text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
                isCurrent && 'bg-red-500/15 hover:bg-red-500/15',
                linked &&
                  'underline decoration-muted-foreground/60 decoration-dotted underline-offset-3'
              )}
              data-active-word={isCurrent ? 'true' : undefined}
              data-word-index={word.index}
              key={word.index}
              onClick={() => {
                startFrom(word.startMs);
                if (linked) onReveal(linked.changeIds[0]);
              }}
              type="button"
            >
              {word.text}
            </button>
          );
        })}
      </p>

      {note.suggestions.length > 0 ? (
        <div
          className="mt-2 space-y-1 border-t pt-2"
          data-slot="voice-suggestion-list"
        >
          {note.suggestions.map((suggestion, i) => {
            const status = statuses[i] ?? 'undone';
            const pill = STATUS_PILLS[status];
            const isSpeaking =
              activeWord >= suggestion.phraseStartWord &&
              activeWord <= suggestion.phraseEndWord;
            const isCurrent =
              status === 'pending' &&
              currentGroupId !== null &&
              suggestion.changeIds.includes(currentGroupId);
            return (
              <button
                className={cn(
                  'flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start text-xs leading-relaxed transition-colors outline-none enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
                  isSpeaking
                    ? 'bg-red-500/12'
                    : isCurrent
                      ? 'bg-muted'
                      : 'bg-muted/45'
                )}
                data-current={isCurrent ? 'true' : undefined}
                data-speaking={isSpeaking ? 'true' : undefined}
                data-suggestion-status={status}
                data-voice-suggestion={suggestion.id}
                disabled={status !== 'pending'}
                key={suggestion.id}
                onClick={() => onReveal(suggestion.changeIds[0])}
                type="button"
              >
                <span className="min-w-0 flex-1 font-medium text-foreground">
                  {suggestion.label}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded-full px-1.5 font-medium',
                    pill.className
                  )}
                >
                  {pill.label}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
          Nothing new to change. Saved as a comment on {note.target.label}.
        </p>
      )}
    </article>
  );
}
