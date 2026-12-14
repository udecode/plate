'use client';

import { cn } from 'cn';
import * as React from 'react';

export type ArtifactStatusTone = 'danger' | 'neutral' | 'success' | 'warning';

const statusPillTone: Record<ArtifactStatusTone, string> = {
  danger: 'border-destructive/40 bg-destructive/10 text-destructive',
  neutral: 'border-border bg-background text-muted-foreground',
  success: 'border-border bg-background text-muted-foreground',
  warning:
    'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
};

const statusPillToneDesktop: Record<ArtifactStatusTone, string> = {
  danger: 'md:border-destructive/40 md:bg-destructive/10 text-destructive',
  neutral: 'md:border-border md:bg-background text-muted-foreground',
  success: 'md:border-border md:bg-background text-muted-foreground',
  warning:
    'md:border-amber-500/40 md:bg-amber-500/10 text-amber-800 dark:text-amber-200',
};

const statusDotTone: Record<ArtifactStatusTone, string> = {
  danger: 'bg-destructive',
  neutral: 'bg-muted-foreground/60',
  success: 'bg-emerald-500',
  warning: 'bg-amber-500',
};

/**
 * Outlined status pill classes. With `compactOnMobile`, the pill collapses to
 * a compact 8px state dot below `md` and expands to an outlined pill at `md+`.
 */
export function getArtifactStatusPillClassName({
  className,
  compactOnMobile = true,
  interactive = false,
  tone = 'neutral',
}: {
  className?: string;
  compactOnMobile?: boolean;
  interactive?: boolean;
  tone?: ArtifactStatusTone;
} = {}) {
  return cn(
    'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border text-xs font-medium whitespace-nowrap select-none',
    compactOnMobile
      ? cn(
          'size-4 justify-center border-transparent bg-transparent p-0 md:h-6 md:w-auto md:gap-1.5 md:px-2',
          statusPillToneDesktop[tone]
        )
      : cn('px-2', statusPillTone[tone]),
    interactive &&
      'extend-touch-target cursor-pointer transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
    className
  );
}

export function ArtifactStatusDot({
  compactOnMobile = true,
  tone = 'neutral',
}: {
  compactOnMobile?: boolean;
  tone?: ArtifactStatusTone;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'shrink-0 rounded-full',
        compactOnMobile ? 'size-2 md:size-1.5' : 'size-1.5',
        statusDotTone[tone]
      )}
      data-slot="artifact-status-dot"
    />
  );
}

export type ArtifactStatusPillProps = Omit<
  React.ComponentPropsWithoutRef<'span'>,
  'children' | 'title'
> &
  Readonly<{
    ariaLabel?: string;
    label: string;
    /** Short label kept visible below `md`; omit to collapse to a dot. */
    mobileLabel?: string;
    tone?: ArtifactStatusTone;
    tooltip?: string;
  }>;

/**
 * Outlined status pill with a state dot. Below `md` it collapses to a dot
 * unless `mobileLabel` is set.
 */
export function ArtifactStatusPill({
  ariaLabel,
  className,
  label,
  mobileLabel,
  tone = 'neutral',
  tooltip,
  ...props
}: ArtifactStatusPillProps) {
  const compactOnMobile = mobileLabel === undefined;

  return (
    <span
      aria-label={ariaLabel ?? label}
      className={getArtifactStatusPillClassName({
        className,
        compactOnMobile,
        tone,
      })}
      data-slot="artifact-status-pill"
      data-tone={tone}
      title={tooltip ?? label}
      {...props}
    >
      <ArtifactStatusDot compactOnMobile={compactOnMobile} tone={tone} />
      {compactOnMobile ? null : (
        <span className="md:hidden">{mobileLabel}</span>
      )}
      <span className="hidden md:inline">{label}</span>
    </span>
  );
}
