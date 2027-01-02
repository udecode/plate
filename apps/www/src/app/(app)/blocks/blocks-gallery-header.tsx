import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { hrefWithLocale } from '@/lib/withLocale';

import { BLOCKS_GALLERY_COPY, type BlocksLocale } from './blocks-gallery-copy';

export function BlocksGalleryHeader({ locale }: { locale: BlocksLocale }) {
  const copy = BLOCKS_GALLERY_COPY[locale];

  return (
    <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 pt-3 pb-2 md:pt-4 md:pb-2.5">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
        {copy.heading}
      </h1>
      <div className="flex items-center gap-1">
        <Button
          asChild
          className="extend-touch-target gap-1 text-muted-foreground hover:text-foreground"
          size="sm"
          variant="ghost"
        >
          <Link
            aria-label={copy.pricing}
            href={hrefWithLocale('/pricing?from=blocks', locale)}
          >
            <span className="sm:hidden">{copy.pricingShort}</span>
            <span className="max-sm:hidden">{copy.pricing}</span>
            <ArrowRightIcon className="size-3.5" />
          </Link>
        </Button>
        <Button
          asChild
          className="extend-touch-target shadow-none"
          size="sm"
          variant="outline"
        >
          <Link
            aria-label={copy.builder}
            href={hrefWithLocale('/create', locale)}
          >
            <span className="sm:hidden">{copy.builderShort}</span>
            <span className="max-sm:hidden">{copy.builder}</span>
          </Link>
        </Button>
      </div>
      <p className="col-span-2 text-sm text-pretty text-muted-foreground">
        {copy.subtitle}{' '}
        <span className="max-sm:hidden">{copy.subtitleDetail}</span>
      </p>
    </header>
  );
}
