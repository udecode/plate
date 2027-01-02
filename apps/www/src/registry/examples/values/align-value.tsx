/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const alignValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>The Autumn Print Edition</hheading>
    <hp textAlign="right">
      <htext italic>Zurich, October 14, 2026</htext>
    </hp>
    <hp>
      Before the autumn issue leaves the bindery, we wanted to share why these
      pages feel calmer than our spring edition. Most of the work happened in
      the margins rather than the headlines.
    </hp>
    <hp textAlign="justify">
      For six months our editors tested narrower columns, taller leading, and
      quieter rules across three uncoated paper stocks. Long essays hold
      attention best when each line settles into a steady horizontal measure,
      guiding the eye smoothly from one margin to the next across dense
      passages. We kept headings brisk, pared back decorative dividers, and gave
      every spread generous breathing room so arguments can unfold without
      visual noise.
    </hp>
    <hp textAlign="center">
      <htext italic>
        "A well-set page is felt before the first sentence is read."
      </htext>
    </hp>
    <hp textAlign="justify">
      The full catalog ships next Monday to subscribers in both print and
      digital editions, along with type specimens from the studio archive. If
      you spot a heading that needs more air or a margin that sits too close to
      the spine, write back to the desk. Every revision in our print room begins
      with a careful reader's note.
    </hp>
    <hp textAlign="right">
      <htext bold>Clara Lindqvist</htext>
      <htext> · Managing Editor</htext>
    </hp>
  </fragment>
);
