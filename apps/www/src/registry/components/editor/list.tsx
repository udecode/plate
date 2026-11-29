'use client';

import {
  BulletedListRules,
  OrderedListRules,
  PLUGINS,
  TaskListRules,
} from 'platejs';
import { ListPlugin } from 'platejs/react';

import { BlockList } from '@/registry/components/editor/block-list';
import { IndentKit } from '@/registry/components/editor/indent';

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
    inject: {
      isElement: true,
      nodeProps: {
        nodeKey: 'listType',
        query: ({ nodeProps }) => {
          const { element } = nodeProps;

          return element?.listType === 'bulleted';
        },
        transformProps: ({ element, props }) => ({
          ...props,
          role: 'listitem',
          style: {
            ...props.style,
            display: 'list-item',
            listStyleType: element?.listStyle,
          },
        }),
      },
    },
    slots: {
      wrapNodeChildren: BlockList,
    },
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
];
