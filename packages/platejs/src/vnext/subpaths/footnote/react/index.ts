import React, { type HTMLAttributes, type ReactElement, useMemo } from 'react';

import type { NodeKey } from '../../../core';
import {
  BaseFootnoteDefinitionPlugin,
  BaseFootnotePlugin,
  type FootnotePluginState,
} from '../../../features/footnote';
import type {
  LayoutIntrospector,
  PageLayoutPage,
  PagePlacedFootnote,
  PageRect,
  PageSectionSettings,
  PageSettings,
} from '../../../pagination';
import {
  type Editor,
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
  useEditor,
} from '../../react';

type FootnoteReactApi = {
  readonly focusDefinition: (input: { readonly ref: string }) => boolean;
  readonly focusReference: (input: {
    readonly index?: number;
    readonly ref: string;
  }) => boolean;
};

const ReactFootnoteBase = BaseFootnotePlugin.extend<
  Record<never, never>,
  Record<never, never>,
  FootnoteReactApi,
  FootnotePluginState
>({
  api: (): FootnoteReactApi => ({
    focusDefinition: (_input: { readonly ref: string }): boolean => false,
    focusReference: (_input: {
      readonly index?: number;
      readonly ref: string;
    }): boolean => false,
  }),
});

export interface FootnoteReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<FootnotePluginState>;
}

export type FootnoteReactPluginHandle = Omit<
  ReactPluginHandle<typeof ReactFootnoteBase>,
  'configure'
> & {
  readonly __nodeType?: (typeof ReactFootnoteBase)['__nodeType'];
  readonly base: typeof ReactFootnoteBase;
  readonly configure: (
    config: FootnoteReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<typeof ReactFootnoteBase>['configure']>;
  readonly defaultOptions: (typeof ReactFootnoteBase)['defaultOptions'];
  readonly extend: ReactPluginHandle<typeof ReactFootnoteBase>['extend'];
  readonly key: (typeof ReactFootnoteBase)['key'];
  readonly name: (typeof ReactFootnoteBase)['key'];
  readonly of: (typeof ReactFootnoteBase)['of'];
  readonly spec: (typeof ReactFootnoteBase)['spec'];
};

export const FootnotePlugin: FootnoteReactPluginHandle =
  toReactPlugin(ReactFootnoteBase);
export const FootnoteDefinitionPlugin = toReactPlugin(
  BaseFootnoteDefinitionPlugin
);

export interface PagedFootnotesBandProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> {
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly dividerClassName?: string;
  readonly editorClassName?: string;
  readonly footnotes?: readonly PagePlacedFootnote[];
  readonly introspector?: LayoutIntrospector;
  readonly page?: PageLayoutPage;
  readonly pageCount?: number;
  readonly pageIndex?: number;
  readonly rect?: PageRect;
  readonly section?: PageSectionSettings;
  readonly sectionIndex?: number;
  readonly sectionPageIndex?: number;
  readonly settings?: PageSettings;
}

export function PagedFootnotesBand({
  children,
  className,
  dividerClassName: _dividerClassName,
  editorClassName: _editorClassName,
  footnotes: _footnotes,
  introspector: _introspector,
  page: _page,
  pageCount: _pageCount,
  pageIndex,
  rect: _rect,
  section: _section,
  sectionIndex: _sectionIndex,
  sectionPageIndex: _sectionPageIndex,
  settings: _settings,
  ...props
}: PagedFootnotesBandProps): ReactElement {
  return React.createElement(
    'div',
    {
      ...props,
      className,
      'data-page-index': pageIndex,
      'data-paged-footnotes-band': 'true',
    },
    children
  );
}

export function resolveFootnoteTargetDOMNode(
  editor: Editor,
  key: NodeKey | string
): HTMLElement | null;
export function resolveFootnoteTargetDOMNode(
  footnoteId: NodeKey | string
): HTMLElement | null;
export function resolveFootnoteTargetDOMNode(
  editorOrId: Editor | NodeKey | string,
  key?: NodeKey | string
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const rawTarget =
    typeof editorOrId === 'string' || typeof editorOrId === 'number'
      ? editorOrId
      : (key ?? '');
  const targetId = String(rawTarget);
  if (!targetId) return null;
  return document.querySelector(`[data-footnote-def="${targetId}"]`);
}

export function useFootnoteHostEditor(): Editor {
  return useEditor();
}

export function useFootnoteLabel(
  input: number | Readonly<{ ref: string }> = 1
): string {
  return useMemo(() => {
    if (typeof input === 'number') return String(input);
    return input.ref ?? '';
  }, [input]);
}
