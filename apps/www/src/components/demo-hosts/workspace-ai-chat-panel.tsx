'use client';

import { FileTextIcon, SearchIcon, UsersIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useRailOverflow } from '@/hooks/use-rail-overflow';
import { cn } from '@/lib/utils';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  AgentAccessSettingsPanel,
  WorkspaceAiDrawer,
  useLocalWorkspaceAiSession,
} from '@/registry/components/editor/workspace-ai-drawer';
import { workspaceAiExtensionSlots } from '@/registry/components/editor/workspace-ai-extensions';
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
import { useIsMobile } from '@/registry/hooks/use-mobile';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

const WORKSPACE_AI_PLUGINS = [...BasicNodesKit, ...SuggestionKit];

const WORKSPACE_AI_DOCS: ReadonlyArray<{ id: WorkspaceDocId; title: string }> =
  [
    { id: 'q4-launch', title: 'Q4 Product Launch' },
    { id: 'pricing-faq', title: 'Pricing FAQ' },
  ];

const SEARCH_SHORTCUT = 'mod+shift+k';

const isDocId = (pageId: string): pageId is WorkspaceDocId =>
  WORKSPACE_AI_DOCS.some((doc) => doc.id === pageId);

export function WorkspaceAiChatPanel() {
  const [nowMs] = React.useState(() => Date.now());
  const [activeId, setActiveId] = React.useState<WorkspaceDocId>('q4-launch');
  const [settingsByPage, setSettingsByPage] = React.useState(INITIAL_SETTINGS);
  const [grants, setGrants] = React.useState(() => createInitialGrants(nowMs));
  const [searchOpen, setSearchOpen] = React.useState(false);
  // A phone drawer covers the document, so it waits closed until asked for.
  const isMobile = useIsMobile();
  const [drawerChoice, setDrawerChoice] = React.useState<boolean | null>(null);
  const pagesRef = React.useRef<HTMLElement>(null);
  const pagesOverflow = useRailOverflow(pagesRef);
  const searchShortcut = useFormatShortcut()(SEARCH_SHORTCUT);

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
  const session = useLocalWorkspaceAiSession({
    access,
    activePageId: activeId,
    defaultPages: WORKSPACE_PAGES,
    editor,
    members: WORKSPACE_MEMBERS,
    respond: streamWorkspaceAiReply,
  });

  const openPage = (pageId: string) => {
    if (isDocId(pageId)) setActiveId(pageId);
  };

  return (
    <UserDirectoryProvider initialUsers={WORKSPACE_USERS}>
      <div
        className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background in-data-[block-preview]:rounded-none in-data-[block-preview]:border-0"
        data-slot="workspace-ai-chat-demo"
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <span className="hidden shrink-0 text-sm font-semibold sm:inline">
            Northwind
          </span>
          <span className="hidden text-muted-foreground sm:inline">/</span>
          <nav
            aria-label="Pages"
            className="no-scrollbar flex min-w-0 gap-0.5 overflow-x-auto overscroll-x-contain data-[overflow=both]:mask-[linear-gradient(to_right,transparent,#000_1.5rem,#000_calc(100%-1.5rem),transparent)] data-[overflow=left]:mask-[linear-gradient(to_right,transparent,#000_1.5rem)] data-[overflow=right]:mask-[linear-gradient(to_right,#000_calc(100%-1.5rem),transparent)]"
            data-overflow={pagesOverflow}
            ref={pagesRef}
          >
            {WORKSPACE_AI_DOCS.map((doc) => (
              <button
                aria-current={doc.id === activeId ? 'page' : undefined}
                className={cn(
                  'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-9',
                  doc.id === activeId
                    ? 'bg-muted font-medium'
                    : 'text-muted-foreground hover:bg-muted/60'
                )}
                data-workspace-doc={doc.id}
                key={doc.id}
                onClick={(event) => {
                  setActiveId(doc.id);
                  event.currentTarget.scrollIntoView({
                    block: 'nearest',
                    inline: 'nearest',
                  });
                }}
                type="button"
              >
                <FileTextIcon className="size-3.5 shrink-0" />
                {doc.title}
              </button>
            ))}
          </nav>
          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            <Button
              aria-keyshortcuts={searchShortcut?.ariaKeyShortcuts}
              className="text-muted-foreground max-md:w-9 pointer-coarse:h-9"
              data-workspace-ai-search-trigger=""
              onClick={() => setSearchOpen(true)}
              size="sm"
              variant="outline"
            >
              <SearchIcon />
              <span className="max-md:sr-only">Search or ask</span>
              {searchShortcut && (
                <kbd aria-hidden className="hidden text-[11px] md:inline">
                  {searchShortcut.label}
                </kbd>
              )}
            </Button>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  className="max-sm:w-9 pointer-coarse:h-9"
                  data-workspace-ai-share-trigger=""
                  size="sm"
                >
                  <UsersIcon />
                  <span className="max-sm:sr-only">Share · Agent access</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="w-[min(22rem,var(--radix-popover-content-available-width))]"
                collisionPadding={12}
              >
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
            className="max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-10"
            defaultInstructionPageIds={['launch-voice']}
            defaultSkillPageIds={['risk-review']}
            defaultTasks={INITIAL_TASKS}
            onOpenChange={setDrawerChoice}
            onOpenPage={openPage}
            onSearchOpenChange={setSearchOpen}
            open={drawerChoice ?? !isMobile}
            searchOpen={searchOpen}
            searchShortcut={SEARCH_SHORTCUT}
            session={session}
            slots={workspaceAiExtensionSlots}
          />
        </div>
      </div>
    </UserDirectoryProvider>
  );
}
