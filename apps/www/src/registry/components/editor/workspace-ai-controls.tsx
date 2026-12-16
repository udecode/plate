'use client';

import { cn } from 'cn';
import {
  ArrowUpRightIcon,
  BookOpenCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FeatherIcon,
  FileTextIcon,
  GitBranchIcon,
  LanguagesIcon,
  LayersIcon,
  LayoutGridIcon,
  LightbulbIcon,
  ListTodoIcon,
  Loader2Icon,
  Maximize2Icon,
  PanelRightIcon,
  PenLineIcon,
  PictureInPicture2Icon,
  SettingsIcon,
  TableIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { computeAIDraftDiff, finalizeAIToolActivity } from 'platejs/ai';
import type { AgentMemoryEntry } from 'platejs/ai/memory';
import type { WorkspaceContextPage } from 'platejs/ai/workspace';
import { AuthoredPlugin } from 'platejs/authored';
import {
  type Editor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type Outcome,
  PATCH_DIFF_TONE,
  PATCH_MODE_LABELS,
  PATCH_TEXT,
  type StarterPrompt,
  TOOL_PROPOSAL_BADGES,
  type ToolProposalState,
  type WorkspaceAiActionMode,
  type WorkspaceAiLayoutMode,
  type WorkspaceAiToolActivity,
  type WorkspaceAiToolProposal,
  type WorkspaceAiTraceStep,
  type WorkspaceAiView,
  type WorkspaceEntityLabel,
  describeRead,
  type PatchPreviewSegment,
  parsePatchPreviewBlocks,
  patchAfter,
  patchBefore,
  patchTarget,
  plural,
  sanitizePatchPreview,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  type describeApproval,
  CAPABILITY_TONE,
} from '@/registry/components/editor/workspace-ai-drawer-static';

export const STARTER_PROMPTS: readonly StarterPrompt[] = [
  { icon: <FileTextIcon />, label: 'Summarize this page' },
  { icon: <FeatherIcon />, label: 'Improve writing' },
  { icon: <PenLineIcon />, label: 'Draft with page context' },
  { icon: <LanguagesIcon />, label: 'Translate this page' },
];

export const getStarterPrompts = (
  entityLabel: WorkspaceEntityLabel = 'page'
): readonly StarterPrompt[] =>
  entityLabel === 'page'
    ? STARTER_PROMPTS
    : [
        { icon: <FileTextIcon />, label: `Summarize this ${entityLabel}` },
        { icon: <FeatherIcon />, label: 'Improve writing' },
        {
          icon: <PenLineIcon />,
          label: `Draft with ${entityLabel} context`,
        },
        { icon: <LanguagesIcon />, label: `Translate this ${entityLabel}` },
      ];

/** Starters for a chat that has no active page. */
export const WORKSPACE_STARTER_PROMPTS: readonly StarterPrompt[] = [
  { icon: <FileTextIcon />, label: 'Summarize recent pages' },
  { icon: <PenLineIcon />, label: 'Draft a brief' },
  { icon: <ListTodoIcon />, label: 'Find action items' },
  { icon: <ClockIcon />, label: 'Manage tasks', view: 'tasks' },
];

export const getWorkspaceStarterPrompts = (
  entityLabel: WorkspaceEntityLabel = 'page'
): readonly StarterPrompt[] =>
  entityLabel === 'page'
    ? WORKSPACE_STARTER_PROMPTS
    : [
        {
          icon: <FileTextIcon />,
          label: `Summarize recent ${workspaceEntityTerms(entityLabel).plural}`,
        },
        ...WORKSPACE_STARTER_PROMPTS.slice(1),
      ];

export const ACTION_MODES: ReadonlyArray<{
  description: string;
  icon: React.ReactNode;
  label: string;
  value: WorkspaceAiActionMode;
}> = [
  {
    description: 'Search pages and the web, then write a cited report',
    icon: <BookOpenCheckIcon />,
    label: 'Research',
    value: 'research',
  },
  {
    description: 'Draft a deck you can present or insert',
    icon: <LayersIcon />,
    label: 'Slides',
    value: 'slides',
  },
  {
    description: 'Build a database with typed columns and rows',
    icon: <TableIcon />,
    label: 'Spreadsheets',
    value: 'spreadsheets',
  },
  {
    description: 'Turn ideas into a diagram or a chart',
    icon: <GitBranchIcon />,
    label: 'Visualize',
    value: 'visualize',
  },
  {
    description: 'Switch MCP connectors on or off for this chat',
    icon: <LayoutGridIcon />,
    label: 'Connections',
    value: 'connections',
  },
];

export const getActionModes = (
  entityLabel: WorkspaceEntityLabel = 'page'
): typeof ACTION_MODES =>
  entityLabel === 'page'
    ? ACTION_MODES
    : ACTION_MODES.map((mode) =>
        mode.value === 'research'
          ? {
              ...mode,
              description: `Search ${workspaceEntityTerms(entityLabel).plural} and the web, then write a cited report`,
            }
          : mode
      );

export const VIEWS: ReadonlyArray<{
  icon: React.ReactNode;
  label: string;
  value: Exclude<WorkspaceAiView, 'chat'>;
}> = [
  { icon: <LightbulbIcon />, label: 'Personalize', value: 'memory' },
  { icon: <PlateAiIcon still />, label: 'Skills', value: 'skills' },
  { icon: <ClockIcon />, label: 'Tasks', value: 'tasks' },
  { icon: <LayoutGridIcon />, label: 'Connections', value: 'connections' },
];

export const LAYOUT_MODES: ReadonlyArray<{
  icon: React.ReactNode;
  label: string;
  value: WorkspaceAiLayoutMode;
}> = [
  { icon: <PanelRightIcon />, label: 'Sidebar', value: 'sidebar' },
  { icon: <PictureInPicture2Icon />, label: 'Floating', value: 'floating' },
  { icon: <Maximize2Icon />, label: 'Full screen', value: 'fullscreen' },
];

export function CapabilityBadge({
  label,
  reason,
}: ReturnType<typeof describeApproval>) {
  return (
    <span
      className={cn(
        'inline-flex h-10 min-h-10 shrink-0 items-center rounded-md border px-2.5 text-xs font-medium md:h-auto md:min-h-0 md:px-1.5 md:py-0.5 md:text-[11px] pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-2.5 pointer-coarse:text-xs',
        CAPABILITY_TONE[label]
      )}
      data-workspace-ai-capability={label}
      title={reason}
    >
      {label}
    </span>
  );
}

export function MenuSelect<T extends string>({
  className,
  labels,
  onValueChange,
  options,
  value,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children' | 'type' | 'value'> & {
  labels: Readonly<Record<T, string>>;
  onValueChange: (value: T) => void;
  options: readonly T[];
  value: T;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <button
          {...props}
          className={cn(
            'flex h-10 min-h-10 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground shadow-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 md:h-8 md:min-h-0 pointer-coarse:h-10 pointer-coarse:min-h-10',
            className
          )}
          data-value={value}
          type="button"
        >
          <span className="truncate">{labels[value]}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuRadioGroup
          onValueChange={(next) => {
            const option = options.find((item) => item === next);

            if (option) onValueChange(option);
          }}
          value={value}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {labels[option]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function withStableKeys<T>(
  items: readonly T[],
  labelOf: (item: T) => string
): ReadonlyArray<{ id: string; item: T }> {
  const seen = new Map<string, number>();

  return items.map((item) => {
    const base = labelOf(item);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);

    return { id: `${base}#${count}`, item };
  });
}

function PatchPreviewInline({
  segments,
}: {
  segments: readonly PatchPreviewSegment[];
}) {
  const keyed = withStableKeys(
    segments,
    (segment) => `${segment.bold ? 'b' : 'p'}:${segment.text}`
  );

  return (
    <>
      {keyed.map(({ id, item: segment }) =>
        segment.bold ? (
          <strong className="font-semibold" key={id}>
            {segment.text}
          </strong>
        ) : (
          <React.Fragment key={id}>{segment.text}</React.Fragment>
        )
      )}
    </>
  );
}

export function PatchPreview({
  after,
  before,
  diff,
}: {
  after: string;
  before: string;
  diff: boolean;
}) {
  const cleanBefore = React.useMemo(
    () => (before ? sanitizePatchPreview(before) : ''),
    [before]
  );
  const cleanAfter = React.useMemo(
    () => (after ? sanitizePatchPreview(after) : ''),
    [after]
  );
  const segments = React.useMemo(
    () =>
      diff && cleanBefore && cleanAfter
        ? computeAIDraftDiff(cleanBefore, cleanAfter).segments
        : null,
    [cleanAfter, cleanBefore, diff]
  );
  const formattedBlocks = React.useMemo(
    () =>
      !segments && after
        ? withStableKeys(parsePatchPreviewBlocks(after), (block) =>
            block.kind === 'paragraph'
              ? `p:${block.segments.map((s) => s.text).join('')}`
              : `${block.kind}:${block.items.map((item) => item.map((s) => s.text).join('')).join('|')}`
          )
        : null,
    [after, segments]
  );

  if (segments) {
    return (
      <p
        className={cn(PATCH_TEXT, 'line-clamp-8 bg-muted/40')}
        data-slot="workspace-ai-patch-diff"
      >
        {segments.map((segment, index) => (
          <span
            className={PATCH_DIFF_TONE[segment.kind]}
            data-ai-diff={segment.kind}
            key={index}
          >
            {segment.text}
          </span>
        ))}
      </p>
    );
  }
  if (!cleanAfter) {
    return cleanBefore ? (
      diff ? (
        <p
          className={cn(
            PATCH_TEXT,
            'line-clamp-4 bg-muted/40',
            PATCH_DIFF_TONE.delete
          )}
          data-slot="workspace-ai-patch-before"
        >
          {cleanBefore}
        </p>
      ) : (
        <p
          className="px-2 text-xs text-muted-foreground italic"
          data-slot="workspace-ai-patch-removed"
        >
          Removed block
        </p>
      )
    ) : null;
  }

  return (
    <div
      className={cn(
        PATCH_TEXT,
        'max-h-32 space-y-1 overflow-hidden whitespace-normal',
        diff
          ? 'bg-emerald-500/10 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-200'
          : 'bg-muted/40 text-foreground'
      )}
      data-slot="workspace-ai-patch-after"
    >
      {formattedBlocks?.map(({ id, item: block }) =>
        block.kind === 'paragraph' ? (
          <p key={id}>
            <PatchPreviewInline segments={block.segments} />
          </p>
        ) : block.kind === 'bullet' ? (
          <ul className="list-disc space-y-0.5 ps-4" key={id}>
            {withStableKeys(block.items, (entry) =>
              entry.map((s) => s.text).join('')
            ).map(({ id: itemId, item }) => (
              <li key={itemId}>
                <PatchPreviewInline segments={item} />
              </li>
            ))}
          </ul>
        ) : (
          <ol className="list-decimal space-y-0.5 ps-4" key={id}>
            {withStableKeys(block.items, (entry) =>
              entry.map((s) => s.text).join('')
            ).map(({ id: itemId, item }) => (
              <li key={itemId}>
                <PatchPreviewInline segments={item} />
              </li>
            ))}
          </ol>
        )
      )}
    </div>
  );
}

export function ShowChangesButton({
  onToggle,
  pressed,
}: {
  onToggle: () => void;
  pressed: boolean;
}) {
  return (
    <Button
      aria-pressed={pressed}
      className="extend-touch-target h-10 min-h-10 rounded-md border border-border/80 bg-muted/60 px-3 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:border-border aria-pressed:bg-secondary aria-pressed:text-foreground md:h-6 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
      data-workspace-ai-show-changes=""
      onClick={onToggle}
      onMouseDown={(event) => event.preventDefault()}
      size="xs"
      type="button"
      variant="ghost"
    >
      {pressed ? 'Hide changes' : 'Show changes'}
    </Button>
  );
}

export function EditProposalCard({
  activePageId,
  blocks,
  editorReady,
  entityLabel = 'page',
  onOpenPage,
  onResolve,
  pending,
}: {
  activePageId: string;
  blocks: Readonly<Record<string, string>>;
  editorReady: boolean;
  entityLabel?: WorkspaceEntityLabel;
  onOpenPage?: (pageId: string) => void;
  onResolve: (approve: boolean) => void;
  pending: Extract<Outcome, { kind: 'pending' }>;
}) {
  const onPage = pending.pageId === activePageId;
  const ready = onPage && editorReady;
  const [showChanges, setShowChanges] = React.useState(true);

  return (
    <div
      className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/80 bg-background"
      data-slot="workspace-ai-pending"
      data-state="pending"
      data-workspace-ai-tool="editor_edit"
    >
      <div className="flex items-center gap-1.5 border-b border-border/60 py-1 ps-2.5 pe-1.5 text-xs font-medium">
        <PenLineIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          Proposed {plural(pending.edits.length, 'change')}
        </span>
        {pending.askedByToolPolicy && (
          <span
            className="shrink-0 rounded-md border border-border/80 px-1.5 py-px text-xs font-medium text-muted-foreground"
            data-workspace-ai-tool-policy="always-ask"
            title="propose_edits is set to Ask in Workspace tools"
          >
            Tool policy: Ask
          </span>
        )}
        <ShowChangesButton
          onToggle={() => setShowChanges((current) => !current)}
          pressed={showChanges}
        />
      </div>
      <ol className="flex max-h-72 flex-col divide-y divide-border/60 overflow-y-auto overscroll-contain">
        {pending.edits.map((edit) => {
          const after = patchAfter(edit);

          return (
            <li
              className="flex min-w-0 flex-col gap-1.5 px-2.5 py-2"
              data-workspace-ai-patch={edit.mode ?? 'replace'}
              key={`${edit.mode ?? 'replace'}:${edit.blockId}:${after}`}
            >
              <div className="flex min-w-0 items-center gap-1.5 text-xs">
                <span className="shrink-0 rounded border border-border px-1 py-px font-medium text-foreground">
                  {PATCH_MODE_LABELS[edit.mode ?? 'replace']}
                </span>
                <span className="truncate text-muted-foreground">
                  {patchTarget(edit, blocks)}
                </span>
              </div>
              <PatchPreview
                after={after}
                before={patchBefore(edit, blocks)}
                diff={showChanges}
              />
            </li>
          );
        })}
      </ol>
      <div className="flex items-center gap-1.5 border-t border-border/60 bg-muted/30 px-2.5 py-1.5">
        {!onPage && onOpenPage ? (
          <button
            className="min-w-0 flex-1 truncate text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            onClick={() => onOpenPage(pending.pageId)}
            type="button"
          >
            Open the {entityLabel} to review
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {ready
              ? 'Review before applying'
              : onPage
                ? `Loading ${entityLabel}…`
                : `Open the ${entityLabel} to review`}
          </span>
        )}
        <Button onClick={() => onResolve(false)} size="xs" variant="ghost">
          Skip
        </Button>
        <Button
          data-workspace-ai-approve=""
          disabled={!ready}
          onClick={() => onResolve(true)}
          size="xs"
        >
          <CheckIcon />
          Approve
        </Button>
      </div>
    </div>
  );
}

export function AppliedEditSummary({
  activePageId,
  agentId,
  blocks,
  editor,
  isLatestForPage,
  outcome,
}: {
  activePageId: string;
  agentId: string;
  blocks: Readonly<Record<string, string>>;
  editor: Editor | null;
  isLatestForPage: boolean;
  outcome: Extract<Outcome, { kind: 'applied' }>;
}) {
  if (!editor) {
    return <AppliedEditStaticSummary blocks={blocks} outcome={outcome} />;
  }

  return (
    <AppliedEditLiveSummary
      activePageId={activePageId}
      agentId={agentId}
      blocks={blocks}
      editor={editor}
      isLatestForPage={isLatestForPage}
      outcome={outcome}
    />
  );
}

export function AppliedEditStaticSummary({
  blocks,
  outcome,
}: {
  blocks: Readonly<Record<string, string>>;
  outcome: Extract<Outcome, { kind: 'applied' }>;
}) {
  const [showPanel, setShowPanel] = React.useState(false);
  const edits = outcome.edits ?? [];

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/80 bg-card/60 px-2.5 py-2"
      data-state="applied"
      data-workspace-ai-tool="editor_edit"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
        <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span className="truncate">
          {outcome.mode === 'edit'
            ? `Edited ${plural(outcome.count, 'block')}`
            : `Suggested ${plural(outcome.count, 'change')}`}
        </span>
      </div>
      {edits.length > 0 && (
        <div className="flex items-center gap-1.5">
          <ShowChangesButton
            onToggle={() => setShowPanel((current) => !current)}
            pressed={showPanel}
          />
        </div>
      )}
      {showPanel && edits.length > 0 && (
        <ol
          className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain"
          data-slot="workspace-ai-applied-changes"
        >
          {edits.map((edit) => (
            <li
              className="flex min-w-0 flex-col gap-1"
              key={`${edit.mode ?? 'replace'}:${edit.blockId}:${patchAfter(edit)}`}
            >
              <span className="truncate text-xs text-muted-foreground">
                {patchTarget(edit, blocks)}
              </span>
              <PatchPreview
                after={patchAfter(edit)}
                before={patchBefore(edit, blocks)}
                diff
              />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function AppliedEditLiveSummary({
  activePageId,
  agentId,
  blocks,
  editor,
  isLatestForPage,
  outcome,
}: {
  activePageId: string;
  agentId: string;
  blocks: Readonly<Record<string, string>>;
  editor: Editor;
  isLatestForPage: boolean;
  outcome: Extract<Outcome, { kind: 'applied' }>;
}) {
  const onPage = activePageId === (outcome.pageId ?? activePageId);
  const hasPendingChanges = useEditorSelector(
    editor,
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      return (
        authored.installed &&
        authored.read.changes({ limit: 1 }).items.length > 0
      );
    },
    { dependsOn: 'authored' }
  );
  const view = useEditorSelector(
    editor,
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      return authored.installed ? authored.read.view() : null;
    },
    { dependsOn: 'authored' }
  );
  const lastIntentRef = React.useRef<'edit' | 'propose'>('propose');
  const viewIntent = view && 'intent' in view ? view.intent : null;
  const [showPanel, setShowPanel] = React.useState(false);
  const { canUndo, undo } = useEditorHistory({
    editor,
    filter: { authors: [agentId] },
  });

  React.useEffect(() => {
    if (viewIntent) lastIntentRef.current = viewIntent;
  }, [viewIntent]);

  // Pending suggestions on the open page toggle the page itself between
  // inline changes and the clean result; anything else shows a redline here.
  const liveView =
    outcome.mode === 'suggest' &&
    activePageId === outcome.pageId &&
    hasPendingChanges &&
    view !== null;
  const edits = liveView ? [] : (outcome.edits ?? []);
  const showingChanges = liveView ? !('preview' in view) : showPanel;
  const toggleChanges = () => {
    if (!liveView) {
      setShowPanel((current) => !current);

      return;
    }

    editor
      .plugin(AuthoredPlugin)
      .api.setView(
        showingChanges
          ? { preview: 'proposed' }
          : { intent: lastIntentRef.current }
      );
  };
  const canToggle = liveView || edits.length > 0;
  const showUndo = isLatestForPage && onPage && canUndo;
  const handleUndo = () => {
    if (liveView && !showingChanges) {
      editor
        .plugin(AuthoredPlugin)
        .api.setView({ intent: lastIntentRef.current });
    }
    undo();
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/80 bg-card/60 px-2.5 py-2"
      data-state="applied"
      data-workspace-ai-tool="editor_edit"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
        <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span className="truncate">
          {outcome.mode === 'edit'
            ? `Edited ${plural(outcome.count, 'block')}`
            : `Suggested ${plural(outcome.count, 'change')}`}
        </span>
      </div>
      {(canToggle || showUndo) && (
        <div className="flex items-center gap-1.5">
          {canToggle && (
            <ShowChangesButton
              onToggle={toggleChanges}
              pressed={showingChanges}
            />
          )}
          {showUndo && (
            <Button
              className="extend-touch-target h-6 px-1.5 text-xs text-muted-foreground"
              data-workspace-ai-undo=""
              onClick={handleUndo}
              onMouseDown={(event) => event.preventDefault()}
              size="xs"
              type="button"
              variant="ghost"
            >
              <Undo2Icon />
              Undo
            </Button>
          )}
        </div>
      )}
      {showPanel && edits.length > 0 && (
        <ol
          className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain"
          data-slot="workspace-ai-applied-changes"
        >
          {edits.map((edit) => (
            <li
              className="flex min-w-0 flex-col gap-1"
              key={`${edit.mode ?? 'replace'}:${edit.blockId}:${patchAfter(edit)}`}
            >
              <span className="truncate text-xs text-muted-foreground">
                {patchTarget(edit, blocks)}
              </span>
              <PatchPreview
                after={patchAfter(edit)}
                before={patchBefore(edit, blocks)}
                diff
              />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function ReadToolCard({
  entityLabel = 'page',
  stopped,
  streaming = !stopped,
  tool,
  trace,
}: {
  entityLabel?: WorkspaceEntityLabel;
  stopped: boolean;
  streaming?: boolean;
  tool: WorkspaceAiToolActivity;
  trace: readonly WorkspaceAiTraceStep[];
}) {
  const settled = streaming
    ? tool
    : finalizeAIToolActivity(tool, { outcome: stopped ? 'aborted' : 'done' });
  const running = streaming && settled.status === 'running';
  const details = [
    ...(settled.items ?? []).map((label) => ({ detail: undefined, label })),
    ...(settled.detail ? [{ detail: undefined, label: settled.detail }] : []),
    ...trace,
  ];

  return (
    <details
      className="group w-fit max-w-full min-w-0 rounded-lg border border-border/80 bg-muted/30 text-xs text-muted-foreground open:w-full"
      data-slot="workspace-ai-trace"
      data-state={settled.status}
      data-workspace-ai-tool="editor_read"
    >
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
        {running ? (
          <Loader2Icon className="size-3 shrink-0 animate-spin" />
        ) : settled.status === 'error' ? (
          <XIcon className="size-3 shrink-0" />
        ) : (
          <CheckIcon className="size-3 shrink-0" />
        )}
        <span className="truncate">{describeRead(settled, entityLabel)}</span>
        {details.length > 0 && (
          <ChevronRightIcon className="size-3 shrink-0 transition-transform group-open:rotate-90" />
        )}
      </summary>
      {details.length > 0 && (
        <ol className="flex flex-col gap-1.5 border-t border-border/60 px-2.5 py-2">
          {details.map((step) => (
            <li
              className="flex min-w-0 items-start gap-1.5"
              data-state={'status' in step ? (step.status ?? 'done') : 'done'}
              key={`${step.label}:${step.detail ?? ''}`}
            >
              <FileTextIcon className="mt-0.5 size-3 shrink-0" />
              <span className="min-w-0">
                <span className="block truncate text-foreground/80">
                  {step.label}
                </span>
                {step.detail && (
                  <span className="block truncate">{step.detail}</span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

export function ToolPill({
  stopped,
  streaming = !stopped,
  tool,
}: {
  stopped: boolean;
  streaming?: boolean;
  tool: WorkspaceAiToolActivity;
}) {
  const settled = streaming
    ? tool
    : finalizeAIToolActivity(tool, { outcome: stopped ? 'aborted' : 'done' });
  const running = streaming && settled.status === 'running';

  return (
    <span
      className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border border-border/80 bg-muted/30 px-2 py-0.5 text-xs text-muted-foreground"
      data-state={settled.status}
      data-workspace-ai-tool={settled.name}
      title={settled.detail}
    >
      {running ? (
        <Loader2Icon className="size-3 shrink-0 animate-spin" />
      ) : settled.status === 'error' ? (
        <XIcon className="size-3 shrink-0" />
      ) : (
        <CheckIcon className="size-3 shrink-0" />
      )}
      <span className="truncate">
        {settled.label ??
          (settled.name === 'editor_edit'
            ? running
              ? 'Drafting edits…'
              : settled.status === 'error'
                ? 'Could not draft edits'
                : 'Drafted edits'
            : settled.name)}
      </span>
    </span>
  );
}

export function PageChip({
  children,
  icon,
  onRemove,
  removeLabel,
  truncate = true,
  ...props
}: React.ComponentProps<'span'> & {
  icon?: React.ReactNode;
  onRemove?: () => void;
  removeLabel?: string;
  truncate?: boolean;
}) {
  return (
    <span
      className="inline-flex min-h-7 max-w-full min-w-0 items-center gap-1 rounded-md bg-muted py-0.5 ps-2 pe-1 text-xs font-medium text-foreground/90 md:min-h-0 md:ps-1.5 md:pe-0.5 pointer-coarse:min-h-7 pointer-coarse:ps-2 pointer-coarse:pe-1"
      {...props}
    >
      {icon ?? (
        <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
      )}
      {truncate ? <span className="truncate">{children}</span> : children}
      {onRemove && (
        <button
          aria-label={removeLabel}
          className="extend-touch-target inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground md:size-auto md:p-0.5 pointer-coarse:size-6"
          onClick={onRemove}
          type="button"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

export function ContextPageToggles({
  groups,
  onEdit,
}: {
  groups: ReadonlyArray<{
    ids: readonly string[];
    label: string;
    list: readonly WorkspaceContextPage[];
    onToggle: (pageId: string) => void;
  }>;
  onEdit?: (pageId: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      {groups.map((group) =>
        group.list.length === 0 ? null : (
          <div className="flex flex-col" key={group.label}>
            <span className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">
              {group.label}
            </span>
            {group.list.map((page) => (
              <div
                className="flex min-w-0 items-center gap-1 rounded-sm px-2 py-1 hover:bg-muted"
                key={page.pageId}
              >
                <span className="min-w-0 flex-1 truncate text-sm">
                  {page.trigger ?? page.title}
                </span>
                {onEdit && (
                  <Button
                    className="h-6 px-1.5 text-muted-foreground"
                    onClick={() => onEdit(page.pageId)}
                    size="xs"
                    variant="ghost"
                  >
                    Edit
                  </Button>
                )}
                <Switch
                  aria-label={`Use ${page.title}`}
                  checked={group.ids.includes(page.pageId)}
                  data-workspace-ai-link={page.pageId}
                  onCheckedChange={() => group.onToggle(page.pageId)}
                  size="sm"
                />
              </div>
            ))}
          </div>
        )
      )}
    </div>
  );
}

export function ToolProposalCard({
  denied,
  entityLabel = 'page',
  onOpenPage,
  onResolve,
  proposal,
  state,
}: {
  denied: boolean;
  entityLabel?: WorkspaceEntityLabel;
  onOpenPage?: (pageId: string) => void;
  onResolve?: (decision: 'approve' | 'skip') => void;
  proposal: WorkspaceAiToolProposal;
  state?: ToolProposalState;
}) {
  const status = state?.status ?? (denied ? 'blocked' : 'pending');
  const detail =
    state?.detail ??
    (denied && !state
      ? `${proposal.toolName} is set to Deny in Workspace tools.`
      : undefined);

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/80 bg-background px-2.5 py-2"
      data-state={status}
      data-workspace-ai-tool-proposal={proposal.id}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
        <SettingsIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{proposal.label}</span>
        <span
          className={cn(
            'shrink-0 rounded-md border px-1.5 py-px text-xs font-medium',
            status === 'approved'
              ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
              : status === 'pending'
                ? 'border-amber-500/30 text-amber-700 dark:text-amber-400'
                : 'border-border/80 text-muted-foreground'
          )}
          data-workspace-ai-tool-status={status}
        >
          {TOOL_PROPOSAL_BADGES[status]}
        </span>
      </div>
      <code className="truncate text-xs text-muted-foreground">
        {proposal.toolName}
      </code>
      {proposal.summary && (
        <p className="line-clamp-3 text-xs break-words text-foreground/90">
          {proposal.summary}
        </p>
      )}
      {detail && (
        <p className="text-xs text-muted-foreground" role="status">
          {detail}
        </p>
      )}
      {(status === 'pending' || (status === 'approved' && state?.pageId)) && (
        <div className="flex items-center justify-end gap-1.5">
          {status === 'pending' ? (
            <>
              <Button
                data-workspace-ai-tool-skip=""
                onClick={() => onResolve?.('skip')}
                size="xs"
                variant="ghost"
              >
                Skip
              </Button>
              <Button
                data-workspace-ai-tool-approve=""
                disabled={!onResolve}
                onClick={() => onResolve?.('approve')}
                size="xs"
              >
                <CheckIcon />
                Approve
              </Button>
            </>
          ) : (
            onOpenPage &&
            state?.pageId && (
              <Button
                data-workspace-ai-tool-open-page=""
                onClick={() => state.pageId && onOpenPage(state.pageId)}
                size="xs"
                variant="outline"
              >
                <ArrowUpRightIcon />
                Open {entityLabel}
              </Button>
            )
          )}
        </div>
      )}
    </div>
  );
}

export function MemoryProposalCard({
  entry,
  live,
  onAction,
  onManage,
}: {
  entry: AgentMemoryEntry;
  live?: AgentMemoryEntry;
  onAction: (type: 'confirm' | 'reject') => void;
  onManage: () => void;
}) {
  const state =
    live?.status === 'pending_confirm'
      ? 'pending'
      : live?.status === 'active'
        ? 'saved'
        : 'dismissed';

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/80 bg-muted/30 px-2.5 py-2"
      data-state={state}
      data-workspace-ai-memory-proposal={entry.id}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
        <LightbulbIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">Suggested memory</span>
        <span className="shrink-0 rounded-md border border-border/80 px-1.5 py-px text-xs text-muted-foreground">
          {entry.scope === 'global' ? 'Global' : 'Workspace'}
        </span>
      </div>
      <p
        className={cn(
          'text-xs break-words',
          state === 'dismissed'
            ? 'text-muted-foreground line-through'
            : 'text-foreground/90'
        )}
      >
        {live?.content ?? entry.content}
      </p>
      <div className="flex min-w-0 items-center justify-end gap-1.5">
        {state === 'pending' && (
          <>
            <Button
              data-workspace-ai-memory-dismiss=""
              onClick={() => onAction('reject')}
              size="xs"
              variant="ghost"
            >
              Dismiss
            </Button>
            <Button
              data-workspace-ai-memory-confirm=""
              onClick={() => onAction('confirm')}
              size="xs"
            >
              <CheckIcon />
              Confirm
            </Button>
          </>
        )}
        {state === 'saved' && (
          <>
            <span className="me-auto inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
              <CheckIcon className="size-3.5" />
              Saved to memory
            </span>
            <Button
              data-workspace-ai-memory-manage=""
              onClick={onManage}
              size="xs"
              variant="ghost"
            >
              Manage
            </Button>
          </>
        )}
        {state === 'dismissed' && (
          <span className="me-auto text-xs text-muted-foreground">
            Dismissed
          </span>
        )}
      </div>
    </div>
  );
}
