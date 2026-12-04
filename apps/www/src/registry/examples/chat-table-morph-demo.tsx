'use client';

import * as React from 'react';

import { ChatTableMorphWorkspace } from '@/registry/components/editor/chat-table-morph';
import { CHAT_MORPH_PRESET_OPTIONS } from '@/registry/components/editor/chat-table-morph-engine';
import { useSectorPreset } from '@/registry/examples/sector-preset-picker';

export default function ChatTableMorphDemo() {
  const [presetId, selectPreset] = useSectorPreset(
    CHAT_MORPH_PRESET_OPTIONS,
    'q4-roadmap'
  );
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="chat-table-morph-demo"
    >
      <ChatTableMorphWorkspace
        key={`${presetId}-${resetKey}`}
        presetId={presetId}
        onPresetChange={selectPreset}
        onReset={() => setResetKey((current) => current + 1)}
      />
    </div>
  );
}
