'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as React from 'react';

import { Icons } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

type MainNavConfigItem = {
  external?: boolean;
  href: string;
  label: string;
  labelCn?: string;
};

const CN_PREFIX_REGEX = /^\/cn(?=\/|$)/;

function isUnder(pathname: string, prefix: string) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function MainNav({
  className,
  items,
  ...props
}: React.ComponentProps<'nav'> & {
  items: MainNavConfigItem[];
}) {
  const pathname = usePathname() ?? '';
  const locale = useLocale();
  const normalizedPathname =
    pathname.replace(CN_PREFIX_REGEX, '').replace(/(.)\/$/, '$1') || '/';
  const isPliteRoute = isUnder(normalizedPathname, '/docs/plite');
  const isCreateRoute = isUnder(normalizedPathname, '/create');

  return (
    <nav className={cn('items-center gap-0', className)} {...props}>
      {items.map((item) => {
        const href = getLocalizedPath(locale, item.href);
        const isActive =
          item.href === '/docs'
            ? isUnder(normalizedPathname, '/docs') && !isPliteRoute
            : normalizedPathname === item.href ||
              (item.href !== '/' && isUnder(normalizedPathname, item.href));

        return (
          <Button
            key={item.href}
            asChild
            size="sm"
            variant="ghost"
            className={cn('px-2.5', item.external && 'gap-0.5 font-normal')}
          >
            <Link
              className={cn(
                'relative items-center transition-colors',
                isActive
                  ? 'font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              data-active={isActive}
              href={href}
              prefetch={isCreateRoute ? false : undefined}
              rel={item.external ? 'noreferrer' : undefined}
              target={item.external ? '_blank' : undefined}
            >
              {locale === 'cn' ? item.labelCn || item.label : item.label}
              {item.external && (
                <Icons.arrowUpRight
                  aria-hidden="true"
                  className="-mt-2.5 size-2.5 text-muted-foreground"
                />
              )}
            </Link>
          </Button>
        );
      })}
    </nav>
  );
}
