'use client';

import { ArrowRightIcon, ArrowUpRightIcon, CheckIcon } from 'lucide-react';
import Link from 'next/link';

import { TemplateScreenshot } from '@/app/(app)/_components/template-screenshot';
import { LabelPill } from '@/components/label-pill';
import { PRO_OUTCOME_BUCKETS } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { PricingLocale } from './pricing-cta';
import { COPY } from './pricing-deliverables-copy';
import {
  QUIET_LINK,
  SectionHeader,
  STRIP_BUTTON,
  STRIP_LINK,
} from './pricing-primitives';
import { ProDetailsDialog } from './pro-details-dialog';

const TEMPLATE_DOCS_ANCHOR = {
  agent: 'plate-agent',
  paper: 'paper',
  space: 'plate-space',
} as const;

const CARD_LINK = 'extend-touch-target pointer-coarse:after:-inset-y-3';

export function ProDeliverables({ locale }: { locale: PricingLocale }) {
  const t = COPY[locale].pro;

  return (
    <section
      aria-labelledby="pro-deliverables-heading"
      className="mt-16 scroll-mt-20 md:mt-20"
      id="pro-deliverables"
    >
      <SectionHeader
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
              <ul
                className={cn(
                  'mt-3 flex flex-col gap-1.5 text-[13px]',
                  !('preview' in template) && 'max-md:hidden'
                )}
              >
                {template.bullets.map((bullet) => (
                  <li
                    key={bullet}
                    className="flex items-center gap-2 max-md:hidden"
                  >
                    <CheckIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    {bullet}
                  </li>
                ))}
                {'preview' in template && (
                  <li className="flex items-center gap-2">
                    <CheckIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    {template.preview}
                    <LabelPill label={t.earlyPreview} />
                  </li>
                )}
              </ul>
              <div className="mt-auto flex items-center gap-4 pt-4">
                <a
                  className={cn(QUIET_LINK, CARD_LINK)}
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
                    CARD_LINK,
                    'text-muted-foreground hover:text-foreground'
                  )}
                  href={hrefWithLocale(
                    `/docs/pro/templates#${TEMPLATE_DOCS_ANCHOR[template.id]}`,
                    locale
                  )}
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
        <ul className="grid divide-y border-b md:grid-cols-3 md:divide-x md:divide-y-0">
          {PRO_OUTCOME_BUCKETS.map((bucket) => (
            <li
              key={bucket.id}
              className="min-w-0 p-4 md:p-5"
              data-pro-outcome={bucket.id}
            >
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-semibold">
                  {bucket.title[locale]}
                </h3>
                <span className="shrink-0 text-xs font-medium text-foreground/80 tabular-nums">
                  {t.packs(bucket.slices.length)}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-pretty text-muted-foreground">
                {bucket.description[locale]}
              </p>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-x-5 bg-muted/30 px-4 pt-3 sm:flex-row sm:flex-wrap sm:items-center sm:pb-3 md:px-5">
          <ProDetailsDialog className={STRIP_BUTTON} locale={locale} />
          <Link
            className={cn(STRIP_LINK, 'sm:ml-auto')}
            href={hrefWithLocale('/docs/pro', locale)}
          >
            {t.browseLink}
            <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
          </Link>
        </div>
      </div>
    </section>
  );
}
