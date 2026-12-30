/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const tabbableValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>结账 v2 上线评审</hheading>
    <hp>支付团队 · 灰度版本已就绪，等待签核。</hp>
    <element kind="approval" type="tabbableCard">
      <htext />
    </element>
    <element kind="rollout" phase="ready" traffic={10} type="tabbableCard">
      <htext />
    </element>
    <hp>上线前检查（列表和代码块保留 Tab 缩进）：</hp>
    <hp indent={1} listType="bulleted">
      验证 Stripe Webhook 重试
    </hp>
    <hp indent={1} listType="bulleted">
      确认 Apple Pay 降级方案
    </hp>
    <hp indent={1} listType="bulleted">
      检查结账 p99 延迟
    </hp>
    <hcodeblock language="typescript">
      export const flags = {'{'}
      {'\n'}
      {'  checkoutV2: true,\n'}
      {'};'}
    </hcodeblock>
    <hp>所有检查通过后再投票。</hp>
    <element hold={1} kind="vote" ship={4} type="tabbableCard">
      <htext />
    </element>
    <hp>在此处按 Tab 键，焦点会移到 Send review 按钮。</hp>
  </fragment>
);
