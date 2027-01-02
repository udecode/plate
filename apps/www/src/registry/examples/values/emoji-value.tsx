/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const emojiValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Emoji</hheading>
    <hp>Express yourself with a touch of fun 🎉 and emotion 😃.</hp>
    <hp>Pick from the toolbar or type a colon to open the combobox.</hp>
  </fragment>
);
