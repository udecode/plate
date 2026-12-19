import * as React from 'react';

import { BaseInkPlugin, type InkMark } from '../../../features/ink';
import { afterDelay, hitTestPlacedMark, listen } from './inkInput.internal';
import { inkLayerOriginOf, inkPointIn } from './inkMeasure.internal';
import type { InkPlaced } from './inkPlacement.internal';
import { InkPlugin } from './inkPlugin.internal';
import type { Editor } from './vnextCompat.internal';

type HoveredMark = Readonly<{
  author: string;
  canRemove: boolean;
  excerpt: string;
  id: string;
  left: number;
  timeLabel: string;
  top: number;
}>;

const formatRelativeTime = (at: number, now: number) => {
  const s = Math.max(0, Math.round((now - at) / 1000));

  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);

  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);

  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
};

const excerptOfMark = (editor: Editor, mark: InkMark) => {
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

  return !joined
    ? 'Ink mark'
    : joined.length > 36
      ? `${joined.slice(0, 35)}…`
      : joined;
};

export function InkHoverCard({
  activeTool,
  editableRef,
  editor,
  hidden,
  layer,
  paintedRef,
  readOnly,
  view,
}: Readonly<{
  activeTool: boolean;
  editableRef: React.RefObject<HTMLElement | null>;
  editor: Editor;
  hidden: boolean;
  layer: HTMLDivElement | null;
  paintedRef: React.RefObject<InkPlaced>;
  readOnly: boolean;
  view: Editor;
}>) {
  const [hovered, setHovered] = React.useState<HoveredMark | null>(null);
  const cardHoveredRef = React.useRef(false);

  React.useEffect(() => {
    const editable = editableRef.current;

    if (activeTool || hidden || !layer || !editable) {
      cardHoveredRef.current = false;

      return undefined;
    }
    let cancelHover: (() => void) | null = null;
    let pendingId: string | null = null;
    const resolveHit = (event: MouseEvent | PointerEvent) => {
      const placed = paintedRef.current;
      const origin = placed.ink.length > 0 ? inkLayerOriginOf(layer) : null;

      if (!origin) return null;
      const [x, y] = inkPointIn(event.clientX, event.clientY, origin);

      return hitTestPlacedMark(x, y, placed.ink, { pad: 6 });
    };
    const stop = listen(editable, [
      [
        'pointermove',
        (ev) => {
          const e = ev as PointerEvent;

          if (e.pointerType === 'touch' || cardHoveredRef.current) return;
          const hit = resolveHit(e);

          if (!hit) {
            pendingId = null;
            cancelHover?.();
            cancelHover = null;
            setHovered((prev) => (prev ? null : prev));

            return;
          }
          if (pendingId === hit.item.mark.id) return;
          pendingId = hit.item.mark.id;
          cancelHover?.();
          cancelHover = afterDelay(() => {
            cancelHover = null;
            const { digitized, mark } = hit.item;

            setHovered({
              author: mark.author || 'Unknown',
              canRemove:
                !readOnly &&
                !digitized &&
                view.plugin(BaseInkPlugin).read.canRemoveMark(mark.id),
              excerpt: excerptOfMark(view, mark),
              id: mark.id,
              left: Math.max(4, hit.left),
              timeLabel: formatRelativeTime(mark.at, Date.now()),
              top: Math.max(4, hit.top - 36),
            });
          }, 180);
        },
        { passive: true },
      ],
      [
        'pointerleave',
        () => {
          pendingId = null;
          cancelHover?.();
          cancelHover = null;
          if (!cardHoveredRef.current) setHovered(null);
        },
      ],
      [
        'click',
        (ev) => {
          const e = ev as MouseEvent;

          if (!e.altKey || readOnly) return;
          const hit = resolveHit(e);

          if (!hit) return;
          // native-override: Alt+click on an ink mark in normal mode selects it without placing a text caret
          e.preventDefault();
          e.stopPropagation();
          setHovered(null);
          view.plugin(InkPlugin).api.setTool({ type: 'lasso' });
          view.plugin(InkPlugin).api.setPicked([hit.item.mark.id]);
        },
        { capture: true },
      ],
    ]);

    return () => {
      cardHoveredRef.current = false;
      cancelHover?.();
      stop();
      setHovered(null);
    };
  }, [activeTool, editableRef, hidden, layer, paintedRef, readOnly, view]);

  if (!hovered || activeTool || hidden || !layer) return null;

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
      style={{ left: hovered.left, position: 'absolute', top: hovered.top }}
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
          type="button"
        >
          Delete
        </button>
      )}
    </div>
  );
}
