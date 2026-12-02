'use client';

import Link from 'next/link';

import type { DocsSidebarLane } from '@/lib/docs-sidebar';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

const DOCS_LANES = [
  { href: '/docs', id: 'docs', label: 'Docs', labelCn: '文档' },
  { href: '/docs/plugins', id: 'plugins', label: 'Plugins', labelCn: '插件' },
  {
    href: '/docs/components',
    id: 'components',
    label: 'Components',
    labelCn: '组件',
  },
  { href: '/docs/api', id: 'api', label: 'API', labelCn: 'API' },
] as const;

export function DocsLaneSwitcher({
  className,
  lane,
  locale,
  onNavigate,
  size = 'default',
}: {
  lane: DocsSidebarLane;
  locale: 'cn' | 'en';
  className?: string;
  size?: 'default' | 'lg';
  onNavigate?: () => void;
}) {
  return (
    <nav
      aria-label={locale === 'cn' ? '文档分区' : 'Docs sections'}
      className={cn(
        'grid grid-cols-2 gap-1 rounded-lg border border-border/60 bg-muted/40 p-1',
        className
      )}
      data-slot="docs-lane-switcher"
    >
      {DOCS_LANES.map((item) => {
        const active = item.id === lane;

        return (
          <Link
            key={item.id}
            aria-current={active ? 'true' : undefined}
            className={cn(
              'flex items-center justify-center rounded-md border px-2 whitespace-nowrap transition-colors',
              size === 'lg' ? 'h-9 text-sm' : 'h-7 text-xs',
              active
                ? 'border-border/60 bg-background font-medium text-foreground shadow-2xs'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
            data-state={active ? 'active' : 'inactive'}
            href={hrefWithLocale(item.href, locale)}
            onClick={onNavigate}
          >
            {locale === 'cn' ? item.labelCn : item.label}
          </Link>
        );
      })}
    </nav>
  );
}
