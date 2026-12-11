'use client';

import { BadgeHelpIcon, SignatureIcon } from 'lucide-react';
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
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { type InkGestureEvent, InkGesturesController } from './ink-gestures';

const GESTURE_DOT_COLOR = {
  circle: '#7c3aed',
  'scratch-out': 'var(--editor-suggestion-1)',
  split: 'var(--editor-suggestion-1)',
} as const;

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
    action: 'Suggest a cut',
    anchor: 'completely unnecessary',
    color: '#d55e00',
    glyph: 'M3 12L7 6L10 14L14 6L17 12',
    label: 'Try scratch-out',
    name: 'Scratch out',
    stroke: (r: DOMRect, t: number): [number, number] => [
      r.left + 3 + (r.width - 6) * (1 - Math.abs(((t * 4) % 2) - 1)),
      r.top + r.height / 2 - 4 + t * 8,
    ],
  },
  {
    action: 'Split paragraph',
    anchor: 'Activation',
    color: '#0072b2',
    glyph: 'M12.5 3.5L7.5 16.5',
    label: 'Try split',
    name: 'Slice down',
    stroke: (r: DOMRect, t: number): [number, number] => [
      r.left + 6 - 16 * t + Math.sin(t * Math.PI) * 1.5,
      r.top - 16 + (r.height + 34) * t,
    ],
  },
  {
    action: 'Rewrite or bold',
    anchor: 'awkward lines',
    color: '#7c3aed',
    glyph:
      'M16.5 9.5C16.5 13 13.6 15.2 10 15.2C6.2 15.2 3.5 12.9 3.5 10C3.5 6.9 6.3 4.8 10.2 4.8C13.9 4.8 16.5 6.8 16.5 9.5Z',
    label: 'Try circle',
    name: 'Circle phrase',
    stroke: (r: DOMRect, t: number): [number, number] => [
      (r.left + r.right) / 2 + (r.width / 2 + 7) * Math.cos(t * 7.5 - 1.9),
      (r.top + r.bottom) / 2 + (r.height / 2 + 6) * Math.sin(t * 7.5 - 1.9),
    ],
  },
] as const;

const nextFrame = () => new Promise(requestAnimationFrame);

const phraseRects = (
  root: Element,
  phrase: string,
  scrollIntoView = false
): DOMRect[] => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(phrase) ?? -1;

    if (at === -1) continue;

    const range = document.createRange();

    range.setStart(node, at);
    range.setEnd(node, at + phrase.length);
    if (scrollIntoView) {
      node.parentElement?.scrollIntoView({ block: 'nearest' });
    }

    return [...range.getClientRects()].filter(
      (rect) => rect.width > 0 && rect.height > 0
    );
  }

  return [];
};

const phraseRect = (root: Element, phrase: string) =>
  phraseRects(root, phrase, true)[0] ?? null;

const buildCueScribblePaths = (
  canvas: HTMLElement,
  rects: readonly DOMRect[]
): string[] => {
  const canvasRect = canvas.getBoundingClientRect();

  return rects.map((rect) => {
    const parts: string[] = [];
    const midY = rect.top + rect.height / 2 - canvasRect.top;
    const left = rect.left + 3 - canvasRect.left;
    const width = Math.max(16, rect.width - 6);
    const steps = 64;
    const cycles = Math.max(3, Math.round(width / 26));

    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const x = left + width * t + Math.sin(t * cycles * Math.PI * 2) * 3.5;
      const y =
        midY +
        Math.cos(t * cycles * Math.PI * 2) * (rect.height * 0.34) +
        (t - 0.5) * 2;

      parts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
    }

    return parts.join(' ');
  });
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
    layer.dispatchEvent(
      new PointerEvent('pointerleave', { ...PEN_POINTER, bubbles: false })
    );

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
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...SuggestionKit, ...InkKit],
    userId: 'dana',
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="ink-gestures-demo"
    >
      <UserDirectoryProvider
        initialUsers={{ dana: { id: 'dana', name: 'Dana' } }}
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
  const [cuePaths, setCuePaths] = React.useState<readonly string[]>([]);
  const showCue = !playing && step === 0 && !lastGesture;

  // Arm the pen on first paint so any pointer, finger included, draws at once.
  React.useEffect(() => {
    editor.plugin(InkPlugin).api.setTool(EDITORIAL_PEN);
    editor.plugin(InkPlugin).api.setFingerDraws(true);
  }, [editor]);

  // Show a faint vermilion scribble cue over the first phrase until the reader acts.
  React.useEffect(() => {
    if (!showCue) return undefined;

    const canvas = canvasRef.current;

    if (!canvas) return undefined;

    const measure = () => {
      const editable = canvas.querySelector('[contenteditable]');

      if (!editable) return;

      const rects = phraseRects(editable, TOUR[0].anchor);

      setCuePaths(rects.length > 0 ? buildCueScribblePaths(canvas, rects) : []);
    };

    const frame = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);

    observer.observe(canvas);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [showCue]);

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
        <ToolbarGroup className="[&>div]:gap-1.5">
          <DrawToolbarButton />
          <ToolbarButton
            className="gap-1.5 px-2 text-xs font-medium"
            onClick={() => setGesturesEnabled((current) => !current)}
            pressed={gesturesEnabled}
            tooltip="Turn strokes into edits"
          >
            <SignatureIcon className="size-3.5" />
            <span>Gestures</span>
          </ToolbarButton>
        </ToolbarGroup>
        <ToolbarGroup>
          <UndoToolbarButton aria-label="Undo" />
          <RedoToolbarButton aria-label="Redo" />
        </ToolbarGroup>

        <div className="ms-auto flex items-center gap-1">
          <ModeToolbarButton />
          <Popover>
            <PopoverTrigger asChild>
              <ToolbarButton aria-label="Gesture guide">
                <BadgeHelpIcon />
              </ToolbarButton>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-3">
              <ul className="space-y-2 text-sm">
                {TOUR.map((item) => (
                  <li className="flex items-center gap-2.5" key={item.anchor}>
                    <svg
                      aria-hidden="true"
                      className="size-5 shrink-0"
                      fill="none"
                      viewBox="0 0 20 20"
                    >
                      <path
                        d={item.glyph}
                        stroke={item.color}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={1.8}
                      />
                    </svg>
                    <span className="font-medium text-foreground">
                      {item.name}
                    </span>
                    <span className="ms-auto text-xs text-muted-foreground">
                      {item.action}
                    </span>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        </div>
      </FixedToolbar>

      <div className="relative min-h-0 min-w-0 flex-1" ref={canvasRef}>
        <EditorFrame className="h-full">
          <EditorContainer className="bg-background">
            <Editor
              aria-label="Launch post draft"
              className="mx-auto max-w-2xl px-6 pt-14 pb-36 text-[17px] leading-[1.85] sm:px-12 [&_.editor-paragraph]:mb-3 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-[color-mix(in_oklab,var(--editor-suggestion-1)_12%,var(--background))]! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-[var(--editor-suggestion-1)]! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-[var(--editor-suggestion-1)]! [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-6 [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground"
              variant="none"
            />
            <InkGesturesController
              enabled={gesturesEnabled}
              onCircleDismiss={() => {
                setLastGesture(undefined);
                setStep((current) => (current >= TOUR.length ? 2 : current));
              }}
              onGesture={setLastGesture}
            />
          </EditorContainer>
        </EditorFrame>

        <SuggestionReviewBar
          className="[container-type:normal] absolute bottom-20 left-1/2 z-40 w-fit max-w-[calc(100%-2rem)] -translate-x-1/2 gap-x-1.5 rounded-xl border bg-background/95 px-2.5 shadow-lg backdrop-blur-md [&_[data-slot=button]]:px-1.5 [&_[data-slot=suggestion-review-counter]]:min-w-9 [&>*]:order-none [&>*]:ml-0 [&>[data-slot=suggestion-review-meta]]:min-w-0 [&>[data-slot=suggestion-review-meta]]:flex-none"
          showViewToggle={false}
        />

        {showCue && cuePaths.length > 0 && (
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-20 size-full overflow-visible"
            data-slot="ink-gesture-cue"
          >
            {cuePaths.map((d) => (
              <path
                d={d}
                fill="none"
                key={d}
                stroke={TOUR[0].color}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity={0.62}
                strokeWidth={2.5}
              />
            ))}
          </svg>
        )}

        <div
          className="absolute top-3 left-1/2 z-30 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-full border bg-background/95 py-1 ps-3 pe-1 text-xs shadow-xs backdrop-blur-sm"
          data-ink-ui=""
          data-slot="ink-gesture-status"
        >
          <span
            aria-live="polite"
            className="flex min-w-0 items-center gap-1.5 font-medium"
          >
            {lastGesture ? (
              <>
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: GESTURE_DOT_COLOR[lastGesture.kind],
                  }}
                />
                <span className="truncate text-foreground">
                  {lastGesture.label}
                </span>
              </>
            ) : step === 2 ? (
              <span className="truncate text-foreground/85">
                Circle a phrase to rewrite or bold
              </span>
            ) : (
              <span className="truncate text-foreground/85">
                <span className="max-sm:hidden">
                  Scratch out, slice, or circle any phrase
                </span>
                <span className="sm:hidden">Draw a gesture on any phrase</span>
              </span>
            )}
          </span>
          <Button
            className="h-6 shrink-0 rounded-full px-2.5 text-xs"
            disabled={playing}
            onClick={step < TOUR.length ? playNextGesture : onReset}
            size="sm"
          >
            {step < TOUR.length ? TOUR[step].label : 'Reset draft'}
          </Button>
        </div>
      </div>
    </>
  );
}
