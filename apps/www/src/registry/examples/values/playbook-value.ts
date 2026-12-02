import type { Value } from 'platejs';

import type { ClausePlaybook } from '@/registry/components/editor/playbook-engine';

const PLAYBOOK_VERSION = '2.4.0';

const CONFIDENTIALITY_BODY_BEFORE =
  'Each party shall protect the Confidential Information of the other party with reasonable care for ';
const CONFIDENTIALITY_BODY_AFTER = ' years after termination.';

const LIABILITY_PREFERRED =
  'Neither party shall be liable for indirect, incidental, or consequential damages, and aggregate liability under this agreement shall not exceed twelve (12) months of fees paid.';

const GOVERNING_LAW_PREFERRED =
  'This agreement is governed by the laws of the State of Delaware without regard to conflict of law principles, and exclusive venue lies in Delaware state or federal courts.';

const DPA_PREFERRED =
  'Processor shall notify Controller without undue delay and within seventy-two (72) hours after confirming a Personal Data Breach.';

function termYearsField(fieldId: string, value: number) {
  return {
    children: [{ text: '' }],
    fieldId,
    kind: 'number',
    label: 'Term Years',
    name: 'confidentialityTermYears',
    role: 'counterparty',
    type: 'field',
    value,
  };
}

export const SAAS_COMMERCIAL_PLAYBOOK: ClausePlaybook = {
  clauses: [
    {
      aliases: ['Mutual Confidentiality', 'Non-Disclosure'],
      clauseId: 'confidentiality',
      escalationRole: 'Legal',
      fallbacks: [
        {
          approvalRole: 'Commercial Counsel',
          id: 'pos-conf-102',
          label: 'Five-year survival',
          rationale: 'Acceptable for enterprise financial-services buyers.',
          text: 'Each party shall protect the Confidential Information of the other party with reasonable care for five (5) years after termination.',
        },
      ],
      lockMode: 'locked',
      preferred: {
        blocks: [
          {
            children: [{ text: '1. Confidentiality' }],
            level: 3,
            type: 'heading',
          },
          {
            children: [
              { text: CONFIDENTIALITY_BODY_BEFORE },
              termYearsField('tpl-term-years', 3),
              { text: CONFIDENTIALITY_BODY_AFTER },
            ],
            type: 'paragraph',
          },
        ],
        id: 'pos-conf-101',
        label: 'Mutual, fillable term',
        rationale: 'Firm standard. Counterparty may only set the term.',
      },
      presence: 'required',
      requiredTerms: ['reasonable care'],
      title: 'Confidentiality',
    },
    {
      aliases: ['Liability Cap', 'Limitation on Liability'],
      clauseId: 'liability',
      escalationRole: 'General Counsel',
      fallbacks: [
        {
          approvalRole: 'VP Legal',
          id: 'pos-liab-202',
          label: '24-month cap',
          rationale: 'Allowed only for ARR of $250k or more.',
          text: 'Neither party shall be liable for indirect, incidental, or consequential damages, and aggregate liability under this agreement shall not exceed twenty-four (24) months of fees paid.',
        },
        {
          approvalRole: 'General Counsel',
          id: 'pos-liab-203',
          label: 'Data breach supercap',
          rationale: 'Last resort for regulated buyers.',
          text: 'Neither party shall be liable for indirect, incidental, or consequential damages, and aggregate liability under this agreement shall not exceed twelve (12) months of fees paid, except that liability for data breaches shall not exceed three times (3x) the fees paid.',
        },
      ],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-liab-201',
        label: '12-month fee cap',
        text: LIABILITY_PREFERRED,
      },
      presence: 'required',
      redFlagTerms: ['unlimited liability', 'uncapped'],
      requiredTerms: ['consequential damages'],
      title: 'Limitation of Liability',
    },
    {
      aliases: ['Choice of Law', 'Governing Law and Venue'],
      clauseId: 'governing-law',
      escalationRole: 'Legal',
      fallbacks: [
        {
          approvalRole: 'Commercial Counsel',
          id: 'pos-gov-302',
          label: 'New York',
          text: 'This agreement is governed by the laws of the State of New York without regard to conflict of law principles, and exclusive venue lies in New York County.',
        },
        {
          approvalRole: 'General Counsel',
          id: 'pos-gov-303',
          label: 'England and Wales',
          text: 'This agreement is governed by the laws of England and Wales, and the courts of London have exclusive jurisdiction.',
        },
      ],
      lockMode: 'unlocked',
      preferred: {
        id: 'pos-gov-301',
        label: 'Delaware',
        text: GOVERNING_LAW_PREFERRED,
      },
      presence: 'required',
      title: 'Governing Law',
    },
    {
      aliases: ['Data Breach Notification', 'Security Incident Notice'],
      clauseId: 'dpa-breach',
      escalationRole: 'Security & Privacy',
      fallbacks: [],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-dpa-401',
        label: '72-hour notice',
        text: DPA_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['seventy-two'],
      title: 'Data Protection',
    },
  ],
  description:
    'Firm positions for SaaS master subscription agreements, with approved fallbacks and red flags.',
  id: 'saas-commercial-msa',
  name: 'SaaS Commercial Playbook',
  version: PLAYBOOK_VERSION,
};

const agreementHeader: Value = [
  {
    children: [{ text: 'Master Subscription Agreement' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'This Master Subscription Agreement is entered into between Acme Cloud, Inc. ("Vendor") and Northwind Health LLC ("Customer").',
      },
    ],
    type: 'paragraph',
  },
];

function confidentialityClause(occurrenceId: string, termYears: number) {
  return {
    children: [
      {
        children: [{ text: '1. Confidentiality' }],
        level: 3,
        type: 'heading',
      },
      {
        children: [
          { text: CONFIDENTIALITY_BODY_BEFORE },
          termYearsField(`${occurrenceId}-term-years`, termYears),
          { text: CONFIDENTIALITY_BODY_AFTER },
        ],
        type: 'paragraph',
      },
    ],
    clauseId: 'confidentiality',
    clauseOccurrenceId: occurrenceId,
    clauseVersion: PLAYBOOK_VERSION,
    locked: true,
    type: 'clause',
  };
}

function clauseContainer(
  clauseId: string,
  occurrenceId: string,
  heading: string,
  body: string
) {
  return {
    children: [
      { children: [{ text: heading }], level: 3, type: 'heading' },
      { children: [{ text: body }], type: 'paragraph' },
    ],
    clauseId,
    clauseOccurrenceId: occurrenceId,
    clauseVersion: PLAYBOOK_VERSION,
    type: 'clause',
  };
}

/**
 * Incoming counterparty draft: a locked confidentiality clause with a fillable
 * term, a red-flag liability rewrite, a governing-law section whose clause tags
 * were stripped by Word, and no data-protection clause at all.
 */
export const playbookCounterpartyValue: Value = [
  ...agreementHeader,
  confidentialityClause('occ-conf-cp', 3),
  clauseContainer(
    'liability',
    'occ-liab-cp',
    '2. Limitation of Liability',
    'Vendor accepts unlimited liability for all claims arising under this agreement, including consequential damages.'
  ),
  {
    children: [{ text: '3. Governing Law' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'This agreement is governed by the laws of the State of California, and exclusive venue lies in San Francisco County.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '4. Execution' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'IN WITNESS WHEREOF, the parties have executed this agreement as of the Effective Date.',
      },
    ],
    type: 'paragraph',
  },
];

/** Clean firm baseline: every clause in its preferred position. */
export const playbookStandardValue: Value = [
  ...agreementHeader,
  confidentialityClause('occ-conf-std', 3),
  clauseContainer(
    'liability',
    'occ-liab-std',
    '2. Limitation of Liability',
    LIABILITY_PREFERRED
  ),
  clauseContainer(
    'governing-law',
    'occ-law-std',
    '3. Governing Law',
    GOVERNING_LAW_PREFERRED
  ),
  clauseContainer(
    'dpa-breach',
    'occ-dpa-std',
    '4. Data Protection',
    DPA_PREFERRED
  ),
];
