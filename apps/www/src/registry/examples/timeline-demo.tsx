'use client';

import {
  BoldIcon,
  ItalicIcon,
  PauseIcon,
  PlayIcon,
  UnderlineIcon,
} from 'lucide-react';
import { createTimeline, evaluateEasing } from 'platejs/ink';
import {
  type AnchorGeometry,
  BoldPlugin,
  EditorRoot,
  ItalicPlugin,
  resolveAnchorPoint,
  UnderlinePlugin,
  useAnchorGeometryFrame,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useRegisterAnchor,
  useTimeline,
  useTimelineFrame,
  useTimelineSelector,
  useTimelineTrack,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';

import { timelineValue } from './values/timeline-value';

const BEAT_MS = 1500;
const GLIDE_MS = 650;
const RING_PAD = 6;
const EDGE = 8;
const GLIDE_EASING = [0.23, 1, 0.32, 1] as const;

const BEATS = [
  {
    align: 'start',
    label: '1/3 · Headline node anchor',
    target: { id: 'tl-headline', kind: 'node-id' },
  },
  {
    align: 'end',
    label: '2/3 · Toolbar button anchor',
    target: { id: 'toolbar-bold', kind: 'named' },
  },
  {
    align: 'end',
    label: '3/3 · Live block anchor',
    target: { id: 'tl-metrics', kind: 'node-id' },
  },
] as const;

const DURATION_MS = BEATS.length * BEAT_MS;

type Box = { height: number; left: number; top: number; width: number };

const visibleBox = (geometry: AnchorGeometry | null | undefined): Box | null =>
  geometry?.visible && geometry.relativeRect ? geometry.relativeRect : null;

function isReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function placeOverlay(
  [stage, toolbar, ring, callout]: readonly [
    HTMLElement,
    HTMLElement | null,
    HTMLElement,
    HTMLElement,
  ],
  geometries: ReadonlyArray<AnchorGeometry | null>,
  timeMs: number
) {
  const index = Math.min(BEATS.length - 1, Math.floor(timeMs / BEAT_MS));
  const to = visibleBox(geometries[index]);
  const headerBottom = toolbar ? toolbar.offsetHeight : 48;
  const isNodeBeat = BEATS[index].target.kind === 'node-id';
  const hiddenBehindToolbar =
    Boolean(to) &&
    isNodeBeat &&
    ((to?.top ?? 0) + (to?.height ?? 0) <= headerBottom + 2 ||
      (to?.top ?? 0) >= stage.clientHeight - 2);

  if (!to || hiddenBehindToolbar) {
    ring.style.opacity = '0';
    callout.style.opacity = '0';
    return;
  }

  ring.style.opacity = '1';
  callout.style.opacity = '1';

  const from = (index > 0 && visibleBox(geometries[index - 1])) || to;
  const rawProgress = (timeMs - index * BEAT_MS) / GLIDE_MS;
  const t = isReducedMotion() ? 1 : evaluateEasing(GLIDE_EASING, rawProgress);
  const mix = (key: keyof Box) => from[key] + (to[key] - from[key]) * t;

  const pad = isNodeBeat ? RING_PAD : 3;
  const top = Math.max(isNodeBeat ? headerBottom + 2 : 2, mix('top') - pad);
  const rawBottom = mix('top') + Math.max(0, mix('height')) + pad;
  const height = Math.max(0, rawBottom - top);
  const box = {
    height,
    left: mix('left') - pad,
    top,
    width: Math.max(0, mix('width')) + pad * 2,
  };

  ring.style.width = `${box.width}px`;
  ring.style.height = `${box.height}px`;
  ring.style.transform = `translate3d(${box.left}px, ${box.top}px, 0)`;

  const topPoint = resolveAnchorPoint(box, 0, 0);
  const bottomPoint = resolveAnchorPoint(box, 0, 1);
  const preferredX =
    BEATS[index].align === 'end'
      ? box.left + box.width - callout.offsetWidth
      : topPoint.x;
  const x = Math.max(
    EDGE,
    Math.min(preferredX, stage.clientWidth - callout.offsetWidth - EDGE)
  );
  let y = topPoint.y - callout.offsetHeight - EDGE;
  if (y < headerBottom + 4) {
    y = Math.min(
      stage.clientHeight - callout.offsetHeight - EDGE,
      bottomPoint.y + EDGE
    );
  }
  callout.style.transform = `translate3d(${x}px, ${y}px, 0)`;
}

export default function TimelineDemo() {
  const editor = useCreateEditor(
    { plugins: [...BasicNodesKit], initialValue: timelineValue },
    []
  );

  return (
    <EditorRoot editor={editor}>
      <TimelineStage />
    </EditorRoot>
  );
}

function TimelineStage() {
  const editor = useEditor();
  const stageRef = React.useRef<HTMLDivElement>(null);
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const ringRef = React.useRef<HTMLDivElement>(null);
  const calloutRef = React.useRef<HTMLDivElement>(null);
  const rangeRef = React.useRef<HTMLInputElement>(null);
  const frameRef = React.useRef<HTMLSpanElement>(null);
  const geometriesRef = React.useRef<Array<AnchorGeometry | null>>([]);

  const timeline = useTimeline(
    () =>
      createTimeline<{ beat: string }>({
        durationMs: DURATION_MS,
        tracks: {
          beat: {
            defaultEasing: 'hold',
            initialValue: BEATS[0].label,
            keyframes: BEATS.map((beat, index) => ({
              atMs: index * BEAT_MS,
              value: beat.label,
            })),
          },
        },
      }),
    []
  );
  const playing = useTimelineSelector(timeline, (s) => s.playing);
  const beat = useTimelineTrack(timeline, 'beat');
  const registerBoldAnchor = useRegisterAnchor('toolbar-bold');

  const marks = useEditorSelector(
    (current) => ({
      bold: current.plugin(BoldPlugin).read.isActive(),
      italic: current.plugin(ItalicPlugin).read.isActive(),
      underline: current.plugin(UnderlinePlugin).read.isActive(),
    }),
    { dependsOn: ['document', 'selection', 'marks'] }
  );

  const paint = React.useCallback(() => {
    const stage = stageRef.current;
    const ring = ringRef.current;
    const callout = calloutRef.current;
    if (!stage || !ring || !callout) return;
    const { timeMs } = timeline.getSnapshot();
    placeOverlay(
      [stage, toolbarRef.current, ring, callout],
      geometriesRef.current,
      timeMs
    );
  }, [timeline]);

  useTimelineFrame(timeline, (snapshot) => {
    if (rangeRef.current) rangeRef.current.value = String(snapshot.timeMs);
    if (frameRef.current) {
      frameRef.current.textContent = `f${String(snapshot.frame).padStart(3, '0')}/${String(snapshot.totalFrames)}`;
    }
    paint();
  });

  const anchorOptions = React.useMemo(() => ({ containerRef: stageRef }), []);
  const track0 = React.useCallback(
    (geometry: AnchorGeometry | null) => {
      geometriesRef.current[0] = geometry;
      paint();
    },
    [paint]
  );
  const track1 = React.useCallback(
    (geometry: AnchorGeometry | null) => {
      geometriesRef.current[1] = geometry;
      paint();
    },
    [paint]
  );
  const track2 = React.useCallback(
    (geometry: AnchorGeometry | null) => {
      geometriesRef.current[2] = geometry;
      paint();
    },
    [paint]
  );

  useAnchorGeometryFrame(BEATS[0].target, track0, anchorOptions);
  useAnchorGeometryFrame(BEATS[1].target, track1, anchorOptions);
  useAnchorGeometryFrame(BEATS[2].target, track2, anchorOptions);

  React.useLayoutEffect(() => {
    paint();
  }, [beat, paint]);

  const handleTogglePlay = () => {
    if (playing) {
      timeline.pause();
      return;
    }
    if (timeline.getSnapshot().timeMs >= DURATION_MS) {
      timeline.seek(0);
    }
    timeline.play();
  };

  const toggleMark = (
    plugin: typeof BoldPlugin | typeof ItalicPlugin | typeof UnderlinePlugin
  ) => {
    editor.plugin(plugin).update.toggle();
    editor.api.dom.focus();
  };

  return (
    <div
      ref={stageRef}
      className="relative flex h-full min-h-[420px] w-full min-w-0 flex-col overflow-hidden bg-background"
      data-slot="timeline-stage"
    >
      <div
        ref={toolbarRef}
        className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2"
        role="toolbar"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Button
            aria-label={playing ? 'Pause tour' : 'Play tour'}
            className="w-28 shrink-0 justify-center gap-1.5"
            onClick={handleTogglePlay}
            size="sm"
            variant={playing ? 'outline' : 'default'}
          >
            {playing ? <PauseIcon /> : <PlayIcon />}
            <span>{playing ? 'Pause' : 'Play tour'}</span>
          </Button>
          <input
            ref={rangeRef}
            aria-label="Scrub timeline"
            className="h-1.5 min-w-16 flex-1 cursor-pointer accent-primary sm:max-w-56"
            defaultValue={0}
            max={DURATION_MS}
            min={0}
            onChange={(event) =>
              timeline.seek(Number(event.currentTarget.value))
            }
            onPointerDown={() => timeline.pause()}
            step="any"
            type="range"
          />
          <span
            ref={frameRef}
            className="hidden w-16 shrink-0 font-mono text-xs text-muted-foreground tabular-nums sm:inline-block"
          >
            f000/270
          </span>
        </div>
        <div
          aria-label="Text formatting"
          className="flex shrink-0 items-center gap-0.5 rounded-md border border-input bg-background p-0.5"
          role="group"
        >
          <Button
            ref={registerBoldAnchor}
            aria-label="Bold"
            aria-pressed={marks.bold}
            className={cn(
              'size-7',
              marks.bold && 'bg-foreground/12 text-foreground'
            )}
            onClick={() => toggleMark(BoldPlugin)}
            onMouseDown={(event) => event.preventDefault()}
            size="icon-sm"
            variant="ghost"
          >
            <BoldIcon />
          </Button>
          <Button
            aria-label="Italic"
            aria-pressed={marks.italic}
            className={cn(
              'size-7',
              marks.italic && 'bg-foreground/12 text-foreground'
            )}
            onClick={() => toggleMark(ItalicPlugin)}
            onMouseDown={(event) => event.preventDefault()}
            size="icon-sm"
            variant="ghost"
          >
            <ItalicIcon />
          </Button>
          <Button
            aria-label="Underline"
            aria-pressed={marks.underline}
            className={cn(
              'size-7',
              marks.underline && 'bg-foreground/12 text-foreground'
            )}
            onClick={() => toggleMark(UnderlinePlugin)}
            onMouseDown={(event) => event.preventDefault()}
            size="icon-sm"
            variant="ghost"
          >
            <UnderlineIcon />
          </Button>
        </div>
      </div>
      <EditorContainer className="min-h-0 flex-1">
        <Editor
          className="pt-2 pb-28 sm:pt-4 [&_blockquote]:mt-10"
          variant="demo"
        />
      </EditorContainer>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
        data-slot="timeline-overlay"
      >
        <div
          ref={ringRef}
          className="absolute top-0 left-0 rounded-lg border-2 border-primary bg-transparent opacity-0 shadow-[0_0_0_9999px_oklch(0_0_0/0.09)] ring-4 ring-primary/15 transition-opacity duration-150 will-change-transform dark:shadow-[0_0_0_9999px_oklch(0_0_0/0.45)]"
          data-slot="timeline-spotlight"
        />
        <div
          ref={calloutRef}
          className="absolute top-0 left-0 inline-flex items-center gap-1.5 rounded-md border bg-popover px-2.5 py-1 text-xs font-medium whitespace-nowrap text-popover-foreground opacity-0 shadow-md transition-opacity duration-150 will-change-transform"
          data-slot="timeline-callout"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-primary" />
          <span>{beat}</span>
        </div>
      </div>
    </div>
  );
}
