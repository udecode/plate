'use client';

import { ArrowRightIcon, ReceiptTextIcon } from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { BUSINESS_MODULES } from '@/app/(app)/account/account-catalog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { PricingLocale } from './pricing-cta';
import { COPY } from './pricing-deliverables-copy';
import { PackChips, QUIET_LINK, SectionHeader } from './pricing-primitives';
import {
  AgentGateFlow,
  VerifyCheckRun,
  WireRedactionPreview,
} from './pricing-visuals';

function VisualTile({
  children,
  className,
  description,
  title,
}: {
  children: React.ReactNode;
  description: string;
  title: string;
  className?: string;
}) {
  return (
    <figure className={cn('flex min-w-0 flex-col gap-3', className)}>
      <figcaption>
        <p className="text-sm font-semibold">{title}</p>
        <p className="mt-0.5 max-w-3xl text-[13px] leading-relaxed text-pretty text-muted-foreground">
          {description}
        </p>
      </figcaption>
      <div className="flex-1">{children}</div>
    </figure>
  );
}

export function BusinessDeliverables({
  locale,
  onInvoiceOpen,
}: {
  locale: PricingLocale;
  onInvoiceOpen: () => void;
}) {
  const t = COPY[locale].business;

  return (
    <section
      aria-labelledby="business-deliverables-heading"
      className="mt-16 scroll-mt-20 md:mt-20"
      id="business-deliverables"
    >
      <SectionHeader
        eyebrow={t.eyebrow}
        id="business-deliverables-heading"
        label="Business"
        subtitle={t.subtitle}
        title={t.title}
      />

      <div className="mt-6 grid gap-8 lg:grid-cols-2 lg:gap-x-4 lg:gap-y-3">
        <VisualTile
          className="lg:row-span-2 lg:grid lg:grid-rows-subgrid"
          {...t.tiles.redaction}
        >
          <WireRedactionPreview locale={locale} />
        </VisualTile>
        <VisualTile
          className="lg:row-span-2 lg:grid lg:grid-rows-subgrid"
          {...t.tiles.verify}
        >
          <VerifyCheckRun locale={locale} />
        </VisualTile>
      </div>

      <div className="mt-8">
        <VisualTile {...t.gate}>
          <AgentGateFlow locale={locale} />
        </VisualTile>
      </div>

      <div className="mt-4 overflow-hidden rounded-xl border bg-card text-xs">
        <div className="flex flex-col gap-2.5 px-4 py-3 md:flex-row md:items-center md:justify-between md:px-5">
          <span className="font-medium tabular-nums">{t.moduleStrip}</span>
          <PackChips items={BUSINESS_MODULES} locale={locale} />
        </div>
        <div className="flex flex-col gap-x-5 gap-y-1 border-t bg-muted/30 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center md:px-5">
          <Button
            className="text-xs shadow-none max-sm:mb-1 max-sm:w-full"
            data-invoice-po-trigger="business-deliverables"
            size="sm"
            type="button"
            variant="outline"
            onClick={onInvoiceOpen}
          >
            <ReceiptTextIcon aria-hidden className="size-3.5" />
            {t.invoiceCta}
          </Button>
          <Link className={cn(QUIET_LINK, 'min-h-8 text-xs')} href="/security">
            {t.securityLink}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
          <Link
            className="inline-block rounded-sm py-1.5 text-xs font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:ml-auto sm:py-0"
            href={hrefWithLocale('/docs/business', locale)}
          >
            {t.moduleLink}
            <ArrowRightIcon
              aria-hidden
              className="ml-1 inline size-3 align-[-0.125em]"
            />
          </Link>
        </div>
      </div>
    </section>
  );
}
