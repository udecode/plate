/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const findValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={1}>Ledger v2.2 Release Brief</hheading>
    <hp>
      This Ledger release brief covers what ships in v2.2, what slips to v2.3,
      and who signs off before Friday. Status: DRAFT. Owner: Priya Nair.
    </hp>
    <hheading level={2}>What ships</hheading>
    <hp>
      Draft folders sync across devices, so a draft started on the train opens
      on your laptop. Shared links respect workspace roles, and export remembers
      your last format.
    </hp>
    <hp>
      Offline edits are shipping behind a flag. Turning it on for everyone waits
      on our v2.1 migration report, due Wednesday.
    </hp>
    <hheading level={2}>Open questions</hheading>
    <hp>
      The draft proposal for comment threads is still open. Marco wants threads
      in v2.2; support asks for a quieter inbox first. We decide on Thursday.
    </hp>
    <hp>
      Freeze branch v2.2 on Wednesday, publish release notes with changelog, and
      retire our old draft banner before kickoff.
    </hp>
    <hp>
      Send questions to Priya before Thursday noon. Nothing should ship without
      a signed-off draft.
    </hp>
  </fragment>
);
