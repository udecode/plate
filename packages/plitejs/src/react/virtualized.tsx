'use client';

export {
  createGridWindowMap,
  type CreateGridWindowMapOptions,
  type GridCellCoord,
  type GridCellRect,
  type GridCellSpan,
  type GridMissingRange,
  type GridRowPageBreakPush,
  type GridSpanIntersection,
  type GridTrackInput,
  type GridTrackSegment,
  type GridViewportInput,
  type GridWindowMap,
  type GridWindowSnapshot,
} from '../layout/grid-window-map';
export type {
  GridViewportJumpEvent,
  VirtualizedViewportJumpEvent,
} from './editable/viewport-a11y.internal';
export {
  createSparseHeightMapViewport,
  type SparseHeightMapViewportController,
  type SparseHeightMapViewportOptions,
  type SparseHeightMapViewportState,
  type SparseViewportSource,
  useSparseHeightMapViewport,
  type UseSparseHeightMapViewportResult,
} from './virtualized/sparse-viewport';
export {
  type GridCellDOMProps,
  type GridContainerDOMProps,
  type GridRowDOMProps,
  type GridSpacerDOMProps,
  useGridWindow,
  type UseGridWindowOptions,
  type UseGridWindowResult,
} from './virtualized/use-grid-window';
