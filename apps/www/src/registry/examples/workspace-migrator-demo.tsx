'use client';

import { WorkspaceMigratorWorkbench } from '@/registry/components/editor/workspace-migrator';

import { WORKSPACE_MIGRATOR_PRESETS } from './values/workspace-migrator-presets';

export default function WorkspaceMigratorDemo() {
  return (
    <div className="flex w-full flex-col" data-slot="workspace-migrator-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <WorkspaceMigratorWorkbench
          className="h-[min(700px,calc(100dvh-2rem))]"
          presets={WORKSPACE_MIGRATOR_PRESETS}
        />
      </div>
    </div>
  );
}
