/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const indentValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Master Services Agreement</hheading>
    <hp>
      Effective March 2, 2027, between Alder Row Studio LLC and Fennimore Coffee
      Company
    </hp>
    <hp firstLineIndent={32}>
      This agreement sets out how Alder Row Studio LLC (the "Studio") will
      design packaging, signage, and web pages for Fennimore Coffee Company (the
      "Client"). It replaces every earlier proposal and estimate for the same
      work.
    </hp>
    <hheading level={3}>1. Fees and payment</hheading>
    <hp>
      The Client will pay the Studio for completed work in US dollars, on the
      terms below.
    </hp>
    <hp indent={1}>
      1.1 The Studio will send an invoice on the first Business Day of each
      month, and the Client will pay it within 30 days. If a payment is late or
      in dispute:
    </hp>
    <hp indent={2}>
      (a) an overdue balance accrues interest at 1% per month until it is paid;
      and
    </hp>
    <hp indent={2}>
      (b) the Client will pay the undisputed part on time and explain the rest
      in writing.
    </hp>
    <hp indent={1}>
      1.2 Travel and printing costs need the Client's written approval in
      advance.
    </hp>
    <hheading level={3}>2. Defined terms</hheading>
    <hp firstLineIndent={-48} indentStart={48}>
      <htext bold>"Business Day"</htext>
      <htext>
        {' '}
        means any day other than a Saturday, a Sunday, or a public holiday in
        the State of Oregon, ending at 5:00 p.m. Pacific time.
      </htext>
    </hp>
    <hp firstLineIndent={-48} indentStart={48}>
      <htext bold>"Deliverables"</htext>
      <htext>
        {' '}
        means the final artwork, source files, and written guidelines listed in
        a signed statement of work, including any revision the Client accepts in
        writing.
      </htext>
    </hp>
    <hheading level={3}>3. Notice before signing</hheading>
    <hp indentEnd={96} indentStart={48}>
      "By signing below, each party confirms that it has read this agreement,
      that the person signing has authority to bind it, and that an email to the
      other party's project lead counts as written notice on the next Business
      Day."
    </hp>
  </fragment>
);
