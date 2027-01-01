import type { NodeJSON } from 'platejs';
import type {
  RowAutomationActor,
  RowAutomationRow,
  RowAutomationRule,
  RowButtonDefinition,
} from 'platejs/labs/database/automations';

import {
  type RowAutomationColumnDef,
  formatRowCellValue,
} from '@/registry/components/editor/row-automations-shell';

export type RowAutomationsPerson = RowAutomationActor &
  Readonly<{ printedName: string; role: string }>;

export type RowAutomationsSectorPreset = Readonly<{
  buttons: readonly RowButtonDefinition[];
  columns: readonly RowAutomationColumnDef[];
  id: 'onboarding' | 'procurement';
  initialActor: string;
  label: string;
  rows: readonly RowAutomationRow[];
  rules: readonly RowAutomationRule[];
  tableId: string;
  tableTitle: string;
  value: readonly NodeJSON[];
}>;

export const ROW_AUTOMATIONS_PEOPLE: readonly RowAutomationsPerson[] = [
  {
    actorId: 'maya',
    printedName: 'Maya Chen',
    role: 'Requester',
    roles: ['requester'],
  },
  {
    actorId: 'david',
    printedName: 'David Park',
    role: 'Finance Approver',
    roles: ['finance-approver'],
  },
  {
    actorId: 'elena',
    printedName: 'Elena Ortiz',
    role: 'VP Compliance',
    roles: ['compliance', 'finance-approver'],
  },
  {
    actorId: 'intake-copilot',
    isAgent: true,
    printedName: 'Intake Copilot',
    role: 'Agent',
    roles: ['requester'],
  },
];

const cell = (text: string, header?: boolean) => ({
  children: [{ children: [{ text }], type: 'paragraph' }],
  ...(header ? { header: true } : {}),
  type: 'tableCell',
});

const documentFor = (
  tableId: string,
  title: string,
  intro: string,
  columns: readonly RowAutomationColumnDef[],
  rows: readonly RowAutomationRow[]
): readonly NodeJSON[] => [
  { children: [{ text: title }], level: 2, type: 'heading' },
  { children: [{ text: intro }], type: 'paragraph' },
  {
    children: [
      {
        children: columns.map((column) => cell(column.label, true)),
        type: 'tableRow',
      },
      ...rows.map((row) => ({
        children: columns.map((column) =>
          cell(formatRowCellValue(column.kind, row.values[column.key]))
        ),
        id: row.id,
        ...(row.locked ? { locked: true } : {}),
        type: 'tableRow',
      })),
    ],
    density: 'compact',
    id: tableId,
    type: 'table',
  },
];

const PO_COLUMNS: readonly RowAutomationColumnDef[] = [
  { key: 'item', label: 'Purchase order', kind: 'text' },
  { key: 'amount', label: 'Amount', kind: 'currency' },
  { key: 'status', label: 'Status', kind: 'status' },
  { key: 'owner', label: 'Owner', kind: 'text' },
  { key: 'tags', label: 'Tags', kind: 'tags' },
  { key: 'notes', label: 'Notes', kind: 'text' },
];

const PO_ROWS: readonly RowAutomationRow[] = [
  {
    createdBy: 'maya',
    id: 'row-po-101',
    revision: 3,
    values: {
      amount: 48_200,
      item: 'Figma Enterprise renewal (120 seats)',
      notes: 'Renewal lands Dec 15; seat count matches Q4 headcount plan.',
      owner: 'Maya Chen',
      status: 'Draft',
      tags: ['software'],
    },
  },
  {
    createdBy: 'maya',
    id: 'row-po-102',
    lastEditedBy: 'maya',
    revision: 5,
    values: {
      amount: 126_500,
      item: 'Datacenter racks, Frankfurt expansion',
      notes: 'Over the $100k threshold; CFO sign-off before Friday freeze.',
      owner: 'Maya Chen',
      status: 'Pending Review',
      tags: ['hardware', 'finance-queue'],
    },
  },
  {
    createdBy: 'maya',
    id: 'row-po-103',
    lockApprovedAt: '2026-11-28T16:04:00.000Z',
    lockApprovedBy: 'david',
    locked: true,
    lockedReason: 'Approved and locked',
    revision: 7,
    values: {
      amount: 18_750,
      item: 'SOC 2 Type II audit, Ashby & Co.',
      notes: 'Fieldwork starts Jan 6. PO issued to vendor portal.',
      owner: 'Maya Chen',
      status: 'Approved',
      tags: ['compliance'],
    },
  },
];

const VO_COLUMNS: readonly RowAutomationColumnDef[] = [
  { key: 'vendor', label: 'Vendor', kind: 'text' },
  { key: 'contact', label: 'Vendor contact', kind: 'email' },
  { key: 'spend', label: 'Annual spend', kind: 'currency' },
  { key: 'status', label: 'Status', kind: 'status' },
  { key: 'docs', label: 'Documents', kind: 'tags' },
  { key: 'notes', label: 'Notes', kind: 'text' },
];

const VO_ROWS: readonly RowAutomationRow[] = [
  {
    createdBy: 'maya',
    id: 'row-vo-201',
    revision: 2,
    values: {
      contact: 'priya@lumenlogistics.io',
      docs: [],
      notes: 'Freight partner for EU lanes. Needs W-9 and SOC 2 before PO.',
      spend: 310_000,
      status: 'Intake',
      vendor: 'Lumen Logistics',
    },
  },
  {
    createdBy: 'intake-copilot',
    id: 'row-vo-202',
    lastEditedBy: 'maya',
    revision: 4,
    values: {
      contact: 'ops@harborsecure.com',
      docs: ['W-9', 'SOC 2 Type II'],
      notes: 'Pen-test summary attached; data stays in us-east-1.',
      spend: 84_000,
      status: 'Pending Review',
      vendor: 'Harbor Secure',
    },
  },
  {
    createdBy: 'maya',
    id: 'row-vo-203',
    revision: 1,
    values: {
      contact: 'finance@quillprint.co',
      docs: ['W-9'],
      notes: 'Print vendor for field kits. Insurance certificate missing.',
      spend: 22_400,
      status: 'Docs Requested',
      vendor: 'Quill Print Co.',
    },
  },
];

const notifyFinanceQueue: RowAutomationRule = {
  actions: [
    { kind: 'setFields', patch: { tags: ['finance-queue', 'notified'] } },
    {
      eventType: 'po.pending_review',
      includeFields: ['item', 'amount', 'owner'],
      kind: 'webhook',
      url: 'https://hooks.northwind.co/finance-queue',
    },
  ],
  enabled: true,
  id: 'pending-review-notify',
  name: 'Pending Review → notify finance queue',
  trigger: { field: 'status', kind: 'statusChange', to: ['Pending Review'] },
};

export const ROW_AUTOMATIONS_SECTOR_PRESETS: readonly RowAutomationsSectorPreset[] =
  [
    {
      buttons: [
        {
          actions: [{ kind: 'setFields', patch: { status: 'Pending Review' } }],
          allowedRoles: ['requester'],
          disableIf: { field: 'status', op: 'neq', value: 'Draft' },
          id: 'submit-review',
          label: 'Submit for Review',
          variant: 'outline',
        },
        {
          actions: [
            {
              kind: 'approveAndLock',
              patch: { status: 'Approved' },
              reason: 'Approved and locked',
            },
          ],
          allowedRoles: ['finance-approver'],
          confirmMessage: 'Approve this PO and lock the row for everyone?',
          disableIf: { field: 'status', op: 'neq', value: 'Pending Review' },
          id: 'approve-lock',
          label: 'Approve & Lock',
          requiresDistinctApprover: true,
        },
        {
          actions: [
            {
              allowDecision: true,
              editableFields: ['notes'],
              kind: 'requestUpdate',
              message: 'Confirm the budget line and approve or decline.',
              recipientEmail: 'cfo@northwind.co',
              visibleFields: ['item', 'amount'],
            },
          ],
          disableIf: { field: 'status', op: 'neq', value: 'Pending Review' },
          id: 'request-cfo',
          label: 'Request CFO Update',
          variant: 'secondary',
        },
      ],
      columns: PO_COLUMNS,
      id: 'procurement',
      initialActor: 'david',
      label: 'Procurement',
      rows: PO_ROWS,
      rules: [
        notifyFinanceQueue,
        {
          actions: [
            {
              kind: 'setFields',
              patch: { tags: ['finance-queue', 'reminder-sent'] },
            },
          ],
          enabled: true,
          id: 'weekday-review-reminder',
          name: 'Weekday 09:00 UTC reminder for open reviews',
          trigger: {
            cron: '0 9 * * 1-5',
            filter: { field: 'status', op: 'eq', value: 'Pending Review' },
            kind: 'schedule',
          },
        },
      ],
      tableId: 'q4-purchase-orders',
      tableTitle: 'Q4 Vendor Purchase Orders',
      value: documentFor(
        'q4-purchase-orders',
        'Q4 Vendor Purchase Orders',
        'Every PO over $10k needs a finance approver who did not raise it. Approved rows lock until a second approver unlocks them.',
        PO_COLUMNS,
        PO_ROWS
      ),
    },
    {
      buttons: [
        {
          actions: [
            { kind: 'setFields', patch: { status: 'Docs Requested' } },
            {
              editableFields: ['docs', 'notes'],
              kind: 'requestUpdate',
              message:
                'Upload your W-9, SOC 2 report and insurance certificate.',
              recipientField: 'contact',
              visibleFields: ['vendor'],
            },
          ],
          disableIf: {
            field: 'status',
            op: 'in',
            value: ['Approved', 'Escalated'],
          },
          allowedRoles: ['requester'],
          id: 'request-docs',
          label: 'Request Update',
          variant: 'outline',
        },
        {
          actions: [
            {
              kind: 'approveAndLock',
              patch: { status: 'Approved' },
              reason: 'Vendor cleared by compliance',
            },
          ],
          allowedRoles: ['compliance'],
          confirmMessage: 'Clear this vendor and lock the row?',
          disableIf: { field: 'status', op: 'neq', value: 'Pending Review' },
          id: 'approve-lock',
          label: 'Approve & Lock',
          requiresDistinctApprover: true,
        },
        {
          actions: [{ kind: 'setFields', patch: { status: 'Escalated' } }],
          allowedRoles: ['finance-approver'],
          confirmMessage: 'Escalate this vendor to the risk committee?',
          disableIf: {
            field: 'status',
            op: 'in',
            value: ['Approved', 'Escalated'],
          },
          id: 'escalate',
          label: 'Escalate',
          variant: 'destructive',
        },
      ],
      columns: VO_COLUMNS,
      id: 'onboarding',
      initialActor: 'elena',
      label: 'Vendor onboarding',
      rows: VO_ROWS,
      rules: [
        {
          actions: [{ kind: 'setFields', patch: { status: 'Pending Review' } }],
          enabled: true,
          id: 'docs-received-review',
          name: 'Documents received → Pending Review',
          trigger: { fields: ['docs'], kind: 'fieldChange' },
          when: { field: 'status', op: 'eq', value: 'Docs Requested' },
        },
        {
          actions: [
            {
              eventType: 'vendor.pending_review',
              includeFields: ['vendor', 'spend'],
              kind: 'webhook',
              url: 'https://hooks.northwind.co/vendor-risk',
            },
          ],
          enabled: true,
          id: 'pending-review-notify',
          name: 'Pending Review → notify compliance',
          trigger: {
            field: 'status',
            kind: 'statusChange',
            to: ['Pending Review'],
          },
        },
        {
          actions: [
            {
              editableFields: ['docs', 'notes'],
              kind: 'requestUpdate',
              message:
                'Reminder: your onboarding documents are still outstanding.',
              recipientField: 'contact',
              visibleFields: ['vendor'],
            },
          ],
          enabled: true,
          id: 'weekday-docs-chase',
          name: 'Weekday 09:00 UTC chase for missing documents',
          trigger: {
            cron: '0 9 * * 1-5',
            filter: { field: 'status', op: 'eq', value: 'Docs Requested' },
            kind: 'schedule',
          },
        },
      ],
      tableId: 'enterprise-vendor-onboarding',
      tableTitle: 'Enterprise Vendor Onboarding',
      value: documentFor(
        'enterprise-vendor-onboarding',
        'Enterprise Vendor Onboarding',
        'Vendors fill in their own documents through a scoped update link. Compliance clears each vendor; the copilot can draft but never approve.',
        VO_COLUMNS,
        VO_ROWS
      ),
    },
  ];
