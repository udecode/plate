/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const alignValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>秋季刊排版札记</hheading>
    <hp textAlign="right">
      <htext italic>苏黎世 · 2026 年 10 月 14 日</htext>
    </hp>
    <hp>
      在秋季刊离开装订厂之前，我们想分享这一期版面为何比春季刊更加克制。大多数调整并没有落在标题上，而是发生在留白与行距之间。
    </hp>
    <hp textAlign="justify">
      过去六个月里，编辑部在三种未涂布纸张上反复测试更紧凑的栏宽、更舒展的行高以及更轻的分隔线。长文阅读最看重稳定的版心节奏，让视线在段落之间自然回行，而不会被参差不齐的句尾打断。我们收敛了标题体量，去掉了多余的装饰边框，让每个跨页都拥有足够呼吸空间，使论述本身成为主角。
    </hp>
    <hp textAlign="center">
      <htext italic>“真正好的版式，在读到第一个字之前就能被感受到。”</htext>
    </hp>
    <hp textAlign="justify">
      完整目录与字体样本将于下周一同步寄出给纸本与数字版订阅者。如果你发现某处标题需要更多留白，或某段页边距略显局促，欢迎直接回信。印厂里的每一次改版，往往都始于读者在页边写下的一行批注。
    </hp>
    <hp textAlign="right">
      <htext bold>Clara Lindqvist</htext>
      <htext> · 主编</htext>
    </hp>
  </fragment>
);
