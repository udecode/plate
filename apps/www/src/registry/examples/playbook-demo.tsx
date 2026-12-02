'use client';

import { LockIcon, LockOpenIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { BaseLockPlugin } from 'platejs/lock';
import { useIsLocked, useIsOwnLocked } from 'platejs/lock/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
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
  SAAS_COMMERCIAL_PLAYBOOK,
  playbookCounterpartyValue,
  playbookStandardValue,
} from '@/registry/examples/values/playbook-value';

type Preset = 'baseline' | 'counterparty';

const PRESETS: Record<Preset, { label: string; value: Value }> = {
  baseline: { label: 'Firm Baseline', value: playbookStandardValue },
  counterparty: {
    label: 'Counterparty Redline',
    value: playbookCounterpartyValue,
  },
};

const PRESET_ORDER: readonly Preset[] = ['counterparty', 'baseline'];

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
  onPresetChange: (preset: Preset) => void;
  preset: Preset;
}) {
  const [panelOpen, setPanelOpen] = React.useState(true);
  const editor = useCreateEditor({
    initialValue: structuredClone(PRESETS[preset].value),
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
              {PRESET_ORDER.map((key) => (
                <Button
                  key={key}
                  aria-pressed={key === preset}
                  className="h-7 px-2 text-xs"
                  size="sm"
                  type="button"
                  variant={key === preset ? 'secondary' : 'ghost'}
                  onClick={() => onPresetChange(key)}
                >
                  {PRESETS[key].label}
                </Button>
              ))}
              <div className="ms-auto flex items-center gap-1">
                <LockToggle />
                <PlaybookToolbarButton
                  playbook={SAAS_COMMERCIAL_PLAYBOOK}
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
              className="w-full shrink-0 @5xl:w-96"
              playbook={SAAS_COMMERCIAL_PLAYBOOK}
            />
          )}
        </div>
      </div>
    </EditorRoot>
  );
}

export default function PlaybookDemo() {
  const [preset, setPreset] = React.useState<Preset>('counterparty');

  return (
    <UserDirectoryProvider initialUsers={demoUsers}>
      <PlaybookWorkbench
        key={preset}
        preset={preset}
        onPresetChange={setPreset}
      />
    </UserDirectoryProvider>
  );
}
