import type { DocumentJSON, NodeJSON } from 'platejs';
import type { SavedComments } from 'platejs/comments';
import type { ClausePlaybook } from 'platejs/labs/playbook';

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
        rationale:
          'Standard commercial allocation caps aggregate exposure at 12 months of fees and excludes indirect damages.',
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
          rationale:
            'Pre-approved neutral commercial forum for East Coast enterprise accounts.',
          text: 'This agreement is governed by the laws of the State of New York without regard to conflict of law principles, and exclusive venue lies in New York County.',
        },
        {
          approvalRole: 'General Counsel',
          id: 'pos-gov-303',
          label: 'England and Wales',
          rationale: 'Pre-approved forum for UK and EMEA contracting entities.',
          text: 'This agreement is governed by the laws of England and Wales, and the courts of London have exclusive jurisdiction.',
        },
      ],
      lockMode: 'unlocked',
      preferred: {
        id: 'pos-gov-301',
        label: 'Delaware',
        rationale:
          'Firm standard forum with predictable corporate and SaaS case law.',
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
        rationale:
          'Required to satisfy GDPR Article 33 and enterprise security addenda.',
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

const agreementHeader: readonly NodeJSON[] = [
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
export const playbookCounterpartyValue: readonly NodeJSON[] = [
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
        rationale:
          'EU Standard Contractual Clauses (Module 2) with a transfer impact assessment keep cross-border transfers compliant after Schrems II.',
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
        rationale:
          'Controller needs notice within 72 hours to meet statutory regulator reporting deadlines.',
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
        rationale:
          'Ensures prompt return or certified deletion of customer records upon contract exit.',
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
export const playbookDpaValue: readonly NodeJSON[] = [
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

const NDA_VERSION = '4.0.0';

const NDA_DEFINITION_PREFERRED =
  'Confidential Information means any non-public technical, commercial, or financial information disclosed by either party that is marked confidential or would reasonably be understood as confidential given its nature.';

const NDA_OBLIGATIONS_PREFERRED =
  'Receiving Party shall protect Confidential Information using at least the same degree of care it uses for its own similar information, and in no event less than reasonable care, and shall restrict access to personnel with a need to know.';

const NDA_EXCEPTIONS_BODY_BEFORE =
  'Confidential Information excludes information that becomes public without breach, was rightfully known before disclosure, or is independently developed. A party compelled by law to disclose shall first give ';
const NDA_EXCEPTIONS_BODY_AFTER = ' days’ written notice.';

const NDA_TERM_PREFERRED =
  'This agreement remains in effect for two (2) years, and confidentiality obligations survive for five (5) years after termination, or indefinitely for trade secrets.';

const NDA_LIABILITY_PREFERRED =
  'Neither party shall be liable for indirect, special, or consequential damages under this NDA, except for unauthorized disclosure or breach of confidentiality obligations.';

const NDA_EQUITABLE_PREFERRED =
  'Each party acknowledges that an unauthorized disclosure of Confidential Information may cause irreparable harm for which monetary damages are inadequate, entitling the Disclosing Party to seek injunctive relief.';

function disclosureNoticeField(fieldId: string, value: number) {
  return {
    children: [{ text: '' }],
    fieldId,
    kind: 'number',
    label: 'Notice Days',
    name: 'compelledDisclosureNoticeDays',
    role: 'counterparty',
    type: 'field',
    value,
  };
}

const ndaExceptionsBlocks = (fieldId: string) => [
  {
    children: [{ text: '3. Exceptions' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      { text: NDA_EXCEPTIONS_BODY_BEFORE },
      disclosureNoticeField(fieldId, 10),
      { text: NDA_EXCEPTIONS_BODY_AFTER },
    ],
    type: 'paragraph',
  },
];

export const NDA_REVIEW_PLAYBOOK: ClausePlaybook = {
  clauses: [
    {
      aliases: ['Definition', 'Confidential Information'],
      clauseId: 'nda-definition',
      escalationRole: 'Commercial Counsel',
      fallbacks: [
        {
          approvalRole: 'Commercial Counsel',
          id: 'pos-nda-def-2',
          label: 'Marked or summarized within 15 days',
          rationale:
            'Acceptable if counterparty insists on written confirmation for oral disclosures.',
          text: 'Confidential Information means non-public information marked confidential at disclosure, or oral disclosures summarized in writing within fifteen (15) days.',
        },
      ],
      lockMode: 'unlocked',
      preferred: {
        id: 'pos-nda-def-1',
        label: 'Marked or reasonably understood',
        rationale:
          'Covers verbal product and pricing discussions without requiring formal labeling on every slide or call.',
        text: NDA_DEFINITION_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['reasonably be understood'],
      title: 'Definition',
    },
    {
      aliases: ['Recipient Obligations', 'Use and Care'],
      clauseId: 'nda-obligations',
      escalationRole: 'Commercial Counsel',
      fallbacks: [
        {
          approvalRole: 'Commercial Counsel',
          id: 'pos-nda-obl-2',
          label: 'Affiliates bound by written terms',
          rationale:
            'Acceptable when affiliate sharing is required for M&A or procurement review, provided affiliates are bound by comparable written obligations.',
          text: 'Receiving Party shall protect Confidential Information with reasonable care and may share it with personnel and affiliates bound by written confidentiality obligations no less protective than this agreement.',
        },
      ],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-nda-obl-1',
        label: 'Same degree of care + need to know',
        rationale:
          'Prevents sharing sensitive roadmap or pricing data with unrelated business units or external contractors without need-to-know controls.',
        text: NDA_OBLIGATIONS_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['reasonable care'],
      title: 'Obligations',
    },
    {
      aliases: ['Exclusions', 'Carve-Outs'],
      clauseId: 'nda-exceptions',
      escalationRole: 'Legal',
      fallbacks: [],
      lockMode: 'locked',
      preferred: {
        blocks: ndaExceptionsBlocks('tpl-disclosure-notice-days'),
        id: 'pos-nda-exc-1',
        label: 'Standard carve-outs',
        rationale:
          'Standard mutual exceptions. Counterparty may only set the notice period for compelled disclosure.',
      },
      presence: 'required',
      requiredTerms: ['independently developed'],
      title: 'Exceptions',
    },
    {
      aliases: ['Term & Survival', 'Duration and Survival'],
      clauseId: 'nda-term',
      escalationRole: 'Commercial Counsel',
      fallbacks: [
        {
          approvalRole: 'Commercial Counsel',
          id: 'pos-nda-term-2',
          label: 'Three-year survival + trade secrets',
          rationale:
            'Pre-approved compromise for routine vendor evaluations while keeping perpetual protection for trade secrets.',
          text: 'This agreement remains in effect for two (2) years, and confidentiality obligations survive for three (3) years after termination, or for so long as the information remains a trade secret.',
        },
      ],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-nda-term-1',
        label: 'Five-year survival + trade secrets',
        rationale:
          'One-year survival exposes architecture specs and pricing benchmarks before product cycles turn over.',
        text: NDA_TERM_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['trade secret'],
      title: 'Term & Survival',
    },
    {
      aliases: ['Limitation of Liability', 'Liability Cap'],
      clauseId: 'nda-liability',
      escalationRole: 'General Counsel',
      fallbacks: [
        {
          approvalRole: 'VP Legal',
          id: 'pos-nda-liab-2',
          label: 'Mutual direct damages cap ($1M)',
          rationale:
            'Acceptable only when both parties cap direct damages equally while preserving uncapped confidentiality breach remedies.',
          text: 'Neither party shall be liable for indirect or consequential damages under this NDA, and direct damages for non-confidentiality claims shall not exceed one million dollars ($1,000,000).',
        },
      ],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-nda-liab-1',
        label: 'Exclude consequential + confidentiality carve-out',
        rationale:
          'Counterparty inserted one-sided unlimited liability and waived confidentiality carve-outs; restore balanced consequential exclusion.',
        text: NDA_LIABILITY_PREFERRED,
      },
      presence: 'required',
      redFlagTerms: ['unlimited liability', 'residuals'],
      requiredTerms: ['consequential damages'],
      title: 'Liability',
    },
    {
      aliases: ['Injunctive Relief', 'Equitable Remedies'],
      clauseId: 'nda-equitable',
      escalationRole: 'Commercial Counsel',
      fallbacks: [],
      lockMode: 'unlocked',
      preferred: {
        id: 'pos-nda-eq-1',
        label: 'Injunctive relief',
        rationale:
          'Essential for seeking immediate court intervention before leaked source code or customer lists spread.',
        text: NDA_EQUITABLE_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['injunctive relief'],
      title: 'Equitable Relief',
    },
  ],
  description:
    'Mutual NDA redline playbook targeting definition scope, survival length, residuals, and liability carve-outs.',
  id: 'mutual-nda-review',
  name: 'Mutual NDA Playbook',
  version: NDA_VERSION,
};

const NDA_SHARING_CHANGE_ID = 'nda-obligations-sharing';
const NDA_SHARING_PROPOSED_AT = '2026-12-15T15:20:00.000Z';
const NDA_OBL_PREFIX =
  'Receiving Party shall use reasonable care to protect Confidential Information and may share it ';
const NDA_OBL_OLD = 'only with personnel who have a need to know';
const NDA_OBL_NEW =
  'freely with any affiliate, investor, or advisor without prior notice';

const nodeWidth = (node: NodeJSON | undefined): number => {
  if (!node) return 0;
  if ('text' in node && typeof node.text === 'string') return node.text.length;
  const children =
    'children' in node && Array.isArray(node.children) ? node.children : [];
  let sum = 2;
  for (const child of children) sum += nodeWidth(child);
  return sum;
};

/**
 * Counterparty NDA turn: a narrowed definition, a live tracked change that
 * widens sharing, a locked exceptions clause with a fillable notice period, a
 * shortened survival term, a red-flag liability rewrite, and no equitable
 * relief clause.
 */
const playbookNdaChildren: readonly NodeJSON[] = [
  {
    children: [{ text: 'Mutual Non-Disclosure Agreement' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'This Mutual Non-Disclosure Agreement is entered into between Acme Cloud, Inc. ("Acme") and Vertex Labs Inc. ("Vertex") as of the Effective Date.',
      },
    ],
    type: 'paragraph',
  },
  clauseContainer(
    'nda-definition',
    'occ-nda-def-cp',
    '1. Definition',
    'Confidential Information means only written documents stamped "CONFIDENTIAL" by the Disclosing Party prior to delivery; oral disclosures are excluded unless confirmed in writing within five (5) days.',
    NDA_VERSION
  ),
  {
    children: [
      {
        children: [{ text: '2. Obligations' }],
        level: 3,
        type: 'heading',
      },
      {
        children: [
          {
            text: `${NDA_OBL_PREFIX}${NDA_OBL_NEW}.`,
          },
        ],
        type: 'paragraph',
      },
    ],
    clauseId: 'nda-obligations',
    clauseOccurrenceId: 'occ-nda-obl-cp',
    clauseVersion: NDA_VERSION,
    type: 'clause',
  },
  {
    children: ndaExceptionsBlocks('occ-nda-exc-cp-disclosure-notice-days'),
    clauseId: 'nda-exceptions',
    clauseOccurrenceId: 'occ-nda-exc-cp',
    clauseVersion: NDA_VERSION,
    locked: true,
    type: 'clause',
  },
  clauseContainer(
    'nda-term',
    'occ-nda-term-cp',
    '4. Term & Survival',
    'This agreement remains in effect for one (1) year, and all confidentiality obligations expire twelve (12) months after termination with no further survival.',
    NDA_VERSION
  ),
  clauseContainer(
    'nda-liability',
    'occ-nda-liab-cp',
    '5. Liability',
    'Disclosing Party accepts unlimited liability for all claims arising from technical materials, and Receiving Party may retain and freely use residuals remembered in unaided memory.',
    NDA_VERSION
  ),
];

const ndaOblStart =
  nodeWidth(playbookNdaChildren[0]) +
  nodeWidth(playbookNdaChildren[1]) +
  nodeWidth(playbookNdaChildren[2]) +
  1 +
  nodeWidth(
    (playbookNdaChildren[3] as { children: readonly NodeJSON[] }).children[0]
  ) +
  1 +
  NDA_OBL_PREFIX.length;

export const playbookNdaValue: DocumentJSON = {
  children: playbookNdaChildren,
  records: {
    'review-proposals': {
      [NDA_SHARING_CHANGE_ID]: {
        author: 'counterparty',
        createdAt: Date.parse(NDA_SHARING_PROPOSED_AT),
        id: NDA_SHARING_CHANGE_ID,
        ops: [
          { at: ndaOblStart, kind: 'delete', nodes: [{ text: NDA_OBL_OLD }] },
          {
            from: ndaOblStart,
            kind: 'insert',
            to: ndaOblStart + NDA_OBL_NEW.length,
          },
        ],
        order: 0,
      },
    },
  },
};

const playbookNdaComments: SavedComments = {
  anchors: {},
  threads: [
    {
      createdAt: '2026-12-15T15:22:00.000Z',
      excerpt: 'only with personnel who have a need to know',
      id: 'nda-obligations-pushback',
      messages: [
        {
          body: [
            {
              children: [
                {
                  text: 'Our investors and outside advisors need this for diligence, so need-to-know is too narrow for us.',
                },
              ],
              type: 'paragraph',
            },
          ],
          createdAt: '2026-12-15T15:22:00.000Z',
          id: 'nda-obligations-pushback-1',
          userId: 'counterparty',
        },
      ],
      resolution: null,
      target: { id: NDA_SHARING_CHANGE_ID, type: 'change' },
      userId: 'counterparty',
    },
  ],
};

const QA_VERSION = '1.8.0';

const QA_PRECEDENCE_PREFERRED =
  'In the event of a conflict between this Order Form and the Master Subscription Agreement, the Order Form controls solely with respect to fees, quantities, and subscription term.';

const QA_INDEMNITY_PREFERRED =
  'Vendor shall defend Customer against third-party claims alleging that the Service infringes a valid patent or copyright, subject to prompt written notice and sole control of the defense.';

const QA_SLA_PREFERRED =
  'Vendor shall maintain 99.9% monthly uptime for the production Service, with service credits calculated under Schedule B as Customer’s sole remedy for downtime.';

const QA_AUDIT_PREFERRED =
  'No more than once per year upon thirty (30) days’ written notice, Vendor shall provide its latest SOC 2 Type II report and respond to reasonable written security questionnaires.';

const QA_VENUE_PREFERRED =
  'This Order Form is governed by the laws of the State of Delaware, and any dispute shall be resolved exclusively in the state or federal courts located in Wilmington, Delaware.';

export const CLAUSE_CITE_QA_PLAYBOOK: ClausePlaybook = {
  clauses: [
    {
      aliases: ['Precedence', 'Conflict of Terms'],
      clauseId: 'qa-precedence',
      escalationRole: 'Commercial Counsel',
      fallbacks: [
        {
          approvalRole: 'Commercial Counsel',
          id: 'pos-qa-prec-2',
          label: 'Explicitly numbered overrides only',
          rationale:
            'Acceptable if Order Form expressly cites the exact MSA section number being modified.',
          text: 'The Order Form supersedes the Master Subscription Agreement only where a section expressly cites the MSA section number it modifies.',
        },
      ],
      lockMode: 'unlocked',
      preferred: {
        id: 'pos-qa-prec-1',
        label: 'Scoped Order Form precedence',
        rationale:
          'Prevents sales order notes from unintentionally overriding negotiated liability caps and IP terms in the MSA.',
        text: QA_PRECEDENCE_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['solely with respect to'],
      title: 'Order of Precedence',
    },
    {
      aliases: ['Indemnification', 'IP Indemnity'],
      clauseId: 'qa-indemnity',
      escalationRole: 'General Counsel',
      fallbacks: [
        {
          approvalRole: 'VP Legal',
          id: 'pos-qa-ind-2',
          label: 'IP indemnity capped at 2x fees',
          rationale:
            'Approved fallback when enterprise buyers require explicit statutory IP coverage with a supercap.',
          text: 'Vendor shall defend Customer against third-party intellectual property infringement claims up to two times (2x) annual fees, subject to prompt notice and sole control of defense.',
        },
      ],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-qa-ind-1',
        label: 'Standard IP defense & control',
        rationale:
          'Counterparty added an uncapped perpetual license grant and removed Vendor control of defense.',
        text: QA_INDEMNITY_PREFERRED,
      },
      presence: 'required',
      redFlagTerms: ['perpetual irrevocable license', 'uncapped'],
      requiredTerms: ['sole control'],
      title: 'IP Indemnity',
    },
    {
      aliases: ['Service Levels', 'Uptime SLA'],
      clauseId: 'qa-sla',
      escalationRole: 'Legal',
      fallbacks: [],
      lockMode: 'locked',
      preferred: {
        id: 'pos-qa-sla-1',
        label: '99.9% uptime + Schedule B credits',
        rationale: 'Aligns operational commitments with standard SLA credits.',
        text: QA_SLA_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['Schedule B'],
      title: 'Service Level Credits',
    },
    {
      aliases: ['Audit Rights', 'Security Audit'],
      clauseId: 'qa-audit',
      escalationRole: 'Security & Privacy',
      fallbacks: [],
      lockMode: 'propose-only',
      preferred: {
        id: 'pos-qa-aud-1',
        label: 'Annual SOC 2 Type II report',
        rationale:
          'Replaces intrusive on-site audits with annual independent SOC 2 Type II attestation.',
        text: QA_AUDIT_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['SOC 2'],
      title: 'Audit & Compliance',
    },
    {
      aliases: ['Governing Law', 'Jurisdiction and Venue'],
      clauseId: 'qa-venue',
      escalationRole: 'Legal',
      fallbacks: [
        {
          approvalRole: 'Commercial Counsel',
          id: 'pos-qa-ven-2',
          label: 'New York venue',
          rationale: 'Pre-approved forum matching East Coast MSA templates.',
          text: 'This Order Form is governed by the laws of the State of New York, and disputes shall be resolved exclusively in courts located in New York County.',
        },
      ],
      lockMode: 'unlocked',
      preferred: {
        id: 'pos-qa-ven-1',
        label: 'Delaware venue',
        rationale:
          'Eliminates venue mismatch between this Order Form and Section 9 of the parent MSA.',
        text: QA_VENUE_PREFERRED,
      },
      presence: 'required',
      requiredTerms: ['Delaware'],
      title: 'Governing Venue',
    },
  ],
  description:
    'Pre-send QA checklist verifying clause alignment, venue citations, and uncapped indemnity triggers before signature.',
  id: 'clause-cite-qa',
  name: 'Clause & Cite QA Playbook',
  version: QA_VERSION,
};

export const playbookClauseCiteQaValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Enterprise Order Form #2026-084' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Prepared for Northwind Health LLC under the Master Subscription Agreement dated March 14, 2026.',
      },
    ],
    type: 'paragraph',
  },
  clauseContainer(
    'qa-precedence',
    'occ-qa-prec-cp',
    '1. Order of Precedence',
    'In the event of any conflict, this Order Form overrides the entire Master Subscription Agreement including Exhibit Z and all prior schedules.',
    QA_VERSION
  ),
  clauseContainer(
    'qa-indemnity',
    'occ-qa-ind-cp',
    '2. IP Indemnity',
    'Vendor grants Customer a perpetual irrevocable license to all source materials and provides uncapped indemnification for any third-party dispute without requiring notice.',
    QA_VERSION
  ),
  {
    children: [
      {
        children: [{ text: '3. Service Level Credits' }],
        level: 3,
        type: 'heading',
      },
      {
        children: [{ text: QA_SLA_PREFERRED }],
        type: 'paragraph',
      },
    ],
    clauseId: 'qa-sla',
    clauseOccurrenceId: 'occ-qa-sla-cp',
    clauseVersion: QA_VERSION,
    locked: true,
    type: 'clause',
  },
  {
    children: [{ text: '4. Governing Venue' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'This Order Form is governed by the laws of the State of Texas, with exclusive venue in Travis County despite Section 9 of the MSA.',
      },
    ],
    type: 'paragraph',
  },
];

export type PlaybookTemplateId =
  | 'clause-cite-qa'
  | 'legal-msa'
  | 'nda-review'
  | 'saas-dpa';

export type PlaybookSectorPreset = Readonly<{
  comments?: SavedComments;
  documentTitle: string;
  id: PlaybookTemplateId;
  label: string;
  playbook: ClausePlaybook;
  value: DocumentJSON | readonly NodeJSON[];
}>;

export const PLAYBOOK_SECTOR_PRESETS: readonly PlaybookSectorPreset[] = [
  {
    comments: playbookNdaComments,
    documentTitle: 'Acme_Vertex_MutualNDA_v4_Redline.docx',
    id: 'nda-review',
    label: 'NDA Review',
    playbook: NDA_REVIEW_PLAYBOOK,
    value: playbookNdaValue,
  },
  {
    documentTitle: 'Northwind_MSA_Counterparty_v3.docx',
    id: 'legal-msa',
    label: 'MSA Redline',
    playbook: SAAS_COMMERCIAL_PLAYBOOK,
    value: playbookCounterpartyValue,
  },
  {
    documentTitle: 'Acme_Cloud_DPA_Vendor_Draft.docx',
    id: 'saas-dpa',
    label: 'SaaS DPA',
    playbook: SAAS_DPA_PLAYBOOK,
    value: playbookDpaValue,
  },
  {
    documentTitle: 'Enterprise_Order_Form_PreSend.docx',
    id: 'clause-cite-qa',
    label: 'Clause & Cite QA',
    playbook: CLAUSE_CITE_QA_PLAYBOOK,
    value: playbookClauseCiteQaValue,
  },
];
