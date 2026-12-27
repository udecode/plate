import { ArrowUpRight } from 'lucide-react';
import Link from 'next/link';

import { LabelPill } from '@/components/label-pill';
import type { BlockPreviewHeightTier } from '@/lib/block-frame-height';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { BlockTier } from './blocks-catalog';

export type BlockFrameItem = {
  createHref?: string;
  description: string;
  docHref: string;
  previewHeight?: Exclude<BlockPreviewHeightTier, 'default'>;
  proPack?: string;
  slug: string;
  tier?: BlockTier;
  title: string;
};

const COPY = {
  cn: {
    builder: '构建器',
    docs: '文档',
    includes: '包含：',
    pack: '后端包',
    packDemo: 'MIT 演示',
    packHosting: '自托管',
  },
  en: {
    builder: 'Builder',
    docs: 'Docs',
    includes: 'Includes:',
    pack: 'pack',
    packDemo: 'MIT UI demo',
    packHosting: 'Self-hosted',
  },
} as const;

const HEADER_LINK_CLASS =
  'extend-touch-target inline-flex shrink-0 items-center gap-0.5 rounded-sm text-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';

const PACK_LINK_CLASS =
  'extend-touch-target whitespace-nowrap transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';

export function BlockPreviewHeader({
  block,
  locale,
  matchedKeywords,
}: {
  block: BlockFrameItem;
  locale: 'cn' | 'en';
  matchedKeywords?: readonly string[];
}) {
  const copy = COPY[locale];

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 lg:grid-cols-[minmax(0,1fr)_auto_auto]">
      <div className="min-w-0 leading-6 text-balance break-words">
        <h3 className="mr-2 inline text-base font-semibold tracking-tight">
          <a
            className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
            href={`#${block.slug}`}
          >
            {block.title}
          </a>
        </h3>
        {block.tier && (
          <LabelPill
            className="relative -top-px align-middle"
            label={block.tier}
          />
        )}
      </div>
      <div className="flex shrink-0 items-baseline gap-3 lg:col-start-3">
        {block.createHref && (
          <Link
            className={HEADER_LINK_CLASS}
            href={hrefWithLocale(block.createHref, locale)}
          >
            {copy.builder}
            <ArrowUpRight className="size-3.5" />
          </Link>
        )}
        <Link
          className={HEADER_LINK_CLASS}
          href={hrefWithLocale(block.docHref, locale)}
        >
          {copy.docs}
          <ArrowUpRight className="size-3.5" />
        </Link>
      </div>
      <p className="col-span-full max-w-4xl text-sm text-pretty text-muted-foreground">
        {block.description}
        {matchedKeywords && matchedKeywords.length > 0 && (
          <span className="ml-2 inline-flex items-center rounded-sm bg-muted px-1.5 py-0.5 align-baseline text-xs text-foreground/80">
            {locale === 'cn'
              ? `${copy.includes}${matchedKeywords.join('、')}`
              : `${copy.includes} ${matchedKeywords.join(', ')}`}
          </span>
        )}
      </p>
      {block.proPack && (
        <div className="col-span-full mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground lg:col-span-1 lg:col-start-2 lg:row-start-1 lg:mt-0">
          <p>
            {copy.packDemo} ·{' '}
            <span className="max-sm:hidden">{copy.packHosting} </span>
            <Link
              className={cn(
                PACK_LINK_CLASS,
                'rounded-sm font-medium text-foreground/80 underline-offset-4 hover:underline'
              )}
              href={hrefWithLocale(
                '/pricing?from=blocks#pro-deliverables',
                locale
              )}
            >
              Plate Pro
            </Link>{' '}
            {copy.pack}
          </p>
          <Link
            className={cn(
              PACK_LINK_CLASS,
              'inline-flex h-5 items-center rounded-md border bg-muted/40 px-1.5 font-mono text-[11px] hover:bg-muted'
            )}
            href={hrefWithLocale(block.docHref, locale)}
          >
            {`@plate-pro/${block.proPack}`}
          </Link>
        </div>
      )}
    </div>
  );
}
