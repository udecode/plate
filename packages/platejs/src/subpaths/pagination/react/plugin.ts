import { type PluginHandle, provide, slotFacet } from '../../../core';
import { PaginationBasePlugin } from '../../../pagination/plugin-state';
import { withReactExtensions } from '../../../react/react-facets';
import { PaginationContent } from './content';
import type { PaginationState } from './types';

/** Configuration options for the React pagination plugin. */
export interface PaginationReactPluginConfigOptions {
  readonly enabled?: boolean;
  readonly initialState?: Partial<PaginationState>;
}

/** Typed plugin handle for the React pagination plugin. */
export type PaginationReactPluginHandle = PluginHandle<
  PaginationReactPluginConfigOptions,
  PaginationState
>;

/** React plugin enabling multi-page document layout, headers, footers, and zoom. */
export const PaginationPlugin: PaginationReactPluginHandle =
  /*#__PURE__*/
  withReactExtensions(
    PaginationBasePlugin as unknown as PaginationReactPluginHandle,
    () => [
      provide(slotFacet, {
        component: PaginationContent,
        name: 'wrapContent',
        pluginKey: PaginationBasePlugin.key,
      }),
    ]
  );
