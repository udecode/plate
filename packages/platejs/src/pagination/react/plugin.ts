import { createElement } from 'react';

import { definePlugin, provide, slotFacet } from '../../core';
import { aimFacet, partsFacet, selectedFacet } from '../../core/facets';
import {
  type ViewportPolicy,
  type VirtualRows,
  virtual,
} from '../../dom/layout';
import type { SlotProps } from '../../react/plate-view';
import { paginationFacets } from '../plugin-state';
import { PaginationContent } from './content';
import { deskOf } from './desk';
import { Sight } from './sight';

/**
 * The rows of a view with `virtual`: those on the pages in sight, also when columns or pages lie beside each other. The
 * pages say where each row lies, so what stands for the others is as tall as they are.
 */
export const pagedRows =
  (policy: ViewportPolicy = {}): VirtualRows =>
  (host, root) => {
    const sight = () => {
      const paged = deskOf(host)?.paged;
      return paged && (paged.sight ??= new Sight(paged));
    };
    return virtual({
      ...policy,
      window: (...at) => sight()?.window(...at) ?? null,
      gaps: (els) => sight()?.gaps(els) ?? false,
      mark: (row, top) => sight()?.mark(row, top) ?? null,
      watch: (sizes, els) => sight()?.watch(sizes, els),
    })(host, root);
  };

const PaginationRootSlot = ({ children }: SlotProps) =>
  createElement(PaginationContent, null, children);

/** React plugin that shows an editor on pages with headers, footers, columns and notes. */
export const PaginationPlugin = definePlugin({
  build: () => [
    ...paginationFacets(),
    provide(slotFacet, PaginationRootSlot, { precedence: 'lowest' }),
    provide(aimFacet, (host) => deskOf(host)?.press ?? undefined),
    provide(
      partsFacet,
      (state, { host, visible }) =>
        deskOf(host)?.decorations(state, visible) ?? []
    ),
    provide(
      selectedFacet,
      (state, host) => deskOf(host)?.selection(state) ?? null
    ),
  ],
  key: 'pagination',
});
