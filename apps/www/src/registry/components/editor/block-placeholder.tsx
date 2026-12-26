'use client';

import {
  type Editor,
  type ElementNode,
  isElementNode,
  nodesAbove,
  nodesParent,
} from 'platejs';
import { BlockPlaceholderPlugin } from 'platejs/react';

export const BlockPlaceholderKit = [
  BlockPlaceholderPlugin.configure({
    initialState: {
      className:
        'relative before:pointer-events-none before:absolute before:text-muted-foreground/80 before:content-[attr(placeholder)] print:before:hidden',
      placeholder: ({
        editor,
        node,
        path,
        type,
      }: {
        editor: Editor;
        node: ElementNode;
        path: readonly number[];
        type: string;
      }) => {
        if (
          path.length > 1 &&
          nodesAbove(editor, {
            at: path,
            match: (ancestor) =>
              isElementNode(ancestor) && ancestor.type === 'tableCell',
          })
        ) {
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
        if (path.length === 1) return 'Type something...';

        const parent = nodesParent(editor, path)?.[0];

        if (!isElementNode(parent)) return undefined;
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
