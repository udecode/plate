/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const lintValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>发布说明</hheading>
    <hp>
      新的账单面板让财务团队审核发票更轻松，月末结账时间缩短了一半。以下是面向海外客户的英文版本。
    </hp>
    <hp>
      Our new billing dashboard really simplifies invoice reviews for finance
      teams , cutting monthly close time in half.
    </hp>
    <hp>
      Need help migrating your workspace? Send an e-mail to support or check the
      status page on our web site for live updates.
    </hp>
    <hblockquote>
      <hp>
        Automated payouts really saved our operations team hours every week ,
        especially during quarter-end close.
      </hp>
    </hblockquote>
    <hp>Webhook 配置：</hp>
    <hcodeblock language="javascript">
      {"const config = { really: true , notify: 'e-mail' };"}
    </hcodeblock>
  </fragment>
);
