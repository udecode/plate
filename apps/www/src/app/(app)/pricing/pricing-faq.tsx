'use client';

import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import {
  PLATE_SALES_EMAIL,
  type PricingAttributionSource,
  type PricingTierId,
} from '@/lib/pricing';
import { hrefWithLocale } from '@/lib/withLocale';

import { COPY } from './pricing-copy';
import { formatAnnualPrice, type PricingLocale, TierCta } from './pricing-cta';

const RENEWAL_FAQ_INDEX = 1;
const FOUNDING_FAQ_INDEX = 4;

export function PricingFaqSection({ locale }: { locale: PricingLocale }) {
  const t = COPY[locale];

  return (
    <section
      aria-labelledby="faq-heading"
      className="mt-16 grid gap-8 md:mt-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.15fr)] lg:gap-12"
    >
      <div>
        <h2 className="text-2xl font-semibold tracking-tight" id="faq-heading">
          {t.faqHeading}
        </h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {t.faqPrompt}{' '}
          <a
            className="font-medium text-foreground underline underline-offset-4"
            href={`mailto:${PLATE_SALES_EMAIL}`}
          >
            {PLATE_SALES_EMAIL}
          </a>
        </p>
        <nav
          aria-label="Trust and legal documentation"
          className="mt-4 grid grid-cols-[auto_auto] justify-start gap-x-6 text-xs"
        >
          {t.trustLinks.map((link) => (
            <Link
              key={link.href}
              className="inline-flex min-h-9 items-center gap-1 rounded-sm font-medium text-muted-foreground underline-offset-4 transition-colors outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-7"
              href={hrefWithLocale(link.href, locale)}
            >
              {link.label}
              <ArrowRightIcon aria-hidden className="size-3" />
            </Link>
          ))}
        </nav>
      </div>
      <Accordion
        className="rounded-xl border bg-card px-5"
        collapsible
        type="single"
      >
        {t.faq.map((item, index) => (
          <AccordionItem key={item.question} value={item.question}>
            <AccordionTrigger className="text-[15px] hover:no-underline">
              {item.question}
            </AccordionTrigger>
            <AccordionContent className="leading-relaxed text-muted-foreground">
              {item.answer}
              {index === RENEWAL_FAQ_INDEX && (
                <Link
                  className="mt-2 flex w-fit items-center gap-1 font-medium text-foreground underline underline-offset-4"
                  href={hrefWithLocale('/terms', locale)}
                >
                  {t.renewalTermsAction}
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </Link>
              )}
              {index === FOUNDING_FAQ_INDEX && (
                <Link
                  className="mt-2 flex w-fit items-center gap-1 font-medium text-foreground underline underline-offset-4"
                  href={hrefWithLocale('/account', locale)}
                >
                  {t.foundingAction}
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </Link>
              )}
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  );
}

export function PricingClosingCta({
  from,
  locale,
  tierId = 'pro',
}: {
  locale: PricingLocale;
  from?: PricingAttributionSource;
  tierId?: PricingTierId;
}) {
  const t = COPY[locale].closing;
  const businessSelected = tierId === 'business';

  // The nested `dark` scope keeps this slab dark in both themes, so every
  // button variant resolves its own on-dark tokens.
  return (
    <section
      aria-labelledby="closing-heading"
      className="dark mt-16 flex flex-col gap-6 rounded-xl border border-input bg-card p-6 text-card-foreground md:mt-20 md:p-10 lg:flex-row lg:items-center lg:justify-between"
    >
      <div className="max-w-md">
        <h2
          className="text-2xl font-semibold tracking-tight text-balance"
          id="closing-heading"
        >
          {t.title}
        </h2>
        <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
          {t.subtitle}
        </p>
      </div>
      <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:flex-wrap lg:flex-nowrap">
        <TierCta
          className="max-sm:h-10"
          from={from}
          locale={locale}
          suffix={` ${formatAnnualPrice('pro', locale)}`}
          tierId="pro"
          variant={businessSelected ? 'outline' : 'default'}
        />
        <TierCta
          className="max-sm:h-10"
          from={from}
          locale={locale}
          suffix={` ${formatAnnualPrice('business', locale)}`}
          tierId="business"
          variant={businessSelected ? 'default' : 'outline'}
        />
        <TierCta
          className="text-foreground/80 hover:text-foreground max-sm:h-10"
          from={from}
          locale={locale}
          tierId="enterprise"
          variant="ghost"
        />
      </div>
    </section>
  );
}
