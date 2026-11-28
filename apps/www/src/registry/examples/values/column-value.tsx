/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const columnValue: Value = (
  <fragment>
    <hheading level={2}>Columns</hheading>
    <hp>
      Drag the divider between two columns to resize them. Click inside a column
      group to pick a layout preset from its toolbar, and hover a column to drag
      it or open its actions.
    </hp>
    <hcolumngroup>
      <hcolumn>
        <hheading level={3}>Equal</hheading>
        <hp>Each column has a weight of 1.</hp>
      </hcolumn>
      <hcolumn>
        <hheading level={3}>Columns</hheading>
        <hp>They share the row evenly.</hp>
      </hcolumn>
    </hcolumngroup>
    <hcolumngroup>
      <hcolumn width={7}>
        <hheading level={3}>Main</hheading>
        <hp>This column has a weight of 7.</hp>
      </hcolumn>
      <hcolumn width={3}>
        <hheading level={3}>Sidebar</hheading>
        <hp>This one has a weight of 3.</hp>
      </hcolumn>
    </hcolumngroup>
  </fragment>
);
