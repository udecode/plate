import {
  definePlugin,
  type ElementNode,
  type NodeKey,
  pluginNodeType,
} from '../../core';

export type DetailsHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export interface DetailsSummaryElement extends ElementNode {
  readonly id?: string;
  readonly level?: DetailsHeadingLevel;
  readonly type: 'summary';
}

export interface DetailsElement extends ElementNode {
  readonly id?: string;
  readonly open?: boolean;
  readonly type: 'details';
}

export interface BaseDetailsPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

export type BaseDetailsViewState = {
  openKeys: Set<NodeKey | string>;
};

const defaultDetailsOptions: BaseDetailsPluginOptions = {};

export const BaseDetailsSummaryPlugin = definePlugin({
  __nodeType: pluginNodeType<DetailsSummaryElement>(),
  dom: { element: () => ({ tag: 'summary' }) },
  key: 'detailsSummary',
  node: { type: 'summary' },
  options: defaultDetailsOptions,
  renderStatic: (_node, childrenHtml) => `<summary>${childrenHtml}</summary>`,
});

export const BaseDetailsPlugin = definePlugin({
  __nodeType: pluginNodeType<DetailsElement>(),
  api: ({ state }) => ({
    isOpen: (key: NodeKey | string): boolean => state.get('openKeys').has(key),
    setOpen: (key: NodeKey | string, open: boolean): void => {
      const next = new Set(state.get('openKeys'));
      if (open) next.add(key);
      else next.delete(key);
      state.set('openKeys', next);
    },
    toggleOpen: (key: NodeKey | string): boolean => {
      const next = new Set(state.get('openKeys'));
      const willOpen = !next.has(key);
      if (willOpen) next.add(key);
      else next.delete(key);
      state.set('openKeys', next);
      return willOpen;
    },
  }),
  commands: () => ({
    insert: (
      _properties?: Readonly<Record<string, unknown>>,
      _options?: Readonly<Record<string, unknown>>
    ): boolean => false,
    toggle: (): boolean => false,
    upsert: (
      _properties?: Readonly<Record<string, unknown>>,
      _options?: Readonly<Record<string, unknown>>
    ): boolean => false,
  }),
  dependencies: [BaseDetailsSummaryPlugin],
  dom: { element: () => ({ tag: 'details' }) },
  key: 'details',
  node: { content: 'summary block*', type: 'details' },
  options: defaultDetailsOptions,
  renderStatic: (_node, childrenHtml) => `<details>${childrenHtml}</details>`,
  stateFields: (): BaseDetailsViewState => ({
    openKeys: new Set<NodeKey | string>(),
  }),
});
