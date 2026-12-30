import type { InkBrush, InkSample } from '..';
import { contributionFacet, type Editor, facet } from '../../core';
import { inkOutline } from './inkPaint.internal';

const SVG_NS = 'http://www.w3.org/2000/svg';
const INK_PRESENCE_SURFACE = 'ink';
const INK_LASER_SURFACE = 'ink-laser';
const BROADCAST_INTERVAL_MS = 32;
const MAX_REMOTE_SAMPLES = 256;
const REMOTE_STALE_MS = 4000;

type RemotePointerLike = Readonly<{
  actor: string;
  meta?: Readonly<Record<string, unknown>>;
  peer?: string;
  pointer: Readonly<{ surface?: string; x: number; y: number }>;
  sessionId?: string;
}>;

type InkSyncPresenceApi = Readonly<{
  remotePointers: () => readonly RemotePointerLike[];
  setPresenceMeta: (meta: Readonly<Record<string, unknown>> | null) => void;
  setPresencePointer: (
    pointer: Readonly<{ surface?: string; x: number; y: number }> | null
  ) => void;
  subscribeRemotePointers: (listener: () => void) => () => void;
}>;

const readInkSyncApi = (editor: Editor): InkSyncPresenceApi | null => {
  const entry = facet(editor, contributionFacet).find(
    (item) => item.id === 'sync.presence'
  );
  const raw =
    typeof entry?.value === 'function'
      ? (entry.value as (ed: Editor) => unknown)(editor)
      : entry?.value;

  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<InkSyncPresenceApi>;

  if (
    typeof candidate.remotePointers !== 'function' ||
    typeof candidate.setPresenceMeta !== 'function' ||
    typeof candidate.setPresencePointer !== 'function' ||
    typeof candidate.subscribeRemotePointers !== 'function'
  ) {
    return null;
  }

  return candidate as InkSyncPresenceApi;
};

const brushFromMeta = (meta?: Readonly<Record<string, unknown>>): InkBrush => {
  const ink = meta?.ink;

  if (ink && typeof ink === 'object' && !Array.isArray(ink)) {
    const rec = ink as Record<string, unknown>;
    const color =
      typeof rec.c === 'string' && rec.c.length > 0 ? rec.c : '#2563eb';
    const opacity =
      typeof rec.o === 'number' &&
      Number.isFinite(rec.o) &&
      rec.o > 0 &&
      rec.o <= 1
        ? rec.o
        : 1;
    const size =
      typeof rec.s === 'number' &&
      Number.isFinite(rec.s) &&
      rec.s > 0 &&
      rec.s <= 64
        ? rec.s
        : 3;

    return { color, opacity, size };
  }

  return { color: '#2563eb', opacity: 1, size: 3 };
};

type RemoteTrail = {
  actor: string;
  brush: InkBrush;
  group: SVGGElement;
  nib: SVGCircleElement;
  path: SVGPathElement;
  samples: InkSample[];
  updatedAt: number;
};

export type InkPresenceHandle = Readonly<{
  detach: () => void;
  onLaserPoint: (x: number, y: number, color: string) => void;
  onStrokeEnd: () => void;
  onStrokePoint: (x: number, y: number, brush: InkBrush) => void;
}>;

const NOOP_PRESENCE: InkPresenceHandle = {
  detach: () => {},
  onLaserPoint: () => {},
  onStrokeEnd: () => {},
  onStrokePoint: () => {},
};

export const attachInkPresence = ({
  editor,
  remoteGroup,
}: Readonly<{
  editor: Editor;
  remoteGroup: SVGGElement | null;
}>): InkPresenceHandle => {
  const sync = readInkSyncApi(editor);

  if (!sync || !remoteGroup) return NOOP_PRESENCE;

  const doc = remoteGroup.ownerDocument;
  const trails = new Map<string, RemoteTrail>();
  let lastBroadcastAt: number | null = null;
  let lastBrushKey = '';

  const removeTrail = (sessionId: string) => {
    const existing = trails.get(sessionId);

    if (!existing) return;
    existing.group.remove();
    trails.delete(sessionId);
  };

  const renderRemotePointers = (pointers: readonly RemotePointerLike[]) => {
    const now = Date.now();
    const activeIds = new Set<string>();

    for (const item of pointers) {
      const isLaser = item.pointer.surface === INK_LASER_SURFACE;

      if (item.pointer.surface !== INK_PRESENCE_SURFACE && !isLaser) continue;
      const { x, y } = item.pointer;
      const peerId = item.peer ?? item.sessionId;

      if (!peerId || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      activeIds.add(peerId);

      const brush = brushFromMeta(item.meta);
      let trail = trails.get(peerId);

      if (!trail) {
        const group = doc.createElementNS(SVG_NS, 'g');
        const path = doc.createElementNS(SVG_NS, 'path');
        const nib = doc.createElementNS(SVG_NS, 'circle');

        group.setAttribute('data-ink-remote-session', peerId);
        group.setAttribute('data-ink-remote-author', item.actor);
        path.setAttribute(
          isLaser ? 'data-ink-remote-laser' : 'data-ink-remote-stroke',
          ''
        );
        nib.setAttribute('data-ink-remote-nib', '');
        group.append(path, nib);
        remoteGroup.append(group);
        trail = {
          actor: item.actor,
          brush,
          group,
          nib,
          path,
          samples: [],
          updatedAt: now,
        };
        trails.set(peerId, trail);
      }

      if (now - trail.updatedAt > REMOTE_STALE_MS) {
        trail.samples = [];
      }
      trail.actor = item.actor;
      trail.brush = brush;
      trail.updatedAt = now;

      const prev = trail.samples.at(-1);

      if (!prev || Math.hypot(x - prev[0], y - prev[1]) >= 0.75) {
        trail.samples.push([x, y, 0.5, trail.samples.length * 16]);
        if (trail.samples.length > MAX_REMOTE_SAMPLES) {
          trail.samples.shift();
        }
      }

      trail.path.setAttribute(
        'd',
        inkOutline(trail.samples, brush, { last: false })
      );
      trail.path.setAttribute('fill', brush.color);
      trail.path.setAttribute('fill-opacity', String(brush.opacity * 0.85));
      trail.nib.setAttribute('cx', String(x));
      trail.nib.setAttribute('cy', String(y));
      trail.nib.setAttribute('r', String(Math.max(2.5, brush.size / 2)));
      trail.nib.setAttribute('fill', brush.color);
      trail.nib.setAttribute('fill-opacity', '0.9');
    }

    for (const [sessionId, trail] of trails) {
      if (
        !activeIds.has(sessionId) ||
        now - trail.updatedAt > REMOTE_STALE_MS
      ) {
        removeTrail(sessionId);
      }
    }
  };

  const syncPointers = () => {
    renderRemotePointers(sync.remotePointers());
  };
  const unsubscribe = sync.subscribeRemotePointers(syncPointers);

  syncPointers();

  return {
    detach: () => {
      unsubscribe();
      if (lastBroadcastAt !== null) {
        lastBroadcastAt = null;
        sync.setPresencePointer(null);
      }
      for (const sessionId of [...trails.keys()]) {
        removeTrail(sessionId);
      }
    },
    onLaserPoint: (x, y, color) => {
      const now = performance.now();

      if (
        lastBroadcastAt !== null &&
        now - lastBroadcastAt < BROADCAST_INTERVAL_MS
      ) {
        return;
      }
      lastBroadcastAt = now;

      const brushKey = `laser|${color}`;

      if (brushKey !== lastBrushKey) {
        lastBrushKey = brushKey;
        sync.setPresenceMeta({
          ink: { c: color, o: 0.9, s: 4 },
        });
      }
      sync.setPresencePointer({
        surface: INK_LASER_SURFACE,
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
      });
    },
    onStrokeEnd: () => {
      if (lastBroadcastAt === null) return;
      lastBroadcastAt = null;
      lastBrushKey = '';
      sync.setPresencePointer(null);
    },
    onStrokePoint: (x, y, brush) => {
      const now = performance.now();

      if (
        lastBroadcastAt !== null &&
        now - lastBroadcastAt < BROADCAST_INTERVAL_MS
      ) {
        return;
      }
      lastBroadcastAt = now;

      const brushKey = `${brush.color}|${brush.opacity}|${brush.size}`;

      if (brushKey !== lastBrushKey) {
        lastBrushKey = brushKey;
        sync.setPresenceMeta({
          ink: { c: brush.color, o: brush.opacity, s: brush.size },
        });
      }
      sync.setPresencePointer({
        surface: INK_PRESENCE_SURFACE,
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
      });
    },
  };
};
