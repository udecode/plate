'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FieldAuthoringTab,
  FieldFillTab,
  FieldSerializationTab,
  FieldSubmitTab,
} from '@/registry/examples/field-demo-tabs';

type FieldDemoTab = 'authoring' | 'fill' | 'submit' | 'serialization';

const TABS: ReadonlyArray<{ id: FieldDemoTab; label: string }> = [
  { id: 'authoring', label: 'Authoring' },
  { id: 'fill', label: 'Fill' },
  { id: 'submit', label: 'Submit' },
  { id: 'serialization', label: 'Serialization' },
];

export default function FieldDemo({
  defaultTab = 'authoring',
}: {
  defaultTab?: FieldDemoTab;
}) {
  const [activeTab, setActiveTab] = React.useState<FieldDemoTab>(defaultTab);

  return (
    <div className="flex w-full flex-col" data-slot="field-demo">
      <div
        aria-label="Field demo views"
        className="flex flex-wrap items-center gap-1 border-b bg-muted/30 px-2.5 py-1.5"
        role="tablist"
      >
        {TABS.map((tab) => (
          <Button
            key={tab.id}
            aria-selected={activeTab === tab.id}
            className="h-7 px-2.5 text-xs"
            role="tab"
            size="sm"
            type="button"
            variant={activeTab === tab.id ? 'secondary' : 'ghost'}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </Button>
        ))}
      </div>
      {activeTab === 'authoring' && <FieldAuthoringTab />}
      {activeTab === 'fill' && <FieldFillTab />}
      {activeTab === 'submit' && <FieldSubmitTab />}
      {activeTab === 'serialization' && <FieldSerializationTab />}
    </div>
  );
}
