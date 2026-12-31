'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GlobeIcon,
  LockIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  allBlocks,
  type Block,
  type Editor,
  elementOf,
  hasPlugin,
  insertBlocks,
  type NodeJSON,
  point,
  rangeOf,
  replace,
  select,
  selectionOf,
  span,
  type Transaction,
  valueOf,
} from 'platejs';
import {
  addResearchPlanStep,
  buildCitedPlateReportValue,
  buildResearchTraceEntries,
  clampResearchBudget,
  computeResearchPlanDigestSha256,
  normalizeResearchQuoteText,
  type OrgDeepResearchManagedPolicy,
  removeResearchPlanStep,
  reorderResearchPlanStep,
  type ResearchBudget,
  type ResearchCitationVerificationResult,
  type ResearchEffortLevel,
  type ResearchPlan,
  type ResearchPlanStep,
  type ResearchReportDraft,
  type ResearchSourceRecord,
  type ResearchStepRecord,
  type ResearchTaintState,
  sourcesToBibliographyEntries,
  updateResearchPlanStep,
  type VerifiedCitationRecord,
  verifyResearchReportCitations,
} from 'platejs/agent/research';
import { AuthoredPlugin, authoredPropose } from 'platejs/authored';
import { scrollEditorIntoView } from 'platejs/dom';
import { formatCitationCluster } from 'platejs/labs/citations';
import {
  type EditorElementProps,
  EditorElement,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { AgentTraceDrawer } from '@/registry/components/editor/agent-trace-drawer';
import {
  CitationPlugin,
  CitationTargetPlugin,
  CitationWorkspaceProvider,
  useCitationWorkspace,
} from '@/registry/components/editor/citation';
import { insertCitation } from '@/registry/components/editor/citation-plugin';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';

import {
  RESEARCH_EFFORT_LABELS,
  ResearchVerificationBadge,
  SourceKindBadge,
  formatResearchCostUsd,
  shortResearchDigest,
} from './deep-research-shell';

export const DEEP_RESEARCH_AUTHOR_ID = 'agent:research:deep-research';

const formatRevision = (revision: string) => revision.replace(/^rev-/i, 'Rev ');

export type DeepResearchRunProducer = (
  input: Readonly<{
    budget: ResearchBudget;
    orgPolicy: OrgDeepResearchManagedPolicy;
    plan: ResearchPlan;
    planDigestSha256: string;
  }>
) =>
  | Promise<
      Readonly<{
        report: ResearchReportDraft;
        sources: readonly ResearchSourceRecord[];
        steps: readonly ResearchStepRecord[];
        taintState?: ResearchTaintState;
      }>
    >
  | Readonly<{
      report: ResearchReportDraft;
      sources: readonly ResearchSourceRecord[];
      steps: readonly ResearchStepRecord[];
      taintState?: ResearchTaintState;
    }>;

type DeepResearchSourcesContextValue = Readonly<{
  evidencesByKey: ReadonlyMap<string, VerifiedCitationRecord>;
  invalidatedKeys: ReadonlySet<string>;
  sourcesByKey: ReadonlyMap<string, ResearchSourceRecord>;
}>;

const EMPTY_SOURCES_CTX: DeepResearchSourcesContextValue = {
  evidencesByKey: new Map(),
  invalidatedKeys: new Set(),
  sourcesByKey: new Map(),
};

const DeepResearchSourcesContext =
  React.createContext<DeepResearchSourcesContextValue>(EMPTY_SOURCES_CTX);

export function useDeepResearchSources() {
  return React.useContext(DeepResearchSourcesContext);
}

export function DeepResearchSourcesProvider({
  children,
  invalidatedKeys,
  sources,
  verification,
}: Readonly<{
  children: React.ReactNode;
  invalidatedKeys?: ReadonlySet<string>;
  sources: readonly ResearchSourceRecord[];
  verification?: ResearchCitationVerificationResult | null;
}>) {
  const value = React.useMemo<DeepResearchSourcesContextValue>(() => {
    const sourcesByKey = new Map<string, ResearchSourceRecord>();
    for (const s of sources) {
      sourcesByKey.set(s.citationKey, s);
    }
    const evidencesByKey = new Map<string, VerifiedCitationRecord>();
    for (const ev of verification?.verifiedCitations ?? []) {
      if (!evidencesByKey.has(ev.citationKey)) {
        evidencesByKey.set(ev.citationKey, ev);
      }
    }
    return {
      evidencesByKey,
      invalidatedKeys: invalidatedKeys ?? new Set(),
      sourcesByKey,
    };
  }, [invalidatedKeys, sources, verification]);

  return (
    <DeepResearchSourcesContext.Provider value={value}>
      {children}
    </DeepResearchSourcesContext.Provider>
  );
}

/**
 * Clickable `[1]` verified web & workspace source pill wired into `#17 CitationKit`.
 * Visible numbers derive from IEEE document order; source verification binds by stable key.
 */
export function DeepResearchCitationElement(props: EditorElementProps) {
  const { element } = props;
  const { index, style } = useCitationWorkspace();
  const { evidencesByKey, invalidatedKeys, sourcesByKey } =
    useDeepResearchSources();
  const [open, setOpen] = React.useState(false);
  const pinnedRef = React.useRef(false);
  const [anchorEl, setAnchorEl] = React.useState<HTMLSpanElement | null>(null);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const keys = element.keys as readonly string[];
  const form =
    element.form === 'narrative' ? 'narrative' : ('parenthetical' as const);
  const locator =
    typeof element.locator === 'string' ? element.locator : undefined;
  const prefix =
    typeof element.prefix === 'string' ? element.prefix : undefined;
  const suffix =
    typeof element.suffix === 'string' ? element.suffix : undefined;

  const formatted = React.useMemo(
    () =>
      formatCitationCluster(
        {
          form,
          keys,
          locator,
          prefix,
          suffix,
        },
        index,
        { style }
      ),
    [form, index, keys, locator, prefix, style, suffix]
  );

  const hasInvalidated = keys.some((k) => invalidatedKeys.has(k));
  const hasResearchSource = keys.some((k) => sourcesByKey.has(k));
  const isVerified =
    hasResearchSource &&
    !hasInvalidated &&
    keys.every((k) => evidencesByKey.has(k));
  const isWarning =
    formatted.hasUnresolved || formatted.hasCollision || hasInvalidated;

  const openPopover = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setOpen(true);
  };

  const scheduleClose = () => {
    if (pinnedRef.current) return;
    closeTimerRef.current = setTimeout(() => setOpen(false), 180);
  };

  return (
    <EditorElement
      {...props}
      as="span"
      className="group/selected inline"
      data-slot="deep-research-citation"
    >
      {props.children}
      <span
        className={cn(
          'mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[0.8125em] font-medium transition-colors select-none group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-ring',
          isWarning
            ? 'border border-dashed border-amber-500/80 bg-amber-500/12 text-amber-800 hover:bg-amber-500/20 dark:text-amber-300'
            : isVerified
              ? 'border border-emerald-500/35 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/20 dark:text-emerald-300'
              : 'border border-border/60 bg-secondary text-secondary-foreground hover:bg-accent'
        )}
        contentEditable={false}
        data-citation-keys={keys.join(',')}
        data-slot="citation-chip"
        data-state={
          hasInvalidated ? 'needs-recheck' : isVerified ? 'verified' : 'default'
        }
        onClick={(e) => {
          e.stopPropagation();
          if (pinnedRef.current) {
            pinnedRef.current = false;
            setOpen(false);
          } else {
            pinnedRef.current = true;
            openPopover();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            pinnedRef.current = !pinnedRef.current;
            setOpen((v) => !v);
          }
        }}
        onMouseEnter={openPopover}
        onMouseLeave={scheduleClose}
        ref={setAnchorEl}
        role="button"
        tabIndex={0}
      >
        {isWarning ? (
          <TriangleAlertIcon className="size-3 shrink-0" />
        ) : isVerified ? (
          <ShieldCheckIcon className="size-3 shrink-0" />
        ) : null}
        <span>{formatted.text}</span>
      </span>
      <FloatingPopover
        insideElement={anchorEl}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) pinnedRef.current = false;
        }}
        open={open}
      >
        <FloatingPopoverAnchor element={anchorEl} />
        <FloatingPopoverContent
          className="w-80 space-y-2.5 p-3 text-xs"
          onMouseEnter={openPopover}
          onMouseLeave={scheduleClose}
        >
          {keys.map((key) => {
            const source = sourcesByKey.get(key);
            const evidence = evidencesByKey.get(key);
            const invalidated = invalidatedKeys.has(key);
            const state = invalidated
              ? 'needs-recheck'
              : evidence && source?.sourceKind === 'web'
                ? 'verified-web'
                : evidence && source?.sourceKind === 'workspace'
                  ? 'verified-workspace'
                  : 'unverified';

            return (
              <div
                className="space-y-2 border-b border-border/60 pb-2 last:border-none last:pb-0"
                key={key}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <SourceKindBadge
                    label={
                      source
                        ? source.sourceKind === 'web'
                          ? source.domain
                          : 'Workspace'
                        : key
                    }
                    sourceKind={source?.sourceKind ?? 'web'}
                  />
                  <ResearchVerificationBadge state={state} />
                </div>
                <p className="font-semibold text-foreground">
                  {source?.title ?? `@${key}`}
                </p>
                {evidence && (
                  <blockquote className="rounded-l-none rounded-r-md border-l-2 border-emerald-500/60 bg-muted/50 px-2.5 py-1.5 text-xs leading-relaxed text-muted-foreground">
                    “{evidence.quote}”
                  </blockquote>
                )}
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  {source && (
                    <span title={`sha256:${source.contentSha256}`}>
                      Verified snapshot
                      {source.sourceKind === 'workspace' &&
                        ` · ${formatRevision(source.revision)}`}
                    </span>
                  )}
                  {source?.sourceKind === 'web' && (
                    <a
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                      href={source.finalUrl}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      Open source
                      <ExternalLinkIcon className="size-3" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </FloatingPopoverContent>
      </FloatingPopover>
    </EditorElement>
  );
}

export const DeepResearchCitationKit = [
  CitationTargetPlugin,
  CitationPlugin,
  nodeView({
    component: DeepResearchCitationElement,
    type: CitationPlugin.key,
  }),
];

const topBlocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

/**
 * Inserts `source` as an inline `[n]` citation at the selection. Without a
 * selection, such as after a click in a side sheet, it lands at the end of the
 * last text block. Returns `false` when `CitationPlugin` is missing or the
 * document has no text block.
 */
export function insertDeepResearchCitation(
  editor: Editor,
  source: ResearchSourceRecord
): boolean {
  if (!hasPlugin(editor, CitationPlugin)) return false;
  let target = rangeOf(selectionOf(editor));
  if (!target) {
    const lastBlock = allBlocks(editor).at(-1);
    if (lastBlock) {
      target = span(lastBlock.end, lastBlock.end, lastBlock.root);
    }
  }
  if (!target) return false;
  const selection = target;
  try {
    editor.update((tx) => {
      select(tx, selection);
      insertCitation(
        tx,
        { form: 'parenthetical', keys: [source.citationKey] },
        { trailingSpace: true }
      );
    });
    return true;
  } catch {
    return false;
  }
}

const EFFORT_LEVELS: readonly ResearchEffortLevel[] = [
  'quick',
  'standard',
  'deep',
  'persistent',
];

/** Effort & Persistent budget dial clamped to Org Managed Policy ceilings. */
export function ResearchBudgetDial({
  budget,
  clampedFields,
  onEffortChange,
  orgPolicy,
}: Readonly<{
  budget: ResearchBudget;
  clampedFields: readonly string[];
  onEffortChange: (effort: ResearchEffortLevel) => void;
  orgPolicy: OrgDeepResearchManagedPolicy;
}>) {
  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      data-slot="research-budget-dial"
    >
      <div
        aria-label="Research effort level"
        className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
        role="radiogroup"
      >
        {EFFORT_LEVELS.map((level) => {
          const active = budget.effort === level;
          const lockedOut =
            level === 'persistent' && !orgPolicy.allowPersistent;
          return (
            <button
              aria-checked={active}
              className={cn(
                'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors',
                active
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
                lockedOut && 'cursor-not-allowed opacity-45'
              )}
              disabled={lockedOut}
              key={level}
              onClick={() => onEffortChange(level)}
              role="radio"
              type="button"
            >
              {lockedOut && <LockIcon className="size-2.5" />}
              {RESEARCH_EFFORT_LABELS[level]}
            </button>
          );
        })}
      </div>
      {clampedFields.length > 0 && (
        <span
          className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300"
          title={`Clamped by Org Policy: ${clampedFields.join(', ')}`}
        >
          <LockIcon className="size-3" />
          Org ceiling
        </span>
      )}
    </div>
  );
}

/** Editable pre-run Research Plan approval card with live planDigestSha256 pin. */
export function ResearchPlanCard({
  budget,
  clampedFields,
  completed = false,
  editablePrompt = false,
  onApprove,
  onEffortChange,
  onPlanChange,
  orgPolicy,
  plan,
  running,
}: Readonly<{
  budget: ResearchBudget;
  clampedFields: readonly string[];
  /** Collapses the plan into a read-only summary until the user chooses to edit and re-run. */
  completed?: boolean;
  /** Shows the research question as an editable field. */
  editablePrompt?: boolean;
  onApprove: () => void;
  onEffortChange: (effort: ResearchEffortLevel) => void;
  onPlanChange: (plan: ResearchPlan) => void;
  orgPolicy: OrgDeepResearchManagedPolicy;
  plan: ResearchPlan;
  running?: boolean;
}>) {
  const promptId = React.useId();
  const [newStepTitle, setNewStepTitle] = React.useState('');
  const [newStepQuery, setNewStepQuery] = React.useState('');
  const [editing, setEditing] = React.useState(false);
  const planDigest = React.useMemo(
    () => computeResearchPlanDigestSha256(plan),
    [plan]
  );

  const canRun =
    plan.steps.some((s) => s.enabled) ||
    (plan.steps.length === 0 && plan.prompt.trim().length > 0);

  const handleAddStep = () => {
    const title = newStepTitle.trim();
    if (!title) return;
    const step: ResearchPlanStep = {
      enabled: true,
      id: `step-${plan.revision + 1}-${plan.steps.length + 1}`,
      kind: 'search',
      provider: 'tavily',
      query: newStepQuery.trim() || title,
      title,
    };
    onPlanChange(addResearchPlanStep(plan, step));
    setNewStepTitle('');
    setNewStepQuery('');
  };

  if (completed && !editing) {
    return (
      <section
        className="space-y-2.5 rounded-xl border border-border bg-card p-3.5 text-card-foreground"
        data-slot="research-plan-card"
        data-state="completed"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Research plan</h3>
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-300"
            title={`Plan digest: ${planDigest}`}
          >
            <CheckIcon className="size-3" />
            Completed
          </span>
        </div>
        <p className="text-xs text-muted-foreground">{plan.prompt}</p>
        <div className="flex justify-end pt-0.5">
          <Button
            data-action="edit-research-plan"
            onClick={() => setEditing(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            Edit & re-run
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section
      className="space-y-3 rounded-xl border border-border bg-card p-3.5 text-card-foreground"
      data-slot="research-plan-card"
    >
      <h3
        className="text-sm font-semibold"
        title={`Plan digest: ${planDigest}`}
      >
        Research plan
      </h3>
      {editablePrompt ? (
        <div className="flex w-full flex-col gap-1">
          <label
            className="text-xs font-medium text-muted-foreground"
            htmlFor={promptId}
          >
            Research question
          </label>
          <Textarea
            className="max-h-32 min-h-20 w-full text-base sm:text-sm"
            data-slot="research-plan-prompt"
            id={promptId}
            onChange={(e) =>
              onPlanChange({
                ...plan,
                prompt: e.target.value,
                revision: plan.revision + 1,
              })
            }
            placeholder="What should the agent research and verify?"
            value={plan.prompt}
          />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{plan.prompt}</p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <SlidersHorizontalIcon className="size-3.5" />
          <span>
            Max {budget.maxSteps} steps · {budget.maxFetches} fetches ·{' '}
            {formatResearchCostUsd(budget.maxCostMicrosUsd)}
          </span>
        </div>
        <ResearchBudgetDial
          budget={budget}
          clampedFields={clampedFields}
          onEffortChange={onEffortChange}
          orgPolicy={orgPolicy}
        />
      </div>

      <ul className="space-y-1.5">
        {plan.steps.map((step, idx) => (
          <li
            className="flex items-center gap-2 rounded-lg border border-border/60 bg-background px-2.5 py-2 text-xs"
            key={step.id}
          >
            <input
              aria-label={`Enable ${step.title}`}
              checked={step.enabled}
              className="size-3.5 accent-primary"
              onChange={(e) =>
                onPlanChange(
                  updateResearchPlanStep(plan, step.id, {
                    enabled: e.target.checked,
                  })
                )
              }
              type="checkbox"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <Input
                aria-label={`Step ${idx + 1} title`}
                className="h-7 text-base sm:text-xs"
                onChange={(e) =>
                  onPlanChange(
                    updateResearchPlanStep(plan, step.id, {
                      title: e.target.value,
                    })
                  )
                }
                value={step.title}
              />
              {step.query !== undefined && (
                <p className="truncate font-mono text-xs text-muted-foreground">
                  query: {step.query}
                </p>
              )}
              {step.targetUrl !== undefined && (
                <p className="truncate font-mono text-xs text-muted-foreground">
                  fetch: {step.targetUrl}
                </p>
              )}
              {step.workspaceDocId !== undefined && (
                <p className="truncate font-mono text-xs text-muted-foreground">
                  workspace: {step.workspaceDocId}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                aria-label={`Move ${step.title} up`}
                disabled={idx === 0}
                onClick={() =>
                  onPlanChange(reorderResearchPlanStep(plan, idx, idx - 1))
                }
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <ArrowUpIcon className="size-3" />
              </Button>
              <Button
                aria-label={`Move ${step.title} down`}
                disabled={idx === plan.steps.length - 1}
                onClick={() =>
                  onPlanChange(reorderResearchPlanStep(plan, idx, idx + 1))
                }
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <ArrowDownIcon className="size-3" />
              </Button>
              <Button
                aria-label={`Remove ${step.title}`}
                onClick={() =>
                  onPlanChange(removeResearchPlanStep(plan, step.id))
                }
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <Trash2Icon className="size-3" />
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <div className="flex flex-col gap-1.5" role="group">
        <Input
          aria-label="New research step title"
          className="h-8 w-full text-base sm:text-xs"
          onChange={(e) => setNewStepTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAddStep();
            }
          }}
          placeholder="Add research step..."
          value={newStepTitle}
        />
        <div className="flex items-center gap-1.5">
          <Input
            aria-label="Optional search query"
            className="h-8 min-w-0 flex-1 text-base sm:text-xs"
            onChange={(e) => setNewStepQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddStep();
              }
            }}
            placeholder="Search query (optional)"
            value={newStepQuery}
          />
          <Button
            className="shrink-0"
            onClick={handleAddStep}
            size="sm"
            type="button"
            variant="outline"
          >
            <PlusIcon className="size-3.5" />
            Add
          </Button>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        {completed && (
          <Button
            onClick={() => setEditing(false)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        )}
        <Button
          data-action="approve-research-plan"
          disabled={running || !canRun}
          onClick={() => {
            setEditing(false);
            onApprove();
          }}
          size="sm"
          type="button"
        >
          <PlayIcon className="size-3.5" />
          {running ? 'Running...' : 'Confirm Plan & Run'}
        </Button>
      </div>
    </section>
  );
}

/** Collapsible live Source & Tool Progress Rail bridging `#3 AgentTraceDrawer`. */
export function ResearchProgressRail({
  budget,
  costMicrosUsd,
  onInsertSource,
  onRecheckCitations,
  plannedStepCount = 0,
  runId,
  sources,
  steps,
  taintState,
  verification,
}: Readonly<{
  budget: ResearchBudget;
  costMicrosUsd: number;
  /** Shows an `Insert [n]` button on each source. `index` is zero-based. */
  onInsertSource?: (source: ResearchSourceRecord, index: number) => void;
  onRecheckCitations?: () => void;
  /** Steps the plan intends to run; defaults to the recorded steps. */
  plannedStepCount?: number;
  runId: string;
  sources: readonly ResearchSourceRecord[];
  steps: readonly ResearchStepRecord[];
  taintState: ResearchTaintState;
  verification?: ResearchCitationVerificationResult | null;
}>) {
  const traces = React.useMemo(
    () =>
      buildResearchTraceEntries(runId, steps).map((entry, index) => ({
        ...entry,
        inputKeys: [] as readonly string[],
        label: steps[index]?.title,
      })),
    [runId, steps]
  );
  const blockedCount = steps.filter((s) => s.status === 'blocked').length;
  const completedCount = steps.filter((s) => s.status === 'completed').length;

  return (
    <div className="space-y-3" data-slot="research-progress-rail">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-muted-foreground tabular-nums">
            <span className="font-medium text-foreground">
              {completedCount}/{Math.max(steps.length, plannedStepCount)} steps
            </span>{' '}
            of {budget.maxSteps} max · {formatResearchCostUsd(costMicrosUsd)} /{' '}
            {formatResearchCostUsd(budget.maxCostMicrosUsd)}
          </span>
          {blockedCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
              <TriangleAlertIcon className="size-3" />
              {blockedCount} egress blocked
            </span>
          )}
          {taintState.confidentialWorkspaceRead && (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/12 px-2 py-0.5 text-xs font-medium text-blue-700 dark:text-blue-300">
              <LockIcon className="size-3" />
              CaMeL workspace taint active
            </span>
          )}
        </div>
        {onRecheckCitations && (
          <Button
            onClick={onRecheckCitations}
            size="sm"
            type="button"
            variant="outline"
          >
            <RefreshCwIcon className="size-3.5" />
            Re-verify
          </Button>
        )}
      </div>

      <AgentTraceDrawer defaultOpen order="chronological" traces={traces} />

      <section className="rounded-lg border border-border bg-card text-card-foreground shadow-xs">
        <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
          <h4 className="font-medium text-foreground">
            Verified sources{' '}
            <span className="text-muted-foreground tabular-nums">
              ({sources.length})
            </span>
          </h4>
          {verification && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 tabular-nums dark:text-emerald-300">
              <CheckIcon className="size-3" />
              {verification.verifiedCount} grounded
            </span>
          )}
        </div>
        <ul className="divide-y divide-border/60 border-t">
          {sources.map((source, index) => (
            <li
              className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5 text-xs"
              data-slot="research-source"
              key={source.citationKey}
            >
              <div className="flex min-w-0 items-start gap-2">
                <span className="mt-0.5 shrink-0 font-mono font-medium text-muted-foreground tabular-nums">
                  [{index + 1}]
                </span>
                <span className="min-w-0 flex-1 leading-snug font-medium text-foreground">
                  {source.title}
                </span>
                {onInsertSource && (
                  <Button
                    aria-label={`Insert citation [${index + 1}] for ${source.title}`}
                    className="shrink-0 tabular-nums"
                    data-action="insert-research-source"
                    onClick={() => onInsertSource(source, index)}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <PlusIcon />
                    Insert [{index + 1}]
                  </Button>
                )}
              </div>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 pl-6">
                <div className="flex min-w-0 items-center gap-2">
                  <SourceKindBadge
                    label={
                      source.sourceKind === 'web' ? source.domain : 'Workspace'
                    }
                    sourceKind={source.sourceKind}
                  />
                  {source.sourceKind === 'workspace' && (
                    <span className="text-xs text-muted-foreground">
                      {formatRevision(source.revision)}
                    </span>
                  )}
                </div>
                {source.sourceKind === 'web' ? (
                  <a
                    className="inline-flex shrink-0 items-center gap-1 text-xs text-emerald-700 hover:underline dark:text-emerald-300"
                    href={source.finalUrl}
                    rel="noopener noreferrer"
                    target="_blank"
                    title={`sha256:${source.contentSha256}`}
                  >
                    <ShieldCheckIcon className="size-3" />
                    Snapshot
                    <ExternalLinkIcon className="size-3" />
                  </a>
                ) : (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300"
                    title={`sha256:${source.contentSha256}`}
                  >
                    <ShieldCheckIcon className="size-3" />
                    Snapshot
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** Hook coordinating plan confirmation, clamped budget, verified citation pills, and tracked Plate proposals. */
export function useDeepResearchWorkspace({
  editor,
  initialPlan,
  initialReport,
  initialSources,
  initialSteps,
  orgPolicy,
  produce,
}: Readonly<{
  editor: Editor;
  initialPlan: ResearchPlan;
  initialReport: ResearchReportDraft;
  initialSources: readonly ResearchSourceRecord[];
  initialSteps: readonly ResearchStepRecord[];
  orgPolicy: OrgDeepResearchManagedPolicy;
  produce: DeepResearchRunProducer;
}>) {
  const [plan, setPlan] = React.useState<ResearchPlan>(initialPlan);
  const [sources, setSources] =
    React.useState<readonly ResearchSourceRecord[]>(initialSources);
  const [steps, setSteps] =
    React.useState<readonly ResearchStepRecord[]>(initialSteps);
  const [report, setReport] =
    React.useState<ResearchReportDraft>(initialReport);
  const [taintState, setTaintState] = React.useState<ResearchTaintState>({
    confidentialWorkspaceRead: false,
    taintedDocIds: [],
    taintedTokens: [],
  });
  const [running, setRunning] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [invalidatedKeys, setInvalidatedKeys] = React.useState<
    ReadonlySet<string>
  >(() => new Set());

  const clamped = React.useMemo(
    () =>
      clampResearchBudget(
        { effort: plan.effort, persistent: plan.persistent },
        orgPolicy
      ),
    [orgPolicy, plan.effort, plan.persistent]
  );

  const verification = React.useMemo(
    () => verifyResearchReportCitations(report, sources),
    [report, sources]
  );

  const bibliography = React.useMemo(
    () => sourcesToBibliographyEntries(sources),
    [sources]
  );

  const costMicrosUsd = React.useMemo(
    () => steps.reduce((sum, s) => sum + s.costMicrosUsd, 0),
    [steps]
  );

  const setEffort = React.useCallback(
    (effort: ResearchEffortLevel) => {
      setPlan((prev) => ({
        ...prev,
        effort,
        persistent: effort === 'persistent' && orgPolicy.allowPersistent,
        revision: prev.revision + 1,
      }));
    },
    [orgPolicy.allowPersistent]
  );

  const recheckCitationsAgainstEditor = React.useCallback(() => {
    const value = valueOf(editor);
    const docText = normalizeResearchQuoteText(JSON.stringify(value));
    const nextInvalid = new Set<string>();
    for (const claim of report.claims) {
      const claimHead = normalizeResearchQuoteText(claim.text).slice(0, 36);
      if (claimHead.length >= 16 && !docText.includes(claimHead)) {
        for (const k of claim.citationKeys) {
          nextInvalid.add(k);
        }
      }
    }
    setInvalidatedKeys(nextInvalid);
    setStatusMessage(
      nextInvalid.size === 0
        ? `All ${verification.verifiedCount} citations match captured snapshots.`
        : `${nextInvalid.size} citation(s) invalidated after claim edits — re-run verification.`
    );
  }, [editor, report.claims, verification.verifiedCount]);

  const runPlan = React.useCallback(async () => {
    if (running) return;
    setRunning(true);
    setStatusMessage(
      'Running Deep Research plan with ResearchEgressFirewall...'
    );
    try {
      const planDigestSha256 = computeResearchPlanDigestSha256(plan);
      const output = await produce({
        budget: clamped.budget,
        orgPolicy,
        plan,
        planDigestSha256,
      });
      const nextVerification = verifyResearchReportCitations(
        output.report,
        output.sources
      );
      setSources(output.sources);
      setSteps(output.steps);
      setReport(output.report);
      setInvalidatedKeys(new Set());
      if (output.taintState) setTaintState(output.taintState);

      if (!nextVerification.ok) {
        setStatusMessage(
          `Blocked unverified report: ${nextVerification.issues[0]?.message ?? 'citation check failed'}`
        );
        return;
      }

      if (hasPlugin(editor, AuthoredPlugin)) {
        const blocks = buildCitedPlateReportValue(output.report, {
          includeSummary: false,
        }) as unknown as NodeJSON[];
        const at = valueOf(editor).children.length;
        const changeId = `deep-research:${output.report.runId}:${shortResearchDigest(planDigestSha256)}`;
        authoredPropose(
          editor,
          (tx) => {
            const existing = topBlocksOf(tx);
            const last = existing.at(-1);
            if (last) {
              insertBlocks(tx, blocks, last.key, 'after');
            } else {
              replace(tx, 0, 0, 'main', blocks);
            }
          },
          {
            data: {
              authorId: DEEP_RESEARCH_AUTHOR_ID,
              kind: 'deep-research',
              planDigestSha256,
              runId: output.report.runId,
            },
            id: changeId,
            merge: false,
          }
        );
        const scrollToInserted = () => {
          const insertedBlock = topBlocksOf(editor)[at];
          if (insertedBlock) {
            void scrollEditorIntoView(
              editor,
              point(insertedBlock.start, insertedBlock.root)
            );
          }
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(scrollToInserted);
        } else {
          scrollToInserted();
        }
      }

      setStatusMessage(
        `Drafted ${nextVerification.verifiedCount} verified citations (${RESEARCH_EFFORT_LABELS[clamped.budget.effort]}).`
      );
    } finally {
      setRunning(false);
    }
  }, [clamped.budget, editor, orgPolicy, plan, produce, running]);

  return {
    bibliography,
    budget: clamped.budget,
    clampedFields: clamped.clampedFields,
    costMicrosUsd,
    invalidatedKeys,
    plan,
    recheckCitationsAgainstEditor,
    report,
    runPlan,
    running,
    setEffort,
    setPlan,
    sources,
    statusMessage,
    steps,
    taintState,
    verification,
  };
}

/** Composable wrapper pinning IEEE `[1]` citation style and Deep Research verified source popovers. */
export function DeepResearchWorkspace({
  bibliography,
  children,
  invalidatedKeys,
  sources,
  verification,
}: Readonly<{
  bibliography: ReturnType<typeof sourcesToBibliographyEntries>;
  children: React.ReactNode;
  invalidatedKeys?: ReadonlySet<string>;
  sources: readonly ResearchSourceRecord[];
  verification?: ResearchCitationVerificationResult | null;
}>) {
  return (
    <CitationWorkspaceProvider bibliography={bibliography} defaultStyle="ieee">
      <DeepResearchSourcesProvider
        invalidatedKeys={invalidatedKeys}
        sources={sources}
        verification={verification}
      >
        {children}
      </DeepResearchSourcesProvider>
    </CitationWorkspaceProvider>
  );
}

const EMPTY_TAINT: ResearchTaintState = {
  confidentialWorkspaceRead: false,
  taintedDocIds: [],
  taintedTokens: [],
};

export type DeepResearchSheetProps = Readonly<{
  busy?: boolean;
  costMicrosUsd?: number;
  /** Keeps the sheet mounted without its header trigger, for hosts that open it elsewhere. */
  hideTrigger?: boolean;
  onApproveAndRun: () => void;
  /** Shows an `Insert report` action in the footer. */
  onInsertReport?: () => void;
  onInsertSource?: (source: ResearchSourceRecord, index: number) => void;
  onOpenChange?: (open: boolean) => void;
  onPlanChange: (plan: ResearchPlan) => void;
  onRecheckCitations?: () => void;
  /** Controls the sheet. Omit to let the trigger own it. */
  open?: boolean;
  orgPolicy: OrgDeepResearchManagedPolicy;
  plan: ResearchPlan;
  runId?: string;
  sources: readonly ResearchSourceRecord[];
  statusNote?: string | null;
  steps: readonly ResearchStepRecord[];
  taintState?: ResearchTaintState;
  verification?: ResearchCitationVerificationResult | null;
}>;

/** Research plan, budget, live progress, and verified sources as a right slide-over. */
export function DeepResearchSheet({
  busy = false,
  costMicrosUsd,
  hideTrigger = false,
  onApproveAndRun,
  onInsertReport,
  onInsertSource,
  onOpenChange,
  onPlanChange,
  onRecheckCitations,
  open: openProp,
  orgPolicy,
  plan,
  runId = 'preview',
  sources,
  statusNote,
  steps,
  taintState = EMPTY_TAINT,
  verification,
}: DeepResearchSheetProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const open = openProp ?? uncontrolledOpen;
  const clamped = clampResearchBudget(
    { effort: plan.effort, persistent: plan.persistent },
    orgPolicy
  );
  const spent =
    costMicrosUsd ?? steps.reduce((sum, step) => sum + step.costMicrosUsd, 0);

  return (
    <Sheet
      onOpenChange={(next) => {
        setUncontrolledOpen(next);
        onOpenChange?.(next);
      }}
      open={open}
    >
      {hideTrigger ? null : (
        <SheetTrigger asChild>
          <Button
            className="shrink-0 px-2.5"
            data-slot="deep-research-sheet-trigger"
            data-testid="agent-deep-research-trigger"
            size="sm"
            variant="ghost"
          >
            <GlobeIcon />
            <span>Research</span>
          </Button>
        </SheetTrigger>
      )}
      <SheetContent
        className="w-[min(28rem,100vw)] gap-0 p-0 sm:max-w-md"
        showCloseButton={false}
      >
        <header className="flex items-center gap-2 border-b px-3 py-2">
          <GlobeIcon aria-hidden className="size-4 text-muted-foreground" />
          <SheetTitle className="flex-1 text-sm font-semibold">
            Deep Research
          </SheetTitle>
          {busy && (
            <span className="text-xs text-muted-foreground" role="status">
              Running…
            </span>
          )}
          <SheetClose asChild>
            <Button aria-label="Close research" size="icon-xs" variant="ghost">
              <XIcon />
            </Button>
          </SheetClose>
        </header>
        <SheetDescription className="sr-only">
          Plan, run, and cite verified research sources
        </SheetDescription>
        <div
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3"
          data-slot="deep-research-sheet-body"
        >
          {statusNote && (
            <p
              className="rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground"
              data-slot="deep-research-status"
              role="status"
            >
              {statusNote}
            </p>
          )}
          <ResearchPlanCard
            budget={clamped.budget}
            clampedFields={clamped.clampedFields}
            completed={
              !busy &&
              steps.length > 0 &&
              steps.every((step) => step.status === 'completed')
            }
            editablePrompt
            onApprove={onApproveAndRun}
            onEffortChange={(effort) =>
              onPlanChange({
                ...plan,
                effort,
                persistent:
                  effort === 'persistent' && orgPolicy.allowPersistent,
                revision: plan.revision + 1,
              })
            }
            onPlanChange={onPlanChange}
            orgPolicy={orgPolicy}
            plan={plan}
            running={busy}
          />
          {steps.length > 0 || sources.length > 0 ? (
            <ResearchProgressRail
              budget={clamped.budget}
              costMicrosUsd={spent}
              onInsertSource={onInsertSource}
              onRecheckCitations={onRecheckCitations}
              plannedStepCount={plan.steps.filter((s) => s.enabled).length}
              runId={runId}
              sources={sources}
              steps={steps}
              taintState={taintState}
              verification={verification}
            />
          ) : null}
        </div>
        {onInsertReport && (
          <footer className="flex items-center gap-2 border-t px-3 py-2">
            <span className="flex-1 text-xs text-muted-foreground tabular-nums">
              {sources.length} sources · {formatResearchCostUsd(spent)}
            </span>
            <Button
              data-action="insert-research-report"
              disabled={busy || sources.length === 0}
              onClick={onInsertReport}
              size="sm"
            >
              <FileTextIcon />
              Insert report
            </Button>
          </footer>
        )}
      </SheetContent>
    </Sheet>
  );
}
