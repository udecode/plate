import { IconArrowLeft, IconArrowRight } from '@tabler/icons-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

const NEIGHBOUR_DIRECTIONS = {
  next: { Icon: IconArrowRight, label: 'Next', labelCn: '下一页' },
  previous: { Icon: IconArrowLeft, label: 'Previous', labelCn: '上一页' },
} as const;

type NeighbourLinkProps = {
  direction: keyof typeof NEIGHBOUR_DIRECTIONS;
  href: string;
  locale: 'cn' | 'en';
  title?: string;
};

export function NeighbourButton({
  direction,
  href,
  locale,
  title,
}: NeighbourLinkProps) {
  const { Icon, label, labelCn } = NEIGHBOUR_DIRECTIONS[direction];
  const localizedLabel = locale === 'cn' ? labelCn : label;
  const description = title
    ? `${localizedLabel}: ${title}`
    : locale === 'cn'
      ? localizedLabel
      : `${label} page`;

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

export function NeighbourLink({ direction, href, locale, title }: NeighbourLinkProps) {
  const { Icon, label, labelCn } = NEIGHBOUR_DIRECTIONS[direction];
  const localizedLabel = locale === 'cn' ? labelCn : label;
  const isNext = direction === 'next';

  return (
    <Link
      className={cn(
        'group -mx-2 flex min-h-11 max-w-[calc(100%+1rem)] min-w-0 flex-col justify-center gap-1.5 rounded-md px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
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
            'size-3.5 transition-transform motion-reduce:transition-none',
            isNext
              ? 'group-hover:translate-x-0.5'
              : 'group-hover:-translate-x-0.5'
          )}
        />
        {localizedLabel}
      </span>
      <span className="line-clamp-2 max-w-full text-sm leading-snug font-medium text-foreground/85 transition-colors [overflow-wrap:anywhere] group-hover:text-foreground sm:line-clamp-1">
        {title}
      </span>
    </Link>
  );
}
