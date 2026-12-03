'use client';

import { LockIcon, LockOpenIcon } from 'lucide-react';
import { BaseLockPlugin } from 'platejs/lock';
import { useIsLocked, useIsOwnLocked } from 'platejs/lock/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FieldKit } from '@/registry/components/editor/field';
import { ListKit } from '@/registry/components/editor/list';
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
import {
  SectorPresetPicker,
  useSectorPreset,
} from '@/registry/examples/sector-preset-picker';
import {
  PLAYBOOK_SECTOR_PRESETS,
  type PlaybookSectorPreset,
} from '@/registry/examples/values/playbook-value';

const demoUsers = {
  reviewer: { id: 'reviewer', name: 'Firm Reviewer' },
};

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

function PlaybookWorkbench({
  onPresetChange,
  preset,
}: {
  onPresetChange: (id: PlaybookSectorPreset['id']) => void;
  preset: PlaybookSectorPreset;
}) {
  const [panelOpen, setPanelOpen] = React.useState(true);
  const editor = useCreateEditor({
    initialValue: structuredClone(preset.value),
    plugins: [
      ...BasicNodesKit,
      ...TableKit,
      ...ListKit,
      ...FieldKit,
      ...SuggestionKit,
      ...PlaybookKit,
    ],
    userId: 'reviewer',
  });

  return (
    <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
      <div className="@container w-full">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 @5xl:flex-row">
          <EditorFrame className="min-w-0 flex-1 rounded-lg border border-border">
            <Toolbar className="flex-wrap gap-1 border-b px-2 py-1">
              <SectorPresetPicker
                options={PLAYBOOK_SECTOR_PRESETS}
                value={preset.id}
                onValueChange={onPresetChange}
              />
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
              className="w-full shrink-0 @5xl:w-72"
              playbook={preset.playbook}
            />
          )}
        </div>
      </div>
    </EditorRoot>
  );
}

export default function PlaybookDemo() {
  const [presetId, setPresetId] = useSectorPreset(
    PLAYBOOK_SECTOR_PRESETS,
    'legal-msa'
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
