'use client';

import * as React from 'react';

import { WorkspaceMigratorWorkbench } from '@/registry/components/editor/workspace-migrator';
import { WORKSPACE_MIGRATOR_PRESETS } from '@/registry/examples/values/workspace-migrator-presets';

export default function WorkspaceMigratorDemo() {
  return (
    <div className="flex w-full flex-col" data-slot="workspace-migrator-demo">
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col p-4">
        <WorkspaceMigratorWorkbench presets={WORKSPACE_MIGRATOR_PRESETS} />
      </div>
    </div>
  );
}
