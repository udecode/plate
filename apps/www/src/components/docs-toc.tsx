'use client';

import { IconMenu3 } from '@tabler/icons-react';
import { ArrowUpIcon, FileTextIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

function useActiveItem(itemIds: string[]) {
  const [activeId, setActiveId] = React.useState<string | null>(null);

  React.useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActiveId(entry.target.id);
          }
        }
      },
      { rootMargin: '0% 0% -80% 0%' }
    );

    for (const id of itemIds ?? []) {
      const element = document.getElementById(id);
      if (element) {
        observer.observe(element);
      }
    }

    return () => {
      observer.disconnect();
    };
  }, [itemIds]);

  return activeId;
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

export function DocsTableOfContents({
  className,
  slug,
  toc,
  variant = 'list',
}: {
  toc: Array<{
    depth: number;
    url: string;
    title?: React.ReactNode;
  }>;
  className?: string;
  slug?: string;
  variant?: 'dropdown' | 'list';
}) {
  const [open, setOpen] = React.useState(false);
  const visibleToc = React.useMemo(
    () => toc.filter((item) => item.depth <= 3),
    [toc]
  );
  const itemIds = React.useMemo(
    () => visibleToc.map((item) => item.url.replace('#', '')),
    [visibleToc]
  );
  const activeHeading = useActiveItem(itemIds);

  if (variant === 'dropdown') {
    if (!visibleToc.length) return null;

    return (
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="outline"
            className={cn('h-8 md:h-7', className)}
          >
            <IconMenu3 /> On This Page
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="no-scrollbar max-h-[70svh]"
          align="start"
        >
          {visibleToc.map((item) => (
            <DropdownMenuItem
              key={item.url}
              asChild
              className="data-[depth=3]:pl-6"
              onClick={() => {
                setOpen(false);
              }}
              data-depth={item.depth}
            >
              <a href={item.url}>{item.title}</a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  const markdownHref = slug ? `${slug}.md` : undefined;

  return (
    <nav
      aria-label="On this page"
      className={cn('flex flex-col gap-4 text-sm', className)}
    >
      {visibleToc.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="font-mono text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
            On This Page
          </p>
          <div className="flex flex-col border-l border-border/60">
            {visibleToc.map((item) => (
              <a
                key={item.url}
                className="-ml-px border-l border-transparent py-1 pl-3 text-[0.8rem] leading-snug text-muted-foreground no-underline transition-colors hover:border-foreground/30 hover:text-foreground data-[active=true]:border-foreground data-[active=true]:font-medium data-[active=true]:text-foreground data-[depth=3]:pl-6"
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

      <div className="flex flex-col gap-2 border-t border-border/60 pt-4 text-[13px] text-muted-foreground">
        {markdownHref ? (
          <a
            className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
            href={markdownHref}
            rel="noreferrer"
            target="_blank"
          >
            <FileTextIcon className="size-3.5" />
            <span>Open as Markdown</span>
          </a>
        ) : null}
        <button
          className="inline-flex w-fit cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground"
          type="button"
          onClick={scrollToTop}
        >
          <ArrowUpIcon className="size-3.5" />
          <span>Scroll to top</span>
        </button>
      </div>
    </nav>
  );
}
