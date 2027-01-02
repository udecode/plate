/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const iframeValue: readonly NodeJSON[] = (
  <fragment>
    <hp>
      在这个示例中，文档被渲染到一个受控的 <htext code>iframe</htext> 中。
      当您需要将编辑器内容的样式与处理UI的样式分开时，这种方法
      <htext italic>特别</htext>有用。
    </hp>
    <hp>
      这也是预览 CSS 中的<htext bold>媒体查询</htext>唯一可靠的方法。
    </hp>
  </fragment>
);
