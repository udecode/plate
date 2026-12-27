export { TableCellPlugin, type TableResize } from '../../../features/table';
/** Enable table range editing and clipboard handling for a custom grid schema. */
export { tableInputSlots } from '../../../features/table/input';
export { tableViewFeature } from './table-view.internal';
export {
  bindPassiveTableElement,
  schedulePassiveTableSync,
  useHasTables,
} from './passive-table';
export { TablePlugin, TableRowPlugin } from './plugin';
export { useSurfaceControls } from './surface/controls';
export { useSurfaceMenus } from './surface/menus';
export { useSurfacePlacement } from './surface/placement';
export { useSurfacePointer } from './surface/pointer';
export { useSurfaceResize } from './surface/resize';
export { useSurfaceState } from './surface/state';
export { useTableSurface } from './surface/use-surface';
export type {
  TableActiveOverlayState,
  TableColumnMenuActions,
  TableColumnMenuState,
  TableControlsAxisAnchor,
  TableControlsColumnClickEvent,
  TableControlsExtendPreview,
  TableControlsPlaced,
  TableControlsResult,
  TableFloatingToolbarOptions,
  TableFloatingToolbarResult,
  TableOverlayDomTarget,
  TableOverlayInitialPointer,
  TableOverlayTarget,
  TablePageSlice,
  TableRowMenuActions,
  TableRowMenuState,
  TableSplitCellOptions,
  TableSplitCellResult,
  TableSurfaceOptions,
  TableSurfaceResult,
  TableToolbarDismissalState,
  TableToolbarState,
  TableToolbarStateOptions,
} from './types';
export { useTableActiveOverlay } from './use-active-overlay';
export { useTableControls } from './use-controls';
export { useTableResize } from './use-resize';
export { useTableSplitCell } from './use-split-cell';
export {
  useTableFloatingToolbar,
  useTableToolbarDismissal,
  useTableToolbarState,
} from './use-toolbar';
