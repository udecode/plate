'use client';

import {
  BlockquotePlugin,
  BlockquoteRules,
  blockquoteToggle,
  domElementSpecFacet,
  draw,
  findAbove,
  HeadingPlugin,
  HeadingRules,
  headingToggle,
  HorizontalRulePlugin,
  HorizontalRuleRules,
  InsertBreak,
  keymap,
  override,
  ParagraphPlugin,
  provide,
  setBlock,
} from 'platejs';

import {
  BLOCKQUOTE_DOM_SPEC,
  getHeadingDomSpec,
  HR_DOM_SPEC,
  PARAGRAPH_DOM_SPEC,
} from '@/registry/components/editor/basic-blocks-spec';

export const BasicBlocksKit = [
  ParagraphPlugin,
  provide(domElementSpecFacet, {
    renderer: () => draw(PARAGRAPH_DOM_SPEC),
    type: ParagraphPlugin.key,
  }),
  HeadingPlugin.configure({ inputRules: [HeadingRules.markdown()] }),
  provide(domElementSpecFacet, {
    renderer: (element) => draw(getHeadingDomSpec(element)),
    type: HeadingPlugin.key,
  }),
  override(InsertBreak, ({ input, next, tx }) => {
    if (input.soft) return next();
    const heading = findAbove(tx, HeadingPlugin.key);
    if (!heading || heading.start !== heading.end) return next();
    setBlock(tx, { type: ParagraphPlugin.key });
    return true;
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
    renderer: () => draw(BLOCKQUOTE_DOM_SPEC),
    type: BlockquotePlugin.key,
  }),
  keymap(BlockquotePlugin.key, {
    toggle: {
      handler: ({ editor }) => {
        blockquoteToggle(editor);
      },
      keys: 'mod+shift+.',
    },
  }),
  HorizontalRulePlugin.configure({
    inputRules: [HorizontalRuleRules.markdown()],
  }),
  provide(domElementSpecFacet, {
    renderer: () => draw(HR_DOM_SPEC),
    type: HorizontalRulePlugin.key,
  }),
] as const;
