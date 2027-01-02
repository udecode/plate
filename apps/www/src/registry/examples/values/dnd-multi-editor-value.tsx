/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const dndDocumentValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={3}>Q3 launch: Offline mode</hheading>
    <hcallout icon="🚀">
      <hp>
        <htext bold>Ships Thu, Sep 24</htext> at 9 AM PT
      </hp>
    </hcallout>
    <hp checked={true} indent={1} listType="task">
      Sync engine passes the soak test
    </hp>
    <hp checked={true} indent={1} listType="task">
      Beta feedback sorted with Support
    </hp>
    <hp checked={false} indent={1} listType="task">
      Record the 60-second demo
    </hp>
    <hp checked={false} indent={1} listType="task">
      Verify offline queue on slow 3G
    </hp>
    <hp>Owner: Maya Chen. Fallback is Sep 29.</hp>
  </fragment>
);

export const dndOtherEditorValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={3}>Week of September 14</hheading>
    <hp indent={1} listType="bulleted">
      Sync conflicts down 38% since beta 2
    </hp>
    <hp indent={1} listType="bulleted">
      Docs review closed on all 12 pages
    </hp>
    <hp indent={1} listType="bulleted">
      Next: confirm the launch-day rota
    </hp>
    <hheading level={4}>Decisions</hheading>
    <hp indent={1} listType="bulleted">
      Ship web and desktop together on Sep 24
    </hp>
    <hp indent={1} listType="bulleted">
      Hold mobile offline sync for Q4
    </hp>
    <hheading level={4}>Open risks</hheading>
    <hp indent={1} listType="bulleted">
      Large attachments pause on metered links
    </hp>
    <hp indent={1} listType="bulleted">
      Support needs final FAQ macros by Tue
    </hp>
    <hp>Compiled by Theo Park for Friday review.</hp>
  </fragment>
);
