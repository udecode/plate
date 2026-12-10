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
        'group/dock relative flex h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[10px] px-1 pt-1 pb-1.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none md:h-auto md:w-[4.75rem] md:shrink-0 md:gap-1 md:px-1.5 md:pt-2 md:pb-2.5',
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
          'absolute bottom-1 left-1/2 hidden size-1 -translate-x-1/2 rounded-full bg-foreground transition-opacity duration-150 motion-reduce:transition-none md:block',
          active ? 'opacity-100' : 'opacity-0'
        )}
      />
    </button>
  );
}

/**
 * One switcher for every home app: a floating pill on desktop (`md+`) and a
 * compact 2-row × 5-column grid on mobile so all 10 apps stay visible without
 * horizontal scroll or clipped labels. Sticky inside the stage wrapper so it
 * leaves cleanly before Capabilities and the footer.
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
  return (
    <nav
      className="pointer-events-none sticky bottom-0 z-40 mt-3 flex justify-center md:bottom-3 md:mt-4"
      data-slot="home-dock"
    >
      <div
        aria-label={TABLIST_LABEL[locale]}
        className="pointer-events-auto grid w-full grid-cols-5 items-center gap-1 border-t bg-background/95 px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-md md:flex md:w-auto md:gap-1 md:rounded-[18px] md:border md:p-1.5 md:shadow-[0_8px_30px_-12px_rgb(0_0_0/0.25),0_2px_6px_-2px_rgb(0_0_0/0.08)] dark:md:shadow-[0_8px_30px_-12px_rgb(0_0_0/0.8)]"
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
    </nav>
  );
}
