'use client';

import { usePathname } from 'next/navigation';
import * as React from 'react';

export function DriveBeacon() {
  const pathname = usePathname();

  React.useEffect(() => {
    let timer: number | undefined;
    let lazyTimer: number | undefined;
    let pendingTrigger: 'interaction' | 'load' = 'load';
    const schedule = (trigger: 'interaction' | 'load' = 'load') => {
      if (trigger === 'interaction') {
        pendingTrigger = 'interaction';
        window.clearTimeout(lazyTimer);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const current = pendingTrigger;
        pendingTrigger = 'load';
        window.__driveReporter?.sendOnceParsed(current);
      }, 300);
    };

    const scheduleLoad = () => schedule('load');
    const scheduleInteraction = () => schedule('interaction');
    const capture = { capture: true } as const;
    const themeObserver = new MutationObserver(scheduleLoad);
    themeObserver.observe(document.documentElement, {
      attributeFilter: ['class'],
    });
    window.addEventListener('resize', scheduleLoad);
    window.addEventListener('click', scheduleInteraction, capture);
    window.addEventListener('pointerup', scheduleInteraction, capture);
    window.addEventListener('keyup', scheduleInteraction, capture);
    scheduleLoad();
    // Re-probe after lazy Suspense previews mount on docs pages.
    lazyTimer = window.setTimeout(scheduleLoad, 1500);

    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(lazyTimer);
      themeObserver.disconnect();
      window.removeEventListener('resize', scheduleLoad);
      window.removeEventListener('click', scheduleInteraction, capture);
      window.removeEventListener('pointerup', scheduleInteraction, capture);
      window.removeEventListener('keyup', scheduleInteraction, capture);
    };
  }, [pathname]);

  return null;
}
