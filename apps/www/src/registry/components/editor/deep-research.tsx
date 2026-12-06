'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ExternalLinkIcon,
  LockIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import { type Descendant, type Editor, createEditorView } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  type EditorElementProps,
  EditorElement,
  useElementSelected,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AgentTraceDrawer } from '@/registry/components/editor/agent-trace-drawer';
import {
  CitationPlugin,
  CitationTargetPlugin,
  CitationWorkspaceProvider,
  useCitationWorkspace,
} from '@/registry/components/editor/citation';
import type { BaseCitationPlugin } from '@/registry/components/editor/citation-plugin';
import { formatCitationCluster } from '@/registry/components/editor/citations-engine';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  type OrgDeepResearchManagedPolicy,
  type ResearchBudget,
  type ResearchCitationVerificationResult,
  type ResearchEffortLevel,
  type ResearchPlan,
  type ResearchPlanStep,
  type ResearchReportDraft,
  type ResearchSourceRecord,
  type ResearchStepRecord,
  type ResearchTaintState,
  type VerifiedCitationRecord,
  addResearchPlanStep,
  buildCitedPlateReportValue,
  buildResearchTraceEntries,
  clampResearchBudget,
  computeResearchPlanDigestSha256,
  normalizeResearchQuoteText,
  removeResearchPlanStep,
  reorderResearchPlanStep,
  sourcesToBibliographyEntries,
  updateResearchPlanStep,
  verifyResearchReportCitations,
} from '@/registry/lib/deep-research-engine';

import {
  RESEARCH_EFFORT_LABELS,
  ResearchVerificationBadge,
  SourceKindBadge,
  formatResearchCostUsd,
  shortResearchDigest,
} from './deep-research-static';

export const DEEP_RESEARCH_AUTHOR_ID = 'agent:research:deep-research';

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
export function DeepResearchCitationElement(
  props: EditorElementProps<typeof BaseCitationPlugin>
) {
  const { element } = props;
  const selected = useElementSelected();
  const { index, style } = useCitationWorkspace();
  const { evidencesByKey, invalidatedKeys, sourcesByKey } =
    useDeepResearchSources();
  const [open, setOpen] = React.useState(false);
  const pinnedRef = React.useRef(false);
  const [anchorEl, setAnchorEl] = React.useState<HTMLSpanElement | null>(null);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const { keys } = element;
  const form =
    element.form === 'narrative' ? 'narrative' : ('parenthetical' as const);

  const formatted = React.useMemo(
    () =>
      formatCitationCluster(
        {
          form,
          keys,
          locator: element.locator,
          prefix: element.prefix,
          suffix: element.suffix,
        },
        index,
        { style }
      ),
    [element.locator, element.prefix, element.suffix, form, index, keys, style]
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
      className="inline"
      data-slot="deep-research-citation"
    >
      {props.children}
      <span
        className={cn(
          'mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[0.8125em] font-medium transition-colors select-none',
          isWarning
            ? 'border border-dashed border-amber-500/80 bg-amber-500/12 text-amber-800 hover:bg-amber-500/20 dark:text-amber-300'
            : isVerified
              ? 'border border-emerald-500/35 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/20 dark:text-emerald-300'
              : 'border border-border/60 bg-secondary text-secondary-foreground hover:bg-accent',
          selected && 'ring-2 ring-ring'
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
                          : `Workspace · ${source.docId}`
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
                    <span className="font-mono">
                      sha256:{shortResearchDigest(source.contentSha256)}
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
  CitationPlugin.configure({
    component: DeepResearchCitationElement,
  }),
];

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
  onApprove,
  onEffortChange,
  onPlanChange,
  orgPolicy,
  plan,
  running,
}: Readonly<{
  budget: ResearchBudget;
  clampedFields: readonly string[];
  onApprove: () => void;
  onEffortChange: (effort: ResearchEffortLevel) => void;
  onPlanChange: (plan: ResearchPlan) => void;
  orgPolicy: OrgDeepResearchManagedPolicy;
  plan: ResearchPlan;
  running?: boolean;
}>) {
  const [newStepTitle, setNewStepTitle] = React.useState('');
  const [newStepQuery, setNewStepQuery] = React.useState('');
  const planDigest = React.useMemo(
    () => computeResearchPlanDigestSha256(plan),
    [plan]
  );

  const handleAddStep = (e: React.FormEvent) => {
    e.preventDefault();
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

  return (
    <section
      className="space-y-3 rounded-xl border border-border bg-card p-3.5 text-card-foreground"
      data-slot="research-plan-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">Research Plan</h3>
          <p className="text-xs text-muted-foreground">{plan.prompt}</p>
        </div>
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
          pin:{shortResearchDigest(planDigest)}
        </span>
      </div>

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
                className="h-7 text-xs"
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

      <form className="flex flex-wrap gap-1.5" onSubmit={handleAddStep}>
        <Input
          aria-label="New research step title"
          className="h-8 min-w-36 flex-1 text-xs"
          onChange={(e) => setNewStepTitle(e.target.value)}
          placeholder="Add research step..."
          value={newStepTitle}
        />
        <Input
          aria-label="Optional search query"
          className="h-8 min-w-36 flex-1 text-xs"
          onChange={(e) => setNewStepQuery(e.target.value)}
          placeholder="Search query (optional)"
          value={newStepQuery}
        />
        <Button size="sm" type="submit" variant="outline">
          <PlusIcon className="size-3.5" />
          Add
        </Button>
      </form>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button
          data-action="approve-research-plan"
          disabled={running || plan.steps.every((s) => !s.enabled)}
          onClick={onApprove}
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
  onRecheckCitations,
  runId,
  sources,
  steps,
  taintState,
  verification,
}: Readonly<{
  budget: ResearchBudget;
  costMicrosUsd: number;
  onRecheckCitations?: () => void;
  runId: string;
  sources: readonly ResearchSourceRecord[];
  steps: readonly ResearchStepRecord[];
  taintState: ResearchTaintState;
  verification?: ResearchCitationVerificationResult | null;
}>) {
  const traces = React.useMemo(
    () =>
      buildResearchTraceEntries(runId, steps).map((entry) => ({
        ...entry,
        inputKeys: [] as readonly string[],
      })),
    [runId, steps]
  );
  const blockedCount = steps.filter((s) => s.status === 'blocked').length;

  return (
    <div className="space-y-3" data-slot="research-progress-rail">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">
            {steps.length}/{budget.maxSteps} steps
          </span>
          <span className="text-muted-foreground">
            {formatResearchCostUsd(costMicrosUsd)} /{' '}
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
            size="xs"
            type="button"
            variant="outline"
          >
            <RefreshCwIcon className="size-3" />
            Re-verify
          </Button>
        )}
      </div>

      <AgentTraceDrawer defaultOpen traces={traces} />

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <h4 className="font-medium text-muted-foreground">
            Verified Sources ({sources.length})
          </h4>
          {verification && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
              <CheckIcon className="size-3" />
              {verification.verifiedCount} grounded
            </span>
          )}
        </div>
        <ul className="space-y-1.5">
          {sources.map((source) => (
            <li
              className="rounded-lg border border-border/60 bg-card px-3 py-2 text-xs"
              key={source.citationKey}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-medium text-foreground">
                  {source.title}
                </span>
                <SourceKindBadge
                  label={
                    source.sourceKind === 'web' ? source.domain : 'Workspace'
                  }
                  sourceKind={source.sourceKind}
                />
              </div>
              <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                {source.sourceKind === 'web'
                  ? source.finalUrl
                  : `${source.docId} (${source.revision})`}{' '}
                · sha256:{shortResearchDigest(source.contentSha256)}
              </p>
            </li>
          ))}
        </ul>
      </div>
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
    const value = editor.read.value();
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

      if (editor.plugin(AuthoredPlugin).installed) {
        const blocks = buildCitedPlateReportValue(output.report, {
          includeSummary: false,
        }) as unknown as Descendant[];
        const at = editor.read.value().children.length;
        const changeId = `deep-research:${output.report.runId}:${shortResearchDigest(planDigestSha256)}`;
        createEditorView(editor, { authorId: DEEP_RESEARCH_AUTHOR_ID }).update(
          (tx) => {
            tx.history.newBatch();
            tx.plugin(AuthoredPlugin).propose({
              changeId,
              data: {
                kind: 'deep-research',
                planDigestSha256,
                runId: output.report.runId,
              },
            });
            tx.nodes.insert(blocks, { at: [at] });
          }
        );
      }

      setStatusMessage(
        `Drafted ${nextVerification.verifiedCount} verified citations (${RESEARCH_EFFORT_LABELS[clamped.budget.effort]} · plan ${shortResearchDigest(planDigestSha256)}).`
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
