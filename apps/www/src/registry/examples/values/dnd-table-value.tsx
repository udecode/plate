/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const dndTableValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Offline mode launch readiness</hheading>
    <htable>
      <htr>
        <hth>
          <hp>
            <htext bold>Milestone</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>Owner</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>Status</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>Target</htext>
          </hp>
        </hth>
      </htr>
      <htr>
        <htd>
          <hp>Sync freeze</hp>
        </htd>
        <htd>
          <hp>Maya Chen</hp>
        </htd>
        <htd>
          <hp>Done</hp>
        </htd>
        <htd>
          <hp>Sep 11</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>Migration guide</hp>
        </htd>
        <htd>
          <hp>Theo Park</hp>
        </htd>
        <htd>
          <hp>In review</hp>
        </htd>
        <htd>
          <hp>Sep 17</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>Pricing page</hp>
        </htd>
        <htd>
          <hp>Ines Costa</hp>
        </htd>
        <htd>
          <hp>In progress</hp>
        </htd>
        <htd>
          <hp>Sep 21</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>Public launch</hp>
        </htd>
        <htd>
          <hp>Maya Chen</hp>
        </htd>
        <htd>
          <hp>Scheduled</hp>
        </htd>
        <htd>
          <hp>Sep 24</hp>
        </htd>
      </htr>
    </htable>
    <hcolumngroup>
      <hcolumn>
        <hp>
          <htext bold>In Scope</htext>
        </hp>
        <hp indent={1} listType="bulleted">
          Offline edits on web and desktop
        </hp>
        <hp indent={1} listType="bulleted">
          Automatic merge on reconnect
        </hp>
        <hp indent={1} listType="bulleted">
          Sync status in the sidebar
        </hp>
      </hcolumn>
      <hcolumn>
        <hp>
          <htext bold>Next Cycle</htext>
        </hp>
        <hp indent={1} listType="bulleted">
          Offline edits on iOS and Android
        </hp>
        <hp indent={1} listType="bulleted">
          Per-folder sync controls
        </hp>
        <hp indent={1} listType="bulleted">
          Storage limits for admins
        </hp>
      </hcolumn>
    </hcolumngroup>
    <hcallout icon="📌">
      <hp>
        <htext bold>Go/no-go:</htext>
        {' Tuesday, Sep 22 at 10\u00A0AM\u00A0PT. Maya decides.'}
      </hp>
    </hcallout>
  </fragment>
);
