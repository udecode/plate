'use client';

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
  isHomeProApp,
} from './home-apps';

const TABLIST_LABEL = { cn: '首页演示', en: 'Homepage demos' } as const;

const FREE_APPS: readonly HomeApp[] = [HOME_OVERVIEW, ...HOME_STARTERS];

/** Width in px of the 1.5rem edge fade on an overflowing strip. */
const EDGE_FADE = 24;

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
        'group/dock relative flex min-h-11 w-16 shrink-0 cursor-pointer snap-start flex-col items-center justify-center gap-1 rounded-[10px] px-1 pt-1.5 pb-2 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none md:w-[4.125rem] md:pt-2 md:pb-2.5 lg:w-[4.75rem] lg:px-1.5',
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
          'absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 rounded-full bg-foreground transition-opacity duration-150 motion-reduce:transition-none md:bottom-1',
          active ? 'opacity-100' : 'opacity-0'
        )}
      />
    </button>
  );
}

/**
 * A pill of labelled tabs that scrolls sideways when it runs out of width.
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
  const [fade, setFade] = React.useState({ end: false, start: false });

  React.useEffect(() => {
    const el = listRef.current;

    if (!el) return undefined;

    const measure = () => {
      const max = el.scrollWidth - el.clientWidth;

      if (max <= 1) {
        setFade((current) =>
          current.start || current.end ? { end: false, start: false } : current
        );

        return;
      }

      const offset = Math.abs(el.scrollLeft);
      const start = offset > 1;
      const end = max - offset > 1;

      setFade((current) =>
        current.start === start && current.end === end
          ? current
          : { end, start }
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
    const tab = list?.querySelector(`[data-app="${active}"]`);

    if (!list || !tab) return;

    const strip = list.getBoundingClientRect();
    const pill = tab.getBoundingClientRect();

    if (
      pill.left >= strip.left + EDGE_FADE &&
      pill.right <= strip.right - EDGE_FADE
    ) {
      return;
    }

    // scrollIntoView would also scroll the page to the dock. Centering keeps
    // the tab clear of the fade wherever the strip snaps.
    list.scrollBy({
      left: pill.left + pill.width / 2 - (strip.left + strip.width / 2),
    });
  }, [active]);

  const maskClass =
    fade.start && fade.end
      ? '[mask-image:linear-gradient(to_right,transparent,black_1.5rem,black_calc(100%-1.5rem),transparent)]'
      : fade.start
        ? '[mask-image:linear-gradient(to_right,transparent,black_1.5rem)]'
        : fade.end
          ? '[mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)]'
          : undefined;

  return (
    <nav
      className={cn(
        'pointer-events-none mt-3 flex justify-center lg:mt-4 lg:px-2',
        active === 'overview' &&
          'sticky bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40'
      )}
      data-slot="home-dock"
    >
      <div className="pointer-events-auto max-w-full overflow-hidden rounded-[18px] border bg-background shadow-[0_8px_30px_-12px_rgb(0_0_0/0.25),0_2px_6px_-2px_rgb(0_0_0/0.08)] dark:shadow-[0_8px_30px_-12px_rgb(0_0_0/0.8)]">
        <div
          ref={listRef}
          aria-label={TABLIST_LABEL[locale]}
          className={cn(
            'no-scrollbar flex snap-x snap-mandatory flex-nowrap items-center gap-0.5 overflow-x-auto scroll-smooth scroll-px-1 p-1 motion-reduce:scroll-auto lg:gap-1 lg:p-1.5',
            maskClass
          )}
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
            className="mx-0.5 h-5 w-px shrink-0 bg-border md:h-6"
          />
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
      </div>
    </nav>
  );
}
