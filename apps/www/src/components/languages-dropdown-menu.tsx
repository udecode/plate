'use client';

import { CheckIcon, LanguagesIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';
import { hasCnPage, hrefWithLocale } from '@/lib/withLocale';

const CN_PREFIX_REGEX = /^\/cn(?=\/|$)/;

const LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'cn', label: '中文' },
] as const;

export function resolveLocaleSwitchHref(
  pathname: string,
  locale: 'cn' | 'en'
): string {
  const englishPath = pathname.replace(CN_PREFIX_REGEX, '') || '/';

  if (locale === 'cn' && !hasCnPage(englishPath)) {
    return hrefWithLocale('/', 'cn');
  }

  return hrefWithLocale(englishPath, locale);
}

export function LanguagesDropdownMenu({ className }: { className?: string }) {
  const pathname = usePathname() ?? '/';
  const currentLocale = useLocale();

  const handleClick = (locale: 'cn' | 'en') => {
    const target = resolveLocaleSwitchHref(pathname, locale);

    if (target !== pathname) window.location.assign(target);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className={cn(
            'extend-touch-target size-8 px-0 data-[state=open]:bg-accent dark:data-[state=open]:bg-accent/50',
            className
          )}
        >
          <LanguagesIcon className="size-4" />
          <span className="sr-only">Language</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="z-60 space-y-0.5 p-1">
        {LANGUAGES.map((option) => {
          const active = currentLocale === option.id;

          return (
            <DropdownMenuItem
              key={option.id}
              aria-current={active ? 'true' : undefined}
              className={cn(
                'cursor-pointer justify-between',
                active && 'bg-accent/60 font-medium'
              )}
              data-state={active ? 'active' : 'inactive'}
              onSelect={() => {
                handleClick(option.id);
              }}
            >
              <span>{option.label}</span>
              {active ? (
                <CheckIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-foreground"
                />
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
