'use client';

import {
  BulletedListRules,
  definePlugin,
  inject,
  OrderedListRules,
  PLUGINS,
  TaskListRules,
  wrapNode,
} from 'platejs';
import { ListPlugin, slotView } from 'platejs/react';
import type * as React from 'react';

import { BlockList } from '@/registry/components/editor/block-list';
import { IndentKit } from '@/registry/components/editor/indent';
import { ListMarkerContextMenu } from '@/registry/components/editor/list-marker-context-menu';

const LIST_TARGETS = [
  PLUGINS.heading,
  PLUGINS.paragraph,
  PLUGINS.blockquote,
  PLUGINS.codeBlock,
  PLUGINS.details,
  PLUGINS.image,
  PLUGINS.upload,
] as const;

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
    targetPlugins: [...LIST_TARGETS],
  }),
  wrapNode(
    (props) => {
      const Wrapper = BlockList({
        ...props,
        children: props.children as React.ReactNode,
      });
      return Wrapper
        ? (inner) =>
            Wrapper({
              ...inner,
              children: inner.children as React.ReactNode,
            })
        : undefined;
    },
    { key: 'list', targets: LIST_TARGETS }
  ),
  inject((node) => {
    if (node.listType !== 'bulleted') return null;
    const indent =
      typeof node.indent === 'number' && node.indent > 0 ? node.indent : 0;

    return {
      attrs: { role: 'listitem' },
      style: {
        ...(indent > 0 && { '--editor-indent-start': `${indent * 24}px` }),
        display: 'list-item',
        listStyleType:
          typeof node.listStyle === 'string' ? node.listStyle : undefined,
      },
    };
  }, LIST_TARGETS),
  definePlugin({
    key: 'listMarkerMenuUi',
    build() {
      return [slotView('afterEditable', ListMarkerContextMenu)];
    },
  }),
];
