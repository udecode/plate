/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const floatingToolbarValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>浮动工具栏</hheading>
    <hp>浮动工具栏为选中的文本提供快速访问格式化选项和操作的功能。</hp>
    <hp>如何使用浮动工具栏：</hp>
    <hp indent={1} listType="bulleted">
      <htext>选择任意文本即可调出浮动工具栏。</htext>
    </hp>
    <hp>使用浮动工具栏，您可以：</hp>
    <hp indent={1} listType="bulleted">
      <htext>请求 AI 协助</htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>为选中的文本添加评论</htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>将一种块类型转换为另一种</htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>应用文本格式：粗体、斜体、下划线、删除线、代码</htext>
    </hp>
    <hp>
      <htext>试着选择下面的一些文本，看看浮动工具栏的实际效果：</htext>
    </hp>
    <hp>
      <htext bold>粗体文本</htext>
      <htext>、</htext>
      <htext italic>斜体文本</htext>
      <htext>、</htext>
      <htext underline>带下划线的文本</htext>
      <htext>，以及</htext>
      <htext bold italic underline>
        组合格式
      </htext>
      <htext>。</htext>
    </hp>
  </fragment>
);
