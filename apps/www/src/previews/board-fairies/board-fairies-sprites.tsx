'use client';

import { cn } from 'cn';

import { type BoardFairyDragState, FAIRY_BY_ID } from './board-fairies-context';

export const FAIRY_KEYFRAMES = `
@keyframes board-fairy-wing-left {
  0%, 100% { transform: rotate(-16deg) scaleY(1); }
  50% { transform: rotate(22deg) scaleY(0.84); }
}
@keyframes board-fairy-wing-right {
  0%, 100% { transform: rotate(16deg) scaleY(1); }
  50% { transform: rotate(-22deg) scaleY(0.84); }
}
@keyframes board-fairy-hover {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-4px); }
}
@keyframes board-fairy-burst {
  0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.95; }
  100% { transform: translate(-50%, -50%) scale(1.9); opacity: 0; }
}
`;

/** Animated expressive SVG sprite representing one board agent fairy. */
export function FairySpriteIcon({
  accent,
  className,
  lookX = 0,
  lookY = 0,
  size = 34,
  wingSpeed = 1,
}: {
  accent: string;
  className?: string;
  lookX?: number;
  lookY?: number;
  size?: number;
  wingSpeed?: number;
}) {
  const flapDuration = `${Math.max(0.11, 0.42 / Math.max(0.6, wingSpeed)).toFixed(2)}s`;

  return (
    <svg
      aria-hidden
      className={cn('overflow-visible select-none', className)}
      height={size}
      viewBox="0 0 40 40"
      width={size}
    >
      <ellipse
        cx="11"
        cy="17"
        fill={accent}
        fillOpacity="0.34"
        rx="8.5"
        ry="5"
        stroke={accent}
        strokeOpacity="0.65"
        strokeWidth="1"
        style={{
          animation: `board-fairy-wing-left ${flapDuration} ease-in-out infinite`,
          transformOrigin: '17px 19px',
        }}
      />
      <ellipse
        cx="29"
        cy="17"
        fill={accent}
        fillOpacity="0.34"
        rx="8.5"
        ry="5"
        stroke={accent}
        strokeOpacity="0.65"
        strokeWidth="1"
        style={{
          animation: `board-fairy-wing-right ${flapDuration} ease-in-out infinite`,
          transformOrigin: '23px 19px',
        }}
      />
      <circle cx="20" cy="21" fill={accent} fillOpacity="0.18" r="13.5" />
      <circle
        cx="20"
        cy="21"
        fill={accent}
        r="9.2"
        stroke="#ffffff"
        strokeWidth="2"
      />
      <circle cx="17" cy="17.5" fill="#ffffff" fillOpacity="0.35" r="2.6" />
      <g transform={`translate(${lookX.toFixed(2)}, ${lookY.toFixed(2)})`}>
        <circle cx="17.2" cy="21.2" fill="#ffffff" r="1.8" />
        <circle cx="22.8" cy="21.2" fill="#ffffff" r="1.8" />
        <circle cx="17.5" cy="21.2" fill="#0f172a" r="0.95" />
        <circle cx="23.1" cy="21.2" fill="#0f172a" r="0.95" />
      </g>
      <path
        d="M20 7.5 L21.4 10.6 L24.5 12 L21.4 13.4 L20 16.5 L18.6 13.4 L15.5 12 L18.6 10.6 Z"
        fill="#ffffff"
        fillOpacity="0.92"
        stroke={accent}
        strokeWidth="0.9"
      />
    </svg>
  );
}

export function DraggedFairyGhost({
  dragState,
}: {
  dragState: BoardFairyDragState;
}) {
  const profile = FAIRY_BY_ID[dragState.fairyId];

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-1/2"
      data-slot="board-fairy-drag-ghost"
      style={{
        left: dragState.clientX,
        top: dragState.clientY,
      }}
    >
      <div
        className="flex flex-col items-center gap-1"
        style={{
          transform: `rotate(${dragState.tilt.toFixed(1)}deg) scale(1.14)`,
        }}
      >
        <div
          className="rounded-full p-1 shadow-lg"
          style={{
            backgroundColor: profile.accentSoft,
            boxShadow: `0 0 24px ${profile.accent}55`,
          }}
        >
          <FairySpriteIcon accent={profile.accent} size={40} wingSpeed={3.4} />
        </div>
        <span
          className="rounded-full border border-white/60 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white shadow-sm"
          style={{ backgroundColor: profile.accent }}
        >
          {dragState.boardPoint ? `Drop ${profile.name}` : profile.name}
        </span>
      </div>
    </div>
  );
}

/** A fairy's name and what it is doing, in its colour. */
export function FairyBadge({
  accent,
  maxWidth,
  name,
  status,
}: {
  accent: string;
  /** The room it has: a status too long for it is cut with an ellipsis. */
  maxWidth?: number;
  name: string;
  status: string;
}) {
  return (
    <div
      className={cn(
        'ml-0.5 flex items-center gap-1 rounded-full border border-white/75 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white shadow-md',
        maxWidth !== undefined && 'min-w-0'
      )}
      style={{ backgroundColor: accent, maxWidth }}
    >
      <span className="shrink-0">{name}</span>
      <span aria-hidden="true" className="shrink-0 font-normal opacity-90">
        ·
      </span>
      <span
        className={cn(
          'font-normal opacity-90',
          maxWidth !== undefined && 'truncate'
        )}
      >
        {status}
      </span>
    </div>
  );
}
