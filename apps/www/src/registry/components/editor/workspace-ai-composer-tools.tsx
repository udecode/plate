'use client';

import { cn } from 'cn';
import {
  ArrowLeftIcon,
  AtSignIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  EyeOffIcon,
  FileTextIcon,
  GlobeIcon,
  LayoutGridIcon,
  PaperclipIcon,
  PlusIcon,
  QuoteIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ContextPageToggles } from '@/registry/components/editor/workspace-ai-controls';
import type { WorkspaceAiDrawerController } from '@/registry/components/editor/workspace-ai-drawer-controller';
import {
  plural,
  toggleId,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';

export function WorkspaceAiComposerToolsPopover({
  drawer,
}: {
  drawer: WorkspaceAiDrawerController;
}) {
  const {
    actionModes,
    activateMode,
    activeConnectorIds,
    activeMode,
    activeSkillIds,
    agentName,
    attachedPageIds,
    automations,
    connectors,
    contextGroups,
    documentPages,
    editInstructions,
    editingPage,
    editor,
    entityLabel,
    fileInputRef,
    filteredDirectives,
    hideActivePageChip,
    incognito,
    openView,
    quotePageSelection,
    setActiveSkillIds,
    setAttachedPageIds,
    setEditingPageId,
    setIncognito,
    setToolsOpen,
    setToolsView,
    setWebSearch,
    startMention,
    toggleConnector,
    toolsOpen,
    toolsView,
    webSearch,
    webSearchDenied,
  } = drawer;
  const terms = workspaceEntityTerms(entityLabel);

  return (
    <Popover
      onOpenChange={(next) => {
        setToolsOpen(next);
        if (!next) {
          setToolsView('root');
          setEditingPageId(null);
        }
      }}
      open={toolsOpen}
    >
      <PopoverTrigger asChild>
        <Button
          aria-label="Add attachments and tools"
          className="extend-touch-target relative size-10 min-h-10 min-w-10 shrink-0 rounded-full text-muted-foreground md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10"
          data-workspace-ai-context=""
          data-workspace-ai-tools-trigger=""
          size="icon"
          variant="ghost"
        >
          <PlusIcon />
          {filteredDirectives > 0 && (
            <span
              className="absolute -end-0.5 -top-0.5 size-2 rounded-full bg-amber-500"
              data-workspace-ai-filtered={filteredDirectives}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-[min(30rem,70vh)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain p-1"
        data-slot="workspace-ai-tools-menu"
        side="top"
        sideOffset={6}
      >
        {editingPage ? (
          <div className="flex flex-col gap-2 p-1">
            <span className="text-xs font-medium">{editingPage.title}</span>
            <Textarea
              aria-label={`Edit ${editingPage.title}`}
              className="min-h-32 text-xs [@media(pointer:coarse)]:text-base"
              data-workspace-ai-instructions-editor=""
              onChange={(event) =>
                editInstructions(editingPage.pageId, event.target.value)
              }
              value={editingPage.markdown}
            />
            <Button
              onClick={() => setEditingPageId(null)}
              size="xs"
              variant="outline"
            >
              Done
            </Button>
          </div>
        ) : toolsView === 'pages' ? (
          <div className="flex flex-col">
            <button
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-start text-xs font-medium text-muted-foreground hover:bg-muted"
              onClick={() => setToolsView('root')}
              type="button"
            >
              <ArrowLeftIcon className="size-3.5" />
              Mention a {terms.singular}
            </button>
            <button
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted"
              data-workspace-ai-mention-inline=""
              onClick={startMention}
              type="button"
            >
              <AtSignIcon className="size-3.5 text-muted-foreground" />
              Type @ in the message
            </button>
            <div className="-mx-1 my-1 h-px bg-border" />
            {documentPages.length === 0 && (
              <p className="p-2 text-xs text-muted-foreground">
                No other {terms.plural}.
              </p>
            )}
            {documentPages.map((page) => (
              <button
                className="flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted"
                data-workspace-ai-page-option={page.pageId}
                key={page.pageId}
                onClick={() =>
                  setAttachedPageIds(toggleId(attachedPageIds, page.pageId))
                }
                type="button"
              >
                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">{page.title}</span>
                {attachedPageIds.includes(page.pageId) && (
                  <CheckIcon className="size-3.5 shrink-0" />
                )}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-col text-sm">
            <button
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-start hover:bg-muted"
              data-workspace-ai-attach=""
              onClick={() => {
                setToolsOpen(false);
                fileInputRef.current?.click();
              }}
              type="button"
            >
              <PaperclipIcon className="size-4 text-muted-foreground" />
              Attach files or images
            </button>
            <button
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-start hover:bg-muted"
              data-workspace-ai-add-page=""
              onClick={() => setToolsView('pages')}
              type="button"
            >
              <AtSignIcon className="size-4 text-muted-foreground" />
              <span className="flex-1">Mention a {terms.singular}</span>
              <ChevronRightIcon className="size-3.5 text-muted-foreground" />
            </button>
            <div
              className={cn(
                'flex items-center gap-2 rounded-sm px-2 py-1.5',
                webSearchDenied && 'text-muted-foreground'
              )}
            >
              <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block">Web search</span>
                {webSearchDenied && (
                  <span
                    className="block text-xs"
                    data-workspace-ai-web-search-denied=""
                  >
                    Blocked by tool permissions
                  </span>
                )}
              </span>
              <Switch
                aria-label="Web search"
                checked={webSearch && !webSearchDenied}
                data-workspace-ai-web-search=""
                disabled={webSearchDenied}
                onCheckedChange={setWebSearch}
                size="sm"
              />
            </div>
            {editor && !hideActivePageChip && (
              <button
                className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-start hover:bg-muted"
                data-workspace-ai-quote-selection=""
                onClick={quotePageSelection}
                onPointerDown={(event) => event.preventDefault()}
                type="button"
              >
                <QuoteIcon className="size-4 text-muted-foreground" />
                Quote {terms.singular} selection
              </button>
            )}
            <div className="flex items-center gap-2 rounded-sm px-2 py-1.5">
              <EyeOffIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">Incognito chat</span>
              <Switch
                aria-label="Incognito chat"
                checked={incognito}
                data-workspace-ai-incognito-toggle=""
                onCheckedChange={setIncognito}
                size="sm"
              />
            </div>
            {actionModes.some((mode) => mode.value !== 'connections') && (
              <>
                <div className="-mx-1 my-1 h-px bg-border" />
                <span className="px-2 pt-1 text-xs font-medium text-muted-foreground">
                  Modes
                </span>
                {actionModes
                  .filter((mode) => mode.value !== 'connections')
                  .map((mode) => (
                    <button
                      aria-pressed={mode.value === activeMode}
                      className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-start hover:bg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                      data-workspace-ai-mode-option={mode.value}
                      key={mode.value}
                      onClick={() => {
                        activateMode(mode.value, true);
                        setToolsOpen(false);
                      }}
                      type="button"
                    >
                      {mode.icon}
                      <span className="min-w-0 flex-1 truncate">
                        {mode.label}
                      </span>
                      {mode.value === activeMode && (
                        <CheckIcon className="size-3.5 shrink-0" />
                      )}
                    </button>
                  ))}
              </>
            )}
            {actionModes.some((mode) => mode.value === 'connections') && (
              <>
                <div className="-mx-1 my-1 h-px bg-border" />
                <div className="flex items-center gap-2 px-2 pt-1">
                  <span className="flex-1 text-xs font-medium text-muted-foreground">
                    Connections
                  </span>
                  <Button
                    className="h-6 px-1.5 text-muted-foreground"
                    data-workspace-ai-open-connections=""
                    onClick={() => openView('connections')}
                    size="xs"
                    variant="ghost"
                  >
                    Manage
                  </Button>
                </div>
                {connectors.length === 0 && (
                  <p className="px-2 py-1 text-xs text-muted-foreground">
                    No connectors yet.
                  </p>
                )}
                {connectors.map((connector) => (
                  <div
                    className="flex min-w-0 items-center gap-2 rounded-sm px-2 py-1 hover:bg-muted"
                    key={connector.connectorId}
                  >
                    <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      {connector.label}
                    </span>
                    <Switch
                      aria-label={`Use ${connector.label} in this chat`}
                      checked={activeConnectorIds.includes(
                        connector.connectorId
                      )}
                      data-workspace-ai-connector-menu-toggle={
                        connector.connectorId
                      }
                      disabled={connector.status !== 'connected'}
                      onCheckedChange={(next) =>
                        toggleConnector(connector.connectorId, next)
                      }
                      size="sm"
                    />
                  </div>
                ))}
              </>
            )}
            <div className="-mx-1 my-1 h-px bg-border" />
            <div className="flex items-center gap-2 px-2 pt-1">
              <span className="flex-1 text-xs font-medium text-muted-foreground">
                Skills & instructions
              </span>
              <Button
                className="h-6 px-1.5 text-muted-foreground"
                data-workspace-ai-open-skills=""
                onClick={() => openView('skills')}
                size="xs"
                variant="ghost"
              >
                Open studio
              </Button>
            </div>
            {automations.skills.map((skill) => (
              <div
                className="flex min-w-0 items-center gap-2 rounded-sm px-2 py-1 hover:bg-muted"
                key={skill.id}
              >
                <PlateAiIcon
                  className="size-3.5 shrink-0 text-muted-foreground"
                  still
                />
                <span className="min-w-0 flex-1 truncate">{skill.label}</span>
                <Switch
                  aria-label={`Use ${skill.label}`}
                  checked={activeSkillIds.includes(skill.id)}
                  data-workspace-ai-skill-toggle={skill.id}
                  onCheckedChange={() =>
                    setActiveSkillIds(toggleId(activeSkillIds, skill.id))
                  }
                  size="sm"
                />
              </div>
            ))}
            <ContextPageToggles
              groups={contextGroups}
              onEdit={setEditingPageId}
            />
            {filteredDirectives > 0 && (
              <p className="px-2 pt-1 text-xs text-amber-700 dark:text-amber-400">
                {plural(filteredDirectives, 'control directive')} will be
                filtered before {agentName} reads these {terms.plural}.
              </p>
            )}
            <div className="-mx-1 my-1 h-px bg-border" />
            <button
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-start hover:bg-muted"
              data-workspace-ai-schedule=""
              onClick={() => openView('tasks')}
              type="button"
            >
              <ClockIcon className="size-4 text-muted-foreground" />
              Schedule a task
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
