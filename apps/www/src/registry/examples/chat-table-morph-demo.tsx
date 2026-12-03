'use client';

import * as React from 'react';

import { ChatTableMorphWorkspace } from '@/registry/components/editor/chat-table-morph';

export default function ChatTableMorphDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="chat-table-morph-demo"
    >
      <ChatTableMorphWorkspace
        key={resetKey}
        onReset={() => setResetKey((current) => current + 1)}
      />
    </div>
  );
}
