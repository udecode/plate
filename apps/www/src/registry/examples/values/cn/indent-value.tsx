/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const indentValue: Value = (
  <fragment>
    <hheading level={2}>缩进</hheading>
    <hp>使用工具栏为选中的块增加或减少缩进。这段文字没有缩进。</hp>
    <hp indent={1}>这段文字缩进一级。</hp>
    <hp indent={2}>这段文字缩进两级，看起来像是上一段的一部分。</hp>
  </fragment>
);
