/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const columnValue: Value = (
  <fragment>
    <hheading level={2}>分栏</hheading>
    <hp>
      拖动两栏之间的分隔线可以调整宽度。点击分栏组内部，可从工具栏选择布局预设；悬停在某一栏上，可拖动它或打开操作菜单。
    </hp>
    <hcolumngroup>
      <hcolumn>
        <hheading level={3}>等宽</hheading>
        <hp>每一栏的权重都是 1。</hp>
      </hcolumn>
      <hcolumn>
        <hheading level={3}>分栏</hheading>
        <hp>它们平分整行宽度。</hp>
      </hcolumn>
    </hcolumngroup>
    <hcolumngroup>
      <hcolumn width={7}>
        <hheading level={3}>主栏</hheading>
        <hp>这一栏的权重是 7。</hp>
      </hcolumn>
      <hcolumn width={3}>
        <hheading level={3}>侧栏</hheading>
        <hp>这一栏的权重是 3。</hp>
      </hcolumn>
    </hcolumngroup>
  </fragment>
);
