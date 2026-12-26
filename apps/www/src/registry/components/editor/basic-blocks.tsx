'use client';

import {
  BlockquoteRules,
  HeadingRules,
  HorizontalRuleRules,
  domElementSpecFacet,
  editingRuleFacet,
  keymap,
  provide,
} from 'platejs';
import {
  BlockquotePlugin,
  HeadingPlugin,
  HorizontalRulePlugin,
  ParagraphPlugin,
  headingToggle,
} from 'platejs/react';

import {
  BLOCKQUOTE_DOM_SPEC,
  getHeadingDomSpec,
  HR_DOM_SPEC,
  PARAGRAPH_DOM_SPEC,
} from '@/registry/components/editor/basic-blocks-spec';

export const BasicBlocksKit = [
  ParagraphPlugin,
  provide(domElementSpecFacet, {
    renderer: () => PARAGRAPH_DOM_SPEC,
    type: ParagraphPlugin.key,
  }),
  HeadingPlugin.configure({ inputRules: [HeadingRules.markdown()] }),
  provide(domElementSpecFacet, {
    renderer: (element) => getHeadingDomSpec(element),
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
  provide(domElementSpecFacet, {
    renderer: () => BLOCKQUOTE_DOM_SPEC,
    type: BlockquotePlugin.key,
  }),
  keymap(BlockquotePlugin.key, { toggle: { keys: 'mod+shift+period' } }),
  HorizontalRulePlugin.configure({
    inputRules: [HorizontalRuleRules.markdown()],
  }),
  provide(domElementSpecFacet, {
    renderer: () => HR_DOM_SPEC,
    type: HorizontalRulePlugin.key,
  }),
] as const;
