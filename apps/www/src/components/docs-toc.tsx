'use client';

import { IconMenu3 } from '@tabler/icons-react';
import { ArrowUpIcon, ChevronDownIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

const i18n = {
  cn: {
    onThisPage: '本页目录',
    scrollToTop: '回到顶部',
  },
  en: {
    onThisPage: 'On This Page',
    scrollToTop: 'Scroll to top',
  },
} as const;

const HEADING_TOP_OFFSET_PX = 128;
const SCROLL_TO_TOP_THRESHOLD_PX = 400;

function useScrolledPast(thresholdPx: number) {
  const [scrolledPast, setScrolledPast] = React.useState(false);

  React.useEffect(() => {
    let frame = 0;

    const update = () => {
      frame = 0;
      setScrolledPast(window.scrollY > thresholdPx);
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(update);
    };

    update();
    window.addEventListener('scroll', schedule, { passive: true });

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
    };
  }, [thresholdPx]);

  return scrolledPast;
}

function useActiveItem(itemIds: string[]) {
  const [activeId, setActiveId] = React.useState<string | null>(
    itemIds[0] ?? null
  );

  React.useEffect(() => {
    if (itemIds.length === 0) return undefined;

    let frame = 0;

    const updateActive = () => {
      frame = 0;
      const hashId = window.location.hash.replace(/^#/, '');
      const isAtPageBottom =
        document.documentElement.scrollHeight > window.innerHeight + 2 &&
        window.innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 2;
      let nextActive: string | null = null;

      if (isAtPageBottom) {
        nextActive = itemIds.at(-1) ?? null;
      } else {
        for (const id of itemIds) {
          const el = document.getElementById(id);
          if (!el) continue;

          if (el.getBoundingClientRect().top <= HEADING_TOP_OFFSET_PX) {
            nextActive = id;
          } else {
            break;
          }
        }
      }

      if (!nextActive && hashId && itemIds.includes(hashId)) {
        nextActive = hashId;
      }

      setActiveId(nextActive ?? itemIds[0] ?? null);
    };

    const scheduleUpdate = () => {
      if (frame) return;
      frame = requestAnimationFrame(updateActive);
    };

    scheduleUpdate();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('hashchange', scheduleUpdate);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('hashchange', scheduleUpdate);
    };
  }, [itemIds]);

  if (itemIds.length === 0) return null;

  return activeId && itemIds.includes(activeId) ? activeId : itemIds[0];
}

function scrollToTop() {
  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  window.scrollTo({
    behavior: prefersReduced ? 'auto' : 'smooth',
    top: 0,
  });
}

function MobileTocScrollList({
  activeHeading,
  onSelect,
  visibleToc,
}: {
  activeHeading: string | null;
  onSelect: () => void;
  visibleToc: Array<{
    depth: number;
    url: string;
    title?: React.ReactNode;
  }>;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [hasMoreBelow, setHasMoreBelow] = React.useState(false);

  const measure = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    const next =
      el.scrollHeight - el.clientHeight > 2 &&
      el.scrollTop + el.clientHeight < el.scrollHeight - 2;

    setHasMoreBelow((prev) => (prev === next ? prev : next));
  }, []);

  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, [measure]);

  return (
    <div className="relative">
      <div
        ref={scrollRef}
        className="max-h-[min(56dvh,calc(var(--radix-dropdown-menu-content-available-height)-0.5rem))] overflow-y-auto overscroll-contain p-1"
        onScroll={measure}
      >
        {visibleToc.map((item) => (
          <DropdownMenuItem
            key={item.url}
            asChild
            className="min-h-10 px-3 py-2 text-base leading-snug font-normal whitespace-normal data-[active=true]:font-medium data-[depth=3]:pl-6 sm:min-h-8 sm:px-2 sm:py-1.5 sm:text-sm"
            data-active={item.url === `#${activeHeading}`}
            data-depth={item.depth}
            onClick={onSelect}
          >
            <a href={item.url}>{item.title}</a>
          </DropdownMenuItem>
        ))}
      </div>
      {hasMoreBelow ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 flex h-10 items-end justify-center bg-linear-to-t from-popover via-popover/90 to-transparent pb-1.5"
        >
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </div>
      ) : null}
    </div>
  );
}

export function DocsTableOfContents({
  className,
  toc,
  variant = 'list',
}: {
  toc: Array<{
    depth: number;
    url: string;
    title?: React.ReactNode;
  }>;
  className?: string;
  variant?: 'dropdown' | 'list';
}) {
  const [open, setOpen] = React.useState(false);
  const navRef = React.useRef<HTMLElement>(null);
  const visibleToc = React.useMemo(
    () => toc.filter((item) => item.depth <= 3),
    [toc]
  );
  const itemIds = React.useMemo(
    () => visibleToc.map((item) => item.url.replace('#', '')),
    [visibleToc]
  );
  const activeHeading = useActiveItem(itemIds);
  const showScrollToTop = useScrolledPast(SCROLL_TO_TOP_THRESHOLD_PX);

  React.useEffect(() => {
    if (variant !== 'list' || !activeHeading) return;

    const nav = navRef.current;
    const container = nav?.closest('aside');
    const activeLink = nav?.querySelector<HTMLElement>('[data-active="true"]');

    if (!container || !activeLink) return;

    const containerRect = container.getBoundingClientRect();
    const linkRect = activeLink.getBoundingClientRect();
    const padding = 48;

    if (linkRect.top < containerRect.top + padding) {
      container.scrollTop -= containerRect.top + padding - linkRect.top;
    } else if (linkRect.bottom > containerRect.bottom - padding) {
      container.scrollTop += linkRect.bottom - (containerRect.bottom - padding);
    }
  }, [activeHeading, variant]);

  const locale = useLocale();
  const content = i18n[locale];

  if (variant === 'dropdown') {
    if (!visibleToc.length) return null;

    return (
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="secondary"
            className={cn(
              'extend-touch-target h-8 shadow-none md:h-7 md:text-[0.8rem]',
              className
            )}
          >
            <IconMenu3 /> {content.onThisPage}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-56 max-w-[calc(100vw-2rem)] animate-none! overflow-hidden rounded-lg p-0 shadow-none sm:w-auto sm:min-w-44"
          collisionPadding={16}
        >
          <MobileTocScrollList
            activeHeading={activeHeading}
            onSelect={() => {
              setOpen(false);
            }}
            visibleToc={visibleToc}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  if (visibleToc.length === 0 && !showScrollToTop) return null;

  return (
    <nav
      ref={navRef}
      aria-label={content.onThisPage}
      className={cn('flex flex-col gap-4 text-sm', className)}
    >
      {visibleToc.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="font-mono text-xs font-medium tracking-[0.06em] text-muted-foreground uppercase">
            {content.onThisPage}
          </p>
          <div className="flex flex-col border-l border-border/60">
            {visibleToc.map((item) => (
              <a
                key={item.url}
                className="-ml-px rounded-r-sm border-l-2 border-transparent py-1 pl-3 text-[0.8rem] leading-snug [overflow-wrap:anywhere] text-muted-foreground no-underline transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[active=true]:border-foreground data-[active=true]:font-medium data-[active=true]:text-foreground data-[depth=3]:pl-6"
                data-active={item.url === `#${activeHeading}`}
                data-depth={item.depth}
                href={item.url}
              >
                {item.title}
              </a>
            ))}
          </div>
        </div>
      ) : null}

      {showScrollToTop ? (
        <div
          className={cn(
            'flex flex-col gap-2 text-[13px] text-muted-foreground',
            visibleToc.length > 0 && 'border-t border-border/60 pt-4'
          )}
        >
          <button
            className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-sm transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            type="button"
            onClick={scrollToTop}
          >
            <ArrowUpIcon className="size-3.5" />
            <span>{content.scrollToTop}</span>
          </button>
        </div>
      ) : null}
    </nav>
  );
}
