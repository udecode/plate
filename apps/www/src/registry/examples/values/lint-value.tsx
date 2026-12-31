/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const lintValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Q3 Product Release Notes</hheading>
    <hp>
      Our new billing dashboard really simplifies invoice reviews for finance
      teams , cutting monthly close time in half.
    </hp>
    <hp>
      Customers can export ledger entries in one click and basically reconcile
      payouts without manual spreadsheets.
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
    <hp>Webhook configuration:</hp>
    <hcodeblock language="javascript">
      {"const config = { really: true , notify: 'e-mail' };"}
    </hcodeblock>
  </fragment>
);
