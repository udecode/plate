'use client';

import * as React from 'react';

import type { TocItem } from '@/lib/toc';

type ActiveTocSnapshot = {
  slug?: string;
  toc: TocItem[];
};

const EMPTY_SNAPSHOT: ActiveTocSnapshot = { toc: [] };

let currentSnapshot: ActiveTocSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

export function setActivePageToc(
  slug: string | undefined,
  toc: TocItem[] | undefined
) {
  const nextToc = toc?.filter((item) => item.depth === 2) ?? [];
  currentSnapshot =
    slug && nextToc.length > 0 ? { slug, toc: nextToc } : EMPTY_SNAPSHOT;
  notify();
}

export function useActivePageToc(slug: string | undefined): TocItem[] {
  const snapshot = React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    () => currentSnapshot,
    () => EMPTY_SNAPSHOT
  );

  if (!slug || snapshot.slug !== slug) return EMPTY_SNAPSHOT.toc;

  return snapshot.toc;
}
