'use client';

import * as React from 'react';

import { ElementPickComposerWorkspace } from '@/previews/element-pick-composer/element-pick-composer';

export default function ElementPickComposerDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="element-pick-composer-demo"
    >
      <ElementPickComposerWorkspace
        key={resetKey}
        onReset={() => setResetKey((current) => current + 1)}
      />
    </div>
  );
}
