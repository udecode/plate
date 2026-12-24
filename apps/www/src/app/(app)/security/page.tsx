import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  FileCheck2Icon,
  FileSpreadsheetIcon,
  Link2Icon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import {
  TrustDocumentRail,
  TrustPrintButton,
} from '@/components/trust-document-chrome';
import type { TrustCrossLink } from '@/components/trust-document-layout';
import { Button } from '@/components/ui/button';
import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';
import { PLATE_SALES_EMAIL, PLATE_VERIFY_DEMO_PR_URL } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

import {
  INVOICE_HREF,
  INVOICE_LABEL,
  PAGE_DESCRIPTION,
  POSTURE,
} from './security-facts';
import { HAIRLINE_GRID, SECURITY_SECTIONS } from './security-sections';

const title = 'Security & Procurement Sheet';
const lastUpdated = 'December 24, 2026';
const ogImage = createOgImageUrl(title, PAGE_DESCRIPTION);

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/security`,
  },
  description: PAGE_DESCRIPTION,
  openGraph: {
    description: PAGE_DESCRIPTION,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/security`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description: PAGE_DESCRIPTION,
    images: [{ url: ogImage }],
    title,
  },
};

const RAIL_SECTIONS = SECURITY_SECTIONS.map(({ id, title: sectionTitle }) => ({
  id,
  title: sectionTitle,
}));

const CROSS_LINKS: readonly TrustCrossLink[] = [
  { href: INVOICE_HREF, label: INVOICE_LABEL },
  { href: '/docs/business', label: 'Business docs' },
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/docs/license', label: 'Commercial License' },
  { href: '/pricing', label: 'Pricing' },
];

// Dark-mode tokens would print near-white text on white paper.
const PRINT_TOKENS =
  'dark:print:[--background:white] dark:print:[--border:lightgray] dark:print:[--card:white] dark:print:[--foreground:black] dark:print:[--muted-foreground:dimgray] dark:print:[--muted:white]';

const sectionNumber = (index: number) => String(index + 1).padStart(2, '0');

function SecurityHero() {
  return (
    <header>
      <div className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs font-medium text-muted-foreground uppercase">
        <ShieldCheckIcon aria-hidden className="size-3.5 text-foreground" />
        <span>Zero-hosting vendor review</span>
      </div>
      <h1 className="mt-4 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
        {title}
      </h1>
      <p className="mt-2.5 text-sm text-balance text-muted-foreground sm:text-base">
        You run the editor, sync, database, and AI keys. We never host your
        documents.
      </p>

      <div className="mt-5 flex flex-col gap-2 sm:flex-row print:hidden">
        <Button asChild className="shadow-none" variant="default">
          <Link className="tabular-nums" href={toLinkHref(INVOICE_HREF)}>
            <FileSpreadsheetIcon aria-hidden />
            {INVOICE_LABEL}
          </Link>
        </Button>
        <Button asChild className="shadow-none" variant="outline">
          <a href={PLATE_VERIFY_DEMO_PR_URL} rel="noreferrer" target="_blank">
            Inspect Live Red PR #1
            <ArrowUpRightIcon aria-hidden />
          </a>
        </Button>
      </div>

      <dl
        className={cn(
          HAIRLINE_GRID,
          'mt-6 grid-cols-2 lg:grid-cols-4 print:grid-cols-4'
        )}
      >
        {POSTURE.map((item) => (
          <div key={item.label} className="min-w-0 bg-card p-3.5 sm:p-4">
            <dt className="font-mono text-xs font-medium text-muted-foreground uppercase">
              {item.label}
            </dt>
            <dd className="mt-1.5 text-sm font-semibold tracking-tight text-foreground tabular-nums">
              {item.fact}
            </dd>
            <dd className="mt-1 text-xs leading-relaxed text-pretty text-muted-foreground">
              {item.detail}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-2.5 flex flex-col gap-x-4 gap-y-1 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <p className="tabular-nums max-sm:order-last">
          Last updated: {lastUpdated}
        </p>
        {/* TrustPrintButton takes no className, so the row quiets its outline. */}
        <div className="-mx-2 flex items-center *:data-[slot=button]:border-transparent *:data-[slot=button]:bg-transparent *:data-[slot=button]:px-2 *:data-[slot=button]:text-xs *:data-[slot=button]:hover:bg-accent max-sm:justify-between dark:*:data-[slot=button]:border-transparent dark:*:data-[slot=button]:bg-transparent dark:*:data-[slot=button]:hover:bg-accent/50 print:hidden max-sm:[&_svg]:hidden">
          <Button asChild size="sm" variant="ghost">
            <a
              href={`mailto:${PLATE_SALES_EMAIL}?subject=Plate%20DPA%20Request`}
            >
              <FileCheck2Icon aria-hidden className="size-3.5" />
              Request DPA
            </a>
          </Button>
          <Button asChild size="sm" variant="ghost">
            <a
              href="/.well-known/security.txt"
              rel="noreferrer"
              target="_blank"
            >
              <ShieldAlertIcon aria-hidden className="size-3.5" />
              Report vulnerability
            </a>
          </Button>
          <TrustPrintButton />
        </div>
      </div>
    </header>
  );
}

function SectionIndex() {
  return (
    <nav
      aria-label="Section index"
      className="mt-6 rounded-xl border bg-card p-4 xl:hidden print:hidden"
    >
      <p className="font-mono text-xs font-medium tracking-[0.06em] text-muted-foreground uppercase">
        On this page
      </p>
      <ol className="mt-2 grid gap-x-6 sm:grid-cols-2">
        {RAIL_SECTIONS.map((section, index) => (
          <li key={section.id} className="min-w-0">
            <a
              className="flex items-baseline gap-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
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
    </nav>
  );
}

export default function SecurityPage() {
  return (
    <div
      className={cn(
        'container-wrapper flex-1 text-foreground print:px-0 print:[zoom:0.75]',
        PRINT_TOKENS
      )}
    >
      <div className="mx-auto flex w-full max-w-[1080px] items-stretch print:max-w-none">
        <article className="mx-auto w-full max-w-[780px] min-w-0 flex-1 px-4 pt-6 pb-10 sm:px-6 md:py-14 xl:pr-12 xl:pl-6 print:max-w-none print:px-0 print:py-0">
          <SecurityHero />
          <SectionIndex />

          <div className="mt-8 divide-y border-y md:mt-10 print:mt-4 print:border-b-0">
            {SECURITY_SECTIONS.map((section, index) => (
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
                <div className="mt-4 space-y-4 text-sm leading-6 text-pretty text-foreground/90">
                  {section.body}
                </div>
              </section>
            ))}
          </div>

          <nav
            aria-label="Related trust and procurement links"
            className="mt-8 grid gap-x-5 gap-y-2.5 rounded-xl border bg-card px-5 py-4 text-sm tabular-nums sm:grid-cols-[repeat(3,auto)] sm:justify-between print:hidden"
            data-slot="legal-cross-links"
          >
            {CROSS_LINKS.map((link) => (
              <Link
                key={link.href}
                className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
                href={toLinkHref(link.href)}
              >
                {link.label}
                <ArrowRightIcon aria-hidden className="size-3.5" />
              </Link>
            ))}
          </nav>
        </article>

        <TrustDocumentRail sections={RAIL_SECTIONS} />
      </div>
    </div>
  );
}
