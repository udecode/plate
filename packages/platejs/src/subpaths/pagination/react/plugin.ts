import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
} from '../../react';
import { PaginationContent } from './content';
import { ReactPaginationBase } from './plugin-base';
import type { PaginationState } from './types';

const ReactPaginationWithContent =
  /*#__PURE__*/
  ReactPaginationBase.extend({
    slots: {
      wrapContent: PaginationContent,
    },
  });

/** Configuration options for the React pagination plugin. */
export interface PaginationReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<PaginationState>;
}

/** Typed plugin handle for the React pagination plugin. */
export type PaginationReactPluginHandle = Omit<
  ReactPluginHandle<typeof ReactPaginationBase>,
  'configure'
> & {
  readonly __nodeType?: (typeof ReactPaginationBase)['__nodeType'];
  readonly base: typeof ReactPaginationBase;
  readonly configure: (
    config: PaginationReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<typeof ReactPaginationBase>['configure']>;
  readonly defaultOptions: (typeof ReactPaginationBase)['defaultOptions'];
  readonly extend: ReactPluginHandle<typeof ReactPaginationBase>['extend'];
  readonly key: (typeof ReactPaginationBase)['key'];
  readonly name: (typeof ReactPaginationBase)['key'];
  readonly of: (typeof ReactPaginationBase)['of'];
  readonly spec: (typeof ReactPaginationBase)['spec'];
};

/** React plugin enabling multi-page document layout, headers, footers, and zoom. */
export const PaginationPlugin: PaginationReactPluginHandle = toReactPlugin(
  ReactPaginationWithContent
) as unknown as PaginationReactPluginHandle;
