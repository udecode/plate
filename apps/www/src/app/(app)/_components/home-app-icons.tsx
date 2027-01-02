import type * as React from 'react';

import { TEMPLATE_DEMOS } from '@/lib/template-demos';
import { cn } from '@/lib/utils';

import type { HomeAppId } from './home-apps';

const ICONS: Record<HomeAppId, React.ReactNode> = {
  agent: (
    <>
      <rect
        fill="currentColor"
        fillOpacity={0.1}
        height={16}
        rx={5}
        width={18}
        x={3}
        y={4}
      />
      <circle cx={8.8} cy={10.5} fill="currentColor" r={1.5} stroke="none" />
      <circle cx={15.2} cy={10.5} fill="currentColor" r={1.5} stroke="none" />
      <path d="M8 15.2h8" />
    </>
  ),
  basic: (
    <>
      <rect
        fill="currentColor"
        fillOpacity={0.08}
        height={17}
        rx={3.5}
        width={18}
        x={3}
        y={3.5}
      />
      <path d="M8 8.5h8" />
      <path d="M12 8.5v7.5" />
      <path d="M9.75 16h4.5" />
    </>
  ),
  comment: (
    <>
      <path
        d="M5.5 4.5h13a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5H12l-4.5 3.25V16.5h-2A2.5 2.5 0 0 1 3 14V7a2.5 2.5 0 0 1 2.5-2.5z"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M7.75 9.5h8.5" />
      <path d="M7.75 12.75h5.25" />
    </>
  ),
  docs: (
    <>
      <path
        d="M6.5 3.5h8l4 4v12a1.5 1.5 0 0 1-1.5 1.5h-10.5A1.5 1.5 0 0 1 5 19.5v-14.5A1.5 1.5 0 0 1 6.5 3.5z"
        fill="currentColor"
        fillOpacity={0.1}
      />
      <path d="M14.5 3.5V8H19" />
      <path d="M8.5 12h7" />
      <path d="M8.5 15.75h4.5" />
      <circle cx={15.5} cy={15.75} fill="currentColor" r={1.35} stroke="none" />
    </>
  ),
  markdown: (
    <>
      <rect
        fill="currentColor"
        fillOpacity={0.1}
        height={15}
        rx={3}
        width={19}
        x={2.5}
        y={4.5}
      />
      <path d="M6 15V9l2.75 3.25L11.5 9v6" />
      <path d="M16.25 9v5.75" />
      <path d="m14.25 12.75 2 2 2-2" />
    </>
  ),
  overview: (
    <>
      <rect
        fill="currentColor"
        fillOpacity={0.14}
        height={17}
        rx={2.5}
        width={9}
        x={3}
        y={3.5}
      />
      <rect
        fill="currentColor"
        fillOpacity={0.07}
        height={7}
        rx={2}
        width={6.5}
        x={14.5}
        y={3.5}
      />
      <rect
        fill="currentColor"
        fillOpacity={0.07}
        height={7.5}
        rx={2}
        width={6.5}
        x={14.5}
        y={13}
      />
    </>
  ),
  paged: (
    <>
      <rect
        fill="currentColor"
        fillOpacity={0.1}
        height={15}
        rx={2}
        width={12}
        x={4}
        y={3}
      />
      <path d="M20 7.5V19a2 2 0 0 1-2 2H9" />
      <path d="M7.5 7.5h5" />
      <path d="M7.5 11h5" />
      <path d="M7.5 14.5h3" />
    </>
  ),
  paper: (
    <>
      <rect
        fill="currentColor"
        fillOpacity={0.1}
        height={18}
        rx={2.25}
        width={13}
        x={7.25}
        y={3}
      />
      <path d="M3.75 7.5v8" strokeWidth={2.2} />
      <path d="M10.75 8.25h6" />
      <path d="M10.75 12h6" />
      <path d="M10.75 15.75h3.5" />
    </>
  ),
  playground: (
    <>
      <path d="M5 12h14" strokeWidth={2} />
      <circle cx={12} cy={12} fill="currentColor" r={2.65} stroke="none" />
    </>
  ),
  prompt: (
    <>
      <rect
        fill="currentColor"
        fillOpacity={0.1}
        height={13}
        rx={6.5}
        width={19}
        x={2.5}
        y={5.5}
      />
      <path d="m7.75 9.6 2.5 2.4-2.5 2.4" />
      <circle cx={15.75} cy={12} fill="currentColor" r={1.65} stroke="none" />
    </>
  ),
  space: (
    <>
      <rect
        fill="currentColor"
        fillOpacity={0.08}
        height={16}
        rx={3}
        width={18}
        x={3}
        y={4}
      />
      <path
        d="M6 4h3v16H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z"
        fill="currentColor"
        fillOpacity={0.12}
        stroke="none"
      />
      <path d="M9 4v16" />
      <circle cx={6} cy={8.5} fill="currentColor" r={1.15} stroke="none" />
      <path d="M12.5 9h5" />
      <path d="M12.5 13h3.25" />
    </>
  ),
};

/** One geometric mark per home app: round caps, subtle duotone fill, 24 grid. */
export function HomeAppIcon({
  className,
  id,
  ...props
}: React.SVGProps<SVGSVGElement> & { id: HomeAppId }) {
  return (
    <svg
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
      data-slot="home-app-icon"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.75}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      {ICONS[id]}
    </svg>
  );
}

/**
 * The app's mark: a line glyph for MIT starters, a matte inverted-ink squircle
 * for Pro apps so each Pro option reads as an installed app without color slop.
 */
export function HomeAppMark({
  className,
  id,
}: {
  id: HomeAppId;
  className?: string;
}) {
  if (!Object.hasOwn(TEMPLATE_DEMOS, id)) {
    return <HomeAppIcon className={className} id={id} />;
  }

  return (
    <span
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[28%] bg-foreground text-background',
        className
      )}
      data-pro=""
      data-slot="home-app-mark"
    >
      <HomeAppIcon
        className="size-[66.667%] text-background"
        id={id}
        strokeWidth={2}
      />
    </span>
  );
}
