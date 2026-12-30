/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const timelineValue: readonly NodeJSON[] = (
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
    <hheading level={2}>Rollout schedule</hheading>
    <hp>
      September 4: feature freeze and final migration rehearsal on the staging
      cluster. All breaking schema updates lock at 17:00 UTC.
    </hp>
    <hp>
      September 11: early access opens to the 40 design-partner workspaces with
      live telemetry monitoring for offline sync conflicts and cold-start index
      rebuilds.
    </hp>
    <hp>
      September 18: general availability across US and EU regions, paired with
      the updated help center guides and in-app changelog banner.
    </hp>
    <hheading level={2}>Support readiness</hheading>
    <hp>
      Every queue lead gets the offline-sync troubleshooting playbook on
      September 10. Escalation paths route directly to the storage team for the
      first 72 hours after launch.
    </hp>
    <hp>
      Billing and enterprise migration FAQs stay pinned in the internal support
      hub so account teams answer upgrade questions without waiting on
      engineering.
    </hp>
    <hheading level={2}>Post-launch checks</hheading>
    <hp>
      Track search p95 latency, offline draft merge error rates, and template
      adoption daily through September 25 before closing the 3.0 launch retro.
    </hp>
  </fragment>
);
