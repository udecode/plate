'use client';

import {
  BlockquoteRules,
  HeadingRules,
  HorizontalRuleRules,
  provide,
  editingRuleFacet,
  keymap,
} from 'platejs';
import {
  BlockquotePlugin,
  HeadingPlugin,
  HorizontalRulePlugin,
  ParagraphPlugin,
  headingToggle,
  nodeView,
} from 'platejs/react';

import { BlockquoteElement } from '@/registry/components/editor/blockquote';
import { HeadingElement } from '@/registry/components/editor/heading';
import { HrElement } from '@/registry/components/editor/horizontal-rule';
import { ParagraphElement } from '@/registry/components/editor/paragraph';

export const BasicBlocksKit = [
  ParagraphPlugin,
  nodeView({
    spec: () => ParagraphElement.domSpec(),
    type: ParagraphPlugin.key,
  }),
  HeadingPlugin.configure({ inputRules: [HeadingRules.markdown()] }),
  nodeView({
    spec: (element) => HeadingElement.domSpec({ element }),
    type: HeadingPlugin.key,
  }),
  provide(editingRuleFacet, {
    break: { empty: 'reset' },
    pluginKey: HeadingPlugin.key,
    type: HeadingPlugin.key,
  }),
  keymap(HeadingPlugin.key, {
    toggleHeading1: {
      handler: ({ editor }) => {
        headingToggle(editor, { level: 1 });
      },
      keys: 'mod+alt+digit1',
    },
    toggleHeading2: {
      handler: ({ editor }) => {
        headingToggle(editor, { level: 2 });
      },
      keys: 'mod+alt+digit2',
    },
    toggleHeading3: {
      handler: ({ editor }) => {
        headingToggle(editor, { level: 3 });
      },
      keys: 'mod+alt+digit3',
    },
    toggleHeading4: {
      handler: ({ editor }) => {
        headingToggle(editor, { level: 4 });
      },
      keys: 'mod+alt+digit4',
    },
    toggleHeading5: {
      handler: ({ editor }) => {
        headingToggle(editor, { level: 5 });
      },
      keys: 'mod+alt+digit5',
    },
    toggleHeading6: {
      handler: ({ editor }) => {
        headingToggle(editor, { level: 6 });
      },
      keys: 'mod+alt+digit6',
    },
  }),
  BlockquotePlugin.configure({ inputRules: [BlockquoteRules.markdown()] }),
  nodeView({
    spec: () => BlockquoteElement.domSpec(),
    type: BlockquotePlugin.key,
  }),
  keymap(BlockquotePlugin.key, { toggle: { keys: 'mod+shift+period' } }),
  HorizontalRulePlugin.configure({
    inputRules: [HorizontalRuleRules.markdown()],
  }),
  nodeView({
    spec: () => HrElement.domSpec(),
    type: HorizontalRulePlugin.key,
  }),
] as const;
