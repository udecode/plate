import type {
  TableControlsOptions,
  TableSurfaceOptions,
  TableSurfaceResult,
} from '../types';
import { useSurfaceControls } from './controls';
import { useSurfaceMenus } from './menus';
import { useSurfacePlacement } from './placement';
import { useSurfacePointer } from './pointer';
import { useSurfaceResize } from './resize';
import { useSurfaceState } from './state';

/** Provides interactive row/column handles, resize grips, and menus for a table. */
export function useTableSurface(
  options?: TableSurfaceOptions
): TableSurfaceResult {
  return useSurface(options);
}

export function useSurface(
  options?: Partial<TableSurfaceOptions>,
  custom?: TableControlsOptions
): TableSurfaceResult {
  const ctx = useSurfaceState(options, custom);
  const placement = useSurfacePlacement(ctx);
  const resize = useSurfaceResize(ctx, placement);
  useSurfacePointer(ctx, placement);
  const menus = useSurfaceMenus(ctx);
  const { controls, setRowHandleSlotNode } = useSurfaceControls(
    ctx,
    placement,
    resize,
    menus
  );

  return {
    activeRowElement: ctx.activeRowElement,
    activeRowKey: ctx.activeRowKey,
    closeColumnMenu: menus.closeColumnMenu,
    closeRowMenu: menus.closeRowMenu,
    columnActions: menus.columnActions,
    columnMenu: menus.columnMenu,
    controls,
    forceRowHandleVisible:
      ctx.activeRowKey !== null && ctx.hoveredRowKey === ctx.activeRowKey,
    handleMenuOpen: ctx.handleMenuOpen,
    isResizing: ctx.isResizing,
    lockState: ctx.lockState,
    openRowMenu: menus.openRowMenu,
    pageSlices: ctx.pageSlices,
    rowActions: menus.rowActions,
    rowHandleSlotProps: {
      'data-table-row-handle-slot': 'true',
      ref: setRowHandleSlotNode,
    },
    rowMenu: menus.rowMenu,
    rowSelected:
      ctx.activeRowKey !== null && ctx.selectedRowKey === ctx.activeRowKey,
  };
}
