/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const alignValue: Value = (
  <fragment>
    <hheading level={2}>Alignment</hheading>
    <hp>
      This paragraph has no alignment, so it follows the text direction. Pick
      Default in the toolbar to clear an alignment.
    </hp>
    <hp textAlign="center">This paragraph is centered.</hp>
    <hp textAlign="right">This paragraph is aligned right.</hp>
    <hp textAlign="justify">
      This paragraph is justified, so its lines stretch to fill the full width
      of the block, giving long passages clean edges on both sides.
    </hp>
  </fragment>
);
