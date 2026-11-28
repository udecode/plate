/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const lineHeightValue: Value = (
  <fragment>
    <hheading level={2}>Line Height</hheading>
    <hp>
      This paragraph uses the default line height. Select a block and pick a
      value in the toolbar to change the spacing between its lines.
    </hp>
    <hp lineHeight={1.5}>
      This paragraph uses a line height of 1.5, which gives long text a little
      more room to breathe.
    </hp>
    <hp lineHeight={2}>
      This paragraph uses a line height of 2, which doubles the spacing between
      its lines.
    </hp>
  </fragment>
);
