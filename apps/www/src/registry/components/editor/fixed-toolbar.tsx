'use client';

import { cn } from 'cn';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { useComposedRef } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Toolbar } from '@/registry/components/editor/toolbar';
import {
  getOwnerWindow,
  useToolbarKeyboardShortcut,
} from '@/registry/components/editor/toolbar-overlay';

function syncObservedChildren(
  toolbar: HTMLDivElement,
  resizeObserver: ResizeObserver,
  observedChildren: Set<Element>
) {
  for (const child of toolbar.children) {
    if (!observedChildren.has(child)) {
      observedChildren.add(child);
      resizeObserver.observe(child);
    }
  }
  for (const child of observedChildren) {
    if (child.parentElement !== toolbar) {
      observedChildren.delete(child);
      resizeObserver.unobserve(child);
    }
  }
}

export function FixedToolbar({
  'aria-label': ariaLabel = 'Formatting toolbar',
  children,
  className,
  ref,
  ...props
}: Omit<React.ComponentProps<typeof Toolbar>, 'children'> & {
  children?: React.ReactNode;
}) {
  const [toolbar, setToolbar] = React.useState<HTMLDivElement | null>(null);
  const toolbarRef = useComposedRef(ref, setToolbar);
  const [overflow, setOverflow] = React.useState({ end: false, start: false });
  const [overlayOpen, setOverlayOpen] = React.useState(false);

  useToolbarKeyboardShortcut(toolbar, 'fixed', { overlayOpen });

  React.useEffect(() => {
    if (!toolbar) return undefined;

    const ownerWindow = getOwnerWindow(toolbar);

    // RTL scrollLeft runs from 0 down to -max, so the distance from the start
    // edge is its absolute value in both directions.
    const measure = () => {
      const afterStyle = ownerWindow?.getComputedStyle(toolbar, '::after');
      const spacerWidth =
        afterStyle &&
        afterStyle.content !== '' &&
        afterStyle.content !== 'none' &&
        afterStyle.display !== 'none'
          ? Number.parseFloat(afterStyle.width) || 0
          : 0;
      const contentWidth = toolbar.scrollWidth - spacerWidth;
      if (contentWidth <= toolbar.clientWidth + 1) {
        setOverflow((current) =>
          current.start || current.end ? { end: false, start: false } : current
        );
        return;
      }

      const max = toolbar.scrollWidth - toolbar.clientWidth;
      const offset = Math.abs(toolbar.scrollLeft);
      const start = offset > 1;
      const end = max - offset > 1;

      setOverflow((current) =>
        current.start === start && current.end === end
          ? current
          : { end, start }
      );
    };
    const onWheel = (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        Math.abs(event.deltaY) <= Math.abs(event.deltaX) ||
        toolbar.scrollWidth <= toolbar.clientWidth
      ) {
        return;
      }

      const max = toolbar.scrollWidth - toolbar.clientWidth;
      const offset = Math.abs(toolbar.scrollLeft);

      if (event.deltaY > 0 ? max - offset <= 1 : offset <= 1) return;

      event.preventDefault();
      const delta =
        event.deltaMode === (ownerWindow?.WheelEvent.DOM_DELTA_LINE ?? 1)
          ? event.deltaY * 16
          : event.deltaY;
      toolbar.scrollBy({
        left:
          ownerWindow?.getComputedStyle(toolbar).direction === 'rtl'
            ? -delta
            : delta,
      });
    };

    // The toolbar box keeps its size when buttons mount or grow, so watch the
    // content as well as the box.
    const observedChildren = new Set<Element>();
    const resizeObserver = new ResizeObserver(measure);

    resizeObserver.observe(toolbar);
    syncObservedChildren(toolbar, resizeObserver, observedChildren);
    const mutationObserver = new MutationObserver(() => {
      syncObservedChildren(toolbar, resizeObserver, observedChildren);
      measure();
    });
    mutationObserver.observe(toolbar, { childList: true, subtree: true });
    toolbar.addEventListener('scroll', measure, { passive: true });
    toolbar.addEventListener('wheel', onWheel, { passive: false });
    measure();

    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      toolbar.removeEventListener('scroll', measure);
      toolbar.removeEventListener('wheel', onWheel);
    };
  }, [toolbar]);

  const scrollToward = (side: 'end' | 'start') => {
    if (!toolbar) return;

    const rtl =
      getOwnerWindow(toolbar)?.getComputedStyle(toolbar).direction === 'rtl';
    const distance = toolbar.clientWidth * 0.75;
    toolbar.scrollBy({
      behavior: 'smooth',
      left: (side === 'end') === rtl ? -distance : distance,
    });
  };

  const hasOverflow = overflow.start || overflow.end;

  return (
    // z-50 keeps the toolbar above Base UI modal menu backdrops so touch swipes reach it while staying below Find's z-60.
    <Toolbar
      data-editor-keep-selection-visible=""
      aria-label={ariaLabel}
      {...props}
      onOverlayOpenChange={(nextOpen) => {
        setOverlayOpen(nextOpen);
        props.onOverlayOpenChange?.(nextOpen);
      }}
      ref={toolbarRef}
      className={cn(
        'no-scrollbar z-50 w-full shrink-0 justify-between overflow-x-auto rounded-t-lg border-b border-b-border bg-background p-1 print:hidden',
        // after:self-stretch gives the empty spacer non-zero height so Gecko
        // includes it in scrollWidth and scrolls the last control past the end stepper.
        hasOverflow &&
          'after:block after:w-14 after:shrink-0 after:self-stretch after:content-[""] pointer-coarse:after:hidden',
        className
      )}
      data-slot="fixed-toolbar"
    >
      {/* One sticky layer the width of the visible toolbar, with negative
          inline margins so it adds nothing to scrollWidth. */}
      {hasOverflow && (
        <div className="pointer-events-none sticky -start-1 z-10 -my-1 -ms-1 -me-[calc(100%+0.25rem)] flex w-[calc(100%+0.5rem)] shrink-0 self-stretch">
          {overflow.start && (
            <div
              className="w-6 bg-linear-to-r from-background via-background/80 to-transparent [&:dir(rtl)]:bg-linear-to-l"
              data-slot="fixed-toolbar-fade-start"
            />
          )}
          <div
            className={cn(
              'ms-auto flex items-center bg-linear-to-l from-background via-70% via-background/95 to-transparent pe-1 [&:dir(rtl)]:bg-linear-to-r',
              overflow.end ? 'ps-6' : 'ps-3 pointer-coarse:hidden'
            )}
            data-slot="fixed-toolbar-scroll-controls"
          >
            {overflow.start && (
              <Button
                className="pointer-events-auto text-muted-foreground pointer-coarse:hidden"
                aria-label="Scroll toolbar to start"
                data-toolbar-scroll-control=""
                size="icon-sm"
                tabIndex={-1}
                type="button"
                variant="ghost"
                onClick={() => scrollToward('start')}
                onMouseDown={(event) => event.preventDefault()}
              >
                <ChevronLeftIcon className="[&:dir(rtl)]:rotate-180" />
              </Button>
            )}
            {overflow.end && (
              <Button
                className="pointer-events-auto text-muted-foreground pointer-coarse:hidden"
                aria-label="Scroll toolbar to end"
                data-toolbar-scroll-control=""
                size="icon-sm"
                tabIndex={-1}
                type="button"
                variant="ghost"
                onClick={() => scrollToward('end')}
                onMouseDown={(event) => event.preventDefault()}
              >
                <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />
              </Button>
            )}
          </div>
        </div>
      )}
      {children}
    </Toolbar>
  );
}
