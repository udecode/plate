import * as React from 'react';

import { cn } from '@/lib/utils';

import { HOME_MSA } from './home-content';

export const CANVAS = 'bg-muted/40 dark:bg-muted/15';

export const LEGAL_SERIF =
  'font-[Iowan_Old_Style,Palatino_Linotype,Palatino,Georgia,serif]';

export type Redline = 'accepted' | 'dismissed' | 'pending';

export const REDLINE_STATUS: Readonly<
  Record<Redline, Readonly<{ className: string; label: string }>>
> = {
  accepted: {
    className:
      'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300',
    label: 'Accepted',
  },
  dismissed: {
    className: 'bg-muted text-muted-foreground',
    label: 'Dismissed',
  },
  pending: {
    className:
      'bg-amber-500/10 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
    label: 'Needs review',
  },
};

export function EditorSkeleton() {
  return (
    <div
      aria-hidden
      className="flex size-full min-h-40 flex-col gap-3 bg-background p-5"
    >
      <div className="h-5 w-2/5 animate-pulse rounded bg-foreground/10 motion-reduce:animate-none" />
      <div className="h-3.5 w-3/4 animate-pulse rounded bg-foreground/[0.08] motion-reduce:animate-none" />
      <div className="mt-1 space-y-2">
        <div className="h-3.5 w-full animate-pulse rounded bg-foreground/[0.07] motion-reduce:animate-none" />
        <div className="h-3.5 w-11/12 animate-pulse rounded bg-foreground/[0.07] motion-reduce:animate-none" />
        <div className="h-3.5 w-4/5 animate-pulse rounded bg-foreground/[0.07] motion-reduce:animate-none" />
      </div>
    </div>
  );
}

export function PanelLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </p>
  );
}

export function ClauseExcerpt({
  highlight,
  redline = 'pending',
}: {
  highlight?: boolean;
  redline?: Redline;
}) {
  const highlighted =
    highlight &&
    (redline === 'accepted'
      ? 'rounded-sm bg-emerald-300/40 dark:bg-emerald-400/20'
      : 'rounded-sm bg-amber-300/40 dark:bg-amber-400/20');

  return (
    <p className={cn('text-[13px] leading-6 text-pretty', LEGAL_SERIF)}>
      <strong className="font-semibold">8.2 Liability cap.</strong> Each
      party&apos;s aggregate liability will not exceed{' '}
      {redline === 'pending' ? (
        <>
          <span className="text-red-700 line-through decoration-red-600/70 dark:text-red-400">
            {HOME_MSA.cap.before}
          </span>{' '}
          <span
            className={cn(
              'text-emerald-700 underline decoration-emerald-600/60 underline-offset-2 dark:text-emerald-400',
              highlighted
            )}
          >
            {HOME_MSA.cap.after}
          </span>
        </>
      ) : (
        <span className={cn(highlighted)}>
          {redline === 'accepted' ? HOME_MSA.cap.after : HOME_MSA.cap.before}
        </span>
      )}
      .
    </p>
  );
}
