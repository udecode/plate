import type { InkTool } from '../../../features/ink/lib';
import {
  inkLayerOriginOf,
  type InkLayerOrigin,
  inkPointIn,
} from './inkMeasure.internal';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_LASER_COLOR = '#ef4444';
const LASER_TRAIL_MS = 1200;
const LASER_MIN_STEP = 1.5;

type LaserSample = Readonly<{
  at: number;
  x: number;
  y: number;
}>;

export type InkLaserHandle = Readonly<{
  cancel: () => void;
  detach: () => void;
}>;

const buildPolylinePath = (points: readonly LaserSample[]): string => {
  if (points.length === 0) return '';
  if (points.length === 1) {
    return `M${points[0].x} ${points[0].y}L${points[0].x + 0.1} ${points[0].y}`;
  }

  return points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`)
    .join('');
};

/**
 * Ephemeral glowing laser pointer overlay for live presentations and review
 * walkthroughs. Draws a fading SVG trail, writes zero document records, and
 * optionally broadcasts coordinates over `SyncPlugin` presence.
 */
export const attachInkLaser = ({
  fingerDraws,
  laserGroup,
  layer,
  onPoint,
  onStrokeEnd,
  tool,
}: Readonly<{
  fingerDraws: () => boolean;
  laserGroup: SVGGElement | null;
  layer: HTMLElement;
  onPoint?: (x: number, y: number, color: string) => void;
  onStrokeEnd?: () => void;
  tool: () => InkTool | null;
}>): InkLaserHandle => {
  if (!laserGroup) {
    return { cancel: () => {}, detach: () => {} };
  }

  const doc = laserGroup.ownerDocument;
  const win = doc.defaultView;
  const glow = doc.createElementNS(SVG_NS, 'path');
  const core = doc.createElementNS(SVG_NS, 'path');
  const tip = doc.createElementNS(SVG_NS, 'circle');

  glow.setAttribute('data-ink-laser-glow', '');
  glow.setAttribute('fill', 'none');
  glow.setAttribute('stroke-linecap', 'round');
  glow.setAttribute('stroke-linejoin', 'round');
  glow.setAttribute('stroke-width', '10');

  core.setAttribute('data-ink-laser-core', '');
  core.setAttribute('fill', 'none');
  core.setAttribute('stroke-linecap', 'round');
  core.setAttribute('stroke-linejoin', 'round');
  core.setAttribute('stroke-width', '3.5');

  tip.setAttribute('data-ink-laser-tip', '');
  tip.setAttribute('display', 'none');
  tip.setAttribute('r', '4.5');

  laserGroup.append(glow, core, tip);

  let samples: LaserSample[] = [];
  let activePointerId: number | null = null;
  let activeOrigin: InkLayerOrigin | null = null;
  let activeColor = DEFAULT_LASER_COLOR;
  let rafId: number | null = null;

  const paintFrame = () => {
    rafId = null;
    const now = performance.now();

    samples = samples.filter((pt) => now - pt.at <= LASER_TRAIL_MS);

    if (samples.length === 0) {
      glow.removeAttribute('d');
      core.removeAttribute('d');
      tip.setAttribute('display', 'none');

      return;
    }

    const newest = samples.at(-1);

    if (!newest) return;
    const ageRatio = Math.max(0, 1 - (now - newest.at) / LASER_TRAIL_MS);
    const d = buildPolylinePath(samples);

    glow.setAttribute('d', d);
    glow.setAttribute('stroke', activeColor);
    glow.setAttribute(
      'stroke-opacity',
      String(Math.round(ageRatio * 32) / 100)
    );

    core.setAttribute('d', d);
    core.setAttribute('stroke', activeColor);
    core.setAttribute(
      'stroke-opacity',
      String(Math.round(ageRatio * 95) / 100)
    );

    tip.setAttribute('cx', String(newest.x));
    tip.setAttribute('cy', String(newest.y));
    tip.setAttribute('fill', '#ffffff');
    tip.setAttribute('stroke', activeColor);
    tip.setAttribute('stroke-width', '2.5');
    tip.setAttribute('opacity', String(Math.round(ageRatio * 100) / 100));
    tip.removeAttribute('display');

    if (win) {
      rafId = win.requestAnimationFrame(paintFrame);
    }
  };

  const ensureAnimating = () => {
    if (rafId === null && win) {
      rafId = win.requestAnimationFrame(paintFrame);
    } else if (!win) {
      paintFrame();
    }
  };

  const appendClientPoint = (clientX: number, clientY: number) => {
    const origin = activeOrigin ?? inkLayerOriginOf(layer);

    if (!origin) return;
    const [x, y] = inkPointIn(clientX, clientY, origin);
    const rx = Math.round(x * 10) / 10;
    const ry = Math.round(y * 10) / 10;
    const prev = samples.at(-1);

    if (prev && Math.hypot(rx - prev.x, ry - prev.y) < LASER_MIN_STEP) return;
    samples.push({ at: performance.now(), x: rx, y: ry });
    onPoint?.(rx, ry, activeColor);
    paintFrame();
    ensureAnimating();
  };

  const cancel = () => {
    if (activePointerId !== null) {
      activePointerId = null;
      activeOrigin = null;
      onStrokeEnd?.();
    }
    if (rafId !== null && win) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
    samples = [];
    glow.removeAttribute('d');
    core.removeAttribute('d');
    tip.setAttribute('display', 'none');
  };

  const onPointerDown = (event: PointerEvent) => {
    const activeTool = tool();

    if (activeTool?.type !== 'laser') return;
    if (event.pointerType === 'touch' && !fingerDraws()) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    // native-override: prevent laser pointer drag from starting browser text selection
    event.preventDefault();
    activePointerId = event.pointerId;
    activeOrigin = inkLayerOriginOf(layer);
    activeColor = activeTool.color ?? DEFAULT_LASER_COLOR;
    samples = [];
    try {
      layer.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may lack an active pointer id.
    }
    appendClientPoint(event.clientX, event.clientY);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;
    appendClientPoint(event.clientX, event.clientY);
  };

  const finishPointer = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;
    activePointerId = null;
    activeOrigin = null;
    onStrokeEnd?.();
    ensureAnimating();
  };

  layer.addEventListener('pointerdown', onPointerDown);
  layer.addEventListener('pointermove', onPointerMove);
  layer.addEventListener('pointerup', finishPointer);
  layer.addEventListener('pointercancel', finishPointer);

  return {
    cancel,
    detach: () => {
      cancel();
      layer.removeEventListener('pointerdown', onPointerDown);
      layer.removeEventListener('pointermove', onPointerMove);
      layer.removeEventListener('pointerup', finishPointer);
      layer.removeEventListener('pointercancel', finishPointer);
      glow.remove();
      core.remove();
      tip.remove();
    },
  };
};
