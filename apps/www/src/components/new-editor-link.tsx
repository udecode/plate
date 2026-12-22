'use client';

import { PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

const COPY = {
  cn: '新建',
  en: 'New',
} as const;

export function NewEditorLink({ className }: { className?: string }) {
  const locale = useLocale();
  const pathname = usePathname();

  if (pathname === '/create' || pathname === '/cn/create') {
    return null;
  }

  const isHome = pathname === '/' || pathname === '/cn';

  return (
    <Button
      asChild
      className={cn(
        'h-8 shrink-0 gap-1 rounded-md px-2.5 text-xs shadow-none',
        className
      )}
      data-slot="new-editor-link"
      size="sm"
      variant={isHome ? 'outline' : 'default'}
    >
      <Link href={getLocalizedPath(locale, '/create')}>
        <PlusIcon aria-hidden="true" className="size-3.5" />
        <span>{COPY[locale]}</span>
      </Link>
    </Button>
  );
}
