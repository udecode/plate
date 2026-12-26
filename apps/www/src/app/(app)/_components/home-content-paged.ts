import type { EditorDocumentValue } from 'platejs';

import { p, table, text } from './home-content-blocks';

const clause = (label: string, value: string) =>
  p(text(`${label} `, { bold: true }), text(value));

const h = (
  value: string,
  level: 1 | 2,
  extra: Record<string, unknown> = {}
) => ({
  children: [text(value)],
  level,
  type: 'heading',
  ...extra,
});

const field = (instruction: 'NUMPAGES' | 'PAGE', value: string) => ({
  children: [text('')],
  fieldId: `field_${instruction.toLowerCase()}`,
  kind: 'text',
  label: instruction,
  role: 'word',
  type: 'field',
  value,
  wordInstruction: instruction,
});

export const HOME_MSA = {
  cap: {
    after:
      'the Fees paid or payable in the twelve (12) months preceding the claim',
    before: '$250,000',
    lead: "Except for the Excluded Claims in Section 8.3, each party's aggregate liability arising out of or related to this Agreement will not exceed ",
  },
  parties: 'Northwind Analytics, Inc. and Halcyon Bank, N.A.',
  reference: 'Agreement No. MSA-2027-0142 · Effective January 15, 2027',
  title: 'Master Services Agreement',
} as const;

/** The Paged starter: a two-page MSA with headers, footers, table, and DOCX export. */
export const homePagedValue: EditorDocumentValue = {
  children: [
    h(HOME_MSA.title, 1, { textAlign: 'center' }),
    { ...p(text(HOME_MSA.reference, { italic: true })), textAlign: 'center' },
    p(
      text(
        'This Master Services Agreement (the "Agreement") is entered into between Northwind Analytics, Inc., a Delaware corporation ("Provider"), and Halcyon Bank, N.A., a national banking association ("Customer"). The parties agree as follows.'
      )
    ),
    h('1. Services', 2, { keepWithNext: true }),
    clause(
      '1.1 Scope.',
      'Provider will deliver the hosted contract-intelligence services described in each Order Form, including clause extraction, page layout, and export to Word and PDF.'
    ),
    p(
      text('[Sections 2–7 intentionally omitted in excerpt.]', { italic: true })
    ),
    h('8. Limitation of Liability', 2, { keepWithNext: true }),
    clause(
      '8.1 Excluded damages.',
      'Neither party is liable for indirect, incidental, or consequential damages, or for lost profits or revenue.'
    ),
    clause('8.2 Liability cap.', `${HOME_MSA.cap.lead}${HOME_MSA.cap.after}.`),
    clause(
      '8.3 Excluded claims.',
      "The cap in Section 8.2 does not apply to a party's indemnification obligations or to breach of Section 9, which are subject to a super-cap of two times (2x) that amount."
    ),
    h('9. Data Protection', 2, { keepWithNext: true }),
    clause(
      '9.1 Processing.',
      'Provider will process Customer Data only on documented instructions and within the hosting region selected in the Order Form.'
    ),
    clause(
      '9.2 Model training.',
      'Provider will not use Customer Data, prompts, or outputs to train or fine-tune any model made available to another customer.'
    ),
    clause(
      '9.3 Subprocessors.',
      'Provider will maintain a current list of subprocessors and give thirty (30) days written notice before adding a new subprocessor.'
    ),
    clause(
      '9.4 Breach notice.',
      'Provider will notify Customer without undue delay, and in any event within seventy-two (72) hours, after becoming aware of a Security Incident affecting Customer Data.'
    ),
    p(
      text('[Sections 10–11 intentionally omitted in excerpt.]', {
        italic: true,
      })
    ),
    h('12. Term and Renewal', 2, { keepWithNext: true }),
    clause(
      '12.1 Term.',
      'This Agreement begins on the Effective Date and continues for thirty-six (36) months. It renews for successive twelve (12) month terms unless either party gives ninety (90) days written notice.'
    ),
    h('Schedule A. Fees', 2, { keepWithNext: true }),
    p(
      text(
        'Fees are invoiced annually in advance and are payable within thirty (30) days of invoice.'
      )
    ),
    table([
      ['Service', 'Term', 'Annual fee'],
      ['Platform, 400 seats', '36 months', '$420,000'],
      ['Regional deployment', '36 months', '$96,000'],
      ['Total annual fees', '', '$516,000'],
    ]),
    h('Signatures', 2, { keepWithNext: true }),
    p(
      text('Northwind Analytics, Inc.', { bold: true }),
      text('  By: ______________________  Title: Chief Legal Officer')
    ),
    p(
      text('Halcyon Bank, N.A.', { bold: true }),
      text('  By: ______________________  Title: General Counsel')
    ),
  ],
  roots: {
    'footer:default': [
      p(
        text('Northwind Analytics · Halcyon Bank · Page '),
        field('PAGE', '1'),
        text(' of '),
        field('NUMPAGES', '2')
      ),
    ],
    'header:default': [
      p(text('MASTER SERVICES AGREEMENT · CONFIDENTIAL', { bold: true })),
    ],
  },
};

/** The MSA excerpt the Comment starter's thread is anchored in. */
export const HOME_MSA_EXCERPT = [
  {
    clauses: [
      [
        '8.1 Excluded damages.',
        'Neither party is liable for indirect, incidental, or consequential damages, or for lost profits or revenue.',
      ],
    ],
    heading: '8. Limitation of Liability',
  },
  {
    clauses: [
      [
        '9.1 Processing.',
        'Provider will process Customer Data only on documented instructions and within the selected hosting region.',
      ],
      [
        '9.2 Model training.',
        'Provider will not use Customer Data, prompts, or outputs to train any model offered to another customer.',
      ],
      [
        '9.3 Subprocessors.',
        'Provider will maintain a current list of subprocessors and give thirty (30) days written notice before adding a new subprocessor.',
      ],
      [
        '9.4 Breach notice.',
        'Provider will notify Customer without undue delay after confirming a security incident affecting Customer Data.',
      ],
    ],
    heading: '9. Data Protection',
  },
  {
    clauses: [
      [
        '12.1 Term.',
        'This Agreement runs for thirty-six (36) months and renews for successive twenty-four (24) month terms.',
      ],
      [
        '12.2 Non-renewal.',
        'Either party may decline a renewal term by written notice at least ninety (90) days before it begins.',
      ],
    ],
    heading: '12. Term and Renewal',
  },
  {
    clauses: [
      [
        '13.1 Governing law.',
        'This Agreement is governed by the laws of the State of New York, without regard to its conflict of laws rules.',
      ],
    ],
    heading: '13. General',
  },
] as const;
