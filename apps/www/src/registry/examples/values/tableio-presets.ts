import {
  type RelationalWorkspaceInput,
  decimal,
} from '@/registry/components/editor/records-engine';
import type { TableIoSource } from '@/registry/components/editor/records-tableio';
import {
  type StyledXlsxExportOptions,
  exportStyledXlsxWorkbook,
  parseAirtableSource,
  parseCsvSource,
  parseXlsxSource,
} from '@/registry/components/editor/tableio-engine';

export const TABLEIO_WORKBOOK_NAME = 'Revenue Operations FY27';

export const TABLEIO_WORKSPACE: RelationalWorkspaceInput = {
  tables: [
    {
      rows: [
        {
          cells: {
            account_id: 'ACC-1042',
            arr: decimal('86400'),
            auto_renew: true,
            health: 'Healthy',
            name: 'Ridgeline Logistics',
            owner_email: 'maya.okafor@sableworks.io',
            renewal_date: '2027-01-15',
            seats: decimal('240'),
            segment: 'Enterprise',
          },
          id: 'acc-1042',
        },
        {
          cells: {
            account_id: 'ACC-1057',
            arr: decimal('31200'),
            auto_renew: false,
            health: 'At risk',
            name: 'Harbor & Pine Clinics',
            owner_email: 'devin.lam@sableworks.io',
            renewal_date: '2026-12-31',
            seats: decimal('104'),
            segment: 'Mid-Market',
          },
          id: 'acc-1057',
        },
        {
          cells: {
            account_id: 'ACC-1063',
            arr: decimal('58800'),
            auto_renew: true,
            health: 'At risk',
            name: 'Kestrel Robotics',
            owner_email: 'maya.okafor@sableworks.io',
            renewal_date: '2027-02-28',
            seats: decimal('147'),
            segment: 'Enterprise',
          },
          id: 'acc-1063',
        },
        {
          cells: {
            account_id: 'ACC-1071',
            arr: decimal('12960'),
            auto_renew: true,
            health: 'Healthy',
            name: 'Lumen Credit Union',
            owner_email: 'sofia.reyes@sableworks.io',
            renewal_date: '2027-03-01',
            seats: decimal('54'),
            segment: 'SMB',
          },
          id: 'acc-1071',
        },
        {
          cells: {
            account_id: 'ACC-1079',
            arr: decimal('44100'),
            auto_renew: false,
            health: 'Churn risk',
            name: 'Tallgrass Foods',
            owner_email: 'devin.lam@sableworks.io',
            renewal_date: '2026-12-20',
            seats: decimal('126'),
            segment: 'Mid-Market',
          },
          id: 'acc-1079',
        },
      ],
      schema: {
        columns: [
          { id: 'account_id', kind: 'text', name: 'Account ID' },
          { id: 'name', kind: 'text', name: 'Account' },
          { id: 'segment', kind: 'select', name: 'Segment' },
          { id: 'owner_email', kind: 'text', name: 'Owner' },
          { id: 'seats', kind: 'number', name: 'Seats' },
          { id: 'arr', kind: 'number', name: 'ARR' },
          {
            formula: 'this.properties.arr / this.properties.seats',
            id: 'arr_per_seat',
            kind: 'formula',
            name: 'ARR per Seat',
          },
          { id: 'renewal_date', kind: 'date', name: 'Renewal Date' },
          { id: 'health', kind: 'select', name: 'Health' },
          { id: 'auto_renew', kind: 'boolean', name: 'Auto-renew' },
        ],
        id: 'accounts',
        name: 'Accounts',
        primaryColumn: 'account_id',
      },
    },
    {
      rows: [
        {
          cells: {
            account: 'Ridgeline Logistics',
            amount: decimal('93600'),
            close_date: '2027-01-10',
            deal_id: 'RN-2027-118',
            probability: decimal('0.8'),
            stage: 'Negotiation',
          },
          id: 'rn-118',
        },
        {
          cells: {
            account: 'Harbor & Pine Clinics',
            amount: decimal('31200'),
            close_date: '2026-12-22',
            deal_id: 'RN-2027-124',
            probability: decimal('0.45'),
            stage: 'Proposal',
          },
          id: 'rn-124',
        },
        {
          cells: {
            account: 'Kestrel Robotics',
            amount: decimal('64200'),
            close_date: '2027-02-14',
            deal_id: 'RN-2027-131',
            probability: decimal('0.6'),
            stage: 'Proposal',
          },
          id: 'rn-131',
        },
        {
          cells: {
            account: 'Tallgrass Foods',
            amount: decimal('44100'),
            close_date: '2026-12-15',
            deal_id: 'RN-2027-137',
            probability: decimal('0.2'),
            stage: 'Discovery',
          },
          id: 'rn-137',
        },
      ],
      schema: {
        columns: [
          { id: 'deal_id', kind: 'text', name: 'Deal ID' },
          { id: 'account', kind: 'text', name: 'Account' },
          { id: 'stage', kind: 'select', name: 'Stage' },
          { id: 'amount', kind: 'number', name: 'Amount' },
          { id: 'probability', kind: 'number', name: 'Probability' },
          {
            formula: 'this.properties.amount * this.properties.probability',
            id: 'weighted',
            kind: 'formula',
            name: 'Weighted',
          },
          { id: 'close_date', kind: 'date', name: 'Close Date' },
        ],
        id: 'renewals',
        name: 'Renewal Pipeline',
        primaryColumn: 'deal_id',
      },
    },
  ],
};

export const TABLEIO_COLUMN_FORMATS: StyledXlsxExportOptions['columnFormats'] =
  {
    accounts: {
      arr: 'currency',
      arr_per_seat: 'currency',
      renewal_date: 'date',
      seats: 'integer',
    },
    renewals: {
      amount: 'currency',
      close_date: 'date',
      probability: 'percent',
      weighted: 'currency',
    },
  };

export const Q4_RENEWALS_CSV = [
  'Account ID,Account,Segment,Owner,Seats,ARR,Renewal Date,Health,Auto-renew,CSM Notes',
  'ACC-1042,Ridgeline Logistics,Enterprise,maya.okafor@sableworks.io,260,"$93,600.00",2027-01-15,Healthy,true,+20 seats for the Reno warehouse',
  'ACC-1057,Harbor & Pine Clinics,Mid-Market,devin.lam@sableworks.io,104,"$31,200.00",2026-12-31,Healthy,true,Signed auto-renew after QBR',
  'ACC-1063,Kestrel Robotics,Enterprise,maya.okafor@sableworks.io,147,"$64,200.00",2027-02-28,,true,Price uplift agreed; health review pending',
  'ACC-1071,Lumen Credit Union,SMB,sofia.reyes@sableworks.io,54,"$12,960.00",2027-03-01,Healthy,true,',
  'ACC-1088,Copperline Studios,SMB,sofia.reyes@sableworks.io,36,"$9,720.00",2027-04-30,Healthy,true,New logo from the Q4 partner program',
  'ACC-1093,Fjord Health Partners,Mid-Market,devin.lam@sableworks.io,88,"$27,280.00",2027-05-15,Healthy,false,Procurement requires annual invoicing',
].join('\n');

export const AIRTABLE_DEALS_BASE = {
  tables: [
    {
      fields: [
        { id: 'fldDeal', name: 'Deal ID', type: 'singleLineText' },
        { id: 'fldAccount', name: 'Account', type: 'singleLineText' },
        { id: 'fldStage', name: 'Stage', type: 'singleSelect' },
        {
          id: 'fldAmount',
          name: 'Amount',
          options: { symbol: '$' },
          type: 'currency',
        },
        { id: 'fldProb', name: 'Probability', type: 'percent' },
        { id: 'fldClose', name: 'Close Date', type: 'date' },
        { id: 'fldForecast', name: 'Forecast Category', type: 'formula' },
      ],
      id: 'tblRenewals',
      name: 'Renewal Deals',
      records: [
        {
          fields: {
            Account: 'Ridgeline Logistics',
            Amount: 93_600,
            'Close Date': '2027-01-08',
            'Deal ID': 'RN-2027-118',
            'Forecast Category': 'Commit',
            Probability: 0.9,
            Stage: 'Closed won',
          },
          id: 'recRidgeline118',
        },
        {
          fields: {
            Account: 'Kestrel Robotics',
            Amount: 64_200,
            'Close Date': '2027-02-14',
            'Deal ID': 'RN-2027-131',
            'Forecast Category': 'Best case',
            Probability: 0.7,
            Stage: 'Negotiation',
          },
          id: 'recKestrel131',
        },
        {
          fields: {
            Account: 'Kestrel Robotics',
            Amount: 66_000,
            'Close Date': '2027-02-21',
            'Deal ID': 'RN-2027-131',
            'Forecast Category': 'Best case',
            Probability: 0.75,
            Stage: 'Negotiation',
          },
          id: 'recKestrel131b',
        },
        {
          fields: {
            Account: 'Copperline Studios',
            Amount: 9720,
            'Close Date': '2027-04-30',
            'Deal ID': 'RN-2027-142',
            'Forecast Category': 'Pipeline',
            Probability: 0.35,
            Stage: 'Discovery',
          },
          id: 'recCopperline142',
        },
      ],
    },
  ],
} as const;

const FINANCE_ADJUSTMENTS: RelationalWorkspaceInput = {
  tables: [
    {
      rows: [
        {
          cells: {
            account_id: 'ACC-1042',
            arr: decimal('95160'),
            seats: decimal('260'),
          },
          id: 'fin-1',
        },
        {
          cells: {
            account_id: 'ACC-1071',
            arr: decimal('14040'),
            seats: decimal('60'),
          },
          id: 'fin-2',
        },
        {
          cells: {
            account_id: 'ACC-1079',
            arr: decimal('39690'),
            seats: decimal('126'),
          },
          id: 'fin-3',
        },
      ],
      schema: {
        columns: [
          { id: 'account_id', kind: 'text', name: 'Account ID' },
          { id: 'seats', kind: 'number', name: 'Seats' },
          { id: 'arr', kind: 'number', name: 'ARR' },
          {
            formula: 'this.properties.arr / this.properties.seats',
            id: 'arr_per_seat',
            kind: 'formula',
            name: 'ARR per Seat',
          },
        ],
        id: 'finance',
        name: 'Finance Adjustments',
        primaryColumn: 'account_id',
      },
    },
  ],
};

export const TABLEIO_SOURCES: readonly TableIoSource[] = [
  {
    description: '6 rows from the CSM renewal sheet',
    fileName: 'q4-renewals.csv',
    format: 'csv',
    id: 'q4-renewals',
    label: 'Q4 Renewals CSV',
    load: () => parseCsvSource(Q4_RENEWALS_CSV, { tableName: 'Q4 Renewals' }),
    targetTableId: 'accounts',
  },
  {
    description: 'Renewal Deals table with a formula field',
    fileName: 'renewal-deals.json',
    format: 'airtable-json',
    id: 'airtable-deals',
    label: 'Airtable Deals Base',
    load: () => parseAirtableSource(AIRTABLE_DEALS_BASE),
    targetTableId: 'renewals',
  },
  {
    description: 'Finance ARR true-up with Excel formulas',
    fileName: 'finance-true-up.xlsx',
    format: 'xlsx',
    id: 'formula-workbook',
    label: 'Formula Workbook (.xlsx)',
    load: () => {
      const workbook = exportStyledXlsxWorkbook(FINANCE_ADJUSTMENTS, {
        columnFormats: {
          finance: { arr: 'currency', arr_per_seat: 'currency' },
        },
        formulaMode: 'compiled-formulas',
        includeTotalsRow: false,
      });
      if (!workbook.ok) return workbook;
      return parseXlsxSource(workbook.bytes);
    },
    targetTableId: 'accounts',
  },
];
