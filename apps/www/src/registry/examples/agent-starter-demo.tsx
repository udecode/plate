'use client';

import * as React from 'react';

import { AgentStarterWorkspace } from '@/registry/components/editor/agent-starter';

import {
  buildOfflineQuestionnaireReply,
  buildOfflineStarterReply,
  createDefaultStarterWorkspaceState,
  STARTER_MODELS,
  STARTER_PRESET_PROMPTS,
  STARTER_PROMPT,
  STARTER_REF_SOURCES,
  STARTER_SKILLS,
  STARTER_SLOTS,
  STARTER_SOURCES,
} from './values/agent-starter-presets';

export function AgentStarterDemo() {
  const [initialState] = React.useState(createDefaultStarterWorkspaceState);

  return (
    <div className="flex h-full min-h-[560px] w-full flex-col p-2 in-data-[block-preview]:min-h-0 in-data-[block-preview]:p-0 sm:p-3">
      <AgentStarterWorkspace
        defaultAccess="propose"
        initialPrompt={STARTER_PROMPT}
        initialState={initialState}
        models={STARTER_MODELS}
        offlineQuestionnaireReply={buildOfflineQuestionnaireReply}
        offlineReply={buildOfflineStarterReply}
        presetPrompts={STARTER_PRESET_PROMPTS}
        refSources={STARTER_REF_SOURCES}
        skills={STARTER_SKILLS}
        slots={STARTER_SLOTS}
        sources={STARTER_SOURCES}
      />
    </div>
  );
}

export default AgentStarterDemo;
