'use client';

import { cn } from 'cn';
import { CalendarIcon, PlayIcon, ShieldCheckIcon } from 'lucide-react';
import { computeNextCronRunMs } from 'platejs/ai/workspace';
import { EditorProvider } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  ScheduledTasksPanel,
  SkillPluginStudio,
} from '@/registry/components/editor/agent-automations';
import { MemoryPanel } from '@/registry/components/editor/agent-memory';
import {
  ContextPageToggles,
  MenuSelect,
  VIEWS,
} from '@/registry/components/editor/workspace-ai-controls';
import type { WorkspaceAiDrawerController } from '@/registry/components/editor/workspace-ai-drawer-controller';
import {
  TOOL_RULE_OPTIONS,
  getWorkspaceTools,
  plural,
  resolveToolOverride,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  ACCESS_LABELS,
  APPROVAL_MODE_LABELS,
  formatUtcRun,
} from '@/registry/components/editor/workspace-ai-drawer-static';
import { ConnectionsPanel } from '@/registry/components/editor/workspace-ai-panels';
import { observeResize } from '@/registry/lib/resize-observer';

const EMPTY_SCROLL_FADE_MASK = 0;

function readHorizontalScrollFadeMask(element: HTMLDivElement | null) {
  if (!element) return EMPTY_SCROLL_FADE_MASK;
  const left = element.scrollLeft > 1 ? 1 : 0;
  const right =
    element.scrollWidth - element.clientWidth - element.scrollLeft > 1 ? 2 : 0;

  return left | right;
}

function useHorizontalScrollFades(element: HTMLDivElement | null) {
  const mask = React.useSyncExternalStore(
    React.useCallback(
      (onStoreChange) => {
        if (!element) return () => {};

        element.addEventListener('scroll', onStoreChange, { passive: true });
        const stopResize = observeResize(element, onStoreChange);

        return () => {
          element.removeEventListener('scroll', onStoreChange);
          stopResize();
        };
      },
      [element]
    ),
    () => readHorizontalScrollFadeMask(element),
    () => EMPTY_SCROLL_FADE_MASK
  );

  return { left: (mask & 1) !== 0, right: (mask & 2) !== 0 };
}

export function WorkspaceAiToolsViews({
  drawer,
}: {
  drawer: WorkspaceAiDrawerController;
}) {
  const {
    access,
    activeConnectorIds,
    automationConfig,
    automations,
    connectors,
    contextGroups,
    editor,
    entityLabel,
    incognito,
    instructionPages,
    memories,
    onTestConnector,
    openView,
    ownerId,
    pageById,
    pinLinkedPages,
    plans,
    produce,
    runMemoryAction,
    runPreview,
    setConnectors,
    setIncognito,
    setStudioSkillId,
    skillPages,
    studioSkill,
    studioTask,
    taskNotes,
    tasks,
    tenantId,
    toggleConnector,
    view,
  } = drawer;

  const terms = workspaceEntityTerms(entityLabel);
  const workspaceTools = getWorkspaceTools(entityLabel);
  const incognitoId = React.useId();
  const [tabsElement, setTabsElement] = React.useState<HTMLDivElement | null>(
    null
  );
  const tabFades = useHorizontalScrollFades(tabsElement);

  return (
    <>
      {view !== 'chat' && (
        <div className="relative shrink-0 border-b border-border/60">
          <div
            ref={setTabsElement}
            aria-label="Workspace tools"
            className="flex gap-0.5 overflow-x-auto px-3 py-1.5 [scrollbar-width:none] md:gap-1"
            role="tablist"
          >
            {VIEWS.map((item) => (
              <button
                aria-selected={view === item.value}
                className={cn(
                  'extend-touch-target flex h-10 min-h-10 shrink-0 flex-auto items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 md:h-7 md:min-h-0 md:gap-1.5 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 [&_svg]:size-3.5 [&_svg]:shrink-0',
                  view === item.value &&
                    'bg-muted text-foreground ring-1 ring-input ring-inset'
                )}
                data-workspace-ai-tab={
                  item.value === 'tasks' ? 'tasks' : undefined
                }
                data-workspace-ai-view-trigger={item.value}
                key={item.value}
                onClick={() => openView(item.value)}
                role="tab"
                type="button"
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </div>
          {tabFades.left && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 z-10 w-7 bg-linear-to-r from-background via-background/85 to-transparent"
              data-workspace-tools-fade="left"
            />
          )}
          {tabFades.right && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 z-10 w-7 bg-linear-to-l from-background via-background/85 to-transparent"
              data-workspace-tools-fade="right"
            />
          )}
        </div>
      )}

      {view === 'memory' && (
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain"
          data-workspace-ai-view="memory"
        >
          <label
            className="mx-3 mt-3 mb-1 flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border/80 px-3 py-2"
            htmlFor={incognitoId}
          >
            <span className="min-w-0">
              <span className="block text-sm font-medium">Incognito</span>
              <span className="block text-xs text-muted-foreground">
                Chats skip memory and branches aren't saved.
              </span>
            </span>
            <Switch
              aria-label="Incognito"
              checked={incognito}
              className="extend-touch-target"
              data-workspace-ai-incognito=""
              id={incognitoId}
              onCheckedChange={setIncognito}
            />
          </label>
          <MemoryPanel
            className="min-w-0"
            incognito={incognito}
            memories={memories}
            onAction={runMemoryAction}
            ownerId={ownerId}
            projectId={null}
            tenantId={tenantId}
          />
        </div>
      )}

      {view === 'skills' && (
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-3"
          data-workspace-ai-view="skills"
        >
          <section
            className="flex flex-col gap-2 rounded-lg border border-border/80 p-3"
            data-workspace-ai-tool-permissions=""
          >
            <div className="flex items-center gap-1.5">
              <ShieldCheckIcon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <h3 className="text-sm font-semibold">Tool permissions</h3>
            </div>
            <p className="text-xs text-muted-foreground">
              Control whether Workspace AI runs each tool automatically, asks
              first, or blocks it.
            </p>
            <ul className="flex flex-col divide-y divide-border/70">
              {workspaceTools.map((tool) => {
                const current =
                  resolveToolOverride(automations.toolOverrides, tool.name) ??
                  'auto';

                return (
                  <li
                    className="flex items-center justify-between gap-2 py-2 first:pt-1 last:pb-0"
                    data-workspace-ai-tool-rule={tool.name}
                    key={tool.name}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-foreground">
                        {tool.label}
                      </span>
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <code className="truncate font-mono">{tool.name}</code>
                        <span aria-hidden>·</span>
                        <span className="shrink-0">{tool.risk}</span>
                      </span>
                    </span>
                    <div
                      aria-label={`${tool.label} approval rule`}
                      className="inline-flex shrink-0 items-center rounded-md border border-border/80 bg-muted/40 p-0.5"
                      role="radiogroup"
                    >
                      {TOOL_RULE_OPTIONS.map((option) => {
                        const active = current === option.value;

                        return (
                          <button
                            aria-checked={active}
                            className={cn(
                              'rounded-xs px-2 py-0.5 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              active
                                ? option.value === 'deny'
                                  ? 'bg-destructive/15 text-destructive'
                                  : option.value === 'always-ask'
                                    ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                    : 'bg-primary text-primary-foreground'
                                : 'text-muted-foreground hover:text-foreground'
                            )}
                            data-tool-rule-option={option.value}
                            key={option.value}
                            onClick={() =>
                              automations.setToolOverride(
                                tool.name,
                                option.value
                              )
                            }
                            role="radio"
                            type="button"
                          >
                            {option.label}
                          </button>
                        );
                      })}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
          {automations.skills.length > 1 && studioSkill && (
            <MenuSelect
              aria-label="Skill"
              data-workspace-ai-skill-switcher=""
              labels={Object.fromEntries(
                automations.skills.map((skill) => [skill.id, skill.label])
              )}
              onValueChange={setStudioSkillId}
              options={automations.skills.map((skill) => skill.id)}
              value={studioSkill.id}
            />
          )}
          {studioSkill && (
            <SkillPluginStudio
              className="min-w-0"
              connectors={connectors}
              executionMode={studioTask?.executionMode ?? 'manual'}
              key={studioSkill.id}
              onPinDigest={(digest) =>
                automations.pinSkillDigest(studioSkill.id, digest)
              }
              onSkillChange={automations.updateSkill}
              onToolOverrideChange={automations.setToolOverride}
              orgPolicy={automationConfig.orgPolicy}
              pinnedDigestSha256={studioTask?.pinnedSkillDigestSha256}
              skill={studioSkill}
              toolOverrides={automations.toolOverrides}
            />
          )}
          {(instructionPages.length > 0 || skillPages.length > 0) && (
            <section className="flex flex-col gap-1 rounded-lg border border-border/80 p-1">
              <span className="px-2 pt-1 text-sm font-semibold">
                Linked {terms.plural}
              </span>
              <ContextPageToggles groups={contextGroups} />
            </section>
          )}
        </div>
      )}

      {view === 'connections' && (
        <ConnectionsPanel
          activeIds={activeConnectorIds}
          connectors={connectors}
          onChange={setConnectors}
          onTest={onTestConnector}
          onToggle={toggleConnector}
        />
      )}

      {view === 'tasks' && (
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-3"
          data-workspace-ai-view="tasks"
        >
          {tasks.length > 0 && (
            <ul className="flex flex-col gap-2" data-workspace-ai-tasks="">
              {tasks.map((task) => {
                const plan = plans[task.taskId];
                const driftCount = plan?.allowed
                  ? plan.driftedPageIds.length
                  : 0;

                return (
                  <li
                    className="flex min-w-0 flex-col gap-1.5 rounded-lg border bg-background p-3 text-sm"
                    data-state={
                      plan ? (plan.allowed ? 'ready' : 'blocked') : 'checking'
                    }
                    data-workspace-ai-task={task.taskId}
                    key={task.taskId}
                  >
                    <div className="flex items-start gap-2">
                      <CalendarIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium">{task.title}</div>
                        <div className="text-xs text-muted-foreground">
                          <code>{task.cron}</code> · next{' '}
                          {formatUtcRun(
                            computeNextCronRunMs(task.cron, access.nowMs)
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {pageById(task.targetPageId)?.title} · creator ceiling{' '}
                      {ACCESS_LABELS[task.creatorCeilingAccess]} ·{' '}
                      {APPROVAL_MODE_LABELS[task.approvalMode]}
                    </div>
                    <div className="text-xs" data-workspace-ai-plan="">
                      {!plan && (
                        <span className="text-muted-foreground">Checking…</span>
                      )}
                      {plan?.allowed && (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Ready · runs as{' '}
                          {plan.effectiveAccess === 'edit'
                            ? 'direct edit'
                            : 'suggestions'}
                          {driftCount > 0 &&
                            ` · ${plural(driftCount, `linked ${terms.singular}`)} changed`}
                        </span>
                      )}
                      {plan && !plan.allowed && (
                        <span className="text-destructive">{plan.reason}</span>
                      )}
                    </div>
                    {taskNotes[task.taskId] && (
                      <p
                        className="text-xs text-muted-foreground"
                        data-workspace-ai-task-note=""
                      >
                        {taskNotes[task.taskId]}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        data-workspace-ai-run-preview=""
                        disabled={!plan?.allowed}
                        onClick={() => void runPreview(task)}
                        size="xs"
                      >
                        <PlayIcon />
                        Run preview
                      </Button>
                      <Button
                        onClick={() => void pinLinkedPages(task)}
                        size="xs"
                        variant="ghost"
                      >
                        Approve linked {terms.plural}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {editor ? (
            <EditorProvider editor={editor}>
              <ScheduledTasksPanel
                approvals={automations.approvals}
                className="min-w-0"
                governance={automations.governance}
                onApprovalDecide={automations.decide}
                onRunComplete={automations.recordRun}
                onTasksChange={automations.setTasks}
                produce={produce}
                skills={automations.skills}
                tasks={automations.tasks}
              />
            </EditorProvider>
          ) : (
            <p
              className="text-sm text-muted-foreground"
              data-workspace-ai-tasks-empty=""
            >
              Open a {terms.singular} to schedule and run tasks on it.
            </p>
          )}
        </div>
      )}
    </>
  );
}
