'use client';

import {
  CheckIcon,
  ChevronDownIcon,
  FileTextIcon,
  LayoutGridIcon,
  PanelRightIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { AgentStarterWorkspace } from '@/registry/components/editor/agent-starter';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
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

import {
  AgentArtifactPanel,
  AgentCanvasPanel,
  WorkspaceAiChatPanel,
} from './agent-starter-panels';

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

export function AgentStarterDemo({
  defaultTab = 'starter',
}: {
  defaultTab?: AgentStarterTab;
}) {
  const [tab, setTab] = React.useState<AgentStarterTab>(defaultTab);
  const [open, setOpen] = React.useState(false);
  const [initialState] = React.useState(createDefaultStarterWorkspaceState);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const activeView =
    AGENT_VIEWS.find((item) => item.id === tab) ?? AGENT_VIEWS[0];

  React.useEffect(() => {
    if (!open) return undefined;

    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="flex h-full min-h-[560px] w-full flex-col gap-1.5 p-2 in-data-[block-preview]:min-h-0 in-data-[block-preview]:gap-0 in-data-[block-preview]:p-0 sm:p-3">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/20 px-2.5 py-1.5">
        <div className="relative" ref={menuRef}>
          <Button
            aria-expanded={open}
            aria-haspopup="menu"
            aria-label="Switch agent view"
            className="h-7 gap-1.5 px-2 text-xs font-medium shadow-none"
            data-slot="agent-starter-view-trigger"
            onClick={() => setOpen((current) => !current)}
            size="sm"
            type="button"
            variant="outline"
          >
            {activeView.icon}
            <span>{activeView.label}</span>
            <ChevronDownIcon className="size-3 text-muted-foreground" />
          </Button>
          {open && (
            <div
              className="absolute top-full left-0 z-50 mt-1 flex w-72 flex-col gap-0.5 rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
              role="menu"
            >
              {AGENT_VIEWS.map((item) => {
                const selected = item.id === tab;

                return (
                  <button
                    aria-checked={selected}
                    className="flex w-full items-start gap-2 rounded-sm px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/70"
                    data-agent-tab={item.id}
                    key={item.id}
                    onClick={() => {
                      setTab(item.id);
                      setOpen(false);
                    }}
                    role="menuitemradio"
                    type="button"
                  >
                    <span className="mt-0.5 text-muted-foreground">
                      {item.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-foreground">
                        {item.label}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        {item.description}
                      </span>
                    </span>
                    {selected && (
                      <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-foreground" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <span className="text-[11px] text-muted-foreground">
          {AGENT_VIEWS.length} views
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {tab === 'starter' ? (
          <AgentStarterWorkspace
            defaultAccess="propose"
            initialPrompt={STARTER_PROMPT}
            initialState={initialState}
            models={STARTER_MODELS}
            offlineReply={buildOfflineStarterReply}
            refSources={STARTER_REF_SOURCES}
            skills={STARTER_SKILLS}
            slots={STARTER_SLOTS}
            sources={STARTER_SOURCES}
          />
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

export default AgentStarterDemo;
