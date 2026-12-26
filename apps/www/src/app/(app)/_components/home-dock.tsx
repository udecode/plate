'use client';

import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import * as React from 'react';

import { cn } from '@/lib/utils';

import {
  HOME_OVERVIEW,
  HOME_PRO_APPS,
  HOME_STARTERS,
  type HomeApp,
  type HomeAppId,
  HomeAppMark,
  type HomeLocale,
  HomeProBadge,
  isHomeProApp,
} from './home-apps';

const TABLIST_LABEL = { cn: '首页演示', en: 'Homepage demos' } as const;

const FREE_APPS: readonly HomeApp[] = [HOME_OVERVIEW, ...HOME_STARTERS];

const EDGE_LABEL = {
  end: { cn: '更多演示', en: 'More demos' },
  start: { cn: '返回前面的演示', en: 'Previous demos' },
} as const;

/** Width in px of the `w-8` edge control on an overflowing strip. */
const EDGE_WIDTH = 32;

function DockButton({
  active,
  app,
  locale,
  onSelect,
}: {
  active: boolean;
  app: HomeApp;
  locale: HomeLocale;
  onSelect: (id: HomeAppId) => void;
}) {
  const label = app.label[locale];
  const pro = isHomeProApp(app.id);

  return (
    <button
      aria-label={label}
      aria-selected={active}
      className={cn(
        'group/dock relative flex min-h-11 w-14 shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-[10px] px-1 pt-1.5 pb-2.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none max-sm:first:snap-start max-sm:last:snap-end md:w-[4.125rem] md:pt-2 lg:w-[4.75rem] lg:px-1.5',
        pro ? 'max-sm:w-[calc(17.5%-0.45rem)]' : 'max-sm:w-[calc(20%-0.5rem)]',
        active
          ? 'bg-muted text-foreground'
          : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground active:bg-muted'
      )}
      data-active={active ? 'true' : undefined}
      data-app={app.id}
      role="tab"
      title={label}
      type="button"
      onClick={() => onSelect(app.id)}
    >
      <span className="flex size-[22px] items-center justify-center transition-transform duration-150 group-hover/dock:-translate-y-0.5 motion-reduce:transition-none md:size-6">
        <HomeAppMark
          className={pro ? 'size-[22px] md:size-6' : 'size-5 md:size-[22px]'}
          id={app.id}
        />
      </span>
      <span
        className={cn(
          'text-[11px] leading-none font-medium tracking-tight whitespace-nowrap md:text-xs',
          pro && !active && 'text-foreground/85'
        )}
      >
        {label}
      </span>
      <span
        aria-hidden
        className={cn(
          'absolute bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-foreground transition-opacity duration-150 motion-reduce:transition-none',
          active ? 'opacity-100' : 'opacity-0'
        )}
      />
    </button>
  );
}

/** Covers the tab the strip would cut in half and pages to the hidden ones. */
function DockEdge({
  className,
  locale,
  side,
  onClick,
}: {
  locale: HomeLocale;
  side: 'end' | 'start';
  onClick: () => void;
  className?: string;
}) {
  const Icon = side === 'end' ? ChevronRightIcon : ChevronLeftIcon;

  return (
    <button
      aria-label={EDGE_LABEL[side][locale]}
      className={cn(
        'absolute inset-y-0 z-10 flex w-8 cursor-pointer items-center justify-center from-background from-80% to-transparent text-muted-foreground transition-colors duration-150 hover:text-foreground active:text-foreground motion-reduce:transition-none',
        side === 'end' ? 'right-0 bg-linear-to-l' : 'left-0 bg-linear-to-r',
        className
      )}
      data-slot={`home-dock-${side}`}
      // Keyboard users reach every tab directly, so this is a pointer shortcut.
      tabIndex={-1}
      type="button"
      onClick={onClick}
    >
      <Icon className="size-4" />
    </button>
  );
}

/**
 * A pill of labelled tabs. Phones have no room for all ten, so the strip rests
 * on one of two pages of five whole tabs beside an edge control.
 * Floats only over the overview; an open app keeps it in flow below the stage
 * frame so it never covers editor chrome, composers, or the Pro bridge.
 */
export function HomeDock({
  active,
  locale,
  onSelect,
}: {
  active: HomeAppId;
  locale: HomeLocale;
  onSelect: (id: HomeAppId) => void;
}) {
  const listRef = React.useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = React.useState({
    end: false,
    measured: false,
    start: false,
  });

  React.useEffect(() => {
    const el = listRef.current;

    if (!el) return undefined;

    const measure = () => {
      const max = el.scrollWidth - el.clientWidth;
      const offset = Math.abs(el.scrollLeft);
      const start = offset > 1;
      const end = max - offset > 1;

      setHidden((current) =>
        current.measured && current.start === start && current.end === end
          ? current
          : { end, measured: true, start }
      );
    };

    const observer = new ResizeObserver(measure);

    observer.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    measure();

    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, []);

  React.useEffect(() => {
    const list = listRef.current;
    const tab = list?.querySelector<HTMLElement>(`[data-app="${active}"]`);

    if (!list || !tab) return;

    const onFirstPage =
      tab.offsetLeft + tab.offsetWidth <= list.clientWidth - EDGE_WIDTH;

    // scrollIntoView would also scroll the page to the dock.
    list.scrollTo({ left: onFirstPage ? 0 : list.scrollWidth });
  }, [active]);

  const page = (direction: -1 | 1) => {
    const list = listRef.current;

    list?.scrollBy({ left: direction * list.clientWidth });
  };

  return (
    <nav
      className={cn(
        'pointer-events-none mt-3 flex justify-center lg:mt-4 lg:px-2',
        active === 'overview' &&
          'sticky bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40'
      )}
      data-slot="home-dock"
    >
      <div className="pointer-events-auto relative max-w-full overflow-hidden rounded-[18px] border bg-background shadow-[0_8px_30px_-12px_rgb(0_0_0/0.25),0_2px_6px_-2px_rgb(0_0_0/0.08)] dark:shadow-[0_8px_30px_-12px_rgb(0_0_0/0.8)]">
        <div
          ref={listRef}
          aria-label={TABLIST_LABEL[locale]}
          className="relative no-scrollbar flex snap-x snap-mandatory scroll-px-1 flex-nowrap items-center gap-0.5 overflow-x-auto overscroll-x-contain scroll-smooth p-1 motion-reduce:scroll-auto lg:gap-1 lg:p-1.5"
          role="tablist"
        >
          {FREE_APPS.map((app) => (
            <DockButton
              key={app.id}
              active={active === app.id}
              app={app}
              locale={locale}
              onSelect={onSelect}
            />
          ))}
          <span
            aria-hidden
            className="flex shrink-0 items-center gap-1 pl-0.5 sm:mx-0.5 sm:gap-1.5"
          >
            <span className="h-5 w-px bg-border md:h-6" />
            <HomeProBadge className="bg-muted/60 px-1 text-[9.5px] sm:px-1.5 sm:text-[10px]" />
          </span>
          {HOME_PRO_APPS.map((app) => (
            <DockButton
              key={app.id}
              active={active === app.id}
              app={app}
              locale={locale}
              onSelect={onSelect}
            />
          ))}
        </div>
        {hidden.start && (
          <DockEdge locale={locale} side="start" onClick={() => page(-1)} />
        )}
        {(hidden.end || !hidden.measured) && (
          <DockEdge
            className={!hidden.measured ? 'sm:hidden' : undefined}
            locale={locale}
            side="end"
            onClick={() => page(1)}
          />
        )}
      </div>
    </nav>
  );
}
