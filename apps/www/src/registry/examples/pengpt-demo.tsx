'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  EraserIcon,
  Loader2Icon,
  PenToolIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SparklesIcon,
  SquareIcon,
} from 'lucide-react';
import type { Value } from 'platejs';
import { BaseInkPlugin } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { DrawToolbarButton } from '@/registry/components/editor/draw-toolbar-button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import { InkKit } from '@/registry/components/editor/ink';
import { registerInkSendHandler } from '@/registry/components/editor/ink-dock';
import { InkSwitchToolbarButton } from '@/registry/components/editor/ink-switch-toolbar-button';
import type {
  PenPoint,
  PenStroke,
} from '@/registry/components/editor/pengpt-engine';
import {
  PEN_DEFAULT_REPLY_BRUSH,
  PenSheetElement,
  PenSheetPlugin,
  usePenGpt,
} from '@/registry/components/editor/pengpt-sheet';
import { EditorKit } from '@/registry/components/editor/plugins';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

const SAMPLE_PROMPT = 'hello world';

const PRESET_PROMPTS = [
  {
    label: 'Why 2am ideas?',
    prompt: 'Why do the best ideas hit at 2am?',
    reply:
      'Because the noise finally stops and your brain stops editing itself.',
  },
  {
    label: "Tom Riddle's diary",
    prompt: 'Hello, is anyone inside this notebook?',
    reply: 'Hello. My name is Plate Ink. Ask me anything on this page.',
  },
  {
    label: 'How does this work?',
    prompt: 'How are you writing in my own handwriting?',
    reply:
      'A six megabyte transformer writing in your hand right on browser CPU.',
  },
] as const;

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Midnight Notebook' }],
    id: 'pengpt-title',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Write two words above to clone your hand, or pick any of 1,192 writers. AI replies straight onto this Plate Ink sheet on browser CPU.',
      },
    ],
    id: 'pengpt-intro',
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    id: 'pengpt-sheet',
    type: 'penSheet',
  },
];

function buildLocalReply(prompt: string): string {
  const normalized = prompt.trim().toLowerCase();

  for (const preset of PRESET_PROMPTS) {
    if (normalized === preset.prompt.toLowerCase()) return preset.reply;
  }

  if (normalized.includes('diary') || normalized.includes('riddle')) {
    return 'The page remembers every stroke. What would you like to ask next?';
  }
  if (normalized.includes('plate') || normalized.includes('ink')) {
    return 'Every stroke here is live Plate Ink. Try erasing or editing above.';
  }
  if (normalized.includes('hello') || normalized.includes('hi')) {
    return 'Hello from your own browser CPU. Write anything and I will answer.';
  }
  if (normalized.includes('2am') || normalized.includes('idea')) {
    return 'Quiet rooms make room for sharp thoughts. Write them down before dawn.';
  }
  if (normalized.endsWith('?')) {
    return 'Good question. The simplest answer is usually the one worth writing by hand.';
  }

  return 'Noted on the page. Every word here was drawn locally in your hand.';
}

function strokesToSvgPath(stroke: PenStroke): string {
  if (stroke.length === 0) return '';
  if (stroke.length === 1) {
    return `M${stroke[0][0].toFixed(1)} ${stroke[0][1].toFixed(1)} l0.1 0`;
  }

  let d = `M${stroke[0][0].toFixed(1)} ${stroke[0][1].toFixed(1)}`;

  for (let i = 1; i < stroke.length; i += 1) {
    d += ` L${stroke[i][0].toFixed(1)} ${stroke[i][1].toFixed(1)}`;
  }

  return d;
}

function HandwritingSamplePad({
  clonedTokens,
  disabled,
  onAddStroke,
  onClear,
  strokes,
}: {
  clonedTokens: number | null;
  disabled: boolean;
  onAddStroke: (stroke: PenStroke) => void;
  onClear: () => void;
  strokes: readonly PenStroke[];
}) {
  const [draft, setDraft] = React.useState<PenPoint[] | null>(null);
  const draftRef = React.useRef<PenPoint[] | null>(null);
  const pointerIdRef = React.useRef<number | null>(null);

  const localPoint = (event: React.PointerEvent<HTMLDivElement>): PenPoint => {
    const rect = event.currentTarget.getBoundingClientRect();

    return [event.clientX - rect.left, event.clientY - rect.top];
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    pointerIdRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events cannot be captured.
    }
    const start = [localPoint(event)];

    draftRef.current = start;
    setDraft(start);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    const pt = localPoint(event);
    const prev = draftRef.current;

    if (!prev) {
      draftRef.current = [pt];
      setDraft([pt]);

      return;
    }

    const last = prev.at(-1);

    if (last && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 1.5) return;

    const next = [...prev, pt];

    draftRef.current = next;
    setDraft(next);
  };

  const finishStroke = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    const finished = draftRef.current;

    draftRef.current = null;
    setDraft(null);
    if (finished && finished.length >= 2) {
      onAddStroke(finished);
    }
  };

  return (
    <div
      className="flex flex-col gap-1.5 border-b bg-muted/30 px-3 py-2"
      data-slot="pengpt-sample-strip"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-medium text-foreground">Clone your hand</span>
          <span className="text-muted-foreground">
            Write &ldquo;{SAMPLE_PROMPT}&rdquo; below with pen or mouse
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {clonedTokens !== null ? (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
              data-slot="pengpt-cloned-badge"
            >
              <CheckIcon className="size-3" />
              Cloned ({clonedTokens} tokens)
            </span>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              Optional · defaults to Sam
            </span>
          )}
          {strokes.length > 0 ? (
            <Button
              aria-label="Clear handwriting sample"
              className="h-6 px-2 text-xs"
              onClick={onClear}
              size="sm"
              type="button"
              variant="ghost"
            >
              <EraserIcon className="me-1 size-3" />
              Clear
            </Button>
          ) : null}
        </div>
      </div>
      <div
        aria-label={`Write ${SAMPLE_PROMPT} to clone your handwriting`}
        className={cn(
          'relative h-16 w-full cursor-crosshair overflow-hidden rounded-lg border border-stone-200/90 bg-[#fffdf8] touch-none select-none dark:border-stone-800 dark:bg-[#191815]',
          disabled && 'opacity-60'
        )}
        data-slot="pengpt-sample-pad"
        onPointerCancel={finishStroke}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishStroke}
        role="application"
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-3 border-b border-dashed border-sky-300/70 dark:border-sky-700/50"
          style={{ top: 44 }}
        />
        {strokes.length === 0 && !draft ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center justify-center font-serif text-xl tracking-wide text-stone-300 italic dark:text-stone-700"
          >
            {SAMPLE_PROMPT}
          </div>
        ) : null}
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full"
        >
          {strokes.map((stroke, idx) => (
            <path
              d={strokesToSvgPath(stroke)}
              fill="none"
              key={`${stroke[0]?.[0] ?? 0}-${stroke[0]?.[1] ?? 0}-${idx}`}
              stroke="#1f2937"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2.2}
            />
          ))}
          {draft ? (
            <path
              d={strokesToSvgPath(draft)}
              fill="none"
              stroke="#1f2937"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2.2}
            />
          ) : null}
        </svg>
      </div>
    </div>
  );
}

export default function PenGptDemo() {
  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [
      ...EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin),
      ...InkKit,
      PenSheetPlugin.configure({ component: PenSheetElement }),
    ],
    userId: 'alice',
  });

  const {
    cancel,
    clearClonedStyle,
    cloneFromStrokes,
    resetCursor,
    state,
    writeReply,
  } = usePenGpt({ editor, sheetId: 'pengpt-sheet' });

  const [sampleStrokes, setSampleStrokes] = React.useState<PenStroke[]>([]);
  const sampleStrokesRef = React.useRef<PenStroke[]>([]);
  const [selectedWriter, setSelectedWriter] = React.useState('sam');
  const [useCloned, setUseCloned] = React.useState(true);
  const [mode, setMode] = React.useState<'exact' | 'reply'>('reply');
  const [temperature, setTemperature] = React.useState(0.15);
  const [prompt, setPrompt] = React.useState<string>(PRESET_PROMPTS[0].prompt);
  const [lastReplyText, setLastReplyText] = React.useState<string | null>(null);

  React.useEffect(
    () =>
      registerInkSendHandler(editor, () => {
        if (state.status !== 'ready') return;
        const reply =
          'Got your ink notes. Writing my reply right here on the page.';

        setLastReplyText(reply);
        writeReply({
          brush: PEN_DEFAULT_REPLY_BRUSH,
          temperature,
          text: reply,
          useCloned: useCloned && state.clonedSample !== null,
          writer: selectedWriter,
        });
      }),
    [
      editor,
      selectedWriter,
      state.clonedSample,
      state.status,
      temperature,
      useCloned,
      writeReply,
    ]
  );

  const handleAddSampleStroke = React.useCallback(
    (stroke: PenStroke) => {
      const nextStrokes = [...sampleStrokesRef.current, stroke];

      sampleStrokesRef.current = nextStrokes;
      setSampleStrokes(nextStrokes);
      setUseCloned(true);
      cloneFromStrokes(nextStrokes, SAMPLE_PROMPT);
    },
    [cloneFromStrokes]
  );

  const handleClearSample = React.useCallback(() => {
    sampleStrokesRef.current = [];
    setSampleStrokes([]);
    clearClonedStyle();
  }, [clearClonedStyle]);

  const triggerWrite = React.useCallback(
    (
      inputPrompt: string,
      options?: { clearSheet?: boolean; reply?: string }
    ) => {
      const cleaned = inputPrompt.trim();

      if (!cleaned || state.status === 'loading') return;

      const textToWrite =
        options?.reply ??
        (mode === 'exact' ? cleaned : buildLocalReply(cleaned));

      setLastReplyText(textToWrite);
      writeReply({
        brush: PEN_DEFAULT_REPLY_BRUSH,
        clearSheet: options?.clearSheet ?? false,
        temperature,
        text: textToWrite,
        useCloned: useCloned && state.clonedSample !== null,
        writer: selectedWriter,
      });
    },
    [
      mode,
      selectedWriter,
      state.clonedSample,
      state.status,
      temperature,
      useCloned,
      writeReply,
    ]
  );

  const handleResetSheet = React.useCallback(() => {
    cancel();
    resetCursor();
    setLastReplyText(null);
    const markIds = editor
      .plugin(BaseInkPlugin)
      .read.marks()
      .map((mark) => mark.id);

    if (markIds.length > 0) {
      editor.update((tx) => {
        tx.plugin(BaseInkPlugin).remove(markIds);
      });
    }
    editor.plugin(InkPlugin).api.setPicked([]);
  }, [cancel, editor, resetCursor]);

  const handleShuffleWriter = React.useCallback(() => {
    if (state.writers.length <= 1) return;
    const pick =
      state.writers[Math.floor(Math.random() * state.writers.length)];

    setSelectedWriter(pick);
    setUseCloned(false);
  }, [state.writers]);

  const isLoading = state.status === 'loading';
  const isWriting = state.status === 'writing';
  const usingCloned = useCloned && state.clonedSample !== null;

  return (
    <div className="flex h-full flex-col bg-background" data-slot="pengpt-demo">
      <EditorRoot editor={editor}>
        <FixedToolbar className="flex-wrap justify-between gap-2 rounded-none px-3">
          <ToolbarGroup>
            <DrawToolbarButton />
            <InkSwitchToolbarButton />
            <div className="mx-1 h-4 w-px bg-border" />
            <div className="flex items-center gap-1.5">
              <label className="sr-only" htmlFor="pengpt-hand-select">
                Handwriting style
              </label>
              <select
                className="h-7 max-w-[140px] rounded-md border bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-slot="pengpt-hand-select"
                disabled={isLoading}
                id="pengpt-hand-select"
                onChange={(event) => {
                  const val = event.target.value;

                  if (val === '__cloned__') {
                    setUseCloned(true);
                  } else {
                    setSelectedWriter(val);
                    setUseCloned(false);
                  }
                }}
                value={usingCloned ? '__cloned__' : selectedWriter}
              >
                {state.clonedSample ? (
                  <option value="__cloned__">Your hand</option>
                ) : null}
                {state.writers.slice(0, 60).map((writer) => (
                  <option key={writer} value={writer}>
                    {writer}
                  </option>
                ))}
              </select>
              <ToolbarButton
                aria-label="Random hand"
                disabled={isLoading}
                onClick={handleShuffleWriter}
                tooltip="Try another of 1,192 hands"
              >
                <RefreshCwIcon className="size-3.5" />
              </ToolbarButton>
            </div>
            <label className="hidden items-center gap-1.5 ps-1 text-xs text-muted-foreground sm:flex">
              <span>Neat</span>
              <input
                aria-label="Handwriting looseness"
                className="w-16 accent-foreground"
                max={0.6}
                min={0}
                onChange={(event) => setTemperature(Number(event.target.value))}
                step={0.05}
                type="range"
                value={temperature}
              />
              <span>Loose</span>
            </label>
            <ToolbarButton
              aria-label="Clear sheet ink"
              onClick={handleResetSheet}
              tooltip="Clear sheet ink"
            >
              <RotateCcwIcon className="size-3.5" />
            </ToolbarButton>
          </ToolbarGroup>

          <div
            className="flex items-center gap-1.5 rounded-full border bg-muted/40 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground"
            data-slot="pengpt-status"
          >
            {isLoading ? (
              <>
                <Loader2Icon className="size-3 animate-spin" />
                <span>
                  Loading 6 MB model{' '}
                  {state.progress > 0
                    ? `${Math.round(state.progress * 100)}%`
                    : ''}
                </span>
              </>
            ) : (
              <>
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-emerald-500"
                />
                <span>
                  6 MB CPU{state.fast ? ' · WASM SIMD' : ''}
                  {state.lastStats
                    ? ` · ${state.lastStats.wordCount}w in ${(state.lastStats.elapsedMs / 1000).toFixed(2)}s`
                    : ''}
                </span>
              </>
            )}
          </div>
        </FixedToolbar>

        <HandwritingSamplePad
          clonedTokens={state.clonedSample?.tokenCount ?? null}
          disabled={isLoading}
          onAddStroke={handleAddSampleStroke}
          onClear={handleClearSample}
          strokes={sampleStrokes}
        />

        <div className="relative flex min-h-0 flex-1 flex-col">
          <EditorFrame className="min-h-0 min-w-0 flex-1">
            <EditorContainer>
              <Editor className="px-6 pt-4 pb-16 sm:px-10" />
            </EditorContainer>
          </EditorFrame>
        </div>

        <form
          className="flex flex-col gap-2 border-t bg-background/95 px-3 py-2.5 backdrop-blur-xs"
          data-slot="pengpt-prompt-bar"
          onSubmit={(event) => {
            event.preventDefault();
            triggerWrite(prompt);
          }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {PRESET_PROMPTS.map((preset) => (
              <button
                className="rounded-full border bg-muted/40 px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                disabled={isLoading}
                key={preset.label}
                onClick={() => {
                  setPrompt(preset.prompt);
                  triggerWrite(preset.prompt, {
                    clearSheet: true,
                    reply: mode === 'exact' ? preset.prompt : preset.reply,
                  });
                }}
                type="button"
              >
                {preset.label}
              </button>
            ))}
            <div className="ms-auto flex items-center rounded-md border bg-muted/40 p-0.5 text-[11px]">
              <button
                className={cn(
                  'rounded-xs px-2 py-0.5 font-medium transition-colors',
                  mode === 'reply'
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => setMode('reply')}
                type="button"
              >
                AI reply
              </button>
              <button
                className={cn(
                  'rounded-xs px-2 py-0.5 font-medium transition-colors',
                  mode === 'exact'
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => setMode('exact')}
                type="button"
              >
                Exact text
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              aria-label="Prompt for handwritten reply"
              className="h-9 min-w-0 flex-1 rounded-lg border bg-background px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-slot="pengpt-prompt-input"
              disabled={isLoading}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={
                mode === 'reply'
                  ? 'Ask the page anything...'
                  : 'Type exact words to write on the page...'
              }
              type="text"
              value={prompt}
            />
            {isWriting ? (
              <Button
                data-slot="pengpt-stop-button"
                onClick={cancel}
                size="sm"
                type="button"
                variant="outline"
              >
                <SquareIcon className="me-1.5 size-3.5 fill-current" />
                Stop
              </Button>
            ) : (
              <Button
                data-slot="pengpt-write-button"
                disabled={isLoading || !prompt.trim()}
                size="sm"
                type="submit"
              >
                {usingCloned ? (
                  <SparklesIcon className="me-1.5 size-3.5" />
                ) : (
                  <PenToolIcon className="me-1.5 size-3.5" />
                )}
                {usingCloned ? 'Reply in my hand' : 'Write back'}
              </Button>
            )}
          </div>

          {state.error ? (
            <p className="text-xs text-destructive" role="alert">
              {state.error}
            </p>
          ) : lastReplyText ? (
            <p
              className="truncate text-[11px] text-muted-foreground"
              data-slot="pengpt-reply-preview"
            >
              {isWriting ? 'Writing: ' : 'Wrote: '}
              &ldquo;{lastReplyText}&rdquo; in{' '}
              <span className="font-medium text-foreground">
                {usingCloned ? 'your cloned hand' : selectedWriter}
              </span>
            </p>
          ) : null}
        </form>
      </EditorRoot>
    </div>
  );
}
