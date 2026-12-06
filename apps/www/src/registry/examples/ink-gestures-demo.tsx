'use client';

import { cn } from 'cn';
import { BadgeHelpIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { InkPlugin } from 'platejs/ink/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DrawToolbarButton } from '@/registry/components/editor/draw-toolbar-button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { InkKit } from '@/registry/components/editor/ink';
import {
  type InkGestureEvent,
  InkGesturesController,
} from '@/registry/components/editor/ink-gestures';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const EDITORIAL_PEN = {
  brush: { color: '#d55e00', opacity: 1, size: 2.5 },
  type: 'draw',
} as const;

const createInitialValue = (): Value => [
  {
    children: [{ text: 'Offline sync, one year later' }],
    id: 'essay-title',
    level: 2,
    type: 'heading',
  },
  ...[
    'Launch post · Priya Raman · Draft 4 for copyedit',
    'Last spring we shipped a completely unnecessary setup screen that asked people to pick a sync mode before they had written a single note. Most of them closed the app instead.',
    'We deleted that screen in April. Activation climbed 23% within two weeks, and tickets about lost notes nearly disappeared.',
    'We also rewrote the awkward lines in our error messages, so a failed upload now says what happened and what to do next.',
    'Copy lock is Thursday at 5 PM. Mark anything that slows a reader down, and Dana takes the final read before it ships.',
  ].map((text, i) => ({
    children: [{ text }],
    id: `essay-p${i}`,
    type: 'paragraph',
  })),
];

// Strokes shaped to pass classifyInkGesture's scribble, slice and loop checks.
const TOUR = [
  {
    anchor: 'completely unnecessary',
    hint: 'Scratch out words to suggest a cut',
    label: 'Try scratch-out',
    stroke: (r: DOMRect, t: number): [number, number] => [
      r.left + 3 + (r.width - 6) * (1 - Math.abs(((t * 4) % 2) - 1)),
      r.top + r.height / 2 - 4 + t * 8,
    ],
  },
  {
    anchor: 'Activation',
    hint: 'Slice down between sentences to split',
    label: 'Try split',
    stroke: (r: DOMRect, t: number): [number, number] => [
      r.left - 2.5 + Math.sin(t * 3),
      r.top - 6 + (r.height + 12) * t,
    ],
  },
  {
    anchor: 'awkward lines',
    hint: 'Circle a phrase to rewrite or bold it',
    label: 'Try circle',
    stroke: (r: DOMRect, t: number): [number, number] => [
      (r.left + r.right) / 2 + (r.width / 2 + 7) * Math.cos(t * 7.5 - 1.9),
      (r.top + r.bottom) / 2 + (r.height / 2 + 6) * Math.sin(t * 7.5 - 1.9),
    ],
  },
] as const;

const nextFrame = () => new Promise(requestAnimationFrame);

const phraseRect = (root: Element, phrase: string) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(phrase) ?? -1;

    if (at === -1) continue;

    const range = document.createRange();

    range.setStart(node, at);
    range.setEnd(node, at + phrase.length);
    node.parentElement?.scrollIntoView({ block: 'nearest' });

    return range.getClientRects()[0] ?? null;
  }

  return null;
};

const PEN_POINTER = {
  bubbles: true,
  buttons: 1,
  isPrimary: true,
  pointerId: 41,
  pointerType: 'pen',
  pressure: 0.6,
} as const;

// Skips targets the reader already edited by hand; returns the next step.
const playTourStep = async (canvas: HTMLElement | null, from: number) => {
  const editable = canvas?.querySelector('[contenteditable]');
  const layer = canvas?.querySelector('[data-ink-layer]');

  if (!editable || !layer) return from;

  for (let at = from; at < TOUR.length; at += 1) {
    const rect = phraseRect(editable, TOUR[at].anchor);

    if (!rect) continue;

    for (let i = 0; i <= 48; i += 1) {
      const [clientX, clientY] = TOUR[at].stroke(rect, i / 48);
      const type = i === 0 ? 'pointerdown' : 'pointermove';

      if (i > 0) await nextFrame();
      layer.dispatchEvent(
        new PointerEvent(type, { ...PEN_POINTER, clientX, clientY })
      );
    }
    layer.dispatchEvent(new PointerEvent('pointerup', PEN_POINTER));

    return at + 1;
  }

  return TOUR.length;
};

export default function InkGesturesDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return <InkDraft key={resetKey} onReset={() => setResetKey(resetKey + 1)} />;
}

function InkDraft({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialValue(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...SuggestionKit,
      ...DiscussionKit,
      ...InkKit,
    ],
    userId: 'alice',
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="ink-gestures-demo"
    >
      <UserDirectoryProvider
        initialUsers={{ alice: { id: 'alice', name: 'Alice' } }}
      >
        <EditorRoot authored={{ intent: 'propose' }} editor={editor}>
          <InkWorkspace onReset={onReset} />
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}

function InkWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const [gesturesEnabled, setGesturesEnabled] = React.useState(true);
  const [lastGesture, setLastGesture] = React.useState<InkGestureEvent>();
  const [step, setStep] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);

  // Arm the pen on first paint so any pointer, finger included, draws at once.
  React.useEffect(() => {
    editor.plugin(InkPlugin).api.setTool(EDITORIAL_PEN);
    editor.plugin(InkPlugin).api.setFingerDraws(true);
  }, [editor]);

  const playNextGesture = async () => {
    setPlaying(true);
    setGesturesEnabled(true);
    editor.plugin(InkPlugin).api.setTool(EDITORIAL_PEN);
    await nextFrame();
    setStep(await playTourStep(canvasRef.current, step));
    setPlaying(false);
  };

  return (
    <>
      <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b px-2 sm:px-3">
        <ToolbarGroup>
          <DrawToolbarButton />
          <ToolbarButton
            className="gap-1.5 px-2 text-xs font-medium"
            onClick={() => setGesturesEnabled((current) => !current)}
            pressed={gesturesEnabled}
            tooltip="Turn strokes into edits"
          >
            <PlateAiIcon className="size-3.5" />
            <span className="hidden sm:inline">Gestures</span>
          </ToolbarButton>
          <UndoToolbarButton aria-label="Undo" />
          <RedoToolbarButton aria-label="Redo" />
        </ToolbarGroup>

        <div className="ms-auto flex items-center gap-1">
          <Button
            className="h-7 rounded-full px-3 text-xs"
            disabled={playing}
            onClick={step < TOUR.length ? playNextGesture : onReset}
            size="sm"
          >
            {step < TOUR.length ? TOUR[step].label : 'Reset draft'}
          </Button>
          <ModeToolbarButton />
          <Popover>
            <PopoverTrigger asChild>
              <ToolbarButton aria-label="Gesture guide">
                <BadgeHelpIcon />
              </ToolbarButton>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 space-y-1 text-sm">
              {TOUR.map((item) => (
                <p key={item.anchor}>{item.hint}</p>
              ))}
            </PopoverContent>
          </Popover>
        </div>
      </FixedToolbar>

      <div className="relative min-h-0 min-w-0 flex-1" ref={canvasRef}>
        <EditorFrame className="h-full">
          <EditorContainer className="bg-background">
            <Editor
              aria-label="Launch post draft"
              className="mx-auto max-w-2xl px-6 pt-14 pb-32 text-[17px] leading-[1.85] sm:px-12 [&_.editor-paragraph]:mb-3 [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-6 [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground"
              variant="none"
            />
            <InkGesturesController
              enabled={gesturesEnabled}
              onGesture={setLastGesture}
            />
          </EditorContainer>
        </EditorFrame>

        <SuggestionReviewBar className="absolute bottom-20 left-1/2 z-40 max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full border bg-background/95 px-3 py-1.5 shadow-lg backdrop-blur-md" />

        <span
          aria-live="polite"
          className={cn(
            'pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full px-3 py-1 text-xs font-medium whitespace-nowrap',
            lastGesture
              ? 'animate-out fade-out-0 fill-mode-forwards bg-foreground text-background shadow-md [animation-delay:2400ms] [animation-duration:500ms]'
              : 'border bg-background/90 text-muted-foreground shadow-xs backdrop-blur-sm'
          )}
          data-slot="ink-gesture-status"
          key={lastGesture?.id ?? 'hint'}
        >
          {lastGesture?.label ?? 'Scratch out, slice, or circle any phrase'}
        </span>
      </div>
    </>
  );
}
