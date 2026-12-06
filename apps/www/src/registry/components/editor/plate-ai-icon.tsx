import * as React from 'react';

import { cn } from '@/lib/utils';

export type PlateAiIconState =
  | 'blocked'
  | 'confirm'
  | 'done'
  | 'idle'
  | 'listening'
  | 'serious'
  | 'thinking'
  | 'writing';

export type PlateAiIconVariant = 'bare' | 'tile';

export interface PlateAiIconProps extends React.SVGProps<SVGSVGElement> {
  state?: PlateAiIconState;
  variant?: PlateAiIconVariant;
}

const TILE_OUTER_PATH =
  'M7 1.5H17A5.5 5.5 0 0 1 22.5 7V17A5.5 5.5 0 0 1 17 22.5H7A5.5 5.5 0 0 1 1.5 17V7A5.5 5.5 0 0 1 7 1.5Z';

const TILE_OFFSET = 3.6;
const TILE_SCALE = 0.7;

const n = (v: number) => Number(v.toFixed(2));
const tx = (v: number) => n(TILE_OFFSET + v * TILE_SCALE);
const ts = (v: number) => n(v * TILE_SCALE);

function circlePath(cx: number, cy: number, r: number) {
  const x = tx(cx);
  const y = tx(cy);
  const rad = ts(r);
  return `M${n(x - rad)} ${y}a${rad} ${rad} 0 1 0 ${n(rad * 2)} 0a${rad} ${rad} 0 1 0 ${n(-rad * 2)} 0Z`;
}

function capsulePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  sw: number
) {
  const ax = tx(x1);
  const ay = tx(y1);
  const bx = tx(x2);
  const by = tx(y2);
  const r = ts(sw) / 2;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * r;
  const ny = (dx / len) * r;
  return [
    `M${n(ax + nx)} ${n(ay + ny)}`,
    `L${n(bx + nx)} ${n(by + ny)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(bx - nx)} ${n(by - ny)}`,
    `L${n(ax - nx)} ${n(ay - ny)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(ax + nx)} ${n(ay + ny)}Z`,
  ].join('');
}

function archPath(x1: number, y: number, x2: number, lift: number, sw: number) {
  const ax = tx(x1);
  const bx = tx(x2);
  const midX = n((ax + bx) / 2);
  const baseY = tx(y);
  const r = ts(sw) / 2;
  const peakY = n(baseY - ts(lift));
  return [
    `M${n(ax - r)} ${baseY}`,
    `Q${midX} ${n(peakY - r)} ${n(bx + r)} ${baseY}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(bx - r)} ${baseY}`,
    `Q${midX} ${n(peakY + r)} ${n(ax + r)} ${baseY}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(ax - r)} ${baseY}Z`,
  ].join('');
}

const TILE_FACE_PATHS: Record<PlateAiIconState, string> = {
  blocked: [
    capsulePath(6.3, 9.75, 10.1, 9.75, 2.15),
    capsulePath(13.9, 9.75, 17.7, 9.75, 2.15),
    capsulePath(4.25, 16.25, 19.75, 16.25, 2.25),
  ].join(' '),
  confirm: [
    circlePath(8.1, 9.6, 1.35),
    circlePath(15.8, 8.9, 2.35),
    capsulePath(4.5, 16.35, 19.5, 16.35, 2.25),
  ].join(' '),
  done: [
    archPath(6.4, 10.6, 10, 1.8, 2.1),
    archPath(14, 10.6, 17.6, 1.8, 2.1),
    capsulePath(4.5, 16.25, 19.5, 16.25, 2.25),
  ].join(' '),
  idle: [
    circlePath(8.2, 9.3, 1.85),
    circlePath(15.8, 9.3, 1.85),
    capsulePath(4.25, 16.25, 19.75, 16.25, 2.25),
  ].join(' '),
  listening: [
    circlePath(8.2, 8.1, 2),
    circlePath(15.8, 8.1, 2),
    capsulePath(4.25, 16.5, 19.75, 16.5, 2.25),
  ].join(' '),
  serious: [
    capsulePath(6.2, 7.2, 10, 8.7, 1.85),
    capsulePath(17.8, 7.2, 14, 8.7, 1.85),
    circlePath(8.3, 10.5, 1.6),
    circlePath(15.7, 10.5, 1.6),
    capsulePath(5, 16.5, 19, 16.5, 2.25),
  ].join(' '),
  thinking: [
    circlePath(9.4, 9.1, 1.8),
    circlePath(17, 9.1, 1.8),
    capsulePath(5.25, 16.25, 18.75, 16.25, 2.25),
  ].join(' '),
  writing: [
    circlePath(8.3, 10.6, 1.75),
    circlePath(15.7, 10.6, 1.75),
    capsulePath(4.25, 16.5, 19.75, 16.5, 2.25),
  ].join(' '),
};

function renderBareFace(state: PlateAiIconState) {
  switch (state) {
    case 'blocked': {
      return (
        <>
          <path
            d="M6.3 9.75h3.8"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.15}
          />
          <path
            d="M13.9 9.75h3.8"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.15}
          />
          <path
            d="M4.25 16.25h15.5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.25}
          />
        </>
      );
    }
    case 'confirm': {
      return (
        <>
          <circle cx={8.1} cy={9.6} fill="currentColor" r={1.35} />
          <circle cx={15.8} cy={8.9} fill="currentColor" r={2.35} />
          <path
            d="M4.5 16.35h15"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.25}
          />
        </>
      );
    }
    case 'done': {
      return (
        <>
          <path
            d="M6.4 10.6c0.45-1.55 3.15-1.55 3.6 0"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.1}
          />
          <path
            d="M14 10.6c0.45-1.55 3.15-1.55 3.6 0"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.1}
          />
          <path
            d="M4.5 16.25h15"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.25}
          />
        </>
      );
    }
    case 'listening': {
      return (
        <>
          <circle cx={8.2} cy={8.1} fill="currentColor" r={2} />
          <circle cx={15.8} cy={8.1} fill="currentColor" r={2} />
          <path
            d="M4.25 16.5h15.5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.25}
          />
        </>
      );
    }
    case 'serious': {
      return (
        <>
          <path
            d="M6.2 7.2l3.8 1.5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={1.85}
          />
          <path
            d="M17.8 7.2l-3.8 1.5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={1.85}
          />
          <circle cx={8.3} cy={10.5} fill="currentColor" r={1.6} />
          <circle cx={15.7} cy={10.5} fill="currentColor" r={1.6} />
          <path
            d="M5 16.5h14"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.25}
          />
        </>
      );
    }
    case 'thinking': {
      return (
        <>
          <circle cx={9.4} cy={9.1} fill="currentColor" r={1.8} />
          <circle cx={17} cy={9.1} fill="currentColor" r={1.8} />
          <path
            d="M5.25 16.25h13.5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.25}
          />
        </>
      );
    }
    case 'writing': {
      return (
        <>
          <circle cx={8.3} cy={10.6} fill="currentColor" r={1.75} />
          <circle cx={15.7} cy={10.6} fill="currentColor" r={1.75} />
          <path
            d="M4.25 16.5h15.5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.25}
          />
        </>
      );
    }
    default: {
      return (
        <>
          <circle cx={8.2} cy={9.3} fill="currentColor" r={1.85} />
          <circle cx={15.8} cy={9.3} fill="currentColor" r={1.85} />
          <path
            d="M4.25 16.25h15.5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={2.25}
          />
        </>
      );
    }
  }
}

export function PlateAiIcon({
  className,
  state = 'idle',
  variant = 'bare',
  ...props
}: PlateAiIconProps) {
  return (
    <svg
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
      data-slot="ai-icon"
      data-state={state}
      data-variant={variant}
      fill="none"
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      {variant === 'tile' ? (
        <path
          d={`${TILE_OUTER_PATH} ${TILE_FACE_PATHS[state]}`}
          fill="currentColor"
          fillRule="evenodd"
        />
      ) : (
        renderBareFace(state)
      )}
    </svg>
  );
}
