'use client';

import {
  BulletedListRules,
  type Editor,
  type ElementNode,
  OrderedListRules,
  PLUGINS,
  TaskListRules,
  listMarker,
  provide,
  slotFacet,
  injectFacet,
} from 'platejs';
import { definePlugin, ListPlugin } from 'platejs/react';

import { BlockList } from '@/registry/components/editor/block-list';
import { IndentKit } from '@/registry/components/editor/indent';
import { ListMarkerContextMenu } from '@/registry/components/editor/list-marker-context-menu';

export const ListKit = [
  ...IndentKit,
  ListPlugin.configure({
    inputRules: [
      BulletedListRules.markdown({ variant: '-' }),
      BulletedListRules.markdown({ variant: '*' }),
      OrderedListRules.markdown({ variant: '.' }),
      OrderedListRules.markdown({ variant: ')' }),
      TaskListRules.markdown({ checked: false }),
      TaskListRules.markdown({ checked: true }),
    ],
    targetPlugins: [
      PLUGINS.heading,
      PLUGINS.paragraph,
      PLUGINS.blockquote,
      PLUGINS.codeBlock,
      PLUGINS.details,
      PLUGINS.image,
      PLUGINS.upload,
    ],
  }),
  provide(injectFacet, {
    inject: {
      isElement: true,
      nodeProps: {
        nodeKey: 'listType',
        query: ({
          nodeProps,
        }: {
          nodeProps: { readonly element?: ElementNode };
        }) => {
          const { element } = nodeProps;

          return element?.listType === 'bulleted';
        },
        transformProps: ({
          editor,
          element,
          props,
        }: {
          editor: Editor;
          element?: ElementNode;
          props: Readonly<Record<string, unknown>> & {
            readonly style?: Readonly<Record<string, unknown>>;
          };
        }) => {
          const marker = element ? listMarker(editor, element) : undefined;
          const indent =
            typeof element?.indent === 'number' && element.indent > 0
              ? element.indent
              : 0;

          return {
            ...props,
            'data-list-marker': marker?.label,
            role: 'listitem',
            style: {
              ...props.style,
              ...(indent > 0 && {
                '--editor-indent-start': `${indent * 24}px`,
              }),
              display: 'list-item',
              listStyleType: marker?.cssStyle ?? element?.listStyle,
            },
          };
        },
      },
    },
    pluginKey: ListPlugin.key,
    targetPlugins: [
      PLUGINS.heading,
      PLUGINS.paragraph,
      PLUGINS.blockquote,
      PLUGINS.codeBlock,
      PLUGINS.details,
      PLUGINS.image,
      PLUGINS.upload,
    ],
  }),
  provide(slotFacet, {
    component: BlockList,
    name: 'wrapNodeChildren',
    pluginKey: ListPlugin.key,
  }),
  definePlugin({
    key: 'listMarkerMenuUi',
    build() {
      return [
        provide(slotFacet, {
          component: ListMarkerContextMenu,
          name: 'afterEditable',
          pluginKey: 'listMarkerMenuUi',
        }),
      ];
    },
  }),
];
