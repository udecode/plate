'use client';

import { cn } from 'cn';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronsRightIcon,
  EyeOffIcon,
  GitForkIcon,
  Link2Icon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PencilIcon,
  PictureInPicture2Icon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  ShareIcon,
  SquarePenIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { ThreadBranchTree } from '@/registry/components/editor/agent-memory';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { LAYOUT_MODES } from '@/registry/components/editor/workspace-ai-controls';
import type { WorkspaceAiDrawerController } from '@/registry/components/editor/workspace-ai-drawer-controller';
import {
  formatAge,
  formatUpdated,
} from '@/registry/components/editor/workspace-ai-drawer-model';

const HEADER_GHOST_HOVER_CLASS =
  'hover:bg-transparent hover:text-muted-foreground dark:hover:bg-transparent md:[@media(hover:hover)]:[[data-header-hover]_&]:hover:bg-muted md:[@media(hover:hover)]:[[data-header-hover]_&]:hover:text-foreground md:[@media(hover:hover)]:[[data-header-hover]_&]:dark:hover:bg-muted/50';

export function WorkspaceAiHeader({
  drawer,
}: {
  drawer: WorkspaceAiDrawerController;
}) {
  const {
    activeThread,
    archivedThreads,
    branches,
    busy,
    copyThreadLink,
    deleteThread,
    embedded,
    ephemeral,
    forkBranch,
    forkError,
    hasMessages,
    headerLeading,
    incognito,
    layoutMode,
    linkCopy,
    listNowMs,
    newChat,
    onLayoutModeChange,
    onOpenChange,
    openView,
    renameInputRef,
    renameThread,
    renaming,
    selectBranch,
    selectThread,
    setIncognito,
    setListNowMs,
    setOpen,
    setRenaming,
    setShowArchived,
    setThreadQuery,
    setThreadsOpen,
    shareThread,
    showArchived,
    shownArchived,
    threadGroups,
    threadQuery,
    threadSaved,
    threadsOpen,
    toggleArchive,
    togglePin,
    view,
  } = drawer;
  const pointerOriginRef = React.useRef<{ x: number; y: number } | null>(null);
  const [headerHover, setHeaderHover] = React.useState(false);
  const [narrowMenu, setNarrowMenu] = React.useState(false);

  return (
    <header
      className="flex min-h-12 min-w-0 shrink-0 items-center gap-0.5 overflow-hidden border-b border-border/60 px-1.5 pt-[env(safe-area-inset-top)] md:h-11 md:min-h-0 md:gap-1 md:px-2 pointer-coarse:min-h-12"
      data-header-hover={headerHover ? '' : undefined}
      onPointerDown={(event) => {
        if (event.pointerType !== 'mouse') {
          pointerOriginRef.current = null;
          setHeaderHover(false);
        }
      }}
      onPointerLeave={() => {
        pointerOriginRef.current = null;
        setHeaderHover(false);
      }}
      onPointerMove={(event) => {
        if (event.pointerType !== 'mouse') return;

        const origin = pointerOriginRef.current;

        if (!origin) {
          pointerOriginRef.current = { x: event.clientX, y: event.clientY };

          return;
        }
        if (
          !headerHover &&
          Math.hypot(event.clientX - origin.x, event.clientY - origin.y) >= 4
        ) {
          setHeaderHover(true);
        }
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.5 md:gap-1">
        {headerLeading}
        <Button
          aria-label={view === 'chat' ? 'Workspace tools' : 'Back to chat'}
          aria-pressed={view !== 'chat'}
          className={cn(
            'extend-touch-target size-10 min-h-10 min-w-10 shrink-0 bg-clip-border text-muted-foreground md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10',
            view === 'chat'
              ? HEADER_GHOST_HOVER_CLASS
              : 'bg-muted text-foreground hover:bg-muted hover:text-foreground dark:hover:bg-muted'
          )}
          data-workspace-ai-tab={view === 'chat' ? undefined : 'chat'}
          data-workspace-ai-tools-toggle=""
          onClick={() => openView(view === 'chat' ? 'memory' : 'chat')}
          size="icon-sm"
          title={
            view === 'chat' ? 'Personalize, skills, and tasks' : 'Back to chat'
          }
          variant="ghost"
        >
          <PlateAiIcon state={busy ? 'thinking' : 'idle'} />
        </Button>
        {view !== 'chat' ? (
          <span className="min-w-0 truncate px-1.5 text-sm font-medium">
            Workspace tools
          </span>
        ) : activeThread && renaming === activeThread.id ? (
          <input
            aria-label="Chat title"
            className="h-10 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 md:h-7 md:text-sm pointer-coarse:h-10 pointer-coarse:text-base"
            data-workspace-ai-rename-input=""
            defaultValue={activeThread.title ?? ''}
            key={activeThread.id}
            onBlur={(event) =>
              renameThread(activeThread.id, event.currentTarget.value)
            }
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                renameThread(activeThread.id, event.currentTarget.value);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setRenaming(null);
              }
            }}
            placeholder="New chat"
            ref={renameInputRef}
          />
        ) : (
          <Popover
            onOpenChange={(next) => {
              setThreadsOpen(next);
              if (next) setListNowMs(Date.now());
              else {
                setThreadQuery('');
                setShowArchived(false);
              }
            }}
            open={threadsOpen}
          >
            <PopoverTrigger asChild>
              <button
                className="flex min-h-10 max-w-full min-w-0 items-center gap-1 overflow-hidden rounded-md px-1.5 py-1 text-sm font-medium aria-expanded:bg-muted data-[popup-open]:bg-muted md:min-h-0 pointer-coarse:min-h-10 md:[@media(hover:hover)]:[[data-header-hover]_&]:hover:bg-muted"
                data-workspace-ai-thread-switcher=""
                type="button"
              >
                <span className="truncate">
                  {activeThread?.title ?? 'New chat'}
                </span>
                {branches.length > 1 && (
                  <GitForkIcon className="size-3 shrink-0 text-muted-foreground" />
                )}
                <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="flex max-h-[min(28rem,70vh)] w-72 max-w-[calc(100vw-2rem)] flex-col p-0"
              data-slot="workspace-ai-thread-menu"
            >
              <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-2.5">
                <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <input
                  aria-label="Search chats"
                  className="h-9 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"
                  data-workspace-ai-thread-search=""
                  onChange={(event) => setThreadQuery(event.target.value)}
                  placeholder="Search chats..."
                  value={threadQuery}
                />
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-1">
                {showArchived ? (
                  <>
                    <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                      Archived
                    </p>
                    {shownArchived.length === 0 && (
                      <p className="px-2 py-1.5 text-sm text-muted-foreground">
                        No archived chats
                      </p>
                    )}
                    {shownArchived.map((thread) => (
                      <div
                        className="group/thread flex min-w-0 items-center gap-1 rounded-sm pe-1 hover:bg-muted"
                        data-workspace-ai-archived-thread={thread.id}
                        key={thread.id}
                      >
                        <button
                          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-start text-sm"
                          onClick={() => selectThread(thread.id)}
                          type="button"
                        >
                          <ArchiveIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="flex-1 truncate">
                            {thread.title ?? 'New chat'}
                          </span>
                        </button>
                        <Button
                          aria-label={`Unarchive ${thread.title ?? 'chat'}`}
                          className="size-6 text-muted-foreground"
                          onClick={() => toggleArchive(thread.id)}
                          size="icon-sm"
                          title="Unarchive"
                          variant="ghost"
                        >
                          <ArchiveRestoreIcon />
                        </Button>
                        <Button
                          aria-label={`Delete ${thread.title ?? 'chat'}`}
                          className="size-6 text-muted-foreground hover:text-destructive"
                          onClick={() => deleteThread(thread.id)}
                          size="icon-sm"
                          title="Delete"
                          variant="ghost"
                        >
                          <Trash2Icon />
                        </Button>
                      </div>
                    ))}
                  </>
                ) : (
                  <>
                    {threadGroups.length === 0 && (
                      <p className="px-2 py-1.5 text-sm text-muted-foreground">
                        No matching chats
                      </p>
                    )}
                    {threadGroups.map((group) => (
                      <div className="flex flex-col" key={group.label}>
                        <p className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                          {group.label}
                        </p>
                        {group.threads.map((thread) => (
                          <button
                            aria-current={
                              thread.id === activeThread?.id
                                ? 'true'
                                : undefined
                            }
                            className={cn(
                              'flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted',
                              thread.id === activeThread?.id && 'bg-muted/70'
                            )}
                            data-workspace-ai-thread-option={thread.id}
                            key={thread.id}
                            onClick={() => selectThread(thread.id)}
                            type="button"
                          >
                            {thread.pinnedAtMs ? (
                              <PinIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            ) : (
                              <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <span className="flex-1 truncate">
                              {thread.title ?? 'New chat'}
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                              {formatAge(
                                thread.updatedAtMs ?? listNowMs,
                                listNowMs
                              )}
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                    {activeThread && branches.length > 1 && (
                      <ThreadBranchTree
                        activeBranchId={activeThread.activeBranchId}
                        branches={branches}
                        className="mt-1 border-t border-border/60 px-1 pt-2"
                        incognito={ephemeral}
                        onSelectBranch={(branchId) => {
                          selectBranch(branchId);
                          setThreadsOpen(false);
                        }}
                      />
                    )}
                  </>
                )}
                {forkError && (
                  <p
                    className="px-2 py-1 text-xs text-destructive"
                    role="alert"
                  >
                    {forkError}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 flex-col border-t border-border/60 p-1">
                {!showArchived && (
                  <>
                    <button
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
                      data-workspace-ai-fork-branch=""
                      disabled={!hasMessages || busy || ephemeral}
                      onClick={forkBranch}
                      title={
                        ephemeral
                          ? 'Branches are not saved in Incognito'
                          : undefined
                      }
                      type="button"
                    >
                      <GitForkIcon className="size-3.5 text-muted-foreground" />
                      Fork branch
                    </button>
                    <button
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted"
                      data-workspace-ai-new-chat-option=""
                      onClick={newChat}
                      type="button"
                    >
                      <PlusIcon className="size-3.5 text-muted-foreground" />
                      New chat
                    </button>
                  </>
                )}
                <button
                  aria-pressed={showArchived}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted"
                  data-workspace-ai-archived-toggle=""
                  onClick={() => setShowArchived(!showArchived)}
                  type="button"
                >
                  {showArchived ? (
                    <ArrowLeftIcon className="size-3.5 text-muted-foreground" />
                  ) : (
                    <ArchiveIcon className="size-3.5 text-muted-foreground" />
                  )}
                  <span className="flex-1">
                    {showArchived ? 'Back to chats' : 'Archived chats'}
                  </span>
                  {!showArchived && archivedThreads.length > 0 && (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {archivedThreads.length}
                    </span>
                  )}
                </button>
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-0 md:gap-0.5 pointer-coarse:gap-0">
        <Button
          aria-label="New chat"
          className={cn(
            'extend-touch-target size-10 min-h-10 min-w-10 bg-clip-border text-muted-foreground md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10',
            HEADER_GHOST_HOVER_CLASS
          )}
          data-workspace-ai-new-chat=""
          onClick={newChat}
          size="icon-sm"
          title="New chat"
          variant="ghost"
        >
          <SquarePenIcon />
        </Button>
        <Button
          aria-label="Share chat"
          className={cn(
            'extend-touch-target hidden size-10 min-h-10 min-w-10 bg-clip-border text-muted-foreground sm:inline-flex md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10',
            HEADER_GHOST_HOVER_CLASS
          )}
          data-workspace-ai-share=""
          disabled={!threadSaved}
          onClick={() => activeThread && shareThread(activeThread.id)}
          size="icon-sm"
          title={
            linkCopy
              ? linkCopy.ok
                ? 'Link copied'
                : 'Copy failed'
              : 'Share chat link'
          }
          variant="ghost"
        >
          {linkCopy?.ok ? <CheckIcon /> : <ShareIcon />}
        </Button>
        {onLayoutModeChange && (
          <Button
            aria-label={
              layoutMode === 'sidebar'
                ? 'Switch to floating'
                : 'Dock to sidebar'
            }
            className={cn(
              'extend-touch-target hidden size-10 min-h-10 min-w-10 bg-clip-border text-muted-foreground sm:inline-flex md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10',
              HEADER_GHOST_HOVER_CLASS
            )}
            data-workspace-ai-layout-toggle=""
            onClick={() =>
              onLayoutModeChange(
                layoutMode === 'sidebar' ? 'floating' : 'sidebar'
              )
            }
            size="icon-sm"
            title={
              layoutMode === 'sidebar'
                ? 'Switch to floating'
                : 'Dock to sidebar'
            }
            variant="ghost"
          >
            {layoutMode === 'sidebar' ? (
              <PictureInPicture2Icon />
            ) : (
              <PanelRightIcon />
            )}
          </Button>
        )}
        <DropdownMenu
          modal={false}
          onOpenChange={(next) => {
            if (next) {
              setListNowMs(Date.now());
              setNarrowMenu(
                typeof window !== 'undefined' &&
                  Boolean(window.matchMedia?.('(max-width: 639px)').matches)
              );
            }
          }}
        >
          <DropdownMenuTrigger>
            <button
              aria-label="Chat actions"
              className="extend-touch-target flex size-10 min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 aria-expanded:bg-muted aria-expanded:text-foreground data-[popup-open]:bg-muted data-[popup-open]:text-foreground md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 [&_svg]:size-4 md:[@media(hover:hover)]:[[data-header-hover]_&]:hover:bg-muted md:[@media(hover:hover)]:[[data-header-hover]_&]:hover:text-foreground"
              data-workspace-ai-thread-actions=""
              title="More actions"
              type="button"
            >
              <MoreHorizontalIcon />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-56 max-w-[calc(100vw-2rem)]"
            sideOffset={6}
          >
            {narrowMenu && (
              <DropdownMenuItem
                data-workspace-ai-thread-action="share"
                disabled={!threadSaved}
                onSelect={() => activeThread && shareThread(activeThread.id)}
              >
                {linkCopy?.ok ? <CheckIcon /> : <ShareIcon />}
                {linkCopy?.ok ? 'Link copied' : 'Share chat'}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              data-workspace-ai-thread-action="copy-link"
              disabled={!threadSaved}
              onSelect={() =>
                activeThread && void copyThreadLink(activeThread.id)
              }
            >
              <Link2Icon />
              Copy link
            </DropdownMenuItem>
            <DropdownMenuItem
              data-workspace-ai-thread-action="pin"
              disabled={!threadSaved}
              onSelect={() => activeThread && togglePin(activeThread.id)}
            >
              {activeThread?.pinnedAtMs ? <PinOffIcon /> : <PinIcon />}
              {activeThread?.pinnedAtMs ? 'Unpin' : 'Pin'}
            </DropdownMenuItem>
            <DropdownMenuItem
              data-workspace-ai-thread-action="rename"
              disabled={!activeThread}
              finalFocus={() => renameInputRef.current?.select()}
              onSelect={() => activeThread && setRenaming(activeThread.id)}
            >
              <PencilIcon />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem
              data-workspace-ai-thread-action="archive"
              disabled={!threadSaved}
              onSelect={() => activeThread && toggleArchive(activeThread.id)}
            >
              {activeThread?.archivedAtMs ? (
                <ArchiveRestoreIcon />
              ) : (
                <ArchiveIcon />
              )}
              {activeThread?.archivedAtMs ? 'Unarchive' : 'Archive'}
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-destructive focus:text-destructive [&_svg]:text-current!"
              data-workspace-ai-thread-action="delete"
              disabled={!hasMessages}
              onSelect={() => activeThread && deleteThread(activeThread.id)}
            >
              <Trash2Icon />
              Delete
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-state={incognito ? 'on' : 'off'}
              data-workspace-ai-thread-action="incognito"
              onSelect={() => setIncognito(!incognito)}
            >
              <EyeOffIcon />
              <span className="flex-1">Incognito chat</span>
              {incognito && <CheckIcon className="ms-auto" />}
            </DropdownMenuItem>
            {onLayoutModeChange && (
              <>
                <DropdownMenuSeparator />
                {LAYOUT_MODES.map((mode) => (
                  <DropdownMenuItem
                    data-workspace-ai-layout-option={mode.value}
                    key={mode.value}
                    onSelect={() => onLayoutModeChange(mode.value)}
                  >
                    {mode.icon}
                    <span className="flex-1">{mode.label}</span>
                    {layoutMode === mode.value && (
                      <CheckIcon className="ms-auto" />
                    )}
                  </DropdownMenuItem>
                ))}
              </>
            )}
            {activeThread?.updatedAtMs !== undefined && threadSaved && (
              <>
                <DropdownMenuSeparator />
                <p
                  className="px-2 py-1.5 text-xs text-muted-foreground"
                  data-workspace-ai-thread-updated=""
                >
                  Last updated{' '}
                  {formatUpdated(activeThread.updatedAtMs, listNowMs)}
                </p>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {(!embedded || onOpenChange) && (
          <Button
            aria-label="Collapse AI panel"
            className={cn(
              'extend-touch-target size-10 min-h-10 min-w-10 bg-clip-border text-muted-foreground md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10',
              HEADER_GHOST_HOVER_CLASS
            )}
            data-workspace-ai-collapse=""
            onClick={() => setOpen(false)}
            size="icon-sm"
            title="Close panel"
            variant="ghost"
          >
            {layoutMode === 'sidebar' ? <ChevronsRightIcon /> : <XIcon />}
          </Button>
        )}
      </div>
    </header>
  );
}
