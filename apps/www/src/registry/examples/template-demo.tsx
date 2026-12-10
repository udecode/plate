'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FormatBlocksPanel,
  LockedTemplatesPanel,
} from '@/registry/examples/template-demo-panels';

type TemplateDemoTab = 'blocks' | 'templates';

const TABS: ReadonlyArray<{ id: TemplateDemoTab; label: string }> = [
  { id: 'templates', label: 'Locked Templates' },
  { id: 'blocks', label: 'Building Blocks & Pills' },
];

export default function TemplateDemo({
  defaultTab = 'templates',
}: {
  defaultTab?: TemplateDemoTab;
} = {}) {
  const [activeTab, setActiveTab] = React.useState<TemplateDemoTab>(defaultTab);

  return (
    <div className="mx-auto max-w-6xl p-4" data-slot="template-demo">
      <div className="overflow-hidden rounded-lg border bg-background">
        <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 px-3 py-1.5">
          <div
            aria-label="Template and block workflows"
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

        {activeTab === 'templates' ? (
          <LockedTemplatesPanel />
        ) : (
          <FormatBlocksPanel />
        )}
      </div>
    </div>
  );
}
