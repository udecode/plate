import { createElement } from 'react';

import { decorationFacet, definePlugin, provide, slotFacet } from '../../core';
import { aimFacet } from '../../core/facets';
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
    provide(decorationFacet, {
      pluginKey: 'pagination',
      nodes: (state, { host, visible }) =>
        (host && deskOf(host)?.decorations(state, visible)) ?? [],
      selections: (state, _scope, host) =>
        (host && deskOf(host)?.selection(state)) ?? [],
    }),
  ],
  key: 'pagination',
});
