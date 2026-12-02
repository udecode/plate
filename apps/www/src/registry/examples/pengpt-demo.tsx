'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  EraserIcon,
  Loader2Icon,
  PenLineIcon,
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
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
    prompt: 'Why do the best ideas hit at 2am?',
    reply:
      'Because the noise finally stops and your brain stops editing itself.',
  },
  {
    prompt: 'Hello, is anyone inside this notebook?',
    reply: 'Hello. My name is Plate Ink. Ask me anything on this page.',
  },
  {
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
        text: 'Ask the page anything below. The answer is written back onto this sheet by hand, in your own handwriting once you clone it.',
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
  if (/\b(hello|hi)\b/.test(normalized)) {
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
  cloned,
  disabled,
  onAddStroke,
  onClear,
  strokes,
}: {
  cloned: boolean;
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
    <div className="flex flex-col gap-2" data-slot="pengpt-sample-strip">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">Clone your hand</span>
        <span className="text-xs text-muted-foreground">
          Write &ldquo;{SAMPLE_PROMPT}&rdquo; with your pen or mouse.
        </span>
      </div>
      <div
        aria-label={`Write ${SAMPLE_PROMPT} to clone your handwriting`}
        className={cn(
          'relative h-20 w-full cursor-crosshair touch-none overflow-hidden rounded-lg border border-stone-200/90 bg-[#fffdf8] select-none dark:border-stone-800 dark:bg-[#191815]',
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
          style={{ top: 56 }}
        />
        {strokes.length === 0 && !draft ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center justify-center font-serif text-2xl tracking-wide text-stone-300 italic dark:text-stone-700"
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
      <div className="flex min-h-7 items-center justify-between gap-2 text-xs">
        {cloned ? (
          <span
            className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-300"
            data-slot="pengpt-cloned-badge"
          >
            <CheckIcon className="size-3.5" />
            Replies now use your hand
          </span>
        ) : (
          <span className="text-muted-foreground">
            Until then, replies use a stock hand.
          </span>
        )}
        {strokes.length > 0 ? (
          <Button
            aria-label="Clear handwriting sample"
            onClick={onClear}
            size="xs"
            type="button"
            variant="ghost"
          >
            <EraserIcon />
            Clear
          </Button>
        ) : null}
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
  const [temperature, setTemperature] = React.useState(0.15);
  const [prompt, setPrompt] = React.useState<string>(PRESET_PROMPTS[0].prompt);

  React.useEffect(
    () =>
      registerInkSendHandler(editor, () => {
        if (state.status !== 'ready') return;

        writeReply({
          brush: PEN_DEFAULT_REPLY_BRUSH,
          temperature,
          text: 'Got your ink notes. Writing my reply right here on the page.',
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

  const handleResetSheet = React.useCallback(() => {
    cancel();
    resetCursor();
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

  const submitPrompt = () => {
    const cleaned = prompt.trim();

    if (!cleaned || isLoading) return;

    writeReply({
      brush: PEN_DEFAULT_REPLY_BRUSH,
      temperature,
      text: buildLocalReply(cleaned),
      useCloned: usingCloned,
      writer: selectedWriter,
    });
  };

  return (
    <div className="flex h-full flex-col bg-background" data-slot="pengpt-demo">
      <EditorRoot editor={editor}>
        <FixedToolbar className="justify-between gap-2 rounded-none px-3">
          <ToolbarGroup>
            <DrawToolbarButton />
            <InkSwitchToolbarButton />
            <ToolbarButton
              aria-label="Clear sheet ink"
              onClick={handleResetSheet}
              tooltip="Clear sheet ink"
            >
              <RotateCcwIcon className="size-3.5" />
            </ToolbarButton>
          </ToolbarGroup>

          <ToolbarGroup>
            <label className="sr-only" htmlFor="pengpt-hand-select">
              Handwriting style
            </label>
            <select
              className="h-7 max-w-[120px] rounded-md bg-transparent px-1.5 text-sm text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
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
                  {writer.charAt(0).toUpperCase() + writer.slice(1)}
                </option>
              ))}
            </select>
            <ToolbarButton
              aria-label="Random hand"
              disabled={isLoading}
              onClick={handleShuffleWriter}
              tooltip="Try another hand"
            >
              <RefreshCwIcon className="size-3.5" />
            </ToolbarButton>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  className="h-7"
                  data-slot="pengpt-clone-trigger"
                  disabled={isLoading}
                  size="sm"
                  type="button"
                  variant={usingCloned ? 'secondary' : 'outline'}
                >
                  {usingCloned ? <CheckIcon /> : <PenLineIcon />}
                  Clone your hand
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80">
                <HandwritingSamplePad
                  cloned={state.clonedSample !== null}
                  disabled={isLoading}
                  onAddStroke={handleAddSampleStroke}
                  onClear={handleClearSample}
                  strokes={sampleStrokes}
                />
                <label className="mt-3 flex items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
                  <span>Neat</span>
                  <input
                    aria-label="Handwriting looseness"
                    className="flex-1 accent-foreground"
                    max={0.6}
                    min={0}
                    onChange={(event) =>
                      setTemperature(Number(event.target.value))
                    }
                    step={0.05}
                    type="range"
                    value={temperature}
                  />
                  <span>Loose</span>
                </label>
              </PopoverContent>
            </Popover>
          </ToolbarGroup>
        </FixedToolbar>

        <div className="relative flex min-h-0 flex-1 flex-col">
          <EditorFrame className="min-h-0 min-w-0 flex-1">
            <EditorContainer>
              <Editor className="px-6 pt-4 pb-16 sm:px-10" />
            </EditorContainer>
          </EditorFrame>
        </div>

        <form
          className="flex items-center gap-2 border-t bg-background/95 px-3 py-2.5 backdrop-blur-xs"
          data-slot="pengpt-prompt-bar"
          onSubmit={(event) => {
            event.preventDefault();
            submitPrompt();
          }}
        >
          <input
            aria-describedby={state.error ? 'pengpt-error' : undefined}
            aria-invalid={state.error ? true : undefined}
            aria-label="Ask the page"
            className="h-9 min-w-0 flex-1 rounded-lg border bg-background px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive"
            data-slot="pengpt-prompt-input"
            disabled={isLoading}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={
              isLoading ? 'Loading handwriting…' : 'Ask the page anything…'
            }
            type="text"
            value={prompt}
          />
          {state.error ? (
            <span
              className="max-w-40 truncate text-xs text-destructive"
              id="pengpt-error"
              role="alert"
              title={state.error}
            >
              {state.error}
            </span>
          ) : null}
          {isWriting ? (
            <Button
              data-slot="pengpt-stop-button"
              onClick={cancel}
              type="button"
              variant="outline"
            >
              <SquareIcon className="fill-current" />
              Stop
            </Button>
          ) : (
            <Button
              data-slot="pengpt-write-button"
              disabled={isLoading || !prompt.trim()}
              type="submit"
            >
              {isLoading ? (
                <Loader2Icon className="animate-spin" />
              ) : usingCloned ? (
                <SparklesIcon />
              ) : (
                <PenToolIcon />
              )}
              {usingCloned ? 'Reply in my hand' : 'Write back'}
            </Button>
          )}
        </form>
      </EditorRoot>
    </div>
  );
}
