'use client';

import * as React from 'react';

import type { TemplateAppId } from '@/lib/template-demos';

import { type HomeAppId, isHomeAppId, isHomeProApp } from './home-apps';

const APP_EVENT = 'home-app-change';

const subscribeApp = (onChange: () => void) => {
  window.addEventListener('popstate', onChange);
  window.addEventListener(APP_EVENT, onChange);

  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(APP_EVENT, onChange);
  };
};

const readApp = () => new URLSearchParams(window.location.search).get('app');

const readServerApp = () => null;

/** The open app lives in `?app=`, so every stage has a link and Back works. */
export const useHomeApp = () => {
  const param = React.useSyncExternalStore(
    subscribeApp,
    readApp,
    readServerApp
  );
  const app: HomeAppId = isHomeAppId(param) ? param : 'overview';

  const select = React.useCallback((next: HomeAppId) => {
    const url = new URL(window.location.href);

    if (next === 'overview') url.searchParams.delete('app');
    else url.searchParams.set('app', next);

    window.history.pushState(null, '', url);
    window.dispatchEvent(new Event(APP_EVENT));
  }, []);

  return [app, select] as const;
};

const NO_PRO_APPS: readonly TemplateAppId[] = [];

const readServerProApps = () => NO_PRO_APPS;

const createProAppsReader = () => {
  let opened = NO_PRO_APPS;

  return () => {
    const app = readApp();

    if (isHomeAppId(app) && isHomeProApp(app) && !opened.includes(app)) {
      opened = [...opened, app];
    }

    return opened;
  };
};

/** Every Pro app opened since mount, so its frame stays alive when hidden. */
export const useOpenedProApps = () => {
  const [readProApps] = React.useState(createProAppsReader);

  return React.useSyncExternalStore(
    subscribeApp,
    readProApps,
    readServerProApps
  );
};

const DESKTOP_QUERY = '(min-width: 768px)';

const subscribeDesktop = (onChange: () => void) => {
  const media = window.matchMedia(DESKTOP_QUERY);

  media.addEventListener('change', onChange);

  return () => media.removeEventListener('change', onChange);
};

const readDesktop = () => window.matchMedia(DESKTOP_QUERY).matches;

const readServerDesktop = () => false;

export const useIsDesktop = () =>
  React.useSyncExternalStore(subscribeDesktop, readDesktop, readServerDesktop);
