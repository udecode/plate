'use client';

import * as React from 'react';

import { WritingReplayPlayer } from '@/previews/writing-replay/writing-replay';
import { createSeededWritingReplaySession } from '@/previews/writing-replay/writing-replay-engine';

export default function WritingReplayDemo() {
  const session = React.useMemo(() => createSeededWritingReplaySession(), []);

  return <WritingReplayPlayer initialSession={session} />;
}
