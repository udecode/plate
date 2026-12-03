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
  body: string,
  version = PLAYBOOK_VERSION
) {
  return {
    children: [
      { children: [{ text: heading }], level: 3, type: 'heading' },
      { children: [{ text: body }], type: 'paragraph' },
    ],
    clauseId,
    clauseOccurrenceId: occurrenceId,
    clauseVersion: version,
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

const DPA_VERSION = '1.3.0';

const SUBPROCESSOR_BODY_BEFORE = 'Processor shall give Controller at least ';
const SUBPROCESSOR_BODY_AFTER =
  ' days’ prior written notice of any new or replacement Sub-processor, during which Controller may object on reasonable data-protection grounds.';

const TRANSFERS_PREFERRED =
  'Processor shall not transfer Personal Data outside the EEA except under the EU Standard Contractual Clauses (Module 2) supported by a documented transfer impact assessment.';

const BREACH_PREFERRED =
  'Processor shall notify Controller without undue delay and in any event within seventy-two (72) hours after becoming aware of a Personal Data Breach.';

const DELETION_PREFERRED =
  'Within thirty (30) days after termination, Processor shall delete or return all Personal Data and certify the deletion in writing, unless Union or Member State law requires retention.';

function noticeDaysField(fieldId: string, value: number) {
  return {
    children: [{ text: '' }],
    fieldId,
    kind: 'number',
    label: 'Notice Days',
    name: 'subprocessorNoticeDays',
    role: 'counterparty',
    type: 'field',
    value,
  };
}

export const SAAS_DPA_PLAYBOOK: ClausePlaybook = {
  clauses: [
    {
      aliases: ['Sub-processors', 'Subprocessor Changes'],
      clauseId: 'subprocessor-notice',
      escalationRole: 'Privacy Counsel',
      fallbacks: [
        {
          approvalRole: 'Privacy Counsel',
          id: 'pos-sub-102',
          label: 'Fifteen-day notice',
          rationale:
            'Acceptable when the vendor publishes a subscribable sub-processor list.',
          text: 'Processor shall give Controller at least fifteen (15) days’ prior written notice of any new or replacement Sub-processor, during which Controller may object on reasonable data-protection grounds.',
        },
      ],
      lockMode: 'locked',
      preferred: {
        blocks: [
          {
            children: [{ text: '1. Sub-processor Notice' }],
            level: 3,
            type: 'heading',
          },
          {
            children: [
              { text: SUBPROCESSOR_BODY_BEFORE },
              noticeDaysField('tpl-notice-days', 30),
              { text: SUBPROCESSOR_BODY_AFTER },
            ],
            type: 'paragraph',
          },
        ],
        id: 'pos-sub-101',
        label: 'Notice with right to object',
        rationale:
          'Firm standard. Counterparty may only set the notice period.',
      },
      presence: 'required',
      requiredTerms: ['prior written notice'],
      title: 'Sub-processor Notice',
    },
    {
      aliases: ['International Transfers', 'Standard Contractual Clauses'],
      clauseId: 'cross-border-transfers',
      escalationRole: 'Privacy Counsel',
      fallbacks: [
        {
          approvalRole: 'Privacy Counsel',
          id: 'pos-xfer-302',
          label: 'Data Privacy Framework',
          rationale:
            'Allowed for U.S. recipients that hold an active certification.',
          text: 'Processor may transfer Personal Data to the United States only to recipients certified under the EU-U.S. Data Privacy Framework, with the EU Standard Contractual Clauses as a backstop.',
        },
      ],
      lockMode: 'unlocked',
      preferred: {
        id: 'pos-xfer-301',
        label: 'SCCs with transfer assessment',
        text: TRANSFERS_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['Standard Contractual Clauses'],
      title: 'Cross-Border Transfers',
    },
    {
      aliases: ['Personal Data Breach', 'Security Incident Notice'],
      clauseId: 'breach-notice',
      escalationRole: 'Security & Privacy',
      fallbacks: [
        {
          approvalRole: 'Chief Privacy Officer',
          id: 'pos-breach-202',
          label: 'Initial notice, then report',
          rationale: 'Last resort for vendors with a staged incident process.',
          text: 'Processor shall give Controller initial notice within seventy-two (72) hours after becoming aware of a Personal Data Breach and a full incident report within ten (10) days.',
        },
      ],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-breach-201',
        label: '72-hour notice',
        text: BREACH_PREFERRED,
      },
      presence: 'required',
      redFlagTerms: ['commercially reasonable time', 'without notice'],
      requiredTerms: ['seventy-two'],
      title: 'Security Breach Notice',
    },
    {
      aliases: ['Return or Deletion of Data', 'Deletion on Termination'],
      clauseId: 'data-deletion',
      escalationRole: 'Privacy Counsel',
      fallbacks: [
        {
          approvalRole: 'Privacy Counsel',
          id: 'pos-del-402',
          label: 'Ninety-day deletion',
          rationale: 'Acceptable when backups rotate on a 90-day cycle.',
          text: 'Within ninety (90) days after termination, Processor shall delete or return all Personal Data, including backup copies, and certify the deletion in writing.',
        },
      ],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-del-401',
        label: 'Thirty-day deletion',
        text: DELETION_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['delete'],
      title: 'Data Deletion',
    },
  ],
  description:
    'Firm positions for GDPR data processing addenda, with approved fallbacks and red flags.',
  id: 'saas-gdpr-dpa',
  name: 'GDPR DPA Playbook',
  version: DPA_VERSION,
};

/**
 * Incoming vendor DPA: a locked sub-processor clause with a fillable notice
 * period, a red-flag breach notice rewrite, a transfers section whose clause
 * tags were stripped, and no deletion clause at all.
 */
export const playbookDpaValue: Value = [
  {
    children: [{ text: 'Data Processing Addendum' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'This Data Processing Addendum supplements the Master Subscription Agreement between Northwind Health LLC ("Controller") and Acme Cloud, Inc. ("Processor").',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [{ text: '1. Sub-processor Notice' }],
        level: 3,
        type: 'heading',
      },
      {
        children: [
          { text: SUBPROCESSOR_BODY_BEFORE },
          noticeDaysField('occ-sub-cp-notice-days', 30),
          { text: SUBPROCESSOR_BODY_AFTER },
        ],
        type: 'paragraph',
      },
    ],
    clauseId: 'subprocessor-notice',
    clauseOccurrenceId: 'occ-sub-cp',
    clauseVersion: DPA_VERSION,
    locked: true,
    type: 'clause',
  },
  {
    children: [{ text: '2. Cross-Border Transfers' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Processor may transfer Personal Data to any country where it or its Sub-processors operate, relying on the EU Standard Contractual Clauses where required.',
      },
    ],
    type: 'paragraph',
  },
  clauseContainer(
    'breach-notice',
    'occ-breach-cp',
    '3. Security Breach Notice',
    'Processor will notify Controller of a Personal Data Breach within a commercially reasonable time, and may change the Sub-processors handling incident response without notice.',
    DPA_VERSION
  ),
];

export type PlaybookSectorPreset = Readonly<{
  id: 'legal-msa' | 'saas-dpa';
  label: string;
  playbook: ClausePlaybook;
  value: Value;
}>;

export const PLAYBOOK_SECTOR_PRESETS: readonly PlaybookSectorPreset[] = [
  {
    id: 'legal-msa',
    label: 'Legal MSA',
    playbook: SAAS_COMMERCIAL_PLAYBOOK,
    value: playbookCounterpartyValue,
  },
  {
    id: 'saas-dpa',
    label: 'SaaS DPA',
    playbook: SAAS_DPA_PLAYBOOK,
    value: playbookDpaValue,
  },
];
