'use client';

import {
  ArrowRightIcon,
  BotIcon,
  ChevronDownIcon,
  FileCodeIcon,
  FileTextIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import {
  PLATE_RELEASE_LABEL,
  PlateReleaseLink,
} from '@/components/plate-release-link';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useOverlayOpen } from '@/hooks/use-overlay-open';
import {
  BUY_VS_BUILD_AGENT_PROMPT,
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  PLATE_V54_RELEASE_NOTICE,
  PRO_MANAGER_BRIEF,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { CopyPromptButton } from './pricing-controls';
import { COPY } from './pricing-copy';
import type { PricingLocale } from './pricing-cta';
import { QUIET_LINK } from './pricing-primitives';

const STRIP_ACTION =
  'inline-flex min-h-10 cursor-pointer items-center md:min-h-8 gap-1 rounded-sm font-medium whitespace-nowrap text-foreground/80 underline-offset-4 transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:text-foreground';

const SHARE_ROW =
  'inline-grid h-9 w-full justify-start gap-2 px-2 text-[13px] font-medium shadow-none has-[>svg]:px-2';

function StripPopover({
  children,
  className,
  description,
  label,
  slot,
}: {
  children: React.ReactNode;
  className: string;
  description: string;
  label: string;
  slot: string;
}) {
  const titleId = React.useId();
  const [open, setOpen] = useOverlayOpen();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(STRIP_ACTION, 'group')}
        data-slot={`${slot}-trigger`}
      >
        {label}
        <ChevronDownIcon
          aria-hidden
          className="size-3 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
        />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-labelledby={titleId}
        className={cn(
          'flex max-h-[min(36rem,var(--radix-popover-content-available-height))] max-w-[calc(100vw-2rem)] flex-col overflow-hidden p-0',
          className
        )}
        collisionPadding={16}
        data-slot={`${slot}-content`}
      >
        <PopoverHeader className="shrink-0 gap-0.5 border-b px-4 py-3">
          <PopoverTitle id={titleId}>{label}</PopoverTitle>
          <PopoverDescription className="text-xs text-pretty">
            {description}
          </PopoverDescription>
        </PopoverHeader>
        {children}
      </PopoverContent>
    </Popover>
  );
}

export function PricingTermsStrip({
  locale,
  trustClassName,
}: {
  locale: PricingLocale;
  trustClassName?: string;
}) {
  const t = COPY[locale];

  return (
    <div
      className="mt-3 flex flex-col items-center gap-x-6 text-xs md:flex-row md:justify-between"
      data-slot="pricing-terms-strip"
    >
      <p
        className={cn(
          'text-center text-balance text-muted-foreground max-sm:tracking-tight',
          trustClassName
        )}
      >
        <span className="sm:hidden">
          <span className="block">{t.trustLineMobile}</span>
          <span>
            {t.trustLineMobileSecond}
            {PLATE_RELEASE_LABEL && (
              <>
                {' · '}
                {t.buildsOn}
                {PLATE_RELEASE_LABEL}
              </>
            )}
          </span>
        </span>
        <span className="hidden sm:inline">
          <span className="hidden font-medium text-foreground/80 md:inline">
            {t.trustLinePrefix}
          </span>
          {t.trustLine}
          {PLATE_RELEASE_LABEL && (
            <>
              {' · '}
              <span className="whitespace-nowrap">
                {t.buildsOn}
                {PLATE_RELEASE_LABEL}
              </span>
            </>
          )}
        </span>
      </p>

      <div
        className="flex flex-wrap items-center justify-center gap-x-6 md:gap-x-5"
        data-agent-prompt-cta
      >
        <StripPopover
          className="w-96"
          description={t.guarantee.description}
          label={t.guarantee.label}
          slot="pricing-guarantee"
        >
          <dl className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-3 text-xs">
            {t.guarantee.items.map((item) => (
              <div key={item.title}>
                <dt className="font-medium">{item.title}</dt>
                <dd className="mt-0.5 leading-relaxed text-pretty text-muted-foreground">
                  {item.body}
                </dd>
              </div>
            ))}
            <div data-slot="pricing-release-notice">
              <dt className="font-medium">{PLATE_RELEASE_LABEL}</dt>
              <dd className="mt-0.5 leading-relaxed text-pretty text-muted-foreground">
                {PLATE_V54_RELEASE_NOTICE[locale]}{' '}
                <PlateReleaseLink
                  className="py-1 font-medium text-foreground"
                  locale={locale}
                >
                  {t.guarantee.releaseNotes}
                </PlateReleaseLink>
              </dd>
            </div>
          </dl>
          <div className="flex shrink-0 flex-wrap gap-x-4 border-t bg-muted/30 px-4 py-2">
            {t.guarantee.links.map((link) => (
              <Link
                key={link.href}
                className={cn(QUIET_LINK, 'min-h-7 text-xs')}
                href={hrefWithLocale(link.href, locale)}
              >
                {link.label}
                <ArrowRightIcon aria-hidden className="size-3" />
              </Link>
            ))}
          </div>
        </StripPopover>

        <StripPopover
          className="w-72"
          description={t.share.description}
          label={t.share.label}
          slot="pricing-share"
        >
          <div className="flex flex-col p-2">
            <CopyPromptButton
              className={SHARE_ROW}
              copiedLabel={t.copyManagerBriefCopied}
              data-copy-manager-brief-button
              icon={FileTextIcon}
              label={t.copyManagerBrief}
              text={PRO_MANAGER_BRIEF[locale]}
              variant="ghost"
            />
            <CopyPromptButton
              className={SHARE_ROW}
              copiedLabel={t.askAiCopied}
              data-copy-prompt-button
              icon={BotIcon}
              label={t.askAi}
              text={BUY_VS_BUILD_AGENT_PROMPT}
              variant="ghost"
            />
            <Link
              className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:hover:bg-accent/50"
              href="/pricing.md"
              prefetch={false}
            >
              <FileCodeIcon aria-hidden className="size-3.5" />
              {t.share.markdown}
            </Link>
          </div>
        </StripPopover>
      </div>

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
  );
}
