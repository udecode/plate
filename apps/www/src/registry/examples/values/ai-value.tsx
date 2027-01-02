/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const AI_VALUE_RESULTS =
  'Beta teams cut weekly CRM reconciliation from about six hours to under one, and support tickets about stale pipeline data dropped by half. The announcement leads with that time saved, not the integration list.';

export const aiValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Q4 Launch Brief: Meridian Sync</hheading>
    <hp>
      Meridian Sync ships to every Team and Business workspace on November 12.
      It replaces nightly CSV exports with live two-way sync between Meridian
      and Salesforce.
    </hp>
    <hp>{AI_VALUE_RESULTS}</hp>
    <hcallout variant="warning">
      <hp>
        <htext bold>Open risk:</htext> Salesforce caps API calls per org, so
        accounts above 40,000 records stay on the beta flag until batched writes
        land in late October.
      </hp>
    </hcallout>
    <hheading level={3}>Milestones</hheading>
    <htable>
      <htr>
        <hth>
          <hp>Phase</hp>
        </hth>
        <hth>
          <hp>Owner</hp>
        </hth>
        <hth>
          <hp>Target</hp>
        </hth>
      </htr>
      <htr>
        <htd>
          <hp>Private beta</hp>
        </htd>
        <htd>
          <hp>Priya Shah</hp>
        </htd>
        <htd>
          <hp>Oct 15</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>Docs & pricing</hp>
        </htd>
        <htd>
          <hp>Marcus Lee</hp>
        </htd>
        <htd>
          <hp>Oct 29</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>General launch</hp>
        </htd>
        <htd>
          <hp>Dana Ortiz</hp>
        </htd>
        <htd>
          <hp>Nov 12</hp>
        </htd>
      </htr>
    </htable>
    <hheading level={3}>Rollout checklist</hheading>
    <hp indent={1} listType="bulleted">
      Turn on sync for 10% of workspaces on launch day
    </hp>
    <hp indent={1} listType="bulleted">
      Publish the Salesforce setup guide and API limits FAQ
    </hp>
    <hp indent={1} listType="bulleted">
      Walk support through the rollback path before GA
    </hp>
  </fragment>
);
