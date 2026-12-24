'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ComplianceGuardrailsPanel } from '@/registry/examples/guardrails-demo';

import { OpenTypeFontPanel } from './guardrails-font-panel';
import { WritingLintPanel } from './guardrails-lint-panel';

type GuardrailsTab = 'font' | 'guardrails' | 'lint';

const TABS: ReadonlyArray<{ id: GuardrailsTab; label: string }> = [
  { id: 'guardrails', label: 'Compliance' },
  { id: 'lint', label: 'Style lint' },
  { id: 'font', label: 'Font (.ttf)' },
];

export default function GuardrailsHost({
  defaultMode,
  defaultTab = 'guardrails',
}: {
  defaultMode?: string;
  defaultTab?: GuardrailsTab;
} = {}) {
  const normalizedTab: GuardrailsTab =
    defaultTab === 'font' || defaultTab === 'lint' ? defaultTab : 'guardrails';
  const [activeTab, setActiveTab] =
    React.useState<GuardrailsTab>(normalizedTab);

  const switcher = (
    <div
      aria-label="Compliance and lint views"
      className="inline-flex h-8 max-w-full flex-nowrap items-center gap-0.5 overflow-x-auto rounded-lg border bg-muted/40 px-0.5 py-px"
      role="tablist"
    >
      {TABS.map((tab) => {
        const selected = activeTab === tab.id;
        return (
          <Button
            key={tab.id}
            aria-selected={selected}
            className={
              selected
                ? 'h-7 px-2.5'
                : 'h-7 px-2.5 text-muted-foreground hover:text-foreground'
            }
            role="tab"
            size="xs"
            type="button"
            variant={selected ? 'secondary' : 'ghost'}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </Button>
        );
      })}
    </div>
  );

  return (
    <div className="w-full" data-slot="guardrails-demo">
      {activeTab === 'guardrails' ? (
        <ComplianceGuardrailsPanel
          defaultPresetId={defaultMode}
          switcher={switcher}
        />
      ) : activeTab === 'font' ? (
        <OpenTypeFontPanel defaultPresetId={defaultMode} switcher={switcher} />
      ) : (
        <WritingLintPanel switcher={switcher} />
      )}
    </div>
  );
}
