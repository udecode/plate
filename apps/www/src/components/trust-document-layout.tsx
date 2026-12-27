import {
  ArrowRightIcon,
  ChevronDownIcon,
  Link2Icon,
  type LucideIcon,
  ScaleIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import {
  TrustDocumentRail,
  TrustPrintButton,
} from '@/components/trust-document-chrome';
import { Button } from '@/components/ui/button';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import {
  TRUST_SUBPROCESSOR_CONNECTORS_NOTE,
  TRUST_SUBPROCESSORS,
} from '@/lib/trust-subprocessors';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

export type TrustPostureItem = {
  detail: string;
  fact: string;
  label: string;
};

export type TrustQuickAction = {
  href: string;
  icon: LucideIcon;
  label: string;
  newTab?: boolean;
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

export type TrustNextStep = TrustCrossLink & {
  detail: string;
};

// Browsers drop backgrounds when printing, so the 1px gaps lose their color.
// Cell outlines draw the same hairlines on paper.
export const HAIRLINES =
  'grid gap-px bg-border print:*:outline print:*:outline-border';

export const HAIRLINE_GRID = cn(
  HAIRLINES,
  'overflow-hidden rounded-xl border print:break-inside-avoid'
);

// Dark mode would print near-white text, and a dark page when the browser prints
// backgrounds. The root paints the page margins, and next-themes sets its
// color-scheme inline, so both reset here.
const PRINT_COLORS =
  '@media print{:root.dark{color-scheme:light!important;--background:white;--border:lightgray;--card:white;--foreground:black;--muted-foreground:dimgray;--muted:white}}';

const PROSE =
  '[&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:decoration-foreground/30 [&_a]:underline-offset-4 hover:[&_a]:decoration-foreground [&_code]:rounded-sm [&_code]:border [&_code]:box-decoration-clone [&_code]:border-border/60 [&_code]:bg-muted/80 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.8em] [&_code]:[overflow-wrap:anywhere] [&_code]:text-foreground [&_li]:pl-1 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-4 [&_ul]:marker:text-muted-foreground';

const sectionNumber = (index: number) => String(index + 1).padStart(2, '0');

export function TrustClause({
  children,
  title,
}: {
  children: React.ReactNode;
  title: string;
}) {
  return (
    <div className="grid gap-x-6 gap-y-1 md:grid-cols-[11rem_minmax(0,1fr)] print:grid-cols-[11rem_minmax(0,1fr)]">
      <h3 className="font-semibold text-balance text-foreground print:break-after-avoid">
        {title}
      </h3>
      <div className="min-w-0 space-y-3">{children}</div>
    </div>
  );
}

export function TrustEmail() {
  return <a href={`mailto:${PLATE_SALES_EMAIL}`}>{PLATE_SALES_EMAIL}</a>;
}

const SUBPROCESSOR_COLUMNS = [
  'Vendor',
  'Role / Scope',
  'Surface',
  'Transfer / Region',
] as const;

function StackedLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="mb-0.5 block font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase sm:hidden">
      {children}
    </span>
  );
}

export function TrustSubprocessorsTable({
  includeNoSellNote = false,
}: {
  includeNoSellNote?: boolean;
}) {
  return (
    <>
      <div className="w-full overflow-x-auto rounded-xl border bg-card">
        <table className="w-full border-collapse text-left text-[13px] leading-5 max-sm:block">
          <thead className="border-b bg-muted/40 text-xs max-sm:sr-only">
            <tr>
              {SUBPROCESSOR_COLUMNS.map((column) => (
                <th
                  key={column}
                  className="px-4 py-2.5 font-medium whitespace-nowrap text-foreground"
                  scope="col"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y max-sm:block">
            {TRUST_SUBPROCESSORS.map((item) => (
              <tr
                key={item.vendor}
                className="align-top max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-4 max-sm:gap-y-2.5 max-sm:p-4 sm:*:px-4 sm:*:py-3 print:break-inside-avoid"
              >
                <th
                  className="font-medium text-foreground max-sm:col-span-2 max-sm:text-sm sm:whitespace-nowrap"
                  scope="row"
                >
                  {item.vendor}
                </th>
                <td className="text-pretty text-foreground/90 max-sm:col-span-2 sm:min-w-52">
                  {item.role}
                </td>
                <td className="text-foreground/75 sm:min-w-34">
                  <StackedLabel>Surface</StackedLabel>
                  {item.surface}
                </td>
                <td className="text-foreground/75">
                  <StackedLabel>Region</StackedLabel>
                  {item.region.replaceAll(' / ', '\u00A0/\u00A0')}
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
    </>
  );
}

function PostureGrid({ items }: { items: readonly TrustPostureItem[] }) {
  return (
    <dl
      className={cn(
        HAIRLINE_GRID,
        'mt-6 grid-cols-2 lg:grid-cols-4 print:grid-cols-4'
      )}
      data-slot="legal-summary"
    >
      {items.map((item) => (
        <div key={item.label} className="min-w-0 bg-card p-3.5 sm:p-4">
          <dt className="font-mono text-xs font-medium text-muted-foreground uppercase">
            {item.label}
          </dt>
          <dd className="mt-1 text-sm font-semibold tracking-tight text-foreground tabular-nums sm:mt-1.5">
            {item.fact}
          </dd>
          <dd className="mt-1 text-xs leading-[1.125rem] text-pretty text-foreground/75 sm:leading-5">
            {item.detail}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function UtilityStrip({
  lastUpdated,
  quickActions,
}: {
  lastUpdated: string;
  quickActions: readonly TrustQuickAction[];
}) {
  return (
    <div className="mt-2.5 flex flex-col gap-x-4 gap-y-1 text-xs text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
      <p className="tabular-nums max-sm:order-last max-sm:mt-1">
        Last updated: {lastUpdated}
      </p>
      <div
        className={cn(
          '-mx-2 flex flex-wrap items-center gap-x-1 max-sm:justify-between print:hidden',
          // Counting Print, three actions fit one phone row and four need a grid.
          quickActions.length > 2 && 'max-sm:grid max-sm:grid-cols-2'
        )}
      >
        {quickActions.map(({ href, icon: Icon, label, newTab }) => (
          <Button
            key={label}
            asChild
            className="justify-start px-2 text-xs has-[>svg]:px-2 max-sm:h-10 pointer-coarse:h-10"
            size="sm"
            variant="ghost"
          >
            <a
              href={href}
              rel={newTab ? 'noreferrer' : undefined}
              target={newTab ? '_blank' : undefined}
            >
              <Icon aria-hidden className="size-3.5" />
              {label}
            </a>
          </Button>
        ))}
        <TrustPrintButton />
      </div>
    </div>
  );
}

function SectionIndex({
  sections,
}: {
  sections: readonly TrustDocumentSection[];
}) {
  return (
    <nav aria-label="Section index" className="mt-5 xl:hidden print:hidden">
      <details className="group rounded-xl border bg-card">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
          <span>
            On this page
            <span className="font-normal text-muted-foreground tabular-nums">
              {' '}
              · {sections.length} sections
            </span>
          </span>
          <ChevronDownIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
          />
        </summary>
        <ol className="grid gap-x-6 border-t px-4 py-2 sm:grid-cols-2">
          {sections.map((section, index) => (
            <li key={section.id} className="min-w-0">
              <a
                className="flex items-baseline gap-2.5 py-1.5 text-sm text-foreground/75 transition-colors hover:text-foreground max-sm:py-2.5 pointer-coarse:py-2.5"
                href={`#${section.id}`}
              >
                <span className="shrink-0 font-mono text-xs tabular-nums">
                  {sectionNumber(index)}
                </span>
                <span className="min-w-0">{section.title}</span>
              </a>
            </li>
          ))}
        </ol>
      </details>
    </nav>
  );
}

function NextSteps({ items }: { items: readonly TrustNextStep[] }) {
  return (
    <nav aria-label="Next steps" className="mt-8 print:hidden">
      <ul className={cn(HAIRLINE_GRID, 'sm:grid-cols-3')}>
        {items.map((item) => (
          <li key={item.href} className="flex min-w-0 bg-card">
            <Link
              className="group flex min-w-0 flex-1 flex-col p-4 transition-colors outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
              href={toLinkHref(item.href)}
            >
              <span className="flex items-center justify-between gap-2 text-sm font-semibold">
                {item.label}
                <ArrowRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                />
              </span>
              <span className="mt-1 text-[13px] leading-5 text-pretty text-foreground/75 tabular-nums">
                {item.detail}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function TrustDocumentLayout({
  badgeIcon,
  badgeLabel,
  crossLinks,
  crossLinksLabel,
  lastUpdated,
  lead,
  nextSteps,
  posture,
  primaryActions,
  prose = false,
  quickActions,
  sections,
  title,
}: {
  badgeIcon: 'scale' | 'shield';
  badgeLabel: string;
  crossLinks: readonly TrustCrossLink[];
  crossLinksLabel: string;
  lastUpdated: string;
  lead: string;
  posture: readonly TrustPostureItem[];
  quickActions: readonly TrustQuickAction[];
  sections: readonly TrustDocumentSection[];
  title: string;
  nextSteps?: readonly TrustNextStep[];
  primaryActions?: React.ReactNode;
  prose?: boolean;
}) {
  const BadgeIcon = badgeIcon === 'shield' ? ShieldCheckIcon : ScaleIcon;

  return (
    <div className="container-wrapper flex-1 text-foreground print:[zoom:0.75] print:px-0">
      <style>{PRINT_COLORS}</style>
      <div className="mx-auto flex w-full max-w-[1080px] items-stretch print:max-w-none">
        <article className="mx-auto w-full max-w-[780px] min-w-0 flex-1 px-4 pt-6 pb-10 sm:px-6 md:py-14 xl:pr-12 xl:pl-6 print:max-w-none print:px-0 print:py-0">
          <header>
            <div className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs font-medium text-muted-foreground uppercase">
              <BadgeIcon aria-hidden className="size-3.5 text-foreground" />
              <span>{badgeLabel}</span>
            </div>
            <h1 className="mt-4 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
              {title}
            </h1>
            <p className="mt-2.5 text-sm text-balance text-muted-foreground sm:text-base">
              {lead}
            </p>
            {primaryActions ? (
              <div className="mt-5 flex flex-col gap-2 sm:flex-row print:hidden">
                {primaryActions}
              </div>
            ) : null}
            <PostureGrid items={posture} />
            <UtilityStrip
              lastUpdated={lastUpdated}
              quickActions={quickActions}
            />
          </header>

          <SectionIndex sections={sections} />

          <div className="mt-8 divide-y border-y md:mt-10 print:mt-4 print:border-b-0">
            {sections.map((section, index) => (
              <section
                key={section.id}
                aria-labelledby={`${section.id}-heading`}
                className="scroll-mt-24 py-8 print:py-4"
                data-slot="legal-section"
                id={section.id}
              >
                <h2
                  className="group flex items-baseline gap-3 text-lg font-semibold tracking-tight text-balance text-foreground print:break-after-avoid"
                  id={`${section.id}-heading`}
                >
                  <span className="shrink-0 font-mono text-xs font-medium text-muted-foreground tabular-nums">
                    {sectionNumber(index)}
                  </span>
                  <a
                    className="underline-offset-4 hover:underline"
                    href={`#${section.id}`}
                  >
                    {section.title}
                    <Link2Icon
                      aria-hidden
                      className="ml-1.5 inline size-3.5 text-muted-foreground/40 transition-colors group-hover:text-foreground/70 print:hidden"
                    />
                  </a>
                </h2>
                <div
                  className={cn(
                    'mt-4 space-y-4 text-sm leading-6 text-pretty text-foreground/90',
                    prose && PROSE
                  )}
                >
                  {section.body}
                </div>
              </section>
            ))}
          </div>

          {nextSteps ? <NextSteps items={nextSteps} /> : null}

          <nav
            aria-label={crossLinksLabel}
            className={cn(
              'grid gap-x-5 gap-y-1 rounded-xl border bg-card px-5 py-3 text-sm tabular-nums sm:justify-between print:hidden',
              nextSteps ? 'mt-4' : 'mt-8',
              crossLinks.length > 3
                ? 'sm:grid-cols-[repeat(4,auto)]'
                : 'sm:grid-cols-[repeat(3,auto)]'
            )}
            data-slot="legal-cross-links"
          >
            {crossLinks.map((link) => (
              <Link
                key={link.href}
                className="inline-flex items-center gap-1 py-1 font-medium text-foreground underline-offset-4 hover:underline max-sm:min-h-10 pointer-coarse:min-h-10"
                href={toLinkHref(link.href)}
              >
                {link.label}
                <ArrowRightIcon aria-hidden className="size-3.5" />
              </Link>
            ))}
          </nav>
        </article>

        <TrustDocumentRail
          sections={sections.map(({ id, title: sectionTitle }) => ({
            id,
            title: sectionTitle,
          }))}
        />
      </div>
    </div>
  );
}
