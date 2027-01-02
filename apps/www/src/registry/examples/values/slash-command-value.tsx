/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const slashCommandValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>
      <htext>Slash Command</htext>
    </hheading>
    <hp>
      <htext>
        The slash menu provides quick access to various formatting options and
        content types.
      </htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>Type '/' anywhere in your document to open the slash menu.</htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>
        Start typing to filter options or use arrow keys to navigate.
      </htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>Press Enter or click to select an option.</htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>Press Escape to close the menu without selecting.</htext>
    </hp>
    <hp>Available options include:</hp>
    <hp indent={1} listType="bulleted">
      <htext>
        Blocks: Headings, Lists, Details, Callout, Divider, Code Block, Table
      </htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>
        Media &amp; Inline: Image, Video, Audio, File, Embed, Date, Equation,
        Footnote
      </htext>
    </hp>
    <hp indent={1} listType="bulleted">
      <htext>
        Turn into &amp; Actions: type /turn h2 to convert a block in place, /dup
        to duplicate, or /del to delete
      </htext>
    </hp>
  </fragment>
);
