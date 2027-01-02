'use client';

import { ArrowRightIcon } from 'lucide-react';
import * as React from 'react';

import { useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

export function MdxTableScroll({ children }: { children: React.ReactNode }) {
  const locale = useLocale();
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = React.useState({
    atEnd: true,
    scrollable: false,
  });

  const measure = React.useCallback(() => {
    const el = scrollRef.current;

    if (!el) return;

    const scrollable = el.scrollWidth - el.clientWidth > 1;
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;

    setOverflow((prev) =>
      prev.scrollable === scrollable && prev.atEnd === atEnd
        ? prev
        : { atEnd, scrollable }
    );
  }, []);

  React.useEffect(() => {
    const el = scrollRef.current;
    const observer = new ResizeObserver(measure);

    measure();

    if (el) observer.observe(el);
    if (el?.firstElementChild) observer.observe(el.firstElementChild);

    return () => {
      observer.disconnect();
    };
  }, [measure]);

  const showCue = overflow.scrollable && !overflow.atEnd;

  return (
    <div className="my-6 w-full min-w-0">
      {overflow.scrollable && (
        <p
          aria-hidden
          className={cn(
            'mb-1.5 flex items-center justify-end gap-1 text-xs text-muted-foreground transition-opacity',
            !showCue && 'invisible opacity-0'
          )}
        >
          {locale === 'cn' ? '滚动' : 'Scroll'}
          <ArrowRightIcon className="size-3" />
        </p>
      )}
      <div className="relative">
        <div
          ref={scrollRef}
          className="w-full overflow-x-auto"
          onScroll={measure}
        >
          {children}
        </div>
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-y-0 right-0 w-10 bg-linear-to-l from-background to-transparent transition-opacity',
            showCue ? 'opacity-100' : 'opacity-0'
          )}
        />
      </div>
    </div>
  );
}
