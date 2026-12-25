import React from 'react';

import type { Editor, Path } from '../core';
import type { MountedEditorHandle } from '../dom';

export { createPortal } from 'react-dom';

export type VirtualizedPaginationChildConfig = Readonly<{
  estimatedBlockSize: number;
  overscan: number;
  printing: boolean;
  retainedIndexes: readonly number[];
  rootElement: HTMLElement | null;
  scrollElement: HTMLElement | null;
}>;

export type PagedViewportPlan = Readonly<{
  coordinateSpace: 'paged';
  indexes: readonly number[];
  reveal: (path: Path) => boolean;
  scrollToPath: (
    path: Path,
    align?: 'auto' | 'center' | 'end' | 'start',
    scrollMarginTop?: number
  ) => boolean;
  totalSize: number;
}>;

export type PageGapSnapshot = Map<
  string,
  Readonly<{ margin: string; token: string }>
>;

export type PaginationViewportBridge = Readonly<{
  editor: Editor | null;
  enabled: boolean;
  notifyMountedBlocksChanged: () => void;
  pagedViewportPlan: PagedViewportPlan | null;
  registerVirtualizedChild: (
    config: VirtualizedPaginationChildConfig | null
  ) => void;
  restorePageGaps?: (el: HTMLElement, saved: PageGapSnapshot) => void;
  root: string;
  snapshotPageGaps?: (el: HTMLElement) => PageGapSnapshot | null;
  subscribePagedRetainedIndexes?: (
    editor: Editor,
    editable: HTMLElement | null,
    empty: readonly number[],
    onChange: (next: readonly number[]) => void
  ) => () => void;
  syncPagedViewportPins?: (
    handle: MountedEditorHandle,
    pinned: Set<number>,
    indexes: readonly number[],
    onChanged: () => void
  ) => void;
}>;

export const PaginationViewportBridgeContext =
  React.createContext<PaginationViewportBridge | null>(null);
