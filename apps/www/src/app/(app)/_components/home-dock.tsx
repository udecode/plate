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

const TABLIST_LABEL = { cn: '首页演示', en: 'Homepage showcase' } as const;

const FREE_APPS: readonly HomeApp[] = [HOME_OVERVIEW, ...HOME_STARTERS];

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
        'group/dock relative flex w-[4.25rem] shrink-0 cursor-pointer snap-start flex-col items-center justify-center gap-1 rounded-[10px] px-1 pt-1.5 pb-2 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none md:w-[4.75rem] md:px-1.5 md:pt-2 md:pb-2.5',
        active
          ? 'bg-muted text-foreground'
          : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground active:bg-muted'
      )}
      data-active={active ? 'true' : undefined}
      data-app={app.id}
      role="tab"
      type="button"
      onClick={() => onSelect(app.id)}
    >
      <span className="flex size-5 items-center justify-center transition-transform duration-150 group-hover/dock:-translate-y-0.5 motion-reduce:transition-none md:size-6">
        <HomeAppMark
          className={pro ? 'size-5 md:size-6' : 'size-[19px] md:size-[22px]'}
          id={app.id}
        />
      </span>
      <span
        className={cn(
          'max-w-full truncate text-xs leading-none font-medium tracking-tight md:overflow-visible md:whitespace-nowrap',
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

/**
 * Single-row floating pill switcher across every breakpoint, scrolling
 * horizontally with edge fades when narrower than all 10 apps. Sticky inside
 * the stage wrapper so it leaves cleanly before Capabilities and the footer.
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
      className="pointer-events-none sticky bottom-3 z-40 mt-3 flex justify-center px-2 pb-[env(safe-area-inset-bottom)] md:mt-4 md:pb-0"
      data-slot="home-dock"
    >
      <div className="pointer-events-auto max-w-full overflow-hidden rounded-[18px] border bg-background/95 shadow-[0_8px_30px_-12px_rgb(0_0_0/0.25),0_2px_6px_-2px_rgb(0_0_0/0.08)] backdrop-blur-md dark:shadow-[0_8px_30px_-12px_rgb(0_0_0/0.8)]">
        <div
          ref={listRef}
          aria-label={TABLIST_LABEL[locale]}
          className={cn(
            'no-scrollbar flex flex-nowrap items-center gap-1 overflow-x-auto p-1.5 snap-x snap-mandatory',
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
