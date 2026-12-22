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
import { Button } from '@/components/ui/button';
import { setActiveDocMarkdown } from '@/lib/docs-active-markdown';
import { getDocTitle, getRegistryTitle } from '@/lib/registry-utils';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

export type DocContentDoc = {
  copyPage?: { markdown: string; product: string; url?: string };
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
  if (item.route?.includes('components')) return 'secondary';

  return 'outline';
};

const NEIGHBOUR_DIRECTIONS = {
  next: { Icon: IconArrowRight, label: 'Next' },
  previous: { Icon: IconArrowLeft, label: 'Previous' },
} as const;

type NeighbourLinkProps = {
  direction: keyof typeof NEIGHBOUR_DIRECTIONS;
  href: string;
  title?: string;
};

function NeighbourButton({ direction, href, title }: NeighbourLinkProps) {
  const { Icon, label } = NEIGHBOUR_DIRECTIONS[direction];
  const description = title ? `${label}: ${title}` : `${label} page`;

  return (
    <Button
      asChild
      className="extend-touch-target size-8 shadow-none md:size-7"
      size="icon"
      title={description}
      variant="secondary"
    >
      <Link href={toLinkHref(href)}>
        <Icon className="size-4" />
        <span className="sr-only">{description}</span>
      </Link>
    </Button>
  );
}

function NeighbourLink({ direction, href, title }: NeighbourLinkProps) {
  const { Icon, label } = NEIGHBOUR_DIRECTIONS[direction];
  const isNext = direction === 'next';

  return (
    <Link
      className={cn(
        'group flex max-w-full min-w-0 flex-col gap-1.5',
        isNext
          ? 'col-start-2 items-end justify-self-end text-right'
          : 'items-start justify-self-start'
      )}
      href={toLinkHref(href)}
    >
      <span
        className={cn(
          'inline-flex items-center gap-1 font-mono text-[11px] tracking-[0.06em] text-muted-foreground uppercase',
          isNext && 'flex-row-reverse'
        )}
      >
        <Icon
          className={cn(
            'size-3.5 transition-transform',
            isNext
              ? 'group-hover:translate-x-0.5'
              : 'group-hover:-translate-x-0.5'
          )}
        />
        {label}
      </span>
      <span className="max-w-full truncate text-sm font-medium text-foreground/85 transition-colors group-hover:text-foreground">
        {title}
      </span>
    </Link>
  );
}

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
    setActiveDocMarkdown(doc?.slug, doc?.copyPage?.markdown);

    return () => {
      setActiveDocMarkdown(undefined, undefined);
    };
  }, [doc?.copyPage?.markdown, doc?.slug]);

  const { next, previous } = neighbours;
  const hasRelatedLinks = Boolean(doc?.links) || relatedDocs.length > 0;
  const copyPage =
    doc?.slug && doc?.copyPage ? (
      <DocsCopyPage
        page={doc.copyPage.markdown}
        product={doc.copyPage.product}
        sourcePath={doc.sourcePath}
        url={
          doc.copyPage.url ??
          `${process.env.NEXT_PUBLIC_SITE_URL || 'https://platejs.org'}${doc.slug}`
        }
      />
    ) : null;

  return (
    <div
      className="flex scroll-mt-24 items-stretch pb-8 text-[1.05rem] sm:text-[15px] xl:w-full"
      data-slot="docs"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="h-(--top-spacing) shrink-0" />
        <article
          className={cn(
            'mx-auto flex w-full min-w-0 max-w-6xl flex-1 flex-col px-4 py-6 text-foreground sm:px-6 lg:py-8 dark:text-foreground',
            isWideContent ? 'gap-8' : 'gap-6'
          )}
        >
          <header className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <div className="flex items-start justify-between gap-4">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                  <h1 className="min-w-0 scroll-m-24 font-semibold text-[28px] leading-tight tracking-[-0.02em] text-balance break-words sm:text-3xl">
                    {title}
                  </h1>
                  {doc?.experimental && <ExperimentalBadge />}
                </div>
                <div className="docs-nav hidden shrink-0 items-center gap-1.5 pt-1 sm:flex">
                  {copyPage}
                  {previous?.href ? (
                    <NeighbourButton
                      direction="previous"
                      href={previous.href}
                      title={previous.title}
                    />
                  ) : null}
                  {next?.href ? (
                    <NeighbourButton
                      direction="next"
                      href={next.href}
                      title={next.title}
                    />
                  ) : null}
                </div>
              </div>
              {doc.description && (
                <p className="max-w-[75ch] text-[1.05rem] text-pretty text-muted-foreground sm:text-base">
                  {doc.description}
                </p>
              )}
            </div>

            {hasToc || hasRelatedLinks || copyPage ? (
              <div
                className={cn(
                  'flex items-center gap-2',
                  !hasRelatedLinks &&
                    (hasToc ? 'min-[1400px]:hidden' : 'sm:hidden')
                )}
                data-slot="docs-utility-bar"
              >
                {hasToc ? (
                  <DocsTableOfContents
                    className="shrink-0 min-[1400px]:hidden"
                    toc={toc ?? []}
                    variant="dropdown"
                  />
                ) : null}
                {hasRelatedLinks ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 max-sm:no-scrollbar max-sm:overflow-x-auto max-sm:mask-r-from-[calc(100%-1rem)] max-sm:py-1 sm:flex-wrap">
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
                {copyPage ? (
                  <div className="ml-auto shrink-0 first:ml-0 sm:hidden">
                    {copyPage}
                  </div>
                ) : null}
              </div>
            ) : null}
          </header>
          <div className="w-full flex-1 *:data-[slot=alert]:first:mt-0">
            {children}
          </div>

          {previous?.href || next?.href ? (
            <nav
              aria-label="Pages"
              className="mt-14 grid grid-cols-2 gap-6 border-t border-border/70 pt-6"
            >
              {previous?.href ? (
                <NeighbourLink
                  direction="previous"
                  href={previous.href}
                  title={previous.title}
                />
              ) : null}
              {next?.href ? (
                <NeighbourLink
                  direction="next"
                  href={next.href}
                  title={next.title}
                />
              ) : null}
            </nav>
          ) : null}
        </article>
      </div>
      {showRightRail && (
        <aside className="sticky top-(--header-height) z-30 ml-auto hidden h-[calc(100dvh-var(--header-height))] w-56 shrink-0 flex-col gap-6 overflow-y-auto overscroll-contain border-l border-border/50 px-5 pt-8 pb-8 no-scrollbar min-[1400px]:flex">
          <DocsTableOfContents toc={hasToc ? (toc ?? []) : []} />
          <OpenInPlus />
        </aside>
      )}
    </div>
  );
}
