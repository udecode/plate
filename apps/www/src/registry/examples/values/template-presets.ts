import type { EditorDocumentValue } from 'platejs';

import type { TemplateMergeRow } from '@/registry/components/editor/template-compiler';

export type TemplateSectorPreset = Readonly<{
  id: 'clinical-soap' | 'real-estate-lease' | 'sales-proposal';
  intakeData: Readonly<Record<string, unknown>>;
  label: string;
  mergeRows: readonly TemplateMergeRow[];
  template: EditorDocumentValue;
}>;

const field = (
  name: string,
  label: string,
  kind: 'number' | 'signature' | 'text',
  role: string
) => ({
  children: [{ text: '' }],
  fieldId: `f-${name}`,
  kind,
  label,
  name,
  required: true,
  role,
  type: 'field',
});

const headerRow = (id: string, labels: readonly string[]) => ({
  children: labels.map((label) => ({
    children: [{ children: [{ text: label }], type: 'paragraph' }],
    header: true,
    type: 'tableCell',
  })),
  id,
  type: 'tableRow',
});

const cell = (
  id: string,
  children: ReadonlyArray<{ text: string } | ReturnType<typeof field>>
) => ({
  children: [{ children, id: `${id}-p`, type: 'paragraph' }],
  id,
  type: 'tableCell',
});

const SALES_PROPOSAL: EditorDocumentValue = {
  children: [
    {
      children: [
        { text: 'Sales Proposal & Service Agreement: {{company_name}}' },
      ],
      id: 'msa-title',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        { text: 'Prepared for ' },
        field('company_name', 'Company Name', 'text', 'app'),
        { text: ' · Effective Date: {{effective_date}} · Governing Region: ' },
        { bold: true, text: '{{jurisdiction}}' },
      ],
      id: 'msa-header',
      locked: true,
      type: 'paragraph',
    },
    {
      children: [
        {
          children: [{ text: 'EU Customers: GDPR Data Processing Addendum' }],
          id: 'msa-gdpr-summary',
          type: 'summary',
        },
        {
          children: [
            {
              text: 'Vendor processes personal data for {{company_name}} only on documented instructions, under GDPR Article 28 and the EU Standard Contractual Clauses.',
            },
          ],
          id: 'msa-gdpr-body',
          type: 'paragraph',
        },
      ],
      id: 'msa-gdpr-clause',
      locked: true,
      templateRule: { if: { op: 'equals', value: 'EU', var: 'jurisdiction' } },
      type: 'details',
    },
    {
      children: [
        {
          children: [
            {
              text: 'Standard Terms: This Agreement is governed by the laws of the State of Delaware without regard to conflict-of-laws rules.',
            },
          ],
          id: 'msa-us-body',
          type: 'paragraph',
        },
      ],
      id: 'msa-us-clause',
      locked: true,
      templateRule: { else: true },
      type: 'blockquote',
    },
    {
      children: [{ text: 'Order Schedule' }],
      id: 'msa-pricing-h2',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        headerRow('msa-tbl-head', ['Deliverable', 'Annual Fee', 'Seats']),
        {
          children: [
            cell('msa-td-desc', [{ text: '{{item.description}}' }]),
            cell('msa-td-price', [{ text: '{{item.price}}' }]),
            cell('msa-td-seats', [
              { text: '' },
              field('seats', 'Approved Seats', 'number', 'client'),
              { text: '' },
            ]),
          ],
          id: 'msa-tbl-repeat-row',
          templateRule: { as: 'item', repeat: 'line_items' },
          type: 'tableRow',
        },
      ],
      id: 'msa-pricing-table',
      type: 'table',
    },
    {
      children: [
        { text: 'Vendor Signer: ' },
        field('vendor_signature', 'Vendor Signer', 'signature', 'vendor'),
        { text: '   Client Signer: ' },
        field('client_signature', 'Client Signer', 'signature', 'client'),
      ],
      id: 'msa-signatures',
      locked: true,
      type: 'paragraph',
    },
  ],
};

const CLINICAL_SOAP: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Outpatient SOAP Note: {{patient_name}}' }],
      id: 'soap-title',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        { text: 'Patient ' },
        field('patient_name', 'Patient Name', 'text', 'clinic'),
        { text: ' · DOB: {{dob}} · Visit: ' },
        { bold: true, text: '{{visit_type}}' },
      ],
      id: 'soap-header',
      locked: true,
      type: 'paragraph',
    },
    {
      children: [
        {
          children: [{ text: 'Allergy Alert: {{allergy_detail}}' }],
          id: 'soap-allergy-summary',
          type: 'summary',
        },
        {
          children: [
            {
              text: 'Confirm the documented reaction with the patient before administering any order below.',
            },
          ],
          id: 'soap-allergy-body',
          type: 'paragraph',
        },
      ],
      id: 'soap-allergy-clause',
      locked: true,
      templateRule: {
        if: { op: 'equals', value: 'Positive', var: 'allergy_status' },
      },
      type: 'details',
    },
    {
      children: [
        {
          children: [{ text: 'No known drug allergies recorded at intake.' }],
          id: 'soap-nkda-body',
          type: 'paragraph',
        },
      ],
      id: 'soap-nkda-clause',
      locked: true,
      templateRule: { else: true },
      type: 'blockquote',
    },
    {
      children: [
        { bold: true, text: 'Subjective: ' },
        { text: '{{chief_complaint}}' },
      ],
      id: 'soap-subjective',
      type: 'paragraph',
    },
    {
      children: [{ bold: true, text: 'Objective: ' }, { text: '{{vitals}}' }],
      id: 'soap-objective',
      type: 'paragraph',
    },
    {
      children: [
        { bold: true, text: 'Assessment: ' },
        { text: '{{assessment}}' },
      ],
      id: 'soap-assessment',
      type: 'paragraph',
    },
    {
      children: [
        { bold: true, text: 'Plan: ' },
        {
          text: 'Start the orders below. Return in 10 days, or sooner if symptoms worsen.',
        },
      ],
      id: 'soap-plan',
      type: 'paragraph',
    },
    {
      children: [{ text: 'Medications & Orders' }],
      id: 'soap-orders-h2',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        headerRow('soap-tbl-head', [
          'Medication / Order',
          'Dosage',
          'Verified Qty',
        ]),
        {
          children: [
            cell('soap-td-name', [{ text: '{{order.name}}' }]),
            cell('soap-td-dosage', [{ text: '{{order.dosage}}' }]),
            cell('soap-td-qty', [
              { text: '' },
              field('verified_qty', 'Verified Qty', 'number', 'pharmacist'),
              { text: '' },
            ]),
          ],
          id: 'soap-tbl-repeat-row',
          templateRule: { as: 'order', repeat: 'orders' },
          type: 'tableRow',
        },
      ],
      id: 'soap-orders-table',
      type: 'table',
    },
    {
      children: [
        { text: 'Attending Clinician: ' },
        field(
          'clinician_signature',
          'Attending Clinician',
          'signature',
          'clinician'
        ),
        { text: '   Patient Consent: ' },
        field('patient_signature', 'Patient Consent', 'signature', 'patient'),
      ],
      id: 'soap-signatures',
      locked: true,
      type: 'paragraph',
    },
  ],
};

const REAL_ESTATE_LEASE: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Residential Lease Agreement: {{unit_address}}' }],
      id: 'lease-title',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        { text: 'Tenant ' },
        field('tenant_name', 'Tenant Name', 'text', 'tenant'),
        { text: ' · Premises: {{unit_address}} · Term: ' },
        { bold: true, text: '{{lease_term}}' },
      ],
      id: 'lease-header',
      locked: true,
      type: 'paragraph',
    },
    {
      children: [
        {
          children: [{ text: 'Pet Addendum: {{pet_description}}' }],
          id: 'lease-pet-summary',
          type: 'summary',
        },
        {
          children: [
            {
              text: 'Tenant may keep {{pet_description}} at the Premises. Tenant is responsible for any damage caused by the pet beyond normal wear and tear.',
            },
          ],
          id: 'lease-pet-body',
          type: 'paragraph',
        },
      ],
      id: 'lease-pet-clause',
      locked: true,
      templateRule: { if: { op: 'equals', value: 'Yes', var: 'has_pets' } },
      type: 'details',
    },
    {
      children: [
        {
          children: [
            {
              text: 'No Pets: No animals may be kept at the Premises without the Landlord’s prior written consent.',
            },
          ],
          id: 'lease-no-pet-body',
          type: 'paragraph',
        },
      ],
      id: 'lease-no-pet-clause',
      locked: true,
      templateRule: { else: true },
      type: 'blockquote',
    },
    {
      children: [{ text: 'Monthly Rent Schedule' }],
      id: 'lease-rent-h2',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        headerRow('lease-tbl-head', ['Charge', 'Monthly Amount', 'Initials']),
        {
          children: [
            cell('lease-td-name', [{ text: '{{charge.name}}' }]),
            cell('lease-td-amount', [{ text: '{{charge.amount}}' }]),
            cell('lease-td-initials', [
              { text: '' },
              field('tenant_initials', 'Tenant Initials', 'text', 'tenant'),
              { text: '' },
            ]),
          ],
          id: 'lease-tbl-repeat-row',
          templateRule: { as: 'charge', repeat: 'charges' },
          type: 'tableRow',
        },
      ],
      id: 'lease-rent-table',
      type: 'table',
    },
    {
      children: [
        { text: 'Landlord: ' },
        field('landlord_signature', 'Landlord', 'signature', 'landlord'),
        { text: '   Tenant: ' },
        field('tenant_signature', 'Tenant', 'signature', 'tenant'),
      ],
      id: 'lease-signatures',
      locked: true,
      type: 'paragraph',
    },
  ],
};

const salesRow = (
  company: string,
  date: string,
  jurisdiction: string,
  items: ReadonlyArray<readonly [string, string]>
) => ({
  data: {
    company_name: company,
    effective_date: date,
    jurisdiction,
    line_items: items.map(([description, price]) => ({ description, price })),
  },
  recipientId: company,
});

const soapData = (
  patient: string,
  dob: string,
  visit: string,
  allergy: string | null,
  notes: readonly [string, string, string],
  orders: ReadonlyArray<readonly [string, string]>
) => ({
  allergy_detail: allergy ?? '',
  allergy_status: allergy ? 'Positive' : 'Negative',
  assessment: notes[2],
  chief_complaint: notes[0],
  dob,
  orders: orders.map(([name, dosage]) => ({ dosage, name })),
  patient_name: patient,
  visit_type: visit,
  vitals: notes[1],
});

const leaseData = (
  tenant: string,
  address: string,
  term: string,
  pet: string | null,
  charges: ReadonlyArray<readonly [string, string]>
) => ({
  charges: charges.map(([name, amount]) => ({ amount, name })),
  has_pets: pet ? 'Yes' : 'No',
  lease_term: term,
  pet_description: pet ?? '',
  tenant_name: tenant,
  unit_address: address,
});

const ALVAREZ = soapData(
  'Maria Alvarez',
  '1984-03-12',
  'Follow-up',
  'Penicillin (hives)',
  [
    'Sinus pressure and productive cough for nine days.',
    'T 38.1 °C, BP 122/78, HR 88, SpO2 98%.',
    'Acute bacterial sinusitis.',
  ],
  [
    ['Azithromycin', '500 mg day 1, then 250 mg daily x4'],
    ['Ibuprofen', '400 mg every 6 hours as needed'],
  ]
);

const BROOKS = leaseData(
  'Daniel Brooks',
  '418 Linden Ave, Apt 3B, Portland, OR',
  '12 months from 2027-01-01',
  'one indoor cat',
  [
    ['Base Rent', '$2,150.00'],
    ['Pet Rent', '$35.00'],
    ['Parking Space', '$120.00'],
  ]
);

export const TEMPLATE_SECTOR_PRESETS: readonly TemplateSectorPreset[] = [
  {
    id: 'sales-proposal',
    intakeData: salesRow('Acme GmbH', '2026-12-15', 'EU', [
      ['Analytics Platform, Enterprise tier', '$48,000/yr'],
      ['Onboarding and admin training', '$6,500 one-time'],
    ]).data,
    label: 'Sales Proposal',
    mergeRows: [
      salesRow('Acme GmbH', '2026-12-15', 'EU', [
        ['Analytics Platform, Enterprise tier', '$48,000/yr'],
      ]),
      salesRow('Northwind Labs Inc.', '2026-12-20', 'US', [
        ['Analytics Platform, Team tier', '$18,000/yr'],
        ['Premium Support SLA', '$4,800/yr'],
      ]),
      salesRow('Kestrel Systems GmbH', '2027-01-05', 'EU', [
        ['Analytics Platform, Enterprise tier', '$64,000/yr'],
        ['Dedicated Customer Success Manager', '$12,000/yr'],
      ]),
    ],
    template: SALES_PROPOSAL,
  },
  {
    id: 'clinical-soap',
    intakeData: ALVAREZ,
    label: 'Clinical SOAP',
    mergeRows: [
      { data: ALVAREZ, recipientId: 'Maria Alvarez' },
      {
        data: soapData(
          'James Okafor',
          '1971-08-30',
          'New patient',
          null,
          [
            'Morning headaches and home BP readings near 150/95.',
            'BP 148/94 (repeat 146/92), HR 72, BMI 29.4.',
            'Stage 2 essential hypertension.',
          ],
          [['Lisinopril', '10 mg once daily']]
        ),
        recipientId: 'James Okafor',
      },
      {
        data: soapData(
          'Hannah Weiss',
          '1962-11-04',
          'Annual physical',
          'Sulfonamides (rash)',
          [
            'No acute complaints; requests lipid panel review.',
            'BP 128/80, HR 66, LDL 162 mg/dL.',
            'Hyperlipidemia; vitamin D insufficiency.',
          ],
          [
            ['Atorvastatin', '20 mg nightly'],
            ['Vitamin D3', '2,000 IU daily'],
          ]
        ),
        recipientId: 'Hannah Weiss',
      },
    ],
    template: CLINICAL_SOAP,
  },
  {
    id: 'real-estate-lease',
    intakeData: BROOKS,
    label: 'Real-Estate Lease',
    mergeRows: [
      { data: BROOKS, recipientId: 'Daniel Brooks' },
      {
        data: leaseData(
          'Priya Raman',
          '1207 Alder St, Unit 5, Seattle, WA',
          '6 months from 2027-02-01',
          null,
          [['Base Rent', '$1,890.00']]
        ),
        recipientId: 'Priya Raman',
      },
      {
        data: leaseData(
          'Marcus Hale',
          '77 Orchard Rd, Austin, TX',
          '24 months from 2027-01-15',
          'one dog under 40 lb',
          [
            ['Base Rent', '$2,640.00'],
            ['Pet Rent', '$50.00'],
            ['Yard Maintenance', '$85.00'],
          ]
        ),
        recipientId: 'Marcus Hale',
      },
    ],
    template: REAL_ESTATE_LEASE,
  },
];
