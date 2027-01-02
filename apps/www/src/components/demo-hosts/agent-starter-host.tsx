'use client';

import {
  ChevronDownIcon,
  FileTextIcon,
  LayoutGridIcon,
  PanelRightIcon,
} from 'lucide-react';
import { usePathname } from 'next/navigation';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { AgentArtifactWorkspace } from '@/registry/components/editor/agent-artifact-workspace';
import { AgentCanvasWorkspace } from '@/registry/components/editor/agent-canvas';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { AgentStarterDemo } from '@/registry/examples/agent-starter-demo';
import { AGENT_CANVAS_THREAD } from '@/registry/examples/values/agent-canvas-presets';
import {
  CHAT_DOC_ARTIFACTS,
  CHAT_DOC_MESSAGES,
  CHAT_DOC_REVIEW_COMMENTS,
  CHAT_DOC_STARTER,
  CHAT_DOC_USERS,
  scriptChatDocTurn,
} from '@/registry/examples/values/chat-doc-artifact-presets';

import { WorkspaceAiChatPanel } from './workspace-ai-chat-panel';

export type AgentStarterTab =
  | 'artifact'
  | 'canvas'
  | 'starter'
  | 'workspace-ai';

const AGENT_VIEWS: ReadonlyArray<{
  description: string;
  icon: React.ReactNode;
  id: AgentStarterTab;
  label: string;
}> = [
  {
    description: 'Q3 launch chat, ask-user cards, and Docs/Board/Ink/Table',
    icon: <PlateAiIcon className="size-3.5 shrink-0" />,
    id: 'starter',
    label: 'Agent starter',
  },
  {
    description: 'Ledger, Timeline, Chart, Pivot & board fairies',
    icon: <LayoutGridIcon className="size-3.5 shrink-0" />,
    id: 'canvas',
    label: 'Canvas & views',
  },
  {
    description: 'Quote-to-diff & Docs/Plans/Code turn rewind',
    icon: <FileTextIcon className="size-3.5 shrink-0" />,
    id: 'artifact',
    label: 'Doc artifacts',
  },
  {
    description: 'Docked active-page AI drawer & access clamps',
    icon: <PanelRightIcon className="size-3.5 shrink-0" />,
    id: 'workspace-ai',
    label: 'Page AI drawer',
  },
];

function AgentCanvasPanel() {
  return (
    <div
      className="h-full min-h-0 w-full overflow-auto rounded-xl border bg-background p-2 in-data-[block-preview]:rounded-none in-data-[block-preview]:border-0 sm:p-4"
      data-slot="agent-canvas-demo"
    >
      <AgentCanvasWorkspace thread={AGENT_CANVAS_THREAD} />
    </div>
  );
}

function AgentArtifactPanel() {
  return (
    <AgentArtifactWorkspace
      artifacts={CHAT_DOC_ARTIFACTS}
      className="h-full min-h-0 rounded-xl border shadow-xs in-data-[block-preview]:rounded-none in-data-[block-preview]:border-0 in-data-[block-preview]:shadow-none"
      defaultTier="supervised"
      initialComposer={CHAT_DOC_STARTER}
      initialMessages={CHAT_DOC_MESSAGES}
      onSubmitTurn={scriptChatDocTurn}
      reviewComments={CHAT_DOC_REVIEW_COMMENTS}
      submitLabel="Stream rewrite"
      title="Workspace Sync launch"
      users={CHAT_DOC_USERS}
    />
  );
}

export default function AgentStarterHost({
  defaultTab = 'starter',
}: {
  defaultTab?: AgentStarterTab;
}) {
  const pathname = usePathname();
  const hideHostHeader = pathname?.startsWith('/view/') ?? false;
  const [tab, setTab] = React.useState<AgentStarterTab>(defaultTab);
  const activeView =
    AGENT_VIEWS.find((item) => item.id === tab) ?? AGENT_VIEWS[0];

  return (
    <div className="flex h-full min-h-[560px] w-full flex-col gap-1.5 p-2 in-data-[block-preview]:min-h-0 in-data-[block-preview]:gap-0 in-data-[block-preview]:p-0 sm:p-3 in-data-[block-preview]:sm:p-0">
      {hideHostHeader ? null : (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/20 px-2.5 py-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={`Switch agent view: ${activeView.label}`}
                className="h-7 gap-1.5 px-2 text-xs font-medium shadow-none pointer-coarse:h-9 pointer-coarse:px-3"
                data-slot="agent-starter-view-trigger"
                size="sm"
                type="button"
                variant="outline"
              >
                {activeView.icon}
                <span>{activeView.label}</span>
                <ChevronDownIcon className="size-3 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuRadioGroup
                value={tab}
                onValueChange={(value) => {
                  const next = AGENT_VIEWS.find((item) => item.id === value);

                  if (next) setTab(next.id);
                }}
              >
                {AGENT_VIEWS.map((item) => (
                  <DropdownMenuRadioItem
                    className="items-start py-2 text-xs"
                    data-agent-tab={item.id}
                    key={item.id}
                    value={item.id}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 font-medium">
                        {item.icon}
                        {item.label}
                      </span>
                      <span className="mt-0.5 block text-pretty text-muted-foreground">
                        {item.description}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <span className="shrink-0 text-xs text-muted-foreground">
            {AGENT_VIEWS.length} views
          </span>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        {tab === 'starter' ? (
          <div className="flex min-h-0 flex-1 flex-col *:min-h-0! *:p-0! in-data-[block-preview]:**:data-[slot=agent-starter]:rounded-none in-data-[block-preview]:**:data-[slot=agent-starter]:border-0">
            <AgentStarterDemo />
          </div>
        ) : tab === 'canvas' ? (
          <AgentCanvasPanel />
        ) : tab === 'artifact' ? (
          <AgentArtifactPanel />
        ) : (
          <WorkspaceAiChatPanel />
        )}
      </div>
    </div>
  );
}
