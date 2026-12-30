import { useState } from 'react';

import { useOptionalEditor } from '../../../react';
import { keyOfElement, useIsomorphicLayoutEffect } from './dom-utils';
import { useSurfaceControls } from './surface/controls';
import { useSurfacePlacement } from './surface/placement';
import { useSurfacePointer } from './surface/pointer';
import { useSurfaceResize } from './surface/resize';
import { useSurfaceState } from './surface/state';
import type { TableControlsOptions, TableControlsResult } from './types';

/** Binds table handles to a custom table and wrapper rendered by the caller. */
export function useTableControls(
  options: TableControlsOptions
): TableControlsResult {
  const editor = useOptionalEditor();
  const [hosts, setHosts] = useState<{
    tableEl: HTMLTableElement;
    wrapperEl: HTMLDivElement;
  }>();
  useIsomorphicLayoutEffect(() => {
    const tableEl = options.tableRef.current;
    const wrapperEl = options.wrapperRef.current;
    if (
      tableEl &&
      wrapperEl &&
      (hosts?.tableEl !== tableEl || hosts.wrapperEl !== wrapperEl)
    ) {
      setHosts({ tableEl, wrapperEl });
    }
  });
  const ctx = useSurfaceState(
    {
      ...hosts,
      controlColumnWidth: options.controlColumnWidth,
      element: options.element,
      tableNodeKey:
        (editor ? keyOfElement(editor, options.element) : undefined) ??
        undefined,
    },
    options
  );
  const placement = useSurfacePlacement(ctx);
  const resize = useSurfaceResize(ctx, placement);
  useSurfacePointer(ctx, placement);
  return useSurfaceControls(ctx, placement, resize).controls;
}
