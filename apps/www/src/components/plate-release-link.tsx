import Link from 'next/link';
import type * as React from 'react';

import { DOCS_TIER_SCOPE, PLATE_V54_RELEASE_NOTICE } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

// The GA cutover rewrites the label inside DOCS_TIER_SCOPE, so derive it.
export const PLATE_RELEASE_LABEL = DOCS_TIER_SCOPE.split(' · ').at(-1);

export const REFERENCE_LINK =
  'rounded-sm underline decoration-foreground/25 underline-offset-4 transition-colors outline-none hover:text-foreground hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';

export function PlateReleaseLink({
  children = PLATE_RELEASE_LABEL,
  className,
  locale = 'en',
}: {
  children?: React.ReactNode;
  className?: string;
  locale?: 'cn' | 'en';
}) {
  return (
    <Link
      className={cn(REFERENCE_LINK, 'whitespace-nowrap', className)}
      href={hrefWithLocale('/docs/releases', locale)}
      prefetch={false}
      title={PLATE_V54_RELEASE_NOTICE[locale]}
    >
      {children}
    </Link>
  );
}
