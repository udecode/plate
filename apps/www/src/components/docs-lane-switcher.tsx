'use client';

import {
  BookOpenIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  Code2Icon,
  LayersIcon,
  PuzzleIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import type { DocsSidebarLane } from '@/lib/docs-sidebar';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

const DOCS_LANES = [
  {
    description: 'Guides, concepts, agents',
    descriptionCn: '指南、概念与智能体',
    href: '/docs',
    icon: BookOpenIcon,
    id: 'docs',
    label: 'Docs',
    labelCn: '文档',
  },
  {
    description: 'Headless editor features',
    descriptionCn: '无头编辑器功能插件',
    href: '/docs/plugins',
    icon: PuzzleIcon,
    id: 'plugins',
    label: 'Plugins',
    labelCn: '插件',
  },
  {
    description: 'Copied Plate UI registry',
    descriptionCn: '可复制的 Plate UI 组件',
    href: '/docs/components',
    icon: LayersIcon,
    id: 'components',
    label: 'Components',
    labelCn: '组件',
  },
  {
    description: 'Core, hooks, and transforms',
    descriptionCn: '核心、Hooks 与文档 API',
    href: '/docs/api',
    icon: Code2Icon,
    id: 'api',
    label: 'API',
    labelCn: 'API',
  },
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
  const [open, setOpen] = React.useState(false);
  const listId = React.useId();
  const active = DOCS_LANES.find((item) => item.id === lane) ?? DOCS_LANES[0];
  const ActiveIcon = active.icon;
  const lg = size === 'lg';

  const trigger = (
    <button
      aria-label={locale === 'cn' ? '切换文档分区' : 'Switch docs section'}
      className={cn(
        'flex w-full shrink-0 items-center gap-2 rounded-lg border border-border/70 bg-background px-2.5 text-left transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
        lg ? 'h-11 text-base' : 'h-9 text-[13px]',
        !lg && className
      )}
      data-slot="docs-lane-switcher"
      type="button"
      {...(lg && {
        'aria-controls': listId,
        'aria-expanded': open,
        'data-state': open ? 'open' : 'closed',
        onClick: () => setOpen((value) => !value),
      })}
    >
      <ActiveIcon
        aria-hidden
        className={cn(
          'shrink-0 text-muted-foreground',
          lg ? 'size-4' : 'size-3.5'
        )}
      />
      <span className="truncate font-medium text-foreground">
        {locale === 'cn' ? active.labelCn : active.label}
      </span>
      <ChevronsUpDownIcon
        aria-hidden
        className="ml-auto size-3.5 shrink-0 text-muted-foreground"
      />
    </button>
  );

  const options = DOCS_LANES.map((item) => {
    const selected = item.id === active.id;
    const Icon = item.icon;

    return (
      <Link
        key={item.id}
        aria-current={selected ? 'page' : undefined}
        className={cn(
          'flex items-start gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none',
          selected && 'bg-accent/60'
        )}
        data-slot="docs-lane-option"
        data-state={selected ? 'active' : 'inactive'}
        href={hrefWithLocale(item.href, locale)}
        onClick={() => {
          setOpen(false);
          onNavigate?.();
        }}
      >
        <Icon
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              'truncate font-medium text-foreground',
              lg ? 'text-base' : 'text-[13px]'
            )}
          >
            {locale === 'cn' ? item.labelCn : item.label}
          </span>
          <span
            className={cn(
              'truncate text-muted-foreground',
              lg ? 'text-sm' : 'text-xs'
            )}
          >
            {locale === 'cn' ? item.descriptionCn : item.description}
          </span>
        </span>
        {selected ? (
          <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        ) : null}
      </Link>
    );
  });

  // MobileNav already renders inside a Radix Popover, so the large variant
  // expands inline instead of nesting a second portal.
  if (lg) {
    return (
      <div className={cn('flex shrink-0 flex-col gap-1', className)}>
        {trigger}
        {open ? (
          <nav
            aria-label={locale === 'cn' ? '文档分区' : 'Docs sections'}
            className="flex flex-col gap-0.5 rounded-lg border border-border/70 bg-background p-1"
            id={listId}
          >
            {options}
          </nav>
        ) : null}
      </div>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-64 min-w-(--radix-popover-trigger-width) p-1"
        sideOffset={6}
      >
        <nav
          aria-label={locale === 'cn' ? '文档分区' : 'Docs sections'}
          className="flex flex-col gap-0.5"
        >
          {options}
        </nav>
      </PopoverContent>
    </Popover>
  );
}
