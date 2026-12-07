import { sha256HexSync } from '../../internal/edge-crypto';

/** Semantic version tag stamped on Deep Research plan and citation artifacts. */
export const DEEP_RESEARCH_ENGINE_VERSION = '1.0.0';

/** Version tag identifying the HTML-to-canonical-text extraction algorithm. */
export const DEEP_RESEARCH_EXTRACTOR_VERSION = 'dr-extract-v1';

/** Maximum identifier length accepted for a Deep Research run ID. */
export const DEEP_RESEARCH_RUN_ID_MAX_LEN = 64;

/** Maximum length permitted for a normalized citation key. */
export const DEEP_RESEARCH_CITATION_KEY_MAX_LEN = 80;

/** Minimum normalized quote length required for snippet-verified citations. */
export const DEEP_RESEARCH_MIN_QUOTE_CHARS = 20;

/** Maximum HTTP redirect hops permitted per outbound research fetch. */
export const DEEP_RESEARCH_MAX_REDIRECTS = 3;

/** Maximum response body bytes accepted when extracting text from a web source. */
export const DEEP_RESEARCH_MAX_BODY_BYTES = 262_144;

/** Maximum iterative URL/entity decoding rounds used during egress inspection. */
export const DEEP_RESEARCH_MAX_DECODE_ROUNDS = 3;

/** Maximum object nesting depth accepted when canonicalizing research payloads. */
export const DEEP_RESEARCH_MAX_JSON_DEPTH = 16;

/** Maximum UTF-8 byte length permitted for canonicalized research payloads. */
export const DEEP_RESEARCH_MAX_JSON_BYTES = 65_536;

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

/** CaMeL taint tracker recording confidential workspace reads and sensitive tokens to block exfiltration. */
export type ResearchTaintState = Readonly<{
  confidentialWorkspaceRead: boolean;
  taintedDocIds: readonly string[];
  taintedTokens: readonly string[];
}>;

/** Outbound search provider request evaluated before dispatching a query. */
export type ResearchProviderCallEgressRequest = Readonly<{
  approvedPlanQueries?: readonly string[];
  approvedPlanUrls?: readonly string[];
  channel: 'provider-call';
  delegatedTargetUrls?: readonly string[];
  endpointUrl: string;
  headers?: Readonly<Record<string, string>>;
  jsonBody?: unknown;
  method: 'GET' | 'POST';
  originKind: 'model-derived' | 'plan-pinned';
  provider: Exclude<ResearchProviderKind, 'web-fetch'>;
  queryParams?: Readonly<Record<string, string>>;
  taintState: ResearchTaintState;
}>;

/** Outbound web URL fetch request evaluated on initial request and every redirect hop. */
export type ResearchWebFetchEgressRequest = Readonly<{
  approvedPlanQueries?: readonly string[];
  approvedPlanUrls?: readonly string[];
  channel: 'web-fetch';
  headers?: Readonly<Record<string, string>>;
  method: 'GET' | 'HEAD';
  originKind: 'model-derived' | 'plan-pinned';
  taintState: ResearchTaintState;
  url: string;
}>;

/** Union of provider-call and web-fetch egress requests checked by the egress firewall. */
export type ResearchEgressRequest =
  | ResearchProviderCallEgressRequest
  | ResearchWebFetchEgressRequest;

/** Canonicalized allowed URL or fail-closed policy denial for a single target URL. */
export type ResearchUrlDecision =
  | Readonly<{
      canonicalUrl: string;
      hostname: string;
      ok: true;
    }>
  | Readonly<{
      code:
        | 'domain-denied'
        | 'domain-not-allowlisted'
        | 'invalid-url'
        | 'ip-literal-blocked'
        | 'managed-egress-denied'
        | 'non-https-blocked'
        | 'port-not-allowed'
        | 'private-host-blocked'
        | 'provider-host-mismatch'
        | 'provider-not-allowed'
        | 'trailing-dot-blocked'
        | 'userinfo-blocked';
      ok: false;
      reason: string;
    }>;

/** Full egress firewall verdict combining URL policy, provider pinning, and CaMeL DLP checks. */
export type ResearchEgressDecision =
  | Readonly<{
      canonicalUrl: string;
      channel: 'provider-call' | 'web-fetch';
      checkedTargetUrls: readonly string[];
      hostname: string;
      ok: true;
      requestDigestSha256: string;
    }>
  | Readonly<{
      code:
        | 'auth-header-forbidden'
        | 'camel-secret-exfiltration'
        | 'camel-taint-egress-blocked'
        | 'delegated-target-denied'
        | 'domain-denied'
        | 'domain-not-allowlisted'
        | 'egress-over-encoded'
        | 'invalid-payload'
        | 'invalid-url'
        | 'ip-literal-blocked'
        | 'managed-egress-denied'
        | 'non-https-blocked'
        | 'port-not-allowed'
        | 'private-host-blocked'
        | 'provider-host-mismatch'
        | 'provider-not-allowed'
        | 'trailing-dot-blocked'
        | 'userinfo-blocked';
      field?: string;
      ok: false;
      reason: string;
      rule?: string;
    }>;

/** Captured web source snapshot with canonical text, content digest, and untrusted taint. */
export type SpotlightedWebSource = Readonly<{
  byteLength: number;
  canonicalText: string;
  citationKey: string;
  contentSha256: string;
  domain: string;
  egressVerified: boolean;
  extractorVersion: string;
  fetchedAtMs: number;
  finalUrl: string;
  requestedUrl: string;
  sourceId: string;
  sourceKind: 'web';
  strippedHiddenBlocks: number;
  taint: 'untrusted-web';
  title: string;
}>;

/** ACL-verified internal workspace document snapshot with CloudSafe flags and content digest. */
export type AuthorizedWorkspaceSource = Readonly<{
  aclAuthorized: boolean;
  authorizedAtMs: number;
  canonicalText: string;
  citationKey: string;
  cloudSafePrivate: boolean;
  confidential: boolean;
  contentSha256: string;
  docId: string;
  revision: string;
  sourceId: string;
  sourceKind: 'workspace';
  title: string;
}>;

/** Discriminated union of captured web and authorized workspace research sources. */
export type ResearchSourceRecord =
  | AuthorizedWorkspaceSource
  | SpotlightedWebSource;

/** Quote and digest evidence binding a single report claim to a captured source snapshot. */
export type ResearchCitationEvidence = Readonly<{
  citationKey: string;
  claimedQuote: string;
  docId?: string;
  endOffset?: number;
  revision?: string;
  snippetSha256: string;
  sourceContentSha256: string;
  sourceId: string;
  sourceKind: 'web' | 'workspace';
  startOffset?: number;
  url?: string;
}>;

/** Factual statement inside a research report linked to one or more citation evidences. */
export type ResearchClaim = Readonly<{
  citationKeys: readonly string[];
  claimId: string;
  evidences: readonly ResearchCitationEvidence[];
  text: string;
}>;

/** Ordered heading and claim grouping within a research report draft. */
export type ResearchReportSection = Readonly<{
  claimIds: readonly string[];
  heading: string;
}>;

/** Structured research brief containing claims, optional sections, summary, and title. */
export type ResearchReportDraft = Readonly<{
  claims: readonly ResearchClaim[];
  runId: string;
  sections?: readonly ResearchReportSection[];
  summary: string;
  title: string;
}>;

/** Specific verification failure identifying an ungrounded quote, digest mismatch, or missing source. */
export type ResearchCitationIssue = Readonly<{
  citationKey?: string;
  claimId?: string;
  code:
    | 'citation-evidence-missing'
    | 'citation-key-invalid'
    | 'citation-source-missing'
    | 'citation-source-unverified'
    | 'claim-number-mismatch'
    | 'cloudsafe-source-blocked'
    | 'empty-report'
    | 'quote-not-found'
    | 'quote-too-short'
    | 'snippet-digest-mismatch'
    | 'source-digest-mismatch'
    | 'source-identity-mismatch'
    | 'uncited-claim'
    | 'workspace-acl-denied';
  message: string;
}>;

/** Cryptographically verified citation mapping a claim to exact character offsets inside a source. */
export type VerifiedCitationRecord = Readonly<{
  citationKey: string;
  claimId: string;
  docId?: string;
  endOffset: number;
  quote: string;
  revision?: string;
  snippetSha256: string;
  sourceContentSha256: string;
  sourceId: string;
  sourceKind: 'web' | 'workspace';
  startOffset: number;
  title: string;
  url?: string;
}>;

/** Aggregate report citation verification verdict, verified records, and report digest. */
export type ResearchCitationVerificationResult = Readonly<{
  issues: readonly ResearchCitationIssue[];
  ok: boolean;
  reportDigestSha256: string;
  verifiedCitationKeys: readonly string[];
  verifiedCitations: readonly VerifiedCitationRecord[];
  verifiedCount: number;
  verifiedUrls: readonly string[];
}>;

/** Completed or blocked execution step persisted in a Deep Research run checkpoint log. */
export type ResearchStepRecord = Readonly<{
  actor?: string;
  completedAtMs?: number;
  costMicrosUsd: number;
  detail?: string;
  effectId: string;
  kind: ResearchStepKind;
  policyCode?: string;
  provider?: ResearchProviderKind;
  sourceCount?: number;
  startedAtMs: number;
  status: ResearchStepStatus;
  stepIndex: number;
  title: string;
}>;

/** Timeline trace item projected from research steps for progress rail rendering. */
export type ResearchTraceEntry = Readonly<{
  actor: string;
  count?: number;
  id: string;
  policyCode?: string;
  status: 'denied' | 'done' | 'error' | 'running';
  summary?: string;
  tool: string;
  ts: number;
}>;

/** CSL-style bibliography item projected from captured web and workspace sources. */
export type ResearchBibliographyEntry = Readonly<{
  authors: ReadonlyArray<Readonly<{ literal: string }>>;
  containerTitle?: string;
  id: string;
  title: string;
  type: 'misc' | 'techreport';
  url?: string;
  year?: string;
}>;

/** Consolidated run snapshot summarizing budget consumption, plan, steps, and report state. */
export type DeepResearchRunSummary = Readonly<{
  budget: ResearchBudget;
  costMicrosUsd: number;
  fetchesUsed: number;
  plan: ResearchPlan;
  planDigestSha256: string;
  queriesUsed: number;
  runId: string;
  sources: readonly ResearchSourceRecord[];
  status: ResearchRunStatus;
  steps: readonly ResearchStepRecord[];
  stepsUsed: number;
  taintState: ResearchTaintState;
  verification?: ResearchCitationVerificationResult;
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

/** Pinned HTTPS API hostnames permitted for each built-in search provider. */
export const PINNED_PROVIDER_HOSTS: Readonly<
  Record<
    Exclude<ResearchProviderKind, 'mcp-search' | 'web-fetch'>,
    readonly string[]
  >
> = {
  brave: ['api.search.brave.com'],
  exa: ['api.exa.ai'],
  firecrawl: ['api.firecrawl.dev'],
  tavily: ['api.tavily.com'],
};

const CANONICAL_ID_PATTERN = /^[a-z][a-z0-9._:-]{0,127}$/;

const CITATION_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

export const HEX_32_PATTERN = /^[0-9a-f]{32}$/;

export const PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const FORBIDDEN_UNTRUSTED_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-subscription-token',
]);

export function utf8Bytes(input: string): Uint8Array {
  return new TextEncoder().encode(input);
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

/** Serializes Deep Research payloads into deterministic key-sorted JSON within depth bounds. */
export function canonicalizeDeepResearchJson(
  value: unknown,
  depth = 0
): string {
  if (depth > 32) {
    throw new Error('Deep Research canonical JSON depth exceeded');
  }
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        'Deep Research canonical JSON rejects non-finite numbers'
      );
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') {
    if (hasLoneSurrogate(value)) {
      throw new Error(
        'Deep Research canonical JSON rejects lone UTF-16 surrogates'
      );
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (item === undefined) {
        throw new Error(
          'Deep Research canonical JSON rejects undefined array entries'
        );
      }
      parts.push(canonicalizeDeepResearchJson(item, depth + 1));
    }
    return `[${parts.join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      if (PROTOTYPE_KEYS.has(key)) {
        throw new Error(
          `Deep Research canonical JSON rejects forbidden key "${key}"`
        );
      }
      if (hasLoneSurrogate(key)) {
        throw new Error(
          'Deep Research canonical JSON rejects lone UTF-16 surrogates in keys'
        );
      }
      const entry = record[key];
      if (entry === undefined) continue;
      parts.push(
        `${JSON.stringify(key)}:${canonicalizeDeepResearchJson(entry, depth + 1)}`
      );
    }
    return `{${parts.join(',')}}`;
  }
  throw new Error(
    `Deep Research canonical JSON rejects unsupported type "${typeof value}"`
  );
}

/** Validates path-safe Deep Research entity identifiers within length caps. */
export function isValidDeepResearchId(value: string, maxLen = 128): boolean {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > maxLen) return false;
  if (value.includes('..')) return false;
  return CANONICAL_ID_PATTERN.test(value);
}

/** Validates a Deep Research run identifier against format and length rules. */
export function isValidResearchRunId(value: string): boolean {
  return isValidDeepResearchId(value, DEEP_RESEARCH_RUN_ID_MAX_LEN);
}

/** Validates a citation key string used to link claims to sources. */
export function isValidResearchCitationKey(value: string): boolean {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > DEEP_RESEARCH_CITATION_KEY_MAX_LEN) {
    return false;
  }
  if (value.includes('..')) return false;
  return CITATION_KEY_PATTERN.test(value);
}

/** Derives a deterministic, collision-resistant citation key from a raw source ID. */
export function toResearchCitationKey(sourceId: string): string {
  const cleaned = sourceId
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[^a-z0-9]+/, '');
  const base = cleaned.length > 0 ? cleaned : 'src';
  if (base.length <= DEEP_RESEARCH_CITATION_KEY_MAX_LEN) {
    return base;
  }
  const suffix = sha256HexSync(sourceId).slice(0, 12);
  return `${base.slice(0, DEEP_RESEARCH_CITATION_KEY_MAX_LEN - 13)}-${suffix}`;
}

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
