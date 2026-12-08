'use client';

import { ArtifactForkRemixWorkspace } from '@/previews/artifact-fork-remix/artifact-fork-remix';

export default function ArtifactForkRemixDemo() {
  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="artifact-fork-remix-demo"
    >
      <ArtifactForkRemixWorkspace />
    </div>
  );
}
