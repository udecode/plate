import type { NodeJSON } from 'platejs';

import type { ProcedureRules } from '@/registry/components/editor/procedure-runner';

export const PROCEDURE_STOP_STEP_ID = 'step-verify-errors';

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const task = (id: string, text: string) => ({
  ...paragraph(text),
  checked: false,
  id,
  indent: 1,
  listId: 'rollback-steps',
  listType: 'task',
});

const oncallField = (fieldId: string, label: string, props: object) => ({
  children: [{ text: '' }],
  fieldId,
  label,
  name: fieldId,
  required: true,
  role: 'oncall',
  type: 'field',
  ...props,
});

export const procedureValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Checkout API · Production Rollback' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'Runbook v4 · ' },
      { code: true, text: 'checkout-api' },
      { text: ' (us-east-1) · Release ' },
      { code: true, text: 'v2.18.4 → v2.18.3' },
      { text: ' · On-call Maya Lin' },
    ],
    type: 'paragraph',
  },
  task(
    PROCEDURE_STOP_STEP_ID,
    'Confirm checkout 5xx rate exceeds 2% across us-east-1'
  ),
  task('step-capture-snapshot', 'Snapshot canary p99 latency and error logs'),
  task(
    'step-drain-webhooks',
    'Drain in-flight payment webhooks before traffic cutover'
  ),
  {
    children: [
      { text: 'Record ' },
      oncallField('severity', 'Severity', {
        kind: 'choice',
        options: [
          { label: 'SEV-1 (Checkout down)', value: 'sev1' },
          { label: 'SEV-2 (Degraded)', value: 'sev2' },
        ],
      }),
      { text: ' and ' },
      oncallField('incident-ticket', 'Incident ID', {
        condition: { ref: 'severity', test: 'equals', value: 'sev1' },
        kind: 'text',
      }),
      { text: ' before rollback.' },
    ],
    type: 'paragraph',
  },
  {
    actions: [
      {
        confirm: 'Roll back checkout-api in us-east-1 to v2.18.3?',
        id: 'trigger-rollback',
        kind: 'webhook',
        label: 'Trigger rollback',
        payload: {
          service: 'checkout-api',
          target: 'prod-us-east-1',
          version: 'v2.18.3',
        },
      },
      { id: 'post-status', kind: 'notify', label: 'Notify #incidents' },
    ],
    children: [
      paragraph(
        'Cutover rolls prod-us-east-1 back from v2.18.4 to v2.18.3 once all checklist steps and required fields are complete.'
      ),
    ],
    id: 'callout-rollback',
    type: 'callout',
    variant: 'warning',
  },
  {
    children: [
      {
        children: [
          { text: 'SEV-1 Escalation · Status page & incident commander' },
        ],
        type: 'summary',
      },
      {
        actions: [
          {
            id: 'page-commander',
            kind: 'notify',
            label: 'Page incident commander',
          },
        ],
        children: [
          paragraph(
            'Publish an investigating notice and page the secondary commander for active checkout outages.'
          ),
        ],
        id: 'callout-escalation',
        type: 'callout',
        variant: 'important',
      },
    ],
    id: 'branch-sev1',
    type: 'details',
  },
];

export const procedureRules: ProcedureRules = {
  actionGates: [
    {
      actionId: 'trigger-rollback',
      calloutId: 'callout-rollback',
      requireConfirm: true,
      requiredFieldIds: ['severity', 'incident-ticket'],
      requiredRoles: ['oncall'],
      requiredStepIds: [
        PROCEDURE_STOP_STEP_ID,
        'step-capture-snapshot',
        'step-drain-webhooks',
      ],
    },
  ],
  branchRules: [
    { detailsId: 'branch-sev1', equals: 'sev1', fieldId: 'severity' },
  ],
  stopStepIds: [PROCEDURE_STOP_STEP_ID],
};
