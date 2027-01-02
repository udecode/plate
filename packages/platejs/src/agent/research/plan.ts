import { sha256HexSync } from '../../internal/edge-crypto';
import { strictJson } from '../canonical-json';

/** How much a research run may search, read and spend. */
export type ResearchEffortLevel = 'deep' | 'persistent' | 'quick' | 'standard';

/** A service that searches or reads the web for a run. */
export type ResearchProviderKind =
  | 'brave'
  | 'exa'
  | 'firecrawl'
  | 'mcp-search'
  | 'tavily'
  | 'web-fetch';

/** Lifecycle state of a research run. */
export type ResearchRunStatus =
  | 'cancelled'
  | 'completed'
  | 'draft_plan'
  | 'failed'
  | 'paused_budget'
  | 'plan_approved'
  | 'running'
  | 'synthesizing';

export type ResearchStepKind =
  | 'fetch'
  | 'publish'
  | 'search'
  | 'spotlight'
  | 'synthesize'
  | 'verify_citations'
  | 'workspace_read';

/** The hard limits of a run. Costs are in millionths of a dollar. */
export type ResearchBudget = Readonly<{
  effort: ResearchEffortLevel;
  maxCostMicrosUsd: number;
  maxDurationMs: number;
  maxFetches: number;
  maxQueries: number;
  maxSteps: number;
  persistent: boolean;
}>;

/** Single step in a research plan before or during execution. */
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

/** The plan of a run, which a person edits and approves before it starts. */
export type ResearchPlan = Readonly<{
  effort: ResearchEffortLevel;
  persistent: boolean;
  planId: string;
  prompt: string;
  revision: number;
  sourcesScope: 'both' | 'web' | 'workspace';
  steps: readonly ResearchPlanStep[];
  title: string;
}>;

/** The limits of the workspace that a run adds to those of the organization. */
export type ResearchWorkspacePolicy = Readonly<{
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

/** What an organization lets its research runs reach and spend. */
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

const EFFORTS: readonly ResearchEffortLevel[] = [
  'quick',
  'standard',
  'deep',
  'persistent',
];
/** Each limit with its default per effort, in the order of EFFORTS, and its floor. */
const LIMITS = {
  maxCostMicrosUsd: {
    defaults: [250_000, 1_000_000, 2_500_000, 5_000_000],
    floor: 0,
  },
  maxDurationMs: {
    defaults: [45_000, 90_000, 180_000, 1_800_000],
    floor: 1000,
  },
  maxFetches: { defaults: [4, 8, 16, 30], floor: 0 },
  maxQueries: { defaults: [3, 6, 10, 18], floor: 0 },
  maxSteps: { defaults: [5, 9, 14, 24], floor: 1 },
} as const;
const LIMIT_ORDER = [
  'maxSteps',
  'maxQueries',
  'maxFetches',
  'maxCostMicrosUsd',
  'maxDurationMs',
] as const;

const wholeNumber = (value: number, floor: number): number =>
  Number.isFinite(value) ? Math.max(floor, Math.floor(value)) : floor;

/** Lowers a requested budget to what the organization allows, and names what it lowered. */
export function clampResearchBudget(
  requested: Partial<ResearchBudget> & { effort: ResearchEffortLevel },
  orgPolicy: OrgDeepResearchManagedPolicy
): Readonly<{
  budget: ResearchBudget;
  clamped: boolean;
  clampedFields: readonly string[];
}> {
  const lowered = new Set<string>();
  const maxRank = EFFORTS.indexOf(orgPolicy.maxEffort);
  let { effort } = requested;

  if (EFFORTS.indexOf(effort) > maxRank) {
    effort = orgPolicy.maxEffort;
    lowered.add('effort');
  }
  let persistent = requested.persistent ?? effort === 'persistent';

  if (persistent && !orgPolicy.allowPersistent) {
    persistent = false;
    lowered.add('persistent');
    if (effort === 'persistent') {
      effort = 'deep';
      lowered.add('effort');
    }
  }
  const limits = Object.fromEntries(
    LIMIT_ORDER.map((name) => {
      const { defaults, floor } = LIMITS[name];
      const wanted = requested[name] ?? defaults[EFFORTS.indexOf(effort)];
      const allowed = Math.min(
        wholeNumber(wanted, floor),
        wholeNumber(orgPolicy[name], floor)
      );

      if (allowed < wanted) lowered.add(name);

      return [name, allowed];
    })
  ) as Record<(typeof LIMIT_ORDER)[number], number>;

  return {
    budget: { effort, ...limits, persistent },
    clamped: lowered.size > 0,
    clampedFields: [...lowered],
  };
}

/** Starts a plan at its first revision. */
export function createResearchPlan({
  effort = 'standard',
  persistent = effort === 'persistent',
  planId,
  prompt,
  sourcesScope = 'both',
  steps,
  title,
}: Pick<ResearchPlan, 'planId' | 'prompt' | 'steps' | 'title'> &
  Partial<
    Pick<ResearchPlan, 'effort' | 'persistent' | 'sourcesScope'>
  >): ResearchPlan {
  return {
    effort,
    persistent,
    planId,
    prompt: prompt.trim(),
    revision: 1,
    sourcesScope,
    steps: steps.map((step) => ({ ...step })),
    title: title.trim(),
  };
}

const withSteps = (
  plan: ResearchPlan,
  steps: readonly ResearchPlanStep[]
): ResearchPlan => ({ ...plan, revision: plan.revision + 1, steps });

/** Adds a step at the end of a plan. */
export const addResearchPlanStep = (
  plan: ResearchPlan,
  step: ResearchPlanStep
): ResearchPlan => withSteps(plan, [...plan.steps, { ...step }]);

/** Changes one step of a plan. */
export const updateResearchPlanStep = (
  plan: ResearchPlan,
  stepId: string,
  patch: Partial<Omit<ResearchPlanStep, 'id'>>
): ResearchPlan =>
  withSteps(
    plan,
    plan.steps.map((step) =>
      step.id === stepId ? { ...step, ...patch } : step
    )
  );

/** Takes a step out of a plan. */
export const removeResearchPlanStep = (
  plan: ResearchPlan,
  stepId: string
): ResearchPlan =>
  withSteps(
    plan,
    plan.steps.filter((step) => step.id !== stepId)
  );

/** Moves a step of a plan. Returns the same plan where nothing moves. */
export function reorderResearchPlanStep(
  plan: ResearchPlan,
  fromIndex: number,
  toIndex: number
): ResearchPlan {
  const steps = [...plan.steps];

  if (fromIndex === toIndex || !steps[fromIndex] || !steps[toIndex]) {
    return plan;
  }
  steps.splice(toIndex, 0, ...steps.splice(fromIndex, 1));

  return withSteps(plan, steps);
}

/** The digest that an approval binds. A step that is off is not part of it. */
export function computeResearchPlanDigestSha256({
  effort,
  persistent,
  planId,
  prompt,
  sourcesScope,
  steps,
  title,
}: ResearchPlan): string {
  return sha256HexSync(
    strictJson({
      effort,
      persistent,
      planId,
      prompt,
      sourcesScope,
      steps: steps
        .filter(({ enabled }) => enabled)
        .map((step) => ({
          id: step.id,
          kind: step.kind,
          provider: step.provider ?? null,
          query: step.query ?? null,
          targetUrl: step.targetUrl ?? null,
          title: step.title,
          workspaceDocId: step.workspaceDocId ?? null,
        })),
      title,
    })
  );
}
