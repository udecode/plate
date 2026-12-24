'use client';

import { valueGet } from 'platejs';
import { EditorRoot, useCreateEditor, useEditorSelector } from 'platejs/react';
import type { TemplateDocumentInput } from 'platejs/template';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FieldToolbarButton } from '@/registry/components/editor/field-toolbar-button';
import {
  TemplateIntakeView,
  TemplateKit,
  TemplateMailMergePanel,
  TemplateToolbarButton,
} from '@/registry/components/editor/template';
import { Toolbar } from '@/registry/components/editor/toolbar';

import { SectorPresetPicker, useSectorPreset } from './sector-preset-picker';
import {
  TEMPLATE_SECTOR_PRESETS,
  type TemplateSectorPreset,
} from './values/template-presets';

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
    (editor) => valueGet(editor) as TemplateDocumentInput,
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
            initialExtraction={preset.extraction}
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

export default function TemplateDemo() {
  return (
    <div className="mx-auto max-w-6xl p-4" data-slot="template-demo">
      <div className="overflow-hidden rounded-lg border bg-background">
        <LockedTemplatesPanel />
      </div>
    </div>
  );
}
