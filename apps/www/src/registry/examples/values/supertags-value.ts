import type { DocumentJSON } from 'platejs';
import { type DocId, parseDocId } from 'platejs/labs/workspace';
import {
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  SUPERTAG_TAGS_RECORD_KEY,
  SUPERTAG_TAGS_RECORD_SET,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  type WorkspaceButtonDefinition,
  deriveSupertagGeneratedColumns,
} from 'platejs/labs/workspace/supertags';

export { createSqliteWasmDriver } from './workspace-query-value';

export const SUPERTAGS_DEMO_REGISTRY: SupertagSchemaRegistry = {
  schemas: {
    deal: {
      color: 'emerald',
      description: 'Enterprise revenue opportunity inheriting #entity fields.',
      extends: ['entity'],
      fields: [
        {
          indexed: true,
          key: 'amount',
          label: 'ARR',
          locked: true,
          required: true,
          sensitivity: 'restricted',
          type: 'number',
        },
        {
          defaultValue: 'proposal',
          indexed: true,
          key: 'stage',
          label: 'Stage',
          options: ['lead', 'proposal', 'negotiation', 'won'],
          type: 'select',
        },
      ],
      id: 'deal',
      label: 'Deal',
      requiredOnCollection: 'deals',
    },
    entity: {
      color: 'slate',
      description:
        'Base workspace object schema inherited by deals, projects, and meetings.',
      fields: [
        {
          indexed: true,
          key: 'owner',
          label: 'Owner',
          required: true,
          type: 'text',
        },
        {
          defaultValue: 'active',
          indexed: true,
          key: 'status',
          label: 'Status',
          options: ['active', 'paused', 'done'],
          type: 'select',
        },
      ],
      id: 'entity',
      label: 'Entity',
    },
    meeting: {
      color: 'amber',
      description: 'Customer or team sync inheriting #entity fields.',
      extends: ['entity'],
      fields: [
        {
          indexed: true,
          key: 'date',
          label: 'Date',
          required: true,
          type: 'date',
        },
        {
          indexed: true,
          key: 'recording',
          label: 'Recording',
          type: 'url',
        },
      ],
      id: 'meeting',
      label: 'Meeting',
    },
    project: {
      color: 'sky',
      description: 'Customer delivery initiative inheriting #entity fields.',
      extends: ['entity'],
      fields: [
        {
          indexed: true,
          key: 'budget',
          label: 'Budget',
          type: 'number',
        },
        {
          defaultValue: 'P1',
          indexed: true,
          key: 'priority',
          label: 'Priority',
          options: ['P0', 'P1', 'P2'],
          type: 'select',
        },
      ],
      id: 'project',
      label: 'Project',
    },
  },
  version: 1,
};

export const SUPERTAGS_DEMO_GENERATED_COLUMNS = deriveSupertagGeneratedColumns(
  SUPERTAGS_DEMO_REGISTRY
);

export const SUPERTAGS_DEMO_BASE_YAML = `name: Sales Pipeline
viewType: table
filterTag: deal
groupBy: stage
sort: amount desc
columns: [owner, stage, amount, budget, priority, status]`;

export const SUPERTAGS_DEMO_BUTTONS: readonly WorkspaceButtonDefinition[] = [
  {
    action: { field: 'stage', kind: 'setProperty', value: 'won' },
    disableIf: 'this.stage == "won"',
    id: 'btn-close-won',
    label: 'Mark Deal Won',
  },
  {
    action: { field: 'status', kind: 'setProperty', value: 'done' },
    disableIf: 'this.status == "done"',
    id: 'btn-mark-done',
    label: 'Mark Done',
  },
  {
    action: {
      kind: 'createDoc',
      properties: {
        budget: 45_000,
        owner: 'Maya Lin',
        priority: 'P1',
        status: 'active',
      },
      supertags: ['project'],
      title: 'Q1 Search Rollout',
    },
    id: 'btn-new-project',
    label: 'New #project',
  },
];

export interface SupertagsDemoDocSeed {
  readonly id: DocId;
  readonly summary: {
    readonly collection?: string;
    readonly title: string;
  };
  readonly value: DocumentJSON;
}

interface ChecklistSeed {
  readonly checked?: boolean;
  readonly text: string;
}

const buildDocValue = (params: {
  readonly body: string;
  readonly button?: WorkspaceButtonDefinition;
  readonly checklist?: readonly ChecklistSeed[];
  readonly checklistHeading?: string;
  readonly formula?: string;
  readonly formulaLabel?: string;
  readonly note?: string;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly supertags: readonly string[];
  readonly title: string;
}): DocumentJSON => ({
  children: [
    { children: [{ text: params.title }], level: 1, type: 'heading' },
    {
      children: [
        ...params.supertags.flatMap((tag) => [
          { children: [{ text: '' }], tag, type: 'supertag' },
          { text: ' ' },
        ]),
        ...(params.formula
          ? [
              { text: `${params.formulaLabel ?? 'Won ARR'}: ` },
              {
                children: [{ text: '' }],
                expression: params.formula,
                type: 'inlineFormula',
              },
            ]
          : []),
        ...(params.button
          ? [
              { text: ' ' },
              {
                action: params.button.action,
                buttonId: params.button.id,
                children: [{ text: '' }],
                ...(params.button.disableIf
                  ? { disableIf: params.button.disableIf }
                  : {}),
                label: params.button.label,
                type: 'actionButton',
              },
            ]
          : []),
      ],
      type: 'paragraph',
    },
    { children: [{ text: params.body }], type: 'paragraph' },
    ...(params.checklist && params.checklist.length > 0
      ? [
          {
            children: [{ text: params.checklistHeading ?? 'Next steps' }],
            level: 3,
            type: 'heading',
          },
          ...params.checklist.map((item) => ({
            checked: Boolean(item.checked),
            children: [{ text: item.text }],
            indent: 1,
            listType: 'task',
            type: 'paragraph',
          })),
        ]
      : []),
    ...(params.note
      ? [
          {
            children: [
              { children: [{ text: params.note }], type: 'paragraph' },
            ],
            type: 'blockquote',
          },
        ]
      : []),
  ],
  records: {
    [SUPERTAG_PROPS_RECORD_SET]: {
      [SUPERTAG_PROPS_RECORD_KEY]: { ...params.properties },
    },
    [SUPERTAG_TAGS_RECORD_SET]: {
      [SUPERTAG_TAGS_RECORD_KEY]: { tags: [...params.supertags] },
    },
  },
});

const mustDocId = (raw: string): DocId => {
  const parsed = parseDocId(raw);
  if (!parsed) throw new Error(`Invalid docId: ${raw}`);
  return parsed;
};

export const SUPERTAGS_DEMO_DOCS: readonly SupertagsDemoDocSeed[] = [
  {
    id: mustDocId('deal-acme'),
    summary: { collection: 'deals', title: 'Acme Corp Annual Renewal' },
    value: buildDocValue({
      body: 'Annual enterprise renewal expanding from 180 to 400 seats across North America and EU product teams. Legal redlines cleared Dec 18; final signature depends on SSO staging sign-off.',
      button: SUPERTAGS_DEMO_BUTTONS[0],
      checklist: [
        {
          checked: true,
          text: 'Confirm 400-seat annual pricing with Hannah Park (VP Engineering)',
        },
        {
          checked: true,
          text: 'Clear DPA & SOC 2 review during Dec 18 executive sync',
        },
        {
          checked: false,
          text: 'Complete SAML staging handoff with Maya Lin and Acme IT',
        },
        {
          checked: false,
          text: 'Countersign order form before Q4 close',
        },
      ],
      checklistHeading: 'Renewal checklist',
      formula: '=sum(#deal.amount where stage == "won")',
      formulaLabel: 'Won ARR',
      note: 'Stakeholders: Hannah Park (Buyer), Liam Ortiz (Security), Elena Vance (AE) · Dec 18 exec sync complete.',
      properties: {
        amount: 185_000,
        owner: 'Elena Vance',
        stage: 'proposal',
        status: 'active',
      },
      supertags: ['deal'],
      title: 'Acme Corp Annual Renewal',
    }),
  },
  {
    id: mustDocId('deal-helios'),
    summary: { collection: 'deals', title: 'Helios Labs Expansion' },
    value: buildDocValue({
      body: 'Closed-won expansion adding 250 clinical research seats, audit export workflows, and dedicated EU workspace isolation.',
      button: SUPERTAGS_DEMO_BUTTONS[0],
      checklist: [
        { checked: true, text: 'Signed 24-month expansion MSA and order form' },
        { checked: true, text: 'Provisioned production SSO and audit exports' },
        {
          checked: true,
          text: 'Completed customer handoff to Solutions Engineering',
        },
      ],
      checklistHeading: 'Closeout summary',
      formula: '=sum(#deal.amount where stage == "won")',
      formulaLabel: 'Won ARR',
      properties: {
        amount: 240_000,
        owner: 'Marcus Cole',
        stage: 'won',
        status: 'done',
      },
      supertags: ['deal'],
      title: 'Helios Labs Expansion',
    }),
  },
  {
    id: mustDocId('deal-northstar'),
    summary: { collection: 'deals', title: 'Northstar Health Platform' },
    value: buildDocValue({
      body: 'Annual platform agreement covering 310 care-operations writers with BAA execution and role-scoped document approvals.',
      button: SUPERTAGS_DEMO_BUTTONS[0],
      checklist: [
        { checked: true, text: 'Executed BAA and HIPAA security addendum' },
        { checked: true, text: 'Migrated 1,400 SOP templates into workspaces' },
      ],
      checklistHeading: 'Closeout summary',
      formula: '=sum(#deal.amount where stage == "won")',
      formulaLabel: 'Won ARR',
      properties: {
        amount: 180_000,
        owner: 'Priya Nair',
        stage: 'won',
        status: 'done',
      },
      supertags: ['deal'],
      title: 'Northstar Health Platform',
    }),
  },
  {
    id: mustDocId('deal-meridian'),
    summary: { collection: 'deals', title: 'Meridian Logistics Rollout' },
    value: buildDocValue({
      body: 'Procurement review underway for 220 regional ops leads. Redlines narrowed to SLA credits and annual seat true-up caps.',
      button: SUPERTAGS_DEMO_BUTTONS[0],
      checklist: [
        { checked: true, text: 'Delivered technical architecture review' },
        { checked: false, text: 'Resolve SLA credit cap with procurement' },
        { checked: false, text: 'Schedule CFO commercial sign-off' },
      ],
      checklistHeading: 'Procurement blockers',
      formula: '=sum(#deal.amount where stage == "won")',
      formulaLabel: 'Won ARR',
      properties: {
        amount: 145_000,
        owner: 'Elena Vance',
        stage: 'negotiation',
        status: 'active',
      },
      supertags: ['deal'],
      title: 'Meridian Logistics Rollout',
    }),
  },
  {
    id: mustDocId('deal-kestrel'),
    summary: { collection: 'deals', title: 'Kestrel Finance Pilot' },
    value: buildDocValue({
      body: '90-day risk-committee pilot for 120 analysts replacing shared Word drafts with structured deal memos and version sign-offs.',
      button: SUPERTAGS_DEMO_BUTTONS[0],
      checklist: [
        { checked: true, text: 'Scoped 30-day pilot success metrics' },
        { checked: false, text: 'Deliver pilot pricing proposal to VP Ops' },
      ],
      checklistHeading: 'Pilot milestones',
      formula: '=sum(#deal.amount where stage == "won")',
      formulaLabel: 'Won ARR',
      properties: {
        amount: 95_000,
        owner: 'Marcus Cole',
        stage: 'proposal',
        status: 'active',
      },
      supertags: ['deal'],
      title: 'Kestrel Finance Pilot',
    }),
  },
  {
    id: mustDocId('deal-cobalt'),
    summary: { collection: 'deals', title: 'Cobalt Robotics Team Plan' },
    value: buildDocValue({
      body: 'Inbound engineering documentation team evaluating structured spec templates for firmware and manufacturing teams in Q1.',
      button: SUPERTAGS_DEMO_BUTTONS[0],
      checklist: [
        { checked: true, text: 'Completed initial discovery call' },
        {
          checked: false,
          text: 'Confirm Q1 budget owner and target seat count',
        },
      ],
      checklistHeading: 'Discovery tasks',
      formula: '=sum(#deal.amount where stage == "won")',
      formulaLabel: 'Won ARR',
      properties: {
        amount: 65_000,
        owner: 'Priya Nair',
        stage: 'lead',
        status: 'paused',
      },
      supertags: ['deal'],
      title: 'Cobalt Robotics Team Plan',
    }),
  },
  {
    id: mustDocId('project-acme-sso'),
    summary: { title: 'Acme SSO & Audit Rollout' },
    value: buildDocValue({
      body: 'Customer delivery track enabling Okta SAML, SCIM group sync, and immutable export logs ahead of Acme Corp 400-seat renewal cutover.',
      button: SUPERTAGS_DEMO_BUTTONS[1],
      checklist: [
        { checked: true, text: 'Provisioned Okta SAML staging tenant' },
        { checked: false, text: 'Verify SCIM deprovisioning with Acme IT' },
        { checked: false, text: 'Sign off production cutover runbook' },
      ],
      checklistHeading: 'Delivery milestones',
      formula: '=sum(#project.budget)',
      formulaLabel: 'Project budget',
      properties: {
        budget: 95_000,
        owner: 'Maya Lin',
        priority: 'P0',
        status: 'active',
      },
      supertags: ['project'],
      title: 'Acme SSO & Audit Rollout',
    }),
  },
  {
    id: mustDocId('project-eu-residency'),
    summary: { title: 'EU Data Residency Migration' },
    value: buildDocValue({
      body: 'Frankfurt storage cluster cutover for European enterprise workspaces, paused pending customer maintenance window approval.',
      button: SUPERTAGS_DEMO_BUTTONS[1],
      checklist: [
        {
          checked: true,
          text: 'Validated zero-downtime replication in staging',
        },
        {
          checked: false,
          text: 'Lock January maintenance window with EU accounts',
        },
      ],
      checklistHeading: 'Migration checklist',
      formula: '=sum(#project.budget)',
      formulaLabel: 'Project budget',
      properties: {
        budget: 60_000,
        owner: 'Devon Brooks',
        priority: 'P1',
        status: 'paused',
      },
      supertags: ['project'],
      title: 'EU Data Residency Migration',
    }),
  },
  {
    id: mustDocId('meeting-acme-exec'),
    summary: { title: 'Acme Executive Renewal Sync' },
    value: buildDocValue({
      body: 'Aligned with Hannah Park and Liam Ortiz on multi-year seat pricing, DPA terms, and SSO staging milestones required before signature.',
      button: SUPERTAGS_DEMO_BUTTONS[1],
      checklist: [
        { checked: true, text: 'Shared final redline summary with legal' },
        {
          checked: true,
          text: 'Confirmed Maya Lin as technical lead for SSO cutover',
        },
      ],
      checklistHeading: 'Decisions & follow-ups',
      formula: '=count(#deal)',
      formulaLabel: 'Active deals',
      properties: {
        date: '2026-12-18',
        owner: 'Elena Vance',
        recording: 'https://meet.example.com/acme-renewal',
        status: 'done',
      },
      supertags: ['meeting'],
      title: 'Acme Executive Renewal Sync',
    }),
  },
];
