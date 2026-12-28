import type { RefObject } from 'react';

import type { ResolvedPageMetrics } from '../../../pagination';
import { resolveZoomFromRect } from './dom-helpers';
import type { FragmentPortRuntime } from './fragment-port';
import type { InstanceGapSheet } from './stylesheets';
import {
  MAX_CONVERGENCE_PASSES,
  type PageBreakEntry,
  type PageSliceState,
  type ScrollWindowMetrics,
} from './types';

const RESIDUAL_WINDOW_BREAK_THRESHOLD = 32;
const RESIDUAL_VIEWPORT_PAGE_OVERSCAN = 6;

type ResidualAnchor =
  | Readonly<{
      entry: PageBreakEntry;
      id: string;
      index: number;
      key: string;
      kind: 'break';
    }>
  | Readonly<{
      expectedHeight: number;
      id: string;
      index: number;
      key: string;
      kind: 'split';
    }>;

function selectUnverifiedAnchors(
  ordered: readonly ResidualAnchor[],
  state: PageSliceState,
  winMetrics: ScrollWindowMetrics,
  metrics: ResolvedPageMetrics,
  verified: ReadonlySet<string>,
  overscanPages = RESIDUAL_VIEWPORT_PAGE_OVERSCAN
): ResidualAnchor[] {
  if (ordered.length === 0) return [];
  if (ordered.length <= RESIDUAL_WINDOW_BREAK_THRESHOLD) {
    return ordered.filter((a) => !verified.has(a.id));
  }
  const overscan = overscanPages * Math.max(1, metrics.pageStride);
  const startY = Math.max(0, winMetrics.scrollTop - overscan);
  const endY =
    Math.max(0, winMetrics.scrollTop) +
    Math.max(1, winMetrics.viewportHeight) +
    overscan;
  let lo = 0;
  let hi = ordered.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((state.blockTops[ordered[mid].index] ?? 0) < startY) lo = mid + 1;
    else hi = mid;
  }
  const out: ResidualAnchor[] = [];
  for (let i = lo; i < ordered.length; i += 1) {
    const a = ordered[i];
    if ((state.blockTops[a.index] ?? 0) > endY && out.length > 0) break;
    if (!verified.has(a.id)) out.push(a);
  }
  return out;
}

export function createResidualCorrector(
  editable: HTMLElement,
  win: Window | null,
  metrics: ResolvedPageMetrics,
  gapSheet: InstanceGapSheet,
  fragmentPort: FragmentPortRuntime,
  pagedId: string,
  scrollWindowRef: RefObject<ScrollWindowMetrics>,
  isDisposed: () => boolean
) {
  let rafId: number | null = null;
  let trackedState: PageSliceState | null = null;
  let ordered: ResidualAnchor[] = [];
  let cachedResolve:
    | ((key: string, index: number) => HTMLElement | undefined)
    | null = null;
  const verified = new Set<string>();
  const adjustedHeightByKey = new Map<string, number>();

  const cancel = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const syncState = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    preservedPrefixBlockIndex = 0
  ) => {
    cachedResolve = resolveEl;
    if (trackedState === state) return;
    const prevOrdered = ordered;
    const hadTracked = trackedState !== null;
    trackedState = state;
    const list: ResidualAnchor[] = [];
    for (const entry of state.breaksByKey.values()) {
      list.push({
        entry,
        id: `b:${entry.key}`,
        index: entry.index,
        key: entry.key,
        kind: 'break',
      });
    }
    for (const pl of state.solverResult?.placements ?? []) {
      if (pl.lineBreaks.length > 0) {
        list.push({
          expectedHeight: pl.height,
          id: `s:${pl.key}`,
          index: pl.blockIndex,
          key: pl.key,
          kind: 'split',
        });
      }
    }
    list.sort(
      (a, b) =>
        a.index - b.index ||
        (a.kind === 'break' ? -1 : b.kind === 'break' ? 1 : 0)
    );
    ordered = list;
    if (hadTracked && preservedPrefixBlockIndex > 0) {
      for (const a of prevOrdered) {
        if (a.index >= preservedPrefixBlockIndex) {
          verified.delete(a.id);
          if (a.kind === 'split') adjustedHeightByKey.delete(a.key);
        }
      }
      const keptSplitKeys = new Set<string>();
      for (const a of list) {
        if (a.kind === 'split' && a.index < preservedPrefixBlockIndex) {
          keptSplitKeys.add(a.key);
        }
      }
      for (const k of Array.from(adjustedHeightByKey.keys())) {
        if (!keptSplitKeys.has(k)) adjustedHeightByKey.delete(k);
      }
    } else {
      verified.clear();
      adjustedHeightByKey.clear();
    }
  };

  const runNow = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    overscanPages = RESIDUAL_VIEWPORT_PAGE_OVERSCAN
  ) => {
    if (isDisposed() || win?.matchMedia?.('print')?.matches) return;
    syncState(state, resolveEl);
    const targets = selectUnverifiedAnchors(
      ordered,
      state,
      scrollWindowRef.current,
      metrics,
      verified,
      overscanPages
    );
    if (targets.length === 0) return;

    let lastModifiedIdx = -1;
    for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
      const hostRect = editable.getBoundingClientRect();
      const zoom = resolveZoomFromRect(editable, hostRect);
      const measured = new Map<
        number,
        Readonly<{ height: number; top: number }>
      >();
      for (const a of targets) {
        if (measured.has(a.index)) continue;
        const el = resolveEl(a.key, a.index);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        measured.set(a.index, {
          height: r.height / zoom,
          top: (r.top - hostRect.top) / zoom,
        });
      }
      for (const a of targets) {
        if (a.kind === 'split' && adjustedHeightByKey.has(a.key)) {
          const m = measured.get(a.index);
          if (m) adjustedHeightByKey.set(a.key, m.height);
        }
      }
      let maxResidual = 0;
      let cumShift = 0;
      const breakUpdates: Array<{
        entry: PageBreakEntry;
        nextApplied: number;
        nextExtraPush: number;
      }> = [];
      const splitUpdates: Array<{
        delta: number;
        key: string;
        measuredHeight: number;
      }> = [];

      for (const a of targets) {
        const m = measured.get(a.index);
        const targetTop = state.blockTops[a.index];
        if (!m || targetTop === undefined) continue;
        if (a.kind === 'break') {
          const entry = state.breaksByKey.get(a.key) ?? a.entry;
          const delta = targetTop - (m.top + cumShift);
          if (
            Math.abs(delta) > 0.5 &&
            Math.abs(delta) <= metrics.pageStride * 2
          ) {
            const nextApplied = Math.max(0, entry.appliedMarginTop + delta);
            const applied = nextApplied - entry.appliedMarginTop;
            if (Math.abs(applied) > 0.25) {
              maxResidual = Math.max(maxResidual, Math.abs(delta));
              cumShift += applied;
              lastModifiedIdx = Math.max(lastModifiedIdx, a.index);
              breakUpdates.push({
                entry,
                nextApplied,
                nextExtraPush: entry.extraPush + applied,
              });
            }
          }
        } else {
          const delta =
            targetTop + a.expectedHeight - (m.top + cumShift + m.height);
          // 0.6px deadband prevents +/-0.5px ping-pong against Blink's 1px shape-outside quantization.
          if (
            Math.abs(delta) > 0.6 &&
            Math.abs(delta) <= metrics.pageStride * 2
          ) {
            maxResidual = Math.max(maxResidual, Math.abs(delta));
            cumShift += delta;
            lastModifiedIdx = Math.max(lastModifiedIdx, a.index);
            splitUpdates.push({ delta, key: a.key, measuredHeight: m.height });
          }
        }
      }
      if (breakUpdates.length === 0 && splitUpdates.length === 0) break;
      if (breakUpdates.length > 0) {
        gapSheet.updateBreakMargins(
          pagedId,
          breakUpdates.map((u) => ({
            key: u.entry.key,
            marginTopPx: u.nextApplied,
          }))
        );
        for (const u of breakUpdates) {
          state.breaksByKey.set(u.entry.key, {
            ...u.entry,
            appliedMarginTop: u.nextApplied,
            extraPush: u.nextExtraPush,
          });
        }
      }
      for (const su of splitUpdates) {
        const applied = fragmentPort.adjustExclusionResume(su.key, su.delta);
        if (applied !== 0) {
          adjustedHeightByKey.set(su.key, su.measuredHeight + applied);
        }
      }
      if (maxResidual <= 0.6) break;
    }

    if (lastModifiedIdx >= 0 && verified.size > 0) {
      for (const a of ordered) {
        if (a.index > lastModifiedIdx) verified.delete(a.id);
      }
    }
    for (const a of targets) verified.add(a.id);
  };

  const queueRun = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined
  ) => {
    if (typeof requestAnimationFrame === 'function') {
      cancel();
      rafId = requestAnimationFrame(() => {
        rafId = null;
        runNow(state, resolveEl);
      });
    } else runNow(state, resolveEl);
  };

  return {
    cancel,
    getAdjustedHeight: (key: string) => adjustedHeightByKey.get(key),
    refreshForScroll: (state: PageSliceState | null) => {
      if (
        !state ||
        trackedState !== state ||
        !cachedResolve ||
        ordered.length <= RESIDUAL_WINDOW_BREAK_THRESHOLD ||
        verified.size >= ordered.length ||
        rafId !== null
      ) {
        return;
      }
      if (
        selectUnverifiedAnchors(
          ordered,
          state,
          scrollWindowRef.current,
          metrics,
          verified
        ).length > 0
      ) {
        queueRun(state, cachedResolve);
      }
    },
    scheduleOrRun: (
      state: PageSliceState,
      resolveEl: (key: string, index: number) => HTMLElement | undefined,
      deferForTable: boolean,
      options?: Readonly<{
        preservedPrefixBlockIndex?: number;
        syncWindow?: boolean;
      }>
    ) => {
      syncState(state, resolveEl, options?.preservedPrefixBlockIndex ?? 0);
      if (deferForTable) {
        if (typeof requestAnimationFrame === 'function') {
          queueRun(state, resolveEl);
        }
      } else if (ordered.length <= RESIDUAL_WINDOW_BREAK_THRESHOLD) {
        runNow(state, resolveEl);
      } else if (options?.syncWindow) {
        runNow(state, resolveEl, 2);
      } else {
        queueRun(state, resolveEl);
      }
    },
  };
}
