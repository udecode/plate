/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const lineHeightValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>The Reading Room at Low Tide</hheading>
    <hp lineHeight={1.2} spaceAfter={16}>
      Second draft for the spring issue. A former customs house is now a public
      library, and the tide decides where its readers sit.
    </hp>
    <hheading level={3} keepWithNext spaceBefore={20}>
      1. Arriving by water
    </hheading>
    <hp lineHeight={2}>
      The ferry still lands where the customs officers once counted barrels, so
      most visitors meet the library from below. At low water the stone steps
      run eleven treads down to the mud, and the building looks a full storey
      taller than it does at noon. The architects kept every tread, including
      the four that spend half the day under water. A board beside the lowest
      one gives the time of the next high tide in chalk.
    </hp>
    <hp lineHeight={1.2} spaceAfter={12} spaceBefore={12}>
      <htext italic>
        Field notebook, 6 March, 7:40 a.m. Tide out. Nine people in the room and
        nobody at the desks. They have pulled their chairs to the north window
        to watch the channel fill, and the librarian no longer objects.
      </htext>
    </hp>
    <hp lineHeight={2}>
      The north window is the only large opening in the room, and it was nearly
      left out. The first scheme lit the shelves from above and treated the
      estuary as a view to be rationed. A winter of site visits changed that:
      the water throws a slow, moving light across the ceiling, and readers
      follow it from table to table as the afternoon goes on.
    </hp>
    <hheading level={3} keepWithNext spaceBefore={20}>
      Works cited
    </hheading>
    <hp lineHeight={1.2} spaceAfter={10}>
      Alexander, Christopher, Sara Ishikawa, and Murray Silverstein. A Pattern
      Language: Towns, Buildings, Construction. New York: Oxford University
      Press, 1977.
    </hp>
    <hp lineHeight={1.2} spaceAfter={10}>
      Tanizaki, Jun'ichirō. In Praise of Shadows. Translated by Thomas J. Harper
      and Edward G. Seidensticker. New Haven: Leete's Island Books, 1977.
    </hp>
  </fragment>
);
