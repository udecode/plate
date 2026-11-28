/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const lineHeightValue: Value = (
  <fragment>
    <hheading level={2}>行高</hheading>
    <hp>
      这段文字使用默认行高。选中一个块，再在工具栏中选择数值，即可调整它的行间距。
    </hp>
    <hp lineHeight={1.5}>这段文字的行高是 1.5，让长文本更舒展。</hp>
    <hp lineHeight={2}>这段文字的行高是 2，行间距加倍。</hp>
  </fragment>
);
