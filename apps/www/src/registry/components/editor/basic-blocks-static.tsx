import {
  BlockquotePlugin,
  HeadingPlugin,
  HorizontalRulePlugin,
  ParagraphPlugin,
} from 'platejs';

import { BlockquoteElementStatic } from '@/registry/components/editor/blockquote-static';
import { HeadingElementStatic } from '@/registry/components/editor/heading-static';
import { HrElementStatic } from '@/registry/components/editor/horizontal-rule-static';
import { ParagraphElementStatic } from '@/registry/components/editor/paragraph-static';

export const BaseBasicBlocksKit = [
  ParagraphPlugin.configure({
    component: ParagraphElementStatic,
  }),
  HeadingPlugin.configure({ component: HeadingElementStatic }),
  BlockquotePlugin.configure({
    component: BlockquoteElementStatic,
  }),
  HorizontalRulePlugin.configure({
    component: HrElementStatic,
  }),
] as const;
