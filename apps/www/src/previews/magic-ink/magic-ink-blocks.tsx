'use client';

import { cn } from 'cn';
import {
  HeartIcon,
  MicIcon,
  Music2Icon,
  PauseIcon,
  PlayIcon,
} from 'lucide-react';
import {
  EditorElement,
  type EditorElementProps,
  toReactPlugin,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  BaseMagicAudioRackPlugin,
  BaseMagicPetPlugin,
  BaseMagicStorySlotPlugin,
  BaseMagicVoicePlugin,
  feedMagicPet,
  HANDWRITING_FONT,
  type MagicAudioTrack,
  type PetShellColor,
} from './magic-ink-model';

type AudioPlaybackCtxValue = Readonly<{
  activeId: string | null;
  progress: number;
  toggle: (id: string, durationSec: number, freqHz: number) => void;
}>;

export const MagicAudioCtx = React.createContext<AudioPlaybackCtxValue>({
  activeId: null,
  progress: 0,
  toggle: () => undefined,
});

export const MagicHighlightCtx = React.createContext<ReadonlySet<string>>(
  new Set()
);

const SHELL_STYLES: Readonly<
  Record<
    PetShellColor,
    Readonly<{
      accent: string;
      badge: string;
      bg: string;
      label: string;
      screen: string;
    }>
  >
> = {
  amber: {
    accent: 'text-amber-700 dark:text-amber-300',
    badge:
      'border-amber-300 bg-amber-100/80 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200',
    bg: 'border-amber-300/80 bg-gradient-to-br from-amber-50 via-orange-50/70 to-amber-100/60 dark:border-amber-700/60 dark:from-amber-950/40 dark:to-zinc-900',
    label: 'Amber shell',
    screen: 'bg-amber-950/90 text-amber-200',
  },
  mint: {
    accent: 'text-emerald-700 dark:text-emerald-300',
    badge:
      'border-emerald-300 bg-emerald-100/80 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200',
    bg: 'border-emerald-300/80 bg-gradient-to-br from-emerald-50 via-teal-50/70 to-emerald-100/50 dark:border-emerald-700/60 dark:from-emerald-950/40 dark:to-zinc-900',
    label: 'Mint shell',
    screen: 'bg-emerald-950/90 text-emerald-200',
  },
  purple: {
    accent: 'text-violet-700 dark:text-violet-300',
    badge:
      'border-violet-300 bg-violet-100/90 text-violet-900 dark:border-violet-700 dark:bg-violet-950/70 dark:text-violet-200',
    bg: 'border-violet-400/80 bg-gradient-to-br from-violet-100/90 via-purple-50 to-fuchsia-100/60 dark:border-violet-600/70 dark:from-violet-950/60 dark:to-zinc-900',
    label: 'Purple shell',
    screen: 'bg-violet-950/95 text-violet-200',
  },
  sky: {
    accent: 'text-sky-700 dark:text-sky-300',
    badge:
      'border-sky-300 bg-sky-100/80 text-sky-900 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-200',
    bg: 'border-sky-300/80 bg-gradient-to-br from-sky-50 via-cyan-50/70 to-sky-100/50 dark:border-sky-700/60 dark:from-sky-950/40 dark:to-zinc-900',
    label: 'Sky shell',
    screen: 'bg-sky-950/90 text-sky-200',
  },
};

const TRACK_TONE_CLS: Readonly<
  Record<
    MagicAudioTrack['tone'],
    Readonly<{ bar: string; btn: string; card: string }>
  >
> = {
  indigo: {
    bar: 'bg-violet-500',
    btn: 'bg-violet-600 text-white hover:bg-violet-700',
    card: 'border-violet-200/90 bg-violet-50/65 dark:border-violet-800/60 dark:bg-violet-950/30',
  },
  rose: {
    bar: 'bg-rose-500',
    btn: 'bg-rose-600 text-white hover:bg-rose-700',
    card: 'border-rose-200/90 bg-rose-50/65 dark:border-rose-800/60 dark:bg-rose-950/30',
  },
  teal: {
    bar: 'bg-teal-500',
    btn: 'bg-teal-600 text-white hover:bg-teal-700',
    card: 'border-teal-200/90 bg-teal-50/65 dark:border-teal-800/60 dark:bg-teal-950/30',
  },
};

const VOICE_BARS = [
  24, 48, 34, 68, 86, 52, 74, 42, 90, 62, 38, 78, 56, 44, 82, 64, 36, 70, 50,
  30, 60, 46, 26, 40,
] as const;

const fmtSec = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const MagicPetPlugin = toReactPlugin(BaseMagicPetPlugin);
const MagicVoicePlugin = toReactPlugin(BaseMagicVoicePlugin);
const MagicStorySlotPlugin = toReactPlugin(BaseMagicStorySlotPlugin);
const MagicAudioRackPlugin = toReactPlugin(BaseMagicAudioRackPlugin);

function MagicPetElement(props: EditorElementProps<typeof MagicPetPlugin>) {
  const editor = useEditor();
  const highlighted = React.useContext(MagicHighlightCtx).has(
    String(props.element.id ?? '')
  );
  const { fedCount, mood, shellColor } = props.element.pet;
  const style = SHELL_STYLES[shellColor];

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="mb-3"
    >
      <div
        className={cn(
          'flex items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 shadow-xs transition-colors duration-300 select-none',
          style.bg,
          highlighted && 'ring-2 ring-violet-500/60 ring-offset-2'
        )}
        data-ink-box=""
        data-shell-color={shellColor}
        data-slot="magic-pet-card"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={cn(
              'grid size-11 shrink-0 place-items-center rounded-xl border border-white/15 shadow-inner',
              style.screen
            )}
          >
            <svg
              aria-hidden="true"
              className="size-7"
              fill="currentColor"
              viewBox="0 0 24 24"
            >
              <rect height="3" rx="1" width="10" x="7" y="5" />
              <rect height="8" rx="2" width="14" x="5" y="7" />
              <rect fill="#09090b" height="2" width="2" x="8.5" y="10" />
              <rect fill="#09090b" height="2" width="2" x="13.5" y="10" />
              <rect
                fill="#09090b"
                height="1.5"
                width={mood === 'happy' ? '5' : '3'}
                x={mood === 'happy' ? '9.5' : '10.5'}
                y="13"
              />
              <rect height="3" rx="1" width="3" x="6" y="16" />
              <rect height="3" rx="1" width="3" x="15" y="16" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-semibold text-foreground">
                Pocket Pet
              </span>
              <span
                className={cn(
                  'inline-flex h-5 items-center rounded-full border px-2 text-xs font-medium',
                  style.badge
                )}
                data-slot="magic-pet-shell-badge"
              >
                {style.label}
              </span>
            </div>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              Draw violet Magic ink over this shell to recolor it
            </p>
          </div>
        </div>
        <button
          className={cn(
            'relative z-10 inline-flex h-7 shrink-0 items-center gap-1 rounded-full border bg-background/85 px-2.5 text-xs font-medium shadow-2xs transition-colors hover:bg-background',
            style.accent
          )}
          data-ink-ui=""
          data-slot="magic-pet-feed"
          type="button"
          onClick={() => feedMagicPet(editor)}
        >
          <HeartIcon className="size-3 fill-current" />
          <span className="tabular-nums">{fedCount}</span>
        </button>
      </div>
      {props.children}
    </EditorElement>
  );
}

function MagicVoiceElement(props: EditorElementProps<typeof MagicVoicePlugin>) {
  const audio = React.useContext(MagicAudioCtx);
  const { durationSec, title, transcript } = props.element.voice;
  const playing = audio.activeId === 'voice-memo';

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="mb-3"
    >
      <div
        className="flex flex-col gap-2 rounded-2xl border border-stone-200/90 bg-white/90 px-3.5 py-2.5 shadow-xs select-none dark:border-zinc-800 dark:bg-zinc-900/90"
        data-ink-box=""
        data-slot="magic-voice-card"
      >
        <div className="flex items-center gap-2.5">
          <button
            aria-label={playing ? 'Pause voice memo' : 'Play voice memo'}
            className="relative z-10 grid size-8 shrink-0 place-items-center rounded-full bg-zinc-900 text-white shadow-xs transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
            data-ink-ui=""
            data-slot="magic-voice-play"
            type="button"
            onClick={() => audio.toggle('voice-memo', durationSec, 246.94)}
          >
            {playing ? (
              <PauseIcon className="size-3.5 fill-current" />
            ) : (
              <PlayIcon className="ms-0.5 size-3.5 fill-current" />
            )}
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
                <MicIcon className="size-3 shrink-0 text-violet-600 dark:text-violet-400" />
                <span className="truncate">{title}</span>
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                {playing
                  ? fmtSec(audio.progress * durationSec)
                  : `${Math.floor(durationSec / 60)}:${Math.floor(durationSec % 60)}.21`}
              </span>
            </div>
            <div
              aria-hidden="true"
              className="mt-1.5 flex h-5 items-end gap-[3px]"
            >
              {VOICE_BARS.map((h, i) => {
                const filled =
                  playing && i / VOICE_BARS.length <= audio.progress;
                return (
                  <span
                    className={cn(
                      'flex-1 rounded-full transition-colors',
                      filled
                        ? 'bg-violet-600 dark:bg-violet-400'
                        : 'bg-stone-300/90 dark:bg-zinc-700'
                    )}
                    key={i}
                    style={{ height: `${Math.max(22, h)}%` }}
                  />
                );
              })}
            </div>
          </div>
        </div>
        <p className="truncate text-xs text-muted-foreground">{transcript}</p>
      </div>
      {props.children}
    </EditorElement>
  );
}

function MagicStorySlotElement(
  props: EditorElementProps<typeof MagicStorySlotPlugin>
) {
  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="my-3"
    >
      <div
        className="flex min-h-[126px] flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-violet-300/80 bg-violet-50/35 px-4 py-6 text-center select-none dark:border-violet-700/60 dark:bg-violet-950/15"
        data-ink-box=""
        data-slot="magic-story-slot"
      >
        <span
          className="text-2xl font-medium text-violet-700 dark:text-violet-300"
          style={{ fontFamily: HANDWRITING_FONT }}
        >
          {props.element.label}
        </span>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <PlateAiIcon className="size-3.5 text-violet-600 dark:text-violet-400" />
          Press Play to turn the voice memo into an editable Plate story
        </span>
      </div>
      {props.children}
    </EditorElement>
  );
}

function MagicAudioRackElement(
  props: EditorElementProps<typeof MagicAudioRackPlugin>
) {
  const audio = React.useContext(MagicAudioCtx);
  const highlighted = React.useContext(MagicHighlightCtx).has(
    String(props.element.id ?? '')
  );
  const { state, tracks } = props.element.rack;

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="mt-4"
    >
      <div
        className={cn(
          'rounded-2xl border px-3.5 py-3 transition-colors duration-300 select-none',
          state === 'sketched'
            ? 'border-dashed border-stone-300/90 bg-stone-50/70 dark:border-zinc-700 dark:bg-zinc-900/40'
            : 'border-stone-200/90 bg-white/85 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/80',
          highlighted && 'ring-2 ring-violet-500/55 ring-offset-2'
        )}
        data-audio-state={state}
        data-ink-box=""
        data-slot="magic-audio-rack"
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground',
              state === 'sketched' &&
                'text-base text-stone-700 dark:text-zinc-300'
            )}
            style={
              state === 'sketched'
                ? { fontFamily: HANDWRITING_FONT }
                : undefined
            }
          >
            {state === 'materialized' && (
              <Music2Icon className="size-3.5 text-violet-600 dark:text-violet-400" />
            )}
            background music
          </span>
          <span className="text-xs text-muted-foreground">
            {state === 'sketched'
              ? 'Draw Magic ink across pills & press Play'
              : '3 playable tracks'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {tracks.map((track) => {
            if (state === 'sketched') {
              return (
                <div
                  className="flex h-11 items-center justify-center rounded-full border-2 border-dashed border-stone-400/75 bg-white/55 px-3 text-stone-600 dark:border-zinc-600 dark:bg-zinc-800/35 dark:text-zinc-300"
                  data-slot="magic-audio-sketch-pill"
                  key={track.id}
                >
                  <span
                    className="truncate text-base"
                    style={{ fontFamily: HANDWRITING_FONT }}
                  >
                    {track.title}
                  </span>
                </div>
              );
            }

            const playing = audio.activeId === track.id;
            const tone = TRACK_TONE_CLS[track.tone];

            return (
              <div
                className={cn(
                  'flex items-center gap-2 rounded-xl border px-2.5 py-2',
                  tone.card
                )}
                data-slot="magic-audio-card"
                key={track.id}
              >
                <button
                  aria-label={
                    playing ? `Pause ${track.title}` : `Play ${track.title}`
                  }
                  className={cn(
                    'relative z-10 grid size-7 shrink-0 place-items-center rounded-full shadow-2xs transition-colors',
                    tone.btn
                  )}
                  data-ink-ui=""
                  data-slot="magic-audio-play"
                  type="button"
                  onClick={() =>
                    audio.toggle(track.id, track.durationSec, track.freqHz)
                  }
                >
                  {playing ? (
                    <PauseIcon className="size-3 fill-current" />
                  ) : (
                    <PlayIcon className="ms-0.5 size-3 fill-current" />
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1 text-xs">
                    <span className="truncate font-medium text-foreground">
                      {track.title}
                    </span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                      {playing
                        ? fmtSec(audio.progress * track.durationSec)
                        : fmtSec(track.durationSec)}
                    </span>
                  </div>
                  <div
                    aria-hidden="true"
                    className="mt-1 flex h-3.5 items-end gap-[2px]"
                  >
                    {track.bars.map((h, i) => {
                      const filled =
                        playing && i / track.bars.length <= audio.progress;
                      return (
                        <span
                          className={cn(
                            'flex-1 rounded-full transition-colors',
                            filled
                              ? tone.bar
                              : 'bg-stone-300/90 dark:bg-zinc-700'
                          )}
                          key={i}
                          style={{ height: `${Math.max(24, h)}%` }}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

export const MagicInkBlocksKit = [
  MagicPetPlugin.configure({ component: MagicPetElement }),
  MagicVoicePlugin.configure({ component: MagicVoiceElement }),
  MagicStorySlotPlugin.configure({ component: MagicStorySlotElement }),
  MagicAudioRackPlugin.configure({ component: MagicAudioRackElement }),
];
