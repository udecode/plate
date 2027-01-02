'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CircleAlertIcon,
  Loader2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import * as React from 'react';

export type ArtifactStatusTone = 'danger' | 'neutral' | 'success' | 'warning';

const statusPillTone: Record<ArtifactStatusTone, string> = {
  danger:
    'border-destructive/40 bg-destructive/10 text-red-700 dark:text-red-300',
  neutral: 'border-border bg-background text-muted-foreground',
  success: 'border-border bg-background text-muted-foreground',
  warning:
    'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
};

const statusPillToneDesktop: Record<ArtifactStatusTone, string> = {
  danger:
    'md:border-destructive/40 md:bg-destructive/10 text-red-700 dark:text-red-300',
  neutral: 'md:border-border md:bg-background text-muted-foreground',
  success: 'md:border-border md:bg-background text-muted-foreground',
  warning:
    'md:border-amber-500/40 md:bg-amber-500/10 text-amber-800 dark:text-amber-200',
};

const statusDotTone: Record<ArtifactStatusTone, string> = {
  danger: 'bg-destructive',
  neutral: 'bg-muted-foreground',
  success: 'bg-emerald-600 dark:bg-emerald-400',
  warning: 'bg-amber-600 dark:bg-amber-400',
};

const statusGlyphTone: Record<ArtifactStatusTone, string> = {
  danger: 'text-red-700 dark:text-red-400',
  neutral: 'animate-spin text-foreground/75 motion-reduce:animate-none',
  success: 'text-emerald-700 dark:text-emerald-400',
  warning: 'text-amber-700 dark:text-amber-400',
};

/**
 * Outlined status pill classes. With `compactOnMobile`, the pill collapses to
 * a compact non-color state glyph below `md` and expands to an outlined pill at `md+`.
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
    'inline-flex shrink-0 items-center gap-1.5 rounded-full text-xs font-medium whitespace-nowrap select-none',
    compactOnMobile
      ? cn(
          'size-5 justify-center bg-transparent p-0 md:h-6 md:w-auto md:gap-1.5 md:border md:px-2',
          statusPillToneDesktop[tone]
        )
      : cn('h-6 border px-2', statusPillTone[tone]),
    interactive &&
      'extend-touch-target cursor-pointer transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
    className
  );
}

function ArtifactStatusGlyph({ tone }: { tone: ArtifactStatusTone }) {
  const className = cn('size-3.5 shrink-0 md:hidden', statusGlyphTone[tone]);

  switch (tone) {
    case 'danger': {
      return (
        <CircleAlertIcon
          aria-hidden="true"
          className={className}
          data-slot="artifact-status-glyph"
          data-tone={tone}
        />
      );
    }
    case 'success': {
      return (
        <CheckIcon
          aria-hidden="true"
          className={className}
          data-slot="artifact-status-glyph"
          data-tone={tone}
          strokeWidth={2.25}
        />
      );
    }
    case 'warning': {
      return (
        <TriangleAlertIcon
          aria-hidden="true"
          className={className}
          data-slot="artifact-status-glyph"
          data-tone={tone}
        />
      );
    }
    default: {
      return (
        <Loader2Icon
          aria-hidden="true"
          className={className}
          data-slot="artifact-status-glyph"
          data-tone={tone}
        />
      );
    }
  }
}

export function ArtifactStatusDot({
  compactOnMobile = true,
  tone = 'neutral',
}: {
  compactOnMobile?: boolean;
  tone?: ArtifactStatusTone;
}) {
  const dot = (
    <span
      aria-hidden="true"
      className={cn(
        'size-1.5 shrink-0 rounded-full',
        compactOnMobile && 'hidden md:inline-block',
        statusDotTone[tone]
      )}
      data-slot="artifact-status-dot"
    />
  );

  if (!compactOnMobile) return dot;

  return (
    <>
      <ArtifactStatusGlyph tone={tone} />
      {dot}
    </>
  );
}

export type ArtifactStatusPillProps = Omit<
  React.ComponentPropsWithoutRef<'span'>,
  'children' | 'title'
> &
  Readonly<{
    ariaLabel?: string;
    label: string;
    /** Short label kept visible below `md`; omit to collapse to a state glyph. */
    mobileLabel?: string;
    tone?: ArtifactStatusTone;
    tooltip?: string;
  }>;

/**
 * Outlined status pill with a desktop state dot. Below `md` it collapses to a
 * distinct state glyph unless `mobileLabel` is set.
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
