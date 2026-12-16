import {
  definePlugin,
  type Descendant,
  type EditorJsonValue,
  type ElementNode,
  escapeHtmlAttr,
  isElementNode,
  type Path,
  pluginNodeType,
} from '../../core';

export type CalloutAction = Readonly<{
  confirm?: string;
  id: string;
  kind?: string;
  label: string;
  payload?: Readonly<Record<string, EditorJsonValue>>;
}>;

export interface CalloutElement extends ElementNode {
  readonly actions?: readonly CalloutAction[];
  readonly backgroundColor?: string;
  readonly icon?: string;
  readonly id?: string;
  readonly type: 'callout';
  readonly variant?: string;
}

export interface BaseCalloutPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

const defaultCalloutOptions: BaseCalloutPluginOptions = {};

export const BaseCalloutPlugin = definePlugin({
  __nodeType: pluginNodeType<CalloutElement>(),
  commands: ({ editor }) => ({
    insertCallout: (
      index: number,
      props?: {
        readonly actions?: readonly CalloutAction[];
        readonly backgroundColor?: string;
        readonly icon?: string;
        readonly variant?: string;
      },
      children: readonly Descendant[] = [
        { children: [{ text: '' }], type: 'paragraph' },
      ]
    ) => {
      const node: CalloutElement = {
        ...props,
        children,
        type: 'callout',
      };
      return (
        editor.tx((tx) => {
          tx.insertNodes([], index, [node]);
        }) !== null
      );
    },
    setCalloutProps: (
      path: Path,
      props: Partial<Omit<CalloutElement, 'children' | 'type'>>
    ) => {
      const existing = editor.read.node(path);
      if (
        !existing ||
        !isElementNode(existing) ||
        existing.type !== 'callout'
      ) {
        return false;
      }
      return (
        editor.tx((tx) => {
          tx.setNodeProps(path, props);
        }) !== null
      );
    },
  }),
  dom: {
    element: (el) => ({
      attrs: {
        'data-callout-icon': typeof el.icon === 'string' ? el.icon : undefined,
        'data-callout-variant':
          typeof el.variant === 'string' ? el.variant : undefined,
        'data-editor-html-callout': 'true',
      },
      tag: 'aside',
    }),
  },
  key: 'callout',
  node: { content: 'block+', type: 'callout' },
  options: defaultCalloutOptions,
  renderStatic: (node, childrenHtml) => {
    const el = node as CalloutElement;
    const attrs = [
      'data-editor-html-callout="true"',
      el.variant ? `data-callout-variant="${escapeHtmlAttr(el.variant)}"` : '',
      el.icon ? `data-callout-icon="${escapeHtmlAttr(el.icon)}"` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return `<aside ${attrs}>${childrenHtml}</aside>`;
  },
});
