'use client';

import { ArrowRightIcon, LayersIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import {
  PRO_SKILLS,
  PRO_SLICES,
  type ProSliceName,
} from '@/app/(app)/account/account-catalog';
import {
  PRO_SKILL_COPY_CN,
  PRO_SLICE_COPY_CN,
} from '@/app/(app)/account/account-catalog-cn';
import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useOverlayOpen } from '@/hooks/use-overlay-open';
import { PRO_OUTCOME_BUCKETS } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { PricingLocale } from './pricing-cta';
import { COPY } from './pricing-deliverables-copy';
import { QUIET_LINK } from './pricing-primitives';

const SLICE_TITLES = Object.fromEntries(
  PRO_SLICES.map((slice) => [slice.name, slice.title])
) as Record<ProSliceName, string>;

const LIST_ROW =
  'grid gap-x-4 px-4 py-2 sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-baseline';

function DetailGroup({
  children,
  meta,
  title,
}: {
  children: React.ReactNode;
  title: string;
  meta?: string;
}) {
  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold">{title}</h3>
        {meta && (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {meta}
          </span>
        )}
      </div>
      <div className="mt-2 overflow-hidden rounded-lg border bg-card">
        {children}
      </div>
    </section>
  );
}

function PacksPanel({ locale }: { locale: PricingLocale }) {
  const t = COPY[locale].pro;

  return (
    <>
      {PRO_OUTCOME_BUCKETS.map((bucket) => (
        <DetailGroup
          key={bucket.id}
          meta={t.packs(bucket.slices.length)}
          title={bucket.title[locale]}
        >
          <ul className="divide-y">
            {bucket.slices.map((name) => (
              <li key={name}>
                <Link
                  className={cn(
                    LIST_ROW,
                    'transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset'
                  )}
                  href={hrefWithLocale(`/docs/pro/slices/${name}`, locale)}
                  prefetch={false}
                >
                  <span className="font-mono text-xs">{name}</span>
                  <span className="text-[13px] text-muted-foreground">
                    {locale === 'cn'
                      ? PRO_SLICE_COPY_CN[name].title
                      : SLICE_TITLES[name]}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </DetailGroup>
      ))}
      <DetailGroup title={t.skills}>
        <ul className="divide-y">
          {PRO_SKILLS.map((skill) => (
            <li key={skill.name} className={LIST_ROW}>
              <span className="font-mono text-xs">{skill.name}</span>
              <span className="text-[13px] leading-relaxed text-pretty text-muted-foreground">
                {locale === 'cn'
                  ? PRO_SKILL_COPY_CN[skill.name].description
                  : skill.description}
              </span>
            </li>
          ))}
        </ul>
      </DetailGroup>
    </>
  );
}

function DemosPanel({ locale }: { locale: PricingLocale }) {
  const t = COPY[locale].pro.demoGallery;

  return (
    <section data-pro-demo-gallery>
      <p className="text-[13px] text-pretty text-muted-foreground">
        {t.subtitle}
      </p>
      <ul className="mt-3 grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2">
        {t.items.map((item) => (
          <li key={item.pack} className="flex min-w-0 flex-col bg-card p-4">
            <h3 className="text-sm font-semibold">{item.title}</h3>
            <p className="mt-1 text-[13px] leading-relaxed text-pretty text-muted-foreground">
              {item.description}
            </p>
            <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 pt-3">
              <Link
                className={cn(
                  QUIET_LINK,
                  'extend-touch-target text-xs pointer-coarse:after:-inset-y-3.5'
                )}
                href={hrefWithLocale(item.demoHref, locale)}
              >
                {t.cta}
                <ArrowRightIcon aria-hidden className="size-3" />
              </Link>
              <Link
                className="extend-touch-target min-w-0 rounded-sm font-mono text-xs tracking-tight text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:after:-inset-y-3.5"
                href={hrefWithLocale(item.docHref, locale)}
              >
                <span className="block truncate">{item.pack}</span>
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function StackPanel({ locale }: { locale: PricingLocale }) {
  const { delivery, pro } = COPY[locale];

  return (
    <>
      <section data-pro-prerequisites>
        <h3 className="text-sm font-semibold">{pro.prerequisites.heading}</h3>
        <ul className="mt-2 grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2">
          {pro.prerequisites.items.map((item) => (
            <li key={item.title} className="min-w-0 bg-card p-4">
              <h4 className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                {item.title}
                {'preview' in item && item.preview && (
                  <LabelPill label={pro.earlyPreview} />
                )}
              </h4>
              <p className="mt-1 text-[13px] leading-relaxed text-pretty text-muted-foreground">
                {item.body}
              </p>
            </li>
          ))}
        </ul>
      </section>
      <DetailGroup title={delivery.heading}>
        <ol className="divide-y">
          {delivery.steps.map((step, index) => (
            <li key={step.title} className="flex min-w-0 gap-3 p-4">
              <span className="font-mono text-xs leading-5 text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              <div className="min-w-0">
                <h4 className="text-[13px] leading-5 font-medium">
                  {step.title}
                </h4>
                <p className="mt-0.5 text-[13px] leading-relaxed text-pretty text-muted-foreground">
                  {step.body}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {step.chip.split(' · ').map((part) => (
                    <code
                      key={part}
                      className="block w-fit max-w-full rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-[11px] leading-4"
                    >
                      {part.split(' ').map((token, tokenIndex) => (
                        <React.Fragment key={`${part}-${tokenIndex}`}>
                          {tokenIndex > 0 ? ' ' : null}
                          <span className="whitespace-nowrap">{token}</span>
                        </React.Fragment>
                      ))}
                    </code>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </DetailGroup>
    </>
  );
}

const PANELS = {
  demos: DemosPanel,
  packs: PacksPanel,
  stack: StackPanel,
} as const;

const PANEL_IDS = ['packs', 'demos', 'stack'] as const;

export function ProDetailsDialog({
  className,
  locale,
}: {
  locale: PricingLocale;
  className?: string;
}) {
  const t = COPY[locale].pro.details;
  const [open, setOpen] = useOverlayOpen();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          className={cn('text-xs shadow-none', className)}
          data-slot="pro-details-trigger"
          size="sm"
          type="button"
          variant="outline"
        >
          <LayersIcon aria-hidden className="size-3.5" />
          {t.trigger}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex h-[42rem] max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <Tabs className="min-h-0 flex-1 gap-0" defaultValue="packs">
          <div className="border-b px-4 pt-5 pb-4 sm:px-6">
            <DialogTitle className="pr-8 text-base tracking-tight">
              {t.title}
            </DialogTitle>
            <DialogDescription className="mt-1.5 text-[13px] text-pretty">
              {t.description}
            </DialogDescription>
            <TabsList className="mt-4 w-full max-sm:group-data-[orientation=horizontal]/tabs:h-11 sm:w-fit">
              {PANEL_IDS.map((id) => (
                <TabsTrigger
                  key={id}
                  className="text-xs sm:px-3 sm:text-[13px]"
                  value={id}
                >
                  {t.tabs[id]}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {PANEL_IDS.map((id) => {
            const Panel = PANELS[id];

            return (
              <TabsContent
                key={id}
                className="min-h-0 space-y-6 overflow-y-auto overscroll-contain px-4 py-5 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-6"
                value={id}
              >
                <Panel locale={locale} />
              </TabsContent>
            );
          })}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
