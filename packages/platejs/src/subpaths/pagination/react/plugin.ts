import {
  type Plugin,
  type PluginHandle,
  provide,
  slotFacet,
} from '../../../core';
import { PaginationBasePlugin } from '../../../pagination/plugin-state';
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

function wrapPaginationPlugin(
  base: PaginationReactPluginHandle,
  build: () => readonly Plugin[],
  disabled = false,
  overrides: readonly Plugin[] = []
): PaginationReactPluginHandle {
  const ext = build();
  const attach = (
    isDisabled: boolean,
    extra: readonly Plugin[]
  ): PaginationReactPluginHandle => {
    const wrapped = (isDisabled
      ? [base, ...extra]
      : [base, ...ext, ...extra]) as unknown as PaginationReactPluginHandle;
    Object.defineProperties(wrapped, {
      configure: {
        enumerable: false,
        value: (
          options: Parameters<PaginationReactPluginHandle['configure']>[0]
        ) =>
          attach(
            typeof options.enabled === 'boolean'
              ? !options.enabled
              : isDisabled,
            [...extra, base.configure(options)]
          ),
      },
      ...(base.defaultOptions !== undefined
        ? { defaultOptions: { enumerable: false, value: base.defaultOptions } }
        : {}),
      key: { enumerable: false, value: base.key },
      override: {
        enumerable: false,
        value: (override: Plugin) => attach(isDisabled, [...extra, override]),
      },
    });
    return Object.freeze(wrapped);
  };
  return attach(disabled, overrides);
}

/** React plugin enabling multi-page document layout, headers, footers, and zoom. */
export const PaginationPlugin: PaginationReactPluginHandle =
  /*#__PURE__*/
  wrapPaginationPlugin(PaginationBasePlugin, () => [
    provide(slotFacet, {
      component: PaginationContent,
      name: 'wrapContent',
      pluginKey: PaginationBasePlugin.key,
    }),
  ]);
