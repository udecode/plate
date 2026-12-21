import { useState } from 'react';

import { useOptionalEditor } from '../../react';
import { useIsomorphicLayoutEffect } from './dom-utils';
import { useSurface } from './surface/use-surface';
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
  return useSurface(
    {
      ...hosts,
      element: options.element,
      tableNodeKey: editor?.read.key(options.element) ?? undefined,
      controlColumnWidth: options.controlColumnWidth,
    },
    options
  ).controls;
}
