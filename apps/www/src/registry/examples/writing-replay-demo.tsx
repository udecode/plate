'use client';

import * as React from 'react';

import { WritingReplayPlayer } from '@/registry/components/editor/writing-replay';
import { createSeededWritingReplaySession } from '@/registry/components/editor/writing-replay-engine';

export default function WritingReplayDemo() {
  const session = React.useMemo(() => createSeededWritingReplaySession(), []);

  return <WritingReplayPlayer initialSession={session} />;
}
