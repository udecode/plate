'use client';

import { AgentStarterWorkspace } from '@/registry/components/editor/agent-starter';
import {
  buildOfflineStarterReply,
  createDefaultStarterWorkspaceState,
  STARTER_MODELS,
  STARTER_PROMPT,
  STARTER_REF_SOURCES,
  STARTER_SKILLS,
  STARTER_SLOTS,
  STARTER_SOURCES,
} from '@/registry/examples/values/agent-starter-presets';

export function AgentStarterDemo() {
  return (
    <div className="h-[min(760px,calc(100dvh-1rem))] min-h-[640px] w-full p-2 sm:p-3">
      <AgentStarterWorkspace
        defaultAccess="propose"
        initialPrompt={STARTER_PROMPT}
        initialState={createDefaultStarterWorkspaceState()}
        models={STARTER_MODELS}
        offlineReply={buildOfflineStarterReply}
        refSources={STARTER_REF_SOURCES}
        skills={STARTER_SKILLS}
        slots={STARTER_SLOTS}
        sources={STARTER_SOURCES}
      />
    </div>
  );
}

export default AgentStarterDemo;
