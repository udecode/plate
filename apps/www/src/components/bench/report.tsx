import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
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
import {
  formatDownloadConditions,
  formatMachineConditions,
  methodFields,
  methodologyVersions,
  type Section,
  warning,
} from '@/lib/bench/results';
import { createOgImageUrl } from '@/lib/og-signature';
import { cn } from '@/lib/utils';

const sections: Record<Section, string> = {
  bench: 'Benchmarks',
  compare: 'Compare editors',
};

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
  backLabel,
  currentSuiteId,
  note,
  secondaryAction,
  section,
  title,
  heading,
  description,
  children,
}: {
  /** Names the link from a detail page back to its section index. */
  backLabel?: string;
  currentSuiteId?: string;
  note?: ReactNode;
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
          className="-mr-3 ml-auto inline-flex min-h-10 min-w-10 items-center justify-center gap-1.5 text-muted-foreground hover:text-foreground sm:mr-0"
          href={`/${section}.md`}
        >
          <FileTextIcon aria-hidden className="size-4" />
          <span className="sr-only sm:not-sr-only">View as Markdown</span>
        </a>
      </nav>
      <header
        className={cn(
          'pb-5 sm:pb-7',
          backLabel ? 'pt-4 sm:pt-6' : 'pt-6 sm:pt-10'
        )}
      >
        {backLabel && (
          <Link
            className="extend-touch-target mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground sm:mb-4"
            href={`/${section}`}
          >
            <ArrowLeftIcon aria-hidden className="size-4" />
            {backLabel}
          </Link>
        )}
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          {heading ?? title}
        </h1>
        <p className="mt-3 max-w-2xl text-base leading-relaxed text-pretty text-muted-foreground">
          {description}
        </p>
        {note && (
          <p className="mt-2 max-w-2xl text-xs text-pretty text-muted-foreground tabular-nums">
            {note}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <Button
            asChild
            className="extend-touch-target shadow-none max-sm:h-10"
            size="sm"
          >
            <Link href="/docs/installation">Get started</Link>
          </Button>
          {secondaryAction && (
            <Button
              asChild
              className="extend-touch-target shadow-none max-sm:h-10"
              size="sm"
              variant="outline"
            >
              {secondaryAction}
            </Button>
          )}
        </div>
        {message && (
          <p className="mt-5 flex items-start gap-2 rounded-md border border-amber-600/25 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-950 dark:text-amber-200">
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            {message}
          </p>
        )}
      </header>
      <div className="space-y-6 sm:space-y-9">
        {children}
        <SuiteLinks currentSuiteId={currentSuiteId} />
        <Methodology section={section} />
        <NextSteps />
      </div>
    </div>
  );
}

function NextSteps() {
  return (
    <nav
      aria-label="Next steps"
      className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 rounded-lg border bg-surface/50 px-5 py-4 text-sm"
    >
      <p className="text-pretty">
        <span className="font-medium">Run Plate in your own app.</span>{' '}
        <span className="text-muted-foreground">
          The editor is MIT. Pro and Business are flat annual plans.
        </span>
      </p>
      <span className="flex flex-wrap gap-x-6 gap-y-2 font-medium">
        <Link
          className="extend-touch-target inline-flex items-center gap-1 hover:underline"
          href="/docs/installation"
        >
          Install Plate <ArrowRightIcon aria-hidden className="size-4" />
        </Link>
        <Link
          className="extend-touch-target inline-flex items-center gap-1 hover:underline"
          href="/pricing"
        >
          Compare plans <ArrowRightIcon aria-hidden className="size-4" />
        </Link>
      </span>
    </nav>
  );
}

function SuiteLinks({ currentSuiteId }: { currentSuiteId?: string }) {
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
        {suites.map((suite) => {
          const current = suite.id === currentSuiteId;
          return (
            <li key={suite.id}>
              <Link
                aria-current={current ? 'page' : undefined}
                href={`/bench/${suite.id}`}
                className={cn(
                  'block h-full rounded-lg border p-4 text-sm transition-colors',
                  current ? 'border-transparent bg-muted' : 'hover:bg-surface'
                )}
              >
                <span className="flex items-center justify-between font-medium">
                  {suite.label}
                  {current ? (
                    <span className="text-xs font-normal text-foreground/75 dark:text-muted-foreground">
                      Current
                    </span>
                  ) : (
                    <ArrowRightIcon
                      aria-hidden
                      className="size-4 text-muted-foreground"
                    />
                  )}
                </span>
                <span
                  className={cn(
                    'mt-1 block text-pretty',
                    current
                      ? 'text-foreground/75 dark:text-muted-foreground'
                      : 'text-muted-foreground'
                  )}
                >
                  {suite.description}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Fields({
  title,
  data,
}: {
  title: string;
  data: Record<string, string>;
}) {
  return (
    <section>
      <h3 className="font-medium">{title}</h3>
      <dl className="mt-3 space-y-2 tabular-nums">
        {Object.entries(data).map(([key, value]) => (
          <div
            key={key}
            className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 wrap-anywhere"
          >
            <dt className="min-w-0 text-muted-foreground">{key}</dt>
            <dd className="min-w-0">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Methodology({ section }: { section: Section }) {
  const report = getBenchmark();
  const { provenance, downloadRun, methodology, rawUrl } = report;
  return (
    <details
      id="method"
      className="group scroll-mt-24 rounded-lg border px-5 text-sm"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 py-4 font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        Methodology, hardware and source data
      </summary>
      <div className="grid gap-7 border-t py-6 md:grid-cols-2">
        <div className="min-w-0 space-y-5">
          {Object.entries(methodology).map(([topic, body]) => (
            <section key={topic}>
              <h3 className="font-medium">{topic}</h3>
              <p className="mt-1 leading-relaxed wrap-anywhere text-muted-foreground">
                {body}
              </p>
            </section>
          ))}
          <Fields
            title="Run conditions"
            data={formatMachineConditions(
              provenance.conditions,
              report,
              section
            )}
          />
        </div>
        <div className="min-w-0 space-y-5">
          <Fields title="Environment" data={methodFields(report)} />
          <Fields
            title="Download bundle"
            data={formatDownloadConditions(downloadRun.conditions)}
          />
        </div>
      </div>
      <section className="border-t py-5">
        <h3 className="mb-3 font-medium">Package versions</h3>
        <dl className="grid gap-x-8 gap-y-2 tabular-nums sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(methodologyVersions(report, section)).map(
            ([name, version]) => (
              <div
                key={name}
                className="flex min-w-0 items-baseline justify-between gap-3"
              >
                <dt className="min-w-0 wrap-anywhere text-muted-foreground">
                  {name}
                </dt>
                <dd className="shrink-0">{version}</dd>
              </div>
            )
          )}
        </dl>
      </section>
      <div className="flex flex-wrap gap-5 border-t py-4">
        <a
          className="extend-touch-target inline-flex items-center gap-2 font-medium hover:underline"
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
            className="extend-touch-target inline-flex items-center gap-2 font-medium hover:underline"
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
