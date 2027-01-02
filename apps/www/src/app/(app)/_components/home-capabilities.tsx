import { ArrowRightIcon, CheckIcon } from 'lucide-react';
import Link from 'next/link';

import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { HomeLocale } from './home-apps';
import {
  CAPABILITIES,
  CAPABILITIES_COPY,
  CAPABILITY_SPANS,
} from './home-capabilities-data';
import {
  CapabilitySheet,
  CapabilitySpecimen,
} from './home-capabilities-specimens';
import { HomeCopyButton } from './home-copy-button';

const EDITOR_KIT_COMMAND = 'npx shadcn@latest add @plate/editor-kit';

export function HomeCapabilities({ locale }: { locale: HomeLocale }) {
  const copy = CAPABILITIES_COPY[locale];

  return (
    <section
      className="container-wrapper border-t border-border/60 bg-background"
      data-slot="home-capabilities"
    >
      <div className="mx-auto w-full max-w-[1400px] px-2 pt-10 pb-14 md:px-4 md:pt-14 md:pb-20">
        <div className="mb-8 flex max-w-2xl flex-col gap-2 md:mb-10">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {copy.eyebrow}
          </span>
          <h2 className="text-2xl font-semibold tracking-tight text-balance md:text-3xl">
            {copy.heading}
          </h2>
          <p className="text-sm text-pretty text-muted-foreground md:text-base">
            {copy.description}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-6">
          {CAPABILITIES.map((item) => (
            <article
              key={item.id}
              className={cn(
                'flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground',
                CAPABILITY_SPANS[item.id]
              )}
              data-slot="capability-card"
            >
              <div
                aria-hidden
                className="relative h-40 overflow-hidden border-b bg-muted/60 dark:bg-muted/30"
              >
                <CapabilitySpecimen id={item.id} />
              </div>
              <div className="flex flex-1 flex-col gap-1.5 p-5">
                <h3 className="font-semibold tracking-tight">
                  {item.title[locale]}
                </h3>
                <p className="text-sm text-pretty text-muted-foreground">
                  {item.description[locale]}
                </p>
                <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 pt-3 text-sm sm:gap-x-4">
                  {item.docs.map((doc) => (
                    <CardLink
                      key={doc.path}
                      href={hrefWithLocale(doc.path, locale)}
                      label={
                        typeof doc.label === 'string'
                          ? doc.label
                          : (doc.label?.[locale] ?? copy.docs)
                      }
                    />
                  ))}
                  <Link
                    className="group/demo extend-touch-target ml-auto inline-flex h-6 items-center gap-1.5 rounded-full border bg-background px-2.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-foreground/25 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                    href={hrefWithLocale(item.demo, locale)}
                    prefetch={false}
                  >
                    <span className="size-1.5 rounded-full bg-emerald-500" />
                    {copy.demo}
                    <ArrowRightIcon className="size-3 text-muted-foreground transition-[color,transform] duration-150 group-hover/demo:translate-x-0.5 group-hover/demo:text-foreground motion-reduce:transition-none motion-reduce:group-hover/demo:translate-x-0" />
                  </Link>
                </div>
              </div>
            </article>
          ))}

          <article
            className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground md:col-span-2 md:grid md:grid-cols-2 lg:col-span-3 lg:flex lg:flex-col"
            data-slot="home-capabilities-bases"
          >
            <div className="relative h-40 overflow-hidden border-b bg-muted/60 md:h-auto md:border-r md:border-b-0 lg:h-40 lg:border-r-0 lg:border-b dark:bg-muted/30">
              <CapabilitySheet className="inset-x-5 grid grid-cols-[minmax(0,1fr)_auto] content-center gap-x-2 gap-y-1.5 font-mono text-xs">
                <p className="truncate leading-4 max-lg:col-span-2 lg:self-center">
                  <span
                    aria-hidden
                    className="text-muted-foreground select-none max-lg:hidden"
                  >
                    ${' '}
                  </span>
                  {EDITOR_KIT_COMMAND}
                </p>
                <HomeCopyButton
                  className="font-sans max-lg:col-start-2 max-lg:row-start-2 sm:min-w-[5.25rem]"
                  command={EDITOR_KIT_COMMAND}
                  label={copy.bases.copy}
                  locale={locale}
                  slot="bases-install"
                />
                <ul className="flex flex-col gap-1.5 text-muted-foreground max-lg:row-start-2">
                  {['ui-sdk', 'Base UI', 'Radix'].map((base, index) => (
                    <li key={base} className="flex items-center gap-2">
                      <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
                      {base}
                      {index === 0 && (
                        <span className="rounded border px-1 font-sans text-xs/4">
                          default
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </CapabilitySheet>
            </div>
            <div className="flex flex-1 flex-col gap-1.5 p-5">
              <h3 className="font-semibold tracking-tight">
                {copy.bases.title}
              </h3>
              <p className="text-sm text-pretty text-muted-foreground">
                {copy.bases.description}
              </p>
              <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 pt-3 text-sm">
                <CardLink
                  href={hrefWithLocale('/create', locale)}
                  label={copy.bases.openBuilder}
                />
                <CardLink
                  href={hrefWithLocale('/blocks', locale)}
                  label={copy.bases.browseBlocks}
                />
              </div>
            </div>
          </article>
        </div>

        <div
          className="mt-3 flex flex-col gap-3 rounded-xl border bg-card px-5 py-4 text-sm md:flex-row md:items-center md:justify-between"
          data-slot="home-closing"
        >
          <p className="text-pretty text-muted-foreground">
            {copy.closing.lead}
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 font-medium">
            <Link
              className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline"
              href="/compare"
            >
              {copy.closing.compare}
              <ArrowRightIcon className="size-3.5" />
            </Link>
            <Link
              className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline"
              href={hrefWithLocale('/pricing', locale)}
            >
              {copy.closing.pricing}
              <ArrowRightIcon className="size-3.5" />
            </Link>
            <Link
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs text-primary-foreground transition-colors hover:bg-primary/90 pointer-coarse:h-10"
              href={hrefWithLocale('/docs', locale)}
            >
              {copy.closing.getStarted}
              <ArrowRightIcon className="size-3.5" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function CardLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      className="extend-touch-target inline-flex h-6 items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
      href={{ pathname: href }}
    >
      {label}
      <ArrowRightIcon className="size-3.5" />
    </Link>
  );
}
