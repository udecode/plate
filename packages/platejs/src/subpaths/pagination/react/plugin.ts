import { createElement } from 'react';

import {
  type Editor,
  getPluginStore,
  lifecycleFacet,
  type Plugin,
  type PluginHandle,
  provide,
  slotFacet,
} from '../../../core';
import {
  DEFAULT_PAGE_SETTINGS,
  type PageSettings,
  pageSettingsCodec,
} from '../../../pagination';
import { PaginationBasePlugin } from '../../../pagination/plugin-state';
import type { SlotProps } from '../../../react/plate-view';
import { PaginationContent } from './content';
import type { PaginationState } from './types';

const INITIAL_PAGE_BY_EDITOR =
  /*#__PURE__*/
  new WeakMap<Editor, PageSettings>();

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
  build: () => readonly Plugin[]
): PaginationReactPluginHandle {
  const ext = build();
  const attach = (
    disabled: boolean,
    extra: readonly Plugin[]
  ): PaginationReactPluginHandle => {
    const wrapped = (disabled
      ? [base, ...extra]
      : [base, ...ext, ...extra]) as unknown as PaginationReactPluginHandle;
    return Object.freeze(
      Object.defineProperties(wrapped, {
        configure: {
          value: (
            options: Parameters<PaginationReactPluginHandle['configure']>[0]
          ) =>
            attach(
              typeof options.enabled === 'boolean'
                ? !options.enabled
                : disabled,
              [...extra, base.configure(options)]
            ),
        },
        ...(base.defaultOptions !== undefined
          ? { defaultOptions: { value: base.defaultOptions } }
          : {}),
        key: { value: base.key },
        override: {
          value: (ov: Plugin) => attach(disabled, [...extra, ov]),
        },
      })
    );
  };
  return attach(false, []);
}

const PaginationRootSlot = ({ children }: SlotProps) =>
  createElement(PaginationContent, null, children);

/** React plugin enabling multi-page document layout, headers, footers, and zoom. */
export const PaginationPlugin: PaginationReactPluginHandle =
  /*#__PURE__*/
  wrapPaginationPlugin(PaginationBasePlugin, () => [
    provide(slotFacet, PaginationRootSlot, { precedence: 'lowest' }),
    provide(lifecycleFacet, {
      key: 'pagination-history-sync',
      mount({ editor }) {
        INITIAL_PAGE_BY_EDITOR.set(
          editor,
          getPluginStore(editor, PaginationBasePlugin).get('page') ??
            DEFAULT_PAGE_SETTINGS
        );
      },
      onCommit({ editor, receipt }) {
        if (
          !receipt.changes.some(
            (c) => c.origin === 'undo' || c.origin === 'redo'
          )
        ) {
          return;
        }
        const raw = editor.doc.record('shared-state', 'layout.page');
        let restored: PageSettings | null = null;
        if (typeof raw === 'object' && raw !== null && 'value' in raw) {
          try {
            restored = pageSettingsCodec.decode(
              (raw as { value: unknown }).value
            );
          } catch {
            // Fall back to initial page settings when record payload is invalid.
          }
        }
        getPluginStore(editor, PaginationBasePlugin).set(
          'page',
          restored ??
            INITIAL_PAGE_BY_EDITOR.get(editor) ??
            DEFAULT_PAGE_SETTINGS
        );
      },
    }),
  ]);
