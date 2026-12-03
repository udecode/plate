'use client';

import { CardStudioWorkspace } from '@/registry/components/editor/card-studio';

export default function CardStudioDemo() {
  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="card-studio-demo"
    >
      <CardStudioWorkspace />
    </div>
  );
}
