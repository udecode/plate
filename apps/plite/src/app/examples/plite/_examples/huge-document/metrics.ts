'use client';

import type { Editor } from 'platejs';
import { type RefObject, useEffect, useState } from 'react';

import type { Config } from './document-config';

export const SUPPORTS_EVENT_TIMING =
  typeof window !== 'undefined' && 'PerformanceEventTiming' in window;

export const SUPPORTS_LOAF_TIMING =
  typeof window !== 'undefined' &&
  'PerformanceLongAnimationFrameTiming' in window;

type EventTimingEntry = PerformanceEntry & {
  processingEnd: number;
  processingStart: number;
};

type EventTimingObserverInit = PerformanceObserverInit & {
  durationThreshold: number;
  type: 'event';
};

type SurfaceStatistics = {
  boundaryCount: number;
  domNodeCount: number;
  mountedBlockCount: number;
};

export const useSurfaceStatistics = (
  rootRef: RefObject<HTMLDivElement | null>,
  renderingMode: Config['renderingMode'],
  version: number,
  isRendering: boolean
) => {
  const [statistics, setStatistics] = useState<SurfaceStatistics | null>(null);

  useEffect(() => {
    if (isRendering) return undefined;
    const root = rootRef.current;

    if (!root) return undefined;

    const measure = () => {
      const mountedBlockCount = root.querySelectorAll(
        ':scope > [data-editor-node="element"]'
      ).length;
      const boundaryCount = root.querySelectorAll(
        '[data-editor-viewport-boundary]'
      ).length;
      const domNodeCount = root.querySelectorAll('*').length + 1;

      setStatistics((prev) =>
        prev &&
        prev.boundaryCount === boundaryCount &&
        prev.domNodeCount === domNodeCount &&
        prev.mountedBlockCount === mountedBlockCount
          ? prev
          : {
              boundaryCount,
              domNodeCount,
              mountedBlockCount,
            }
      );
    };
    let rafId = 0;
    const scheduleMeasure = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measure();
      });
    };
    const observer = new MutationObserver(scheduleMeasure);

    measure();
    observer.observe(root, { childList: true, subtree: true });

    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [isRendering, renderingMode, rootRef, version]);

  return statistics;
};

export const useKeyPressTiming = () => {
  const [keyPressDurations, setKeyPressDurations] = useState<number[]>([]);

  useEffect(() => {
    if (!SUPPORTS_EVENT_TIMING) return undefined;

    const observer = new PerformanceObserver((list) => {
      list.getEntries().forEach((entry) => {
        if (entry.name === 'keypress') {
          const eventEntry = entry as EventTimingEntry;
          const duration = Math.round(
            eventEntry.processingEnd - eventEntry.processingStart
          );
          setKeyPressDurations((durations) => [
            duration,
            ...durations.slice(0, 9),
          ]);
        }
      });
    });

    observer.observe({
      durationThreshold: 16,
      type: 'event',
    } as EventTimingObserverInit);

    return () => {
      observer.disconnect();
    };
  }, []);

  const lastKeyPressDuration = keyPressDurations[0] ?? null;
  const averageKeyPressDuration =
    keyPressDurations.length === 10
      ? Math.round(keyPressDurations.reduce((total, d) => total + d) / 10)
      : null;

  return { averageKeyPressDuration, lastKeyPressDuration };
};

export const useLongAnimationFrameTiming = (editor: Editor) => {
  const [lastLongAnimationFrameDuration, setLastLongAnimationFrameDuration] =
    useState<number | null>(null);

  useEffect(() => {
    if (!SUPPORTS_LOAF_TIMING) return undefined;

    let afterDocumentChange = false;
    const unsubscribe = editor.subscribeCommit((commit) => {
      if (commit.changed.has('document')) {
        afterDocumentChange = true;
      }
    });

    const observer = new PerformanceObserver((list) => {
      list.getEntries().forEach((entry) => {
        if (afterDocumentChange) {
          setLastLongAnimationFrameDuration(Math.round(entry.duration));
          afterDocumentChange = false;
        }
      });
    });

    observer.observe({ type: 'long-animation-frame' });

    return () => {
      observer.disconnect();
      unsubscribe();
    };
  }, [editor]);

  return lastLongAnimationFrameDuration;
};
