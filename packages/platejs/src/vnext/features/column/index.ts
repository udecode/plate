import {
  definePlugin,
  type ElementNode,
  escapeHtmlAttr,
  type NodeKey,
  type Path,
  pluginNodeType,
} from '../../core';

export interface ColumnItemElement extends ElementNode {
  readonly type: 'column';
  readonly width?: number;
}

export { type ColumnItemElement as ColumnElement };

export interface ColumnGroupElement extends ElementNode {
  readonly children: readonly ElementNode[];
  readonly type: 'column_group';
}

export interface BaseColumnPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

export interface ColumnMutationOptions {
  readonly at?: ElementNode | NodeKey | Path | string;
  readonly columns?: number;
  readonly side?: 'after' | 'before';
  readonly widths?: readonly number[];
}

export interface ResizeColumnsOptions {
  readonly columns: readonly [
    ElementNode | NodeKey | Path | string,
    ElementNode | NodeKey | Path | string,
  ];
  readonly widths: readonly [number, number];
}

const defaultColumnOptions: BaseColumnPluginOptions = {};

export const BaseColumnItemPlugin = definePlugin({
  __nodeType: pluginNodeType<ColumnItemElement>(),
  dom: {
    element: (el) => ({
      attrs: {
        'data-column-width':
          typeof el.width === 'number' ? String(el.width) : undefined,
      },
      tag: 'div',
    }),
  },
  key: 'column',
  node: { content: 'block+', type: 'column' },
  options: defaultColumnOptions,
  renderStatic: (node, childrenHtml) => {
    const { width } = node as ColumnItemElement;
    const attr =
      typeof width === 'number'
        ? ` data-column-width="${escapeHtmlAttr(String(width))}"`
        : '';
    return `<div data-column="true"${attr}>${childrenHtml}</div>`;
  },
});

export const BaseColumnGroupPlugin = definePlugin({
  __nodeType: pluginNodeType<ColumnGroupElement>(),
  commands: () => ({
    insert: (
      _input?: ColumnMutationOptions,
      _options?: Readonly<Record<string, unknown>>
    ): boolean => false,
    insertColumn: (_options?: ColumnMutationOptions): boolean => false,
    removeColumn: (_options?: ColumnMutationOptions): boolean => false,
    resizeColumns: (_options: ResizeColumnsOptions): boolean => false,
    setColumns: (_options?: ColumnMutationOptions): boolean => false,
    toggle: (_options?: ColumnMutationOptions): boolean => false,
    unwrap: (_options?: ColumnMutationOptions): boolean => false,
  }),
  dependencies: [BaseColumnItemPlugin],
  dom: {
    element: () => ({
      attrs: { 'data-column-group': 'true' },
      tag: 'div',
    }),
  },
  key: 'column_group',
  node: { content: 'column+', type: 'column_group' },
  options: defaultColumnOptions,
  renderStatic: (_node, childrenHtml) =>
    `<div data-column-group="true">${childrenHtml}</div>`,
});
