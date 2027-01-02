'use client';

import * as React from 'react';

const HEADING_TOP_OFFSET_PX = 128;

/** Tracks which of the page's headings the reader has scrolled to. */
export function useActiveHeading(itemIds: string[]) {
  const [activeId, setActiveId] = React.useState<string | null>(
    itemIds[0] ?? null
  );

  React.useEffect(() => {
    if (itemIds.length === 0) return undefined;

    let frame = 0;

    const updateActive = () => {
      frame = 0;
      const hashId = window.location.hash.replace(/^#/, '');
      const isScrollable =
        document.documentElement.scrollHeight > window.innerHeight + 2;
      const isAtPageBottom =
        isScrollable &&
        window.innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 2;
      let nextActive: string | null = null;

      if (isAtPageBottom) {
        nextActive = itemIds.at(-1) ?? null;
      } else {
        for (const id of itemIds) {
          const el = document.getElementById(id);
          if (!el) continue;

          if (el.getBoundingClientRect().top <= HEADING_TOP_OFFSET_PX) {
            nextActive = id;
          } else {
            break;
          }
        }
      }

      if (!nextActive && !isScrollable && hashId && itemIds.includes(hashId)) {
        nextActive = hashId;
      }

      setActiveId(nextActive ?? itemIds[0] ?? null);
    };

    const scheduleUpdate = () => {
      if (frame) return;
      frame = requestAnimationFrame(updateActive);
    };

    scheduleUpdate();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('hashchange', scheduleUpdate);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('hashchange', scheduleUpdate);
    };
  }, [itemIds]);

  if (itemIds.length === 0) return null;

  return activeId && itemIds.includes(activeId) ? activeId : itemIds[0];
}
