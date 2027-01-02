'use client';

import { ArrowLeftIcon, ArrowRightIcon } from 'lucide-react';
import * as React from 'react';

import { cn } from '@/lib/utils';

function getScrollColumns(el: HTMLDivElement) {
  let stickyWidth = 0;
  const columns: Array<{ left: number; right: number }> = [];

  for (const th of el.querySelectorAll<HTMLTableCellElement>(
    'thead > tr:first-child > th'
  )) {
    if (getComputedStyle(th).position === 'sticky') {
      stickyWidth += th.offsetWidth;
    } else {
      columns.push({
        left: th.offsetLeft,
        right: th.offsetLeft + th.offsetWidth,
      });
    }
  }

  return { columns, stickyWidth };
}

export function ScrollFade({
  children,
  className,
  hint,
  leftHint,
  stickyHeader,
}: {
  children: React.ReactNode;
  hint: string;
  leftHint: string;
  className?: string;
  stickyHeader?: React.ReactNode;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const headerScrollRef = React.useRef<HTMLDivElement>(null);
  const [{ canScrollLeft, canScrollRight, stickyWidth }, setScrollState] =
    React.useState({
      canScrollLeft: false,
      canScrollRight: false,
      stickyWidth: 0,
    });

  const measure = React.useCallback(() => {
    const el = scrollRef.current;

    if (!el) return;

    const headerEl = headerScrollRef.current;
    const { stickyWidth: nextStickyWidth } = getScrollColumns(headerEl ?? el);

    el.style.scrollPaddingLeft =
      nextStickyWidth > 0 ? `${nextStickyWidth}px` : '';

    if (headerEl && Math.abs(headerEl.scrollLeft - el.scrollLeft) > 0.5) {
      headerEl.scrollLeft = el.scrollLeft;
    }

    const nextLeft = el.scrollLeft > 1;
    const nextRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;

    setScrollState((prev) =>
      prev.canScrollLeft === nextLeft &&
      prev.canScrollRight === nextRight &&
      prev.stickyWidth === nextStickyWidth
        ? prev
        : {
            canScrollLeft: nextLeft,
            canScrollRight: nextRight,
            stickyWidth: nextStickyWidth,
          }
    );
  }, []);

  React.useEffect(() => {
    const el = scrollRef.current;
    const headerEl = headerScrollRef.current;
    const observer = new ResizeObserver(measure);

    measure();
    if (el) observer.observe(el);
    if (el?.firstElementChild) observer.observe(el.firstElementChild);
    if (headerEl) observer.observe(headerEl);

    return () => {
      observer.disconnect();
    };
  }, [measure]);

  const handleHeaderScroll = React.useCallback(() => {
    const el = scrollRef.current;
    const headerEl = headerScrollRef.current;

    if (!el || !headerEl) return;

    if (Math.abs(el.scrollLeft - headerEl.scrollLeft) > 0.5) {
      el.scrollLeft = headerEl.scrollLeft;
    }
    measure();
  }, [measure]);

  const scrollStep = (direction: -1 | 1) => {
    const el = scrollRef.current;

    if (!el) return;

    const { columns, stickyWidth: currentSticky } = getScrollColumns(
      headerScrollRef.current ?? el
    );
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const trackWidth = Math.max(200, el.clientWidth - currentSticky);

    if (direction === 1) {
      const nextCol = columns.find(
        (col) => col.right > el.scrollLeft + el.clientWidth + 2
      );
      const fallback = el.scrollLeft + trackWidth;
      const candidate = nextCol ? nextCol.left - currentSticky : fallback;

      el.scrollTo({
        left: Math.min(
          maxScroll,
          candidate > el.scrollLeft + 2 ? candidate : fallback
        ),
      });

      return;
    }

    const hiddenCol = [...columns]
      .reverse()
      .find((col) => col.left < el.scrollLeft + currentSticky - 2);
    let target = Math.max(0, el.scrollLeft - trackWidth);

    if (hiddenCol) {
      const pageStart =
        columns.find((col) => col.left >= hiddenCol.right - trackWidth - 2) ??
        hiddenCol;
      const snapped = Math.max(0, pageStart.left - currentSticky);

      target =
        snapped < el.scrollLeft - 2
          ? snapped
          : Math.max(0, hiddenCol.left - currentSticky);
    }

    el.scrollTo({ left: target });
  };

  const arrowBtn =
    'extend-touch-target flex size-6 cursor-pointer items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
  const arrowPos = stickyHeader ? 'top-1/2 -translate-y-1/2' : 'top-2';
  const arrows = (
    <>
      {canScrollLeft && (
        <button
          aria-label={leftHint}
          className={cn(arrowBtn, 'absolute z-30 -translate-x-1/2', arrowPos)}
          style={{ left: stickyWidth }}
          title={leftHint}
          type="button"
          onClick={() => scrollStep(-1)}
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
        </button>
      )}
      {canScrollRight && (
        <button
          aria-label={hint}
          className={cn(
            arrowBtn,
            'absolute right-0 z-30 translate-x-1/2',
            arrowPos
          )}
          title={hint}
          type="button"
          onClick={() => scrollStep(1)}
        >
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </button>
      )}
    </>
  );

  return (
    <div className={cn('relative min-w-0', className)}>
      {stickyHeader && (
        <div className="sticky top-(--header-height) z-20 bg-background">
          <div className="rounded-t-xl border border-b-0 bg-card">
            <div
              ref={headerScrollRef}
              aria-hidden="true"
              className="@container no-scrollbar overflow-x-auto rounded-t-[calc(var(--radius-xl)-1px)]"
              onScroll={handleHeaderScroll}
            >
              {stickyHeader}
            </div>
          </div>
          {arrows}
        </div>
      )}
      <div
        ref={scrollRef}
        className={cn(
          '@container relative overflow-x-auto bg-card motion-safe:scroll-smooth',
          stickyHeader ? 'rounded-b-xl border border-t-0' : 'rounded-xl border',
          stickyWidth > 0 && 'snap-x snap-mandatory'
        )}
        style={stickyWidth > 0 ? { scrollPaddingLeft: stickyWidth } : undefined}
        onScroll={measure}
      >
        {children}
      </div>
      {!stickyHeader && arrows}
    </div>
  );
}
