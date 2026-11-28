/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

jsx;

export const indentValue: Value = (
  <fragment>
    <hheading level={2}>Indentation</hheading>
    <hp>
      Use the toolbar to indent or outdent the selected blocks. This paragraph
      has no indent.
    </hp>
    <hp indent={1}>This paragraph is indented one level.</hp>
    <hp indent={2}>
      This paragraph is indented two levels, so it reads as part of the one
      above.
    </hp>
  </fragment>
);
