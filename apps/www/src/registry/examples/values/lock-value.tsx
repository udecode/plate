import type { NodeJSON } from 'platejs';

export const lockValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Master Services Agreement' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Prepared for Q1 2027 product engineering services. Legal locked §1-§2 and the item and fee cells below. Try typing in §1 to test lock protection, or unlock any clause from the toolbar.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        bold: true,
        text: '§1 Confidentiality. ',
      },
      {
        children: [{ text: '' }],
        fieldId: 'party-name',
        kind: 'text',
        label: 'Counterparty',
        name: 'party_name',
        required: true,
        role: 'signer',
        type: 'field',
      },
      {
        text: ' agrees to hold all proprietary designs, source code, and pricing terms in strict confidence from ',
      },
      {
        children: [{ text: '' }],
        fieldId: 'effective-date',
        kind: 'date',
        label: 'Effective date',
        name: 'effective_date',
        role: 'signer',
        type: 'field',
      },
      {
        text: ' for thirty-six (36) months.',
      },
    ],
    locked: true,
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            bold: true,
            text: '§2 Limitation of Liability. ',
          },
          {
            text: "Neither party's aggregate liability under this Agreement shall exceed the total fees paid during the preceding twelve (12) months.",
          },
        ],
        type: 'paragraph',
      },
    ],
    locked: true,
    type: 'blockquote',
  },
  {
    children: [
      {
        text: 'Implementation notes: engineering kickoff begins Monday after signature. Add acceptance criteria here or select any clause to ask AI for revisions.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            children: [
              { children: [{ bold: true, text: 'Item' }], type: 'paragraph' },
            ],
            header: true,
            type: 'tableCell',
          },
          {
            children: [
              {
                children: [{ bold: true, text: 'Fee' }],
                type: 'paragraph',
              },
            ],
            header: true,
            type: 'tableCell',
          },
          {
            children: [
              {
                children: [{ bold: true, text: 'Scope' }],
                type: 'paragraph',
              },
            ],
            header: true,
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [{ children: [{ text: 'Retainer' }], type: 'paragraph' }],
            locked: true,
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '$12k/mo' }], type: 'paragraph' }],
            locked: true,
            type: 'tableCell',
          },
          {
            children: [
              {
                children: [{ text: 'Weekly reviews and releases.' }],
                type: 'paragraph',
              },
            ],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [{ children: [{ text: 'Audit' }], type: 'paragraph' }],
            locked: true,
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '$4,500' }], type: 'paragraph' }],
            locked: true,
            type: 'tableCell',
          },
          {
            children: [
              {
                children: [{ text: 'Security sign-off checklist.' }],
                type: 'paragraph',
              },
            ],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
    ],
    type: 'table',
  },
];
