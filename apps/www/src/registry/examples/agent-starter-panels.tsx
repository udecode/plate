'use client';

import { cn } from 'cn';
import { FileTextIcon, SearchIcon, UsersIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { AgentArtifactWorkspace } from '@/registry/components/editor/agent-artifact-workspace';
import { AgentCanvasWorkspace } from '@/registry/components/editor/agent-canvas';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  AgentAccessSettingsPanel,
  WorkspaceAiDrawer,
} from '@/registry/components/editor/workspace-ai-drawer';
import { AGENT_CANVAS_THREAD } from '@/registry/examples/values/agent-canvas-presets';
import {
  CHAT_DOC_ARTIFACTS,
  CHAT_DOC_MESSAGES,
  CHAT_DOC_REVIEW_COMMENTS,
  CHAT_DOC_STARTER,
  CHAT_DOC_USERS,
  scriptChatDocTurn,
} from '@/registry/examples/values/chat-doc-artifact-presets';
import {
  AGENT_ID,
  createInitialGrants,
  DOC_VALUES,
  INITIAL_SETTINGS,
  INITIAL_TASKS,
  OWNER,
  OWNER_ID,
  SPACE_ID,
  streamWorkspaceAiReply,
  WORKSPACE_MEMBERS,
  WORKSPACE_PAGES,
  WORKSPACE_USERS,
  type WorkspaceDocId,
} from '@/registry/examples/values/workspace-ai-chat-value';

const WORKSPACE_AI_PLUGINS = [...BasicNodesKit, ...SuggestionKit];

const WORKSPACE_AI_DOCS: ReadonlyArray<{ id: WorkspaceDocId; title: string }> =
  [
    { id: 'q4-launch', title: 'Q4 Product Launch' },
    { id: 'pricing-faq', title: 'Pricing FAQ' },
  ];

const isDocId = (pageId: string): pageId is WorkspaceDocId =>
  WORKSPACE_AI_DOCS.some((doc) => doc.id === pageId);

export function AgentCanvasPanel() {
  return (
    <div
      className="h-full min-h-0 w-full overflow-auto rounded-xl border bg-background p-2 sm:p-4"
      data-slot="agent-canvas-demo"
    >
      <AgentCanvasWorkspace thread={AGENT_CANVAS_THREAD} />
    </div>
  );
}

export function AgentArtifactPanel() {
  return (
    <AgentArtifactWorkspace
      artifacts={CHAT_DOC_ARTIFACTS}
      className="h-full min-h-0 rounded-xl border shadow-xs"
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

export function WorkspaceAiChatPanel() {
  const [nowMs] = React.useState(() => Date.now());
  const [activeId, setActiveId] = React.useState<WorkspaceDocId>('q4-launch');
  const [settingsByPage, setSettingsByPage] = React.useState(INITIAL_SETTINGS);
  const [grants, setGrants] = React.useState(() => createInitialGrants(nowMs));
  const [searchOpen, setSearchOpen] = React.useState(false);

  const launchEditor = useCreateEditor({
    initialValue: DOC_VALUES['q4-launch'],
    plugins: WORKSPACE_AI_PLUGINS,
    userId: OWNER_ID,
  });
  const faqEditor = useCreateEditor({
    initialValue: DOC_VALUES['pricing-faq'],
    plugins: WORKSPACE_AI_PLUGINS,
    userId: OWNER_ID,
  });
  const editor = activeId === 'q4-launch' ? launchEditor : faqEditor;
  const access = {
    agentId: AGENT_ID,
    grants,
    nowMs,
    settingsByPage,
    spaceId: SPACE_ID,
  };
  const activeSettings = settingsByPage[activeId];

  const openPage = (pageId: string) => {
    if (isDocId(pageId)) setActiveId(pageId);
  };

  return (
    <UserDirectoryProvider initialUsers={WORKSPACE_USERS}>
      <div
        className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background"
        data-slot="workspace-ai-chat-demo"
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <span className="hidden text-sm font-semibold sm:inline">
            Northwind
          </span>
          <span className="hidden text-muted-foreground sm:inline">/</span>
          <nav aria-label="Pages" className="flex min-w-0 gap-0.5">
            {WORKSPACE_AI_DOCS.map((doc) => (
              <button
                aria-current={doc.id === activeId ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-1.5 truncate rounded-md px-2 py-1 text-sm',
                  doc.id === activeId
                    ? 'bg-muted font-medium'
                    : 'text-muted-foreground hover:bg-muted/60'
                )}
                data-workspace-doc={doc.id}
                key={doc.id}
                onClick={() => setActiveId(doc.id)}
                type="button"
              >
                <FileTextIcon className="size-3.5 shrink-0" />
                {doc.title}
              </button>
            ))}
          </nav>
          <div className="ms-auto flex items-center gap-1.5">
            <Button
              className="text-muted-foreground"
              data-workspace-ai-search-trigger=""
              onClick={() => setSearchOpen(true)}
              size="sm"
              variant="outline"
            >
              <SearchIcon />
              <span className="hidden md:inline">Search or ask</span>
              <kbd className="hidden text-[11px] md:inline">⌘⇧K</kbd>
            </Button>
            <Popover>
              <PopoverTrigger asChild>
                <Button data-workspace-ai-share-trigger="" size="sm">
                  <UsersIcon />
                  <span className="hidden sm:inline">Share · Agent access</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-[22rem]">
                {activeSettings && (
                  <AgentAccessSettingsPanel
                    actor={OWNER}
                    agentId={AGENT_ID}
                    grants={grants}
                    nowMs={nowMs}
                    onGrantsChange={(next) => setGrants([...next])}
                    onSettingsChange={(next) =>
                      setSettingsByPage({
                        ...settingsByPage,
                        [next.pageId]: next,
                      })
                    }
                    settings={activeSettings}
                  />
                )}
              </PopoverContent>
            </Popover>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1">
          <EditorRoot editor={editor} key={activeId}>
            <section className="flex min-w-0 flex-1 flex-col">
              <SuggestionReviewBar />
              <EditorContainer className="flex-1 bg-background">
                <Editor
                  aria-label={
                    WORKSPACE_AI_DOCS.find((doc) => doc.id === activeId)?.title
                  }
                  className="mx-auto max-w-2xl px-6 pt-8 pb-24 text-[16px] leading-[1.7] sm:px-10 [&_h1]:mb-4 [&_h1]:text-3xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_p]:mb-3"
                  variant="none"
                />
              </EditorContainer>
            </section>
          </EditorRoot>
          <WorkspaceAiDrawer
            access={access}
            activePageId={activeId}
            className="max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-10"
            defaultInstructionPageIds={['launch-voice']}
            defaultPages={WORKSPACE_PAGES}
            defaultSkillPageIds={['risk-review']}
            defaultTasks={INITIAL_TASKS}
            editor={editor}
            members={WORKSPACE_MEMBERS}
            onOpenPage={openPage}
            onSearchOpenChange={setSearchOpen}
            respond={streamWorkspaceAiReply}
            searchOpen={searchOpen}
          />
        </div>
      </div>
    </UserDirectoryProvider>
  );
}
