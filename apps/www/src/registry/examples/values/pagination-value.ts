import type { Editor, NodeJSON } from 'platejs';
import { encodeCommentAnchor, type SavedComments } from 'platejs/comments';

import { createCommentValue } from '@/registry/components/editor/comment';
import type { UserProfile } from '@/registry/components/editor/user-directory';

export const proposalUsers: Record<string, UserProfile> = {
  elena: { id: 'elena', name: 'Elena Vance' },
  jordan: { id: 'jordan', name: 'Jordan Reyes' },
};

const reviewedText = '99.98% uptime guarantee';

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const term = (lead: string, text: string) => ({
  children: [{ bold: true, text: `${lead}. ` }, { text }],
  type: 'paragraph',
});

const row = (cells: string[], header = false) => ({
  children: cells.map((text) => ({
    children: [paragraph(text)],
    header,
    type: 'tableCell',
  })),
  type: 'tableRow',
});

export const proposalValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Q4 Platform Renewal Proposal' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      { text: 'Meridian Cloud proposes a ' },
      { bold: true, text: 'three-year renewal' },
      { text: ' of the Alder & Finch analytics platform, backed by a ' },
      { highlight: true, text: reviewedText },
      { text: ', dedicated capacity in ' },
      { code: true, text: 'eu-west-2' },
      { text: ', and an annual audit cycle documented in our ' },
      {
        children: [{ text: 'SOC 2 Type II summary' }],
        type: 'link',
        url: 'https://platejs.org/docs/pagination',
      },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      paragraph(
        'Draft continuously in Pageless mode, or review in Paged mode on Letter or A4 before printing the London office copy.'
      ),
    ],
    icon: '📌',
    type: 'callout',
  },
  {
    checked: true,
    children: [{ text: 'Security questionnaire returned to procurement' }],
    indent: 1,
    listId: 'proposal-signoff',
    listType: 'task',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Penetration test letter attached as Appendix C' }],
    indent: 2,
    listId: 'proposal-appendix',
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      paragraph(
        'Q3 telemetry: median dashboard load fell from 2.4 s to 0.9 s after the EU-West move, and analysts reported 61% less time waiting on queries.'
      ),
    ],
    type: 'blockquote',
  },
  {
    children: [{ text: 'Deliverables & Milestone Schedule' }],
    level: 2,
    type: 'heading',
  },
  paragraph(
    'Each deliverable closes only after Alder & Finch signs off on its acceptance test.'
  ),
  {
    stickyHeader: true,
    children: [
      row(['Deliverable', 'Target & Acceptance Criteria'], true),
      ...[
        [
          'Runtime migration',
          'Cut over by Oct 31 with zero failed jobs across a 7-day parallel run',
        ],
        [
          'Dedicated EU-West capacity',
          '48 vCPU reserved in eu-west-2; p95 query latency under 220 ms',
        ],
        [
          'Single sign-on',
          'Okta SAML live for all 1,240 seats; legacy passwords retired',
        ],
        [
          'Warehouse connector',
          'Nightly Snowflake sync completes before 06:00 GMT',
        ],
        ['Audit log export', '13-month retention, exportable as CSV on demand'],
        [
          'Access review',
          'Quarterly review signed by the Alder & Finch security lead',
        ],
        [
          'Disaster recovery drill',
          'Full EU failover rehearsed; recovery in under 30 minutes',
        ],
        [
          'Reporting templates',
          '12 board-ready templates matching the house style guide',
        ],
        [
          'Usage dashboard',
          'Seat and query trends refreshed hourly for finance',
        ],
        [
          'Support escalation',
          'Named account manager; Sev 1 response within 15 minutes',
        ],
        [
          'Analyst training',
          'Four live sessions, with recordings in the knowledge base',
        ],
        [
          'Cost guardrails',
          'Alerts at 80% and 95% of the monthly compute budget',
        ],
        [
          'Contract countersignature',
          'Signed by Dec 15 for a Jan 1 term start',
        ],
      ].map((cells) => row(cells)),
    ],
    type: 'table',
  },
  { children: [{ text: 'Service Levels & Terms' }], level: 2, type: 'heading' },
  term(
    'Availability and credits',
    'Meridian guarantees 99.98% monthly uptime for production workspaces. Each 0.1% shortfall earns a 5% service credit, capped at 30% of the monthly fee and applied to the next invoice.'
  ),
  term(
    'Incident response',
    'Sev 1 incidents are acknowledged within 15 minutes, around the clock, with updates every 30 minutes until resolved and a written root-cause review within five business days.'
  ),
  term(
    'Data residency',
    'Customer data, backups and logs stay in eu-west-2, failing over to eu-west-1 only. No data leaves the EU without written consent from Alder & Finch.'
  ),
  term(
    'Billing and renewal',
    'The renewal is billed annually in advance at a rate locked for the full three-year term. Seats added mid-term are prorated to the next anniversary.'
  ),
  term(
    'Termination',
    'Either party may terminate for material breach with 60 days of written notice. Meridian delivers a complete data export within 14 days of termination.'
  ),
  { children: [{ text: 'Commercial Summary' }], level: 2, type: 'heading' },
  paragraph(
    'Pricing is locked for the full 36-month term and invoiced annually net 30 upon countersignature.'
  ),
  {
    children: [
      { bold: true, text: 'Platform subscription (1,240 seats): ' },
      { text: '$148,800 / year ($10 per seat monthly, locked through 2029).' },
    ],
    indent: 1,
    listId: 'proposal-pricing',
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Dedicated EU-West cluster (48 vCPU): ' },
      {
        text: '$42,000 / year including encrypted daily snapshots and eu-west-1 failover.',
      },
    ],
    indent: 1,
    listId: 'proposal-pricing',
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Migration & analyst training: ' },
      {
        text: '$18,000 one-time, waived upon countersignature by December 15.',
      },
    ],
    indent: 1,
    listId: 'proposal-pricing',
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Annual renewal total: ' },
      {
        text: '$190,800 / year ($572,400 three-year commitment across all workspaces).',
      },
    ],
    indent: 1,
    listId: 'proposal-pricing',
    listType: 'bulleted',
    type: 'paragraph',
  },
  { children: [{ text: 'Acceptance & Sign-Off' }], level: 2, type: 'heading' },
  term(
    'Print and sign-off',
    'This proposal prints exactly as shown, one sheet per page. Return the countersigned copy to Jordan Reyes by December 15 to lock Q4 pricing.'
  ),
  {
    children: [
      paragraph(
        'Meridian Cloud: Jordan Reyes, VP of Enterprise Delivery · Alder & Finch Advisory: Elena Vance, Head of Analytics · Effective January 1.'
      ),
    ],
    icon: '✍️',
    type: 'callout',
  },
];

/** Anchors Elena's review thread to the highlighted uptime guarantee. */
export const createProposalComments = (editor: Editor): SavedComments => {
  const start = editor.doc.point([1, 3], 0);
  const end = editor.doc.point([1, 3], reviewedText.length);
  const anchor =
    start && end
      ? encodeCommentAnchor(editor, { anchor: start, focus: end })
      : null;
  if (!anchor) {
    throw new Error('Failed to encode the proposal review anchor');
  }

  return {
    anchors: { 'uptime-review': anchor },
    threads: [
      {
        createdAt: '2026-10-06T12:00:00.000Z',
        excerpt: reviewedText,
        id: 'uptime-review',
        messages: [
          {
            body: createCommentValue(
              'Confirm whether the EU-West failover window counts toward the Q4 credit cap.'
            ),
            createdAt: '2026-10-06T12:00:00.000Z',
            id: 'uptime-review-message',
            userId: 'elena',
          },
        ],
        resolution: null,
        target: { type: 'range' },
        userId: 'elena',
      },
    ],
  };
};
