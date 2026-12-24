import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
} from '../../react';
import { PaginationContent } from './content';
import { ReactPaginationBase } from './plugin-base';
import type { PaginationState } from './types';

/** Configuration options for the React pagination plugin. */
export interface PaginationReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<PaginationState>;
}

/** Typed plugin handle for the React pagination plugin. */
export type PaginationReactPluginHandle =
  ReactPluginHandle<PaginationReactPluginConfigOptions>;

/** React plugin enabling multi-page document layout, headers, footers, and zoom. */
export const PaginationPlugin: PaginationReactPluginHandle = toReactPlugin(
  ReactPaginationBase,
  {
    slots: {
      wrapContent: PaginationContent,
    },
  }
) as unknown as PaginationReactPluginHandle;
