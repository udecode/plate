'use client';

import {
  VirtualizedEditorContent as PliteVirtualizedEditorContent,
  type VirtualizedEditorContentProps as PliteVirtualizedEditorContentProps,
} from 'plitejs/react/virtualized';
import React from 'react';

import {
  type EditorContentProps,
  useEditorContentView,
} from './components/EditorContentView.internal';
import type { Element, RootKey } from './core';

export type VirtualizedEditorContentProps<
  TElement extends Element = Element,
  TRoot extends RootKey = RootKey,
> = EditorContentProps<TElement, TRoot> &
  Pick<
    PliteVirtualizedEditorContentProps<TElement, TRoot>,
    'estimatedBlockSize' | 'heightHint' | 'onViewportRangeChange' | 'overscan'
  >;

/** Render Plate content with explicit top-level viewport virtualization. */
export const VirtualizedEditorContent = <
  TElement extends Element = Element,
  TRoot extends RootKey = RootKey,
>({
  estimatedBlockSize,
  heightHint,
  onViewportRangeChange,
  overscan,
  ...props
}: VirtualizedEditorContentProps<TElement, TRoot>) =>
  useEditorContentView({
    ...(props as unknown as EditorContentProps),
    editable: PliteVirtualizedEditorContent,
    editableExtra: {
      estimatedBlockSize,
      heightHint,
      onViewportRangeChange,
      overscan,
    },
  });

export {
  createGridWindowMap,
  type CreateGridWindowMapOptions,
  createSparseHeightMapViewport,
  type GridCellCoord,
  type GridCellDOMProps,
  type GridCellRect,
  type GridCellSpan,
  type GridMissingRange,
  type GridRowPageBreakPush,
  type GridSpacerDOMProps,
  type GridSpanIntersection,
  type GridTrackInput,
  type GridTrackSegment,
  type GridViewportInput,
  type GridWindowMap,
  type GridWindowSnapshot,
  type SparseHeightMapViewportController,
  type SparseHeightMapViewportOptions,
  type SparseHeightMapViewportState,
  type SparseViewportSource,
  useGridWindow,
  type UseGridWindowOptions,
  type UseGridWindowResult,
  useSparseHeightMapViewport,
  type UseSparseHeightMapViewportResult,
} from 'plitejs/react/virtualized';
