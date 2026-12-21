'use client';

import { PenLineIcon, RotateCcwIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { BaseInkPlugin } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import {
  definePlugin,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { DrawToolbarButton } from '@/registry/components/editor/draw-toolbar-button';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { InkKit } from '@/registry/components/editor/ink';
import { registerInkSendHandler } from '@/registry/components/editor/ink-dock';
import { InkSwitchToolbarButton } from '@/registry/components/editor/ink-switch-toolbar-button';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

import * as pen from './pengpt-model';

const SHEET_ID = 'pengpt-sheet';
const SAMPLE = 'hello world';
const S = pen.PEN_SHEET;
const SHEET_H = S.rule * S.lines + 20;
const RULE_BG = `repeating-linear-gradient(to bottom, transparent 0px, transparent ${S.rule - 1}px, var(--pengpt-rule, rgba(148, 179, 214, 0.36)) ${S.rule - 1}px, var(--pengpt-rule, rgba(148, 179, 214, 0.36)) ${S.rule}px)`;
const EDITOR_CLS =
  'mx-auto max-w-2xl px-6 pt-12 pb-20 text-[17px] leading-[1.8] sm:px-12 [&_.editor-paragraph]:mb-3 [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:font-serif [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-5 [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground';
const PAD_CLS =
  'relative grid h-20 cursor-crosshair touch-none place-items-center rounded-lg border border-stone-200/90 bg-[#fffdf8] font-serif text-2xl text-stone-300 italic select-none dark:border-stone-800 dark:bg-[#191815] dark:text-stone-700';

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Kettle Point, the night after the storm' }],
    level: 2,
    type: 'heading',
  },
  ...[
    'Field journal · Oct 14, 11:40 PM · Mara Lindqvist',
    'The wind dropped around eleven. The lamp keeps turning for no one and the radio is all static, so tonight I am asking the page instead.',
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
      ? 'Roast them hard with salt. Save one for the soup.'
      : 'Not strange at all. Missing it means it mattered.';

/** Plate void block plugin representing a ruled notebook page for PenGPT ink. */
export const PenSheetPlugin = definePlugin('penSheet', {
  schema: { element: { void: 'block' } },
});

function PenSheetElement(props: EditorElementProps<typeof PenSheetPlugin>) {
  const id = typeof props.element.id === 'string' ? props.element.id : SHEET_ID;
  const hasInk = useEditorSelector(
    (ed) => ed.plugin(BaseInkPlugin).read.shownMarks().length > 0
  );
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
            className="pointer-events-none absolute right-6 font-serif text-sm text-stone-400/80 italic dark:text-stone-500/80"
            style={{ left: S.left, top: 20 }}
          >
            Ask below or draw right here. Answers appear on these lines in your
            hand…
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
  const [engine, setEngine] = React.useState<pen.PenEngine | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [cloned, setCloned] = React.useState<pen.PenStyleSample | null>(null);
  const [strokes, setStrokes] = React.useState<pen.PenStroke[]>([]);
  const [prompt, setPrompt] = React.useState(
    'Will the fog lift before the supply boat comes?'
  );
  const rt = React.useRef({
    cursor: { line: 0, x: S.left },
    drawing: false,
    writeId: 0,
  });

  const stop = React.useCallback(() => {
    rt.current.writeId += 1;
    editor.plugin(InkPlugin).api.stopReplay();
    setBusy(false);
  }, [editor]);
  React.useEffect(() => {
    let alive = true;
    pen
      .loadPenEngine()
      .then((eng) => alive && setEngine(eng))
      .catch(() => {});
    return () => {
      alive = false;
      stop();
    };
  }, [stop]);
  const writing = busy || replaying;
  const write = async (text: string) => {
    if (!engine || !text.trim()) return;
    stop();
    const s = rt.current;
    s.writeId += 1;
    const myWrite = s.writeId;
    const ink = editor.plugin(InkPlugin).api;
    const hasMarks = editor.plugin(BaseInkPlugin).read.shownMarks().length > 0;
    const nextL =
      s.cursor.x > S.left ? (s.cursor.line + 1) % (S.lines - 1) : s.cursor.line;
    s.cursor = { line: hasMarks ? nextL : 0, x: S.left };
    const color = document.documentElement.classList.contains('dark')
      ? '#a5b4fc'
      : '#1e3a8a';
    const brush = { color, opacity: 1, size: 2.3 };
    let started = false;
    let strokeAt = Date.now();
    setBusy(true);
    try {
      for await (const word of engine.writeWords(
        text.trim(),
        cloned,
        Math.floor(Math.random() * 100_000)
      )) {
        if (myWrite !== s.writeId) return;
        const box = ink.measureAnchor({
          blockId: SHEET_ID,
          kind: 'block',
        })?.box;
        if (!box) return;
        const ids = pen
          .placePenWordOnSheet(word, s.cursor, box.width)
          .map((pts) => {
            const id = ink.addAnchoredMark({
              at: (strokeAt += 80),
              brush,
              history: started ? 'merge' : undefined,
              samples: pen.buildAnchoredInkSamples(pts, box.width, box.height),
              target: { blockId: SHEET_ID, kind: 'block' },
            });
            started = true;
            return id;
          })
          .filter((id): id is string => Boolean(id));
        if (ids.length) {
          requestAnimationFrame(
            () => myWrite === s.writeId && ink.replayMarks({ ids, speed: 1.6 })
          );
        }
      }
    } finally {
      if (myWrite === s.writeId) setBusy(false);
    }
  };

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
    rt.current.cursor = { line: 0, x: S.left };
    const ids = editor
      .plugin(BaseInkPlugin)
      .read.marks()
      .map((m) => m.id);
    if (ids.length) editor.update((tx) => tx.plugin(BaseInkPlugin).remove(ids));
    editor.plugin(InkPlugin).api.setPicked([]);
  };

  return (
    <>
      <FixedToolbar className="h-11 justify-between rounded-none border-b px-2 sm:px-3">
        <ToolbarGroup>
          <DrawToolbarButton />
          <InkSwitchToolbarButton />
          <ToolbarButton onClick={clearPage} tooltip="Clear the page">
            <RotateCcwIcon className="size-3.5" />
          </ToolbarButton>
        </ToolbarGroup>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              className="h-7 rounded-full px-3 text-xs"
              data-slot="pengpt-clone-trigger"
              disabled={!engine}
              variant={cloned ? 'secondary' : 'outline'}
            >
              <PenLineIcon />
              {cloned ? 'Your hand' : 'Clone your hand'}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 space-y-2.5 text-xs">
            <div className="flex h-6 items-center justify-between text-muted-foreground">
              Write &ldquo;{SAMPLE}&rdquo; below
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
            {cloned && (
              <div
                className="text-muted-foreground"
                data-slot="pengpt-cloned-badge"
              >
                Cloned from &ldquo;{cloned.words.join(' ')}&rdquo;. Ready to
                reply in your hand.
              </div>
            )}
          </PopoverContent>
        </Popover>
      </FixedToolbar>

      <EditorContainer className="min-h-0 flex-1 bg-background">
        <Editor
          aria-label="Field journal page"
          className={EDITOR_CLS}
          variant="none"
        />
      </EditorContainer>

      <form
        className="mx-auto my-3 flex w-[calc(100%-2rem)] max-w-2xl shrink-0 items-center gap-1.5 rounded-full border bg-background/95 py-1.5 pr-1.5 pl-4 shadow-lg backdrop-blur-md"
        onSubmit={(e) => {
          e.preventDefault();
          if (writing) stop();
          else if (prompt.trim()) void write(replyFor(prompt));
        }}
      >
        <input
          aria-label="Ask the journal"
          className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          data-slot="pengpt-prompt-input"
          disabled={!engine}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Ask the journal…"
          value={prompt}
        />
        <Button
          className="rounded-full"
          data-slot={writing ? 'pengpt-stop-button' : 'pengpt-write-button'}
          disabled={!engine || !(writing || prompt.trim())}
          size="sm"
          variant={writing ? 'outline' : 'default'}
        >
          <PenLineIcon className={writing ? 'animate-pulse' : undefined} />
          {writing ? 'Stop' : cloned ? 'Reply in my hand' : 'Write back'}
        </Button>
      </form>
    </>
  );
}

export default function PenGptDemo() {
  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [
      ...BasicBlocksKit,
      ...InkKit,
      PenSheetPlugin.configure({ component: PenSheetElement }),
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
