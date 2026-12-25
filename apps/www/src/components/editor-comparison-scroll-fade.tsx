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
  equalColumns = false,
  hint,
  leftHint,
}: {
  children: React.ReactNode;
  hint: string;
  leftHint: string;
  className?: string;
  equalColumns?: boolean;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [{ canScrollLeft, canScrollRight, stickyWidth }, setScrollState] =
    React.useState({
      canScrollLeft: false,
      canScrollRight: false,
      stickyWidth: 0,
    });

  const measure = React.useCallback(() => {
    const el = scrollRef.current;

    if (!el) return;

    const { columns, stickyWidth: nextStickyWidth } = getScrollColumns(el);

    if (equalColumns && columns.length > 0) {
      const trackWidth = el.clientWidth - nextStickyWidth;

      if (trackWidth > 0) {
        const visibleCount = Math.max(
          2,
          Math.min(columns.length, Math.floor(trackWidth / 120))
        );
        el.style.setProperty('--col-w', `${trackWidth / visibleCount}px`);
      }
    }

    el.style.scrollPaddingLeft =
      nextStickyWidth > 0 ? `${nextStickyWidth}px` : '';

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
  }, [equalColumns]);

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

  const scrollStep = (direction: -1 | 1) => {
    const el = scrollRef.current;

    if (!el) return;

    const { columns, stickyWidth: currentSticky } = getScrollColumns(el);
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

  return (
    <div className={cn('relative min-w-0', className)}>
      <div
        ref={scrollRef}
        className={cn(
          'relative overflow-x-auto rounded-xl border bg-card motion-safe:scroll-smooth',
          stickyWidth > 0 && 'snap-x snap-mandatory'
        )}
        style={stickyWidth > 0 ? { scrollPaddingLeft: stickyWidth } : undefined}
        onScroll={measure}
      >
        {children}
      </div>
      {canScrollLeft && (
        <button
          aria-label={leftHint}
          className={cn(arrowBtn, 'absolute top-2 z-30 -translate-x-1/2')}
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
            'absolute top-2 right-0 z-30 translate-x-1/2'
          )}
          title={hint}
          type="button"
          onClick={() => scrollStep(1)}
        >
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  );
}
