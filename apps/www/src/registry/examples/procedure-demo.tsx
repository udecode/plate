'use client';

import {
  CheckIcon,
  PencilLineIcon,
  PlayIcon,
  RotateCcwIcon,
} from 'lucide-react';
import type { Value } from 'platejs';
import { childrenGet } from 'platejs';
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
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  canonicalProcedureJson,
  computeProcedureRevisionHash,
  createProcedureRun,
  extractProcedureOutline,
  type ProcedureOutline,
  type ProcedureRunState,
  ProcedureRunView,
  recordProcedureAction,
  toggleProcedureStep,
} from '@/registry/components/editor/procedure-runner';
import { SlashKit } from '@/registry/components/editor/slash';

import {
  PROCEDURE_STOP_STEP_ID,
  procedureRules,
  procedureValue,
} from './values/procedure-value';

const AGENT_STEP_IDS = ['step-capture-snapshot', 'step-drain-webhooks'];

const pendingStepIds = (
  outline: ProcedureOutline,
  run: ProcedureRunState,
  stepIds: readonly string[]
) =>
  stepIds.filter(
    (stepId) =>
      outline.steps.some((step) => step.stepId === stepId) &&
      !run.steps[stepId]?.checked
  );

export default function ProcedureDemo() {
  const [mode, setMode] = React.useState<'run' | 'template'>('run');
  const [agentPaused, setAgentPaused] = React.useState(false);
  const [run, setRun] = React.useState(() =>
    createProcedureRun({ actor: 'maya-lin', revisionHash: '', runId: 'run-1' })
  );

  const templateEditor = useCreateEditor({
    initialValue: procedureValue,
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
  // The editor fills in missing block IDs, so its snapshot is the only baseline
  // an unedited template still equals.
  const [template, setTemplate] = React.useState(
    () => structuredClone(childrenGet(templateEditor)) as Value
  );

  React.useEffect(() => {
    void computeProcedureRevisionHash(
      childrenGet(templateEditor) as Value,
      procedureRules
    ).then((revisionHash) =>
      setRun((current) => ({ ...current, revisionHash }))
    );
  }, [templateEditor]);

  const startNewRun = async () => {
    const snapshot = structuredClone(childrenGet(templateEditor)) as Value;
    const revisionHash = await computeProcedureRevisionHash(
      snapshot,
      procedureRules
    );
    setTemplate(snapshot);
    setRun(createProcedureRun({ actor: 'maya-lin', revisionHash }));
    setAgentPaused(false);
    setMode('run');
  };

  const selectMode = (next: 'run' | 'template') => {
    if (
      next === 'run' &&
      canonicalProcedureJson(childrenGet(templateEditor)) !==
        canonicalProcedureJson(template)
    ) {
      void startNewRun();
      return;
    }
    setMode(next);
  };

  const outline = extractProcedureOutline(template);
  const stopStepPending =
    pendingStepIds(outline, run, [PROCEDURE_STOP_STEP_ID]).length > 0;
  const agentDone =
    !stopStepPending &&
    pendingStepIds(outline, run, AGENT_STEP_IDS).length === 0;

  const handleRunChange = (next: ProcedureRunState) => {
    if (next.steps[PROCEDURE_STOP_STEP_ID]?.checked) setAgentPaused(false);
    setRun(next);
  };

  const completeSteps = (actor: string, stepIds: readonly string[]) => {
    setRun((current) =>
      pendingStepIds(outline, current, stepIds).reduce(
        (next, stepId) =>
          toggleProcedureStep(next, outline, procedureRules, {
            actor,
            checked: true,
            stepId,
          }),
        current
      )
    );
  };

  const runOpsAgent = () => {
    if (stopStepPending) {
      setRun((current) =>
        recordProcedureAction(current, {
          actionId: 'run-ops-agent',
          actor: 'agent:ops-bot',
          calloutId: 'callout-rollback',
          label: 'Ops agent run blocked',
          message: 'Confirm the Stop Step first.',
          status: 'denied',
        })
      );
      setAgentPaused(true);
      return;
    }
    completeSteps('agent:ops-bot', AGENT_STEP_IDS);
  };

  const confirmStopStep = () => {
    setAgentPaused(false);
    completeSteps('maya-lin', [PROCEDURE_STOP_STEP_ID]);
    completeSteps('agent:ops-bot', AGENT_STEP_IDS);
  };

  const modeTabs = (
    <div aria-label="Procedure mode" className="flex gap-1" role="tablist">
      {(
        [
          [
            'template',
            'Edit',
            <PencilLineIcon key="edit" className="size-3.5" />,
          ],
          ['run', 'Run', <PlayIcon key="run" className="size-3.5" />],
        ] as ReadonlyArray<['run' | 'template', string, React.ReactNode]>
      ).map(([value, label, icon]) => (
        <Button
          key={value}
          aria-selected={mode === value}
          className="h-7 px-2.5 text-xs"
          role="tab"
          size="sm"
          type="button"
          variant={mode === value ? 'secondary' : 'ghost'}
          onClick={() => selectMode(value)}
        >
          {icon}
          {label}
        </Button>
      ))}
    </div>
  );

  return (
    <div
      className="mx-auto max-w-4xl p-3 sm:p-4 [&_[data-slot=editor-container]>:first-child]:pt-6 [&_[data-slot=editor-container]>:first-child]:pb-10 [&_[data-slot=editor-container]>:first-child>:nth-child(2)]:mb-3 [&_[data-slot=editor-container]>:first-child>:nth-child(2)]:text-sm [&_[data-slot=editor-container]>:first-child>:nth-child(2)]:text-muted-foreground [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight"
      data-slot="procedure-demo"
    >
      <div className="overflow-hidden rounded-lg border bg-background shadow-xs">
        {mode === 'template' ? (
          <>
            <div className="flex items-center border-b bg-muted/30 px-2.5 py-1.5">
              {modeTabs}
            </div>
            <EditorRoot editor={templateEditor}>
              <EditorFrame className="min-h-[420px]">
                <EditorContainer>
                  <Editor variant="demo" />
                </EditorContainer>
              </EditorFrame>
            </EditorRoot>
          </>
        ) : (
          <ProcedureRunView
            actor="maya-lin"
            actorRole="oncall"
            className="rounded-none border-0"
            fieldSuggestions={{ 'incident-ticket': ['INC-4821'] }}
            headerActions={
              <>
                <Button
                  className="h-7 rounded-full px-3 text-xs disabled:opacity-100"
                  disabled={agentPaused || agentDone}
                  size="sm"
                  type="button"
                  variant={agentPaused || agentDone ? 'secondary' : 'default'}
                  onClick={runOpsAgent}
                >
                  {agentDone ? (
                    <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <PlateAiIcon className="size-3.5" />
                  )}
                  {agentDone
                    ? 'Ops agent done'
                    : agentPaused
                      ? 'Ops agent paused'
                      : 'Run ops agent'}
                </Button>
                <Button
                  className="h-7 px-2.5 text-xs text-muted-foreground"
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => void startNewRun()}
                >
                  <RotateCcwIcon className="size-3.5" />
                  New run
                </Button>
              </>
            }
            headerStart={modeTabs}
            highlightedStepId={agentPaused ? PROCEDURE_STOP_STEP_ID : undefined}
            renderStepCallout={(step) =>
              agentPaused && step.stepId === PROCEDURE_STOP_STEP_ID ? (
                <div
                  className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs"
                  role="status"
                >
                  Ops agent needs your confirmation to continue.
                  <Button
                    className="h-7 px-2.5 text-xs"
                    size="sm"
                    type="button"
                    onClick={confirmStopStep}
                  >
                    Confirm & continue
                  </Button>
                </div>
              ) : null
            }
            rules={procedureRules}
            run={run}
            template={template}
            onAction={({ action }) => ({
              message:
                action.id === 'trigger-rollback'
                  ? 'Dispatched to prod-us-east-1 (v2.18.3).'
                  : action.id === 'post-status'
                    ? 'Posted update to #incidents.'
                    : action.id === 'page-commander'
                      ? 'Paged secondary incident commander.'
                      : 'Dispatched.',
              ok: true,
            })}
            onRunChange={handleRunChange}
          />
        )}
      </div>
    </div>
  );
}
