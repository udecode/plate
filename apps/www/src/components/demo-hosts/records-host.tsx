'use client';

import { ChevronDownIcon, RotateCcwIcon } from 'lucide-react';
import { getPluginStore } from 'platejs';
import type { DataSourceDefinition } from 'platejs/database/records';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  DataSourcesProvider,
  LinkedViewKit,
  LinkedViewPlugin,
} from '@/registry/components/editor/records-autofill-views';
import { createLinkedViewNode } from '@/registry/components/editor/records-autofill-views-plugin';
import { TableIoWorkbench } from '@/registry/components/editor/records-tableio';
import { RecordsLedgerPanel } from '@/registry/examples/records-demo';
import {
  AI_VIEWS_PREVIEW_PROVIDER,
  EXECUTIVE_DASHBOARD_VIEW_SPEC,
  INITIAL_AUTOFILL_SOURCES,
  PRIMARY_LINKED_VIEW_SPEC,
} from '@/registry/examples/values/ai-autofill-views-presets';
import {
  TABLEIO_COLUMN_FORMATS,
  TABLEIO_SOURCES,
  TABLEIO_WORKBOOK_NAME,
  TABLEIO_WORKSPACE,
} from '@/registry/examples/values/tableio-presets';

import { RecordsAutomationsPanel } from './records-automations-panel';
import { RecordsPortalsPanel } from './records-portals-panel';

type RecordsTab = 'automations' | 'io' | 'ledger' | 'portals' | 'views';

const TABS: ReadonlyArray<{ id: RecordsTab; label: string }> = [
  { id: 'ledger', label: 'Ledger' },
  { id: 'views', label: 'AI Views' },
  { id: 'portals', label: 'Portals' },
  { id: 'automations', label: 'Automations' },
  { id: 'io', label: 'Import / Export' },
];

const AI_VIEWS_INITIAL_VALUE = [
  {
    children: [{ text: 'Q4 Revenue & Launch Operations' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Both linked views below read the same workspace data sources. Run AI Autofill, edit any note cell to mark summaries outdated, add a new row, or switch to the Multi-Source Feed and Global Map.',
      },
    ],
    type: 'paragraph',
  },
  createLinkedViewNode(PRIMARY_LINKED_VIEW_SPEC),
  createLinkedViewNode(EXECUTIVE_DASHBOARD_VIEW_SPEC),
];

function RecordsAiViewsPanel({
  headerLeading,
}: {
  headerLeading: React.ReactNode;
}) {
  const [sources, setSources] = React.useState<readonly DataSourceDefinition[]>(
    INITIAL_AUTOFILL_SOURCES
  );

  const editor = useCreateEditor({
    initialValue: AI_VIEWS_INITIAL_VALUE,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LinkedViewKit],
  });

  React.useEffect(() => {
    getPluginStore(editor, LinkedViewPlugin).set({ sources });
  }, [editor, sources]);

  return (
    <div data-slot="ai-autofill-views-demo">
      <div className="flex min-h-11 flex-nowrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          {headerLeading}
          <span className="hidden truncate text-muted-foreground sm:inline">
            {sources.length} workspace sources ·{' '}
            {sources.reduce((sum, s) => sum + s.rows.length, 0)} linked records
          </span>
        </div>
        <Button
          className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => setSources(INITIAL_AUTOFILL_SOURCES)}
        >
          <RotateCcwIcon className="size-3.5" />
          Reset workspace
        </Button>
      </div>

      <DataSourcesProvider
        provider={AI_VIEWS_PREVIEW_PROVIDER}
        sources={sources}
        onSourcesChange={setSources}
      >
        <EditorRoot editor={editor}>
          <EditorFrame>
            <EditorContainer variant="default">
              <Editor
                className="px-4 pt-3 pb-6 sm:px-8 sm:pt-4 sm:pb-8"
                placeholder="Write notes alongside live multi-source linked views..."
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </DataSourcesProvider>
    </div>
  );
}

function RecordsTableIoPanel() {
  return (
    <div data-slot="table-io-demo">
      <TableIoWorkbench
        baseline={TABLEIO_WORKSPACE}
        className="rounded-none border-0"
        columnFormats={TABLEIO_COLUMN_FORMATS}
        sources={TABLEIO_SOURCES}
        title={TABLEIO_WORKBOOK_NAME}
      />
    </div>
  );
}

export default function RecordsHost({
  defaultTab = 'ledger',
}: {
  defaultTab?: RecordsTab;
} = {}) {
  const [activeTab, setActiveTab] = React.useState<RecordsTab>(defaultTab);
  const activeTabLabel =
    TABS.find((tab) => tab.id === activeTab)?.label ?? 'Ledger';

  const modeSwitcher = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label="Records capabilities"
          className="h-7 shrink-0 gap-1.5 px-2.5 text-xs font-medium"
          data-records-mode={activeTab}
          data-slot="records-mode-trigger"
          size="sm"
          type="button"
          variant="secondary"
        >
          <span>{activeTabLabel}</span>
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        <DropdownMenuLabel className="text-xs">Mode</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={activeTab}
          onValueChange={(next) => {
            const matched = TABS.find((tab) => tab.id === next);
            if (matched) setActiveTab(matched.id);
          }}
        >
          {TABS.map((tab) => (
            <DropdownMenuRadioItem
              key={tab.id}
              data-records-mode-option={tab.id}
              value={tab.id}
            >
              {tab.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="@container w-full" data-slot="records-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <div className="overflow-clip rounded-lg border border-border bg-background">
          {activeTab === 'ledger' && (
            <RecordsLedgerPanel headerLeading={modeSwitcher} />
          )}
          {activeTab === 'views' && (
            <RecordsAiViewsPanel headerLeading={modeSwitcher} />
          )}
          {(activeTab === 'portals' ||
            activeTab === 'automations' ||
            activeTab === 'io') && (
            <>
              <div className="flex min-h-11 items-center gap-2 border-b bg-muted/20 px-3 py-1.5 text-xs">
                {modeSwitcher}
              </div>
              {activeTab === 'portals' && <RecordsPortalsPanel />}
              {activeTab === 'automations' && <RecordsAutomationsPanel />}
              {activeTab === 'io' && <RecordsTableIoPanel />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
