import {
  definePlugin,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  pluginNodeType,
} from '../../core';

export interface MentionElement extends ElementNode {
  readonly key?: string;
  readonly label?: string;
  readonly ref: string;
  readonly type: 'mention';
  readonly value?: string;
}

export interface MentionInsertOptions {
  readonly trailingSpace?: boolean;
  readonly [key: string]: unknown;
}

export interface BaseMentionPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

const defaultMentionOptions: BaseMentionPluginOptions = {};

export const BaseMentionPlugin = definePlugin({
  __nodeType: pluginNodeType<MentionElement>(),
  commands: () => ({
    insert: (
      _input?: Readonly<{ label?: string; ref: string }>,
      _options?: MentionInsertOptions
    ): boolean => false,
  }),
  dom: {
    element: (el) => {
      const mention = el as MentionElement;
      const val =
        typeof mention.label === 'string'
          ? mention.label
          : typeof mention.ref === 'string'
            ? mention.ref
            : typeof mention.value === 'string'
              ? mention.value
              : '';
      return {
        attrs: {
          'data-mention': val,
        },
        tag: 'span',
        void: true,
      };
    },
  },
  key: 'mention',
  node: { inline: true, type: 'mention', void: true },
  options: defaultMentionOptions,
  renderStatic: (node) => {
    const mention = node as MentionElement;
    const val =
      typeof mention.label === 'string'
        ? mention.label
        : typeof mention.ref === 'string'
          ? mention.ref
          : typeof mention.value === 'string'
            ? mention.value
            : '';
    return `<span data-mention="${escapeHtmlAttr(val)}">@${escapeHtmlText(val)}</span>`;
  },
});
