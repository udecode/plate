'use client';

import {
  PencilLineIcon,
  PlayIcon,
  RotateCcwIcon,
  SparklesIcon,
} from 'lucide-react';
import type { Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { DetailsKit } from '@/registry/components/editor/details';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FieldKit } from '@/registry/components/editor/field';
import { ListKit } from '@/registry/components/editor/list';
import {
  computeProcedureRevisionHash,
  createProcedureRun,
  extractProcedureOutline,
  type ProcedureRules,
  type ProcedureRunState,
  ProcedureRunView,
  recordProcedureAction,
  toggleProcedureStep,
} from '@/registry/components/editor/procedure-runner';
import { SlashKit } from '@/registry/components/editor/slash';

const INITIAL_TEMPLATE: Value = [
  {
    children: [{ text: 'Production Rollback Runbook' }],
    id: 'proc-h1',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Follow each step in order to verify an outage and roll back production traffic to the previous healthy build.',
      },
    ],
    id: 'proc-intro',
    type: 'paragraph',
  },
  {
    checked: false,
    children: [{ text: 'Verify error rate exceeds 2% across primary region' }],
    id: 'step-verify-errors',
    indent: 1,
    listId: 'proc-steps',
    listType: 'task',
    type: 'paragraph',
  },
  {
    checked: false,
    children: [{ text: 'Capture pre-rollback metrics snapshot' }],
    id: 'step-capture-snapshot',
    indent: 1,
    listId: 'proc-steps',
    listType: 'task',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Incident severity: ' },
      {
        children: [{ text: '' }],
        fieldId: 'severity',
        kind: 'choice',
        label: 'Severity',
        name: 'severity',
        options: [
          { label: 'SEV-1 (Outage)', value: 'sev1' },
          { label: 'SEV-2 (Degraded)', value: 'sev2' },
        ],
        required: true,
        role: 'oncall',
        type: 'field',
      },
      { text: '  Ticket ID: ' },
      {
        children: [{ text: '' }],
        condition: { ref: 'severity', test: 'equals', value: 'sev1' },
        fieldId: 'incident-ticket',
        kind: 'text',
        label: 'Incident ticket',
        name: 'incident_ticket',
        required: true,
        role: 'oncall',
        type: 'field',
      },
      { text: '' },
    ],
    id: 'proc-diagnostics',
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [{ text: 'SEV-1 Branch: Immediate Production Rollback' }],
        id: 'branch-sev1-summary',
        type: 'summary',
      },
      {
        actions: [
          {
            confirm:
              'Roll back production traffic to the previous green build?',
            id: 'trigger-rollback',
            kind: 'webhook',
            label: 'Trigger rollback',
            payload: { target: 'prod-primary' },
          },
          {
            id: 'post-status',
            kind: 'notify',
            label: 'Post status update',
          },
        ],
        children: [
          {
            children: [
              {
                text: 'Rollback unlocks once the Stop Step is complete and Severity is recorded.',
              },
            ],
            id: 'co-rollback-body',
            type: 'paragraph',
          },
        ],
        id: 'callout-rollback',
        type: 'callout',
        variant: 'warning',
      },
    ],
    id: 'branch-sev1',
    type: 'details',
  },
];

const DEMO_RULES: ProcedureRules = {
  actionGates: [
    {
      actionId: 'trigger-rollback',
      calloutId: 'callout-rollback',
      requireConfirm: true,
      requiredFieldIds: ['severity'],
      requiredRoles: ['oncall'],
      requiredStepIds: ['step-verify-errors'],
    },
  ],
  branchRules: [
    {
      detailsId: 'branch-sev1',
      equals: 'sev1',
      fieldId: 'severity',
    },
  ],
  stopStepIds: ['step-verify-errors'],
};

export default function ProcedureDemo() {
  const [mode, setMode] = React.useState<'run' | 'template'>('run');
  const [frozenTemplate, setFrozenTemplate] =
    React.useState<Value>(INITIAL_TEMPLATE);
  const [runCounter, setRunCounter] = React.useState(1);
  const [run, setRun] = React.useState<ProcedureRunState>(() =>
    createProcedureRun({
      actor: 'alice',
      revisionHash: '',
      runId: 'run-1',
    })
  );

  const templateEditor = useCreateEditor({
    initialValue: INITIAL_TEMPLATE,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...ListKit,
      ...DetailsKit,
      ...CalloutKit,
      ...FieldKit,
      ...SlashKit,
    ],
  });

  React.useEffect(() => {
    let active = true;

    void computeProcedureRevisionHash(frozenTemplate, DEMO_RULES).then(
      (revisionHash) => {
        if (!active) return;
        setRun((current) =>
          current.revisionHash === revisionHash
            ? current
            : {
                ...current,
                revisionHash,
              }
        );
      }
    );

    return () => {
      active = false;
    };
  }, [frozenTemplate]);

  const startFreshRun = async () => {
    const snapshot = structuredClone(templateEditor.read.children()) as Value;
    const revisionHash = await computeProcedureRevisionHash(
      snapshot,
      DEMO_RULES
    );
    const nextNum = runCounter + 1;

    setRunCounter(nextNum);
    setFrozenTemplate(snapshot);
    setRun(
      createProcedureRun({
        actor: 'alice',
        revisionHash,
        runId: `run-${nextNum}`,
      })
    );
    setMode('run');
  };

  const simulateAgentStep = () => {
    const outline = extractProcedureOutline(frozenTemplate);
    if (!run.steps['step-verify-errors']?.checked) {
      setRun((current) =>
        recordProcedureAction(current, {
          actionId: 'capture-metrics',
          actor: 'agent:ops-bot',
          calloutId: 'callout-rollback',
          message: 'Blocked by Stop Step: Verify error rate first.',
          status: 'denied',
        })
      );
      return;
    }

    setRun((current) =>
      toggleProcedureStep(current, outline, DEMO_RULES, {
        actor: 'agent:ops-bot',
        checked: true,
        stepId: 'step-capture-snapshot',
      })
    );
  };

  const modeTabs = (
    <div
      aria-label="Procedure mode"
      className="flex items-center gap-1"
      role="tablist"
    >
      <Button
        aria-selected={mode === 'template'}
        className="h-7 px-2.5 text-xs"
        role="tab"
        size="sm"
        type="button"
        variant={mode === 'template' ? 'secondary' : 'ghost'}
        onClick={() => setMode('template')}
      >
        <PencilLineIcon className="size-3.5" />
        Edit
      </Button>
      <Button
        aria-selected={mode === 'run'}
        className="h-7 px-2.5 text-xs"
        role="tab"
        size="sm"
        type="button"
        variant={mode === 'run' ? 'secondary' : 'ghost'}
        onClick={() => setMode('run')}
      >
        <PlayIcon className="size-3.5" />
        Run
      </Button>
    </div>
  );

  const newRunButton = (
    <Button
      className="h-7 px-2.5 text-xs"
      size="sm"
      type="button"
      variant="outline"
      onClick={() => {
        void startFreshRun();
      }}
    >
      <RotateCcwIcon className="size-3.5" />
      New run
    </Button>
  );

  return (
    <div className="mx-auto max-w-6xl p-4" data-slot="procedure-demo">
      {mode === 'template' ? (
        <div className="overflow-hidden rounded-lg border bg-background">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-2.5 py-1.5 text-xs">
            {modeTabs}
            <div className="ms-auto flex items-center gap-1.5">
              {newRunButton}
            </div>
          </div>
          <EditorRoot editor={templateEditor}>
            <EditorFrame className="min-h-[420px]">
              <EditorContainer>
                <Editor variant="demo" />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
        </div>
      ) : (
        <ProcedureRunView
          actor="alice"
          actorRole="oncall"
          headerActions={
            <>
              <Button
                className="h-7 px-2.5 text-xs"
                size="sm"
                type="button"
                variant="secondary"
                onClick={simulateAgentStep}
              >
                <SparklesIcon className="size-3.5" />
                Run agent step
              </Button>
              {newRunButton}
            </>
          }
          headerStart={modeTabs}
          rules={DEMO_RULES}
          run={run}
          template={frozenTemplate}
          onAction={({ action }) => ({
            message: `Dispatched "${action.label}"`,
            ok: true,
          })}
          onRunChange={setRun}
        />
      )}
    </div>
  );
}
