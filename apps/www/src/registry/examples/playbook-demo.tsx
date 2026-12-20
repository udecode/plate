'use client';

import { cn } from 'cn';
import {
  DiffIcon,
  FileTextIcon,
  ListChecksIcon,
  LockIcon,
  LockOpenIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import { BaseLockPlugin } from 'platejs/lock';
import { useIsLocked, useIsOwnLocked } from 'platejs/lock/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FieldKit } from '@/registry/components/editor/field';
import { ListKit } from '@/registry/components/editor/list';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import {
  PlaybookKit,
  PlaybookPanel,
  PlaybookToolbarButton,
} from '@/registry/components/editor/playbook';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { TableKit } from '@/registry/components/editor/table';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { useSectorPreset } from './sector-preset-picker';
import {
  PLAYBOOK_SECTOR_PRESETS,
  type PlaybookSectorPreset,
  type PlaybookTemplateId,
} from './values/playbook-value';

const demoUsers = {
  reviewer: { id: 'reviewer', name: 'Firm Reviewer' },
};

const PLAYBOOK_PLUGINS = [
  ...BasicNodesKit,
  ...TableKit,
  ...ListKit,
  ...FieldKit,
  ...SuggestionKit,
  ...DiscussionKit,
  ...PlaybookKit,
];

function renderTemplateIcon(id: PlaybookTemplateId, className: string) {
  if (id === 'nda-review') {
    return <ScrollTextIcon aria-hidden="true" className={className} />;
  }
  if (id === 'legal-msa') {
    return <DiffIcon aria-hidden="true" className={className} />;
  }
  if (id === 'saas-dpa') {
    return <ShieldCheckIcon aria-hidden="true" className={className} />;
  }

  return <ListChecksIcon aria-hidden="true" className={className} />;
}

function LockToggle() {
  const editor = useEditor();
  const locked = useIsLocked();
  const ownLocked = useIsOwnLocked();
  const inherited = locked && !ownLocked;

  return (
    <ToolbarButton
      aria-label={ownLocked ? 'Unlock block' : 'Lock block'}
      disabled={inherited}
      pressed={ownLocked}
      tooltip={inherited ? 'Locked by parent clause' : 'Toggle block lock'}
      onClick={() => {
        editor.update((tx) => {
          tx.plugin(BaseLockPlugin).toggle();
        });
      }}
    >
      {ownLocked ? (
        <LockOpenIcon className="size-4" />
      ) : (
        <LockIcon className="size-4" />
      )}
      <span>{ownLocked ? 'Unlock' : 'Lock'}</span>
    </ToolbarButton>
  );
}

function ReviewTemplateLauncher({
  onSelect,
  options,
  value,
}: {
  onSelect: (id: PlaybookTemplateId) => void;
  options: readonly PlaybookSectorPreset[];
  value: PlaybookTemplateId;
}) {
  return (
    <div
      aria-label="Legal review templates"
      className="grid grid-cols-2 gap-2 @3xl:grid-cols-4"
      data-preset={value}
      data-slot="playbook-template-launcher"
      role="group"
    >
      {options.map((option) => {
        const selected = option.id === value;
        const iconClassName = cn(
          'size-3.5 shrink-0',
          selected
            ? 'text-primary'
            : 'text-muted-foreground group-hover:text-foreground'
        );

        return (
          <button
            key={option.id}
            aria-pressed={selected}
            className={cn(
              'group flex min-w-0 flex-col gap-1 rounded-lg border px-3 py-2 text-start transition-colors',
              selected
                ? 'border-primary/50 bg-background text-foreground shadow-2xs ring-1 ring-primary/15'
                : 'border-border/70 bg-muted/35 text-muted-foreground hover:border-border hover:bg-muted/60 hover:text-foreground'
            )}
            data-preset-option={option.id}
            data-state={selected ? 'active' : 'inactive'}
            type="button"
            onClick={() => onSelect(option.id)}
          >
            <div className="flex items-center gap-1.5">
              {renderTemplateIcon(option.id, iconClassName)}
              <span className="truncate text-xs font-semibold text-foreground">
                {option.label}
              </span>
              <span className="ms-auto shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {option.badge}
              </span>
            </div>
            <span className="truncate text-[11px] text-muted-foreground">
              {option.description}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function PlaybookWorkbench({
  onPresetChange,
  preset,
}: {
  onPresetChange: (id: PlaybookTemplateId) => void;
  preset: PlaybookSectorPreset;
}) {
  const [panelOpen, setPanelOpen] = React.useState(true);
  const initialValue = React.useMemo(
    () => structuredClone(preset.value),
    [preset]
  );
  const editor = useCreateEditor({
    initialValue,
    plugins: PLAYBOOK_PLUGINS,
    userId: 'reviewer',
  });

  return (
    <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
      <div className="@container w-full">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 p-4">
          <ReviewTemplateLauncher
            options={PLAYBOOK_SECTOR_PRESETS}
            value={preset.id}
            onSelect={onPresetChange}
          />

          <div className="flex flex-col gap-4 @5xl:flex-row">
            <EditorFrame className="min-w-0 flex-1 rounded-lg border border-border">
              <Toolbar className="flex-wrap gap-1 border-b px-2 py-1">
                <div className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
                  <FileTextIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0"
                  />
                  <MiddleTruncate className="max-w-56 font-mono text-xs">
                    {preset.documentTitle}
                  </MiddleTruncate>
                </div>
                <div className="ms-auto flex items-center gap-1">
                  <LockToggle />
                  <PlaybookToolbarButton
                    playbook={preset.playbook}
                    pressed={panelOpen}
                    onClick={() => setPanelOpen((open) => !open)}
                  />
                </div>
              </Toolbar>
              <EditorContainer className="min-h-[560px]">
                <SuggestionReviewBar />
                <Editor variant="demo" />
              </EditorContainer>
            </EditorFrame>

            {panelOpen && (
              <PlaybookPanel
                className="w-full shrink-0 @5xl:w-[22rem]"
                playbook={preset.playbook}
              />
            )}
          </div>
        </div>
      </div>
    </EditorRoot>
  );
}

export default function PlaybookDemo() {
  const [presetId, setPresetId] = useSectorPreset(
    PLAYBOOK_SECTOR_PRESETS,
    'nda-review'
  );
  const preset =
    PLAYBOOK_SECTOR_PRESETS.find((item) => item.id === presetId) ??
    PLAYBOOK_SECTOR_PRESETS[0];

  return (
    <UserDirectoryProvider initialUsers={demoUsers}>
      <PlaybookWorkbench
        key={preset.id}
        preset={preset}
        onPresetChange={setPresetId}
      />
    </UserDirectoryProvider>
  );
}
