'use client';

import { ArrowDownToLineIcon, Columns2Icon, FileTextIcon } from 'lucide-react';
import {
  type BuildingBlockDefinition,
  BUILTIN_BUILDING_BLOCKS,
  FORMAT_TRANSFER_DEFAULT_AUTHOR_ID,
  type FormatComposerDockMode,
} from 'platejs/format-blocks';
import { MentionPlugin } from 'platejs/mention/react';
import {
  type EditableSiblingProps,
  EditorRoot,
  useCreateEditor,
  useEditorSelector,
} from 'platejs/react';
import type { TemplateDocumentInput } from 'platejs/template';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { AlignKit } from '@/registry/components/editor/align';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { CalloutKit } from '@/registry/components/editor/callout';
import { DropdownChipKit } from '@/registry/components/editor/dropdown-chip';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FieldToolbarButton } from '@/registry/components/editor/field-toolbar-button';
import {
  BuildingBlocksPicker,
  createBuildingBlockMentionSource,
  createDropdownMentionSource,
  FormatAiComposer,
  type FormatStyleRewriter,
} from '@/registry/components/editor/format-blocks';
import { LineHeightKit } from '@/registry/components/editor/line-height';
import {
  MentionCombobox,
  MentionElement,
} from '@/registry/components/editor/mention';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  TemplateIntakeView,
  TemplateKit,
  TemplateMailMergePanel,
  TemplateToolbarButton,
} from '@/registry/components/editor/template';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  SectorPresetPicker,
  useSectorPreset,
} from '@/registry/examples/sector-preset-picker';
import {
  FORMAT_EXEMPLARS,
  FORMAT_SPEC_TITLE,
  formatBlocksValue,
} from '@/registry/examples/values/format-blocks-value';
import {
  TEMPLATE_SECTOR_PRESETS,
  type TemplateSectorPreset,
} from '@/registry/examples/values/template-presets';

type TemplateSubTab = 'author' | 'intake' | 'merge';

const TEMPLATE_SUB_TABS: ReadonlyArray<{ id: TemplateSubTab; label: string }> =
  [
    { id: 'author', label: 'Author' },
    { id: 'intake', label: 'Fill & sign' },
    { id: 'merge', label: 'Mail merge' },
  ];

function TemplateDemoTabs({
  activeTab,
  onPresetChange,
  onTabChange,
  preset,
}: {
  activeTab: TemplateSubTab;
  onPresetChange: (id: TemplateSectorPreset['id']) => void;
  onTabChange: (tab: TemplateSubTab) => void;
  preset: TemplateSectorPreset;
}) {
  const liveTemplate = useEditorSelector(
    (editor) => editor.read.value() as TemplateDocumentInput,
    { dependsOn: 'document' }
  );

  return (
    <EditorFrame className="border-0 bg-background shadow-none">
      <Toolbar className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-2.5 py-1.5">
        <div
          aria-label="Template workflow views"
          className="flex flex-wrap items-center gap-1"
          role="tablist"
        >
          {TEMPLATE_SUB_TABS.map((tab) => (
            <Button
              key={tab.id}
              aria-selected={activeTab === tab.id}
              className="h-7 px-2.5 text-xs"
              role="tab"
              size="sm"
              type="button"
              variant={activeTab === tab.id ? 'secondary' : 'ghost'}
              onClick={() => onTabChange(tab.id)}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        <SectorPresetPicker
          options={TEMPLATE_SECTOR_PRESETS}
          value={preset.id}
          onValueChange={onPresetChange}
        />

        {activeTab === 'author' && (
          <div className="ms-auto flex items-center gap-1">
            <TemplateToolbarButton />
            <FieldToolbarButton />
          </div>
        )}
      </Toolbar>

      {activeTab === 'author' && (
        <EditorContainer className="h-[460px] max-h-full">
          <Editor variant="demo" />
        </EditorContainer>
      )}

      {activeTab === 'intake' && (
        <div className="p-4">
          <TemplateIntakeView
            initialData={preset.intakeData}
            template={liveTemplate}
          />
        </div>
      )}

      {activeTab === 'merge' && (
        <div className="p-4">
          <TemplateMailMergePanel
            initialRows={preset.mergeRows}
            template={liveTemplate}
          />
        </div>
      )}
    </EditorFrame>
  );
}

function TemplateWorkbench({
  preset,
  ...tabs
}: React.ComponentProps<typeof TemplateDemoTabs>) {
  const editor = useCreateEditor({
    initialValue: preset.template,
    plugins: TemplateKit,
  });

  return (
    <EditorRoot editor={editor}>
      <TemplateDemoTabs preset={preset} {...tabs} />
    </EditorRoot>
  );
}

export function LockedTemplatesPanel() {
  const [activeTab, setActiveTab] = React.useState<TemplateSubTab>('author');
  const [presetId, setPresetId] = useSectorPreset(
    TEMPLATE_SECTOR_PRESETS,
    'sales-proposal'
  );
  const preset =
    TEMPLATE_SECTOR_PRESETS.find((item) => item.id === presetId) ??
    TEMPLATE_SECTOR_PRESETS[0];

  return (
    <TemplateWorkbench
      key={preset.id}
      activeTab={activeTab}
      preset={preset}
      onPresetChange={setPresetId}
      onTabChange={setActiveTab}
    />
  );
}

const OWNER_ID = 'priya';

const FORMAT_USERS = {
  [FORMAT_TRANSFER_DEFAULT_AUTHOR_ID]: {
    id: FORMAT_TRANSFER_DEFAULT_AUTHOR_ID,
    name: 'Format AI',
  },
  [OWNER_ID]: { id: OWNER_ID, name: 'Priya Raman' },
};

const BlocksContext = React.createContext<readonly BuildingBlockDefinition[]>(
  BUILTIN_BUILDING_BLOCKS
);

// `@dropdown` inserts a status pill; `@meeting` or `@decision` inserts a block.
function FormatMentionCombobox(props: EditableSiblingProps) {
  const blocks = React.useContext(BlocksContext);
  const sources = React.useMemo(
    () => [
      createDropdownMentionSource(),
      createBuildingBlockMentionSource({ blocks }),
    ],
    [blocks]
  );

  return <MentionCombobox {...props} sources={sources} />;
}

const FORMAT_PLUGINS = [
  ...BasicNodesKit,
  ...AlignKit,
  ...LineHeightKit,
  ...CalloutKit,
  ...DropdownChipKit,
  ...SuggestionKit,
  MentionPlugin.configure({
    component: MentionElement,
    slots: { afterEditable: FormatMentionCombobox },
  }),
];

const CONCISE_EDITS: ReadonlyArray<readonly [RegExp, string]> = [
  [/We are going to /gu, 'We will '],
  [/ in order to /gu, ' to '],
  [/It is important to note that a/gu, 'A'],
  [/a number of /gu, 'several '],
  [/ at this point in time/gu, ' now'],
];

const rewriteText = (text: string) =>
  CONCISE_EDITS.reduce(
    (next, [pattern, to]) => next.replace(pattern, to),
    text
  );

export function FormatBlocksPanel() {
  const [blocks, setBlocks] = React.useState<BuildingBlockDefinition[]>([
    ...BUILTIN_BUILDING_BLOCKS,
  ]);
  const [exemplarId, setExemplarId] = React.useState(FORMAT_EXEMPLARS[0].id);
  const [dockMode, setDockMode] =
    React.useState<FormatComposerDockMode>('bottom-bar');
  const exemplar =
    FORMAT_EXEMPLARS.find((candidate) => candidate.id === exemplarId) ?? null;
  const editor = useCreateEditor({
    initialValue: formatBlocksValue,
    plugins: FORMAT_PLUGINS,
    userId: OWNER_ID,
  });

  // Stands in for your model route. The board memo run plays a model that
  // picked up the memo's codename, so the bleed scan blocks it.
  const rewriteStyle: FormatStyleRewriter = async ({ targetNodes }) => {
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });
    let leaked = exemplarId !== 'board-memo';

    return targetNodes.map((node) => {
      if (node.type !== 'paragraph' || !Array.isArray(node.children)) {
        return node;
      }
      const children = node.children.map((leaf: Record<string, unknown>) =>
        typeof leaf.text === 'string'
          ? { ...leaf, text: rewriteText(leaf.text) }
          : leaf
      );
      if (!leaked && children.length === 1) {
        leaked = true;
        children.push({ text: ' Pricing follows the Nightjar tier sheet.' });
      }

      return { ...node, children };
    });
  };

  return (
    <UserDirectoryProvider initialUsers={FORMAT_USERS}>
      <BlocksContext.Provider value={blocks}>
        <EditorRoot editor={editor}>
          <div
            className="flex h-[520px] max-h-full flex-col bg-background"
            data-slot="format-blocks-demo"
          >
            <header className="flex h-11 shrink-0 items-center gap-1.5 border-b px-3">
              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
              <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
                {FORMAT_SPEC_TITLE}
              </h1>
              <BuildingBlocksPicker
                authorId={OWNER_ID}
                blocks={blocks}
                onBlocksChange={setBlocks}
              />
              <NativeSelect
                aria-label="Match format from"
                className="w-36 shrink-0 sm:w-auto"
                size="sm"
                value={exemplarId}
                onChange={(event) => setExemplarId(event.target.value)}
              >
                {FORMAT_EXEMPLARS.map((option) => (
                  <NativeSelectOption key={option.id} value={option.id}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <Button
                aria-label={
                  dockMode === 'side-panel'
                    ? 'Dock AI to bottom bar'
                    : 'Open AI side panel'
                }
                className="hidden md:inline-flex"
                data-action="toggle-dock"
                size="icon-sm"
                variant="ghost"
                onClick={() =>
                  setDockMode(
                    dockMode === 'side-panel' ? 'bottom-bar' : 'side-panel'
                  )
                }
              >
                {dockMode === 'side-panel' ? (
                  <ArrowDownToLineIcon className="size-4" />
                ) : (
                  <Columns2Icon className="size-4" />
                )}
              </Button>
            </header>
            <SuggestionReviewBar />
            <div className="relative flex min-h-0 flex-1">
              <EditorContainer className="flex-1 bg-background">
                <Editor
                  aria-label={FORMAT_SPEC_TITLE}
                  className="mx-auto max-w-3xl px-6 pt-6 pb-36 text-[16px] leading-[1.7] sm:px-10"
                  variant="none"
                />
              </EditorContainer>
              <FormatAiComposer
                blocks={blocks}
                dockMode={dockMode}
                exemplar={exemplar}
                rewriteStyle={rewriteStyle}
              />
            </div>
          </div>
        </EditorRoot>
      </BlocksContext.Provider>
    </UserDirectoryProvider>
  );
}
