'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  RecordsAiViewsPanel,
  RecordsAutomationsPanel,
  RecordsLedgerPanel,
  RecordsPortalsPanel,
  RecordsTableIoPanel,
} from '@/registry/examples/records-demo-panels';

type RecordsTab = 'automations' | 'io' | 'ledger' | 'portals' | 'views';

const TABS: ReadonlyArray<{ id: RecordsTab; label: string }> = [
  { id: 'ledger', label: 'Ledger' },
  { id: 'views', label: 'AI Views' },
  { id: 'portals', label: 'Portals' },
  { id: 'automations', label: 'Automations' },
  { id: 'io', label: 'Import / Export' },
];

export default function RecordsDemo({
  defaultTab = 'ledger',
}: {
  defaultTab?: RecordsTab;
} = {}) {
  const [activeTab, setActiveTab] = React.useState<RecordsTab>(defaultTab);

  return (
    <div className="@container w-full" data-slot="records-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <div className="overflow-hidden rounded-lg border border-border bg-background">
          <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 px-3 py-1.5">
            <div
              aria-label="Records capabilities"
              className="flex flex-wrap items-center gap-1"
              role="tablist"
            >
              {TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <Button
                    key={tab.id}
                    aria-selected={selected}
                    className="h-7 px-2.5 text-xs"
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
