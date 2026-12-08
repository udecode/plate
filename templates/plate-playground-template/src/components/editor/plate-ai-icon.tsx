import type * as React from 'react';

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

export interface PlateAiIconProps extends React.SVGProps<SVGSVGElement> {
  state?: PlateAiIconState;
}

function renderFace(state: PlateAiIconState) {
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
  ...props
}: PlateAiIconProps) {
  return (
    <svg
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
      data-slot="ai-icon"
      data-state={state}
      fill="none"
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      {renderFace(state)}
    </svg>
  );
}
