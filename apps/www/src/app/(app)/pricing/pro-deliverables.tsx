'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
} from 'lucide-react';
import Link from 'next/link';

import { TemplateScreenshot } from '@/app/(app)/_components/template-screenshot';
import { PRO_SKILLS } from '@/app/(app)/account/account-catalog';
import { LabelPill } from '@/components/label-pill';
import {
  type PricingAttributionSource,
  PRO_OUTCOME_BUCKETS,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { type PricingLocale, TierCta } from './pricing-cta';
import { COPY } from './pricing-deliverables-copy';
import { PackChips, QUIET_LINK, SectionHeader } from './pricing-delivery-steps';

export function ProDeliverables({
  from,
  locale,
}: {
  locale: PricingLocale;
  from?: PricingAttributionSource;
}) {
  const t = COPY[locale].pro;
  const docsHref = hrefWithLocale('/docs/pro/templates', locale);

  return (
    <section
      aria-labelledby="pro-deliverables-heading"
      className="mt-16 scroll-mt-20 md:mt-20"
      id="pro-deliverables"
    >
      <SectionHeader
        cta={
          <TierCta from={from} locale={locale} tierId="pro" variant="default" />
        }
        eyebrow={t.eyebrow}
        id="pro-deliverables-heading"
        label="Pro"
        subtitle={t.subtitle}
        title={t.title}
      />

      <ul className="mt-6 grid gap-4 md:grid-cols-3">
        {t.templates.map((template) => (
          <li
            key={template.id}
            className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card"
            data-pro-template={template.id}
          >
            <div className="relative aspect-[2/1] overflow-hidden border-b bg-muted md:aspect-[1200/760]">
              <TemplateScreenshot
                alt={template.name}
                app={template.id}
                className="size-full object-cover object-top"
                sizes="(min-width: 768px) 360px, 100vw"
              />
              {template.id === 'space' && (
                <div className="absolute right-3 bottom-3 w-[17%] overflow-hidden rounded-xl border-[3px] border-background bg-background shadow-lg ring-1 ring-border md:w-[20%]">
                  <TemplateScreenshot app="iphone" sizes="80px" />
                </div>
              )}
            </div>
            <div className="flex flex-1 flex-col p-4 md:p-5">
              <h3 className="text-sm font-semibold">{template.name}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {template.tagline}
              </p>
              <ul className="mt-3 hidden flex-col gap-1.5 text-[13px] md:flex">
                {[
                  ...template.bullets,
                  ...('preview' in template ? [template.preview] : []),
                ].map((bullet) => (
                  <li key={bullet} className="flex items-center gap-2">
                    <CheckIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    {bullet}
                    {'preview' in template && bullet === template.preview && (
                      <LabelPill label={t.earlyPreview} />
                    )}
                  </li>
                ))}
              </ul>
              <div className="mt-auto flex items-center gap-4 pt-4">
                <a
                  className={QUIET_LINK}
                  href={`https://${template.id}.platejs.org`}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t.tryLive}
                  <ArrowUpRightIcon aria-hidden className="size-3.5" />
                </a>
                <Link
                  className={cn(
                    QUIET_LINK,
                    'text-muted-foreground hover:text-foreground'
                  )}
                  href={docsHref}
                >
                  {t.docs}
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </Link>
              </div>
            </div>
          </li>
        ))}
      </ul>

      <div className="mt-4 overflow-hidden rounded-xl border bg-card">
        <ul className="grid md:grid-cols-3">
          {PRO_OUTCOME_BUCKETS.map((bucket) => {
            const packs = bucket.slices.map((name) => ({
              docHref: `/docs/pro/slices/${name}`,
              name,
            }));

            return (
              <li
                key={bucket.id}
                className="min-w-0 border-b p-4 md:border-r md:p-5 md:last:border-r-0"
                data-pro-outcome={bucket.id}
              >
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-sm font-semibold">
                    {bucket.title[locale]}
                  </h3>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {t.packs(bucket.slices.length)}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-pretty text-muted-foreground">
                  {bucket.description[locale]}
                </p>
                <PackChips
                  className="mt-3 hidden md:flex"
                  items={packs}
                  locale={locale}
                />
                <details className="group mt-2 md:hidden">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 py-1 text-xs font-medium text-foreground select-none [&::-webkit-details-marker]:hidden">
                    {t.showPacks}
                    <ChevronDownIcon
                      aria-hidden
                      className="size-3.5 text-muted-foreground transition-transform duration-200 group-open:rotate-180"
                    />
                  </summary>
                  <PackChips className="mt-2" items={packs} locale={locale} />
                </details>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-col gap-3 bg-muted/30 px-4 py-3 text-xs md:flex-row md:items-center md:justify-between md:px-5">
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            <span className="shrink-0 font-medium tabular-nums">
              {t.skills}
            </span>
            <PackChips items={PRO_SKILLS} locale={locale} />
          </div>
          <Link
            className={cn(QUIET_LINK, 'shrink-0 text-xs')}
            href={hrefWithLocale('/docs/pro', locale)}
          >
            {t.browseLink}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        </div>
      </div>

      <div className="mt-10" data-pro-demo-gallery>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
          <h3 className="text-base font-semibold tracking-tight">
            {t.demoGallery.heading}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t.demoGallery.subtitle}
          </p>
        </div>
        <ul className="mt-3 grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 lg:grid-cols-3">
          {t.demoGallery.items.map((item) => (
            <li
              key={item.pack}
              className="flex min-w-0 flex-col bg-card p-4 md:p-5"
            >
              <h4 className="text-sm font-semibold">{item.title}</h4>
              <p className="mt-1 text-xs leading-relaxed text-pretty text-muted-foreground">
                {item.description}
              </p>
              <div className="mt-auto flex items-center gap-3 pt-3">
                <Link
                  className={cn(QUIET_LINK, 'text-xs')}
                  href={hrefWithLocale(item.demoHref, locale)}
                >
                  {t.demoGallery.cta}
                  <ArrowRightIcon aria-hidden className="size-3" />
                </Link>
                <Link
                  className="min-w-0 truncate rounded-sm font-mono text-xs tracking-tight text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  href={hrefWithLocale(item.docHref, locale)}
                >
                  {item.pack}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div
        className="mt-4 overflow-hidden rounded-xl border bg-card"
        data-pro-prerequisites
      >
        <h3 className="border-b bg-muted/30 px-4 py-2.5 text-xs font-medium text-muted-foreground md:px-5">
          {t.prerequisites.heading}
        </h3>
        <ul className="grid gap-px bg-border sm:grid-cols-2 lg:grid-cols-4">
          {t.prerequisites.items.map((item) => (
            <li key={item.title} className="min-w-0 bg-card p-4 md:p-5">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                {item.title}
                {'preview' in item && item.preview && (
                  <LabelPill label={t.earlyPreview} />
                )}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-pretty text-muted-foreground">
                {item.body}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
