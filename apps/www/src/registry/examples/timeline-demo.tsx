'use client';

import { BoldIcon, PauseIcon, PlayIcon, RefreshCwIcon } from 'lucide-react';
import {
  type AnchorGeometry,
  BoldPlugin,
  EditorRoot,
  resolveAnchorPoint,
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
import { createTimeline, evaluateEasing } from 'platejs/timeline';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { timelineValue } from '@/registry/examples/values/timeline-value';

const BEAT_MS = 1500;
const GLIDE_MS = 650;
const RING_PAD = 6;
const EDGE = 8;
const GLIDE_EASING = [0.34, 1.35, 0.64, 1] as const;

const BEATS = [
  { label: 'Headline anchor', target: { id: 'tl-headline', kind: 'node-id' } },
  {
    label: 'Named toolbar anchor',
    target: { id: 'toolbar-bold', kind: 'named' },
  },
  {
    label: 'Block anchor (edit or scroll)',
    target: { id: 'tl-metrics', kind: 'node-id' },
  },
] as const;

const DURATION_MS = BEATS.length * BEAT_MS;

type Box = { height: number; left: number; top: number; width: number };

const visibleBox = (geometry: AnchorGeometry | null | undefined): Box | null =>
  geometry?.visible && geometry.relativeRect ? geometry.relativeRect : null;

function placeOverlay(
  [stage, ring, callout]: readonly [HTMLElement, HTMLElement, HTMLElement],
  geometries: ReadonlyArray<AnchorGeometry | null>,
  timeMs: number
) {
  const index = Math.min(BEATS.length - 1, Math.floor(timeMs / BEAT_MS));
  const to = visibleBox(geometries[index]);
  ring.style.opacity = to ? '1' : '0';
  callout.style.opacity = ring.style.opacity;
  if (!to) return;

  const from = (index > 0 && visibleBox(geometries[index - 1])) || to;
  const t = evaluateEasing(GLIDE_EASING, (timeMs - index * BEAT_MS) / GLIDE_MS);
  const mix = (key: keyof Box) => from[key] + (to[key] - from[key]) * t;
  const box = {
    height: Math.max(0, mix('height')) + RING_PAD * 2,
    left: mix('left') - RING_PAD,
    top: mix('top') - RING_PAD,
    width: Math.max(0, mix('width')) + RING_PAD * 2,
  };
  ring.style.width = `${box.width}px`;
  ring.style.height = `${box.height}px`;
  ring.style.transform = `translate3d(${box.left}px, ${box.top}px, 0)`;

  const topPoint = resolveAnchorPoint(box, 0, 0);
  const bottomPoint = resolveAnchorPoint(box, 0, 1);
  const x = Math.max(
    EDGE,
    Math.min(topPoint.x, stage.clientWidth - callout.offsetWidth - EDGE)
  );
  let y = topPoint.y - callout.offsetHeight - EDGE;
  if (y < 52) {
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
  const loop = useTimelineSelector(timeline, (s) => s.loop);
  const beat = useTimelineTrack(timeline, 'beat');
  const registerBoldAnchor = useRegisterAnchor('toolbar-bold');
  const bold = useEditorSelector(
    (current) => current.plugin(BoldPlugin).read.isActive(),
    { dependsOn: ['document', 'selection', 'marks'] }
  );

  const paint = React.useCallback(() => {
    const stage = stageRef.current;
    const ring = ringRef.current;
    const callout = calloutRef.current;
    if (!stage || !ring || !callout) return;
    const { timeMs } = timeline.getSnapshot();
    placeOverlay([stage, ring, callout], geometriesRef.current, timeMs);
  }, [timeline]);

  useTimelineFrame(timeline, (snapshot) => {
    if (rangeRef.current) rangeRef.current.value = String(snapshot.timeMs);
    if (frameRef.current) {
      frameRef.current.textContent = `f${String(snapshot.frame).padStart(3, '0')}/${snapshot.totalFrames}`;
    }
    paint();
  });

  const anchorOptions = { containerRef: stageRef };
  const track = (index: number) => (geometry: AnchorGeometry | null) => {
    geometriesRef.current[index] = geometry;
    paint();
  };
  useAnchorGeometryFrame(BEATS[0].target, track(0), anchorOptions);
  useAnchorGeometryFrame(BEATS[1].target, track(1), anchorOptions);
  useAnchorGeometryFrame(BEATS[2].target, track(2), anchorOptions);

  React.useLayoutEffect(() => {
    paint();
  }, [beat, paint]);

  return (
    <div
      ref={stageRef}
      className="relative w-full min-w-0 overflow-hidden rounded-lg border bg-background"
      data-slot="timeline-stage"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            aria-label={playing ? 'Pause' : 'Play'}
            onClick={() => (playing ? timeline.pause() : timeline.play())}
            size="icon-sm"
            variant="outline"
          >
            {playing ? <PauseIcon /> : <PlayIcon />}
          </Button>
          <input
            ref={rangeRef}
            aria-label="Scrub timeline"
            className="h-1 w-24 min-w-0 cursor-pointer accent-primary sm:w-40"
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
            className="w-16 font-mono text-xs text-muted-foreground tabular-nums"
          >
            f000/270
          </span>
          <Button
            aria-label="Loop"
            aria-pressed={loop}
            onClick={() => timeline.setLoop(!loop)}
            size="icon-sm"
            variant={loop ? 'secondary' : 'ghost'}
          >
            <RefreshCwIcon />
          </Button>
        </div>
        <Button
          ref={registerBoldAnchor}
          aria-label="Bold"
          aria-pressed={bold}
          onClick={() => {
            editor.plugin(BoldPlugin).update.toggle();
            editor.api.dom.focus();
          }}
          onMouseDown={(event) => event.preventDefault()}
          size="icon-sm"
          variant={bold ? 'secondary' : 'ghost'}
        >
          <BoldIcon />
        </Button>
      </div>
      <EditorContainer className="h-[340px]">
        <Editor className="pt-12 pb-40" variant="demo" />
      </EditorContainer>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden"
        data-slot="timeline-overlay"
      >
        <div
          ref={ringRef}
          className="absolute top-0 left-0 rounded-md border-2 border-primary/70 bg-primary/6 opacity-0 transition-opacity duration-150 will-change-transform"
        />
        <div
          ref={calloutRef}
          className="absolute top-0 left-0 inline-flex items-center gap-1.5 rounded-md border bg-popover px-2.5 py-1 text-xs font-medium whitespace-nowrap text-popover-foreground opacity-0 shadow-sm transition-opacity duration-150 will-change-transform"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-primary" />
          <span>{beat}</span>
        </div>
      </div>
    </div>
  );
}
