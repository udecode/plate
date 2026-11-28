/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const alignValue: Value = (
  <fragment>
    <hheading level={2}>对齐</hheading>
    <hp>
      这段文字没有设置对齐，因此跟随文本方向。在工具栏中选择“默认”可以清除对齐。
    </hp>
    <hp textAlign="center">这段文字居中对齐。</hp>
    <hp textAlign="right">这段文字右对齐。</hp>
    <hp textAlign="justify">
      这段文字两端对齐，每一行都会拉伸到块的整个宽度，让长段落的左右两侧都保持整齐的边缘。
    </hp>
  </fragment>
);
