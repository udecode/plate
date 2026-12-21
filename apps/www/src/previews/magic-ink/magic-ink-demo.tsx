'use client';

import { cn } from 'cn';
import {
  BoldIcon,
  CheckIcon,
  EraserIcon,
  HeartIcon,
  ItalicIcon,
  MicIcon,
  MousePointer2Icon,
  Music2Icon,
  PauseIcon,
  PenToolIcon,
  PlayIcon,
  RotateCcwIcon,
  XIcon,
} from 'lucide-react';
import { BaseInkPlugin, type InkTool } from 'platejs/ink';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import {
  BoldPlugin,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  ItalicPlugin,
  toReactPlugin,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { UndoToolbarButton } from '@/registry/components/editor/history-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';

import * as M from './magic-ink-model';

type DockMode = 'edit' | 'erase' | 'ink' | 'magic';
const StudioCtx = React.createContext<{
  activeId: string | null;
  highlighted: ReadonlySet<string>;
  progress: number;
  toggleAudio: (id: string, sec: number, hz: number) => void;
}>({
  activeId: null,
  highlighted: new Set(),
  progress: 0,
  toggleAudio: () => undefined,
});

const SHELL_META: Record<M.PetShellColor, readonly [string, string]> = {
  amber: ['Amber', '#f59e0b'],
  mint: ['Mint', '#10b981'],
  purple: ['Purple', '#8b5cf6'],
  sky: ['Sky', '#0ea5e9'],
};
const SWATCHES: readonly M.PetShellColor[] = ['purple', 'amber', 'sky', 'mint'];
const DOCK_MODES = [
  ['edit', 'Edit', MousePointer2Icon, 'max-[360px]:hidden'],
  ['ink', 'Pen', PenToolIcon, undefined],
  ['magic', 'Magic', PlateAiIcon, undefined],
] as const;
const TOOLS: Record<Exclude<DockMode, 'edit'>, InkTool> = {
  erase: { size: 18, type: 'erase' },
  ink: { brush: M.PASSIVE_INK_BRUSH, type: 'draw' },
  magic: { brush: M.MAGIC_INK_BRUSH, type: 'draw' },
};
const DARK_PILL = 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950';
const IDLE_PILL = 'text-foreground/80 hover:bg-muted';
const FMT_BTN =
  'rounded-md data-[pressed=true]:bg-background data-[pressed=true]:text-foreground data-[pressed=true]:shadow-2xs';
const DOT_BG: React.CSSProperties = {
  backgroundImage:
    'radial-gradient(circle, rgba(120,113,108,0.16) 1px, transparent 1px)',
  backgroundSize: '20px 20px',
};
const fmtSec = (s: number) =>
  `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s)) % 60).padStart(2, '0')}`;
const modeOfTool = (t: InkTool | null): DockMode =>
  !t || (t.type !== 'erase' && t.type !== 'draw')
    ? 'edit'
    : t.type === 'erase'
      ? 'erase'
      : t.brush.color.toLowerCase() === M.MAGIC_INK_COLOR
        ? 'magic'
        : 'ink';
const toneVar = (c: string) => ({ '--tone': c }) as React.CSSProperties;

function AudioRow(p: {
  dense?: boolean;
  idleProgress?: number;
  name?: string;
  slot: string;
  suffix?: string;
  title?: React.ReactNode;
  track: M.AudioTrackSpec;
}) {
  const { activeId, progress, toggleAudio } = React.useContext(StudioCtx);
  const { dense, idleProgress = 0, slot, suffix = '', track } = p;
  const playing = activeId === track.id;
  const shownProgress = playing ? progress : idleProgress;
  const Icon = playing ? PauseIcon : PlayIcon;
  return (
    <div
      className={cn('flex items-center', dense ? 'gap-2' : 'gap-2.5')}
      style={toneVar(track.color)}
    >
      <button
        aria-label={`${playing ? 'Pause' : 'Play'} ${p.name ?? track.title}`}
        className={cn(
          'relative z-[55] grid shrink-0 cursor-pointer place-items-center rounded-full shadow-2xs transition-[color,background-color,transform] duration-150 active:scale-[0.97]',
          dense
            ? 'extend-touch-target size-7 bg-[var(--tone)] text-white hover:brightness-95'
            : playing
              ? 'size-8 bg-violet-100 text-violet-700 dark:bg-violet-950/75 dark:text-violet-300'
              : 'size-8 border border-input bg-muted/65 text-foreground hover:bg-muted'
        )}
        data-ink-passthrough=""
        data-slot={slot}
        type="button"
        onClick={() => toggleAudio(track.id, track.durationSec, track.freqHz)}
      >
        <Icon
          className={cn(
            'fill-current',
            !playing && 'ms-0.5',
            dense ? 'size-3' : 'size-3.5'
          )}
        />
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-1.5 text-xs">
          {p.title ?? (
            <span className="truncate font-medium text-foreground">
              {track.title}
            </span>
          )}
          <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
            {playing
              ? fmtSec(progress * track.durationSec)
              : `${fmtSec(track.durationSec)}${suffix}`}
          </span>
        </div>
        <div
          aria-hidden="true"
          className={cn(
            'flex items-center justify-between',
            dense ? 'mt-1 h-4 gap-[2px]' : 'mt-1.5 h-6 gap-[2px]'
          )}
        >
          {track.bars.map((h, i) => (
            <span
              className={cn(
                'shrink-0 rounded-full transition-colors',
                dense ? 'w-[2px]' : 'w-[2.5px] sm:w-[3px]',
                !dense && i % 2 === 1 && 'hidden sm:block',
                shownProgress > 0 && i / track.bars.length <= shownProgress
                  ? 'bg-[var(--tone)]'
                  : 'bg-stone-400/70 dark:bg-zinc-600'
              )}
              key={i}
              style={{ height: `${Math.max(18, h)}%` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

const MagicBlockPlugin = toReactPlugin(M.BaseMagicBlockPlugin);

function MagicBlockElement(props: EditorElementProps<typeof MagicBlockPlugin>) {
  const editor = useEditor();
  const hi = React.useContext(StudioCtx).highlighted.has(
    String(props.element.id ?? '')
  );
  const {
    fedCount = 1,
    kind,
    label = '',
    mood = 'idle',
    shellColor = 'mint',
    state = 'sketched',
  } = props.element;
  const [shellName, shellHex] = SHELL_META[shellColor];

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className={
        kind === 'story-slot'
          ? 'mt-4 mb-3 sm:mt-5 sm:mb-4'
          : kind === 'audio-rack'
            ? 'my-3 sm:my-4'
            : kind === 'pet'
              ? 'mt-3 sm:mt-4'
              : 'mb-2.5 sm:mb-3.5'
      }
    >
      {kind === 'pet' && (
        <div
          className={cn(
            'flex items-center justify-between gap-2.5 rounded-2xl border border-[color-mix(in_oklab,var(--tone)_45%,var(--border))] bg-[color-mix(in_oklab,var(--tone)_14%,var(--background))] px-3 py-2.5 shadow-xs transition-colors duration-300 select-none sm:gap-3 sm:px-4 sm:py-3',
            hi && 'ring-2 ring-violet-500/60 ring-offset-2'
          )}
          data-ink-box=""
          data-shell-color={shellColor}
          data-slot="magic-pet-card"
          style={toneVar(shellHex)}
        >
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-white/15 bg-[color-mix(in_oklab,var(--tone)_25%,#09090b)] text-[color-mix(in_oklab,var(--tone)_55%,white)] shadow-inner sm:size-11">
              <svg
                aria-hidden="true"
                className="size-6 sm:size-7"
                fill="currentColor"
                viewBox="0 0 24 24"
              >
                <path d="M8 5h8a1 1 0 0 1 1 1v1h1a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-1v1a1 1 0 0 1 1 1v1a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-2H9v2a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-1a1 1 0 0 1 1-1v-1H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1V6a1 1 0 0 1 1-1Z" />
                <path
                  d={`M8.5 10h2v2h-2zm5 0h2v2h-2zm${mood === 'happy' ? '-4 3h5' : '-3 3h3'}v1.5h-${mood === 'happy' ? '5' : '3'}z`}
                  fill="#09090b"
                />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold text-foreground">
                  Pocket Pet
                </span>
                <span
                  className="inline-flex h-5 items-center rounded-full border border-[color-mix(in_oklab,var(--tone)_45%,var(--border))] bg-[color-mix(in_oklab,var(--tone)_20%,var(--background))] px-1.5 text-xs font-medium text-[color-mix(in_oklab,var(--tone)_75%,var(--foreground))] sm:px-2"
                  data-slot="magic-pet-shell-badge"
                >
                  {shellName} shell
                </span>
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="inline-flex shrink-0 items-center gap-1"
                >
                  {SWATCHES.map((c) => (
                    <span
                      className={cn(
                        'size-2 rounded-full',
                        shellColor === c
                          ? 'ring-1 ring-zinc-900/70 ring-offset-1 dark:ring-white/80'
                          : 'opacity-65'
                      )}
                      key={c}
                      style={{ backgroundColor: SHELL_META[c][1] }}
                    />
                  ))}
                </span>
                <span className="truncate">Scribble on shell, then Run</span>
              </div>
            </div>
          </div>
          <button
            aria-label={`Feed Pocket Pet (${fedCount})`}
            className="relative z-[55] inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-background/90 px-2.5 text-xs font-medium text-[color-mix(in_oklab,var(--tone)_75%,var(--foreground))] shadow-2xs transition-[background-color,transform] duration-150 hover:bg-background active:scale-[0.97] sm:px-3"
            data-ink-passthrough=""
            data-pet-mood={mood}
            data-slot="magic-pet-feed"
            type="button"
            onClick={() => M.feedMagicPet(editor)}
          >
            <HeartIcon className="size-3.5 fill-current" />
            <span className="tabular-nums">{fedCount}</span>
          </button>
        </div>
      )}
      {kind === 'voice' && (
        <div
          className="flex flex-col gap-2 rounded-2xl border border-stone-200/90 bg-white/92 px-3.5 py-2.5 shadow-xs select-none sm:gap-2.5 sm:px-4 sm:py-3 dark:border-zinc-800 dark:bg-zinc-900/90"
          data-ink-box=""
          data-slot="magic-voice-card"
        >
          <AudioRow
            name="voice memo"
            slot="magic-voice-play"
            title={
              <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-foreground">
                <MicIcon className="size-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
                <span className="truncate">{M.VOICE_MEMO.title}</span>
              </span>
            }
            track={M.VOICE_MEMO}
          />
          <p className="line-clamp-2 text-xs leading-relaxed text-pretty text-muted-foreground">
            {M.VOICE_MEMO.transcript}
          </p>
        </div>
      )}
      {kind === 'story-slot' && (
        <div
          className="relative flex min-h-[128px] flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-violet-300/80 bg-violet-50/35 px-4 pt-8 pb-5 text-center select-none sm:min-h-[164px] sm:gap-2 sm:px-5 sm:pt-10 sm:pb-6 dark:border-violet-700/60 dark:bg-violet-950/15"
          data-ink-box=""
          data-slot="magic-story-slot"
        >
          <span
            className="text-2xl leading-tight font-medium text-violet-700 dark:text-violet-300"
            style={{ fontFamily: M.HANDWRITING_FONT }}
          >
            {label}
          </span>
          <p className="max-w-[30ch] text-xs leading-relaxed text-balance text-muted-foreground sm:max-w-none">
            <PlateAiIcon className="me-1.5 inline-block size-3.5 -translate-y-px align-middle text-violet-600 dark:text-violet-400" />
            Click Run to turn the voice memo into an editable Plate story
          </p>
        </div>
      )}
      {kind === 'audio-rack' && (
        <div
          className={cn(
            'rounded-2xl border px-3.5 py-3 transition-colors duration-300 select-none sm:px-4 sm:py-3.5',
            state === 'sketched'
              ? 'border-dashed border-stone-300/90 bg-stone-50/70 dark:border-zinc-700 dark:bg-zinc-900/40'
              : 'border-stone-200/90 bg-white/85 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/80',
            hi && 'ring-2 ring-violet-500/55 ring-offset-2'
          )}
          data-audio-state={state}
          data-ink-box=""
          data-slot="magic-audio-rack"
        >
          <div className="mb-2 flex flex-col gap-0.5 text-xs text-muted-foreground sm:mb-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-2">
            <span
              className={cn(
                'inline-flex items-center gap-1.5 font-medium whitespace-nowrap',
                state === 'sketched' &&
                  'text-base leading-snug text-stone-700 dark:text-zinc-300'
              )}
              style={
                state === 'sketched'
                  ? { fontFamily: M.HANDWRITING_FONT }
                  : undefined
              }
            >
              {state === 'materialized' && (
                <Music2Icon className="size-3.5 text-violet-600 dark:text-violet-400" />
              )}
              background music
            </span>
            <span>
              {state === 'sketched'
                ? 'Stroke across pills, then Run'
                : '3 playable tracks'}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-2.5">
            {M.AUDIO_TRACKS.map((t) =>
              state === 'sketched' ? (
                <div
                  className="flex h-10 items-center justify-between gap-1.5 rounded-full border-2 border-dashed border-stone-400/70 bg-white/65 px-2.5 text-stone-600 sm:h-12 dark:border-zinc-600 dark:bg-zinc-800/35 dark:text-zinc-300"
                  data-slot="magic-audio-sketch-pill"
                  key={t.id}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="grid size-5 shrink-0 place-items-center rounded-full border border-dashed border-stone-400/80 text-stone-400 dark:border-zinc-500 dark:text-zinc-500"
                    >
                      <PlayIcon className="ms-0.5 size-2 fill-current" />
                    </span>
                    <span
                      className="truncate py-0.5 text-[15px] leading-snug"
                      style={{ fontFamily: M.HANDWRITING_FONT }}
                    >
                      {t.title}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="flex shrink-0 items-end gap-[2px] opacity-55"
                  >
                    {t.bars.slice(0, 4).map((h, i) => (
                      <span
                        className="w-[2px] rounded-full bg-stone-400 dark:bg-zinc-500"
                        key={i}
                        style={{
                          height: `${Math.max(4, Math.round(h * 0.15))}px`,
                        }}
                      />
                    ))}
                  </span>
                </div>
              ) : (
                <div
                  className="rounded-xl border border-[color-mix(in_oklab,var(--tone)_30%,var(--border))] bg-[color-mix(in_oklab,var(--tone)_10%,var(--background))] px-2.5 py-2"
                  data-slot="magic-audio-card"
                  key={t.id}
                  style={toneVar(t.color)}
                >
                  <AudioRow dense slot="magic-audio-play" track={t} />
                </div>
              )
            )}
          </div>
        </div>
      )}
      {props.children}
    </EditorElement>
  );
}

const PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  InkPlugin.configure({ slots: { wrapContent: (p) => <InkContent {...p} /> } }),
  MagicBlockPlugin.configure({ component: MagicBlockElement }),
  M.BaseMagicHighlightPlugin,
];

function useAmbientAudio() {
  const [st, setSt] = React.useState<{ id: string | null; progress: number }>({
    id: null,
    progress: 0,
  });
  const ref = React.useRef<{
    ctx: AudioContext | null;
    osc: OscillatorNode | null;
    timer: number;
  }>({ ctx: null, osc: null, timer: 0 });
  const stop = React.useCallback(() => {
    window.clearInterval(ref.current.timer);
    try {
      ref.current.osc?.stop();
    } catch {
      // Oscillator already stopped.
    }
    ref.current.osc = null;
    setSt({ id: null, progress: 0 });
  }, []);
  React.useEffect(() => stop, [stop]);
  const toggleAudio = React.useCallback(
    (id: string, sec: number, hz: number) => {
      if (st.id === id) {
        stop();
        return;
      }
      stop();
      setSt({ id, progress: 0 });
      try {
        if (window.AudioContext) {
          const ctx = ref.current.ctx ?? new window.AudioContext();
          ref.current.ctx = ctx;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.value = hz;
          gain.gain.value = 0.025;
          osc.connect(gain).connect(ctx.destination);
          osc.start();
          ref.current.osc = osc;
        }
      } catch {
        // Headless browsers still animate progress.
      }
      const started = performance.now();
      const ms = Math.max(4000, Math.min(sec * 1000, 12_000));
      ref.current.timer = window.setInterval(() => {
        const p = (performance.now() - started) / ms;
        if (p >= 1) stop();
        else setSt({ id, progress: p });
      }, 60);
    },
    [st.id, stop]
  );
  return { activeId: st.id, progress: st.progress, toggleAudio };
}

function ActionChip(p: {
  action: M.MagicAction;
  bare?: boolean;
  onClear: () => void;
  onReplace: (key: string, val: string) => void;
  onRun: () => void;
  onShell: (c: M.PetShellColor) => void;
}) {
  const { action, bare } = p;
  const isRw = action.kind === 'rewrite-word';
  const isShell = action.kind === 'recolor-shell';
  const slot = isRw
    ? 'magic-rewrite-chip'
    : isShell
      ? 'magic-shell-chip'
      : 'magic-action-chip';
  const clearLabel = isRw
    ? `Clear ${action.fromWord} rewrite`
    : isShell
      ? 'Clear shell recolor'
      : `Clear ${action.label}`;
  return (
    <div
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-medium',
        bare
          ? 'text-foreground'
          : 'rounded-full border border-input bg-muted/45 py-0.5 ps-2.5 pe-1 text-foreground'
      )}
      data-magic-kind={!isRw && !isShell ? action.kind : undefined}
      data-rewrite-word={isRw ? action.key : undefined}
      data-slot={slot}
    >
      {isRw ? (
        <>
          <span className="line-through decoration-violet-500/80">
            {action.fromWord}
          </span>
          <span className="text-violet-500">→</span>
          <input
            aria-label={`Replace ${action.fromWord} with`}
            className="h-6 w-24 rounded-full border border-violet-300/80 bg-white px-2 text-base font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-violet-500/40 sm:text-xs dark:border-violet-700 dark:bg-zinc-900"
            data-slot="magic-rewrite-input"
            placeholder="word…"
            value={action.toWord}
            onChange={(e) => p.onReplace(action.key, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                p.onRun();
              }
            }}
          />
          <span className="text-violet-700 tabular-nums dark:text-violet-300">
            {action.count}×
          </span>
        </>
      ) : isShell ? (
        <>
          <span>Shell</span>
          <span className="inline-flex items-center gap-1">
            {SWATCHES.map((c) => (
              <button
                aria-label={`Shell color ${SHELL_META[c][0]}`}
                aria-pressed={action.targetColor === c}
                className={cn(
                  'size-3.5 rounded-full transition-transform',
                  action.targetColor === c &&
                    'scale-110 ring-1 ring-zinc-900/80 ring-offset-1 dark:ring-white/80'
                )}
                key={c}
                style={{ backgroundColor: SHELL_META[c][1] }}
                type="button"
                onClick={() => p.onShell(c)}
              />
            ))}
          </span>
        </>
      ) : (
        <button
          className="inline-flex cursor-pointer items-center gap-1.5 text-left"
          type="button"
          onClick={p.onRun}
        >
          <PlateAiIcon className="size-3 shrink-0 text-violet-600 dark:text-violet-400" />
          <span>{action.label}</span>
        </button>
      )}
      <button
        aria-label={clearLabel}
        className="extend-touch-target grid size-5 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        type="button"
        onClick={p.onClear}
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

function MagicInkSurface({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const audio = useAmbientAudio();
  const mode = modeOfTool(useViewStore(InkPlugin, (s) => s.tool));

  const [replacements, setReplacements] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [shellChoice, setShellChoice] = React.useState<M.PetShellColor>();
  const [statusPill, setStatusPill] = React.useState<string | null>(null);
  const [hintDismissed, setHintDismissed] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [hasRun, setHasRun] = React.useState(false);
  const [highlighted, setHighlighted] = React.useState<ReadonlySet<string>>(
    new Set()
  );
  const timers = React.useRef<number[]>([]);

  React.useEffect(
    () => () => {
      for (const id of timers.current) window.clearTimeout(id);
    },
    []
  );

  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin).api;
    ink.setTool(TOOLS.magic);
    ink.setFingerDraws(true);
    ink.setDigitizedMode('hide');
    let stop = false;
    let raf = 0;
    const retry = (n: number) => {
      if (!stop && !M.seedOpeningMagicArrow(editor) && n < 24) {
        raf = requestAnimationFrame(() => retry(n + 1));
      }
    };
    raf = requestAnimationFrame(() => retry(0));
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
    };
  }, [editor]);

  const {
    actions,
    audioSketched,
    hasMarcus,
    normalActive,
    petMint,
    storyLive,
  } = useEditorSelector(
    editor,
    (ed) => {
      const p1 = ed.read.nodes.byId('story-p1')?.node;
      const p1Text =
        p1 && 'children' in p1
          ? p1.children.map((c) => ('text' in c ? String(c.text) : '')).join('')
          : '';
      return {
        actions: M.classifyMagicMarks(ed, {
          replacements,
          shellColor: shellChoice,
        }),
        audioSketched: M.readAudioRackState(ed) === 'sketched',
        hasMarcus: /\bMarcus\b/i.test(p1Text),
        normalActive: !ed.read.marks()?.bold && !ed.read.marks()?.italic,
        petMint: M.readPetShellColor(ed) === 'mint',
        storyLive: !M.hasStorySlot(ed),
      };
    },
    {
      equalityFn: (a, b) =>
        a.audioSketched === b.audioSketched &&
        a.hasMarcus === b.hasMarcus &&
        a.normalActive === b.normalActive &&
        a.petMint === b.petMint &&
        a.storyLive === b.storyLive &&
        a.actions.map((x) => x.label + x.markIds.join(',')).join('|') ===
          b.actions.map((x) => x.label + x.markIds.join(',')).join('|'),
    }
  );

  const pendingRewriteWords = React.useMemo(
    () =>
      actions
        .filter(
          (a): a is Extract<M.MagicAction, { kind: 'rewrite-word' }> =>
            a.kind === 'rewrite-word'
        )
        .map((a) => a.fromWord),
    [actions]
  );
  React.useEffect(() => {
    editor
      .plugin(M.BaseMagicHighlightPlugin)
      .store.set('pendingWords', pendingRewriteWords);
  }, [editor, pendingRewriteWords]);

  const runnableCount = actions.filter(
    (a) => a.kind !== 'rewrite-word' || a.toWord.trim().length > 0
  ).length;
  const setMode = (next: DockMode) => {
    const ink = editor.plugin(InkPlugin).api;
    if (next === 'edit') {
      ink.setTool(null);
      return;
    }
    ink.setFingerDraws(true);
    ink.setTool(TOOLS[next]);
  };
  const ensureEdit = () => {
    if (mode !== 'edit') setMode('edit');
  };

  const runMagic = () => {
    if (running || runnableCount === 0) return;
    for (const id of timers.current) window.clearTimeout(id);
    setRunning(true);
    setStatusPill('Preparing assets for transformation');
    const snap = actions;
    timers.current = [
      window.setTimeout(() => {
        const out = M.executeMagicActions(editor, snap);
        setStatusPill(out.summary);
        setRunning(false);
        setHasRun(true);
        setReplacements({});
        setShellChoice(undefined);
        setHighlighted(new Set(out.highlightedBlockIds));
        editor
          .plugin(M.BaseMagicHighlightPlugin)
          .store.set('appliedWords', out.rewrittenWords);
        timers.current.push(
          window.setTimeout(() => setHighlighted(new Set()), 1100),
          window.setTimeout(() => setStatusPill(null), 1300),
          window.setTimeout(
            () =>
              editor
                .plugin(M.BaseMagicHighlightPlugin)
                .store.set('appliedWords', []),
            4000
          )
        );
      }, 320),
    ];
  };

  const studioCtx = React.useMemo(
    () => ({ ...audio, highlighted }),
    [audio, highlighted]
  );

  return (
    <StudioCtx.Provider value={studioCtx}>
      <div
        className="flex h-full min-h-0 flex-col bg-[#FAF9F6] text-stone-900 dark:bg-zinc-950 dark:text-zinc-100"
        data-magic-mode={mode}
        data-slot="magic-ink-demo"
      >
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-white/90 px-3 backdrop-blur-sm sm:px-4 dark:bg-zinc-900/90">
          <div className="flex min-w-0 items-center gap-2">
            <PlateAiIcon className="size-4 shrink-0 text-violet-600 dark:text-violet-400" />
            <span className="truncate text-sm font-semibold tracking-tight">
              Magic Ink
            </span>
          </div>
          <Toolbar className="gap-1">
            {storyLive && (
              <div
                aria-label="Text formatting"
                className="me-1 inline-flex items-center rounded-lg border bg-muted/45 p-0.5"
                data-slot="magic-format-bar"
                role="group"
              >
                <ToolbarButton
                  className={cn('h-6 px-2 text-xs font-medium', FMT_BTN)}
                  data-slot="magic-fmt-normal"
                  pressed={normalActive}
                  onClick={() => {
                    ensureEdit();
                    editor.update((tx) => {
                      tx.marks.remove('bold');
                      tx.marks.remove('italic');
                    });
                  }}
                >
                  Normal
                </ToolbarButton>
                <MarkToolbarButton
                  aria-label="Bold"
                  className={cn('size-6 px-0', FMT_BTN)}
                  data-slot="magic-fmt-bold"
                  plugin={BoldPlugin}
                  tooltip="Bold"
                  onClick={ensureEdit}
                >
                  <BoldIcon className="size-3.5" />
                </MarkToolbarButton>
                <MarkToolbarButton
                  aria-label="Italic"
                  className={cn('size-6 px-0', FMT_BTN)}
                  data-slot="magic-fmt-italic"
                  plugin={ItalicPlugin}
                  tooltip="Italic"
                  onClick={ensureEdit}
                >
                  <ItalicIcon className="size-3.5" />
                </MarkToolbarButton>
              </div>
            )}
            <UndoToolbarButton
              aria-label="Undo"
              className="extend-touch-target size-8 rounded-lg px-0 text-muted-foreground"
            />
            <ToolbarButton
              aria-label="Reset studio"
              className="extend-touch-target size-8 rounded-lg px-0 text-muted-foreground"
              tooltip="Reset studio"
              onClick={onReset}
            >
              <RotateCcwIcon className="size-3.5" />
            </ToolbarButton>
          </Toolbar>
        </header>

        <div
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          style={DOT_BG}
        >
          {running && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-30 animate-pulse bg-[radial-gradient(circle_at_50%_68%,rgba(124,58,237,0.22),rgba(139,92,246,0.08)_44%,transparent_72%)]"
              data-slot="magic-aura"
            />
          )}

          <EditorFrame className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-transparent">
            <EditorContainer className="bg-transparent">
              <Editor
                aria-label="Scribble Studio document"
                className="mx-auto max-w-2xl px-4 pt-3.5 pb-36 text-[16px] leading-[1.75] outline-none sm:px-8 sm:pt-6 sm:pb-40 [&_.editor-paragraph]:mb-3 [&_h3]:mt-2 [&_h3]:mb-2 [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:tracking-tight"
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>

          <div
            className="pointer-events-none absolute inset-x-0 bottom-3.5 z-40 flex flex-col items-center gap-2 px-3"
            data-ink-ui=""
          >
            {statusPill && (
              <div
                aria-live="polite"
                className="pointer-events-auto flex h-8 max-w-[min(348px,calc(100vw-24px))] items-center gap-1.5 rounded-full border border-input bg-background/95 ps-3 pe-1.5 text-xs font-medium text-foreground shadow-xs backdrop-blur-md"
                data-slot="magic-status-pill"
              >
                <PlateAiIcon
                  className={cn(
                    'size-3 shrink-0 text-violet-600 dark:text-violet-400',
                    running && 'animate-pulse'
                  )}
                />
                <span className="truncate">{statusPill}</span>
                <button
                  aria-label="Dismiss status"
                  className="extend-touch-target grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  type="button"
                  onClick={() => setStatusPill(null)}
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            )}

            {actions.length > 0 && (
              <div
                className={cn(
                  'pointer-events-auto flex max-w-[min(348px,calc(100vw-24px))] flex-wrap items-center justify-center gap-1.5 border border-input bg-background/95 shadow-xs backdrop-blur-md',
                  actions.length === 1
                    ? 'h-8 rounded-full ps-3 pe-1.5'
                    : 'rounded-2xl px-2.5 py-1.5'
                )}
                data-slot="magic-pending-bar"
              >
                {actions.map((action) => (
                  <ActionChip
                    action={action}
                    bare={actions.length === 1}
                    key={
                      action.kind === 'rewrite-word'
                        ? `rw:${action.key}`
                        : action.kind
                    }
                    onClear={() =>
                      editor.update((tx) =>
                        tx.plugin(BaseInkPlugin).remove(action.markIds)
                      )
                    }
                    onReplace={(k, v) =>
                      setReplacements((p) => ({ ...p, [k]: v }))
                    }
                    onRun={runMagic}
                    onShell={setShellChoice}
                  />
                ))}
              </div>
            )}

            {actions.length === 0 &&
              storyLive &&
              !statusPill &&
              !hintDismissed &&
              (hasMarcus || audioSketched || petMint) && (
                <div
                  className="pointer-events-auto flex max-w-[min(460px,calc(100vw-24px))] flex-wrap items-center justify-center gap-1 rounded-full border border-input bg-background/95 p-1 ps-2.5 text-xs shadow-xs backdrop-blur-md"
                  data-slot="magic-next-hint"
                >
                  <span className="inline-flex items-center gap-1 pe-1 font-medium text-muted-foreground">
                    <PlateAiIcon className="size-3 shrink-0 text-violet-600 dark:text-violet-400" />
                    <span className="hidden sm:inline">Draw or try</span>
                  </span>
                  {hasMarcus && (
                    <button
                      className="inline-flex h-6 cursor-pointer items-center rounded-full bg-violet-50 px-2.5 font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:bg-violet-950/60 dark:text-violet-300 dark:hover:bg-violet-950"
                      data-slot="magic-try-rewrite"
                      type="button"
                      onClick={() => {
                        setMode('magic');
                        M.sketchMagicCrossOut(editor, 'Marcus');
                      }}
                    >
                      Cross out “Marcus”
                    </button>
                  )}
                  {audioSketched && (
                    <button
                      className="inline-flex h-6 cursor-pointer items-center rounded-full bg-violet-50 px-2.5 font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:bg-violet-950/60 dark:text-violet-300 dark:hover:bg-violet-950"
                      data-slot="magic-try-audio"
                      type="button"
                      onClick={() => {
                        setMode('magic');
                        M.sketchMagicAudioInk(editor);
                      }}
                    >
                      Draw music
                    </button>
                  )}
                  {petMint && (
                    <button
                      className="inline-flex h-6 cursor-pointer items-center rounded-full bg-violet-50 px-2.5 font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:bg-violet-950/60 dark:text-violet-300 dark:hover:bg-violet-950"
                      data-slot="magic-try-pet"
                      type="button"
                      onClick={() => {
                        setMode('magic');
                        M.sketchMagicPetInk(editor);
                      }}
                    >
                      Recolor pet
                    </button>
                  )}
                  <button
                    aria-label="Dismiss tip"
                    className="extend-touch-target grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    type="button"
                    onClick={() => setHintDismissed(true)}
                  >
                    <XIcon className="size-3" />
                  </button>
                </div>
              )}

            <div
              aria-label="Magic Ink tools"
              className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full border border-stone-200/90 bg-white/95 p-1.5 shadow-lg backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/95"
              data-slot="magic-ink-dock"
              role="toolbar"
            >
              {DOCK_MODES.map(([id, label, Icon, hide]) => (
                <button
                  aria-pressed={mode === id}
                  className={cn(
                    'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors',
                    id === 'magic'
                      ? mode === 'magic'
                        ? 'bg-violet-100/90 text-violet-700 dark:bg-violet-950/75 dark:text-violet-300'
                        : 'text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/50'
                      : mode === id
                        ? DARK_PILL
                        : IDLE_PILL
                  )}
                  data-slot={`magic-mode-${id}`}
                  key={id}
                  type="button"
                  onClick={() => setMode(id)}
                >
                  <Icon className="size-3.5" />
                  <span className={hide}>{label}</span>
                </button>
              ))}
              <button
                aria-label="Erase"
                aria-pressed={mode === 'erase'}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors max-sm:size-8 max-sm:px-0',
                  mode === 'erase' ? DARK_PILL : IDLE_PILL
                )}
                data-slot="magic-mode-erase"
                title="Erase"
                type="button"
                onClick={() => setMode(mode === 'erase' ? 'magic' : 'erase')}
              >
                <EraserIcon className="size-3.5" />
                <span className="hidden sm:inline">Erase</span>
              </button>
              <span className="mx-0.5 h-5 w-px bg-border" />
              <button
                aria-label="Run Magic Ink"
                className={cn(
                  'inline-flex h-8 min-w-[82px] items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors',
                  runnableCount > 0
                    ? 'cursor-pointer bg-violet-600 text-white shadow-sm hover:bg-violet-700'
                    : 'cursor-default bg-muted text-muted-foreground',
                  running && 'opacity-65'
                )}
                data-slot="magic-play-button"
                disabled={running || runnableCount === 0}
                type="button"
                onClick={runMagic}
              >
                <PlateAiIcon className="size-3.5 shrink-0" />
                <span>Run</span>
                <span
                  className={cn(
                    'inline-flex size-4 shrink-0 items-center justify-center rounded-full text-xs tabular-nums',
                    runnableCount > 0
                      ? 'bg-white/25 text-white'
                      : hasRun
                        ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                        : 'bg-foreground/10 text-muted-foreground'
                  )}
                >
                  {runnableCount > 0 ? (
                    runnableCount
                  ) : hasRun ? (
                    <CheckIcon className="size-2.5 stroke-[2.5]" />
                  ) : (
                    0
                  )}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </StudioCtx.Provider>
  );
}

export default function MagicInkDemo() {
  const [key, setKey] = React.useState(0);
  return <MagicInkSession key={key} onReset={() => setKey((n) => n + 1)} />;
}

function MagicInkSession({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: M.createInitialMagicInkValue(),
    plugins: PLUGINS,
    userId: 'creator',
  });
  return (
    <EditorRoot editor={editor}>
      <MagicInkSurface onReset={onReset} />
    </EditorRoot>
  );
}
