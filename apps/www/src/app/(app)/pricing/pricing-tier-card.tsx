'use client';

import {
  ArrowDownIcon,
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  ReceiptTextIcon,
} from 'lucide-react';
import Link from 'next/link';

import { LabelPill } from '@/components/label-pill';
import { Badge } from '@/components/ui/badge';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  type PricingAttributionSource,
  type PricingTier,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { formatPrice } from './pricing-controls';
import { COPY, getTierCopy } from './pricing-copy';
import { type PricingLocale, TierCta } from './pricing-cta';

const FOOTER_LINK =
  'inline-flex cursor-pointer items-center gap-1 rounded-sm text-xs font-medium whitespace-nowrap text-muted-foreground max-md:-my-3 max-md:min-h-10 underline-offset-4 transition-colors outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

function TierCardFooter({
  locale,
  onInvoiceOpen,
  tier,
}: {
  locale: PricingLocale;
  tier: PricingTier;
  onInvoiceOpen: () => void;
}) {
  const t = COPY[locale];
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  if (tier.id === 'pro' || tier.id === 'business') {
    return (
      <>
        <Link
          className={FOOTER_LINK}
          data-tier-docs-link={tier.id}
          href={hrefWithLocale(`/docs/${tier.id}`, locale)}
        >
          {t.docs[tier.id]}
          <ArrowRightIcon aria-hidden className="size-3" />
        </Link>
        {tier.id === 'business' ? (
          <button
            className={FOOTER_LINK}
            data-invoice-po-trigger="tier-card"
            type="button"
            onClick={onInvoiceOpen}
          >
            <ReceiptTextIcon aria-hidden className="size-3" />
            {t.invoice}
          </button>
        ) : (
          <a
            className={FOOTER_LINK}
            data-deliverables-link={tier.id}
            href="#pro-deliverables"
          >
            {t.deliverables}
            <ArrowDownIcon aria-hidden className="size-3" />
          </a>
        )}
      </>
    );
  }

  if (tier.id === 'enterprise') {
    return (
      <button
        className={FOOTER_LINK}
        type="button"
        onClick={() => copyToClipboard(ENTERPRISE_AGENT_INTAKE_PROMPT)}
      >
        {isCopied ? (
          <CheckIcon aria-hidden className="size-3" />
        ) : (
          <CopyIcon aria-hidden className="size-3" />
        )}
        {isCopied ? t.copyIntakeCopied : t.copyIntake}
      </button>
    );
  }

  return (
    <Link className={FOOTER_LINK} href={hrefWithLocale('/create', locale)}>
      {t.openBuilder}
      <ArrowRightIcon aria-hidden className="size-3" />
    </Link>
  );
}

export function TierCard({
  from,
  locale,
  onInvoiceOpen,
  selected,
  tier,
}: {
  locale: PricingLocale;
  selected: boolean;
  tier: PricingTier;
  onInvoiceOpen: () => void;
  from?: PricingAttributionSource;
}) {
  const t = COPY[locale];
  const copy = getTierCopy(tier, locale);
  const price = formatPrice(tier, t, locale);
  const highlights = copy.cardPreviewHighlight
    ? [...copy.cardHighlights, copy.cardPreviewHighlight]
    : copy.cardHighlights;

  return (
    <div
      className={cn(
        'relative row-span-6 min-w-0 scroll-mt-32 grid-cols-[minmax(0,1fr)] grid-rows-subgrid gap-0 bg-card p-5 md:grid md:scroll-mt-24',
        selected ? 'grid' : 'hidden',
        selected &&
          'bg-linear-to-b from-muted/50 to-muted/50 md:before:absolute md:before:inset-x-0 md:before:top-0 md:before:h-0.5 md:before:bg-foreground dark:from-muted/35 dark:to-muted/35'
      )}
      data-pricing-tier={tier.id}
      data-selected={selected || undefined}
      id={tier.id}
    >
      <div className="flex h-6 items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">{tier.name}</h2>
        {copy.badge && (
          <Badge
            className={cn(!selected && 'text-muted-foreground')}
            variant={selected ? 'default' : 'outline'}
          >
            {copy.badge}
          </Badge>
        )}
      </div>
      <p className="mt-2 text-sm leading-5 text-pretty text-muted-foreground">
        {copy.cardDescription}
      </p>
      <div className="mt-4 tabular-nums md:mt-5">
        <p className="flex items-baseline gap-1">
          <span className="text-3xl font-semibold tracking-tight">
            {price.primary}
          </span>
          <span className="text-sm text-muted-foreground">{price.unit}</span>
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{price.note}</p>
      </div>
      <div className="mt-4 md:mt-5">
        <TierCta
          className="w-full max-md:h-10"
          from={from}
          locale={locale}
          tierId={tier.id}
          variant={selected ? 'default' : 'outline'}
        />
      </div>
      <div className="mt-5 border-t pt-4 md:mt-6">
        <p className="text-xs font-medium text-muted-foreground">
          {copy.cardHighlightsIntro}
        </p>
        <ul className="mt-3 flex flex-col gap-2 text-[13px] tabular-nums">
          {highlights.map((highlight) => (
            <li key={highlight} className="flex items-center gap-2 leading-5">
              <CheckIcon
                aria-hidden
                className={cn(
                  'size-3.5 shrink-0',
                  selected ? 'text-foreground' : 'text-muted-foreground'
                )}
              />
              <span className="inline-flex min-w-0 items-center gap-1.5 min-[75rem]:whitespace-nowrap">
                {highlight}
                {highlight === copy.cardPreviewHighlight && (
                  <LabelPill label={t.earlyPreview} />
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 border-t pt-3.5 max-md:-mb-1 md:mt-5">
        <TierCardFooter
          locale={locale}
          tier={tier}
          onInvoiceOpen={onInvoiceOpen}
        />
      </div>
    </div>
  );
}
