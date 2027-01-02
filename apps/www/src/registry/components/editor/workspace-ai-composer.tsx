'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  FileTextIcon,
  GlobeIcon,
  ListPlusIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
  SquareIcon,
} from 'lucide-react';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import { PromptQueueRail } from '@/registry/components/editor/prompt-queue';
import { WorkspaceAiComposerToolsPopover } from '@/registry/components/editor/workspace-ai-composer-tools';
import {
  CapabilityBadge,
  PageChip,
} from '@/registry/components/editor/workspace-ai-controls';
import type { WorkspaceAiDrawerController } from '@/registry/components/editor/workspace-ai-drawer-controller';
import {
  ATTACHMENT_ACCEPT,
  getApprovalModes,
  getModeCopy,
  toggleId,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import { APPROVAL_MODE_LABELS } from '@/registry/components/editor/workspace-ai-drawer-shell';

export function WorkspaceAiComposer({
  drawer,
  modeBar,
  starters,
}: {
  drawer: WorkspaceAiDrawerController;
  modeBar: React.ReactNode;
  starters: React.ReactNode;
}) {
  const queueEditing = drawer.promptQueue.editingId !== null;
  const terms = workspaceEntityTerms(drawer.entityLabel);
  const approvalModes = getApprovalModes(drawer.entityLabel);
  const modeCopy = getModeCopy(drawer.entityLabel);
  const {
    activeAttached,
    activeMode,
    activeModeOption,
    activeModel,
    activePage,
    activePageId,
    activeSkillIds,
    activeSkills,
    addFiles,
    agentName,
    approvalMode,
    attachedPageIds,
    attachments,
    busy,
    capability,
    demoBadge,
    draft,
    fileInputRef,
    forkError,
    hero,
    hideActivePageChip,
    jumpToCite,
    layoutMode,
    model,
    models,
    pageById,
    promptCommands,
    promptEditorRef,
    promptQueue,
    promptSkills,
    promptSources,
    removeAttachment,
    selectModel,
    setActiveMode,
    setActiveSkillIds,
    setApprovalMode,
    setAttachedPageIds,
    setDetachedPageId,
    setDraft,
    setSkillIds,
    setWebSearch,
    skillIds,
    stop,
    threadsOpen,
    webSearch,
    webSearchDenied,
  } = drawer;

  const modelTriggerLabel =
    model === 'auto' && (activeModel?.label ?? 'Auto') === 'Auto'
      ? 'Auto model'
      : (activeModel?.label ?? model);

  return (
    <>
      <form
        className={cn(
          'flex min-w-0 shrink-0 flex-col gap-1.5 px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]',
          layoutMode === 'fullscreen' && 'mx-auto w-full max-w-3xl'
        )}
        onSubmit={promptQueue.onSubmit}
      >
        <PromptQueueRail {...promptQueue.railProps} />
        {capability.reason && (
          <p
            className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-400"
            data-workspace-ai-clamp=""
          >
            {capability.reason}
          </p>
        )}
        {forkError && !threadsOpen && (
          <p
            className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
            data-workspace-ai-fork-error=""
            role="alert"
          >
            {forkError}
          </p>
        )}
        <input
          accept={ATTACHMENT_ACCEPT}
          className="hidden"
          data-workspace-ai-file-input=""
          multiple
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = '';
          }}
          ref={fileInputRef}
          tabIndex={-1}
          type="file"
        />
        <div
          className="@container relative flex min-w-0 flex-col rounded-xl border border-border/80 bg-background p-2 shadow-xs transition-colors focus-within:border-foreground/50"
          data-slot="workspace-ai-composer-card"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {activeModeOption && (
              <PageChip
                data-workspace-ai-active-mode={activeModeOption.value}
                icon={
                  <span className="flex shrink-0 text-muted-foreground [&_svg]:size-3">
                    {activeModeOption.icon}
                  </span>
                }
                onRemove={() => setActiveMode(null)}
                removeLabel={`Turn off ${activeModeOption.label}`}
              >
                {activeModeOption.label}
              </PageChip>
            )}
            {hideActivePageChip ? null : activeAttached && activePage ? (
              <PageChip
                data-workspace-ai-active-chip=""
                onRemove={() => setDetachedPageId(activePageId)}
                removeLabel={`Remove active ${terms.singular}`}
              >
                {activePage.title}
              </PageChip>
            ) : (
              <button
                className="min-h-10 max-w-full truncate rounded-md border border-dashed px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted md:min-h-0 md:px-1.5 md:py-0.5 pointer-coarse:min-h-10 pointer-coarse:px-2.5"
                data-workspace-ai-reattach=""
                onClick={() => setDetachedPageId(null)}
                type="button"
              >
                + {activePage?.title ?? `Active ${terms.singular}`}
              </button>
            )}
            {!hideActivePageChip && <CapabilityBadge {...capability} />}
            {attachedPageIds.flatMap((id) => {
              const page = pageById(id);

              return page ? (
                <PageChip
                  data-workspace-ai-attached={id}
                  key={id}
                  onRemove={() =>
                    setAttachedPageIds(
                      attachedPageIds.filter((item) => item !== id)
                    )
                  }
                  removeLabel={`Remove ${page.title}`}
                >
                  @{page.title}
                </PageChip>
              ) : (
                []
              );
            })}
            {skillIds.flatMap((id) => {
              const page = pageById(id);

              return page ? (
                <PageChip
                  data-workspace-ai-skill={id}
                  icon={
                    <ScrollTextIcon className="size-3 shrink-0 text-muted-foreground" />
                  }
                  key={id}
                  onRemove={() =>
                    setSkillIds(skillIds.filter((item) => item !== id))
                  }
                  removeLabel={`Remove ${page.title}`}
                >
                  {page.trigger ?? page.title}
                </PageChip>
              ) : (
                []
              );
            })}
            {activeSkills.map((skill) => (
              <PageChip
                data-workspace-ai-active-skill={skill.id}
                icon={
                  <PlateAiIcon
                    className="size-3 shrink-0 text-muted-foreground"
                    still
                  />
                }
                key={skill.id}
                onRemove={() =>
                  setActiveSkillIds(toggleId(activeSkillIds, skill.id))
                }
                removeLabel={`Remove ${skill.label}`}
              >
                {skill.label}
              </PageChip>
            ))}
            {attachments.map((attachment) => (
              <PageChip
                data-workspace-ai-attachment={attachment.id}
                icon={
                  attachment.previewUrl ? (
                    <span
                      aria-hidden
                      className="size-4 shrink-0 rounded-sm bg-muted bg-cover bg-center"
                      style={{
                        backgroundImage: `url("${attachment.previewUrl}")`,
                      }}
                    />
                  ) : (
                    <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
                  )
                }
                key={attachment.id}
                onRemove={() => removeAttachment(attachment)}
                removeLabel={`Remove ${attachment.name}`}
                title={attachment.name}
                truncate={false}
              >
                <MiddleTruncate title="">{attachment.name}</MiddleTruncate>
              </PageChip>
            ))}
            {webSearch && !webSearchDenied && (
              <PageChip
                data-workspace-ai-web-search-pill=""
                icon={
                  <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
                }
                onRemove={() => setWebSearch(false)}
                removeLabel="Turn off web search"
              >
                Web search
              </PageChip>
            )}
          </div>
          <div className="min-w-0" data-workspace-ai-composer="">
            <PromptEditor
              aria-label={`Message ${agentName}`}
              className="max-h-40 min-h-11 overflow-y-auto px-1 py-2 text-base md:text-sm [@media(pointer:coarse)]:text-base"
              commands={promptCommands}
              markdownReveal
              menuPlacement="top"
              onChange={setDraft}
              onFiles={addFiles}
              onJumpToCite={jumpToCite}
              onKeyDown={promptQueue.onKeyDown}
              placeholder={
                busy
                  ? 'Queue a follow-up, or ⌘↵ to steer…'
                  : activeMode
                    ? modeCopy[activeMode].placeholder
                    : `Ask, type @ for ${terms.plural}, / for skills…`
              }
              ref={promptEditorRef}
              skills={promptSkills}
              sources={promptSources}
              value={draft}
            />
          </div>
          <div className="flex min-w-0 items-center gap-0.5 md:gap-1">
            <WorkspaceAiComposerToolsPopover drawer={drawer} />
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger>
                <button
                  aria-label="Approval mode"
                  className="flex h-10 min-h-10 min-w-0 items-center justify-center gap-1 rounded-md px-1 text-xs font-medium text-foreground/90 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 md:h-7 md:min-h-0 md:px-1.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-1.5"
                  data-value={approvalMode}
                  data-workspace-ai-approval-select=""
                  title={APPROVAL_MODE_LABELS[approvalMode]}
                  type="button"
                >
                  <ShieldCheckIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    {APPROVAL_MODE_LABELS[approvalMode]}
                  </span>
                  <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="w-72 max-w-[calc(100vw-2rem)] p-1"
                side="top"
                sideOffset={6}
              >
                <DropdownMenuLabel className="px-2 py-1 text-xs font-medium text-muted-foreground">
                  Approval mode
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  onValueChange={(next) => {
                    const mode = approvalModes.find(
                      (item) => item.value === next
                    );

                    if (mode) setApprovalMode(mode.value);
                  }}
                  value={approvalMode}
                >
                  {approvalModes.map((mode) => (
                    <DropdownMenuRadioItem
                      className="items-start py-1.5"
                      data-workspace-ai-approval-option={mode.value}
                      key={mode.value}
                      value={mode.value}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="leading-snug font-medium">
                          {APPROVAL_MODE_LABELS[mode.value]}
                        </span>
                        <span className="text-xs leading-snug text-muted-foreground">
                          {mode.description}
                        </span>
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <div className="ms-auto flex shrink-0 items-center gap-0.5 md:gap-1">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger>
                  <button
                    aria-label="Select model"
                    className="flex h-10 min-h-10 min-w-0 items-center justify-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 md:h-7 md:min-h-0 md:px-1.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-1.5"
                    data-value={model}
                    data-workspace-ai-model-select=""
                    type="button"
                  >
                    <span className="max-w-[6.5rem] truncate">
                      {modelTriggerLabel}
                    </span>
                    <ChevronDownIcon className="size-3 shrink-0" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-64 max-w-[calc(100vw-2rem)] p-1"
                  side="top"
                  sideOffset={6}
                >
                  <DropdownMenuLabel className="px-2 py-1 text-xs font-medium text-muted-foreground">
                    Model
                  </DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    onValueChange={selectModel}
                    value={model}
                  >
                    {models.map((option) => (
                      <DropdownMenuRadioItem
                        className="items-start py-1.5"
                        data-workspace-ai-model-option={option.id}
                        key={option.id}
                        value={option.id}
                      >
                        <span className="flex min-w-0 flex-col">
                          <span className="leading-snug font-medium">
                            {option.label}
                          </span>
                          <span className="text-xs leading-snug text-muted-foreground">
                            {option.description}
                          </span>
                        </span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              {queueEditing && (
                <Button
                  className="h-10 min-h-10 px-2.5 text-muted-foreground md:h-7 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-2.5"
                  data-workspace-ai-queue-cancel-edit=""
                  onClick={promptQueue.cancelEdit}
                  size="xs"
                  title="Stop editing the queued message"
                  type="button"
                  variant="ghost"
                >
                  Cancel
                </Button>
              )}
              {busy && !queueEditing && promptQueue.hasDraft && (
                <Button
                  className="h-10 min-h-10 px-2.5 text-muted-foreground md:h-7 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-2.5"
                  data-workspace-ai-steer=""
                  onClick={promptQueue.steerDraft}
                  size="xs"
                  title="Stop the reply and send this now (⌘↵)"
                  type="button"
                  variant="ghost"
                >
                  Steer
                </Button>
              )}
              {busy && !queueEditing && (
                <Button
                  aria-label="Stop"
                  className={cn(
                    'size-10 min-h-10 min-w-10 rounded-full md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10',
                    !promptQueue.hasDraft && 'bg-clip-border'
                  )}
                  data-workspace-ai-stop=""
                  onClick={() => {
                    promptQueue.pause();
                    stop();
                  }}
                  size="icon"
                  type="button"
                  variant={promptQueue.hasDraft ? 'outline' : 'default'}
                >
                  <SquareIcon className="size-3 fill-current" />
                </Button>
              )}
              {(queueEditing || !busy || promptQueue.hasDraft) && (
                <Button
                  aria-label={
                    queueEditing
                      ? 'Save queued message'
                      : busy
                        ? 'Queue message'
                        : 'Send'
                  }
                  className="size-10 min-h-10 min-w-10 rounded-full bg-clip-border md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10"
                  data-workspace-ai-send={
                    queueEditing ? 'save' : busy ? 'queue' : 'send'
                  }
                  disabled={
                    !queueEditing &&
                    !busy &&
                    (!promptQueue.hasDraft || promptQueue.sending)
                  }
                  size="icon"
                  title={
                    busy && !queueEditing ? 'Queue message (↵)' : undefined
                  }
                  type="submit"
                >
                  {queueEditing ? (
                    <CheckIcon />
                  ) : busy ? (
                    <ListPlusIcon />
                  ) : (
                    <ArrowUpIcon />
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>
        {demoBadge && (
          <div
            className="text-center text-xs text-muted-foreground"
            data-workspace-ai-demo-badge=""
          >
            {demoBadge}
          </div>
        )}
      </form>
      {hero && (
        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3 pt-2 pb-4">
          {modeBar}
          <div
            className="flex min-w-0 flex-wrap content-start justify-center gap-1.5"
            data-slot="workspace-ai-starters"
          >
            {starters}
          </div>
        </div>
      )}
    </>
  );
}
