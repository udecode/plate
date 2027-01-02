/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const dateValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Date</hheading>
    <hp>
      Insert and display dates within your text using inline date elements.
      These dates can be easily selected and modified using a calendar
      interface.
    </hp>
    <hp>
      Try selecting{' '}
      <hdate value="2024-01-01">
        <htext />
      </hdate>{' '}
      or{' '}
      <hdate value="2025-05-08">
        <htext />
      </hdate>
      .
    </hp>
  </fragment>
);
