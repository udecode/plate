import { ArrowRightIcon, BlocksIcon } from 'lucide-react';
import Link from 'next/link';

import { hrefWithLocale } from '@/lib/withLocale';

const COPY = {
  cn: {
    action: '浏览区块',
    description: '可直接输入的完整编辑器：Markdown、AI、分页文档、评论等。',
    title: '交互式区块',
  },
  en: {
    action: 'Browse blocks',
    description:
      'Full editors you can type in: Markdown, AI, paged documents, comments, and more.',
    title: 'Interactive blocks',
  },
} as const;

/** Points readers who want a live editor from the examples index to /blocks. */
export function BlocksCallout({ locale }: { locale: 'cn' | 'en' }) {
  const copy = COPY[locale];

  return (
    <Link
      className="group mt-3 flex min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-card/60 p-3 transition-colors outline-none hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50"
      data-slot="docs-blocks-callout"
      href={hrefWithLocale('/blocks', locale)}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background">
        <BlocksIcon aria-hidden className="size-5 text-foreground/80" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-snug font-medium">
          {copy.title}
        </span>
        <span className="line-clamp-2 text-xs leading-snug text-pretty text-muted-foreground">
          {copy.description}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1 pr-1 text-sm font-medium text-muted-foreground transition-colors group-hover:text-foreground">
        <span className="max-sm:sr-only">{copy.action}</span>
        <ArrowRightIcon
          aria-hidden
          className="size-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
        />
      </span>
    </Link>
  );
}
