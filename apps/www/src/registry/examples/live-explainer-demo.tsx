'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DataExplainerPanel,
  LiveBlocksPanel,
} from '@/registry/examples/live-explainer-panels';

type LiveExplainerTab = 'blocks' | 'explainer';

const TABS: ReadonlyArray<{ id: LiveExplainerTab; label: string }> = [
  { id: 'explainer', label: 'Data Explainer' },
  { id: 'blocks', label: 'Calculator & Checklist' },
];

export default function LiveExplainerDemo({
  defaultTab = 'explainer',
}: {
  defaultTab?: LiveExplainerTab;
} = {}) {
  const [activeTab, setActiveTab] =
    React.useState<LiveExplainerTab>(defaultTab);

  const switcher = (
    <div
      aria-label="Live block views"
      className="flex flex-wrap items-center gap-0.5 rounded-full border bg-muted/40 p-0.5"
      role="tablist"
    >
      {TABS.map((tab) => (
        <Button
          key={tab.id}
          aria-selected={activeTab === tab.id}
          className="h-6 rounded-full px-2.5 text-xs"
          role="tab"
          size="xs"
          type="button"
          variant={activeTab === tab.id ? 'secondary' : 'ghost'}
          onClick={() => setActiveTab(tab.id)}
        >
          {tab.label}
        </Button>
      ))}
    </div>
  );

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="live-explainer-demo"
    >
      {activeTab === 'explainer' ? (
        <DataExplainerPanel switcher={switcher} />
      ) : (
        <LiveBlocksPanel switcher={switcher} />
      )}
    </div>
  );
}
