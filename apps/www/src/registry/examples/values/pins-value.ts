import type { Value } from 'platejs';

import type { DocumentPin } from '@/registry/components/editor/pins';

export const PINS_DEMO_STORAGE_KEY = 'plate:pins-demo:v1';

export const INITIAL_PINS_DEMO_VALUE: Value = [
  {
    children: [{ text: 'Master Services Agreement & Security Addendum' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      { bold: true, text: 'Counterparty' },
      { text: ' Northstar Cloud Inc. · ' },
      { bold: true, text: 'Effective' },
      { text: ' January 1, 2027 · ' },
      { bold: true, text: 'Review' },
      { text: ' Legal & Security' },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '1. Scope and Customer Data' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Provider shall process Customer Data solely to deliver and support the hosted workspace described in an executed Order Form. Customer retains all right, title, and interest in Customer Data, including all exported Markdown, JSON, and DOCX artifacts.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Provider will not train foundation models on Customer Data or share prompts, comments, or document revisions with third-party model vendors unless expressly authorized in writing by Customer.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '2. Security Controls and Incident Notice' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Provider maintains SOC 2 Type II controls, encrypts data in transit with TLS 1.3 and at rest with AES-256-GCM, and isolates tenant keys using per-organization envelopes.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Upon confirming a Security Incident affecting Customer Data, Provider shall notify Customer without undue delay and in any event within 24 hours of discovery, supplying root-cause details and remediation milestones.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '3. Data Retention and Deletion' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Following termination or expiration of this Agreement, Customer may export all workspace records for 45 calendar days. Provider shall cryptographically erase remaining production backups within 30 days after the export window closes.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '4. Limitation of Liability' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Except for confidentiality breaches or indemnification obligations, each party’s aggregate liability shall not exceed twelve months of fees paid or payable under this Agreement during the period preceding the claim.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Super-cap carve-out: Provider’s liability for unauthorized disclosure of Customer Data caused by a breach of Section 2 is capped at three times the annual fees paid under the applicable Order Form.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '5. Renewal and Price Protections' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Each Subscription Term renews automatically for successive one-year periods unless either party gives written non-renewal notice at least 60 days prior to the renewal date. Renewal price increases shall not exceed 5% per year.',
      },
    ],
    type: 'paragraph',
  },
];

export const SEEDED_DEMO_PINS: readonly DocumentPin[] = [
  {
    anchor: {
      quote: {
        exact: 'will not train foundation models on Customer Data',
        prefix: 'Provider ',
        suffix: ' or share prompts, comments',
      },
    },
    color: 'emerald',
    createdAt: 1_765_700_000_000,
    id: 'reader-no-training',
    label: 'Zero AI training',
    note: 'Confirmed for procurement checklist.',
    source: 'reader',
  },
  {
    anchor: {
      quote: {
        exact: 'within 24 hours of discovery',
        prefix: 'and in any event ',
        suffix: ', supplying root-cause details',
      },
    },
    color: 'amber',
    createdAt: 1_765_700_060_000,
    id: 'reader-incident-sla',
    label: 'Incident SLA',
    note: 'Matches our internal 24h breach policy.',
    source: 'reader',
  },
  {
    anchor: {
      quote: {
        exact: 'aggregate liability shall not exceed twelve months of fees',
        prefix: 'each party’s ',
        suffix: ' paid or payable under this Agreement',
      },
    },
    color: 'blue',
    createdAt: 1_765_700_120_000,
    id: 'agent-liability-cap',
    label: 'Liability cap',
    note: 'Agent flag: standard 12-month cap; verify carve-out below.',
    source: 'agent',
  },
  {
    anchor: {
      quote: {
        exact: 'written non-renewal notice at least 60 days prior',
        prefix: 'unless either party gives ',
        suffix: ' to the renewal date.',
      },
    },
    color: 'rose',
    createdAt: 1_765_700_180_000,
    id: 'agent-auto-renewal',
    label: '60-day auto-renewal',
    note: 'Agent flag: request 30-day notice window before signing.',
    source: 'agent',
  },
];

export const AGENT_REVIEW_CLAUSES = [
  {
    color: 'blue' as const,
    exact:
      'cryptographically erase remaining production backups within 30 days',
    id: 'agent-backup-erasure',
    label: 'Backup erasure window',
    note: 'Agent citation: verify R2/snapshot purge SLA matches 30-day promise.',
    prefix: 'Provider shall ',
    suffix: ' after the export window closes.',
  },
  {
    color: 'blue' as const,
    exact: 'capped at three times the annual fees',
    id: 'agent-super-cap',
    label: '3x security super-cap',
    note: 'Agent citation: covers Section 2 data disclosure incidents.',
    prefix: 'breach of Section 2 is ',
    suffix: ' paid under the applicable Order Form.',
  },
] as const;
