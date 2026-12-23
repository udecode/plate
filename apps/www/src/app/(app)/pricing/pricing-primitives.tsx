import Link from 'next/link';

import { LabelPill } from '@/components/label-pill';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { PricingLocale } from './pricing-cta';

export const QUIET_LINK =
  'inline-flex items-center gap-1 rounded-sm text-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

const PACK_CHIP =
  'inline-flex h-6 items-center rounded-md border bg-muted/40 px-2 font-mono text-[11px] whitespace-nowrap text-muted-foreground';

export function PackChips({
  className,
  items,
  locale,
}: {
  items: ReadonlyArray<{ name: string; docHref?: string }>;
  locale: PricingLocale;
  className?: string;
}) {
  return (
    <ul className={cn('flex flex-wrap gap-1.5', className)}>
      {items.map(({ docHref, name }) => (
        <li key={name} className="flex">
          {docHref ? (
            <Link
              className={cn(
                PACK_CHIP,
                'transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
              )}
              href={hrefWithLocale(docHref, locale)}
              prefetch={false}
            >
              {name}
            </Link>
          ) : (
            <span className={PACK_CHIP}>{name}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function SectionHeader({
  eyebrow,
  id,
  label,
  subtitle,
  title,
}: {
  eyebrow: string;
  id: string;
  label: 'Business' | 'Pro';
  subtitle: string;
  title: string;
}) {
  return (
    <div className="max-w-3xl">
      <p className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
        <LabelPill label={label} />
        {eyebrow}
      </p>
      <h2
        className="mt-2 text-2xl font-semibold tracking-tight text-balance"
        id={id}
      >
        {title}
      </h2>
      <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
        {subtitle}
      </p>
    </div>
  );
}
