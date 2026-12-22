'use client';

import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { siteConfig } from '@/config/site';
import { getLocalizedPath, useLocale } from '@/hooks/useLocale';

import { Icons } from './icons';

export function Logo() {
  const locale = useLocale();

  return (
    <Button
      asChild
      size="sm"
      variant="ghost"
      className="h-8 shrink-0 gap-1.5 px-2 text-foreground lg:mr-1"
    >
      <Link href={getLocalizedPath(locale, '/')}>
        <Icons.logo aria-hidden="true" className="size-4 shrink-0" />
        <span className="text-sm font-semibold tracking-tight">
          {siteConfig.name}
        </span>
      </Link>
    </Button>
  );
}
