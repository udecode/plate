'use client';

import { PenLineIcon, RefreshCwIcon, RotateCcwIcon } from 'lucide-react';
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
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import { InkKit } from '@/registry/components/editor/ink';
import { registerInkSendHandler } from '@/registry/components/editor/ink-dock';
import { InkSwitchToolbarButton } from '@/registry/components/editor/ink-switch-toolbar-button';
import type { PenStroke } from '@/registry/components/editor/pengpt-engine';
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

const SAMPLE = 'hello world';
const HANDS = ['Sam', 'Clara', 'Milo', 'Nora', 'Theo'];
const PROMPTS = [
  'Will the fog lift before the supply boat comes?',
  'What should I cook with the last of the potatoes?',
  'Is it strange to miss the city out here?',
];

// Keyword patterns, checked in order, so each starter question finds its reply.
const REPLIES = {
  'fog|tide|boat|storm': 'Give it till the tide turns. This fog lifts by ten.',
  'cook|potato|eat|soup': 'Roast them hard with salt. Save one for the soup.',
  'miss|lonely|home|city': 'Not strange at all. Missing it means it mattered.',
  'sleep|tired|night|dark': 'Trim the wick, boil the kettle, and rest a while.',
  'hello|hi|hey': 'Hello, keeper. The kettle is warm and the lamp is lit.',
};

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Kettle Point, the night after the storm' }],
    level: 2,
    type: 'heading',
  },
  ...[
    'Field journal · Oct 14, 11:40 PM · Mara Lindqvist',
    'The wind dropped around eleven. The lamp keeps turning for no one and the radio is all static, so tonight I am asking the page instead.',
  ].map((text) => ({ children: [{ text }], type: 'paragraph' })),
  { children: [{ text: '' }], id: 'pengpt-sheet', type: 'penSheet' },
];

const buildLocalReply = (prompt: string) => {
  const asked = prompt.toLowerCase();
  const match = Object.entries(REPLIES).find(([words]) =>
    new RegExp(`\\b(${words})`).test(asked)
  );

  if (match) return match[1];
  return asked.trim().endsWith('?')
    ? 'Hard to say from here. Sleep on it and ask again at first light.'
    : 'Noted in the margin. I will keep it safe until morning.';
};

// Ink marks keep their color, so pick one that reads on the current theme.
const inkColor = () =>
  document.documentElement.classList.contains('dark') ? '#a5b4fc' : '#1e3a8a';

const toPath = (stroke: PenStroke) =>
  `M${stroke.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L')}`;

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
  const pen = usePenGpt({ editor, sheetId: 'pengpt-sheet' });
  const [strokes, setStrokes] = React.useState<PenStroke[]>([]);
  const [hand, setHand] = React.useState(0);
  const [temperature, setTemperature] = React.useState(0.15);
  const [prompt, setPrompt] = React.useState(PROMPTS[0]);
  // The stroke in progress lives outside React so drawing never re-renders.
  const draft = React.useRef<Array<[number, number]>>([]);
  const draftPath = React.useRef<SVGPathElement>(null);

  const { clonedSample, error, status, writers } = pen.state;
  const writing = status === 'writing';
  const mine = hand === -1 && clonedSample !== null;
  const cta = writing ? 'Stop' : mine ? 'Reply in my hand' : 'Write back';
  const handIds = [...(clonedSample ? [-1] : []), ...HANDS.keys()];
  const write = (text: string) =>
    pen.writeReply({
      brush: { ...PEN_DEFAULT_REPLY_BRUSH, color: inkColor() },
      temperature,
      text,
      useCloned: mine,
      writer: writers[Math.max(hand, 0) % writers.length] ?? 'sam',
    });
  const onInkSend = React.useEffectEvent(() =>
    write('Saw your sketch. Leave it here and we can finish it at dawn.')
  );
  React.useEffect(() => registerInkSendHandler(editor, onInkSend), [editor]);

  const drawDraft = (points: Array<[number, number]>) => {
    draft.current = points;
    draftPath.current?.setAttribute('d', points.length ? toPath(points) : '');
  };
  const addPoint = ({ nativeEvent }: React.PointerEvent) =>
    drawDraft([...draft.current, [nativeEvent.offsetX, nativeEvent.offsetY]]);
  const finishDraft = () => {
    const points = draft.current;
    drawDraft([]);
    if (points.length < 2) return;
    setStrokes([...strokes, points]);
    setHand(-1);
    pen.cloneFromStrokes([...strokes, points], SAMPLE);
  };
  const clearSample = () => {
    setStrokes([]);
    pen.clearClonedStyle();
  };
  const clearPage = () => {
    pen.cancel();
    pen.resetCursor();
    const ink = editor.plugin(BaseInkPlugin);
    const ids = ink.read.marks().map((m) => m.id);
    if (ids.length > 0) {
      editor.update((tx) => tx.plugin(BaseInkPlugin).remove(ids));
    }
    editor.plugin(InkPlugin).api.setPicked([]);
  };

  return (
    <div className="flex h-full flex-col bg-background" data-slot="pengpt-demo">
      <EditorRoot editor={editor}>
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
                disabled={status === 'loading'}
                variant={mine ? 'secondary' : 'outline'}
              >
                <PenLineIcon />
                Clone your hand
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 space-y-3 text-xs">
              <div className="flex h-6 items-center justify-between text-muted-foreground">
                Write &ldquo;{SAMPLE}&rdquo; below with a pen or mouse.
                {strokes.length > 0 ? (
                  <Button onClick={clearSample} size="xs" variant="ghost">
                    Clear
                  </Button>
                ) : null}
              </div>
              <div
                aria-label={`Write ${SAMPLE} to clone your handwriting`}
                className="relative grid h-20 cursor-crosshair touch-none place-items-center rounded-lg border border-stone-200/90 bg-[#fffdf8] font-serif text-2xl text-stone-300 italic select-none dark:border-stone-800 dark:bg-[#191815] dark:text-stone-700"
                data-slot="pengpt-sample-pad"
                onPointerCancel={finishDraft}
                onPointerDown={(event) => {
                  if (status === 'loading' || event.button !== 0) return;
                  if (event.isTrusted) {
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                  }
                  addPoint(event);
                }}
                onPointerMove={(e) => draft.current.length && addPoint(e)}
                onPointerUp={finishDraft}
                role="application"
              >
                {strokes.length > 0 ? null : SAMPLE}
                <svg
                  aria-hidden
                  className="pointer-events-none absolute inset-0 size-full stroke-stone-800 dark:stroke-indigo-200"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2.2}
                >
                  {strokes.map((stroke, index) => (
                    <path d={toPath(stroke)} key={index} />
                  ))}
                  <path ref={draftPath} />
                </svg>
              </div>
              <div className="flex flex-wrap gap-1 border-t pt-3">
                {handIds.map((id) => (
                  <Button
                    aria-pressed={(mine ? -1 : Math.max(hand, 0)) === id}
                    className="h-7 rounded-full px-2.5 text-xs aria-pressed:bg-secondary"
                    data-slot={id < 0 ? 'pengpt-cloned-badge' : 'pengpt-hand'}
                    key={id}
                    onClick={() => setHand(id)}
                    variant="ghost"
                  >
                    {HANDS[id] ?? 'Your hand'}
                  </Button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-muted-foreground">
                Neat
                <input
                  aria-label="Handwriting looseness"
                  className="flex-1 accent-foreground"
                  max={0.6}
                  min={0}
                  onChange={(e) => setTemperature(e.target.valueAsNumber)}
                  step={0.05}
                  type="range"
                  value={temperature}
                />
                Loose
              </label>
            </PopoverContent>
          </Popover>
        </FixedToolbar>

        <EditorContainer className="min-h-0 flex-1 bg-background">
          <Editor
            aria-label="Field journal page"
            className="mx-auto max-w-2xl px-6 pt-12 pb-20 text-[17px] leading-[1.8] sm:px-12 [&_.editor-paragraph]:mb-3 [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:font-serif [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-5 [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground"
            variant="none"
          />
        </EditorContainer>

        <form
          className="mx-auto my-3 flex w-[calc(100%-2rem)] max-w-2xl shrink-0 items-center gap-1.5 rounded-full border bg-background/95 py-1.5 pr-1.5 pl-4 shadow-lg backdrop-blur-md"
          onSubmit={(event) => {
            event.preventDefault();
            if (writing) pen.cancel();
            else if (prompt.trim()) write(buildLocalReply(prompt));
          }}
        >
          <input
            aria-label="Ask the journal"
            className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            data-slot="pengpt-prompt-input"
            disabled={status === 'loading'}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Ask the journal…"
            title={error ?? undefined}
            value={prompt}
          />
          <Button
            aria-label="Try another question"
            className="rounded-full"
            onClick={() =>
              setPrompt(PROMPTS[(PROMPTS.indexOf(prompt) + 1) % PROMPTS.length])
            }
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <RefreshCwIcon />
          </Button>
          <Button
            className="rounded-full"
            data-slot={writing ? 'pengpt-stop-button' : 'pengpt-write-button'}
            disabled={status === 'loading' || !(writing || prompt.trim())}
            size="sm"
            variant={writing ? 'outline' : 'default'}
          >
            <PenLineIcon className={writing ? 'animate-pulse' : undefined} />
            {cta}
          </Button>
        </form>
      </EditorRoot>
    </div>
  );
}
