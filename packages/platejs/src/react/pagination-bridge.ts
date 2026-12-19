import React from 'react';

import type { Editor, Path } from '../core';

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

export type PaginationViewportBridge = Readonly<{
  editor: Editor | null;
  enabled: boolean;
  notifyMountedBlocksChanged: () => void;
  pagedViewportPlan: PagedViewportPlan | null;
  registerVirtualizedChild: (
    config: VirtualizedPaginationChildConfig | null
  ) => void;
  root: string;
}>;

export const PaginationViewportBridgeContext =
  React.createContext<PaginationViewportBridge | null>(null);
