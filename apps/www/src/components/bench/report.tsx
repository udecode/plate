import {
  ArrowRightIcon,
  DownloadIcon,
  FileTextIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { siteConfig } from '@/config/site';
import { getBenchmark } from '@/lib/bench/loader';
import { methodFields, warning } from '@/lib/bench/results';
import { createOgImageUrl } from '@/lib/og-signature';
import { cn } from '@/lib/utils';

const sections = { bench: 'Benchmarks', compare: 'Compare editors' };
type Section = keyof typeof sections;

export function reportMetadata(
  section: Section,
  title: string,
  description: string,
  id?: string
): Metadata {
  const url = `${siteConfig.url}/${section}`;
  const canonical = id ? `${url}/${id}` : url;
  const ogImage = createOgImageUrl(title, description);
  return {
    title,
    description,
    alternates: {
      canonical,
      ...(!id && { types: { 'text/markdown': `${url}.md` } }),
    },
    openGraph: {
      description,
      images: [{ url: ogImage }],
      title,
      url: canonical,
    },
    robots: warning(getBenchmark()) ? { index: false } : undefined,
    twitter: {
      card: 'summary_large_image',
      description,
      images: [{ url: ogImage }],
      title,
    },
  };
}

export function ReportPage({
  secondaryAction,
  section,
  title,
  heading,
  description,
  children,
}: {
  secondaryAction?: ReactElement;
  section: Section;
  title: string;
  heading?: ReactNode;
  description: string;
  children: ReactNode;
}) {
  const message = warning(getBenchmark());
  return (
    <div className="mx-auto w-full max-w-6xl min-w-0 px-4 pb-20 sm:px-8">
      <nav
        aria-label="Editor reports"
        className="flex items-center gap-5 border-b text-sm font-medium sm:gap-7"
      >
        {(['bench', 'compare'] as const).map((id) => (
          <Link
            key={id}
            className={cn(
              '-mb-px border-b-2 py-4',
              section === id
                ? 'border-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
            href={`/${id}`}
            aria-current={section === id ? 'location' : undefined}
          >
            {sections[id]}
          </Link>
        ))}
        <a
          className="ml-auto inline-flex items-center gap-1.5 py-3 text-muted-foreground hover:text-foreground"
          href={`/${section}.md`}
        >
          <FileTextIcon aria-hidden className="size-4" />
          <span className="sr-only sm:not-sr-only">
            {sections[section]} Markdown
          </span>
        </a>
      </nav>
      <header className="pt-6 pb-5 sm:pt-10 sm:pb-7">
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          {heading ?? title}
        </h1>
        <p className="mt-3 max-w-2xl text-base leading-relaxed text-pretty text-muted-foreground">
          {description}
        </p>
        {secondaryAction && (
          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            <Button asChild className="shadow-none" size="sm">
              <Link href="/docs/installation">Get started</Link>
            </Button>
            <Button asChild className="shadow-none" size="sm" variant="outline">
              {secondaryAction}
            </Button>
          </div>
        )}
        {message && (
          <p className="mt-5 flex items-start gap-2 rounded-md border border-amber-600/25 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-950 dark:text-amber-200">
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            {message}
          </p>
        )}
      </header>
      <div className="space-y-6 sm:space-y-9">
        {children}
        <SuiteLinks />
        <Methodology />
      </div>
    </div>
  );
}

function SuiteLinks() {
  const { suites } = getBenchmark();
  return (
    <nav aria-labelledby="suite-links">
      <h2
        className="mb-4 text-xl font-semibold tracking-tight"
        id="suite-links"
      >
        Benchmark suites
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {suites.map((suite) => (
          <li key={suite.id}>
            <Link
              href={`/bench/${suite.id}`}
              className="block h-full rounded-lg border p-4 text-sm transition-colors hover:bg-surface"
            >
              <span className="flex items-center justify-between font-medium">
                {suite.label}
                <ArrowRightIcon
                  aria-hidden
                  className="size-4 text-muted-foreground"
                />
              </span>
              <span className="mt-1 block text-pretty text-muted-foreground">
                {suite.description}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Fields({ data }: { data: Record<string, string> }) {
  return (
    <dl className="space-y-2 tabular-nums">
      {Object.entries(data).map(([key, value]) => (
        <div key={key} className="grid grid-cols-[2fr_3fr] gap-3 wrap-anywhere">
          <dt className="text-muted-foreground">{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Methodology() {
  const report = getBenchmark();
  const { provenance, downloadRun, methodology, rawUrl } = report;
  return (
    <details
      id="method"
      className="scroll-mt-24 rounded-lg border px-5 text-sm"
    >
      <summary className="cursor-pointer py-4 font-medium">
        Methodology, hardware and source data
      </summary>
      <div className="grid gap-7 border-t py-6 md:grid-cols-2">
        <div className="space-y-5">
          {Object.entries(methodology).map(([topic, body]) => (
            <section key={topic}>
              <h3 className="font-medium">{topic}</h3>
              <p className="mt-1 leading-relaxed text-muted-foreground">
                {body}
              </p>
            </section>
          ))}
          {Object.entries({
            'Machine conditions': provenance.conditions,
            'Download conditions': downloadRun.conditions,
          }).map(([label, lines]) => (
            <section key={label}>
              <h3 className="font-medium">{label}</h3>
              {lines.map((line) => (
                <p
                  key={line}
                  className="mt-1 leading-relaxed text-muted-foreground"
                >
                  {line}
                </p>
              ))}
            </section>
          ))}
        </div>
        <div className="min-w-0 space-y-5">
          <Fields data={methodFields(report)} />
          <h3 className="border-t pt-5 font-medium">Package versions</h3>
          <Fields data={provenance.versions} />
        </div>
      </div>
      <div className="flex flex-wrap gap-5 border-t py-4">
        <a
          className="inline-flex items-center gap-2 font-medium hover:underline"
          download
          href="/bench/benchmark.json"
        >
          <DownloadIcon aria-hidden className="size-4" /> Summary JSON
        </a>
        {provenance.draft ? (
          <span className="text-muted-foreground">
            Raw samples are unavailable for this draft.
          </span>
        ) : (
          <a
            className="inline-flex items-center gap-2 font-medium hover:underline"
            download
            href={rawUrl}
          >
            <DownloadIcon aria-hidden className="size-4" /> Raw samples
          </a>
        )}
      </div>
    </details>
  );
}
