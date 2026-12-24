'use client';

import {
  CheckIcon,
  PencilLineIcon,
  PlayIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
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
  computeProcedureRevisionHash,
  createProcedureRun,
  extractProcedureOutline,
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

const AGENT_NOTICES: Record<string, string> = {
  'step-capture-snapshot': 'Ops agent captured canary latency snapshot.',
  'step-drain-webhooks': 'Ops agent drained in-flight webhooks.',
};

type Notice = { text: string; tone: 'blocked' | 'done' };

export default function ProcedureDemo() {
  const [mode, setMode] = React.useState<'run' | 'template'>('run');
  const [template, setTemplate] = React.useState(procedureValue);
  const [notice, setNotice] = React.useState<Notice | null>(null);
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

  React.useEffect(() => {
    void computeProcedureRevisionHash(procedureValue, procedureRules).then(
      (revisionHash) => setRun((current) => ({ ...current, revisionHash }))
    );
  }, []);

  const startNewRun = async () => {
    const snapshot = structuredClone(childrenGet(templateEditor)) as Value;
    const revisionHash = await computeProcedureRevisionHash(
      snapshot,
      procedureRules
    );
    setTemplate(snapshot);
    setRun(
      createProcedureRun({
        actor: 'maya-lin',
        revisionHash,
        runId: `run-${Date.now()}`,
      })
    );
    setNotice(null);
    setMode('run');
  };

  const handleRunChange = (next: ProcedureRunState) => {
    if (next.steps[PROCEDURE_STOP_STEP_ID]?.checked) {
      setNotice((current) => (current?.tone === 'blocked' ? null : current));
    }
    setRun(next);
  };

  const runOpsAgent = () => {
    if (!run.steps[PROCEDURE_STOP_STEP_ID]?.checked) {
      setRun((current) =>
        recordProcedureAction(current, {
          actionId: 'capture-metrics',
          actor: 'agent:ops-bot',
          calloutId: 'callout-rollback',
          message: 'Blocked until the Stop Step is checked.',
          status: 'denied',
        })
      );
      setNotice({
        text: 'Ops agent blocked: confirm the Stop Step first.',
        tone: 'blocked',
      });
      return;
    }

    const stepId = Object.keys(AGENT_NOTICES).find(
      (id) => !run.steps[id]?.checked
    );
    if (!stepId) {
      setNotice({ text: 'All checklist steps complete.', tone: 'done' });
      return;
    }
    const outline = extractProcedureOutline(template);
    setRun((current) =>
      toggleProcedureStep(current, outline, procedureRules, {
        actor: 'agent:ops-bot',
        checked: true,
        stepId,
      })
    );
    setNotice({ text: AGENT_NOTICES[stepId], tone: 'done' });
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
          onClick={() => {
            setMode(value);
            setNotice(null);
          }}
        >
          {icon}
          {label}
        </Button>
      ))}
    </div>
  );

  const newRunButton = (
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
  );

  return (
    <div
      className="mx-auto max-w-4xl p-3 sm:p-4 [&_[data-slot=editor-container]>:first-child]:pt-6 [&_[data-slot=editor-container]>:first-child]:pb-10 [&_[data-slot=editor-container]>:first-child>:nth-child(2)]:mb-3 [&_[data-slot=editor-container]>:first-child>:nth-child(2)]:text-sm [&_[data-slot=editor-container]>:first-child>:nth-child(2)]:text-muted-foreground [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight"
      data-slot="procedure-demo"
    >
      {/* `contents` lets the agent notice slot between the runner toolbar and its editor. */}
      <div className="flex flex-col overflow-hidden rounded-lg border bg-background shadow-xs [&_[data-slot=procedure-run-view]>:last-child]:order-last">
        {mode === 'template' ? (
          <>
            <div className="flex items-center border-b bg-muted/30 px-2.5 py-1.5">
              {modeTabs}
              <div className="ms-auto">{newRunButton}</div>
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
            className="contents"
            headerActions={
              <>
                <Button
                  className="h-7 rounded-full px-3 text-xs"
                  size="sm"
                  type="button"
                  onClick={runOpsAgent}
                >
                  <PlateAiIcon className="size-3.5" />
                  Run ops agent
                </Button>
                {newRunButton}
              </>
            }
            headerStart={modeTabs}
            rules={procedureRules}
            run={run}
            template={template}
            onAction={({ action }) => ({
              message: `${action.label} sent`,
              ok: true,
            })}
            onRunChange={handleRunChange}
          />
        )}
        {notice && (
          <div
            className="flex items-center gap-2 border-b px-3 py-1.5 text-xs font-medium data-[state=blocked]:border-amber-500/30 data-[state=blocked]:bg-amber-50 data-[state=blocked]:text-amber-900 data-[state=done]:border-emerald-500/30 data-[state=done]:bg-emerald-50 data-[state=done]:text-emerald-900 dark:data-[state=blocked]:bg-amber-500/15 dark:data-[state=blocked]:text-amber-200 dark:data-[state=done]:bg-emerald-500/15 dark:data-[state=done]:text-emerald-200"
            data-slot="procedure-agent-notice"
            data-state={notice.tone}
            role="status"
          >
            {notice.tone === 'blocked' ? (
              <TriangleAlertIcon className="size-3.5 shrink-0" />
            ) : (
              <CheckIcon className="size-3.5 shrink-0" />
            )}
            {notice.text}
          </div>
        )}
      </div>
    </div>
  );
}
