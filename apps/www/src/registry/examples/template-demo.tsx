'use client';

import { valueOf } from 'platejs';
import type { TemplateDocumentInput } from 'platejs/labs/template';
import { EditorRoot, useCreateEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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

import { useSectorPreset } from './sector-preset-picker';
import {
  TEMPLATE_SECTOR_PRESETS,
  type TemplateSectorPreset,
} from './values/template-presets';

type TemplateSubTab = 'author' | 'intake' | 'merge';

const TEMPLATE_SUB_TABS: ReadonlyArray<{ id: TemplateSubTab; label: string }> =
  [
    { id: 'intake', label: 'Fill & sign' },
    { id: 'author', label: 'Author' },
    { id: 'merge', label: 'Mail merge' },
  ];

// One desktop height for every tab, so switching tabs never moves the page.
const PANEL_HEIGHT_CLASS = 'lg:h-[clamp(520px,calc(100dvh-10rem),720px)]';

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
  const snapshot = useEditorSelector(
    (editor) => (activeTab === 'author' ? null : editor.state),
    { dependsOn: 'document' }
  );
  const liveTemplate = snapshot && (valueOf(snapshot) as TemplateDocumentInput);

  return (
    <EditorFrame className="border-0 bg-background shadow-none">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b bg-muted/20 px-2">
        <div
          aria-label="Template workflow views"
          className="flex shrink-0 items-center gap-0.5"
          role="tablist"
        >
          {TEMPLATE_SUB_TABS.map((tab) => (
            <Button
              key={tab.id}
              aria-selected={activeTab === tab.id}
              className="extend-touch-target h-7 px-2 text-xs sm:px-2.5"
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

        <Select
          value={preset.id}
          onValueChange={(next) => {
            const option = TEMPLATE_SECTOR_PRESETS.find(
              (item) => item.id === next
            );
            if (option) onPresetChange(option.id);
          }}
        >
          <SelectTrigger
            aria-label="Scenario"
            className="extend-touch-target ms-auto w-36 min-w-0 gap-1 bg-background px-2 text-xs data-[size=sm]:h-7 sm:w-44"
            size="sm"
          >
            <SelectValue>{preset.label}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            {TEMPLATE_SECTOR_PRESETS.map((option) => (
              <SelectItem key={option.id} className="text-xs" value={option.id}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {activeTab === 'intake' && liveTemplate && (
        <div className={PANEL_HEIGHT_CLASS}>
          <TemplateIntakeView
            initialData={preset.intakeData}
            initialExtraction={preset.extraction}
            template={liveTemplate}
          />
        </div>
      )}

      {activeTab === 'author' && (
        <div
          className={`flex min-h-[clamp(560px,calc(100dvh-7.5rem),720px)] flex-col ${PANEL_HEIGHT_CLASS}`}
        >
          <Toolbar className="h-9 shrink-0 gap-1 border-b px-2">
            <TemplateToolbarButton />
            <FieldToolbarButton />
          </Toolbar>
          <EditorContainer className="min-h-0 flex-1">
            <Editor variant="demo" />
          </EditorContainer>
        </div>
      )}

      {activeTab === 'merge' && liveTemplate && (
        <div className={`overflow-auto ${PANEL_HEIGHT_CLASS}`}>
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

export default function TemplateDemo() {
  const [activeTab, setActiveTab] = React.useState<TemplateSubTab>('intake');
  const [presetId, setPresetId] = useSectorPreset(
    TEMPLATE_SECTOR_PRESETS,
    'sales-proposal'
  );
  const preset =
    TEMPLATE_SECTOR_PRESETS.find((item) => item.id === presetId) ??
    TEMPLATE_SECTOR_PRESETS[0];

  return (
    <div className="mx-auto max-w-6xl p-2 sm:p-4" data-slot="template-demo">
      <div className="overflow-hidden rounded-lg border bg-background">
        <TemplateWorkbench
          key={preset.id}
          activeTab={activeTab}
          preset={preset}
          onPresetChange={setPresetId}
          onTabChange={setActiveTab}
        />
      </div>
    </div>
  );
}
