import * as React from 'react';

import {
  BaseInkPlugin,
  type InkMark,
  type InkSample,
} from '../../../features/ink/lib';
import type { Editor } from '../../core';
import { inkPointIn } from './inkMeasure.internal';
import type { InkPlaced } from './inkPlacement.internal';
import { InkPlugin } from './InkPlugin';

const HOVER_DELAY_MS = 180;
const HIT_PADDING = 6;
const MAX_EXCERPT_CHARS = 36;

const afterDelay = (run: () => void, ms: number) => {
  const id = setTimeout(run, ms);

  return () => clearTimeout(id);
};

type HoveredMark = Readonly<{
  author: string;
  canRemove: boolean;
  excerpt: string;
  id: string;
  left: number;
  timeLabel: string;
  top: number;
}>;

const HOVER_CARD_STYLE: React.CSSProperties = {
  alignItems: 'center',
  background: 'var(--popover, #ffffff)',
  border: '1px solid var(--border, #e5e7eb)',
  borderRadius: 8,
  boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
  color: 'var(--popover-foreground, #111827)',
  display: 'flex',
  fontSize: 12,
  gap: 6,
  lineHeight: '16px',
  maxWidth: 320,
  padding: '4px 8px',
  pointerEvents: 'auto',
  position: 'absolute',
  whiteSpace: 'nowrap',
  zIndex: 65,
};

const HOVER_BUTTON_STYLE: React.CSSProperties = {
  background: 'transparent',
  border: '1px solid var(--border, #d1d5db)',
  borderRadius: 4,
  color: 'inherit',
  cursor: 'pointer',
  fontSize: 12,
  padding: '1px 6px',
};

const HOVER_DELETE_STYLE: React.CSSProperties = {
  ...HOVER_BUTTON_STYLE,
  color: '#dc2626',
};

const formatRelativeTime = (at: number, now: number): string => {
  const diffSec = Math.max(0, Math.round((now - at) / 1000));

  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);

  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);

  if (hrs < 24) return `${hrs}h ago`;

  return `${Math.floor(hrs / 24)}d ago`;
};

const distToSegment = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;

  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));

  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
};

const hitTestPaintedMark = (
  x: number,
  y: number,
  items: InkPlaced['ink']
): Readonly<{ left: number; mark: InkMark; top: number }> | null => {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    const threshold = item.mark.brush.size / 2 + HIT_PADDING;
    const strokes: ReadonlyArray<readonly InkSample[]> = item.strokes ?? [
      item.mark.samples,
    ];
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let hit = false;

    for (const samples of strokes) {
      for (let s = 0; s < samples.length; s += 1) {
        const ax = samples[s][0] + item.dx;
        const ay = samples[s][1] + item.dy;

        if (ax < minX) minX = ax;
        if (ay < minY) minY = ay;
        if (s === 0 && samples.length === 1) {
          if (Math.hypot(x - ax, y - ay) <= threshold) hit = true;
        } else if (s > 0) {
          const prevX = samples[s - 1][0] + item.dx;
          const prevY = samples[s - 1][1] + item.dy;

          if (distToSegment(x, y, prevX, prevY, ax, ay) <= threshold) {
            hit = true;
          }
        }
      }
    }

    if (hit && Number.isFinite(minX) && Number.isFinite(minY)) {
      return { left: minX, mark: item.mark, top: minY };
    }
  }

  return null;
};

const excerptOfMark = (editor: Editor, mark: InkMark): string => {
  if (mark.margin) return 'Margin note';

  const readInk = editor.plugin(BaseInkPlugin).read;
  const parts: string[] = [];

  for (const block of mark.blocks) {
    const copy = readInk.copy(block.copy);

    if (!copy) continue;
    if (copy.lines.length === 0) return 'Media mark';
    for (const run of block.runs) {
      if (run.end <= run.start) continue;
      const piece = copy.text.slice(run.start, run.end).trim();

      if (piece) parts.push(piece);
    }
  }

  const joined = parts.join(' ').replace(/\s+/g, ' ').trim();

  if (!joined) return 'Ink mark';

  return joined.length > MAX_EXCERPT_CHARS
    ? `${joined.slice(0, MAX_EXCERPT_CHARS - 1)}…`
    : joined;
};

type InkHoverCardProps = Readonly<{
  activeTool: boolean;
  editableRef: React.RefObject<HTMLElement | null>;
  editor: Editor;
  hidden: boolean;
  layer: HTMLDivElement | null;
  paintedRef: React.RefObject<InkPlaced>;
  readOnly: boolean;
  view: Editor;
}>;

export function InkHoverCard({
  activeTool,
  editableRef,
  editor,
  hidden,
  layer,
  paintedRef,
  readOnly,
  view,
}: InkHoverCardProps) {
  const [hovered, setHovered] = React.useState<HoveredMark | null>(null);
  const cardHoveredRef = React.useRef(false);

  React.useEffect(() => {
    const editable = editableRef.current;

    if (activeTool || hidden || !layer || !editable) return undefined;

    let cancelHover: (() => void) | null = null;
    let pendingId: string | null = null;

    const resolveHit = (event: MouseEvent | PointerEvent) => {
      const placed = paintedRef.current;

      if (placed.ink.length === 0) return null;
      const [x, y] = inkPointIn(
        event.clientX,
        event.clientY,
        placed.contentOrigin
      );

      return hitTestPaintedMark(x, y, placed.ink);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || cardHoveredRef.current) return;
      const hit = resolveHit(event);

      if (!hit) {
        pendingId = null;
        cancelHover?.();
        cancelHover = null;
        setHovered((prev) => (prev ? null : prev));

        return;
      }
      if (pendingId === hit.mark.id) return;
      pendingId = hit.mark.id;
      cancelHover?.();
      cancelHover = afterDelay(() => {
        cancelHover = null;
        const readInk = view.plugin(BaseInkPlugin).read;

        setHovered({
          author: hit.mark.author || 'Unknown',
          canRemove: !readOnly && readInk.canRemoveMark(hit.mark.id),
          excerpt: excerptOfMark(view, hit.mark),
          id: hit.mark.id,
          left: Math.max(4, hit.left),
          timeLabel: formatRelativeTime(hit.mark.at, Date.now()),
          top: Math.max(4, hit.top - 36),
        });
      }, HOVER_DELAY_MS);
    };

    const onClick = (event: MouseEvent) => {
      if (!event.altKey || readOnly) return;
      const hit = resolveHit(event);

      if (!hit) return;
      // native-override: Alt+click on an ink mark in normal mode selects it without placing a text caret
      event.preventDefault();
      event.stopPropagation();
      setHovered(null);
      view.plugin(InkPlugin).api.setTool({ type: 'lasso' });
      view.plugin(InkPlugin).api.setPicked([hit.mark.id]);
    };

    const onLeave = () => {
      pendingId = null;
      cancelHover?.();
      cancelHover = null;
      if (!cardHoveredRef.current) setHovered(null);
    };

    editable.addEventListener('pointermove', onPointerMove, { passive: true });
    editable.addEventListener('pointerleave', onLeave);
    editable.addEventListener('click', onClick, true);

    return () => {
      cancelHover?.();
      cancelHover = null;
      editable.removeEventListener('pointermove', onPointerMove);
      editable.removeEventListener('pointerleave', onLeave);
      editable.removeEventListener('click', onClick, true);
    };
  }, [activeTool, editableRef, hidden, layer, paintedRef, readOnly, view]);

  if (!hovered || activeTool || hidden) return null;

  return (
    <div
      data-ink-hover-card={hovered.id}
      data-ink-passthrough=""
      onPointerEnter={() => {
        cardHoveredRef.current = true;
      }}
      onPointerLeave={() => {
        cardHoveredRef.current = false;
        setHovered(null);
      }}
      style={{
        ...HOVER_CARD_STYLE,
        left: hovered.left,
        top: hovered.top,
      }}
    >
      <span style={{ fontWeight: 600 }}>{hovered.author}</span>
      <span style={{ opacity: 0.6 }}>{hovered.timeLabel}</span>
      <span
        style={{
          maxWidth: 140,
          opacity: 0.75,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {hovered.excerpt}
      </span>
      {!readOnly && (
        <button
          data-ink-hover-select=""
          onClick={() => {
            const { id } = hovered;

            setHovered(null);
            view.plugin(InkPlugin).api.setTool({ type: 'lasso' });
            view.plugin(InkPlugin).api.setPicked([id]);
          }}
          style={HOVER_BUTTON_STYLE}
          type="button"
        >
          Select
        </button>
      )}
      {hovered.canRemove && (
        <button
          data-ink-hover-delete=""
          onClick={() => {
            const { id } = hovered;

            setHovered(null);
            editor.update((tx) => {
              tx.plugin(BaseInkPlugin).remove([id]);
            });
          }}
          style={HOVER_DELETE_STYLE}
          type="button"
        >
          Delete
        </button>
      )}
    </div>
  );
}
