/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const timelineValue: Value = (
  <fragment>
    <hheading id="tl-headline" level={1}>
      Q3 Launch Brief
    </hheading>
    <hp>
      Ledger 3.0 ships to every workspace on September 18. Offline drafts, a
      faster search index, and shared templates land together, so support,
      sales, and docs move on one date.
    </hp>
    <hp>
      Priya owns the rollout and Marco owns the migration. Anything that slips
      past the September 4 freeze waits for 3.1.
    </hp>
    <hblockquote id="tl-metrics">
      <hp>
        Beta numbers: 41% faster cold search, 2.3x more drafts finished offline,
        and 12 support tickets per 1,000 users, down from 19.
      </hp>
    </hblockquote>
    <hp>
      Next steps: finish the pricing page by Friday, record the walkthrough
      video, and send the customer email draft to legal before Tuesday.
    </hp>
    <hp>
      Open risk: the EU data region needs one more load test. If it fails, EU
      workspaces get 3.0 a week later.
    </hp>
  </fragment>
);
