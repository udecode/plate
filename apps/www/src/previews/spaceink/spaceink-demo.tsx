'use client';

import * as React from 'react';

import { SpaceInkWorkbench } from './spaceink-workbench';

export default function SpaceInkDemo() {
  const [key, setKey] = React.useState(0);
  return <SpaceInkWorkbench key={key} onReset={() => setKey((n) => n + 1)} />;
}
