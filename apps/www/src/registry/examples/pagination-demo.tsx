'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  PageChromePanel,
  PaginationPagesPanel,
} from '@/registry/examples/pagination-demo-panels';

type PaginationTab = 'chrome' | 'pages';

const TABS: ReadonlyArray<{ id: PaginationTab; label: string }> = [
  { id: 'chrome', label: 'Paged Contract' },
  { id: 'pages', label: 'Multi-Page Editor' },
];

export default function PaginationDemo({
  defaultTab = 'chrome',
}: {
  defaultTab?: PaginationTab;
} = {}) {
  const [activeTab, setActiveTab] = React.useState<PaginationTab>(defaultTab);

  const switcher = (
    <div
      aria-label="Pagination demos"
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
      className="flex h-[760px] max-h-full w-full min-w-0 flex-col bg-background print:h-auto!"
      data-slot="pagination-demo"
    >
      {activeTab === 'chrome' ? (
        <PageChromePanel switcher={switcher} />
      ) : (
        <PaginationPagesPanel switcher={switcher} />
      )}
    </div>
  );
}
