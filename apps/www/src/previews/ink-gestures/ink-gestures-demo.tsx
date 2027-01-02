'use client';

import {
  BadgeHelpIcon,
  BoldIcon,
  CheckIcon,
  PencilLineIcon,
  SignatureIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { type Block, byId, elementOf, hasPlugin, type NodeJSON } from 'platejs';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredEditor,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import { resolveDOMNode } from 'platejs/dom';
import {
  type InkBox,
  type InkLine,
  type InkMark,
  strokeToSvgPath,
  inkCopy,
  inkMarks,
} from 'platejs/ink';
import { inkSetTool, inkSetFingerDraws } from 'platejs/ink/react';
import {
  EditorRoot,
  measureRangeAnchors,
  type Editor as PlateEditor,
  type RangeAnchorTarget,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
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
import { inkMeasureAnchor } from '@/registry/lib/ink-anchored-mark';

import {
  applyCircleBold,
  applyCircleDelete,
  applyCircleReplace,
  applyScratchOutGesture,
  applySplitGesture,
  classifyInkGesture,
  consumeGestureMark,
  extractInkWords,
  type InkGestureKind,
  type InkGestureMatch,
  offsetPoint,
  pickDominantInkBlock,
  suggestInlineEdits,
} from './ink-gestures-engine';

type CircleMatch = Extract<InkGestureMatch, { kind: 'circle' }>;
type CircleState = Readonly<{
  match: CircleMatch;
  rect: InkBox;
  strokePath: string;
  strokeWidth: number;
}>;
type Ghost = Readonly<{ color: string; d: string; id: number; w: number }>;

const COLORS: Record<InkGestureKind, string> = {
  circle: '#7c3aed',
  'scratch-out': '#d55e00',
  split: '#0072b2',
};
const PEN = {
  brush: { color: '#d55e00', opacity: 1, size: 2.5 },
  type: 'draw',
} as const;
const PTR = {
  bubbles: true,
  buttons: 1,
  isPrimary: true,
  pointerId: 41,
  pointerType: 'pen',
  pressure: 0.6,
} as const;
const EDITOR_CLS =
  'mx-auto max-w-2xl px-6 pt-14 pb-44 text-[15.5px] leading-[1.65] sm:px-12 sm:text-[16.5px] sm:leading-[1.68] [&_.editor-paragraph]:mb-2 [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-4 [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground';
const REVIEW_CLS =
  '[container-type:normal] pointer-events-auto w-fit max-w-full flex-nowrap gap-x-1.5 rounded-xl border bg-background/95 px-2 py-1 shadow-lg backdrop-blur-md md:min-h-0 md:py-1 [&_button]:h-7 [&_button]:min-h-0 [&_button]:min-w-7 [&_button]:px-1.5 [&_[data-slot=suggestion-review-author]]:max-sm:hidden [&_[data-slot=suggestion-review-counter]]:min-w-9 [&>*]:order-none [&>*]:ml-0 [&>[data-slot=suggestion-review-meta]]:min-w-0 [&>[data-slot=suggestion-review-meta]]:flex-none';

const createInitialValue = (): readonly NodeJSON[] => [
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

const TOUR = [
  {
    action: 'Suggest a cut',
    anchor: 'completely unnecessary',
    blockId: 'essay-p1',
    color: '#d55e00',
    glyph: 'M3 12L7 6L10 14L14 6L17 12',
    label: 'Try scratch-out',
    multiLine: true,
    name: 'Scratch out',
    stroke: (r: InkBox, t: number): [number, number] => [
      r.left + 3 + (r.width - 6) * (1 - Math.abs(((t * 4) % 2) - 1)),
      r.top + r.height / 2 - 4 + t * 8,
    ],
  },
  {
    action: 'Split paragraph',
    anchor: 'Activation',
    blockId: 'essay-p2',
    color: '#0072b2',
    glyph: 'M12.5 3.5L7.5 16.5',
    label: 'Try split',
    multiLine: false,
    name: 'Slice down',
    stroke: (r: InkBox, t: number): [number, number] => [
      r.left + 6 - 12 * t + Math.sin(t * Math.PI) * 1.5,
      r.top - 8 + (r.height + 18) * t,
    ],
  },
  {
    action: 'Rewrite or bold',
    anchor: 'awkward lines',
    blockId: 'essay-p3',
    color: '#7c3aed',
    glyph:
      'M16.5 9.5C16.5 13 13.6 15.2 10 15.2C6.2 15.2 3.5 12.9 3.5 10C3.5 6.9 6.3 4.8 10.2 4.8C13.9 4.8 16.5 6.8 16.5 9.5Z',
    label: 'Try circle',
    multiLine: false,
    name: 'Circle phrase',
    stroke: (r: InkBox, t: number): [number, number] => [
      r.left + r.width / 2 + (r.width / 2 + 4) * Math.cos(t * 7.5 - 1.9),
      r.top + r.height / 2 + (r.height / 2 + 5) * Math.sin(t * 7.5 - 1.9),
    ],
  },
] as const;

const nextFrame = () => new Promise(requestAnimationFrame);
const r1 = (n: number) => Math.round(n * 10) / 10;
const clip = (s: string, max = 28) =>
  s.trim().length > max ? `${s.trim().slice(0, max - 1)}…` : s.trim();

const measureWords = (
  editor: PlateEditor,
  block: Block,
  blockEl: HTMLElement,
  text: string,
  lines: readonly InkLine[]
) => {
  const tokens = extractInkWords(text, lines);
  const targets: RangeAnchorTarget[] = tokens.map((t) => ({
    kind: 'range',
    range: {
      anchor: offsetPoint(block, t.start),
      focus: offsetPoint(block, t.end),
    },
  }));
  const rects = measureRangeAnchors(editor, targets, { container: blockEl });

  return tokens.flatMap((t, i) => {
    const r = rects[i]?.relativeRect;

    return r && (r.width > 0 || r.height > 0)
      ? [{ ...t, height: r.height, left: r.left, top: r.top, width: r.width }]
      : [];
  });
};

const cuePathsFor = (boxes: readonly InkBox[]) =>
  boxes.map((b) => {
    const [midY, w] = [b.top + b.height / 2, Math.max(16, b.width - 6)];
    const cycles = Math.max(3, Math.round(w / 26));

    return strokeToSvgPath(
      Array.from({ length: 65 }, (_, i) => {
        const t = i / 64;
        const a = t * cycles * Math.PI * 2;

        return {
          x: r1(b.left + 3 + w * t + Math.sin(a) * 3.5),
          y: r1(midY + Math.cos(a) * b.height * 0.34 + (t - 0.5) * 2),
        };
      })
    );
  });

const playTourStep = async (
  editor: PlateEditor,
  canvas: HTMLElement | null,
  from: number
) => {
  const layer = canvas?.querySelector('[data-ink-layer]');

  if (!layer) return from;
  for (let at = from; at < TOUR.length; at += 1) {
    const item = TOUR[at];
    const key = byId(editor, item.blockId);
    const el = key ? resolveDOMNode(editor, key) : null;

    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' });
    const a = inkMeasureAnchor(editor, {
      blockId: item.blockId,
      kind: 'text',
      occurrence: 0,
      text: item.anchor,
    });
    const lineRects = (a?.rangeGeometry?.rects ?? []).filter(
      (r) => r.width > 0 && r.height > 0
    );
    const rects =
      lineRects.length > 0
        ? item.multiLine
          ? lineRects
          : [lineRects[0]]
        : a?.geometry.viewportRect &&
            a.geometry.viewportRect.width > 0 &&
            a.geometry.viewportRect.height > 0
          ? [a.geometry.viewportRect]
          : [];

    if (rects.length === 0) continue;
    const points: Array<[number, number]> = [];
    const stepsPerRect = Math.max(24, Math.round(48 / rects.length));

    for (let rIdx = 0; rIdx < rects.length; rIdx += 1) {
      const rect = rects[rIdx];

      const prev = points.at(-1);

      if (rIdx > 0 && prev) {
        const prevRect = rects[rIdx - 1];
        const start = item.stroke(rect, 0);
        // Route horizontally through the inter-line leading gap so wrapped
        // phrases never clip unrelated words on either line.
        const gapY = (prevRect.top + prevRect.height + rect.top) / 2;

        points.push([prev[0], gapY]);
        points.push([(prev[0] + start[0]) / 2, gapY]);
        points.push([start[0], gapY]);
      }
      for (let i = 0; i <= stepsPerRect; i += 1) {
        points.push(item.stroke(rect, i / stepsPerRect));
      }
    }

    for (let i = 0; i < points.length; i += 1) {
      const [clientX, clientY] = points[i];

      if (i > 0) await nextFrame();
      layer.dispatchEvent(
        new PointerEvent(i === 0 ? 'pointerdown' : 'pointermove', {
          ...PTR,
          clientX,
          clientY,
        })
      );
    }
    layer.dispatchEvent(new PointerEvent('pointerup', PTR));
    layer.dispatchEvent(
      new PointerEvent('pointerleave', { ...PTR, bubbles: false })
    );

    return at + 1;
  }

  return TOUR.length;
};

const StrokeSvg = ({
  children,
  className = 'z-[55]',
  slot,
}: {
  children: React.ReactNode;
  className?: string;
  slot: string;
}) => (
  <svg
    aria-hidden="true"
    className={`pointer-events-none absolute inset-0 size-full overflow-visible ${className}`}
    data-slot={slot}
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
);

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

  React.useEffect(() => {
    if (hasPlugin(editor, AuthoredPlugin)) {
      authoredSetView(editor, { intent: 'propose' });
    }
  }, [editor]);

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="ink-gestures-demo"
    >
      <UserDirectoryProvider
        initialUsers={{ dana: { id: 'dana', name: 'Dana' } }}
      >
        <EditorRoot editor={authoredEditor(editor)}>
          <InkWorkspace onReset={onReset} />
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}

function InkWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const [scrollEl, setScrollEl] = React.useState<HTMLElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const seenIdsRef = React.useRef<Set<string>>(new Set());
  const nextIdRef = React.useRef(1);
  const getScrollEl = () =>
    canvasRef.current?.querySelector<HTMLElement>('[data-editor-scroll]') ??
    canvasRef.current;
  const setCanvasNode = React.useCallback((node: HTMLDivElement | null) => {
    canvasRef.current = node;
    setScrollEl(
      node?.querySelector<HTMLElement>('[data-editor-scroll]') ?? node
    );
  }, []);

  const [enabled, setEnabled] = React.useState(true);
  const [last, setLast] = React.useState<{
    id: number;
    kind: InkGestureKind;
    label: string;
  }>();
  const [step, setStep] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);
  const [cuePaths, setCuePaths] = React.useState<readonly string[]>([]);
  const [circle, setCircle] = React.useState<CircleState | null>(null);
  const [targetEl, setTargetEl] = React.useState<HTMLDivElement | null>(null);
  const [draft, setDraft] = React.useState('');
  const [ghosts, setGhosts] = React.useState<readonly Ghost[]>([]);
  const showCue = !playing && step === 0 && !last;

  const nextId = () => {
    nextIdRef.current += 1;

    return nextIdRef.current;
  };
  const emit = (kind: InkGestureKind, label: string) =>
    setLast({ id: nextId(), kind, label });

  const runAuthored = (
    kind: InkGestureKind,
    run: () => boolean,
    proposeLabel: string,
    directLabel: string
  ) => {
    const prev = new Set(
      hasPlugin(editor, AuthoredPlugin)
        ? authoredChanges(editor).map((g) => g.id)
        : []
    );

    if (!run()) return false;
    const view = hasPlugin(editor, AuthoredPlugin)
      ? authoredView(editor)
      : null;

    if (hasPlugin(editor, AuthoredPlugin)) {
      const groups = authoredChanges(editor);
      const created = groups.find((g) => !prev.has(g.id)) ?? groups.at(-1);

      if (created) authoredSetView(editor, { activeId: created.id });
    }
    emit(
      kind,
      view && 'intent' in view && view.intent === 'propose'
        ? proposeLabel
        : directLabel
    );

    return true;
  };

  const applyGesture = React.useEffectEvent(
    (
      match: InkGestureMatch,
      mark: InkMark,
      blockEl: HTMLElement,
      markBlock: InkMark['blocks'][number]
    ) => {
      const br = blockEl.getBoundingClientRect();
      const currentScrollEl = getScrollEl();
      const cr = currentScrollEl?.getBoundingClientRect();
      const [dx, dy] = cr
        ? [
            br.left - cr.left + (currentScrollEl?.scrollLeft ?? 0),
            br.top - cr.top + (currentScrollEl?.scrollTop ?? 0),
          ]
        : [0, 0];
      const d = cr
        ? strokeToSvgPath(
            mark.samples.map(([x, y]) => ({
              x: r1(x + dx - markBlock.left),
              y: r1(y + dy - markBlock.top),
            }))
          )
        : '';
      const w = Math.max(2.5, mark.brush.size);

      if (match.kind !== 'circle') {
        if (d) {
          const id = nextId();

          setGhosts((c) => [...c, { color: COLORS[match.kind], d, id, w }]);
          window.setTimeout(
            () => setGhosts((c) => c.filter((g) => g.id !== id)),
            280
          );
        }
        const ok =
          match.kind === 'scratch-out'
            ? runAuthored(
                'scratch-out',
                () => applyScratchOutGesture(editor, match),
                `Suggested cut: \u201C${clip(match.text)}\u201D`,
                `Deleted \u201C${clip(match.text)}\u201D`
              )
            : runAuthored(
                'split',
                () => applySplitGesture(editor, match),
                'Suggested paragraph split',
                'Split paragraph'
              );

        if (ok) setCircle(null);

        return;
      }

      consumeGestureMark(editor, match.markId);
      if (!cr) return;
      setCircle({
        match,
        rect: {
          height: match.rect.height,
          left: match.rect.left + dx,
          top: match.rect.top + dy,
          width: match.rect.width,
        },
        strokePath: d,
        strokeWidth: w,
      });
      setDraft(match.text);
      emit('circle', `Circled \u201C${clip(match.text)}\u201D`);
    }
  );

  const handleCommit = React.useEffectEvent(() => {
    const added = inkMarks(editor).filter((m) => {
      if (seenIdsRef.current.has(m.id)) return false;
      seenIdsRef.current.add(m.id);

      return true;
    });

    if (!enabled || added.length !== 1) return;
    const [mark] = added;
    const dominant = pickDominantInkBlock(mark, (id) => inkCopy(editor, id));

    if (!dominant) return;
    const { block: markBlock, copy } = dominant;
    const key = byId(editor, copy.block);
    const entry = key ? elementOf(editor, key) : null;
    const blockEl = key ? resolveDOMNode(editor, key) : null;

    if (!entry || !(blockEl instanceof HTMLElement)) {
      return;
    }
    const match = classifyInkGesture({
      blockId: copy.block,
      blockLeft: markBlock.left,
      blockTop: markBlock.top,
      copy,
      mark,
      words: measureWords(editor, entry, blockEl, copy.text, copy.lines),
    });

    if (match) {
      queueMicrotask(() => applyGesture(match, mark, blockEl, markBlock));
    }
  });

  React.useEffect(() => {
    inkSetTool(editor, PEN);
    inkSetFingerDraws(editor, true);
    seenIdsRef.current = new Set(inkMarks(editor).map((m) => m.id));

    return editor.subscribe(handleCommit);
  }, [editor]);

  React.useEffect(() => {
    const canvas = canvasRef.current;

    if (!showCue || !canvas) return undefined;
    let [frame, tries] = [0, 0];
    const measure = () => {
      const a = inkMeasureAnchor(
        editor,
        {
          blockId: TOUR[0].blockId,
          kind: 'text',
          occurrence: 0,
          text: TOUR[0].anchor,
        },
        { container: canvas }
      );

      if (a?.segmentBoxes.length) {
        setCuePaths(cuePathsFor(a.segmentBoxes));
      } else if (tries < 20) {
        tries += 1;
        frame = requestAnimationFrame(measure);
      }
    };

    frame = requestAnimationFrame(measure);
    const obs = new ResizeObserver(measure);

    obs.observe(canvas);

    return () => {
      cancelAnimationFrame(frame);
      obs.disconnect();
    };
  }, [editor, showCue]);

  const stepIdx = step;
  const reset = () => {
    setCircle(null);
    setLast(undefined);
    setStep((cur) => (cur >= TOUR.length ? 2 : cur));
  };
  const runCircle = (run: () => boolean, propose: string, direct: string) => {
    runAuthored('circle', run, propose, direct);
    setCircle(null);
  };
  const commitReplace = (next: string, reason: string) => {
    const t = next.trim();

    if (circle && t && t !== circle.match.text) {
      runAuthored(
        'circle',
        () => applyCircleReplace(editor, circle.match, t, reason),
        `Suggested \u201C${clip(t)}\u201D`,
        `Replaced with \u201C${clip(t)}\u201D`
      );
    }
    setCircle(null);
  };
  const playNext = async () => {
    setPlaying(true);
    setEnabled(true);
    inkSetTool(editor, PEN);
    await nextFrame();
    setStep(await playTourStep(editor, canvasRef.current, step));
    setPlaying(false);
  };
  const suggestions = React.useMemo(
    () => (circle ? suggestInlineEdits(circle.match.text) : []),
    [circle]
  );

  return (
    <>
      <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b px-2 sm:px-3">
        <ToolbarGroup className="[&>div]:gap-1.5">
          <DrawToolbarButton />
          <ToolbarButton
            className="gap-1.5 px-2 text-xs font-medium"
            onClick={() => setEnabled((c) => !c)}
            pressed={enabled}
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

      <div
        className={`relative min-h-0 min-w-0 flex-1 ${circle ? '[&_[data-ink-ui]:has([data-ink-dock])]:hidden' : ''}`}
        ref={setCanvasNode}
      >
        <EditorFrame className="h-full">
          <EditorContainer className="bg-background">
            <Editor
              aria-label="Launch post draft"
              className={EDITOR_CLS}
              variant="none"
            />
            {ghosts.length > 0 && (
              <StrokeSvg slot="ink-gesture-ghost">
                {ghosts.map((g) => (
                  <path
                    className="animate-out opacity-80 fade-out-0 fill-mode-forwards"
                    d={g.d}
                    key={g.id}
                    stroke={g.color}
                    strokeWidth={g.w}
                    style={{
                      animationDelay: '60ms',
                      animationDuration: '220ms',
                    }}
                  />
                ))}
              </StrokeSvg>
            )}
            {circle && (
              <>
                <div
                  aria-hidden
                  className="pointer-events-none absolute z-[55] rounded-sm bg-violet-500/10"
                  data-slot="ink-gesture-target"
                  ref={setTargetEl}
                  style={{
                    height: circle.rect.height + 2,
                    left: circle.rect.left - 2,
                    top: circle.rect.top - 1,
                    width: circle.rect.width + 4,
                  }}
                />
                {circle.strokePath && (
                  <StrokeSvg
                    className="z-[56]"
                    slot="ink-gesture-circle-stroke"
                  >
                    <path
                      d={circle.strokePath}
                      stroke={COLORS.circle}
                      strokeOpacity={0.85}
                      strokeWidth={circle.strokeWidth}
                    />
                  </StrokeSvg>
                )}
                {targetEl && (
                  <FloatingPopover
                    key={`${circle.match.blockId}:${circle.match.start}:${circle.match.end}`}
                    open
                    onOpenChange={(open) => !open && reset()}
                  >
                    <FloatingPopoverAnchor element={targetEl} />
                    <FloatingPopoverContent
                      boundary={scrollEl}
                      className="pointer-events-auto z-[60] w-[min(304px,calc(100vw-1.5rem))] rounded-xl border bg-popover/98 p-2.5 text-popover-foreground shadow-lg ring-1 ring-black/5 backdrop-blur-md dark:ring-white/10"
                      data-ink-ui=""
                      data-slot="ink-gesture-popover"
                      side="bottom"
                      sideOffset={10}
                      onInitialFocus={(e) => {
                        e.preventDefault();
                        inputRef.current?.focus({ preventScroll: true });
                        inputRef.current?.select();
                      }}
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                          <PencilLineIcon className="size-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
                          <span className="truncate">
                            Edit &ldquo;{clip(circle.match.text, 22)}&rdquo;
                          </span>
                        </div>
                        <Button
                          aria-label="Close inline edit"
                          className="size-6 shrink-0"
                          onClick={reset}
                          size="icon-sm"
                          variant="ghost"
                        >
                          <XIcon className="size-3.5" />
                        </Button>
                      </div>
                      <form
                        className="flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          commitReplace(
                            draft,
                            'Edited circled span with ink gesture'
                          );
                        }}
                      >
                        <Input
                          aria-label="Replacement text"
                          className="h-8 text-xs"
                          onChange={(e) => setDraft(e.target.value)}
                          placeholder="Replace circled text..."
                          ref={inputRef}
                          value={draft}
                        />
                        <Button
                          aria-label="Apply edit"
                          className="h-8 shrink-0 px-2.5 text-xs"
                          disabled={
                            !draft.trim() || draft.trim() === circle.match.text
                          }
                          size="sm"
                          type="submit"
                        >
                          <CheckIcon className="me-1 size-3.5" />
                          Apply
                        </Button>
                      </form>
                      {suggestions.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {suggestions.map((item) => (
                            <button
                              className="inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/50 px-2 py-1 text-left text-xs transition-colors hover:border-violet-500/50 hover:bg-violet-500/10"
                              key={item.label}
                              onClick={() =>
                                commitReplace(
                                  item.replacement,
                                  `${item.label} circled span with ink gesture`
                                )
                              }
                              title={item.description}
                              type="button"
                            >
                              <span className="shrink-0 font-medium text-violet-700 dark:text-violet-300">
                                {item.label}:
                              </span>
                              <span className="truncate text-foreground">
                                {item.replacement}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="mt-2 flex items-center justify-between border-t pt-1.5">
                        <div className="flex items-center gap-1">
                          <Button
                            className="h-7 px-2 text-xs"
                            onClick={() =>
                              runCircle(
                                () => applyCircleBold(editor, circle.match),
                                `Suggested bold: \u201C${clip(circle.match.text)}\u201D`,
                                `Bolded \u201C${clip(circle.match.text)}\u201D`
                              )
                            }
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            <BoldIcon className="me-1 size-3.5" />
                            Bold
                          </Button>
                          <Button
                            className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                            onClick={() =>
                              runCircle(
                                () => applyCircleDelete(editor, circle.match),
                                `Suggested cut: \u201C${clip(circle.match.text)}\u201D`,
                                `Deleted \u201C${clip(circle.match.text)}\u201D`
                              )
                            }
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            <Trash2Icon className="me-1 size-3.5" />
                            Delete
                          </Button>
                        </div>
                        <span className="text-xs text-muted-foreground">
                          Tracked edit
                        </span>
                      </div>
                    </FloatingPopoverContent>
                  </FloatingPopover>
                )}
              </>
            )}
          </EditorContainer>
        </EditorFrame>

        {!circle && (
          <div className="pointer-events-none absolute inset-x-3 bottom-[4.5rem] z-40 flex justify-center sm:bottom-[4.5rem]">
            <SuggestionReviewBar
              className={REVIEW_CLS}
              showViewToggle={false}
            />
          </div>
        )}

        {showCue && cuePaths.length > 0 && (
          <StrokeSvg className="z-20" slot="ink-gesture-cue">
            {cuePaths.map((d) => (
              <path
                d={d}
                key={d}
                stroke={TOUR[0].color}
                strokeOpacity={0.62}
                strokeWidth={2.5}
              />
            ))}
          </StrokeSvg>
        )}

        <div
          className={`absolute top-3 left-1/2 z-30 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-full border bg-background/95 py-1 ps-3 text-xs shadow-xs backdrop-blur-sm ${step < TOUR.length || !circle ? 'pe-1' : 'pe-3'}`}
          data-ink-ui=""
          data-slot="ink-gesture-status"
        >
          <span
            aria-live="polite"
            className="flex min-w-0 items-center gap-1.5 font-medium"
          >
            {last ? (
              <>
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      last.kind === 'circle'
                        ? COLORS.circle
                        : 'var(--editor-suggestion-1)',
                  }}
                />
                <span className="truncate text-foreground">{last.label}</span>
              </>
            ) : (
              <span className="truncate text-foreground/85">
                {stepIdx === 2 ? (
                  'Circle a phrase to rewrite or bold'
                ) : (
                  <>
                    <span className="max-sm:hidden">
                      Scratch out, slice, or circle any phrase
                    </span>
                    <span className="sm:hidden">
                      Draw a gesture on any phrase
                    </span>
                  </>
                )}
              </span>
            )}
          </span>
          {step < TOUR.length ? (
            <Button
              className="h-6 shrink-0 rounded-full px-2.5 text-xs"
              disabled={playing}
              onClick={playNext}
              size="sm"
            >
              {TOUR[step].label}
            </Button>
          ) : !circle ? (
            <Button
              className="h-6 shrink-0 rounded-full px-2.5 text-xs"
              disabled={playing}
              onClick={onReset}
              size="sm"
              variant="outline"
            >
              Reset draft
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
}
