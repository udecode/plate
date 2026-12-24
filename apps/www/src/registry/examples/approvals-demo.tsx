'use client';

import { cn } from 'cn';
import { ChevronDownIcon } from 'lucide-react';
import type { InitialValue } from 'platejs';
import { valueGet } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  APPROVAL_SECTION_FRAME_CLASS,
  APPROVAL_SECTION_FRAME_STYLE,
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

import { SectorPresetPicker, useSectorPreset } from './sector-preset-picker';
import {
  APPROVALS_SECTOR_PRESETS,
  type ApprovalsSectorPreset,
} from './values/approvals-presets';

function PresetMenu({
  onValueChange,
  value,
}: {
  onValueChange: (id: ApprovalsSectorPreset['id']) => void;
  value: ApprovalsSectorPreset;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={`Preset: ${value.label}`}
          className="h-[34px] gap-1 rounded-md border-border/60 bg-muted/50 px-2.5 text-xs font-medium shadow-none sm:hidden"
          data-slot="sector-preset-menu"
          size="sm"
          variant="outline"
        >
          {value.shortLabel}
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={value.id}
          onValueChange={(id) =>
            onValueChange(id as ApprovalsSectorPreset['id'])
          }
        >
          {APPROVALS_SECTOR_PRESETS.map((option) => (
            <DropdownMenuRadioItem
              data-preset-option={option.id}
              key={option.id}
              value={option.id}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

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
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 p-3 in-data-[block-preview]:h-full in-data-[block-preview]:min-h-0">
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <div
            aria-label="View as"
            className="flex min-w-0 items-center gap-0.5 rounded-md border border-border/60 bg-muted/50 p-0.5"
            role="radiogroup"
          >
            {preset.actors.map((role) => {
              const selected = role.actor === actorId;

              return (
                <button
                  aria-checked={selected}
                  aria-label={`${role.printedName}, ${role.role}`}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs font-medium whitespace-nowrap transition-colors sm:h-6 sm:px-2.5',
                    selected
                      ? 'bg-background text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-actor={role.actor}
                  key={role.actor}
                  onClick={() => {
                    // Each user gets a fresh editor, so carry the document and its locks over.
                    setStartValue({
                      document: valueGet(editor),
                      schema: editor.state.schema.identity(),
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
                      {role.shortName[0]}
                    </span>
                  )}
                  <span className="sm:hidden">{role.shortName}</span>
                  <span className="hidden sm:inline">{role.printedName}</span>
                  {role.isAgent ? null : (
                    <span className="hidden font-normal text-muted-foreground lg:inline">
                      {role.role}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <SectorPresetPicker
            className="hidden sm:inline-flex"
            options={APPROVALS_SECTOR_PRESETS}
            value={preset.id}
            onValueChange={onPresetChange}
          />
          <PresetMenu value={preset} onValueChange={onPresetChange} />
        </div>

        <div className="flex flex-col gap-3 in-data-[block-preview]:min-h-0 in-data-[block-preview]:flex-1 lg:flex-row lg:items-start in-data-[block-preview]:lg:items-stretch">
          <EditorFrame className="order-last min-h-[420px] flex-1 overflow-hidden rounded-xl border bg-background shadow-xs in-data-[block-preview]:min-h-0 lg:order-none lg:min-h-[600px] in-data-[block-preview]:lg:h-full in-data-[block-preview]:lg:min-h-0">
            <EditorContainer
              className={APPROVAL_SECTION_FRAME_CLASS}
              style={APPROVAL_SECTION_FRAME_STYLE}
            >
              <Editor
                className="pt-0 pb-12 max-sm:px-6 [&_h1]:text-balance max-sm:[&_h1]:mt-6"
                variant="demo"
              />
            </EditorContainer>
          </EditorFrame>

          <ApprovalGovernancePanel
            activeActor={activeActor}
            autoLockOnApprove
            className="lg:sticky lg:top-3"
            handoffMessage={handoff ? preset.handoff[handoff] : null}
            handoffState={handoff}
            labels={preset.panelLabels}
            onExecuteSpec={(report) => {
              setHandoff(report.specGate.ready ? 'cleared' : 'blocked');
            }}
            onStateChange={(next) => {
              setState(next);
              setHandoff(null);
            }}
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
