import type { Editor } from '../../core';
import { distance, type InkXY } from '../lib/inkGeometry.internal';
import { inkPath } from '../lib/inkPen.internal';
import { offeredBy } from '../lib/inkStore.internal';
import type { InkBrush, InkSample } from '../types';
import { setAttributes, svgElement } from './inkPaint.internal';

const BROADCAST_MS = 32;
const MAX_SAMPLES = 256;
const STALE_MS = 4000;
type Pointer = Readonly<{ surface?: string; x: number; y: number }>;
type RemotePointer = Readonly<{
  actor: string;
  meta?: Readonly<Record<string, unknown>>;
  peer?: string;
  pointer: Pointer;
  sessionId?: string;
}>;
type Meta = Readonly<{ ink: Readonly<{ c: string; o: number; s: number }> }>;
type SyncPresence = Readonly<{
  remotePointers: () => readonly RemotePointer[];
  setPresenceMeta: (meta: Meta | null) => void;
  setPresencePointer: (pointer: Pointer | null) => void;
  subscribeRemotePointers: (listener: () => void) => () => void;
}>;
const syncOf = (editor: Editor): SyncPresence | undefined => {
  const value = offeredBy(editor, 'sync.presence');
  return (typeof value === 'function' ? value(editor) : value) as
    | SyncPresence
    | undefined;
};

/** Reads the pen of somebody else, whose app can send anything. */
const brushOf = ({ meta }: RemotePointer): InkBrush => {
  const { c, o, s } = (meta?.ink ?? {}) as Partial<
    Record<'c' | 'o' | 's', unknown>
  >;
  return {
    color: typeof c === 'string' && c ? c : '#2563eb',
    opacity: typeof o === 'number' && o > 0 && o <= 1 ? o : 1,
    size: typeof s === 'number' && s > 0 && s <= 64 ? s : 3,
  };
};
export const createInkPresence = (editor: Editor, group: SVGGElement) => {
  const sync = syncOf(editor);
  const startTrail = (actor: string, peer: string, isLaser: boolean) => {
    const own = svgElement(group, 'g', {
      'data-ink-remote-author': actor,
      'data-ink-remote-session': peer,
    });
    const nib = svgElement(own, 'circle', { 'data-ink-remote-nib': '' });
    const kind = isLaser ? 'data-ink-remote-laser' : 'data-ink-remote-stroke';
    const path = svgElement(own, 'path', { [kind]: '' });
    const samples: InkSample[] = [];
    return { nib, own, path, samples, seenAt: Date.now() };
  };
  const trails = new Map<string, ReturnType<typeof startTrail>>();
  let sentAt = Number.NEGATIVE_INFINITY;
  let sentBrush = '';
  const show = () => {
    const now = Date.now();
    const seen = new Set<string>();
    for (const remote of sync?.remotePointers() ?? []) {
      const { actor, pointer, peer = remote.sessionId } = remote;
      const { surface, x, y } = pointer;
      const isLaser = surface === 'ink-laser';
      if (!peer || (surface !== 'ink' && !isLaser)) continue;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const brush = brushOf(remote);
      const trail = trails.get(peer) ?? startTrail(actor, peer, isLaser);
      const { nib, path, samples } = trail;
      seen.add(peer);
      trails.set(peer, trail);
      if (now - trail.seenAt > STALE_MS) samples.length = 0;
      trail.seenAt = now;
      const last = samples.at(-1);
      if (!last || distance([x, y], last) >= 0.75) {
        samples.push([x, y, 0.5, (last?.[3] ?? 0) + 16]);
        samples.splice(0, samples.length - MAX_SAMPLES);
      }
      setAttributes(path, {
        d: inkPath(samples, brush),
        fill: brush.color,
        'fill-opacity': brush.opacity * 0.85,
      });
      setAttributes(nib, {
        cx: x,
        cy: y,
        fill: brush.color,
        'fill-opacity': 0.9,
        r: Math.max(2.5, brush.size / 2),
      });
    }
    for (const [peer, { own }] of trails) {
      if (seen.has(peer)) continue;
      own.remove();
      trails.delete(peer);
    }
  };
  const send = (surface: string, at: InkXY, brush: InkBrush) => {
    const now = performance.now();
    const { color: c, opacity: o, size: s } = brush;
    const [x, y] = at.map((value) => Math.round(value * 10) / 10);
    if (!sync || now - sentAt < BROADCAST_MS) return;
    sentAt = now;
    if (sentBrush !== `${c}|${o}|${s}`) {
      sentBrush = `${c}|${o}|${s}`;
      sync.setPresenceMeta({ ink: { c, o, s } });
    }
    sync.setPresencePointer({ surface, x, y });
  };
  const end = () => {
    if (sentAt === Number.NEGATIVE_INFINITY) return;
    sentAt = Number.NEGATIVE_INFINITY;
    sentBrush = '';
    sync?.setPresencePointer(null);
  };
  const stop = sync?.subscribeRemotePointers(show);
  show();
  return {
    destroy: () => {
      stop?.();
      end();
    },
    draw: (at: InkXY, brush: InkBrush) => send('ink', at, brush),
    end,
    point: (at: InkXY, color: string) =>
      send('ink-laser', at, { color, opacity: 0.9, size: 4 }),
  };
};
export type InkPresence = ReturnType<typeof createInkPresence>;
