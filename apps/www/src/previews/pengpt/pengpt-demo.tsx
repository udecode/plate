'use client';

import {
  PenToolIcon,
  PlayIcon,
  RotateCcwIcon,
  SignatureIcon,
  SquareIcon,
} from 'lucide-react';
import { getPluginViewStore, schemaContribution, type Value } from 'platejs';
import { inkMarks, inkRemove, inkShownMarks } from 'platejs/labs/ink';
import {
  InkPlugin,
  inkSetPicked,
  inkStopReplay,
  inkAddAnchoredMark,
  inkMeasureAnchor,
  inkReplayMarks,
  inkSetHidden,
  inkSetTool,
} from 'platejs/labs/ink/react';
import {
  definePlugin,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useViewStore,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import {
  getInkBrushPrefs,
  toolForInkKind,
} from '@/registry/components/editor/draw-toolbar-button';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { InkKit } from '@/registry/components/editor/ink';
import { registerInkSendHandler } from '@/registry/components/editor/ink-dock';
import { InkSwitchToolbarButton } from '@/registry/components/editor/ink-switch-toolbar-button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

import * as pen from './pengpt-model';

const SHEET_ID = 'pengpt-sheet';
const SAMPLE = 'hello world';
const OPENING_REPLY = 'Give it till the tide turns. This fog lifts by ten.';
const BOAT_SKETCH: readonly pen.PenStroke[] = [
  [
    [14, 24],
    [18, 30],
    [24, 35],
    [45, 36],
    [65, 34],
    [71, 29],
    [75, 22],
    [46, 25],
    [14, 24],
  ],
  [
    [29, 24],
    [30, 15],
    [38, 14],
    [46, 14],
    [48, 24],
  ],
  [
    [54, 24],
    [55, 6],
    [65, 10],
    [55, 14],
  ],
  [
    [4, 41],
    [15, 38],
    [27, 42],
    [41, 38],
    [55, 42],
    [69, 38],
    [82, 41],
  ],
  [
    [16, 48],
    [28, 46],
    [42, 49],
    [56, 46],
    [69, 48],
  ],
];
const S = pen.PEN_SHEET;
const SHEET_H = S.rule * S.lines;
const RULE_BG = `repeating-linear-gradient(to bottom, transparent 0px, transparent ${S.rule - 1}px, var(--pengpt-rule, rgba(148, 179, 214, 0.36)) ${S.rule - 1}px, var(--pengpt-rule, rgba(148, 179, 214, 0.36)) ${S.rule}px)`;
const EDITOR_CLS =
  'mx-auto max-w-2xl px-6 pt-6 pb-28 text-[17px] leading-[1.8] sm:px-12 sm:pt-10 [&_.editor-paragraph]:mb-3 [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:font-serif [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-4 [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground';
const PAD_CLS =
  'relative grid h-24 cursor-crosshair touch-none place-items-center rounded-lg border border-stone-200/90 bg-[#fffdf8] font-serif text-2xl text-stone-300 italic select-none dark:border-stone-800 dark:bg-[#191815] dark:text-stone-700';

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Kettle Point, the night after the storm' }],
    level: 2,
    type: 'heading',
  },
  ...[
    'Field journal · Oct 14, 11:40 PM · Mara Lindqvist',
    'The wind dropped around eleven. The radio is all static, so tonight I asked the page if the fog will lift before the supply boat.',
  ].map((text) => ({ children: [{ text }], type: 'paragraph' as const })),
  { children: [{ text: '' }], id: SHEET_ID, type: 'penSheet' },
];

const padPt = (e: React.PointerEvent): pen.PenPoint => [
  e.nativeEvent.offsetX,
  e.nativeEvent.offsetY,
];

const replyFor = (q: string) =>
  /\b(fog|tide|boat|storm)/i.test(q)
    ? 'Give it till the tide turns. This fog lifts by ten.'
    : /\b(cook|potato|eat|soup)/i.test(q)
      ? 'Roast the potatoes hard with salt. Save one for soup.'
      : 'Not strange at all. Missing it means it mattered.';

/** Plate void block plugin representing a ruled notebook page for PenGPT ink. */
export const PenSheetPlugin = definePlugin({
  key: 'penSheet',
  build() {
    return [schemaContribution({ element: { void: 'block' } }, 'penSheet')];
  },
});

function PenSheetElement(props: EditorElementProps<typeof PenSheetPlugin>) {
  const id = typeof props.element.id === 'string' ? props.element.id : SHEET_ID;
  const hasInk = useEditorSelector((ed) => inkShownMarks(ed).length > 0);
  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
    >
      <div
        className="relative my-3 w-full overflow-hidden rounded-xl border border-stone-200/90 bg-[#fffdf8] shadow-xs select-none dark:border-stone-800 dark:bg-[#191815]"
        data-ink-box=""
        data-pengpt-sheet={id}
        data-slot="pengpt-sheet"
        style={{ backgroundImage: RULE_BG, height: SHEET_H }}
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 w-px bg-rose-300/65 dark:bg-rose-400/25"
          style={{ left: S.margin }}
        />
        {!hasInk && (
          <div
            className="pointer-events-none absolute right-4 truncate font-serif text-sm text-stone-400/80 italic dark:text-stone-500/80"
            style={{ left: S.left, top: 20 }}
          >
            Ask below or draw — answers appear here…
          </div>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

function PenGptWorkspace() {
  const editor = useEditor();
  const replaying = useViewStore(InkPlugin, (s) => s.replaying);
  const drawActive = useViewStore(
    InkPlugin,
    (s) => !s.hidden && s.tool !== null
  );
  const dockActive = useViewStore(
    InkPlugin,
    (s) => !s.hidden && (s.tool !== null || s.picked.length > 0)
  );
  const hasInk = useEditorSelector((ed) => inkShownMarks(ed).length > 0);
  const [engine, setEngine] = React.useState<pen.PenEngine | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [cloneOpen, setCloneOpen] = React.useState(false);
  const [cloned, setCloned] = React.useState<pen.PenStyleSample | null>(null);
  const [strokes, setStrokes] = React.useState<pen.PenStroke[]>([]);
  const [prompt, setPrompt] = React.useState('Best way to cook potatoes?');
  const rt = React.useRef({
    cleared: false,
    cursor: { line: 0, x: S.left },
    drawing: false,
    writeId: 0,
  });

  const stop = React.useCallback(() => {
    rt.current.writeId += 1;
    inkStopReplay(editor);
    setBusy(false);
  }, [editor]);

  const writing = busy || replaying;
  const write = async (
    text: string,
    opts?: {
      animate?: boolean;
      eng?: pen.PenEngine;
      seed?: number;
      sketch?: boolean;
      skipHistory?: boolean;
    }
  ) => {
    const activeEngine = opts?.eng ?? engine;
    if (!activeEngine || !text.trim()) return;
    stop();
    const s = rt.current;
    s.writeId += 1;
    const myWrite = s.writeId;
    const animate = opts?.animate ?? true;
    const hasMarks = inkShownMarks(editor).length > 0;
    const nextL = s.cursor.x > S.left ? s.cursor.line + 2 : s.cursor.line + 1;
    s.cursor = {
      line: hasMarks && nextL < S.lines ? nextL : 0,
      x: S.left,
    };
    const dark = document.documentElement.classList.contains('dark');
    const color = dark ? '#a5b4fc' : '#1e3a8a';
    const brush = { color, opacity: 1, size: 2.3 };
    let started = false;
    let sketchAdded = false;
    let strokeAt = Date.now();
    if (animate) setBusy(true);
    try {
      for await (const word of activeEngine.writeWords(
        text.trim(),
        cloned,
        opts?.seed ?? Math.floor(Math.random() * 100_000)
      )) {
        if (myWrite !== s.writeId) return;
        let box = inkMeasureAnchor(editor, {
          blockId: SHEET_ID,
          kind: 'block',
        })?.box;
        if (!box) {
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
          });
          if (myWrite !== s.writeId) return;
          box = inkMeasureAnchor(editor, {
            blockId: SHEET_ID,
            kind: 'block',
          })?.box;
        }
        if (!box) return;
        if (opts?.sketch && !sketchAdded) {
          sketchAdded = true;
          const ox = Math.max(S.left + 8, box.width - 108);
          const oy = box.height - 68;
          const sketchBrush = {
            color: dark ? '#d6d3d1' : '#292524',
            opacity: 0.85,
            size: 1.9,
          };
          for (const stroke of BOAT_SKETCH) {
            inkAddAnchoredMark(editor, {
              at: (strokeAt += 80),
              brush: sketchBrush,
              history: 'skip',
              samples: pen.buildAnchoredInkSamples(
                stroke.map(([x, y]): pen.PenPoint => [ox + x, oy + y]),
                box.width,
                box.height
              ),
              target: { blockId: SHEET_ID, kind: 'block' },
            });
          }
        }
        const ids = pen
          .placePenWordOnSheet(word, s.cursor, box.width)
          .map((pts) => {
            const id = inkAddAnchoredMark(editor, {
              at: (strokeAt += 80),
              brush,
              history: opts?.skipHistory
                ? 'skip'
                : started
                  ? 'merge'
                  : undefined,
              samples: pen.buildAnchoredInkSamples(pts, box.width, box.height),
              target: { blockId: SHEET_ID, kind: 'block' },
            });
            started = true;
            return id;
          })
          .filter((id): id is string => Boolean(id));
        if (animate && ids.length) {
          requestAnimationFrame(
            () =>
              myWrite === s.writeId &&
              inkReplayMarks(editor, { ids, speed: 1.6 })
          );
        }
      }
    } finally {
      if (animate && myWrite === s.writeId) setBusy(false);
    }
  };

  const seedOpening = React.useEffectEvent((eng: pen.PenEngine) => {
    if (rt.current.cleared || inkShownMarks(editor).length > 0) {
      return;
    }
    void write(OPENING_REPLY, {
      animate: false,
      eng,
      seed: 42,
      sketch: true,
      skipHistory: true,
    });
  });

  React.useEffect(() => {
    let alive = true;
    pen
      .loadPenEngine()
      .then((eng) => {
        if (!alive) return;
        setEngine(eng);
        seedOpening(eng);
      })
      .catch(() => {});
    return () => {
      alive = false;
      stop();
    };
  }, [stop]);

  const onInkSend = React.useEffectEvent(() => {
    void write('Saw your sketch. Leave it here and we can finish it at dawn.');
  });
  React.useEffect(() => registerInkSendHandler(editor, onInkSend), [editor]);

  const finishPad = () => {
    if (!rt.current.drawing) return;
    rt.current.drawing = false;
    setStrokes((prev) => {
      const next = prev.filter((s) => s.length >= 2);
      if (next.length && engine) setCloned(engine.encodeSample(next, SAMPLE));
      return next;
    });
  };

  const clearPad = () => {
    setStrokes([]);
    setCloned(null);
  };
  const clearPage = () => {
    stop();
    rt.current.cleared = true;
    rt.current.cursor = { line: 0, x: S.left };
    const ids = inkMarks(editor).map((m) => m.id);
    if (ids.length) editor.update((tx) => inkRemove(tx, ids));
    inkSetPicked(editor, []);
  };

  const submitLabel = writing
    ? 'Stop'
    : cloned
      ? 'Reply in my hand'
      : 'Write back';
  const mobileSubmitLabel = writing ? 'Stop' : cloned ? 'Reply' : 'Write';

  return (
    <>
      <FixedToolbar className="h-11 justify-between rounded-none border-b px-2 sm:px-3">
        <ToolbarGroup>
          <ToolbarButton
            aria-label="Draw"
            className="gap-1.5 px-2.5 text-xs"
            onClick={() => {
              if (drawActive) {
                inkSetTool(editor, null);
                return;
              }
              const prefs = getInkBrushPrefs(editor);
              if (getPluginViewStore(editor, InkPlugin).get('hidden')) {
                inkSetHidden(editor, false);
              }
              inkSetTool(editor, toolForInkKind(prefs, prefs.lastKind));
            }}
            pressed={drawActive}
            tooltip="Draw freehand on the page"
          >
            <PenToolIcon className="size-3.5" />
            <span>Draw</span>
          </ToolbarButton>
          <ToolbarButton
            aria-label={replaying ? 'Stop replay' : 'Replay ink'}
            className="gap-1.5 px-2 text-xs"
            disabled={!replaying && !hasInk}
            onClick={() => {
              if (replaying) inkStopReplay(editor);
              else inkReplayMarks(editor);
            }}
            pressed={replaying}
            tooltip={replaying ? 'Stop replay' : 'Replay handwriting'}
          >
            {replaying ? (
              <SquareIcon className="size-3" />
            ) : (
              <PlayIcon className="size-3.5" />
            )}
            <span>{replaying ? 'Stop' : 'Replay'}</span>
          </ToolbarButton>
          <InkSwitchToolbarButton />
          <ToolbarButton onClick={clearPage} tooltip="Clear the page">
            <RotateCcwIcon className="size-3.5" />
          </ToolbarButton>
        </ToolbarGroup>
        <Popover onOpenChange={setCloneOpen} open={cloneOpen}>
          <PopoverTrigger asChild>
            <Button
              className="h-7 rounded-full px-3 text-xs"
              data-slot="pengpt-clone-trigger"
              disabled={!engine}
              variant={cloned ? 'secondary' : 'outline'}
            >
              <SignatureIcon className="size-3.5" />
              {cloned ? 'Your hand' : 'Clone your hand'}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-80 space-y-2.5 p-3.5 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-medium text-foreground">
                  Clone your handwriting
                </div>
                <p className="text-muted-foreground">
                  Write &ldquo;{SAMPLE}&rdquo; below so answers reply in your
                  hand.
                </p>
              </div>
              {strokes.length > 0 && (
                <Button onClick={clearPad} size="xs" variant="ghost">
                  Clear
                </Button>
              )}
            </div>
            <div
              aria-label={`Write ${SAMPLE} to clone your handwriting`}
              className={PAD_CLS}
              data-slot="pengpt-sample-pad"
              onPointerCancel={finishPad}
              onPointerDown={(e) => {
                if (!engine || e.button !== 0) return;
                if (e.isTrusted) {
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                }
                rt.current.drawing = true;
                setStrokes((p) => [...p, [padPt(e)]]);
              }}
              onPointerMove={(e) => {
                if (!rt.current.drawing) return;
                const pt = padPt(e);
                setStrokes((p) =>
                  p.map((s, i) => (i === p.length - 1 ? [...s, pt] : s))
                );
              }}
              onPointerUp={finishPad}
              role="application"
            >
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-4 bottom-6 h-px bg-stone-200/80 dark:bg-stone-800"
              />
              {strokes.length ? null : SAMPLE}
              <svg
                aria-hidden
                className="pointer-events-none absolute inset-0 size-full stroke-stone-800 dark:stroke-indigo-200"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2.2}
              >
                {strokes.map((s, i) => (
                  <path
                    d={`M${s.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L')}`}
                    key={i}
                  />
                ))}
              </svg>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span
                className="truncate text-muted-foreground"
                data-slot={cloned ? 'pengpt-cloned-badge' : undefined}
              >
                {cloned
                  ? `Cloned ${cloned.words.length} ${cloned.words.length === 1 ? 'word' : 'words'} · ready`
                  : 'Draw with mouse, touch, or pen'}
              </span>
              <Button
                disabled={!cloned}
                onClick={() => setCloneOpen(false)}
                size="xs"
                variant={cloned ? 'default' : 'secondary'}
              >
                Use hand
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </FixedToolbar>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <EditorContainer className="min-h-0 flex-1 bg-background">
          <Editor
            aria-label="Field journal page"
            className={EDITOR_CLS}
            variant="none"
          />
        </EditorContainer>

        {!dockActive && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-40 flex justify-center bg-linear-to-t from-background from-65% via-background/90 to-transparent px-3 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-4">
            <form
              className="pointer-events-auto flex h-11 w-full max-w-[642px] items-center gap-1.5 rounded-full border border-border/80 bg-background/95 pr-1.5 pl-4 shadow-md backdrop-blur-md"
              onSubmit={(e) => {
                e.preventDefault();
                const submitted = prompt.trim();
                if (writing) stop();
                else if (submitted) {
                  setPrompt('');
                  void write(replyFor(submitted));
                }
              }}
            >
              <input
                aria-label="Ask the journal"
                className="h-9 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:h-8 sm:text-sm"
                data-slot="pengpt-prompt-input"
                disabled={!engine}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Ask another question…"
                value={prompt}
              />
              <Button
                aria-label={submitLabel}
                className="h-8 shrink-0 gap-1.5 rounded-full px-3"
                data-slot={
                  writing ? 'pengpt-stop-button' : 'pengpt-write-button'
                }
                disabled={!engine || !(writing || prompt.trim())}
                size="sm"
                variant={writing ? 'outline' : 'default'}
              >
                {writing ? (
                  <SquareIcon className="size-3 animate-pulse" />
                ) : (
                  <PlateAiIcon className="size-3.5" state="idle" />
                )}
                <span className="sm:hidden">{mobileSubmitLabel}</span>
                <span className="hidden sm:inline">{submitLabel}</span>
              </Button>
            </form>
          </div>
        )}
      </div>
    </>
  );
}

export default function PenGptDemo() {
  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [
      ...BasicBlocksKit,
      ...InkKit,
      PenSheetPlugin,
      nodeView({
        component: PenSheetElement,
        hydrate: 'eager',
        type: PenSheetPlugin.key,
      }),
    ],
    userId: 'alice',
  });
  return (
    <div className="flex h-full flex-col bg-background" data-slot="pengpt-demo">
      <EditorRoot editor={editor}>
        <PenGptWorkspace />
      </EditorRoot>
    </div>
  );
}
