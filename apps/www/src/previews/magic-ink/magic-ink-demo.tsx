'use client';

import * as React from 'react';

import { MagicInkWorkbench } from './magic-ink-workbench';

export default function MagicInkDemo() {
  const [key, setKey] = React.useState(0);

  return <MagicInkWorkbench key={key} onReset={() => setKey((n) => n + 1)} />;
}
