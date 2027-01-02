/** @jsxRuntime classic */
/** @jsx jsx */

import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const basicBlocksValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>块</hheading>
    <hp>轻松创建从 H1 到 H6 的各级标题，以构建你的内容结构，使其更有条理。</hp>
    <hblockquote>
      <hp>引用块可以在同一个容器中组合多个段落、引用列表和回复内容。</hp>
      <hp>当你需要保留引用层级时，可以继续在引用块内部嵌套引用块。</hp>
      <hblockquote>
        <hp>嵌套引用块可以清楚表达谁在回复谁。</hp>
      </hblockquote>
    </hblockquote>
    <hcodeblock language="javascript">
      {'// Use code blocks to showcase code snippets'}
      {'\n'}
      {'function greet() {'}
      {'\n'}
      {`  console.info('Hello World!');`}
      {'\n'}
      {'}'}
    </hcodeblock>
  </fragment>
);
