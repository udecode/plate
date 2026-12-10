'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  ComplianceGuardrailsPanel,
  WritingLintPanel,
} from '@/registry/examples/guardrails-demo-panels';

type GuardrailsTab = 'guardrails' | 'lint';

const TABS: ReadonlyArray<{ id: GuardrailsTab; label: string }> = [
  { id: 'guardrails', label: 'Compliance Guardrails' },
  { id: 'lint', label: 'Writing & Style Lint' },
];

export default function GuardrailsDemo({
  defaultTab = 'guardrails',
}: {
  defaultTab?: GuardrailsTab;
} = {}) {
  const [activeTab, setActiveTab] = React.useState<GuardrailsTab>(defaultTab);

  const switcher = (
    <div
      aria-label="Compliance and lint views"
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
    <div className="w-full" data-slot="guardrails-demo">
      {activeTab === 'guardrails' ? (
        <ComplianceGuardrailsPanel switcher={switcher} />
      ) : (
        <WritingLintPanel switcher={switcher} />
      )}
    </div>
  );
}
