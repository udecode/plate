import { sha256HexSync } from '../../internal/edge-crypto';
import { canonicalizeDeepResearchJson } from './identity';

/** Budget preset controlling query, fetch, duration, and cost ceilings for a research run. */
export type ResearchEffortLevel = 'deep' | 'persistent' | 'quick' | 'standard';

/** Allowed source corpus (`web`, `workspace`, or `both`) for a research run. */
export type ResearchSourceScope = 'both' | 'web' | 'workspace';

/** Supported outbound search and web-fetch provider adapters. */
export type ResearchProviderKind =
  | 'brave'
  | 'exa'
  | 'firecrawl'
  | 'mcp-search'
  | 'tavily'
  | 'web-fetch';

/** Finite state machine status for a multi-step resumable Deep Research run. */
export type ResearchRunStatus =
  | 'cancelled'
  | 'completed'
  | 'draft_plan'
  | 'failed'
  | 'paused_budget'
  | 'plan_approved'
  | 'running'
  | 'synthesizing';

/** Operation category recorded on each research plan and execution step. */
export type ResearchStepKind =
  | 'fetch'
  | 'publish'
  | 'search'
  | 'spotlight'
  | 'synthesize'
  | 'verify_citations'
  | 'workspace_read';

/** Completion or block state of an individual research step. */
export type ResearchStepStatus =
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'pending'
  | 'running'
  | 'skipped'
  | 'unknown_outcome';

/** Hard resource and USD micro-cent ceilings enforced across a research run. */
export type ResearchBudget = Readonly<{
  effort: ResearchEffortLevel;
  maxCostMicrosUsd: number;
  maxDurationMs: number;
  maxFetches: number;
  maxQueries: number;
  maxSteps: number;
  persistent: boolean;
}>;

/** Editable step definition inside a user-approved Deep Research plan. */
export type ResearchPlanStep = Readonly<{
  enabled: boolean;
  id: string;
  kind: ResearchStepKind;
  provider?: ResearchProviderKind;
  query?: string;
  targetUrl?: string;
  title: string;
  workspaceDocId?: string;
}>;

/** Versioned research plan binding prompt, effort, scope, and ordered steps. */
export type ResearchPlan = Readonly<{
  effort: ResearchEffortLevel;
  persistent: boolean;
  planId: string;
  prompt: string;
  revision: number;
  sourcesScope: ResearchSourceScope;
  steps: readonly ResearchPlanStep[];
  title: string;
}>;

/** Managed workspace policy ceilings intersected with Deep Research egress allowlists. */
export type DeepResearchManagedWorkspaceBridge = Readonly<{
  allowedEgressHosts?: readonly string[];
  allowedMcpServers?: readonly string[];
  allowManagedMcpServersOnly?: boolean;
  deniedMcpServers?: readonly string[];
  maxRuntimeMode?:
    | 'approval-required'
    | 'auto'
    | 'auto-accept-edits'
    | 'full-access'
    | 'propose-only'
    | 'read-only';
}>;

/** Organization-wide ceilings governing research domains, providers, effort, and citation verification. */
export type OrgDeepResearchManagedPolicy = Readonly<{
  allowDirectRoomWrite?: false;
  allowedDomains: readonly string[];
  allowedMcpEndpoints?: readonly string[];
  allowedProviders: readonly ResearchProviderKind[];
  allowlistMode: 'open' | 'strict';
  allowPersistent: boolean;
  deniedDomains: readonly string[];
  denyHostnames?: readonly string[];
  maxCostMicrosUsd: number;
  maxDurationMs: number;
  maxEffort: ResearchEffortLevel;
  maxFetches: number;
  maxQueries: number;
  maxSteps: number;
  pinnedProviderHosts?: Readonly<
    Partial<Record<ResearchProviderKind, readonly string[]>>
  >;
  requireVerifiedCitations: boolean;
}>;

const EFFORT_RANK: Readonly<Record<ResearchEffortLevel, number>> = {
  deep: 2,
  persistent: 3,
  quick: 0,
  standard: 1,
};

/** Default query, fetch, step, duration, and cost limits for each research effort level. */
export const EFFORT_BUDGET_PRESETS: Readonly<
  Record<ResearchEffortLevel, ResearchBudget>
> = {
  deep: {
    effort: 'deep',
    maxCostMicrosUsd: 2_500_000,
    maxDurationMs: 180_000,
    maxFetches: 16,
    maxQueries: 10,
    maxSteps: 14,
    persistent: false,
  },
  persistent: {
    effort: 'persistent',
    maxCostMicrosUsd: 5_000_000,
    maxDurationMs: 1_800_000,
    maxFetches: 30,
    maxQueries: 18,
    maxSteps: 24,
    persistent: true,
  },
  quick: {
    effort: 'quick',
    maxCostMicrosUsd: 250_000,
    maxDurationMs: 45_000,
    maxFetches: 4,
    maxQueries: 3,
    maxSteps: 5,
    persistent: false,
  },
  standard: {
    effort: 'standard',
    maxCostMicrosUsd: 1_000_000,
    maxDurationMs: 90_000,
    maxFetches: 8,
    maxQueries: 6,
    maxSteps: 9,
    persistent: false,
  },
};

function clampPositiveInt(value: number, ceiling: number, floor = 1): number {
  const normalized = Number.isFinite(value) ? Math.floor(value) : floor;
  const safeCeiling = Number.isFinite(ceiling)
    ? Math.max(floor, Math.floor(ceiling))
    : floor;
  return Math.max(floor, Math.min(normalized, safeCeiling));
}

/** Clamps requested research effort and resource limits strictly within organization ceilings. */
export function clampResearchBudget(
  requested: Partial<ResearchBudget> & {
    effort: ResearchEffortLevel;
    persistent?: boolean;
  },
  orgPolicy: OrgDeepResearchManagedPolicy
): Readonly<{
  budget: ResearchBudget;
  clamped: boolean;
  clampedFields: readonly string[];
}> {
  const clampedFields: string[] = [];
  const requestedEffort = requested.effort;
  const maxEffortRank = EFFORT_RANK[orgPolicy.maxEffort];
  let effort = requestedEffort;

  if (EFFORT_RANK[effort] > maxEffortRank) {
    effort = orgPolicy.maxEffort;
    clampedFields.push('effort');
  }

  const preset = EFFORT_BUDGET_PRESETS[effort];
  let persistent = requested.persistent ?? preset.persistent;
  if (persistent && !orgPolicy.allowPersistent) {
    persistent = false;
    clampedFields.push('persistent');
    if (effort === 'persistent') {
      effort =
        EFFORT_RANK[orgPolicy.maxEffort] >= EFFORT_RANK.deep
          ? 'deep'
          : orgPolicy.maxEffort;
      if (!clampedFields.includes('effort')) {
        clampedFields.push('effort');
      }
    }
  }

  const effectivePreset = EFFORT_BUDGET_PRESETS[effort];
  const reqSteps = requested.maxSteps ?? effectivePreset.maxSteps;
  const reqQueries = requested.maxQueries ?? effectivePreset.maxQueries;
  const reqFetches = requested.maxFetches ?? effectivePreset.maxFetches;
  const reqCost =
    requested.maxCostMicrosUsd ?? effectivePreset.maxCostMicrosUsd;
  const reqDuration = requested.maxDurationMs ?? effectivePreset.maxDurationMs;

  const maxSteps = clampPositiveInt(reqSteps, orgPolicy.maxSteps, 1);
  if (maxSteps < reqSteps) clampedFields.push('maxSteps');

  const maxQueries = clampPositiveInt(reqQueries, orgPolicy.maxQueries, 0);
  if (maxQueries < reqQueries) clampedFields.push('maxQueries');

  const maxFetches = clampPositiveInt(reqFetches, orgPolicy.maxFetches, 0);
  if (maxFetches < reqFetches) clampedFields.push('maxFetches');

  const maxCostMicrosUsd = clampPositiveInt(
    reqCost,
    orgPolicy.maxCostMicrosUsd,
    0
  );
  if (maxCostMicrosUsd < reqCost) clampedFields.push('maxCostMicrosUsd');

  const maxDurationMs = clampPositiveInt(
    reqDuration,
    orgPolicy.maxDurationMs,
    1000
  );
  if (maxDurationMs < reqDuration) clampedFields.push('maxDurationMs');

  return {
    budget: {
      effort,
      maxCostMicrosUsd,
      maxDurationMs,
      maxFetches,
      maxQueries,
      maxSteps,
      persistent,
    },
    clamped: clampedFields.length > 0,
    clampedFields,
  };
}

/** Constructs an initial versioned research plan with normalized steps and defaults. */
export function createResearchPlan(input: {
  effort?: ResearchEffortLevel;
  persistent?: boolean;
  planId: string;
  prompt: string;
  sourcesScope?: ResearchSourceScope;
  steps: readonly ResearchPlanStep[];
  title: string;
}): ResearchPlan {
  const effort = input.effort ?? 'standard';
  const persistent = input.persistent ?? effort === 'persistent';
  return {
    effort,
    persistent,
    planId: input.planId,
    prompt: input.prompt.trim(),
    revision: 1,
    sourcesScope: input.sourcesScope ?? 'both',
    steps: input.steps.map((s) => ({ ...s })),
    title: input.title.trim(),
  };
}

/** Appends a step to a research plan and increments its revision. */
export function addResearchPlanStep(
  plan: ResearchPlan,
  step: ResearchPlanStep
): ResearchPlan {
  return {
    ...plan,
    revision: plan.revision + 1,
    steps: [...plan.steps, { ...step }],
  };
}

/** Patches a single research plan step immutably and increments its revision. */
export function updateResearchPlanStep(
  plan: ResearchPlan,
  stepId: string,
  patch: Partial<Omit<ResearchPlanStep, 'id'>>
): ResearchPlan {
  return {
    ...plan,
    revision: plan.revision + 1,
    steps: plan.steps.map((step) =>
      step.id === stepId ? { ...step, ...patch } : step
    ),
  };
}

/** Removes a step from a research plan immutably and increments its revision. */
export function removeResearchPlanStep(
  plan: ResearchPlan,
  stepId: string
): ResearchPlan {
  return {
    ...plan,
    revision: plan.revision + 1,
    steps: plan.steps.filter((step) => step.id !== stepId),
  };
}

/** Moves a research plan step to a new index and increments its revision. */
export function reorderResearchPlanStep(
  plan: ResearchPlan,
  fromIndex: number,
  toIndex: number
): ResearchPlan {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= plan.steps.length ||
    toIndex >= plan.steps.length ||
    fromIndex === toIndex
  ) {
    return plan;
  }
  const next = [...plan.steps];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return plan;
  next.splice(toIndex, 0, moved);
  return {
    ...plan,
    revision: plan.revision + 1,
    steps: next,
  };
}

/** Hashes a canonicalized research plan so workers verify approved plan immutability. */
export function computeResearchPlanDigestSha256(plan: ResearchPlan): string {
  return sha256HexSync(
    canonicalizeDeepResearchJson({
      effort: plan.effort,
      persistent: plan.persistent,
      planId: plan.planId,
      prompt: plan.prompt,
      sourcesScope: plan.sourcesScope,
      steps: plan.steps
        .filter((s) => s.enabled)
        .map((s) => ({
          id: s.id,
          kind: s.kind,
          provider: s.provider ?? null,
          query: s.query ?? null,
          targetUrl: s.targetUrl ?? null,
          title: s.title,
          workspaceDocId: s.workspaceDocId ?? null,
        })),
      title: plan.title,
    })
  );
}
