import Link from 'next/link';
import type * as React from 'react';

import { LabelPill } from '@/components/label-pill';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { PricingLocale } from './pricing-cta';
import { COPY } from './pricing-deliverables-copy';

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
  cta,
  eyebrow,
  id,
  label,
  subtitle,
  title,
}: {
  cta: React.ReactNode;
  eyebrow: string;
  id: string;
  label: 'Business' | 'Pro';
  subtitle: string;
  title: string;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-8">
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
      {cta}
    </div>
  );
}

export function DeliverySteps({ locale }: { locale: PricingLocale }) {
  const t = COPY[locale].delivery;

  return (
    <section
      aria-labelledby="delivery-steps-heading"
      className="mt-14 md:mt-16"
    >
      <h2
        className="text-base font-semibold tracking-tight"
        id="delivery-steps-heading"
      >
        {t.heading}
      </h2>
      <ol className="mt-3 grid overflow-hidden rounded-xl border bg-card md:grid-cols-3">
        {t.steps.map((step, index) => (
          <li
            key={step.title}
            className="flex min-w-0 gap-3 border-b p-4 last:border-b-0 md:border-r md:border-b-0 md:p-5 md:last:border-r-0"
          >
            <span className="font-mono text-xs leading-5 font-medium text-muted-foreground tabular-nums">
              {String(index + 1).padStart(2, '0')}
            </span>
            <div className="flex min-w-0 flex-col">
              <p className="text-sm font-medium">{step.title}</p>
              <p className="mt-1 text-xs leading-relaxed text-pretty text-muted-foreground">
                {step.body}
              </p>
              <div className="mt-auto hidden pt-3 md:block">
                <code className="block w-fit max-w-full truncate rounded-md border bg-muted/40 px-2 font-mono text-[11px] leading-5.5 text-foreground">
                  {step.chip}
                </code>
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
