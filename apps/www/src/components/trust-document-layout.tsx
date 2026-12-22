import {
  ArrowRightIcon,
  CheckIcon,
  InfoIcon,
  Link2Icon,
  ScaleIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { TrustDocumentRail } from '@/components/trust-document-chrome';
import {
  TRUST_SUBPROCESSOR_CONNECTORS_NOTE,
  TRUST_SUBPROCESSORS,
} from '@/lib/trust-subprocessors';
import { toLinkHref } from '@/lib/withLocale';

export type TrustSummaryItem = {
  text: string;
  tone?: 'check' | 'info';
};

export type TrustDocumentSection = {
  body: React.ReactNode;
  id: string;
  title: string;
};

export type TrustCrossLink = {
  href: string;
  label: string;
};

export function TrustSubprocessorsTable({
  includeNoSellNote = false,
}: {
  includeNoSellNote?: boolean;
}) {
  return (
    <div className="space-y-3">
      <div className="w-full overflow-x-auto rounded-xl border bg-card">
        <table className="w-full border-collapse text-left text-[13px] leading-5 max-sm:block">
          <thead className="border-b bg-muted/40 text-xs max-sm:sr-only">
            <tr>
              <th
                className="px-3.5 py-2.5 font-medium whitespace-nowrap text-foreground"
                scope="col"
              >
                Vendor
              </th>
              <th
                className="px-3.5 py-2.5 font-medium whitespace-nowrap text-foreground"
                scope="col"
              >
                Role / Scope
              </th>
              <th
                className="px-3.5 py-2.5 font-medium whitespace-nowrap text-foreground"
                scope="col"
              >
                Surface
              </th>
              <th
                className="px-3.5 py-2.5 font-medium whitespace-nowrap text-foreground"
                scope="col"
              >
                Transfer / Region
              </th>
            </tr>
          </thead>
          <tbody className="divide-y max-sm:block">
            {TRUST_SUBPROCESSORS.map((item) => (
              <tr
                key={item.vendor}
                className="align-top max-sm:grid max-sm:gap-2.5 max-sm:p-4 sm:*:px-3.5 sm:*:py-2.5 print:break-inside-avoid"
              >
                <th
                  className="font-medium text-foreground max-sm:text-sm sm:whitespace-nowrap"
                  scope="row"
                >
                  {item.vendor}
                </th>
                <td className="leading-relaxed text-foreground/90 sm:min-w-[13rem]">
                  <span className="mb-0.5 block font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase sm:hidden">
                    Role / Scope
                  </span>
                  {item.role}
                </td>
                <td className="leading-relaxed text-muted-foreground sm:min-w-[8.5rem]">
                  <span className="mb-0.5 block font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase sm:hidden">
                    Surface
                  </span>
                  {item.surface}
                </td>
                <td className="text-muted-foreground sm:whitespace-nowrap">
                  <span className="mb-0.5 block font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase sm:hidden">
                    Transfer / Region
                  </span>
                  {item.region}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        {TRUST_SUBPROCESSOR_CONNECTORS_NOTE}
        {includeNoSellNote
          ? ' We do not sell personal data or share it for cross-context behavioral advertising.'
          : ''}
      </p>
    </div>
  );
}

export function TrustDocumentLayout({
  actions,
  badgeIcon,
  badgeLabel,
  crossLinks,
  crossLinksLabel,
  lastUpdated,
  sections,
  summaryHeading,
  summaryHeadingId,
  summaryItems,
  title,
}: {
  actions?: React.ReactNode;
  badgeIcon: 'scale' | 'shield';
  badgeLabel: string;
  crossLinks: readonly TrustCrossLink[];
  crossLinksLabel: string;
  lastUpdated: string;
  sections: readonly TrustDocumentSection[];
  summaryHeading: string;
  summaryHeadingId: string;
  summaryItems: readonly TrustSummaryItem[];
  title: string;
}) {
  const BadgeIcon = badgeIcon === 'shield' ? ShieldCheckIcon : ScaleIcon;
  const railSections = sections.map(({ id, title: sectionTitle }) => ({
    id,
    title: sectionTitle,
  }));

  return (
    <div className="container-wrapper flex-1">
      <div className="mx-auto flex w-full max-w-[1080px] items-stretch">
        <article className="mx-auto w-full max-w-[780px] min-w-0 flex-1 px-4 py-10 sm:px-6 md:py-14 xl:pr-12 xl:pl-6 print:max-w-none print:px-0 print:py-0">
          <header>
            <div className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs font-medium text-muted-foreground uppercase">
              <BadgeIcon className="size-3.5 text-foreground" />
              <span>{badgeLabel}</span>
            </div>
            <h1 className="mt-4 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
              {title}
            </h1>
            <p className="mt-2.5 text-sm text-muted-foreground">
              Last updated: {lastUpdated}
            </p>
          </header>

          <section
            aria-labelledby={summaryHeadingId}
            className="mt-8 rounded-xl border bg-muted/30 p-5 md:p-6 print:break-inside-avoid print:bg-transparent"
            data-slot="legal-summary"
          >
            <h2
              className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
              id={summaryHeadingId}
            >
              {summaryHeading}
            </h2>
            <ul className="mt-3.5 grid grid-cols-1 gap-3 text-sm leading-relaxed sm:grid-cols-2">
              {summaryItems.map((item) => (
                <li key={item.text} className="flex items-start gap-2.5">
                  {item.tone === 'info' ? (
                    <InfoIcon
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    />
                  ) : (
                    <CheckIcon
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-foreground"
                    />
                  )}
                  <span className="text-pretty text-foreground/90">
                    {item.text}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {actions ? (
            <div className="mt-4 flex flex-wrap items-center gap-2 print:hidden">
              {actions}
            </div>
          ) : null}

          <nav
            aria-label="Section index"
            className="mt-6 rounded-xl border bg-card/50 p-4 xl:hidden print:hidden"
          >
            <p className="font-mono text-xs font-medium tracking-[0.06em] text-muted-foreground uppercase">
              On this page
            </p>
            <ol className="mt-2.5 grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
              {sections.map((section, index) => (
                <li key={section.id} className="min-w-0">
                  <a
                    className="flex items-baseline gap-2.5 py-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                    href={`#${section.id}`}
                  >
                    <span className="shrink-0 font-mono text-xs text-muted-foreground/75 tabular-nums">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="truncate">{section.title}</span>
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          <div className="mt-10 divide-y border-y">
            {sections.map((section, index) => (
              <section
                key={section.id}
                aria-labelledby={`${section.id}-heading`}
                className="scroll-mt-24 py-8 print:break-inside-avoid print:py-5"
                data-slot="legal-section"
                id={section.id}
              >
                <h2
                  className="group flex items-baseline gap-3 text-lg font-semibold tracking-tight text-balance text-foreground"
                  id={`${section.id}-heading`}
                >
                  <span className="shrink-0 font-mono text-xs font-medium text-muted-foreground tabular-nums">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <a
                    className="inline-flex items-center gap-1.5 text-foreground no-underline underline-offset-4 hover:underline"
                    href={`#${section.id}`}
                  >
                    <span>{section.title}</span>
                    <Link2Icon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground/40 transition-colors group-hover:text-foreground/70 print:hidden"
                    />
                  </a>
                </h2>
                <div className="mt-3.5 space-y-3.5 text-[15px] leading-7 text-pretty text-foreground/90 [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:decoration-foreground/30 [&_a]:underline-offset-4 hover:[&_a]:decoration-foreground [&_code]:rounded-sm [&_code]:border [&_code]:border-border/60 [&_code]:bg-muted/80 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.8125rem] [&_code]:[overflow-wrap:anywhere] [&_code]:text-foreground [&_li]:pl-1 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
                  {section.body}
                </div>
              </section>
            ))}
          </div>

          <nav
            aria-label={crossLinksLabel}
            className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border bg-muted/30 px-5 py-4 text-sm print:hidden"
            data-slot="legal-cross-links"
          >
            {crossLinks.map((link) => (
              <Link
                key={link.href}
                className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
                href={toLinkHref(link.href)}
              >
                {link.label}
                <ArrowRightIcon className="size-3.5" />
              </Link>
            ))}
          </nav>
        </article>

        <TrustDocumentRail sections={railSections} />
      </div>
    </div>
  );
}
