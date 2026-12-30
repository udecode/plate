'use client';

import { chainAt, elementOf, point } from 'platejs';
import { BlockPlaceholderPlugin } from 'platejs/react';

export const BlockPlaceholderKit = [
  BlockPlaceholderPlugin.configure({
    initialState: {
      className:
        'relative before:pointer-events-none before:absolute before:text-muted-foreground before:content-[attr(data-placeholder)] print:before:hidden',
      placeholder: ({ editor, key, node, type }) => {
        const block = elementOf(editor, key);
        const chain = block ? chainAt(editor, point(block.at, block.root)) : [];
        if (chain.some((ancestor) => ancestor.node.type === 'tableCell')) {
          return undefined;
        }
        if (type === 'heading') {
          return `Heading ${typeof node.level === 'number' ? node.level : 1}`;
        }
        if (type === 'summary') {
          return typeof node.level === 'number'
            ? `Toggle heading ${node.level}`
            : 'Toggle';
        }
        if (type !== 'paragraph') return undefined;
        if (node.listType === 'task') return 'To-do';
        if (typeof node.listType === 'string') return 'List';
        if (chain.length === 0) return 'Type something...';

        const parent = chain.at(-1)?.node;
        if (!parent) return undefined;
        if (parent.type === 'blockquote') return 'Quote';
        if (
          parent.type === 'callout' ||
          parent.type === 'column' ||
          parent.type === 'details'
        ) {
          return 'Type something...';
        }

        return undefined;
      },
    },
  }),
];
