'use client';

import { CodeIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

const COPY = {
  cn: { getCode: '获取代码', new: '新建' },
  en: { getCode: 'Get Code', new: 'New' },
} as const;

export function NewEditorLink({ className }: { className?: string }) {
  const locale = useLocale();
  const pathname = usePathname();
  const buttonClassName = cn(
    'h-8 shrink-0 gap-1 rounded-md px-2.5 text-xs shadow-none',
    className
  );

  if (pathname === '/create' || pathname === '/cn/create') {
    return (
      <Button
        className={buttonClassName}
        data-slot="new-editor-link"
        onClick={() =>
          window.dispatchEvent(new CustomEvent('plate-create:open-get-code'))
        }
        size="sm"
        type="button"
        variant="default"
      >
        <CodeIcon aria-hidden="true" className="size-3.5" />
        <span>{COPY[locale].getCode}</span>
      </Button>
    );
  }

  return (
    <Button
      asChild
      className={buttonClassName}
      data-slot="new-editor-link"
      size="sm"
      variant="default"
    >
      <Link href={getLocalizedPath(locale, '/create')}>
        <PlusIcon aria-hidden="true" className="size-3.5" />
        <span>{COPY[locale].new}</span>
      </Link>
    </Button>
  );
}
