'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  Columns2Icon,
  CopyIcon,
  FileCodeIcon,
  FileTextIcon,
  FileUpIcon,
  GitForkIcon,
  ListChecksIcon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  PrinterIcon,
  QuoteIcon,
  Share2Icon,
  Trash2Icon,
} from 'lucide-react';
import type {
  AgentArtifactKind,
  ArtifactReviewComment,
} from 'platejs/agent/artifacts';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

import { AgentArtifactWorkspaceStatic } from './agent-artifact-workspace-shell';
import {
  type AgentWorkspaceApi,
  type AgentWorkspaceShareRenderContext,
  type AgentWorkspaceSlot,
  ARTIFACT_FRAME_ID,
  type ArtifactFileFormat,
  renderSlot,
} from './agent-workspace-types';
import {
  ARTIFACT_HEADER_BUTTON,
  ARTIFACT_MENU_ICON,
  ARTIFACT_MENU_ITEM,
  ARTIFACT_MENU_LABEL,
  ArtifactHeader,
  type ArtifactMoreMenuItems,
} from './artifact-modality-shell';
import {
  ArtifactVersionPicker,
  getArtifactDesignClasses,
  projectArtifactShareSnapshot,
  readArtifactDesignRecord,
} from './artifact-ux';
import {
  useWorkspaceDerived,
  useWorkspaceHost,
  useWorkspaceState,
  useWorkspaceStore,
} from './artifact-workspace-store';
import { useUser } from './user-directory';

export const renderKindIcon = (kind: AgentArtifactKind, className: string) => {
  if (kind === 'code') return <FileCodeIcon className={className} />;
  if (kind === 'plan') return <ListChecksIcon className={className} />;
  return <FileTextIcon className={className} />;
};

export function ArtifactSwitcher({
  onSelectTab,
}: Readonly<{
  onSelectTab: (tabId: string) => void;
}>) {
  const state = useWorkspaceState();
  const { activeDoc, activeModality, allDocArtifacts, modalities } =
    useWorkspaceDerived();
  const [open, setOpen] = React.useState(false);

  const activeTitle = activeModality?.title ?? activeDoc?.title ?? '';
  const artifactModalities = modalities.filter(
    (tab) => tab.group === 'artifact'
  );
  const otherModalities = modalities.filter((tab) => tab.group !== 'artifact');
  const forkIds = new Set(state.forks.map((item) => item.id));

  const renderItem = (
    key: string,
    icon: React.ReactNode,
    label: string,
    selected: boolean,
    remix?: boolean
  ) => (
    <button
      key={key}
      aria-current={selected || undefined}
      className={ARTIFACT_MENU_ITEM}
      data-remix={remix || undefined}
      data-slot="artifact-switcher-item"
      data-state={selected ? 'on' : 'off'}
      onClick={() => {
        onSelectTab(key);
        setOpen(false);
      }}
      type="button"
    >
      <span className="grid size-4 shrink-0 place-items-center text-muted-foreground [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {selected ? <CheckIcon className="size-3.5 shrink-0" /> : null}
    </button>
  );

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={`Switch artifact: ${activeTitle}`}
          className="extend-touch-target h-9 max-w-[260px] min-w-0 shrink justify-start gap-1 px-0.5 text-xs font-medium md:h-7 md:min-w-[min(140px,100%)] md:gap-1.5 md:px-1.5 @[520px]:px-2"
          data-slot="artifact-switcher"
          size="sm"
          title={activeTitle}
          type="button"
          variant="ghost"
        >
          <span className="grid size-3.5 shrink-0 place-items-center text-muted-foreground md:size-4 [&_svg]:size-3.5">
            {activeModality
              ? activeModality.icon
              : activeDoc
                ? renderKindIcon(activeDoc.kind, 'size-3.5')
                : null}
          </span>
          <span className="min-w-0 truncate">{activeTitle}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-[min(28rem,70dvh)] w-64 gap-0 overflow-y-auto p-1.5"
        data-slot="artifact-switcher-content"
      >
        <p className={ARTIFACT_MENU_LABEL}>Artifacts</p>
        {allDocArtifacts.map((artifact) =>
          renderItem(
            artifact.id,
            renderKindIcon(artifact.kind, 'size-3.5'),
            artifact.title,
            !activeModality && artifact.id === activeDoc?.id,
            forkIds.has(artifact.id)
          )
        )}
        {artifactModalities.map((tab) =>
          renderItem(tab.id, tab.icon, tab.title, tab.id === activeModality?.id)
        )}
        {otherModalities.length > 0 ? (
          <>
            <p className={cn(ARTIFACT_MENU_LABEL, 'mt-1 border-t pt-2')}>
              Modalities
            </p>
            {otherModalities.map((tab) =>
              renderItem(
                tab.id,
                tab.icon,
                tab.title,
                tab.id === activeModality?.id
              )
            )}
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export function ArtifactSharePopover({
  onRemix,
  renderShare,
}: Readonly<{
  onRemix: () => Promise<void>;
  renderShare?: (ctx: AgentWorkspaceShareRenderContext) => React.ReactNode;
}>) {
  const store = useWorkspaceStore();
  const state = useWorkspaceState();
  const { activeDoc, activeModality, liveCheckpoint, liveDoc, tier } =
    useWorkspaceDerived();
  const { cap, persist } = useWorkspaceHost();
  if (!activeDoc || !liveDoc || (activeModality && !renderShare)) return null;

  const version = liveCheckpoint?.version ?? activeDoc.version;
  const designRecord = readArtifactDesignRecord(liveDoc, ARTIFACT_FRAME_ID);

  return (
    <Popover onOpenChange={store.setShareOpen} open={state.shareOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label="Share"
          aria-pressed={state.shareOpen}
          className="extend-touch-target size-9 gap-1.5 px-0 text-xs md:size-7 @[600px]:h-9 @[600px]:w-auto @[600px]:px-2 md:@[600px]:h-7 md:@[600px]:w-auto md:@[600px]:px-2"
          data-slot="artifact-share-trigger"
          data-state={state.shareOpen ? 'on' : 'off'}
          size="sm"
          title="Share"
          type="button"
          variant="ghost"
        >
          <Share2Icon className="size-4 md:size-3.5" />
          <span className="hidden @[600px]:inline">Share</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className={
          renderShare
            ? 'w-[min(26rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0'
            : 'flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-3 p-3'
        }
        data-slot="artifact-share-popover"
      >
        {renderShare ? (
          state.shareOpen ? (
            renderShare({
              active: activeDoc,
              activeModality,
              activeShare: state.activeShare,
              copied: state.copied,
              copyShareLink: store.copyShareLink,
              liveDoc,
              managedPolicyCap: cap,
              open: state.shareOpen,
              remix: onRemix,
              requestTier: store.requestTier,
              revokeShare: store.revokeShare,
              setOpen: store.setShareOpen,
              shareBusy: state.shareBusy,
              snapshotDocument: projectArtifactShareSnapshot(liveDoc),
              tier,
              version,
            })
          ) : null
        ) : (
          <>
            <div className="space-y-0.5">
              <p className="text-sm font-medium">Share a read-only snapshot</p>
              <p className="text-xs text-muted-foreground">
                {persist?.onShareCreate
                  ? 'Creates a read-only link. Pending suggestions and review comments stay private.'
                  : 'Pending suggestions, locks and review comments stay private.'}
              </p>
            </div>
            {state.shareOpen ? (
              <AgentArtifactWorkspaceStatic
                artifact={{
                  ...activeDoc,
                  document: projectArtifactShareSnapshot(liveDoc),
                  version,
                }}
                className={cn(
                  'max-h-56 overflow-y-auto text-xs',
                  getArtifactDesignClasses(designRecord),
                  'm-0 sm:m-0'
                )}
              />
            ) : null}
            <div className="flex items-center gap-2">
              <Button
                className="h-8 flex-1 gap-1.5 text-xs"
                data-slot="artifact-share-copy"
                disabled={state.shareBusy}
                onClick={() => void store.copyShareLink()}
                size="sm"
                type="button"
                variant="outline"
              >
                {state.copied ? (
                  <CheckIcon className="size-3.5" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
                {state.copied
                  ? 'Copied'
                  : persist?.onShareCreate
                    ? 'Create & copy link'
                    : 'Copy link'}
              </Button>
              <Button
                className="h-8 flex-1 gap-1.5 text-xs"
                data-slot="artifact-remix-trigger"
                disabled={state.shareBusy}
                onClick={() => void onRemix()}
                size="sm"
                type="button"
              >
                <GitForkIcon className="size-3.5" />
                Remix
              </Button>
            </div>
            {state.activeShare && persist?.onShareRevoke ? (
              <div
                className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs"
                data-slot="artifact-share-active"
              >
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {state.activeShare.shareId}
                </span>
                <Button
                  className="h-6 gap-1 px-2 text-xs text-destructive"
                  disabled={state.shareBusy}
                  onClick={() => void store.revokeShare()}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <Trash2Icon className="size-3" />
                  Revoke
                </Button>
              </div>
            ) : null}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function ReviewCommentButton({
  comment,
  onAttach,
}: Readonly<{
  comment: ArtifactReviewComment;
  onAttach: () => void;
}>) {
  const author = useUser(comment.authorId);

  return (
    <button
      className={cn(ARTIFACT_MENU_ITEM, 'items-start')}
      data-slot="agent-review-comment"
      onClick={onAttach}
      title={`Quote in chat: ${comment.quote}`}
      type="button"
    >
      <MessageSquareTextIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="truncate font-medium">
            {author?.name ?? comment.authorId}
          </span>
          {comment.lineStart === undefined ? null : (
            <span className="shrink-0 font-mono text-muted-foreground">
              L{comment.lineStart}
            </span>
          )}
        </span>
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {comment.body}
        </span>
      </span>
    </button>
  );
}

export function ArtifactMoreMenu({
  api,
  extraItems,
  importInputRef,
  inlineCommentsInstalled,
  isDocPane,
  moreActions,
  onAttachComment,
  onCommentCaret,
  onExport,
  onImportFile,
  openComments,
  showReviewComments,
}: Readonly<{
  api: AgentWorkspaceApi;
  extraItems?: ArtifactMoreMenuItems;
  importInputRef: React.RefObject<HTMLInputElement | null>;
  inlineCommentsInstalled: boolean;
  isDocPane: boolean;
  moreActions?: AgentWorkspaceSlot;
  onAttachComment: (comment: ArtifactReviewComment) => void;
  onCommentCaret: () => void;
  onExport: (format: ArtifactFileFormat) => void;
  onImportFile: (file: File) => void;
  openComments: readonly ArtifactReviewComment[];
  showReviewComments: boolean;
}>) {
  const store = useWorkspaceStore();
  const state = useWorkspaceState();
  const { activePreview, streaming } = useWorkspaceDerived();
  const [open, setOpen] = React.useState(false);
  const close = () => setOpen(false);
  const renderedExtraItems =
    typeof extraItems === 'function' ? extraItems({ close }) : extraItems;

  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger asChild>
          <Button
            aria-label={
              showReviewComments
                ? `More, ${openComments.length} open review comments`
                : 'More'
            }
            className="extend-touch-target relative size-9 md:size-7"
            data-slot="artifact-more-trigger"
            size="icon-sm"
            title="More"
            type="button"
            variant="ghost"
          >
            <MoreHorizontalIcon className="size-4" />
            {showReviewComments ? (
              <span
                className="absolute end-1.5 top-1.5 size-1.5 rounded-full bg-amber-500 ring-2 ring-background md:end-1 md:top-1"
                data-slot="artifact-more-badge"
              >
                <span className="sr-only">{openComments.length}</span>
              </span>
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-72 gap-0 p-1.5"
          data-slot="artifact-more-menu"
        >
          {renderedExtraItems}
          {isDocPane ? (
            <button
              className={ARTIFACT_MENU_ITEM}
              data-slot="artifact-comment-caret"
              disabled={state.paneMode !== 'edit' || activePreview !== null}
              onClick={() => {
                close();
                onCommentCaret();
              }}
              type="button"
            >
              {inlineCommentsInstalled ? (
                <MessageSquareTextIcon className={ARTIFACT_MENU_ICON} />
              ) : (
                <QuoteIcon className={ARTIFACT_MENU_ICON} />
              )}
              {inlineCommentsInstalled
                ? 'Add comment'
                : 'Comment on cursor block'}
            </button>
          ) : null}
          {showReviewComments && !activePreview ? (
            <div data-slot="agent-review-comments">
              <p className={ARTIFACT_MENU_LABEL}>
                Review comments · {openComments.length}
              </p>
              {openComments.map((comment) => (
                <ReviewCommentButton
                  key={comment.id}
                  comment={comment}
                  onAttach={() => {
                    onAttachComment(comment);
                    close();
                  }}
                />
              ))}
              <div className="my-1 h-px bg-border" />
            </div>
          ) : null}
          {isDocPane && !activePreview ? (
            <div data-slot="artifact-file-actions">
              <div className="my-1 h-px bg-border" />
              <p className={ARTIFACT_MENU_LABEL}>Export</p>
              {(
                [
                  {
                    format: 'markdown',
                    icon: <FileTextIcon className={ARTIFACT_MENU_ICON} />,
                    label: 'Export Markdown (.md)',
                  },
                  {
                    format: 'html',
                    icon: <FileCodeIcon className={ARTIFACT_MENU_ICON} />,
                    label: 'Export HTML (.html)',
                  },
                  {
                    format: 'docx',
                    icon: <FileTextIcon className={ARTIFACT_MENU_ICON} />,
                    label: 'Export Word (.docx)',
                  },
                  {
                    format: 'pdf',
                    icon: <PrinterIcon className={ARTIFACT_MENU_ICON} />,
                    label: 'Export PDF',
                  },
                ] as const
              ).map(({ format, icon, label }) => (
                <button
                  key={format}
                  className={ARTIFACT_MENU_ITEM}
                  data-format={format}
                  data-slot="artifact-export"
                  onClick={() => {
                    close();
                    onExport(format);
                  }}
                  type="button"
                >
                  {icon}
                  {label}
                </button>
              ))}
              <div className="my-1 h-px bg-border" />
              <p className={ARTIFACT_MENU_LABEL}>Import</p>
              <button
                className={ARTIFACT_MENU_ITEM}
                data-slot="artifact-import"
                disabled={streaming}
                onClick={() => {
                  close();
                  importInputRef.current?.click();
                }}
                title="Import Markdown, HTML, or Word (.docx)"
                type="button"
              >
                <FileUpIcon className={ARTIFACT_MENU_ICON} />
                Import file…
              </button>
              <div className="my-1 h-px bg-border" />
            </div>
          ) : null}
          <button
            className={ARTIFACT_MENU_ITEM}
            data-slot="artifact-layout-toggle"
            onClick={() => {
              store.setLayout(state.layout === 'split' ? 'inline' : 'split');
              close();
            }}
            type="button"
          >
            {state.layout === 'split' ? (
              <MessageSquareTextIcon className={ARTIFACT_MENU_ICON} />
            ) : (
              <Columns2Icon className={ARTIFACT_MENU_ICON} />
            )}
            {state.layout === 'split'
              ? 'Switch to inline view'
              : 'Switch to split view'}
          </button>
          {renderSlot(moreActions, api)}
        </PopoverContent>
      </Popover>
      {/* Outside the popover so closing it before the click keeps the input mounted. */}
      {isDocPane ? (
        <input
          ref={importInputRef}
          accept=".md,.markdown,.mdx,.html,.htm,.docx"
          className="hidden"
          data-slot="artifact-import-input"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onImportFile(file);
          }}
          tabIndex={-1}
          type="file"
        />
      ) : null}
    </>
  );
}

export function ArtifactInlineHeader({
  isDocPane,
  moreMenu,
  onRestore,
  switcher,
}: Readonly<{
  isDocPane: boolean;
  moreMenu: React.ReactNode;
  onRestore: (checkpointId: string) => void;
  switcher: React.ReactNode;
}>) {
  const store = useWorkspaceStore();
  const {
    activeCheckpoints,
    activeDoc,
    activePreview,
    hydratingVersion,
    liveCheckpoint,
    savedVersion,
  } = useWorkspaceDerived();

  return (
    <ArtifactHeader
      left={
        <>
          {switcher}
          {isDocPane &&
          activeDoc &&
          (activeCheckpoints.length > 0 || hydratingVersion) ? (
            <ArtifactVersionPicker
              artifactKey={activeDoc.id}
              className="extend-touch-target h-9 gap-0.5 px-0.5 md:h-7 md:gap-1 md:px-1.5 @[520px]:px-2"
              compareActive={activePreview?.compare ?? false}
              hydrating={hydratingVersion}
              liveId={liveCheckpoint?.id}
              onCompare={activePreview ? store.toggleCompare : undefined}
              onExitPreview={store.clearPreview}
              onRestore={onRestore}
              onSelect={store.previewVersion}
              onToggleBookmark={store.toggleBookmark}
              previewId={activePreview?.checkpointId ?? null}
              savedLabel={savedVersion ? `Saved v${savedVersion}` : undefined}
              versions={activeCheckpoints}
            />
          ) : null}
        </>
      }
      right={
        <>
          <Button
            className={ARTIFACT_HEADER_BUTTON}
            onClick={() => store.setLayout('split')}
            size="sm"
            type="button"
            variant="ghost"
          >
            <Columns2Icon className="size-3.5" />
            <span className="hidden @[520px]:inline">Open beside chat</span>
          </Button>
          {moreMenu}
        </>
      }
    />
  );
}
