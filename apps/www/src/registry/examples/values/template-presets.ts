import type { EditorDocumentValue } from 'platejs';
import type { TemplateMergeRow } from 'platejs/template';

import type { TemplateSourceExtraction } from '@/registry/components/editor/template';

export type TemplateSectorPreset = Readonly<{
  extraction: TemplateSourceExtraction;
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

const SALES_EXTRACTION: TemplateSourceExtraction = {
  fields: [
    {
      confidence: 99,
      fieldKey: 'company_name',
      label: 'Company Name',
      section: 'Header',
      spanId: 'sales-company',
      tone: 'blue',
      value: 'Acme GmbH',
    },
    {
      confidence: 64,
      fieldKey: 'effective_date',
      inferred: true,
      label: 'Effective Date',
      rationale:
        'Not printed as an effective date. Worked out from Nov 15 board sign-off plus 30 days.',
      section: 'Terms',
      spanId: 'sales-date',
      tone: 'amber',
      value: '2026-12-15',
    },
    {
      confidence: 72,
      fieldKey: 'jurisdiction',
      inferred: true,
      label: 'Jurisdiction',
      rationale:
        'Not listed as a region code. Inferred EU GDPR addendum from Munich HQ and EU residency.',
      section: 'Terms',
      spanId: 'sales-jurisdiction',
      tone: 'amber',
      value: 'EU',
    },
    {
      confidence: 98,
      fieldKey: 'line_items.0',
      label: 'Line Item 1',
      section: 'Line items',
      spanId: 'sales-item-0',
      tone: 'purple',
      value: {
        description: 'Analytics Platform, Enterprise tier',
        price: '$48,000/yr',
      },
    },
    {
      confidence: 96,
      fieldKey: 'line_items.1',
      label: 'Line Item 2',
      section: 'Line items',
      spanId: 'sales-item-1',
      tone: 'purple',
      value: {
        description: 'Onboarding and admin training',
        price: '$6,500 one-time',
      },
    },
  ],
  fileName: 'acme-order-brief-0418.txt',
  receipt: {
    cost: '$0.0003',
    latency: '1.4 s',
    model: 'Claude Haiku 5.5',
  },
  sourceText: [
    'ORDER INTAKE BRIEF · REF #0418',
    'From: Elena Richter <elena@acme-munich.de>',
    'Legal Entity: Acme GmbH (Munich, Germany)',
    'Kickoff Note: Start 30 days after Nov 15 board sign-off (2026-12-15 target)',
    '',
    'Requested Deliverables:',
    '- Analytics Platform, Enterprise tier | $48,000/yr',
    '- Onboarding and admin training | $6,500 one-time',
    '',
    'Billing & Privacy:',
    'Invoice net 30 in EUR. EU data residency applies under Munich HQ.',
  ].join('\n'),
  spans: [
    {
      fieldKey: 'company_name',
      id: 'sales-company',
      label: 'Company Name',
      quote: 'Acme GmbH',
      section: 'Header',
      tone: 'blue',
    },
    {
      fieldKey: 'effective_date',
      id: 'sales-date',
      label: 'Effective Date',
      quote: '2026-12-15 target',
      section: 'Terms',
      tone: 'amber',
    },
    {
      fieldKey: 'line_items.0',
      id: 'sales-item-0',
      label: 'Line Item 1',
      quote: 'Analytics Platform, Enterprise tier | $48,000/yr',
      section: 'Line items',
      tone: 'purple',
    },
    {
      fieldKey: 'line_items.1',
      id: 'sales-item-1',
      label: 'Line Item 2',
      quote: 'Onboarding and admin training | $6,500 one-time',
      section: 'Line items',
      tone: 'purple',
    },
    {
      fieldKey: 'jurisdiction',
      id: 'sales-jurisdiction',
      label: 'Jurisdiction',
      quote: 'EU data residency applies under Munich HQ',
      section: 'Terms',
      tone: 'amber',
    },
  ],
};

const SOAP_EXTRACTION: TemplateSourceExtraction = {
  fields: [
    {
      confidence: 99,
      fieldKey: 'patient_name',
      label: 'Patient Name',
      section: 'Patient',
      spanId: 'soap-patient',
      tone: 'blue',
      value: 'Maria Alvarez',
    },
    {
      confidence: 99,
      fieldKey: 'dob',
      label: 'Dob',
      section: 'Patient',
      spanId: 'soap-dob',
      tone: 'blue',
      value: '1984-03-12',
    },
    {
      confidence: 96,
      fieldKey: 'visit_type',
      label: 'Visit Type',
      section: 'Patient',
      spanId: 'soap-visit',
      tone: 'blue',
      value: 'Follow-up',
    },
    {
      confidence: 95,
      fieldKey: 'allergy_status',
      label: 'Allergy Status',
      section: 'Safety',
      spanId: 'soap-allergy-status',
      tone: 'teal',
      value: 'Positive',
    },
    {
      confidence: 68,
      fieldKey: 'allergy_detail',
      inferred: true,
      label: 'Allergy Detail',
      rationale:
        'Abbreviated as "PCN -> hives" on triage sheet. Confirm full Penicillin reaction.',
      section: 'Safety',
      spanId: 'soap-allergy-detail',
      tone: 'amber',
      value: 'Penicillin (hives)',
    },
    {
      confidence: 97,
      fieldKey: 'chief_complaint',
      label: 'Chief Complaint',
      section: 'Exam',
      spanId: 'soap-cc',
      tone: 'teal',
      value: 'Sinus pressure and productive cough for nine days.',
    },
    {
      confidence: 98,
      fieldKey: 'vitals',
      label: 'Vitals',
      section: 'Exam',
      spanId: 'soap-vitals',
      tone: 'teal',
      value: 'T 38.1 °C, BP 122/78, HR 88, SpO2 98%.',
    },
    {
      confidence: 74,
      fieldKey: 'assessment',
      inferred: true,
      label: 'Assessment',
      rationale:
        'Marked "Likely" in triage note. Attending clinician should confirm diagnosis.',
      section: 'Exam',
      spanId: 'soap-assessment',
      tone: 'amber',
      value: 'Acute bacterial sinusitis.',
    },
    {
      confidence: 97,
      fieldKey: 'orders.0',
      label: 'Order 1',
      section: 'Orders',
      spanId: 'soap-order-0',
      tone: 'purple',
      value: {
        dosage: '500 mg day 1, then 250 mg daily x4',
        name: 'Azithromycin',
      },
    },
    {
      confidence: 96,
      fieldKey: 'orders.1',
      label: 'Order 2',
      section: 'Orders',
      spanId: 'soap-order-1',
      tone: 'purple',
      value: {
        dosage: '400 mg every 6 hours as needed',
        name: 'Ibuprofen',
      },
    },
  ],
  fileName: 'alvarez-triage-0312.txt',
  receipt: {
    cost: '$0.0004',
    latency: '1.8 s',
    model: 'Claude Haiku 5.5',
  },
  sourceText: [
    'OUTPATIENT TRIAGE SHEET · CLINIC B',
    'Patient: Maria Alvarez · DOB: 1984-03-12 · Visit: Follow-up',
    'Allergy note (handwritten): PCN -> hives (confirm Penicillin)',
    'Chief Complaint: Sinus pressure and productive cough for nine days.',
    'Vitals: T 38.1 °C, BP 122/78, HR 88, SpO2 98%.',
    'Clinical Impression: Likely acute bacterial sinusitis (9d course).',
    '',
    'Draft Orders:',
    '- Azithromycin | 500 mg day 1, then 250 mg daily x4',
    '- Ibuprofen | 400 mg every 6 hours as needed',
  ].join('\n'),
  spans: [
    {
      fieldKey: 'patient_name',
      id: 'soap-patient',
      label: 'Patient Name',
      quote: 'Maria Alvarez',
      section: 'Patient',
      tone: 'blue',
    },
    {
      fieldKey: 'dob',
      id: 'soap-dob',
      label: 'DOB',
      quote: '1984-03-12',
      section: 'Patient',
      tone: 'blue',
    },
    {
      fieldKey: 'visit_type',
      id: 'soap-visit',
      label: 'Visit Type',
      quote: 'Follow-up',
      section: 'Patient',
      tone: 'blue',
    },
    {
      fieldKey: 'allergy_status',
      id: 'soap-allergy-status',
      label: 'Allergy Status',
      quote: 'Allergy note (handwritten)',
      section: 'Safety',
      tone: 'teal',
    },
    {
      fieldKey: 'allergy_detail',
      id: 'soap-allergy-detail',
      label: 'Allergy Detail',
      quote: 'PCN -> hives (confirm Penicillin)',
      section: 'Safety',
      tone: 'amber',
    },
    {
      fieldKey: 'chief_complaint',
      id: 'soap-cc',
      label: 'Chief Complaint',
      quote: 'Sinus pressure and productive cough for nine days.',
      section: 'Exam',
      tone: 'teal',
    },
    {
      fieldKey: 'vitals',
      id: 'soap-vitals',
      label: 'Vitals',
      quote: 'T 38.1 °C, BP 122/78, HR 88, SpO2 98%.',
      section: 'Exam',
      tone: 'teal',
    },
    {
      fieldKey: 'assessment',
      id: 'soap-assessment',
      label: 'Assessment',
      quote: 'Likely acute bacterial sinusitis (9d course).',
      section: 'Exam',
      tone: 'amber',
    },
    {
      fieldKey: 'orders.0',
      id: 'soap-order-0',
      label: 'Order 1',
      quote: 'Azithromycin | 500 mg day 1, then 250 mg daily x4',
      section: 'Orders',
      tone: 'purple',
    },
    {
      fieldKey: 'orders.1',
      id: 'soap-order-1',
      label: 'Order 2',
      quote: 'Ibuprofen | 400 mg every 6 hours as needed',
      section: 'Orders',
      tone: 'purple',
    },
  ],
};

const LEASE_EXTRACTION: TemplateSourceExtraction = {
  fields: [
    {
      confidence: 99,
      fieldKey: 'tenant_name',
      label: 'Tenant Name',
      section: 'Applicant',
      spanId: 'lease-tenant',
      tone: 'blue',
      value: 'Daniel Brooks',
    },
    {
      confidence: 98,
      fieldKey: 'unit_address',
      label: 'Unit Address',
      section: 'Applicant',
      spanId: 'lease-unit',
      tone: 'blue',
      value: '418 Linden Ave, Apt 3B, Portland, OR',
    },
    {
      confidence: 66,
      fieldKey: 'lease_term',
      inferred: true,
      label: 'Lease Term',
      rationale:
        'Not printed as contract dates. Worked out as 12 months from requested Jan 1 move-in.',
      section: 'Terms',
      spanId: 'lease-term',
      tone: 'amber',
      value: '12 months from 2027-01-01',
    },
    {
      confidence: 94,
      fieldKey: 'has_pets',
      label: 'Has Pets',
      section: 'Addenda',
      spanId: 'lease-has-pets',
      tone: 'teal',
      value: 'Yes',
    },
    {
      confidence: 74,
      fieldKey: 'pet_description',
      inferred: true,
      label: 'Pet Description',
      rationale:
        'Confirm pet count and weight limit before sealing the locked Pet Addendum.',
      section: 'Addenda',
      spanId: 'lease-pet',
      tone: 'amber',
      value: 'one indoor cat',
    },
    {
      confidence: 99,
      fieldKey: 'charges.0',
      label: 'Charge 1',
      section: 'Rent schedule',
      spanId: 'lease-charge-0',
      tone: 'purple',
      value: { amount: '$2,150.00', name: 'Base Rent' },
    },
    {
      confidence: 96,
      fieldKey: 'charges.1',
      label: 'Charge 2',
      section: 'Rent schedule',
      spanId: 'lease-charge-1',
      tone: 'purple',
      value: { amount: '$35.00', name: 'Pet Rent' },
    },
    {
      confidence: 97,
      fieldKey: 'charges.2',
      label: 'Charge 3',
      section: 'Rent schedule',
      spanId: 'lease-charge-2',
      tone: 'purple',
      value: { amount: '$120.00', name: 'Parking Space' },
    },
  ],
  fileName: 'brooks-rental-app-3b.txt',
  receipt: {
    cost: '$0.0003',
    latency: '1.2 s',
    model: 'Claude Haiku 5.5',
  },
  sourceText: [
    'RESIDENTIAL RENTAL APPLICATION · UNIT 3B',
    'Applicant: Daniel Brooks',
    'Premises: 418 Linden Ave, Apt 3B, Portland, OR',
    'Move-in Request: Looking for a one-year stay starting Jan 1, 2027',
    'Household Pets: Bringing one indoor cat (spayed, no prior claims)',
    '',
    'Quoted Monthly Schedule:',
    '- Base Rent | $2,150.00',
    '- Pet Rent | $35.00',
    '- Parking Space | $120.00',
  ].join('\n'),
  spans: [
    {
      fieldKey: 'tenant_name',
      id: 'lease-tenant',
      label: 'Tenant Name',
      quote: 'Daniel Brooks',
      section: 'Applicant',
      tone: 'blue',
    },
    {
      fieldKey: 'unit_address',
      id: 'lease-unit',
      label: 'Unit Address',
      quote: '418 Linden Ave, Apt 3B, Portland, OR',
      section: 'Applicant',
      tone: 'blue',
    },
    {
      fieldKey: 'lease_term',
      id: 'lease-term',
      label: 'Lease Term',
      quote: 'one-year stay starting Jan 1, 2027',
      section: 'Terms',
      tone: 'amber',
    },
    {
      fieldKey: 'has_pets',
      id: 'lease-has-pets',
      label: 'Has Pets',
      quote: 'Household Pets',
      section: 'Addenda',
      tone: 'teal',
    },
    {
      fieldKey: 'pet_description',
      id: 'lease-pet',
      label: 'Pet Description',
      quote: 'one indoor cat',
      section: 'Addenda',
      tone: 'amber',
    },
    {
      fieldKey: 'charges.0',
      id: 'lease-charge-0',
      label: 'Charge 1',
      quote: 'Base Rent | $2,150.00',
      section: 'Rent schedule',
      tone: 'purple',
    },
    {
      fieldKey: 'charges.1',
      id: 'lease-charge-1',
      label: 'Charge 2',
      quote: 'Pet Rent | $35.00',
      section: 'Rent schedule',
      tone: 'purple',
    },
    {
      fieldKey: 'charges.2',
      id: 'lease-charge-2',
      label: 'Charge 3',
      quote: 'Parking Space | $120.00',
      section: 'Rent schedule',
      tone: 'purple',
    },
  ],
};

export const TEMPLATE_SECTOR_PRESETS: readonly TemplateSectorPreset[] = [
  {
    extraction: SALES_EXTRACTION,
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
    extraction: SOAP_EXTRACTION,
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
    extraction: LEASE_EXTRACTION,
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
