'use client';

import { RotateCcwIcon } from 'lucide-react';
import { getPluginStore } from 'platejs';
import type { DataSourceDefinition } from 'platejs/database/records';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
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
import { observeResize } from '@/registry/lib/resize-observer';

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

function RecordsAiViewsPanel() {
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
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5 text-xs">
        <span className="font-medium text-foreground">
          {sources.length} workspace sources ·{' '}
          {sources.reduce((sum, s) => sum + s.rows.length, 0)} linked records
        </span>
        <Button
          className="h-7 gap-1.5 px-2.5 text-xs"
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
  const tablistRef = React.useRef<HTMLDivElement | null>(null);
  const [tabFade, setTabFade] = React.useState({ left: false, right: false });

  const syncTabFade = React.useCallback(() => {
    const el = tablistRef.current;
    if (!el) {
      setTabFade({ left: false, right: false });
      return;
    }
    const left = el.scrollLeft > 4;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
    setTabFade((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    );
  }, []);

  React.useEffect(() => {
    syncTabFade();
    const el = tablistRef.current;
    if (!el) return undefined;
    return observeResize(el, syncTabFade);
  }, [syncTabFade]);

  const tabMaskClass =
    tabFade.left && tabFade.right
      ? '[mask-image:linear-gradient(to_right,transparent,black_24px,black_calc(100%-24px),transparent)] sm:[mask-image:none]'
      : tabFade.left
        ? '[mask-image:linear-gradient(to_right,transparent,black_24px)] sm:[mask-image:none]'
        : tabFade.right
          ? '[mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] sm:[mask-image:none]'
          : '';

  return (
    <div className="@container w-full" data-slot="records-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <div className="overflow-clip rounded-lg border border-border bg-background">
          <div className="border-b bg-muted/40 px-3 py-1.5">
            <div
              ref={tablistRef}
              aria-label="Records capabilities"
              className={`flex [scrollbar-width:none] flex-nowrap items-center gap-1 overflow-x-auto [&::-webkit-scrollbar]:hidden ${tabMaskClass}`}
              role="tablist"
              onScroll={syncTabFade}
            >
              {TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <Button
                    key={tab.id}
                    aria-selected={selected}
                    className={
                      selected
                        ? 'h-7 shrink-0 px-2.5 text-xs whitespace-nowrap'
                        : 'h-7 shrink-0 px-2.5 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground'
                    }
                    role="tab"
                    size="sm"
                    type="button"
                    variant={selected ? 'secondary' : 'ghost'}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    {tab.label}
                  </Button>
                );
              })}
            </div>
          </div>

          {activeTab === 'ledger' && <RecordsLedgerPanel />}
          {activeTab === 'views' && <RecordsAiViewsPanel />}
          {activeTab === 'portals' && <RecordsPortalsPanel />}
          {activeTab === 'automations' && <RecordsAutomationsPanel />}
          {activeTab === 'io' && <RecordsTableIoPanel />}
        </div>
      </div>
    </div>
  );
}
