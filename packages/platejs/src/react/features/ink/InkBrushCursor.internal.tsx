import * as React from 'react';

import type { InkTool } from '../../../features/ink/lib';
import {
  type InkLayerOrigin,
  inkLayerOriginOf,
  inkPointIn,
} from './inkMeasure.internal';

type InkBrushCursorProps = Readonly<{
  activeTool: InkTool | null;
  layer: HTMLDivElement | null;
}>;

/**
 * Adaptive dual-ring brush and eraser cursor tracked in unscaled layer
 * coordinates (`position: absolute` + `translate3d`) with cached origin so
 * hover moves perform zero layout reads and stay aligned under CSS scale.
 */
export function InkBrushCursor({ activeTool, layer }: InkBrushCursorProps) {
  const ref = React.useRef<SVGSVGElement>(null);
  const originRef = React.useRef<InkLayerOrigin | null>(null);
  const kind = !activeTool
    ? null
    : activeTool.type === 'erase'
      ? 'eraser'
      : activeTool.type === 'laser'
        ? 'pen'
        : activeTool.type === 'draw'
          ? activeTool.brush.opacity < 1
            ? 'highlighter'
            : 'pen'
          : null;
  const size = !activeTool
    ? 0
    : activeTool.type === 'erase'
      ? Math.max(activeTool.size, 12)
      : activeTool.type === 'laser'
        ? 10
        : activeTool.type === 'draw'
          ? Math.max(activeTool.brush.size, 7)
          : 0;
  const color =
    activeTool?.type === 'draw'
      ? activeTool.brush.color
      : activeTool?.type === 'laser'
        ? (activeTool.color ?? '#ef4444')
        : undefined;
  const opacity = activeTool?.type === 'draw' ? activeTool.brush.opacity : 1;

  React.useEffect(() => {
    if (!layer) {
      originRef.current = null;

      return undefined;
    }

    originRef.current = inkLayerOriginOf(layer);

    const resetOrigin = () => {
      originRef.current = null;
    };
    const win = layer.ownerDocument.defaultView;
    const visualViewport = win?.visualViewport;

    layer.addEventListener('pointerenter', resetOrigin);
    win?.addEventListener('scroll', resetOrigin, {
      capture: true,
      passive: true,
    });
    win?.addEventListener('resize', resetOrigin, { passive: true });
    win?.addEventListener('orientationchange', resetOrigin, { passive: true });
    visualViewport?.addEventListener('resize', resetOrigin, { passive: true });
    visualViewport?.addEventListener('scroll', resetOrigin, { passive: true });

    return () => {
      layer.removeEventListener('pointerenter', resetOrigin);
      win?.removeEventListener('scroll', resetOrigin, true);
      win?.removeEventListener('resize', resetOrigin);
      win?.removeEventListener('orientationchange', resetOrigin);
      visualViewport?.removeEventListener('resize', resetOrigin);
      visualViewport?.removeEventListener('scroll', resetOrigin);
      originRef.current = null;
    };
  }, [layer]);

  React.useEffect(() => {
    if (!layer || !kind) return undefined;

    const showAt = (event: PointerEvent) => {
      const node = ref.current;

      if (!node) return;
      if (event.pointerType === 'touch') {
        node.style.opacity = '0';

        return;
      }

      const stack =
        layer.ownerDocument.elementsFromPoint?.(event.clientX, event.clientY) ??
        [];
      const behind = stack.find((el) => !layer.contains(el));

      if (behind?.closest('[data-ink-passthrough]')) {
        node.style.opacity = '0';

        return;
      }

      if (!originRef.current) {
        originRef.current = inkLayerOriginOf(layer);
      }

      const origin = originRef.current;

      if (!origin) {
        node.style.opacity = '0';

        return;
      }

      const [x, y] = inkPointIn(event.clientX, event.clientY, origin);

      node.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      node.style.opacity = '1';
    };
    const hide = () => {
      if (ref.current) ref.current.style.opacity = '0';
    };

    layer.addEventListener('pointermove', showAt);
    layer.addEventListener('pointerdown', showAt);
    layer.addEventListener('pointerleave', hide);

    return () => {
      layer.removeEventListener('pointermove', showAt);
      layer.removeEventListener('pointerdown', showAt);
      layer.removeEventListener('pointerleave', hide);
      hide();
    };
  }, [kind, layer]);

  if (!kind) return null;

  const radius = size / 2;
  const box = Math.ceil(radius + 5) * 2;
  const center = box / 2;
  const chiselWidth = Math.max(6, Math.round(size * 0.45));

  return (
    <svg
      aria-hidden
      data-ink-brush-cursor={kind}
      data-size={String(Math.round(size))}
      height={box}
      ref={ref}
      style={{
        left: -center,
        opacity: 0,
        pointerEvents: 'none',
        position: 'absolute',
        top: -center,
        transition: 'opacity 120ms ease-out',
        zIndex: 60,
      }}
      viewBox={`0 0 ${box} ${box}`}
      width={box}
    >
      {kind === 'highlighter' ? (
        <>
          <rect
            fill={color ?? 'currentColor'}
            fillOpacity={opacity}
            height={size}
            rx={2}
            stroke="rgba(255,255,255,0.9)"
            strokeWidth={2.2}
            width={chiselWidth}
            x={center - chiselWidth / 2}
            y={center - radius}
          />
          <rect
            fill="none"
            height={size}
            rx={2}
            stroke="rgba(17,17,17,0.68)"
            strokeWidth={1}
            width={chiselWidth}
            x={center - chiselWidth / 2}
            y={center - radius}
          />
        </>
      ) : (
        <>
          {kind === 'eraser' && (
            <circle
              cx={center}
              cy={center}
              fill="rgba(128,128,128,0.08)"
              r={radius}
            />
          )}
          <circle
            cx={center}
            cy={center}
            fill="none"
            r={radius}
            stroke="rgba(255,255,255,0.92)"
            strokeWidth={2.5}
          />
          <circle
            cx={center}
            cy={center}
            fill="none"
            r={radius}
            stroke="rgba(17,17,17,0.7)"
            strokeWidth={1}
          />
          {kind === 'pen' && color && color !== 'currentColor' && (
            <circle
              cx={center}
              cy={center}
              fill={color}
              r={Math.min(2.2, Math.max(1.2, radius * 0.45))}
            />
          )}
          {kind === 'eraser' && (
            <>
              <line
                stroke="rgba(255,255,255,0.92)"
                strokeLinecap="round"
                strokeWidth={2.2}
                x1={center - 3}
                x2={center + 3}
                y1={center}
                y2={center}
              />
              <line
                stroke="rgba(255,255,255,0.92)"
                strokeLinecap="round"
                strokeWidth={2.2}
                x1={center}
                x2={center}
                y1={center - 3}
                y2={center + 3}
              />
              <line
                stroke="rgba(17,17,17,0.7)"
                strokeLinecap="round"
                strokeWidth={1}
                x1={center - 3}
                x2={center + 3}
                y1={center}
                y2={center}
              />
              <line
                stroke="rgba(17,17,17,0.7)"
                strokeLinecap="round"
                strokeWidth={1}
                x1={center}
                x2={center}
                y1={center - 3}
                y2={center + 3}
              />
            </>
          )}
        </>
      )}
    </svg>
  );
}
