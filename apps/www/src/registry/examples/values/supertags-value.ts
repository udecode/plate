import type { EditorDocumentValue } from 'platejs';
import { type DocId, parseDocId } from 'platejs/workspace';

import {
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  SUPERTAG_TAGS_RECORD_KEY,
  SUPERTAG_TAGS_RECORD_SET,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  type WorkspaceButtonDefinition,
  deriveSupertagGeneratedColumns,
} from '@/registry/lib/supertags-engine';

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
          label: 'ARR ($)',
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
          options: ['discovery', 'proposal', 'won'],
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
        'Base workspace object schema inherited by projects, meetings, and deals.',
      fields: [
        {
          defaultValue: 'active',
          indexed: true,
          key: 'status',
          label: 'Status',
          options: ['active', 'paused', 'done'],
          type: 'select',
        },
        {
          indexed: true,
          key: 'owner',
          label: 'Owner',
          required: true,
          type: 'text',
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
      description: 'Engineering initiative inheriting #entity fields.',
      extends: ['entity'],
      fields: [
        {
          indexed: true,
          key: 'budget',
          label: 'Budget ($)',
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

export const SUPERTAGS_DEMO_BASE_YAML = `name: Workspace Objects
viewType: table
filterTag: entity
sort: amount desc
columns: [owner, status, stage, amount, budget, priority]`;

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
  readonly value: EditorDocumentValue;
}

const buildDocValue = (params: {
  readonly body: string;
  readonly button?: WorkspaceButtonDefinition;
  readonly formula?: string;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly supertags: readonly string[];
  readonly title: string;
}): EditorDocumentValue => ({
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
              { text: 'Live rollup: ' },
              {
                children: [{ text: '' }],
                expression: params.formula,
                type: 'inlineFormula',
              },
            ]
          : []),
        ...(params.button
          ? [
              { text: '  ' },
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
      body: 'Multi-region enterprise renewal covering 400 editors with self-hosted D1 sync and Business security proofs.',
      button: SUPERTAGS_DEMO_BUTTONS[0],
      formula: '=sum(#deal.amount where stage == "won")',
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
      body: 'Closed-won expansion adding compliance PDF rendering and multi-doc workspace queries.',
      button: SUPERTAGS_DEMO_BUTTONS[0],
      formula: '=count(#entity where status == "active")',
      properties: {
        amount: 240_000,
        owner: 'Marcus Cole',
        stage: 'won',
        status: 'active',
      },
      supertags: ['deal'],
      title: 'Helios Labs Expansion',
    }),
  },
  {
    id: mustDocId('project-query-v2'),
    summary: { title: 'SQLite JSON1 Query Engine' },
    value: buildDocValue({
      body: 'Indexing supertag properties as SQLite generated columns for sub-millisecond .base Table and Board views.',
      button: SUPERTAGS_DEMO_BUTTONS[1],
      formula: '=sum(#project.budget)',
      properties: {
        budget: 95_000,
        owner: 'Maya Lin',
        priority: 'P0',
        status: 'active',
      },
      supertags: ['project'],
      title: 'SQLite JSON1 Query Engine',
    }),
  },
  {
    id: mustDocId('meeting-q4-review'),
    summary: { title: 'Q4 Pipeline & Schema Review' },
    value: buildDocValue({
      body: 'Aligned on monotonic C3 MRO inheritance so #deal locks #amount across every workspace view and sync peer.',
      button: SUPERTAGS_DEMO_BUTTONS[1],
      formula: '=count(#deal)',
      properties: {
        date: '2026-12-04',
        owner: 'Elena Vance',
        recording: 'https://meet.example.com/q4-schema-review',
        status: 'active',
      },
      supertags: ['meeting'],
      title: 'Q4 Pipeline & Schema Review',
    }),
  },
];
