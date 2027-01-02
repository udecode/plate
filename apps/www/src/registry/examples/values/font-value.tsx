/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const fontValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Typography &amp; Colors</hheading>
    <hp>
      Change{' '}
      <htext fontFamily='Georgia, Cambria, "Times New Roman", serif'>
        font family
      </htext>
      , <htext fontSize="20px">font size</htext>, and{' '}
      <htext color="white" backgroundColor="#df4538">
        m
      </htext>
      <htext color="white" backgroundColor="#e2533a">
        u
      </htext>
      <htext color="white" backgroundColor="#e6603d">
        l
      </htext>
      <htext color="white" backgroundColor="#e96f40">
        t
      </htext>
      <htext color="white" backgroundColor="#ec7d43">
        i
      </htext>
      <htext color="white" backgroundColor="#ef8a45">
        p
      </htext>
      <htext color="white" backgroundColor="#f29948">
        l
      </htext>
      <htext color="white" backgroundColor="#f5a74b">
        e
      </htext>{' '}
      <htext color="rgb(252, 109, 38)">font</htext> and{' '}
      <htext color="white" backgroundColor="rgb(252, 109, 38)">
        background
      </htext>{' '}
      colors directly from the toolbar.
    </hp>
  </fragment>
);
