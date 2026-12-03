import type {
  PortalAccessRule,
  PortalDefinition,
} from '@/registry/components/editor/portal-engine';
import {
  type RelationalWorkspaceInput,
  decimal,
} from '@/registry/components/editor/records-engine';
import type { PortalPersona } from '@/registry/components/editor/records-portal';

export const PORTAL_WORKSPACE: RelationalWorkspaceInput = {
  tables: [
    {
      rows: [
        {
          cells: {
            amount: decimal('4200'),
            category: 'Services',
            internal_margin: decimal('18'),
            owner_email: 'alice@acme.com',
            project: ['proj-1'],
            status: 'Draft',
            title: 'SOC 2 penetration test',
            vendor_notes: 'Covers the public API and admin console.',
          },
          id: 'req-1',
        },
        {
          cells: {
            amount: decimal('9500'),
            category: 'Services',
            internal_margin: decimal('31'),
            owner_email: 'alice@acme.com',
            project: ['proj-2'],
            status: 'Submitted',
            title: 'Cloud migration, phase 2',
            vendor_notes: 'Cutover planned for the second week of March.',
          },
          id: 'req-2',
        },
        {
          cells: {
            amount: decimal('14400'),
            category: 'Hardware',
            internal_margin: decimal('12'),
            owner_email: 'alice@acme.com',
            project: ['proj-2'],
            status: 'Approved',
            title: 'Laptop refresh, 12 units',
            vendor_notes: 'Three-year warranty included.',
          },
          id: 'req-3',
        },
        {
          cells: {
            amount: decimal('7800'),
            category: 'Hardware',
            internal_margin: decimal('42'),
            owner_email: 'bob@globex.com',
            project: ['proj-2'],
            status: 'Draft',
            title: 'Edge routers for two sites',
            vendor_notes: 'Lead time is six weeks.',
          },
          id: 'req-4',
        },
        {
          cells: {
            amount: decimal('22000'),
            category: 'Software',
            internal_margin: decimal('27'),
            owner_email: 'bob@globex.com',
            project: ['proj-1'],
            status: 'Submitted',
            title: 'Data warehouse licenses',
            vendor_notes: 'Annual term, 40 seats.',
          },
          id: 'req-5',
        },
      ],
      schema: {
        columns: [
          { id: 'title', kind: 'text', name: 'Request' },
          { id: 'owner_email', kind: 'text', name: 'Vendor' },
          { id: 'category', kind: 'select', name: 'Category' },
          { id: 'status', kind: 'select', name: 'Status' },
          { id: 'amount', kind: 'number', name: 'Amount' },
          {
            formula: 'amount * 1.08',
            id: 'gross_with_tax',
            kind: 'formula',
            name: 'Incl. tax',
          },
          { id: 'vendor_notes', kind: 'text', name: 'Notes' },
          { id: 'internal_margin', kind: 'number', name: 'Margin %' },
          {
            formula: 'amount * (100 - internal_margin) / 100',
            id: 'secret_net_cost',
            kind: 'formula',
            name: 'Net cost',
          },
          {
            id: 'project',
            kind: 'relation',
            name: 'Project',
            targetTable: 'projects',
          },
        ],
        id: 'requests',
        name: 'Vendor Requests',
        primaryColumn: 'title',
      },
    },
    {
      rows: [
        {
          cells: { lead: 'Dana Ruiz', name: 'Security program' },
          id: 'proj-1',
        },
        {
          cells: { lead: 'Sam Okafor', name: 'Infrastructure refresh' },
          id: 'proj-2',
        },
      ],
      schema: {
        columns: [
          { id: 'name', kind: 'text', name: 'Project' },
          { id: 'lead', kind: 'text', name: 'Lead' },
        ],
        id: 'projects',
        name: 'Projects',
        primaryColumn: 'name',
      },
    },
  ],
};

const OPEN_FOR_VENDOR =
  '(rec.status == "Draft" || rec.status == "Changes requested")';

const ADMIN_SCHEMA_RULE: PortalAccessRule = {
  condition: 'user.role == "admin"',
  id: 'admin-schema',
  memo: 'Only workspace owners change columns, formulas, or rules.',
  permissions: { S: true },
  scope: 'structure',
};

const ADMIN_RULES: readonly PortalAccessRule[] = [
  ADMIN_SCHEMA_RULE,
  {
    condition: 'user.role == "admin"',
    id: 'admin-all',
    permissions: { C: true, D: true, R: true, U: true },
    scope: 'table',
  },
];

export const VENDOR_PORTAL: PortalDefinition = {
  actionOnlyColumns: ['status'],
  approvalActions: [
    {
      id: 'submit',
      label: 'Submit for approval',
      setCells: { status: 'Submitted' },
      variant: 'default',
      visibleWhen: OPEN_FOR_VENDOR,
    },
  ],
  createdByColumn: 'owner_email',
  description: 'Vendors see their own requests and edit them until submitted.',
  editableColumns: ['title', 'amount', 'vendor_notes'],
  id: 'vendor-portal',
  kind: 'record-portal',
  name: 'Vendor Portal',
  rowOwnerBypassRoles: ['admin', 'approver'],
  rowOwnerColumns: ['owner_email'],
  rowOwnerMatchKey: 'email',
  rules: [
    ...ADMIN_RULES,
    {
      condition: 'user.role == "approver"',
      id: 'approver-read',
      permissions: { R: true },
      scope: 'table',
    },
    {
      condition: 'user.role == "vendor"',
      id: 'vendor-read-create',
      permissions: { C: true, R: true },
      scope: 'table',
    },
    {
      condition: `user.role == "vendor" && ${OPEN_FOR_VENDOR} && newRec.status != "Approved"`,
      id: 'vendor-edit-open',
      permissions: { U: true },
      scope: 'table',
    },
    {
      columns: ['internal_margin'],
      condition: 'user.role == "admin"',
      id: 'margin-admin-only',
      permissions: { R: true },
      scope: 'columns',
    },
  ],
  schemaLocked: true,
  tableId: 'requests',
  visibleColumns: [
    'title',
    'category',
    'status',
    'amount',
    'gross_with_tax',
    'vendor_notes',
    'internal_margin',
    'secret_net_cost',
  ],
};

export const APPROVAL_DASHBOARD: PortalDefinition = {
  actionOnlyColumns: ['status'],
  approvalActions: [
    {
      id: 'approve',
      label: 'Approve',
      setCells: { status: 'Approved' },
      variant: 'default',
      visibleWhen: 'rec.status == "Submitted"',
    },
    {
      id: 'request-changes',
      label: 'Request changes',
      setCells: { status: 'Changes requested' },
      variant: 'outline',
      visibleWhen: 'rec.status == "Submitted"',
    },
  ],
  description: 'Approvers review submitted requests with margin in view.',
  editableColumns: [],
  id: 'approval-dashboard',
  kind: 'approval-dashboard',
  name: 'Approval Dashboard',
  rowOwnerBypassRoles: ['admin', 'approver'],
  rowOwnerColumns: ['owner_email'],
  rowOwnerMatchKey: 'email',
  rules: [
    ...ADMIN_RULES,
    {
      condition: 'user.role == "approver"',
      id: 'approver-read',
      permissions: { R: true },
      scope: 'table',
    },
    {
      condition: 'user.role == "approver" && rec.status == "Submitted"',
      id: 'approver-decide',
      permissions: { U: true },
      scope: 'table',
    },
    {
      columns: ['internal_margin'],
      condition: 'user.role == "admin" || user.role == "approver"',
      id: 'margin-reviewers',
      permissions: { R: true },
      scope: 'columns',
    },
  ],
  schemaLocked: true,
  tableId: 'requests',
  visibleColumns: [
    'title',
    'owner_email',
    'category',
    'amount',
    'gross_with_tax',
    'internal_margin',
    'secret_net_cost',
    'vendor_notes',
    'status',
  ],
};

export const VENDOR_INTAKE_FORM: PortalDefinition = {
  createdByColumn: 'owner_email',
  description: 'New purchase requests land as drafts owned by the submitter.',
  id: 'vendor-intake',
  intake: {
    fields: [
      {
        columnId: 'title',
        label: 'Request',
        placeholder: 'e.g. Annual support renewal',
        required: true,
      },
      {
        columnId: 'category',
        label: 'Category',
        options: ['Hardware', 'Software', 'Services'],
        required: true,
      },
      {
        columnId: 'amount',
        helperText: 'Justification is required from $5,000.',
        label: 'Amount (USD)',
        placeholder: '0',
        required: true,
      },
      {
        columnId: 'vendor_notes',
        helperText: 'Shown once the amount reaches $1,000.',
        label: 'Business justification',
        placeholder: 'Why now, and what happens without it?',
        requiredWhen: 'form.amount >= 5000',
        visibleWhen: 'form.amount >= 1000',
      },
      {
        columnId: 'status',
        defaultValue: 'Draft',
        label: 'Status',
        locked: true,
      },
    ],
    submitLabel: 'Submit request',
    successMessage: 'Request received. It now shows in your Vendor Portal.',
  },
  kind: 'intake-form',
  name: 'Vendor Intake Form',
  rowOwnerBypassRoles: ['admin'],
  rowOwnerColumns: ['owner_email'],
  rowOwnerMatchKey: 'email',
  rules: [
    ADMIN_SCHEMA_RULE,
    {
      condition: 'user.role == "admin" || user.role == "vendor"',
      id: 'submitters-create',
      permissions: { C: true },
      scope: 'table',
    },
  ],
  schemaLocked: true,
  tableId: 'requests',
  visibleColumns: ['title', 'category', 'amount', 'vendor_notes', 'status'],
};

export const PORTAL_PRESETS = [
  VENDOR_PORTAL,
  APPROVAL_DASHBOARD,
  VENDOR_INTAKE_FORM,
] as const;

export const PORTAL_PERSONAS: readonly PortalPersona[] = [
  {
    actor: {
      email: 'dana@procure.example',
      id: 'user-admin',
      isOwner: true,
      role: 'admin',
    },
    label: 'Admin (Owner)',
  },
  {
    actor: { email: 'alice@acme.com', id: 'user-alice', role: 'vendor' },
    label: 'Alice · Acme Vendor',
  },
  {
    actor: { email: 'bob@globex.com', id: 'user-bob', role: 'vendor' },
    label: 'Bob · Globex Vendor',
  },
  {
    actor: {
      email: 'claire@procure.example',
      id: 'user-claire',
      role: 'approver',
    },
    label: 'Claire · Approver',
  },
];
