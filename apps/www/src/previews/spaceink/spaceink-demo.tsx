'use client';

import * as React from 'react';

import { SpaceInkWorkbench } from './spaceink-workbench';

export default function SpaceInkDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <SpaceInkWorkbench
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}
