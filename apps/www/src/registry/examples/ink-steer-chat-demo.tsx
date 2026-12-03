'use client';

import * as React from 'react';

import { InkSteerChatWorkspace } from '@/registry/components/editor/ink-steer-chat';

export default function InkSteerChatDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="ink-steer-chat-demo"
    >
      <InkSteerChatWorkspace
        key={resetKey}
        onReset={() => setResetKey((current) => current + 1)}
      />
    </div>
  );
}
