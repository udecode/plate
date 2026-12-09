'use client';

import { UserRoundIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { getAccountNavLabel, useAccountSession } from '@/lib/account-session';
import { cn } from '@/lib/utils';

const CN_PREFIX_REGEX = /^\/cn(?=\/|$)/;

const COPY = {
  cn: {
    accountAriaLabel: '管理账户',
    signInAriaLabel: '登录或管理账户',
  },
  en: {
    accountAriaLabel: 'Manage account',
    signInAriaLabel: 'Sign in or manage account',
  },
} as const;

export function AccountLink({ className }: { className?: string }) {
  const locale = useLocale();
  const pathname = usePathname() ?? '';
  const { authenticated } = useAccountSession();
  const normalizedPathname =
    pathname.replace(CN_PREFIX_REGEX, '').replace(/(.)\/$/, '$1') || '/';
  const isActive =
    normalizedPathname === '/account' ||
    normalizedPathname.startsWith('/account/');
  const href = getLocalizedPath(locale, '/account');
  const t = COPY[locale];
  const label = getAccountNavLabel(locale, authenticated);

  return (
    <Button
      asChild
      size="sm"
      variant="outline"
      className={cn(
        'extend-touch-target h-8 w-8 rounded-md px-0 text-xs shadow-none sm:w-auto sm:px-2.5',
        isActive && 'bg-accent text-foreground',
        className
      )}
    >
      <Link
        aria-label={authenticated ? t.accountAriaLabel : t.signInAriaLabel}
        data-active={isActive || undefined}
        data-authenticated={authenticated ? 'true' : 'false'}
        data-slot="account-link"
        href={href}
      >
        <span className="relative inline-flex shrink-0">
          <UserRoundIcon className="size-3.5 shrink-0" />
          {authenticated && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-emerald-500 ring-1 ring-background"
              data-slot="account-status-dot"
            />
          )}
        </span>
        <span className="hidden sm:inline">{label}</span>
      </Link>
    </Button>
  );
}
