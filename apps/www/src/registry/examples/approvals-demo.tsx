'use client';

import { cn } from 'cn';
import type { InitialValue } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import {
  ApprovalGovernancePanel,
  type ApprovalGovernanceState,
} from '@/registry/components/editor/approval-panel';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { LockKit } from '@/registry/components/editor/lock';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { TocKit } from '@/registry/components/editor/toc';
import {
  SectorPresetPicker,
  useSectorPreset,
} from '@/registry/examples/sector-preset-picker';
import {
  APPROVALS_SECTOR_PRESETS,
  type ApprovalsSectorPreset,
} from '@/registry/examples/values/approvals-presets';

function ApprovalsWorkbench({
  onPresetChange,
  preset,
}: {
  onPresetChange: (id: ApprovalsSectorPreset['id']) => void;
  preset: ApprovalsSectorPreset;
}) {
  const [actorId, setActorId] = React.useState(preset.initialActor);
  const [handoff, setHandoff] = React.useState<'blocked' | 'cleared' | null>(
    null
  );
  const [state, setState] = React.useState<ApprovalGovernanceState>(
    preset.initialState
  );
  const [startValue, setStartValue] = React.useState<InitialValue>(
    preset.value
  );

  const activeActor =
    preset.actors.find((role) => role.actor === actorId) ?? preset.actors[0];

  const editor = useCreateEditor({
    initialValue: startValue,
    plugins: [
      ...BasicNodesKit,
      ...ListKit,
      ...TocKit,
      ...SuggestionKit,
      ...LockKit,
    ],
    userId: activeActor.actor,
  });

  return (
    <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
      <div className="flex flex-col gap-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div
            aria-label="View as"
            className="flex items-center gap-0.5 rounded-full border bg-muted/40 p-0.5"
            role="radiogroup"
          >
            {preset.actors.map((role) => {
              const selected = role.actor === actorId;

              return (
                <button
                  aria-checked={selected}
                  className={cn(
                    'flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors',
                    selected
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-actor={role.actor}
                  key={role.actor}
                  onClick={() => {
                    // Each user gets a fresh editor, so carry the document and its locks over.
                    setStartValue({
                      document: editor.read.value(),
                      schema: editor.read.schema.identity(),
                    });
                    setActorId(role.actor);
                    setHandoff(null);
                  }}
                  role="radio"
                  type="button"
                >
                  {role.isAgent ? (
                    <PlateAiIcon className="size-3.5" />
                  ) : (
                    <span
                      aria-hidden
                      className="flex size-4 items-center justify-center rounded-full bg-foreground/10 text-[9px] font-semibold"
                    >
                      {role.printedName[0]}
                    </span>
                  )}
                  {role.printedName}
                  {role.isAgent ? null : (
                    <span className="hidden font-normal text-muted-foreground sm:inline">
                      {role.role}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <SectorPresetPicker
            options={APPROVALS_SECTOR_PRESETS}
            value={preset.id}
            onValueChange={onPresetChange}
          />

          {handoff ? (
            <span
              className={cn(
                'ms-auto rounded-full px-2.5 py-1 text-xs font-medium',
                handoff === 'cleared'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
              )}
              data-slot="spec-gate-log"
              data-state={handoff}
              role="status"
            >
              {preset.handoff[handoff]}
            </span>
          ) : null}
        </div>

        <div className="flex flex-col gap-3 lg:flex-row">
          <EditorFrame className="min-h-[300px] flex-1 lg:min-h-[480px]">
            <EditorContainer>
              <Editor variant="demo" />
            </EditorContainer>
          </EditorFrame>

          <ApprovalGovernancePanel
            activeActor={activeActor}
            autoLockOnApprove
            onExecuteSpec={(report) => {
              setHandoff(report.specGate.ready ? 'cleared' : 'blocked');
            }}
            onStateChange={setState}
            rules={preset.rules}
            state={state}
          />
        </div>
      </div>
    </EditorRoot>
  );
}

export default function ApprovalsDemo() {
  const [presetId, setPresetId] = useSectorPreset(
    APPROVALS_SECTOR_PRESETS,
    'eng-rfc'
  );
  const preset =
    APPROVALS_SECTOR_PRESETS.find((item) => item.id === presetId) ??
    APPROVALS_SECTOR_PRESETS[0];

  return (
    <ApprovalsWorkbench
      key={preset.id}
      preset={preset}
      onPresetChange={setPresetId}
    />
  );
}
