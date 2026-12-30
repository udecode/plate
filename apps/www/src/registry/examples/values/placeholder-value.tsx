/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const blockPlaceholderValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Placeholder</hheading>
    <hp>
      Show a placeholder when selecting an empty block. Try it out on the next
      block:
    </hp>
    <hp>
      <htext />
    </hp>
  </fragment>
);
