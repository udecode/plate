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
  createSparseHeightMapViewport,
  type SparseHeightMapViewportController,
  type SparseHeightMapViewportOptions,
  type SparseHeightMapViewportState,
  type SparseViewportSource,
  useSparseHeightMapViewport,
  type UseSparseHeightMapViewportResult,
} from 'plitejs/react/virtualized';
