'use client';

import React from 'react';

import type { TocItem } from '@/lib/toc';
import type { RegistryItem } from 'shadcn/schema';

import { IconArrowLeft, IconArrowRight } from '@tabler/icons-react';
import { ExternalLinkIcon } from 'lucide-react';
import Link from 'next/link';

import { DocsCopyPage } from '@/components/docs-copy-page';
import { DocsTableOfContents } from '@/components/docs-toc';
import { ExperimentalBadge } from '@/components/experimental-badge';
import { OpenInPlus } from '@/components/open-in-plus';
import { badgeVariants } from '@/components/ui/badge';
import { setActivePageToc } from '@/lib/docs-active-toc';
import { getDocTitle, getRegistryTitle } from '@/lib/registry-utils';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

export type DocContentDoc = {
  copyPage?: { markdown: string; product: string };
  description?: string;
  docs?: Array<{ route?: string; title?: string }>;
  experimental?: true;
  links?: {
    api?: string;
    doc?: string;
  };
  slug?: string;
  sourcePath?: string;
  title?: string;
  toc?: boolean;
};

type DocLink = NonNullable<DocContentDoc['docs']>[number];
type DocNeighbours = {
  next: { href?: string; title?: string; titleCn?: string } | null;
  previous: { href?: string; title?: string; titleCn?: string } | null;
};

const defaultDocNeighbours: DocNeighbours = { next: null, previous: null };
const MAX_RELATED_DOCS = 6;

const getItemVariant = (item: DocLink) => {
  const allowedHosts = ['pro.platejs.org'];

  try {
    if (!item.route) return 'outline';

    const url = new URL(item.route);

    if (allowedHosts.includes(url.hostname)) return 'plus';
  } catch {
    // Relative docs routes are not absolute URLs.
  }

  if (item.route?.includes('components')) return 'secondary';

  return 'outline';
};

export function DocContent({
  category,
  children,
  doc,
  neighbours = defaultDocNeighbours,
  toc,
  ...file
}: {
  category: 'api' | 'component' | 'example' | 'guide' | 'plugin';
  children: React.ReactNode;
  doc: DocContentDoc;
  neighbours?: DocNeighbours;
  toc?: TocItem[];
} & Partial<RegistryItem>) {
  const title = doc?.title ?? getRegistryTitle(file);
  const hasToc = doc?.toc !== false && Boolean(toc?.length);
  const showRightRail = hasToc || Boolean(doc?.slug);
  const isWideContent = category === 'component' || category === 'example';
  const relatedDocs = (doc?.docs ?? [])
    .filter((item) => Boolean(item.route))
    .slice(0, MAX_RELATED_DOCS);

  React.useEffect(() => {
    setActivePageToc(doc?.slug, hasToc ? toc : undefined);

    return () => {
      setActivePageToc(undefined, undefined);
    };
  }, [doc?.slug, hasToc, toc]);

  return (
    <div
      className="flex scroll-mt-24 items-stretch pb-8 text-[1.05rem] sm:text-[15px] xl:w-full"
      data-slot="docs"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="h-(--top-spacing) shrink-0" />
        <article
          className={cn(
            'mx-auto flex w-full min-w-0 flex-1 flex-col px-4 py-6 text-foreground sm:px-6 lg:px-8 lg:py-8 dark:text-foreground',
            isWideContent ? 'max-w-5xl gap-8' : 'max-w-4xl gap-6'
          )}
        >
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <h1 className="scroll-m-24 font-semibold text-[28px] leading-tight tracking-[-0.02em] text-balance sm:text-3xl">
                    {title}
                  </h1>
                  {doc?.experimental && <ExperimentalBadge />}
                </div>
                {doc?.slug && doc?.copyPage ? (
                  <div className="docs-nav flex shrink-0 items-center gap-2">
                    <DocsCopyPage
                      page={doc.copyPage.markdown}
                      product={doc.copyPage.product}
                      sourcePath={doc.sourcePath}
                      url={`https://platejs.org${doc.slug}`}
                    />
                  </div>
                ) : null}
              </div>
              {doc.description && (
                <p className="max-w-[72ch] text-[1.05rem] text-muted-foreground sm:text-balance sm:text-base">
                  {doc.description}
                </p>
              )}
            </div>

            {doc?.links || relatedDocs.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {doc?.links?.doc && (
                  <Link
                    className={cn(
                      badgeVariants({ variant: 'secondary' }),
                      'gap-1 font-normal'
                    )}
                    href={toLinkHref(doc.links.doc)}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Docs
                    <ExternalLinkIcon className="size-3" />
                  </Link>
                )}
                {doc?.links?.api && (
                  <Link
                    className={cn(
                      badgeVariants({ variant: 'secondary' }),
                      'gap-1 font-normal'
                    )}
                    href={toLinkHref(doc.links.api)}
                    rel="noreferrer"
                    target="_blank"
                  >
                    API Reference
                    <ExternalLinkIcon className="size-3" />
                  </Link>
                )}
                {relatedDocs.map(
                  (item) =>
                    item.route && (
                      <Link
                        key={`${item.route}:${getDocTitle(item)}`}
                        className={cn(
                          badgeVariants({
                            variant: getItemVariant(item),
                          }),
                          'font-normal'
                        )}
                        href={toLinkHref(item.route)}
                      >
                        {getDocTitle(item)}
                      </Link>
                    )
                )}
              </div>
            ) : null}
          </div>
          <div className="w-full flex-1 pb-16 *:data-[slot=alert]:first:mt-0 sm:pb-0">
            {children}
          </div>

          {neighbours.previous?.href || neighbours.next?.href ? (
            <nav
              aria-label="Pages"
              className="mt-14 grid grid-cols-2 gap-4 border-t border-border/70 pt-6"
            >
              <div>
                {neighbours.previous?.href ? (
                  <Link
                    className="group inline-flex flex-col gap-1 text-left"
                    href={toLinkHref(neighbours.previous.href)}
                  >
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] tracking-[0.06em] text-muted-foreground uppercase">
                      <IconArrowLeft className="size-3.5 transition-transform group-hover:-translate-x-0.5" />
                      Previous
                    </span>
                    <span className="text-sm font-medium text-foreground/85 transition-colors group-hover:text-foreground">
                      {neighbours.previous.title}
                    </span>
                  </Link>
                ) : null}
              </div>
              <div className="flex justify-end">
                {neighbours.next?.href ? (
                  <Link
                    className="group inline-flex flex-col items-end gap-1 text-right"
                    href={toLinkHref(neighbours.next.href)}
                  >
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] tracking-[0.06em] text-muted-foreground uppercase">
                      Next
                      <IconArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                    </span>
                    <span className="text-sm font-medium text-foreground/85 transition-colors group-hover:text-foreground">
                      {neighbours.next.title}
                    </span>
                  </Link>
                ) : null}
              </div>
            </nav>
          ) : null}
        </article>
      </div>
      {showRightRail && (
        <aside className="sticky top-[calc(var(--header-height)+1px)] z-30 ml-auto hidden h-[calc(100svh-5rem)] w-60 shrink-0 flex-col gap-6 overflow-y-auto overscroll-contain border-l border-border/50 px-6 pt-8 pb-8 no-scrollbar xl:flex">
          <DocsTableOfContents slug={doc.slug} toc={hasToc ? (toc ?? []) : []} />
          <OpenInPlus />
        </aside>
      )}
    </div>
  );
}
