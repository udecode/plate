'use client';

import { UserRoundIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

const CN_PREFIX_REGEX = /^\/cn(?=\/|$)/;

const COPY = {
  cn: {
    account: '账户',
    ariaLabel: '登录或管理账户',
    signIn: '登录',
  },
  en: {
    account: 'Account',
    ariaLabel: 'Sign in or manage account',
    signIn: 'Sign in',
  },
} as const;

export function AccountLink({ className }: { className?: string }) {
  const locale = useLocale();
  const pathname = usePathname() ?? '';
  const normalizedPathname =
    pathname.replace(CN_PREFIX_REGEX, '').replace(/(.)\/$/, '$1') || '/';
  const isActive =
    normalizedPathname === '/account' ||
    normalizedPathname.startsWith('/account/');
  const href = getLocalizedPath(locale, '/account');
  const t = COPY[locale];
  const label = isActive ? t.account : t.signIn;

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
        aria-label={t.ariaLabel}
        data-active={isActive || undefined}
        data-slot="account-link"
        href={href}
      >
        <UserRoundIcon className="size-3.5 shrink-0" />
        <span className="hidden sm:inline">{label}</span>
      </Link>
    </Button>
  );
}
