import { useCallback, useEffect, useRef } from 'react';

import type { NodeKey } from '../../../../core';
import { isRtlDomElement, useIsomorphicLayoutEffect } from '../dom-utils';
import type { TableSurfaceContext } from './context';
import {
  getContentTableRowsDom,
  getElementTransformScale,
  paintTableIndicatorLine,
  TABLE_SURFACE_CELL_SELECTOR,
  TABLE_SURFACE_CLOSE_GRACE_MS,
  TABLE_SURFACE_RESIZE_EDGE,
} from './geometry';
import type { SurfacePlacement } from './placement';

/** Tracks pointer hover, drag holds, and row hover state on a table surface. */
export function useSurfacePointer(
  ctx: TableSurfaceContext,
  placement: SurfacePlacement
): void {
  const {
    columnsResizable,
    initialHoveredRowKey,
    initialPointer,
    refs,
    setActiveColIndex,
    setActiveRowIndex,
    setHoveredRowKey,
    tableEl,
    wrapperEl,
  } = ctx;
  const {
    columnAtClientX,
    hideControls,
    readCellCoords,
    refreshControls,
    showControlsForEdge,
  } = placement;

  // Passive wrapper pointer & hover tracking
  const trackPointer = useCallback(
    (event: {
      buttons?: number;
      clientX: number;
      clientY: number;
      target: EventTarget | null;
    }) => {
      const existingTimer = refs.get('closeTimer');
      if (existingTimer !== null) {
        clearTimeout(existingTimer);
        refs.set('closeTimer', null);
      }
      const w = refs.get('wrapper');
      const t = refs.get('table');
      if (w && !w.hasAttribute('data-table-hovered')) {
        w.setAttribute('data-table-hovered', 'true');
      }
      if (
        refs.get('resizing') ||
        refs.get('columnDrag') ||
        refs.get('focusWithin') ||
        refs.get('menuOpen')
      ) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest('[data-table-wrapper="true"]') !== w) {
        refs.set('pointerInside', false);
        paintTableIndicatorLine(refs.get('hoverIndicator'), null);
        refs.set('activeEdge', null);
        refreshControls();
        return;
      }
      refs.set('pointerInside', true);
      if ((event.buttons ?? 0) !== 0) {
        refs.set('held', true);
        refs.set('activeEdge', null);
        hideControls();
        if (!refs.get('clearHeld')) {
          const ownerWin = w?.ownerDocument.defaultView;
          if (ownerWin) {
            const release = () => {
              refs.get('clearHeld')?.();
              refs.set('clearHeld', null);
              refs.set('held', false);
              refreshControls();
            };
            ownerWin.addEventListener('pointerup', release, { once: true });
            ownerWin.addEventListener('pointercancel', release, { once: true });
            refs.set('clearHeld', () => {
              ownerWin.removeEventListener('pointerup', release);
              ownerWin.removeEventListener('pointercancel', release);
            });
          }
        }
        return;
      }
      refs.set('held', false);

      if (
        refs.get('overlay')?.contains(target) ||
        target.closest('[data-table-extend-bar]')
      ) {
        const placed = refs.get('placed');
        paintTableIndicatorLine(
          refs.get('hoverIndicator'),
          columnsResizable && target === refs.get('columnResize') && placed
            ? placed.columnX
            : null
        );
        return;
      }

      if (target.closest('[data-editor-root-chrome-ignore="true"]')) {
        return;
      }
      const cell = target.closest<HTMLTableCellElement>(
        TABLE_SURFACE_CELL_SELECTOR
      );
      if (!cell || cell.closest('table') !== t) {
        paintTableIndicatorLine(refs.get('hoverIndicator'), null);
        refs.set('activeEdge', null);
        refreshControls();
        return;
      }

      const rect = cell.getBoundingClientRect();
      const startX = isRtlDomElement(t) ? rect.right : rect.left;
      const coords = readCellCoords(cell);
      const edge = {
        cell,
        colAtStart:
          Math.abs(event.clientX - startX) <= TABLE_SURFACE_RESIZE_EDGE,
        gripCol: columnAtClientX(event.clientX),
        gripRow: coords?.row ?? null,
        rowAtStart:
          Math.abs(event.clientY - rect.top) <= TABLE_SURFACE_RESIZE_EDGE,
      };
      refs.set('activeEdge', edge);
      const placed = showControlsForEdge(edge);
      if (placed) {
        setActiveColIndex(placed.gripCol);
        setActiveRowIndex(placed.gripRow);
      }
      const origin = w?.getBoundingClientRect();
      const scaleX = getElementTransformScale(w).x;
      const onColumnEdge =
        columnsResizable &&
        placed &&
        origin &&
        Math.abs((event.clientX - origin.left) / scaleX - placed.columnX) <=
          TABLE_SURFACE_RESIZE_EDGE / 2;
      paintTableIndicatorLine(
        refs.get('hoverIndicator'),
        onColumnEdge && placed ? placed.columnX : null
      );
    },
    [
      columnAtClientX,
      columnsResizable,
      hideControls,
      readCellCoords,
      refs,
      refreshControls,
      setActiveColIndex,
      setActiveRowIndex,
      showControlsForEdge,
    ]
  );

  const trackPointerRef = useRef(trackPointer);
  useIsomorphicLayoutEffect(() => {
    trackPointerRef.current = trackPointer;
  }, [trackPointer]);

  useEffect(() => {
    if (!wrapperEl || !tableEl) return undefined;

    const ownerWin = wrapperEl.ownerDocument.defaultView;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const releaseHeld = () => {
      refs.get('clearHeld')?.();
      refs.set('clearHeld', null);
      refs.set('held', false);
      refreshControls();
    };

    const onPointerDownCapture = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        !target ||
        target.closest('[data-table-wrapper="true"]') !== wrapperEl
      ) {
        return;
      }
      const existingTimer = refs.get('closeTimer');
      if (existingTimer !== null) {
        clearTimeout(existingTimer);
        refs.set('closeTimer', null);
      }
      if (
        refs.get('overlay')?.contains(target) ||
        target.closest('[data-table-extend-bar]')
      ) {
        return;
      }
      refs.set('held', true);
      refs.set('activeEdge', null);
      hideControls();
      if (ownerWin && !refs.get('clearHeld')) {
        ownerWin.addEventListener('pointerup', releaseHeld, { once: true });
        ownerWin.addEventListener('pointercancel', releaseHeld, { once: true });
        refs.set('clearHeld', () => {
          ownerWin.removeEventListener('pointerup', releaseHeld);
          ownerWin.removeEventListener('pointercancel', releaseHeld);
        });
      }
    };

    const onPointerEnter = () => {
      const existingTimer = refs.get('closeTimer');
      if (existingTimer !== null) {
        clearTimeout(existingTimer);
        refs.set('closeTimer', null);
      }
      wrapperEl.setAttribute('data-table-hovered', 'true');
    };

    const onPointerLeave = () => {
      refs.set('pointerInside', false);
      if (
        !refs.get('held') &&
        !refs.get('resizing') &&
        !refs.get('columnDrag') &&
        wrapperEl.closest('[data-editor-dragging]') === null
      ) {
        setHoveredRowKey(null);
      }
      clearTimeout(closeTimer);
      const pendingTimer = refs.get('closeTimer');
      if (pendingTimer !== null) {
        clearTimeout(pendingTimer);
      }
      closeTimer = setTimeout(() => {
        refs.set('closeTimer', null);
        if (refs.get('resizing') || refs.get('columnDrag')) return;
        wrapperEl.removeAttribute('data-table-hovered');
        paintTableIndicatorLine(refs.get('hoverIndicator'), null);
        if (refs.get('focusWithin') || refs.get('menuOpen')) return;
        refs.set('activeEdge', null);
        refreshControls();
      }, TABLE_SURFACE_CLOSE_GRACE_MS);
      refs.set('closeTimer', closeTimer);
    };

    const onPointerMove = (event: PointerEvent) => {
      trackPointerRef.current(event);
      if (
        event.buttons !== 0 ||
        refs.get('held') ||
        refs.get('resizing') ||
        refs.get('columnDrag') ||
        wrapperEl.closest('[data-editor-dragging]') !== null
      ) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const rowEl = target.closest<HTMLTableRowElement>(
        'tr[data-editor-node-key], tr[data-node-key]'
      );
      if (rowEl && tableEl.contains(rowEl)) {
        const key = (rowEl.getAttribute('data-editor-node-key') ??
          rowEl.getAttribute('data-node-key')) as NodeKey | null;
        if (key) {
          setHoveredRowKey((prev) => (prev === key ? prev : key));
        }
        return;
      }
      if (target.closest('[data-table-row-handle-slot="true"]')) return;
      if (
        target.closest('[data-table-portal-host], [data-table-overlay]') ||
        refs.get('overlay')?.contains(target)
      ) {
        let hitKey: NodeKey | null = null;
        for (const candidate of getContentTableRowsDom(tableEl)) {
          const rect = candidate.getBoundingClientRect();
          if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
            hitKey = (candidate.getAttribute('data-editor-node-key') ??
              candidate.getAttribute('data-node-key')) as NodeKey | null;
            break;
          }
        }
        setHoveredRowKey((prev) => (prev === hitKey ? prev : hitKey));
        return;
      }
      setHoveredRowKey((prev) => (prev === null ? prev : null));
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!refs.get('held')) return;
      refs.set('held', false);
      trackPointerRef.current(event);
    };

    wrapperEl.addEventListener('pointerdown', onPointerDownCapture, {
      capture: true,
    });
    wrapperEl.addEventListener('pointerenter', onPointerEnter);
    wrapperEl.addEventListener('pointerleave', onPointerLeave);
    wrapperEl.addEventListener('pointermove', onPointerMove, { passive: true });
    wrapperEl.addEventListener('pointerover', onPointerMove, { passive: true });
    wrapperEl.addEventListener('pointerup', onPointerUp);

    return () => {
      clearTimeout(closeTimer);
      const existingTimer = refs.get('closeTimer');
      if (existingTimer !== null) {
        clearTimeout(existingTimer);
        refs.set('closeTimer', null);
      }
      wrapperEl.removeEventListener('pointerdown', onPointerDownCapture, {
        capture: true,
      });
      wrapperEl.removeEventListener('pointerenter', onPointerEnter);
      wrapperEl.removeEventListener('pointerleave', onPointerLeave);
      wrapperEl.removeEventListener('pointermove', onPointerMove);
      wrapperEl.removeEventListener('pointerover', onPointerMove);
      wrapperEl.removeEventListener('pointerup', onPointerUp);
      if (ownerWin) {
        ownerWin.removeEventListener('pointerup', releaseHeld);
        ownerWin.removeEventListener('pointercancel', releaseHeld);
      }
      refs.set('clearHeld', null);
      wrapperEl.removeAttribute('data-table-hovered');
    };
  }, [
    hideControls,
    refs,
    refreshControls,
    setHoveredRowKey,
    tableEl,
    wrapperEl,
  ]);

  // Seed hoveredRowKey from initialHoveredRowKey or currently :hover row on mount/update
  useIsomorphicLayoutEffect(() => {
    if (initialHoveredRowKey) {
      const nextKey = initialHoveredRowKey as NodeKey;
      setHoveredRowKey((prev) => (prev === nextKey ? prev : nextKey));
      return;
    }
    if (!tableEl) return;
    try {
      const hoveredRow = tableEl.querySelector<HTMLTableRowElement>(
        'tr[data-editor-node-key]:hover, tr[data-node-key]:hover'
      );
      const key = (hoveredRow?.getAttribute('data-editor-node-key') ??
        hoveredRow?.getAttribute('data-node-key')) as NodeKey | null;
      if (key) {
        setHoveredRowKey((prev) => (prev === key ? prev : key));
      }
    } catch {
      // Ignore environments without :hover selector support
    }
  }, [initialHoveredRowKey, setHoveredRowKey, tableEl]);

  // Seed hover from initialPointer on mount synchronously before first paint
  useIsomorphicLayoutEffect(() => {
    if (
      !initialPointer ||
      !wrapperEl ||
      !wrapperEl.contains(initialPointer.target)
    ) {
      return;
    }
    wrapperEl.setAttribute('data-table-hovered', 'true');
    trackPointerRef.current({
      buttons: 0,
      clientX: initialPointer.clientX,
      clientY: initialPointer.clientY,
      target: initialPointer.target,
    });
  }, [initialPointer, wrapperEl]);
}
