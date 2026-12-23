'use client';

import { BotIcon, FileTextIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import {
  BUY_VS_BUILD_AGENT_PROMPT,
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  getSoloInquiryHref,
  PLATE_V54_BETA_NOTICE,
  PRICING_TIERS,
  type PricingAttributionSource,
  type PricingTierId,
  PRO_MANAGER_BRIEF,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { BusinessDeliverables } from './business-deliverables';
import { ComparePlans } from './pricing-compare';
import {
  CheckoutBanner,
  CopyPromptButton,
  PricingAttributionSync,
  TierSwitcher,
} from './pricing-controls';
import { COPY } from './pricing-copy';
import type { PricingLocale } from './pricing-cta';
import { DeliverySteps } from './pricing-delivery-steps';
import { PricingClosingCta, PricingFaqSection } from './pricing-faq';
import { TierCard } from './pricing-tier-card';
import { ProDeliverables } from './pro-deliverables';

export function PricingPageClient({
  locale = 'en',
}: {
  locale?: PricingLocale;
}) {
  const t = COPY[locale];
  const [tierId, setTierId] = React.useState<PricingTierId>('pro');
  const [from, setFrom] = React.useState<PricingAttributionSource | undefined>(
    undefined
  );
  const mobilePaidTermsClass =
    tierId === 'pro' || tierId === 'business' ? undefined : 'hidden md:block';

  return (
    <div className="container-wrapper flex-1">
      <div className="container mx-auto max-w-6xl px-4 pt-4 pb-16 md:px-6 md:pt-8">
        <React.Suspense fallback={null}>
          <PricingAttributionSync onChange={setFrom} onTierChange={setTierId} />
          <CheckoutBanner locale={locale} />
        </React.Suspense>

        <section className="mx-auto max-w-2xl text-center">
          <h1 className="text-3xl leading-[1.08] font-semibold tracking-tight text-balance sm:text-4xl lg:text-[44px]">
            {t.hero.title}
          </h1>
          <p className="mx-auto mt-2.5 max-w-xl text-sm text-balance text-muted-foreground sm:text-base">
            {t.hero.subtitle}
          </p>
        </section>

        <TierSwitcher
          className="mt-5"
          label={t.switcher}
          value={tierId}
          onChange={setTierId}
        />

        <section
          aria-label={t.tiersLabel}
          className="mt-3 grid gap-px overflow-hidden rounded-xl border bg-border md:mt-8 md:grid-cols-2 min-[75rem]:grid-cols-4"
        >
          {PRICING_TIERS.map((tier) => (
            <TierCard
              key={tier.id}
              from={from}
              locale={locale}
              selected={tier.id === tierId}
              tier={tier}
            />
          ))}
        </section>

        <ul
          className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-center text-xs text-muted-foreground"
          data-slot="pricing-terms-strip"
        >
          <li
            className={cn(
              'font-medium whitespace-nowrap text-foreground/80',
              mobilePaidTermsClass
            )}
          >
            {t.termsPrefix}
          </li>
          {t.terms.map((term) => (
            <li
              key={term}
              className={cn('whitespace-nowrap', mobilePaidTermsClass)}
            >
              {term}
            </li>
          ))}
          <li className="whitespace-nowrap">
            {mobilePaidTermsClass && (
              <span className="md:hidden">{t.betaPrefix}</span>
            )}
            <Link
              className="font-mono text-foreground/85 underline underline-offset-4 transition-colors hover:text-foreground"
              href={hrefWithLocale('/docs/releases', locale)}
              prefetch={false}
              title={PLATE_V54_BETA_NOTICE[locale]}
            >
              platejs@54 beta
            </Link>
          </li>
        </ul>

        <p className="mt-2.5 text-center text-xs text-muted-foreground">
          {t.soloSensor.prompt}{' '}
          <a
            className="font-medium text-foreground/85 underline underline-offset-4 transition-colors hover:text-foreground"
            data-solo-inquiry-link=""
            href={getSoloInquiryHref(from)}
          >
            {t.soloSensor.cta}
          </a>
        </p>

        <div
          className="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs sm:gap-3"
          data-agent-prompt-cta
        >
          <CopyPromptButton
            copiedLabel={t.askAiCopied}
            data-copy-prompt-button
            icon={BotIcon}
            label={t.askAi}
            text={BUY_VS_BUILD_AGENT_PROMPT}
          />
          <CopyPromptButton
            copiedLabel={t.copyManagerBriefCopied}
            data-copy-manager-brief-button
            icon={FileTextIcon}
            label={t.copyManagerBrief}
            text={PRO_MANAGER_BRIEF[locale]}
          />
          <span aria-hidden className="hidden h-4 w-px bg-border sm:inline" />
          <Link
            className="font-mono font-medium text-foreground/85 underline underline-offset-4 transition-colors hover:text-foreground"
            href="/pricing.md"
            prefetch={false}
          >
            /pricing.md
          </Link>
          <div className="sr-only" data-agent-prompt="buy-vs-build">
            {BUY_VS_BUILD_AGENT_PROMPT}
          </div>
          <div className="sr-only" data-manager-brief={locale}>
            {PRO_MANAGER_BRIEF[locale]}
          </div>
          <div className="sr-only" data-agent-prompt="enterprise-intake">
            {ENTERPRISE_AGENT_INTAKE_PROMPT}
          </div>
        </div>

        <DeliverySteps locale={locale} />

        <ComparePlans
          from={from}
          locale={locale}
          tierId={tierId}
          onTierChange={setTierId}
        />

        <ProDeliverables locale={locale} />

        <BusinessDeliverables locale={locale} />

        <PricingFaqSection locale={locale} />

        <PricingClosingCta from={from} locale={locale} />
      </div>
    </div>
  );
}
