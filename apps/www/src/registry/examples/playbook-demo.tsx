'use client';

import { cn } from 'cn';
import {
  DiffIcon,
  FileTextIcon,
  ListChecksIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import { authoredEditor } from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import { FieldPlugin } from 'platejs/field/react';
import { EditorRoot, useCreateEditor, nodeView } from 'platejs/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  FieldElement,
  type FieldElementProps,
  FieldKit,
} from '@/registry/components/editor/field';
import { ListKit } from '@/registry/components/editor/list';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import {
  PlaybookKit,
  PlaybookPanel,
  PlaybookProvider,
  PlaybookReviewBar,
  PlaybookToolbarButton,
} from '@/registry/components/editor/playbook';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { TableKit } from '@/registry/components/editor/table';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { useSectorPreset } from './sector-preset-picker';
import {
  PLAYBOOK_SECTOR_PRESETS,
  type PlaybookSectorPreset,
  type PlaybookTemplateId,
} from './values/playbook-value';

const demoUsers = {
  counterparty: { id: 'counterparty', name: 'Vertex Counsel' },
  reviewer: { id: 'reviewer', name: 'Firm Reviewer' },
};

function PlaybookFieldElement(props: FieldElementProps) {
  return <FieldElement {...props} formatRole={() => null} />;
}

const PLAYBOOK_PLUGINS = [
  ...BasicNodesKit,
  ...TableKit,
  ...ListKit,
  ...FieldKit,
  FieldPlugin,
  nodeView({
    component: PlaybookFieldElement,
    type: FieldPlugin.key,
  }),
  ...SuggestionKit,
  ...DiscussionKit,
  ...PlaybookKit,
];

const TEMPLATE_ICONS: Readonly<Record<PlaybookTemplateId, React.ReactNode>> = {
  'clause-cite-qa': (
    <ListChecksIcon aria-hidden="true" className="size-3.5 shrink-0" />
  ),
  'legal-msa': <DiffIcon aria-hidden="true" className="size-3.5 shrink-0" />,
  'nda-review': (
    <ScrollTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
  ),
  'saas-dpa': (
    <ShieldCheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
  ),
};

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
      className="grid grid-cols-2 gap-0.5 rounded-lg bg-muted p-0.5 @3xl:flex @3xl:w-fit"
      data-preset={value}
      data-slot="playbook-template-launcher"
      role="group"
    >
      {options.map((option) => {
        const selected = option.id === value;

        return (
          <button
            key={option.id}
            aria-pressed={selected}
            className={cn(
              'flex h-7 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-9',
              selected
                ? 'bg-background text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            data-preset-option={option.id}
            data-state={selected ? 'active' : 'inactive'}
            type="button"
            onClick={() => onSelect(option.id)}
          >
            {TEMPLATE_ICONS[option.id]}
            {option.label}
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
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const initialValue = React.useMemo(
    () => structuredClone(preset.value),
    [preset]
  );
  const editor = useCreateEditor({
    initialValue,
    plugins: [
      ...PLAYBOOK_PLUGINS,
      CommentsPlugin.configure({
        initialState: { initialComments: preset.comments ?? null },
      }),
    ],
    userId: 'reviewer',
  });

  return (
    <EditorRoot editor={authoredEditor(editor)}>
      <PlaybookProvider playbook={preset.playbook}>
        <div className="@container w-full">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-2.5 px-4 py-3">
            <ReviewTemplateLauncher
              options={PLAYBOOK_SECTOR_PRESETS}
              value={preset.id}
              onSelect={onPresetChange}
            />

            <div className="flex h-[max(calc(100dvh-10.5rem),26rem)] flex-col gap-2 @5xl:h-[min(calc(100dvh-7.5rem),740px)] @5xl:flex-row @5xl:gap-4">
              <EditorFrame className="h-auto flex-1 overflow-hidden rounded-lg border border-border">
                <Toolbar className="h-10 shrink-0 flex-nowrap gap-2 border-b px-2 py-0">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1 text-muted-foreground">
                    <FileTextIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0"
                    />
                    <MiddleTruncate className="font-mono text-xs">
                      {preset.documentTitle}
                    </MiddleTruncate>
                  </div>
                  <PlaybookToolbarButton
                    className="hidden shrink-0 @5xl:inline-flex"
                    pressed={panelOpen}
                    onClick={() => setPanelOpen((open) => !open)}
                  />
                </Toolbar>
                <SuggestionReviewBar />
                <EditorContainer className="min-h-0 flex-1 overflow-y-auto">
                  <Editor variant="demo" />
                </EditorContainer>
              </EditorFrame>

              {panelOpen && (
                <PlaybookPanel className="hidden shrink-0 @5xl:flex @5xl:h-full @5xl:w-[22.5rem]" />
              )}
              <PlaybookReviewBar
                className="@5xl:hidden"
                open={sheetOpen}
                onOpenChange={setSheetOpen}
              />
            </div>
          </div>
        </div>
      </PlaybookProvider>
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
