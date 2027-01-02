'use client';

import { ArrowRightIcon, ReceiptTextIcon } from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { PricingLocale } from './pricing-cta';
import { COPY } from './pricing-deliverables-copy';
import { SectionHeader, STRIP_BUTTON, STRIP_LINK } from './pricing-primitives';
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
          className="lg:row-span-2 lg:grid lg:grid-cols-1 lg:grid-rows-subgrid"
          {...t.tiles.redaction}
        >
          <WireRedactionPreview locale={locale} />
        </VisualTile>
        <VisualTile
          className="lg:row-span-2 lg:grid lg:grid-cols-1 lg:grid-rows-subgrid"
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

      <div className="mt-4 flex flex-col gap-x-5 rounded-xl border bg-muted/30 px-4 pt-3 sm:flex-row sm:flex-wrap sm:items-center sm:pb-3 md:px-5">
        <Button
          className={cn('text-xs shadow-none', STRIP_BUTTON)}
          data-invoice-po-trigger="business-deliverables"
          size="sm"
          type="button"
          variant="outline"
          onClick={onInvoiceOpen}
        >
          <ReceiptTextIcon aria-hidden className="size-3.5" />
          {t.invoiceCta}
        </Button>
        <Link className={STRIP_LINK} href="/security">
          {t.securityLink}
          <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
        </Link>
        <Link
          className={cn(STRIP_LINK, 'sm:ml-auto')}
          href={hrefWithLocale('/docs/business', locale)}
        >
          {t.moduleLink}
          <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
        </Link>
      </div>
    </section>
  );
}
