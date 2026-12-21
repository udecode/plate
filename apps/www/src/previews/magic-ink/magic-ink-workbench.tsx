'use client';

import { cn } from 'cn';
import {
  BoldIcon,
  EraserIcon,
  ItalicIcon,
  MousePointer2Icon,
  PenToolIcon,
  PlayIcon,
  RotateCcwIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { BaseInkPlugin, type InkTool } from 'platejs/ink';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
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
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  MagicAudioCtx,
  MagicHighlightCtx,
  MagicInkBlocksKit,
} from './magic-ink-blocks';
import * as M from './magic-ink-model';

type DockMode = 'edit' | 'erase' | 'ink' | 'magic';

const SHELL_SWATCHES: ReadonlyArray<
  readonly [M.PetShellColor, string, string]
> = [
  ['purple', 'bg-violet-500', 'Purple'],
  ['amber', 'bg-amber-500', 'Amber'],
  ['sky', 'bg-sky-500', 'Sky'],
  ['mint', 'bg-emerald-500', 'Mint'],
];

const ICON_BTN =
  'extend-touch-target inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-35';
const DOCK_PILL =
  'inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium';
const IDLE_PILL = 'text-foreground/80 hover:bg-muted';

function useAmbientAudio() {
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [progress, setProgress] = React.useState(0);
  const audioRef = React.useRef<{
    ctx: AudioContext | null;
    osc: OscillatorNode | null;
    raf: number;
  }>({ ctx: null, osc: null, raf: 0 });

  const stop = React.useCallback(() => {
    cancelAnimationFrame(audioRef.current.raf);
    try {
      audioRef.current.osc?.stop();
    } catch {
      // Oscillator already stopped.
    }
    audioRef.current.osc = null;
    setActiveId(null);
    setProgress(0);
  }, []);

  React.useEffect(() => stop, [stop]);

  const toggle = React.useCallback(
    (id: string, durationSec: number, freqHz: number) => {
      if (activeId === id) {
        stop();
        return;
      }
      stop();
      setActiveId(id);
      setProgress(0);
      try {
        const AudioCtx =
          window.AudioContext ||
          (
            window as Window & {
              webkitAudioContext?: typeof AudioContext;
            }
          ).webkitAudioContext;
        if (AudioCtx) {
          const ctx = audioRef.current.ctx ?? new AudioCtx();
          audioRef.current.ctx = ctx;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          const filter = ctx.createBiquadFilter();
          osc.type = 'triangle';
          osc.frequency.value = freqHz;
          filter.type = 'lowpass';
          filter.frequency.value = 680;
          gain.gain.value = 0.03;
          osc.connect(filter);
          filter.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          audioRef.current.osc = osc;
        }
      } catch {
        // Headless or blocked Web Audio still animates playback progress.
      }
      const started = performance.now();
      const durationMs = Math.max(4000, Math.min(durationSec * 1000, 12_000));
      const tick = (now: number) => {
        const next = (now - started) / durationMs;
        if (next >= 1) {
          stop();
          return;
        }
        setProgress(next);
        audioRef.current.raf = requestAnimationFrame(tick);
      };
      audioRef.current.raf = requestAnimationFrame(tick);
    },
    [activeId, stop]
  );

  return React.useMemo(
    () => ({ activeId, progress, toggle }),
    [activeId, progress, toggle]
  );
}

const MAGIC_INK_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  InkPlugin.configure({
    slots: {
      wrapContent: (p) => <InkContent {...p} />,
    },
  }),
  ...MagicInkBlocksKit,
];

const modeOfTool = (tool: InkTool | null): DockMode => {
  if (!tool) return 'edit';
  if (tool.type === 'erase') return 'erase';
  if (tool.type !== 'draw') return 'edit';
  return tool.brush.color.toLowerCase() === M.MAGIC_INK_COLOR ? 'magic' : 'ink';
};

function MagicInkSurface({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const audio = useAmbientAudio();
  const { canUndo, undo } = useEditorHistory();
  const tool = useViewStore(InkPlugin, (s) => s.tool);
  const mode = modeOfTool(tool);

  const [replacements, setReplacements] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [shellChoice, setShellChoice] = React.useState<
    M.PetShellColor | undefined
  >(undefined);
  const [statusPill, setStatusPill] = React.useState<string | null>(null);
  const [running, setRunning] = React.useState(false);
  const [highlightedIds, setHighlightedIds] = React.useState<
    ReadonlySet<string>
  >(new Set());
  const timersRef = React.useRef<number[]>([]);

  const clearTimers = React.useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  }, []);

  React.useEffect(() => clearTimers, [clearTimers]);

  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin).api;
    ink.setTool(M.MAGIC_INK_TOOL);
    ink.setFingerDraws(true);
    ink.setDigitizedMode('hide');

    let stop = false;
    let tries = 0;
    let raf = 0;
    const tick = () => {
      if (!stop && !M.seedOpeningMagicArrow(editor) && tries < 24) {
        tries += 1;
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
    };
  }, [editor]);

  const baseActions = useEditorSelector(
    editor,
    (ed) => M.classifyMagicMarks(ed),
    {
      equalityFn: (a, b) =>
        a.length === b.length &&
        a.every(
          (item, i) =>
            item.kind === b[i]?.kind &&
            item.label === b[i]?.label &&
            item.markIds.join(',') === b[i]?.markIds.join(',')
        ),
    }
  );

  const actions = React.useMemo(
    () =>
      baseActions.map((action) => {
        if (action.kind === 'rewrite-word') {
          const override = replacements[action.key];
          if (override === undefined) return action;
          return {
            ...action,
            label: override
              ? `${action.fromWord} → ${override}`
              : `Rewrite ${action.fromWord}`,
            toWord: override,
          };
        }
        if (action.kind === 'recolor-shell' && shellChoice) {
          return {
            ...action,
            label: `Make shell ${shellChoice}`,
            targetColor: shellChoice,
          };
        }
        return action;
      }),
    [baseActions, replacements, shellChoice]
  );

  const { boldActive, italicActive, storyLive } = useEditorSelector(
    editor,
    (ed) => {
      const marks = ed.read.marks();
      return {
        boldActive: Boolean(marks?.bold),
        italicActive: Boolean(marks?.italic),
        storyLive: !M.hasStorySlot(ed),
      };
    },
    {
      equalityFn: (a, b) =>
        a.boldActive === b.boldActive &&
        a.italicActive === b.italicActive &&
        a.storyLive === b.storyLive,
    }
  );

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
    ink.setTool(
      next === 'magic'
        ? M.MAGIC_INK_TOOL
        : next === 'ink'
          ? M.PASSIVE_INK_TOOL
          : M.MAGIC_ERASER_TOOL
    );
  };

  const clearActionMarks = (markIds: readonly string[]) => {
    if (markIds.length === 0) return;
    editor.update((tx) => tx.plugin(BaseInkPlugin).remove(markIds));
  };

  const applyInlineMark = (mark: 'bold' | 'italic' | 'normal') => {
    if (mode !== 'edit') setMode('edit');
    editor.update((tx) => {
      if (mark === 'normal') {
        tx.marks.remove('bold');
        tx.marks.remove('italic');
        return;
      }
      if (editor.read.marks()?.[mark]) tx.marks.remove(mark);
      else tx.marks.add(mark, true);
    });
  };

  const runMagic = () => {
    if (running || runnableCount === 0) return;
    clearTimers();
    setRunning(true);
    setStatusPill('Preparing assets for transformation');

    const snapshot = actions;
    const t1 = window.setTimeout(() => {
      const outcome = M.executeMagicActions(editor, snapshot);
      setStatusPill(outcome.summary);
      setRunning(false);
      setReplacements({});
      setShellChoice(undefined);
      setHighlightedIds(new Set(outcome.highlightedBlockIds));

      const t2 = window.setTimeout(() => {
        setHighlightedIds(new Set());
      }, 1100);
      const t3 = window.setTimeout(() => {
        setStatusPill(null);
      }, 2200);
      timersRef.current.push(t2, t3);
    }, 320);
    timersRef.current.push(t1);
  };

  return (
    <MagicAudioCtx.Provider value={audio}>
      <MagicHighlightCtx.Provider value={highlightedIds}>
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

            <div className="flex items-center gap-1">
              {storyLive && (
                <div
                  aria-label="Text formatting"
                  className="me-1 inline-flex items-center rounded-lg border bg-muted/45 p-0.5"
                  data-slot="magic-format-bar"
                  role="group"
                >
                  <button
                    aria-pressed={!boldActive && !italicActive}
                    className={cn(
                      'h-6 rounded-md px-2 text-xs font-medium',
                      !boldActive && !italicActive
                        ? 'bg-background text-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                    data-slot="magic-fmt-normal"
                    type="button"
                    onClick={() => applyInlineMark('normal')}
                  >
                    Normal
                  </button>
                  <button
                    aria-label="Bold"
                    aria-pressed={boldActive}
                    className={cn(
                      'grid size-6 place-items-center rounded-md text-xs font-bold',
                      boldActive
                        ? 'bg-background text-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                    data-slot="magic-fmt-bold"
                    type="button"
                    onClick={() => applyInlineMark('bold')}
                  >
                    <BoldIcon className="size-3.5" />
                  </button>
                  <button
                    aria-label="Italic"
                    aria-pressed={italicActive}
                    className={cn(
                      'grid size-6 place-items-center rounded-md text-xs italic',
                      italicActive
                        ? 'bg-background text-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                    data-slot="magic-fmt-italic"
                    type="button"
                    onClick={() => applyInlineMark('italic')}
                  >
                    <ItalicIcon className="size-3.5" />
                  </button>
                </div>
              )}
              <button
                aria-label="Undo"
                className={ICON_BTN}
                disabled={!canUndo}
                type="button"
                onClick={() => undo()}
              >
                <Undo2Icon className="size-3.5" />
              </button>
              <button
                aria-label="Reset studio"
                className={ICON_BTN}
                type="button"
                onClick={onReset}
              >
                <RotateCcwIcon className="size-3.5" />
              </button>
            </div>
          </header>

          <div
            className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
            style={{
              backgroundImage:
                'radial-gradient(circle, rgba(120,113,108,0.16) 1px, transparent 1px)',
              backgroundSize: '20px 20px',
            }}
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
                  className="mx-auto max-w-2xl px-4 pt-5 pb-36 text-[16px] leading-[1.75] outline-none sm:px-8 [&_.editor-paragraph]:mb-3 [&_h3]:mt-2 [&_h3]:mb-2 [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:tracking-tight"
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
                  className="pointer-events-none flex max-w-full items-center gap-2 rounded-full border border-violet-400/35 bg-zinc-950/92 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md"
                  data-slot="magic-status-pill"
                >
                  <span
                    className={cn(
                      'size-2 shrink-0 rounded-full bg-violet-400',
                      running && 'animate-ping'
                    )}
                  />
                  <span className="truncate">{statusPill}</span>
                </div>
              )}
              {actions.length > 0 && (
                <div
                  className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-violet-300/80 bg-white/95 px-2.5 py-1.5 shadow-md backdrop-blur-md dark:border-violet-700/70 dark:bg-zinc-900/95"
                  data-slot="magic-pending-bar"
                >
                  {actions.map((action) => {
                    if (action.kind === 'rewrite-word') {
                      return (
                        <div
                          className="inline-flex items-center gap-1.5 rounded-full border border-violet-300/80 bg-violet-50/90 py-0.5 ps-2.5 pe-1 text-xs dark:border-violet-700/70 dark:bg-violet-950/60"
                          data-rewrite-word={action.key}
                          data-slot="magic-rewrite-chip"
                          key={`rw:${action.key}`}
                        >
                          <span className="font-medium text-violet-900 line-through decoration-violet-500/80 dark:text-violet-200">
                            {action.fromWord}
                          </span>
                          <span className="text-violet-500">→</span>
                          <input
                            aria-label={`Replace ${action.fromWord} with`}
                            className="h-6 w-24 rounded-full border border-violet-300/80 bg-white px-2 text-base font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-violet-500/40 sm:text-xs dark:border-violet-700 dark:bg-zinc-900"
                            data-slot="magic-rewrite-input"
                            placeholder="word…"
                            value={action.toWord}
                            onChange={(e) =>
                              setReplacements((prev) => ({
                                ...prev,
                                [action.key]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                runMagic();
                              }
                            }}
                          />
                          <span className="text-xs font-medium text-violet-700 tabular-nums dark:text-violet-300">
                            {action.count}×
                          </span>
                          <button
                            aria-label={`Clear ${action.fromWord} rewrite`}
                            className="extend-touch-target grid size-5 place-items-center rounded-full text-violet-700 hover:bg-violet-200/70 dark:text-violet-300"
                            type="button"
                            onClick={() => clearActionMarks(action.markIds)}
                          >
                            <XIcon className="size-3" />
                          </button>
                        </div>
                      );
                    }

                    if (action.kind === 'recolor-shell') {
                      return (
                        <div
                          className="inline-flex items-center gap-1.5 rounded-full border border-violet-300/80 bg-violet-50/90 py-0.5 ps-2.5 pe-1 text-xs dark:border-violet-700/70 dark:bg-violet-950/60"
                          data-slot="magic-shell-chip"
                          key="recolor-shell"
                        >
                          <span className="font-medium text-violet-900 dark:text-violet-200">
                            Shell
                          </span>
                          <span className="inline-flex items-center gap-1">
                            {SHELL_SWATCHES.map(([color, bg, label]) => (
                              <button
                                aria-label={`Shell color ${label}`}
                                aria-pressed={action.targetColor === color}
                                className={cn(
                                  'size-3.5 rounded-full transition-transform',
                                  bg,
                                  action.targetColor === color &&
                                    'scale-110 ring-1 ring-zinc-900/80 ring-offset-1 dark:ring-white/80'
                                )}
                                key={color}
                                type="button"
                                onClick={() => setShellChoice(color)}
                              />
                            ))}
                          </span>
                          <button
                            aria-label="Clear shell recolor"
                            className="extend-touch-target grid size-5 place-items-center rounded-full text-violet-700 hover:bg-violet-200/70 dark:text-violet-300"
                            type="button"
                            onClick={() => clearActionMarks(action.markIds)}
                          >
                            <XIcon className="size-3" />
                          </button>
                        </div>
                      );
                    }

                    return (
                      <div
                        className="inline-flex items-center gap-1.5 rounded-full border border-violet-300/80 bg-violet-50/90 py-0.5 ps-2.5 pe-1 text-xs font-medium text-violet-900 dark:border-violet-700/70 dark:bg-violet-950/60 dark:text-violet-200"
                        data-magic-kind={action.kind}
                        data-slot="magic-action-chip"
                        key={action.kind}
                      >
                        <PlateAiIcon className="size-3 text-violet-600 dark:text-violet-400" />
                        <span>{action.label}</span>
                        <button
                          aria-label={`Clear ${action.label}`}
                          className="extend-touch-target grid size-5 place-items-center rounded-full text-violet-700 hover:bg-violet-200/70 dark:text-violet-300"
                          type="button"
                          onClick={() => clearActionMarks(action.markIds)}
                        >
                          <XIcon className="size-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div
                aria-label="Magic Ink tools"
                className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full border border-stone-200/90 bg-white/95 p-1.5 shadow-lg backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/95"
                data-slot="magic-ink-dock"
                role="toolbar"
              >
                <button
                  aria-pressed={mode === 'edit'}
                  className={cn(
                    DOCK_PILL,
                    mode === 'edit'
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : IDLE_PILL
                  )}
                  data-slot="magic-mode-edit"
                  type="button"
                  onClick={() => setMode('edit')}
                >
                  <MousePointer2Icon className="size-3.5" />
                  <span className="max-[360px]:hidden">Edit</span>
                </button>
                <button
                  aria-pressed={mode === 'ink'}
                  className={cn(
                    DOCK_PILL,
                    mode === 'ink'
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : IDLE_PILL
                  )}
                  data-slot="magic-mode-ink"
                  type="button"
                  onClick={() => setMode('ink')}
                >
                  <PenToolIcon className="size-3.5" />
                  <span>Ink</span>
                </button>
                <button
                  aria-pressed={mode === 'magic'}
                  className={cn(
                    DOCK_PILL,
                    mode === 'magic'
                      ? 'bg-violet-600 text-white shadow-xs'
                      : 'text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/50'
                  )}
                  data-slot="magic-mode-magic"
                  type="button"
                  onClick={() => setMode('magic')}
                >
                  <PlateAiIcon className="size-3.5" />
                  <span>Magic</span>
                </button>
                <button
                  aria-label="Eraser"
                  aria-pressed={mode === 'erase'}
                  className={cn(
                    'grid size-8 place-items-center rounded-full transition-colors',
                    mode === 'erase'
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : IDLE_PILL
                  )}
                  data-slot="magic-mode-erase"
                  type="button"
                  onClick={() => setMode(mode === 'erase' ? 'magic' : 'erase')}
                >
                  <EraserIcon className="size-3.5" />
                </button>

                <span className="mx-0.5 h-5 w-px bg-border" />

                <button
                  aria-label="Run Magic Ink"
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold disabled:opacity-40',
                    runnableCount > 0
                      ? 'bg-violet-600 text-white shadow-sm hover:bg-violet-700'
                      : 'bg-muted text-muted-foreground'
                  )}
                  data-slot="magic-play-button"
                  disabled={running || runnableCount === 0}
                  type="button"
                  onClick={runMagic}
                >
                  <PlayIcon className="size-3 fill-current" />
                  <span>Play</span>
                  {runnableCount > 0 && (
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white/25 px-1 text-xs tabular-nums">
                      {runnableCount}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      </MagicHighlightCtx.Provider>
    </MagicAudioCtx.Provider>
  );
}

export function MagicInkWorkbench({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: M.createInitialMagicInkValue(),
    plugins: MAGIC_INK_PLUGINS,
    userId: 'creator',
  });

  return (
    <EditorRoot editor={editor}>
      <MagicInkSurface onReset={onReset} />
    </EditorRoot>
  );
}
