/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const columnValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Marlow R2 launch brief</hheading>
    <element type="horizontalRule">
      <htext />
    </element>
    <hcolumngroup>
      <hcolumn>
        <hheading level={3}>Why now</hheading>
        <hp>Reporters lose hours typing up tape.</hp>
        <hp indent={1} listType="bulleted">
          Phone mics clip in wind
        </hp>
        <hp indent={1} listType="bulleted">
          Transcripts land a day late
        </hp>
      </hcolumn>
      <hcolumn>
        <hheading level={3}>Before launch</hheading>
        <hp>Mara signs these off on Friday.</hp>
        <hp checked indent={1} listType="task">
          Battery drain test
        </hp>
        <hp checked={false} indent={1} listType="task">
          Print the start cards
        </hp>
      </hcolumn>
    </hcolumngroup>
    <hcolumngroup>
      <hcolumn width={7}>
        <hheading level={3}>What ships</hheading>
        <hp>
          The R2 is a pocket recorder that transcribes while people talk.{' '}
          <htext bold>Ten of twelve</htext> test newsrooms asked to keep theirs.
        </hp>
        <hcallout variant="warning">
          <hp>
            Cartons must leave the printer by <htext bold>19 Feb</htext>, or
            launch slips a week.
          </hp>
        </hcallout>
      </hcolumn>
      <hcolumn width={3}>
        <hheading level={3}>Facts</hheading>
        <hp>
          <htext bold>Cost</htext> $249
        </hp>
        <hp>
          <htext bold>Out</htext> 9 Mar
        </hp>
        <hp>
          <htext bold>Lead</htext> Mara
        </hp>
        <hp>
          <htext bold>Run</htext> 4k
        </hp>
      </hcolumn>
    </hcolumngroup>
    <hcolumngroup>
      <hcolumn>
        <hheading level={3}>Pilot</hheading>
        <hp>
          <htext bold>1 Feb</htext>
        </hp>
        <hp>Twelve newsrooms record live interviews.</hp>
      </hcolumn>
      <hcolumn>
        <hheading level={3}>Presale</hheading>
        <hp>
          <htext bold>16 Feb</htext>
        </hp>
        <hp>The site opens with an early price of $199.</hp>
      </hcolumn>
      <hcolumn>
        <hheading level={3}>Launch</hheading>
        <hp>
          <htext bold>9 Mar</htext>
        </hp>
        <hp>Orders ship to 14 countries on day one.</hp>
      </hcolumn>
    </hcolumngroup>
  </fragment>
);
