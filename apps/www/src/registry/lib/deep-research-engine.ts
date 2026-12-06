// Zero-import, brand-neutral Deep Research Planner, Two-Channel Research Egress Firewall,
// Monotonic CaMeL Capability Taint, Symmetric Nonce-Bound Spotlighting, and
// Snippet-Verified Web-to-Doc Citation Grounding Engine.
// Compiles cleanly under strict ES2023+DOM ("types": []) with zero external dependencies
// and is bundled 6-way byte-identically across MIT, Pro, Business, and template mirrors.

export const DEEP_RESEARCH_ENGINE_VERSION = '1.0.0';
export const DEEP_RESEARCH_EXTRACTOR_VERSION = 'dr-extract-v1';
export const DEEP_RESEARCH_RUN_ID_MAX_LEN = 64;
export const DEEP_RESEARCH_CITATION_KEY_MAX_LEN = 80;
export const DEEP_RESEARCH_MIN_QUOTE_CHARS = 20;
export const DEEP_RESEARCH_MAX_REDIRECTS = 3;
export const DEEP_RESEARCH_MAX_BODY_BYTES = 262_144;
export const DEEP_RESEARCH_MAX_DECODE_ROUNDS = 3;
export const DEEP_RESEARCH_MAX_JSON_DEPTH = 16;
export const DEEP_RESEARCH_MAX_JSON_BYTES = 65_536;

export type ResearchEffortLevel = 'deep' | 'persistent' | 'quick' | 'standard';

export type ResearchSourceScope = 'both' | 'web' | 'workspace';

export type ResearchProviderKind =
  | 'brave'
  | 'exa'
  | 'firecrawl'
  | 'mcp-search'
  | 'tavily'
  | 'web-fetch';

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

export type ResearchStepStatus =
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'pending'
  | 'running'
  | 'skipped'
  | 'unknown_outcome';

export type ResearchBudget = Readonly<{
  effort: ResearchEffortLevel;
  maxCostMicrosUsd: number;
  maxDurationMs: number;
  maxFetches: number;
  maxQueries: number;
  maxSteps: number;
  persistent: boolean;
}>;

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

export type ResearchTaintState = Readonly<{
  confidentialWorkspaceRead: boolean;
  taintedDocIds: readonly string[];
  taintedTokens: readonly string[];
}>;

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

export type ResearchEgressRequest =
  | ResearchProviderCallEgressRequest
  | ResearchWebFetchEgressRequest;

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

export type ResearchSourceRecord =
  | AuthorizedWorkspaceSource
  | SpotlightedWebSource;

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

export type ResearchClaim = Readonly<{
  citationKeys: readonly string[];
  claimId: string;
  evidences: readonly ResearchCitationEvidence[];
  text: string;
}>;

export type ResearchReportSection = Readonly<{
  claimIds: readonly string[];
  heading: string;
}>;

export type ResearchReportDraft = Readonly<{
  claims: readonly ResearchClaim[];
  runId: string;
  sections?: readonly ResearchReportSection[];
  summary: string;
  title: string;
}>;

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

export type ResearchCitationVerificationResult = Readonly<{
  issues: readonly ResearchCitationIssue[];
  ok: boolean;
  reportDigestSha256: string;
  verifiedCitationKeys: readonly string[];
  verifiedCitations: readonly VerifiedCitationRecord[];
  verifiedCount: number;
  verifiedUrls: readonly string[];
}>;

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

export type ResearchBibliographyEntry = Readonly<{
  authors: ReadonlyArray<Readonly<{ literal: string }>>;
  containerTitle?: string;
  id: string;
  title: string;
  type: 'misc' | 'techreport';
  url?: string;
  year?: string;
}>;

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
const HEX_32_PATTERN = /^[0-9a-f]{32}$/;
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_UNTRUSTED_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-subscription-token',
]);

// --- Pure-TS FIPS 180-4 SHA-256 (UTF-8, zero imports) ---

const SHA256_K = new Uint32Array([
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
]);

function utf8Bytes(input: string): Uint8Array {
  return new TextEncoder().encode(input);
}

export function deepResearchSha256HexSync(input: string): string {
  const bytes = utf8Bytes(input);
  const bitLen = bytes.length * 8;
  const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  const hi = Math.floor(bitLen / 0x1_00_00_00_00);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  let h0 = 0x6a_09_e6_67;
  let h1 = 0xbb_67_ae_85;
  let h2 = 0x3c_6e_f3_72;
  let h3 = 0xa5_4f_f5_3a;
  let h4 = 0x51_0e_52_7f;
  let h5 = 0x9b_05_68_8c;
  let h6 = 0x1f_83_d9_ab;
  let h7 = 0x5b_e0_cd_19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3);
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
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

// --- ID & Citation Key Validation ---

export function isValidDeepResearchId(value: string, maxLen = 128): boolean {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > maxLen) return false;
  if (value.includes('..')) return false;
  return CANONICAL_ID_PATTERN.test(value);
}

export function isValidResearchRunId(value: string): boolean {
  return isValidDeepResearchId(value, DEEP_RESEARCH_RUN_ID_MAX_LEN);
}

export function isValidResearchCitationKey(value: string): boolean {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > DEEP_RESEARCH_CITATION_KEY_MAX_LEN) {
    return false;
  }
  if (value.includes('..')) return false;
  return CITATION_KEY_PATTERN.test(value);
}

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
  const suffix = deepResearchSha256HexSync(sourceId).slice(0, 12);
  return `${base.slice(0, DEEP_RESEARCH_CITATION_KEY_MAX_LEN - 13)}-${suffix}`;
}

// --- Effort & Monotonic Budget Clamping ---

function clampPositiveInt(value: number, ceiling: number, floor = 1): number {
  const normalized = Number.isFinite(value) ? Math.floor(value) : floor;
  const safeCeiling = Number.isFinite(ceiling)
    ? Math.max(floor, Math.floor(ceiling))
    : floor;
  return Math.max(floor, Math.min(normalized, safeCeiling));
}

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

// --- Editable Research Plan Reducers & Digest ---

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

export function computeResearchPlanDigestSha256(plan: ResearchPlan): string {
  return deepResearchSha256HexSync(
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

// --- IP-Literal / SSRF / Hostname & Two-Channel Egress Firewall ---

function parseIpv4Part(part: string): number | null {
  if (!part || part.length > 16) return null;
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const val = Number.parseInt(part.slice(2), 16);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^(?:0|[1-9][0-9]*)$/.test(part)) {
    const val = Number.parseInt(part, 10);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  return null;
}

export function parseIpv4AddressOctets(
  host: string
): readonly [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length === 0 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    const n = parseIpv4Part(part);
    if (n === null) return null;
    nums.push(n);
  }
  if (nums.length === 1) {
    const v = nums[0];
    if (v > 0xff_ff_ff_ff) return null;
    return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  }
  if (nums.length === 2) {
    const [a, b] = nums as [number, number];
    if (a > 255 || b > 0xff_ff_ff) return null;
    return [a, (b >>> 16) & 255, (b >>> 8) & 255, b & 255];
  }
  if (nums.length === 3) {
    const [a, b, c] = nums as [number, number, number];
    if (a > 255 || b > 255 || c > 0xff_ff) return null;
    return [a, b, (c >>> 8) & 255, c & 255];
  }
  const [a, b, c, d] = nums as [number, number, number, number];
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return [a, b, c, d];
}

function isPrivateIpv4Octets(
  octets: readonly [number, number, number, number]
): boolean {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hextets(raw: string): readonly number[] | null {
  let body = raw.toLowerCase();
  if (body.startsWith('[') && body.endsWith(']')) {
    body = body.slice(1, -1);
  }
  const zoneIdx = body.indexOf('%');
  if (zoneIdx !== -1) body = body.slice(0, zoneIdx);
  if (!body || !body.includes(':')) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  const lastColon = body.lastIndexOf(':');
  const tail = body.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseIpv4AddressOctets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    body = `${body.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleParts = body.split('::');
  if (doubleParts.length > 2) return null;
  const left = doubleParts[0] ? doubleParts[0].split(':') : [];
  const right =
    doubleParts.length === 2 && doubleParts[1] ? doubleParts[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (doubleParts.length === 1 && missing !== 0) return null;
  if (doubleParts.length === 2 && missing < 1) return null;

  const groups = [
    ...left,
    ...Array.from(
      { length: doubleParts.length === 2 ? missing : 0 },
      () => '0'
    ),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const hextets: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    hextets.push(Number.parseInt(g, 16));
  }
  return hextets;
}

export function isIpLiteralHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower.startsWith('[') || lower.includes(':')) {
    return expandIpv6Hextets(lower) !== null;
  }
  return parseIpv4AddressOctets(lower) !== null;
}

export function isPrivateOrBlockedIpAddress(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase();
  const v4 = parseIpv4AddressOctets(trimmed);
  if (v4) return isPrivateIpv4Octets(v4);

  const v6 = expandIpv6Hextets(trimmed);
  // Fail closed on unparseable IP
  if (!v6) return true;

  // Unspecified ::
  const allZero = v6.every((x) => x === 0);
  if (allZero) return true;
  // Loopback ::1
  const isLoopback =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 1;
  if (isLoopback) return true;

  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96 or 64:ff9b::/96 (NAT64)
  const isV4Mapped =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    (v6[5] === 0xff_ff || v6[5] === 0);
  const isNat64 =
    v6[0] === 0x00_64 &&
    v6[1] === 0xff_9b &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0;
  if (isV4Mapped || isNat64) {
    const mapped: readonly [number, number, number, number] = [
      (v6[6] >>> 8) & 255,
      v6[6] & 255,
      (v6[7] >>> 8) & 255,
      v6[7] & 255,
    ];
    return isPrivateIpv4Octets(mapped);
  }

  // Unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8, doc 2001:db8::/32
  const first = v6[0];
  if ((first & 0xfe_00) === 0xfc_00) return true;
  if ((first & 0xff_c0) === 0xfe_80) return true;
  if ((first & 0xff_c0) === 0xfe_c0) return true;
  if ((first & 0xff_00) === 0xff_00) return true;
  if (first === 0x20_01 && v6[1] === 0x0d_b8) return true;
  return false;
}

function matchesDomainPattern(hostname: string, pattern: string): boolean {
  const normHost = hostname.toLowerCase();
  const normPattern = pattern.trim().toLowerCase();
  if (!normPattern || normPattern.endsWith('.')) return false;
  if (normPattern.startsWith('*.')) {
    const suffix = normPattern.slice(1);
    return normHost.endsWith(suffix) && normHost.length > suffix.length;
  }
  if (normPattern.startsWith('.')) {
    return (
      normHost.endsWith(normPattern) && normHost.length > normPattern.length
    );
  }
  return normHost === normPattern || normHost.endsWith(`.${normPattern}`);
}

function matchesExactOrWildcardManagedHost(
  hostname: string,
  pattern: string
): boolean {
  const normHost = hostname.toLowerCase();
  const normPattern = pattern.trim().toLowerCase();
  if (!normPattern || normPattern.endsWith('.')) return false;
  if (normPattern.startsWith('*.')) {
    const suffix = normPattern.slice(1);
    return normHost.endsWith(suffix) && normHost.length > suffix.length;
  }
  return normHost === normPattern;
}

function isBlockedPrivateHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.home.arpa') ||
    h === 'metadata' ||
    h === 'metadata.google.internal' ||
    h.startsWith('metadata.') ||
    h === 'instance-data' ||
    !h.includes('.')
  ) {
    return true;
  }
  return false;
}

export function evaluateResearchUrlPolicy(
  rawUrl: string,
  orgPolicy: OrgDeepResearchManagedPolicy,
  options?: Readonly<{
    channel?: 'provider-call' | 'web-fetch';
    managedWorkspace?: DeepResearchManagedWorkspaceBridge;
    provider?: ResearchProviderKind;
  }>
): ResearchUrlDecision {
  if (
    typeof rawUrl !== 'string' ||
    rawUrl.length === 0 ||
    rawUrl.length > 4096
  ) {
    return {
      code: 'invalid-url',
      ok: false,
      reason: 'URL must be a non-empty string within 4096 chars.',
    };
  }
  for (let i = 0; i < rawUrl.length; i += 1) {
    const c = rawUrl.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) {
      return {
        code: 'invalid-url',
        ok: false,
        reason: 'URL contains control characters or whitespace.',
      };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      code: 'invalid-url',
      ok: false,
      reason: 'URL could not be parsed.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      code: 'non-https-blocked',
      ok: false,
      reason: `Research egress requires https: (blocked ${parsed.protocol}).`,
    };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return {
      code: 'userinfo-blocked',
      ok: false,
      reason: 'Credentials in URL userinfo are forbidden.',
    };
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    return {
      code: 'port-not-allowed',
      ok: false,
      reason: `Non-standard HTTPS port "${parsed.port}" is forbidden.`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { code: 'invalid-url', ok: false, reason: 'URL hostname is empty.' };
  }
  if (hostname.endsWith('.')) {
    return {
      code: 'trailing-dot-blocked',
      ok: false,
      reason: 'Trailing-dot hostnames are forbidden.',
    };
  }
  if (isIpLiteralHost(hostname)) {
    return {
      code: 'ip-literal-blocked',
      ok: false,
      reason: 'Raw IP-literal hosts are forbidden for research egress.',
    };
  }
  if (isBlockedPrivateHostname(hostname)) {
    return {
      code: 'private-host-blocked',
      ok: false,
      reason:
        'Loopback, link-local, single-label, and internal hostnames are forbidden.',
    };
  }
  if (
    orgPolicy.denyHostnames?.some((denied) =>
      matchesDomainPattern(hostname, denied)
    )
  ) {
    return {
      code: 'domain-denied',
      ok: false,
      reason: 'Hostname is explicitly denied by deployment policy.',
    };
  }

  const channel = options?.channel ?? 'web-fetch';
  if (channel === 'provider-call') {
    const provider = options?.provider;
    if (!provider || !orgPolicy.allowedProviders.includes(provider)) {
      return {
        code: 'provider-not-allowed',
        ok: false,
        reason: `Research provider "${provider ?? 'unknown'}" is not allowed by org policy.`,
      };
    }
    if (provider === 'mcp-search') {
      const allowedEndpoints = orgPolicy.allowedMcpEndpoints ?? [];
      const originMatch = allowedEndpoints.some((ep) => {
        try {
          const epUrl = new URL(ep);
          return (
            epUrl.protocol === 'https:' &&
            epUrl.origin.toLowerCase() === parsed.origin.toLowerCase()
          );
        } catch {
          return false;
        }
      });
      if (!originMatch) {
        return {
          code: 'provider-host-mismatch',
          ok: false,
          reason:
            'MCP search endpoint origin is not in org allowedMcpEndpoints.',
        };
      }
      if (
        options?.managedWorkspace?.deniedMcpServers?.some((d) =>
          matchesExactOrWildcardManagedHost(hostname, d)
        )
      ) {
        return {
          code: 'managed-egress-denied',
          ok: false,
          reason: 'MCP search host is denied by managed workspace policy.',
        };
      }
    } else if (provider !== 'web-fetch') {
      const pinned =
        orgPolicy.pinnedProviderHosts?.[provider] ??
        PINNED_PROVIDER_HOSTS[provider];
      const matchesPinned = pinned.some((h) => h.toLowerCase() === hostname);
      if (!matchesPinned) {
        return {
          code: 'provider-host-mismatch',
          ok: false,
          reason: `Provider "${provider}" endpoint hostname does not match org-pinned host.`,
        };
      }
    }

    return {
      canonicalUrl: parsed.toString(),
      hostname,
      ok: true,
    };
  }

  // Web-fetch channel
  if (orgPolicy.deniedDomains.some((d) => matchesDomainPattern(hostname, d))) {
    return {
      code: 'domain-denied',
      ok: false,
      reason: 'Target domain is blocked by org deniedDomains policy.',
    };
  }

  if (
    orgPolicy.allowlistMode === 'strict' &&
    (orgPolicy.allowedDomains.length === 0 ||
      !orgPolicy.allowedDomains.some((d) => matchesDomainPattern(hostname, d)))
  ) {
    return {
      code: 'domain-not-allowlisted',
      ok: false,
      reason: 'Target domain is not in org allowedDomains policy.',
    };
  }

  if (
    options?.managedWorkspace?.allowedEgressHosts &&
    options.managedWorkspace.allowedEgressHosts.length > 0 &&
    !options.managedWorkspace.allowedEgressHosts.some((h) =>
      matchesExactOrWildcardManagedHost(hostname, h)
    )
  ) {
    return {
      code: 'managed-egress-denied',
      ok: false,
      reason: 'Target domain is outside managed workspace allowedEgressHosts.',
    };
  }

  return {
    canonicalUrl: parsed.toString(),
    hostname,
    ok: true,
  };
}

// --- Multi-Layer Secret-Pattern DLP + Monotonic CaMeL Capability Taint ---

const BUILTIN_SECRET_RULES: ReadonlyArray<
  Readonly<{ name: string; pattern: RegExp }>
> = [
  {
    name: 'openai-key',
    pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  },
  {
    name: 'github-token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  },
  { name: 'github-pat', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/ },
  { name: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  {
    name: 'app-secret-key',
    pattern: /\b[a-z]{2,12}_(?:live|test|sec|priv)_[A-Za-z0-9_-]{12,}\b/i,
  },
  { name: 'private-key-pem', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  {
    name: 'jwt-token',
    pattern:
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  { name: 'ssn-pii', pattern: /\b(?!000|666|9\d\d)\d{3}-\d{2}-\d{4}\b/ },
  { name: 'bearer-secret', pattern: /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}\b/i },
];

function tryDecodeBase64Token(token: string): string | null {
  if (token.length < 12 || token.length > 2048) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(token)) return null;
  const standard = token.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
  try {
    if (typeof atob !== 'function') return null;
    const bin = atob(padded);
    let printable = 0;
    for (let i = 0; i < bin.length; i += 1) {
      const c = bin.charCodeAt(i);
      if ((c >= 32 && c <= 126) || c === 9 || c === 10 || c === 13) {
        printable += 1;
      }
    }
    if (bin.length === 0 || printable / bin.length < 0.85) return null;
    return bin;
  } catch {
    return null;
  }
}

function tryDecodeHexToken(token: string): string | null {
  if (token.length < 16 || token.length > 2048 || token.length % 2 !== 0) {
    return null;
  }
  if (!/^[0-9a-fA-F]+$/.test(token)) return null;
  let out = '';
  let printable = 0;
  for (let i = 0; i < token.length; i += 2) {
    const byte = Number.parseInt(token.slice(i, i + 2), 16);
    if (
      (byte >= 32 && byte <= 126) ||
      byte === 9 ||
      byte === 10 ||
      byte === 13
    ) {
      printable += 1;
    }
    out += String.fromCharCode(byte);
  }
  if (out.length === 0 || printable / out.length < 0.85) return null;
  return out;
}

function stripSeparators(value: string): string {
  return value.replace(/[\s._-]+/g, '').toLowerCase();
}

export function evaluateCamelAndSecretDlp(
  rawText: string,
  taintState: ResearchTaintState,
  fieldName: string
):
  | Readonly<{ ok: true }>
  | Readonly<{
      code: 'camel-secret-exfiltration' | 'egress-over-encoded';
      field: string;
      ok: false;
      rule: string;
    }> {
  const candidates: string[] = [rawText];
  let current = rawText;

  for (let round = 0; round < DEEP_RESEARCH_MAX_DECODE_ROUNDS; round += 1) {
    const plusNormalized = current.replace(/\+/g, ' ');
    if (plusNormalized !== current) candidates.push(plusNormalized);
    let decoded = plusNormalized;
    try {
      decoded = decodeURIComponent(plusNormalized);
    } catch {
      // Partial malformed percent-encoding still gets checked raw
      break;
    }
    if (decoded === current || decoded === plusNormalized) break;
    candidates.push(decoded);
    current = decoded;
  }

  // Fail closed if percent-encoding persists after max decode rounds
  if (/%[0-9A-Fa-f]{2}/.test(current)) {
    try {
      const fourth = decodeURIComponent(current);
      if (fourth !== current) {
        return {
          code: 'egress-over-encoded',
          field: fieldName,
          ok: false,
          rule: 'percent-encoding-depth-exceeded',
        };
      }
    } catch {
      // Malformed %xx literal is not another encoding layer
    }
  }

  // Expand base64/base64url and hex segments from decoded candidates
  const expanded: string[] = [];
  for (const cand of candidates) {
    expanded.push(cand);
    const segments = cand.split(/[^A-Za-z0-9+/_=-]+/);
    for (const seg of segments) {
      if (seg.length < 12) continue;
      const b64 = tryDecodeBase64Token(seg);
      if (b64) expanded.push(b64);
      const hex = tryDecodeHexToken(seg);
      if (hex) expanded.push(hex);
    }
  }

  const normalizedTaintedTokens = taintState.taintedTokens
    .map((t) => t.trim())
    .filter((t) => t.length >= 6);

  for (const text of expanded) {
    for (const rule of BUILTIN_SECRET_RULES) {
      if (rule.pattern.test(text)) {
        return {
          code: 'camel-secret-exfiltration',
          field: fieldName,
          ok: false,
          rule: rule.name,
        };
      }
    }
    const lowerText = text.toLowerCase();
    const compactText = stripSeparators(text);
    for (const token of normalizedTaintedTokens) {
      const lowerTok = token.toLowerCase();
      if (lowerText.includes(lowerTok)) {
        return {
          code: 'camel-secret-exfiltration',
          field: fieldName,
          ok: false,
          rule: 'workspace-taint-token',
        };
      }
      const compactTok = stripSeparators(token);
      if (compactTok.length >= 8 && compactText.includes(compactTok)) {
        return {
          code: 'camel-secret-exfiltration',
          field: fieldName,
          ok: false,
          rule: 'workspace-taint-token-obfuscated',
        };
      }
    }
  }

  return { ok: true };
}

function collectStringsFromJson(
  value: unknown,
  path: string,
  out: Array<{ field: string; isUrlLikeKey: boolean; value: string }>,
  depth = 0
): void {
  if (depth > DEEP_RESEARCH_MAX_JSON_DEPTH) {
    throw new Error('JSON egress payload depth exceeded');
  }
  if (typeof value === 'string') {
    const keyTail = path.split('.').pop()?.toLowerCase() ?? '';
    const isUrlLikeKey =
      keyTail === 'url' ||
      keyTail === 'urls' ||
      keyTail === 'targeturl' ||
      keyTail === 'target_url' ||
      keyTail === 'endpoint';
    out.push({ field: path, isUrlLikeKey, value });
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectStringsFromJson(value[i], `${path}[${i}]`, out, depth + 1);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PROTOTYPE_KEYS.has(k)) {
        throw new Error(`Forbidden prototype key "${k}" in egress payload`);
      }
      collectStringsFromJson(v, path ? `${path}.${k}` : k, out, depth + 1);
    }
  }
}

export function evaluateResearchEgressRequest(
  req: ResearchEgressRequest,
  orgPolicy: OrgDeepResearchManagedPolicy,
  options?: Readonly<{
    managedWorkspace?: DeepResearchManagedWorkspaceBridge;
  }>
): ResearchEgressDecision {
  // 1. Monotonic CaMeL Capability Taint Gate
  if (req.taintState.confidentialWorkspaceRead) {
    if (req.originKind !== 'plan-pinned') {
      return {
        code: 'camel-taint-egress-blocked',
        ok: false,
        reason:
          'Model-derived outbound research egress is blocked after confidential workspace ingestion (CaMeL taint). Only human-approved plan-pinned queries or URLs may egress.',
      };
    }
    // Verify caller's plan-pinned claim against approvedPlanQueries / approvedPlanUrls
    if (req.channel === 'web-fetch') {
      const approved = req.approvedPlanUrls ?? [];
      if (!approved.includes(req.url)) {
        return {
          code: 'camel-taint-egress-blocked',
          ok: false,
          reason:
            'Web-fetch URL is not pinned in the human-approved research plan.',
        };
      }
    } else {
      const approvedQueries = req.approvedPlanQueries ?? [];
      const approvedUrls = req.approvedPlanUrls ?? [];
      const bodyObj =
        req.jsonBody &&
        typeof req.jsonBody === 'object' &&
        !Array.isArray(req.jsonBody)
          ? (req.jsonBody as Record<string, unknown>)
          : null;
      const candidateQuery =
        typeof bodyObj?.query === 'string'
          ? bodyObj.query
          : typeof req.queryParams?.q === 'string'
            ? req.queryParams.q
            : undefined;
      const candidateUrl =
        typeof bodyObj?.url === 'string' ? bodyObj.url : undefined;

      const queryPinned =
        candidateQuery === undefined ||
        approvedQueries.includes(candidateQuery);
      const urlPinned =
        candidateUrl === undefined || approvedUrls.includes(candidateUrl);
      if (
        (candidateQuery === undefined && candidateUrl === undefined) ||
        !queryPinned ||
        !urlPinned
      ) {
        return {
          code: 'camel-taint-egress-blocked',
          ok: false,
          reason:
            'Provider payload is not pinned in the human-approved research plan.',
        };
      }
    }
  }

  // 2. Forbid auth/credential headers in untrusted request metadata (transport injects credentials)
  if (req.headers) {
    for (const [headerName, headerValue] of Object.entries(req.headers)) {
      if (FORBIDDEN_UNTRUSTED_HEADERS.has(headerName.toLowerCase())) {
        return {
          code: 'auth-header-forbidden',
          field: `headers.${headerName}`,
          ok: false,
          reason:
            'Untrusted research requests cannot supply auth or cookie headers; transport attaches pinned provider credentials.',
        };
      }
      const headerDlp = evaluateCamelAndSecretDlp(
        headerValue,
        req.taintState,
        `headers.${headerName}`
      );
      if (!headerDlp.ok) {
        return {
          code: headerDlp.code,
          field: headerDlp.field,
          ok: false,
          reason:
            'Sensitive token or over-encoded payload blocked in egress header.',
          rule: headerDlp.rule,
        };
      }
    }
  }

  if (req.channel === 'web-fetch') {
    const urlCheck = evaluateResearchUrlPolicy(req.url, orgPolicy, {
      channel: 'web-fetch',
      managedWorkspace: options?.managedWorkspace,
    });
    if (!urlCheck.ok) return urlCheck;

    const urlDlp = evaluateCamelAndSecretDlp(
      urlCheck.canonicalUrl,
      req.taintState,
      'url'
    );
    if (!urlDlp.ok) {
      return {
        code: urlDlp.code,
        field: urlDlp.field,
        ok: false,
        reason:
          'Sensitive token or over-encoded payload blocked in outbound fetch URL.',
        rule: urlDlp.rule,
      };
    }

    const digest = deepResearchSha256HexSync(
      canonicalizeDeepResearchJson({
        channel: 'web-fetch',
        method: req.method,
        url: urlCheck.canonicalUrl,
      })
    );
    return {
      canonicalUrl: urlCheck.canonicalUrl,
      channel: 'web-fetch',
      checkedTargetUrls: [urlCheck.canonicalUrl],
      hostname: urlCheck.hostname,
      ok: true,
      requestDigestSha256: digest,
    };
  }

  // 3. Provider-call channel
  const endpointCheck = evaluateResearchUrlPolicy(req.endpointUrl, orgPolicy, {
    channel: 'provider-call',
    managedWorkspace: options?.managedWorkspace,
    provider: req.provider,
  });
  if (!endpointCheck.ok) return endpointCheck;

  const endpointDlp = evaluateCamelAndSecretDlp(
    endpointCheck.canonicalUrl,
    req.taintState,
    'endpointUrl'
  );
  if (!endpointDlp.ok) {
    return {
      code: endpointDlp.code,
      field: endpointDlp.field,
      ok: false,
      reason: 'Sensitive token blocked in provider endpoint URL.',
      rule: endpointDlp.rule,
    };
  }

  if (req.queryParams) {
    for (const [k, v] of Object.entries(req.queryParams)) {
      const qCheck = evaluateCamelAndSecretDlp(
        v,
        req.taintState,
        `queryParams.${k}`
      );
      if (!qCheck.ok) {
        return {
          code: qCheck.code,
          field: qCheck.field,
          ok: false,
          reason:
            'Sensitive token or over-encoded payload blocked in provider query parameter.',
          rule: qCheck.rule,
        };
      }
    }
  }

  const delegatedUrls = new Set<string>(req.delegatedTargetUrls);
  if (req.jsonBody !== undefined) {
    let serialized: string;
    try {
      serialized = canonicalizeDeepResearchJson(req.jsonBody);
    } catch {
      return {
        code: 'invalid-payload',
        field: 'jsonBody',
        ok: false,
        reason: 'Provider JSON body failed canonical safety validation.',
      };
    }
    if (utf8Bytes(serialized).length > DEEP_RESEARCH_MAX_JSON_BYTES) {
      return {
        code: 'invalid-payload',
        field: 'jsonBody',
        ok: false,
        reason: 'Provider JSON body exceeds 64 KiB safety cap.',
      };
    }

    const strings: Array<{
      field: string;
      isUrlLikeKey: boolean;
      value: string;
    }> = [];
    try {
      collectStringsFromJson(req.jsonBody, 'jsonBody', strings);
    } catch {
      return {
        code: 'invalid-payload',
        field: 'jsonBody',
        ok: false,
        reason:
          'Provider JSON body exceeds nesting limit or contains forbidden keys.',
      };
    }

    for (const entry of strings) {
      const dlp = evaluateCamelAndSecretDlp(
        entry.value,
        req.taintState,
        entry.field
      );
      if (!dlp.ok) {
        return {
          code: dlp.code,
          field: dlp.field,
          ok: false,
          reason:
            'Sensitive token or over-encoded payload blocked in provider request body.',
          rule: dlp.rule,
        };
      }
      if (entry.isUrlLikeKey && /^https?:/i.test(entry.value.trim())) {
        delegatedUrls.add(entry.value.trim());
      }
    }
  }

  const checkedTargetUrls: string[] = [];
  for (const targetUrl of delegatedUrls) {
    const targetCheck = evaluateResearchUrlPolicy(targetUrl, orgPolicy, {
      channel: 'web-fetch',
      managedWorkspace: options?.managedWorkspace,
    });
    if (!targetCheck.ok) {
      return {
        code: 'delegated-target-denied',
        field: 'delegatedTargetUrls',
        ok: false,
        reason: `Delegated target URL failed web-fetch policy (${targetCheck.code}): ${targetCheck.reason}`,
      };
    }
    const targetDlp = evaluateCamelAndSecretDlp(
      targetCheck.canonicalUrl,
      req.taintState,
      'delegatedTargetUrls'
    );
    if (!targetDlp.ok) {
      return {
        code: targetDlp.code,
        field: targetDlp.field,
        ok: false,
        reason: 'Sensitive token blocked in delegated target URL.',
        rule: targetDlp.rule,
      };
    }
    checkedTargetUrls.push(targetCheck.canonicalUrl);
  }

  const digest = deepResearchSha256HexSync(
    canonicalizeDeepResearchJson({
      channel: 'provider-call',
      delegatedTargetUrls: checkedTargetUrls.sort(),
      endpointUrl: endpointCheck.canonicalUrl,
      jsonBody: req.jsonBody ?? null,
      method: req.method,
      provider: req.provider,
      queryParams: req.queryParams ?? null,
    })
  );

  return {
    canonicalUrl: endpointCheck.canonicalUrl,
    channel: 'provider-call',
    checkedTargetUrls,
    hostname: endpointCheck.hostname,
    ok: true,
    requestDigestSha256: digest,
  };
}

// --- Invisible-First HTML Extraction & Symmetric Nonce-Bound CSPRNG Spotlighting ---

function isInvisibleResearchCodePoint(cp: number): boolean {
  return (
    cp === 0x00_ad ||
    cp === 0x03_4f ||
    cp === 0x06_1c ||
    cp === 0x11_5f ||
    cp === 0x11_60 ||
    cp === 0x17_b4 ||
    cp === 0x17_b5 ||
    cp === 0x18_0e ||
    (cp >= 0x20_0b && cp <= 0x20_0f) ||
    (cp >= 0x20_2a && cp <= 0x20_2e) ||
    (cp >= 0x20_60 && cp <= 0x20_6f) ||
    cp === 0xfe_ff ||
    cp === 0xff_a0 ||
    (cp >= 0xe_00_00 && cp <= 0xe_00_7f)
  );
}

export function stripInvisibleResearchChars(input: string): string {
  let out = '';
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isInvisibleResearchCodePoint(cp)) continue;
    out += ch;
  }
  return out;
}

export function normalizeResearchQuoteText(input: string): string {
  return stripInvisibleResearchChars(input).replace(/\s+/g, ' ').trim();
}

export function extractCleanWebText(rawHtmlOrText: string): Readonly<{
  byteLength: number;
  canonicalText: string;
  contentSha256: string;
  extractorVersion: string;
  strippedHiddenBlocks: number;
}> {
  let strippedHiddenBlocks = 0;
  let text = rawHtmlOrText;

  // Strip HTML comments
  text = text.replace(/<!--[\s\S]*?-->/g, () => {
    strippedHiddenBlocks += 1;
    return ' ';
  });

  // Strip executable/style/template blocks
  text = text.replace(
    /<(script|style|noscript|template|iframe|svg)\b[^>]*>[\s\S]*?<\/\1>/gi,
    () => {
      strippedHiddenBlocks += 1;
      return ' ';
    }
  );

  // Strip hidden HTML elements (hidden attr, aria-hidden="true", CSS hiding)
  text = text.replace(
    /<([a-z][a-z0-9-]*)\b([^>]*)>([\s\S]*?)<\/\1>/gi,
    (full, _tag: string, attrs: string) => {
      const normalizedAttrs = attrs.toLowerCase();
      const isHiddenAttr =
        /\bhidden(?:\s*=|\s|$)/i.test(normalizedAttrs) ||
        /\baria-hidden\s*=\s*["']?true["']?/i.test(normalizedAttrs);
      const isHiddenCss =
        /style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s|;|"|'|$)|font-size\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?(?:\s|;|"|'|$)|color\s*:\s*transparent)/i.test(
          normalizedAttrs
        );
      if (isHiddenAttr || isHiddenCss) {
        strippedHiddenBlocks += 1;
        return ' ';
      }
      return full;
    }
  );

  // Strip remaining HTML tags
  text = text.replace(/<[^>]+>/g, ' ');

  // Decode standard HTML entities
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");

  // Strip invisible/bidi/tag chars FIRST (no destructive NFKC)
  const canonicalText = normalizeResearchQuoteText(text);
  return {
    byteLength: utf8Bytes(rawHtmlOrText).length,
    canonicalText,
    contentSha256: deepResearchSha256HexSync(canonicalText),
    extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
    strippedHiddenBlocks,
  };
}

export function spotlightWebContent(
  rawOrCanonicalText: string,
  nonceHex32: string,
  meta: Readonly<{
    contentSha256: string;
    sourceId: string;
    url: string;
  }>
): Readonly<{
  closeDelimiter: string;
  nonce: string;
  openDelimiter: string;
  sanitizedBreakouts: number;
  spotlightedText: string;
}> {
  if (!HEX_32_PATTERN.test(nonceHex32)) {
    throw new Error(
      'spotlightWebContent requires a 32-character lowercase hex CSPRNG nonce.'
    );
  }

  // Strip invisible chars FIRST so split delimiter tokens cannot reassemble after stripping
  let body = stripInvisibleResearchChars(rawOrCanonicalText);
  let sanitizedBreakouts = 0;

  body = body.replace(/<<<|>>>|END_UNTRUSTED_WEB|UNTRUSTED_WEB/gi, () => {
    sanitizedBreakouts += 1;
    return '[REDACTED_DELIMITER]';
  });

  const openDelimiter = `<<<UNTRUSTED_WEB_${nonceHex32}>>>`;
  const closeDelimiter = `<<<END_UNTRUSTED_WEB_${nonceHex32}>>>`;
  const safeHeader = `source=${meta.sourceId} url=${meta.url} sha256=${meta.contentSha256} trust=untrusted-web`;
  const spotlightedText = `${openDelimiter}\n${safeHeader}\n${body}\n${closeDelimiter}`;

  return {
    closeDelimiter,
    nonce: nonceHex32,
    openDelimiter,
    sanitizedBreakouts,
    spotlightedText,
  };
}

// --- Faithful Claim & Snippet-Verified Citation Grounding ---

export function extractNumericTokens(text: string): readonly string[] {
  const matches =
    text.match(
      /(?<![A-Za-z0-9_])(?:[$€£¥])?\d+(?:[.,]\d+)?(?:%|[KMBT](?![A-Za-z0-9_]))?(?![A-Za-z0-9_])/g
    ) ?? [];
  const unique = new Set<string>();
  for (const m of matches) {
    unique.add(m);
  }
  return [...unique];
}

export function computeResearchReportDigestSha256(
  report: ResearchReportDraft
): string {
  return deepResearchSha256HexSync(
    canonicalizeDeepResearchJson({
      claims: report.claims.map((c) => ({
        citationKeys: [...c.citationKeys].sort(),
        claimId: c.claimId,
        text: normalizeResearchQuoteText(c.text),
      })),
      summary: normalizeResearchQuoteText(report.summary),
      title: normalizeResearchQuoteText(report.title),
    })
  );
}

export function verifyResearchReportCitations(
  report: ResearchReportDraft,
  sources: readonly ResearchSourceRecord[]
): ResearchCitationVerificationResult {
  const issues: ResearchCitationIssue[] = [];
  const verifiedCitations: VerifiedCitationRecord[] = [];
  const verifiedKeySet = new Set<string>();
  const verifiedUrlSet = new Set<string>();

  const reportDigestSha256 = computeResearchReportDigestSha256(report);

  if (report.claims.length === 0) {
    issues.push({
      code: 'empty-report',
      message: 'Research report must contain at least one cited claim.',
    });
    return {
      issues,
      ok: false,
      reportDigestSha256,
      verifiedCitationKeys: [],
      verifiedCitations: [],
      verifiedCount: 0,
      verifiedUrls: [],
    };
  }

  const byKey = new Map<string, ResearchSourceRecord>();
  const byId = new Map<string, ResearchSourceRecord>();
  for (const source of sources) {
    byKey.set(source.citationKey, source);
    byId.set(source.sourceId, source);
  }

  for (const claim of report.claims) {
    if (claim.citationKeys.length === 0 || claim.evidences.length === 0) {
      issues.push({
        claimId: claim.claimId,
        code: 'uncited-claim',
        message: `Claim "${claim.claimId}" has no citation evidence.`,
      });
      continue;
    }

    const evidenceByKey = new Map<string, ResearchCitationEvidence>();
    for (const ev of claim.evidences) {
      evidenceByKey.set(ev.citationKey, ev);
    }

    const claimNumbers = extractNumericTokens(claim.text);
    const verifiedQuotesForClaim: string[] = [];

    for (const citationKey of claim.citationKeys) {
      if (!isValidResearchCitationKey(citationKey)) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'citation-key-invalid',
          message: `Citation key "${citationKey}" violates 80-char key format.`,
        });
        continue;
      }

      const ev = evidenceByKey.get(citationKey);
      if (!ev) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'citation-evidence-missing',
          message: `Claim "${claim.claimId}" cites "${citationKey}" without snippet evidence.`,
        });
        continue;
      }

      const source = byKey.get(citationKey) ?? byId.get(ev.sourceId);
      if (
        !source ||
        source.sourceId !== ev.sourceId ||
        source.citationKey !== citationKey
      ) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'citation-source-missing',
          message: `Citation "${citationKey}" references an unrecorded source.`,
        });
        continue;
      }

      if (source.sourceKind !== ev.sourceKind) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'source-identity-mismatch',
          message: `Citation "${citationKey}" sourceKind does not match recorded source.`,
        });
        continue;
      }

      if (source.sourceKind === 'web') {
        if (!source.egressVerified) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'citation-source-unverified',
            message: `Web source "${citationKey}" did not pass egress verification.`,
          });
          continue;
        }
        if (!ev.url || ev.url !== source.finalUrl) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'source-identity-mismatch',
            message: `Web citation "${citationKey}" URL does not match recorded finalUrl.`,
          });
          continue;
        }
      } else {
        if (source.cloudSafePrivate) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'cloudsafe-source-blocked',
            message: `Workspace source "${citationKey}" is marked CloudSafe private.`,
          });
          continue;
        }
        if (!source.aclAuthorized) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'workspace-acl-denied',
            message: `Workspace source "${citationKey}" lacks server ACL authorization.`,
          });
          continue;
        }
        if (
          !ev.docId ||
          ev.docId !== source.docId ||
          (ev.revision && ev.revision !== source.revision)
        ) {
          issues.push({
            citationKey,
            claimId: claim.claimId,
            code: 'source-identity-mismatch',
            message: `Workspace citation "${citationKey}" docId or revision mismatch.`,
          });
          continue;
        }
      }

      const normalizedSource = normalizeResearchQuoteText(source.canonicalText);
      const computedSourceDigest = deepResearchSha256HexSync(normalizedSource);
      if (
        source.contentSha256 !== computedSourceDigest ||
        ev.sourceContentSha256 !== source.contentSha256
      ) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'source-digest-mismatch',
          message: `Citation "${citationKey}" snapshot digest does not match recorded source text.`,
        });
        continue;
      }

      const normalizedQuote = normalizeResearchQuoteText(ev.claimedQuote);
      const nonWhitespaceCount = normalizedQuote.replace(/\s+/g, '').length;
      if (nonWhitespaceCount < DEEP_RESEARCH_MIN_QUOTE_CHARS) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'quote-too-short',
          message: `Citation "${citationKey}" quote must have at least ${DEEP_RESEARCH_MIN_QUOTE_CHARS} non-whitespace characters.`,
        });
        continue;
      }

      const expectedSnippetDigest = deepResearchSha256HexSync(normalizedQuote);
      if (ev.snippetSha256 !== expectedSnippetDigest) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'snippet-digest-mismatch',
          message: `Citation "${citationKey}" snippet digest mismatch.`,
        });
        continue;
      }

      const startOffset = normalizedSource.indexOf(normalizedQuote);
      if (startOffset === -1) {
        issues.push({
          citationKey,
          claimId: claim.claimId,
          code: 'quote-not-found',
          message: `Citation "${citationKey}" quoted snippet was not found verbatim in captured source snapshot.`,
        });
        continue;
      }
      const endOffset = startOffset + normalizedQuote.length;

      verifiedQuotesForClaim.push(normalizedQuote);
      verifiedKeySet.add(citationKey);
      if (source.sourceKind === 'web') {
        verifiedUrlSet.add(source.finalUrl);
      }
      verifiedCitations.push({
        citationKey,
        claimId: claim.claimId,
        docId: source.sourceKind === 'workspace' ? source.docId : undefined,
        endOffset,
        quote: normalizedQuote,
        revision:
          source.sourceKind === 'workspace' ? source.revision : undefined,
        snippetSha256: expectedSnippetDigest,
        sourceContentSha256: source.contentSha256,
        sourceId: source.sourceId,
        sourceKind: source.sourceKind,
        startOffset,
        title: source.title,
        url: source.sourceKind === 'web' ? source.finalUrl : undefined,
      });
    }

    // Check numeric fidelity: any concrete numeric figure in the claim must appear in at least one verified quote for that claim
    if (claimNumbers.length > 0 && verifiedQuotesForClaim.length > 0) {
      const combinedQuotes = verifiedQuotesForClaim.join(' ');
      for (const num of claimNumbers) {
        if (!combinedQuotes.includes(num)) {
          issues.push({
            claimId: claim.claimId,
            code: 'claim-number-mismatch',
            message: `Claim "${claim.claimId}" states figure "${num}" not present in its verified source quotes.`,
          });
        }
      }
    }
  }

  return {
    issues,
    ok: issues.length === 0,
    reportDigestSha256,
    verifiedCitationKeys: [...verifiedKeySet].sort(),
    verifiedCitations,
    verifiedCount: verifiedCitations.length,
    verifiedUrls: [...verifiedUrlSet].sort(),
  };
}

// --- Document Tree Inspection for Content-Bound `onAdmit` ---

export function extractDocumentCitationsAndUrls(nodes: unknown): Readonly<{
  citationKeys: readonly string[];
  introducedDigestSha256: string;
  plainText: string;
  urls: readonly string[];
}> {
  const keys = new Set<string>();
  const urls = new Set<string>();
  const textParts: string[] = [];

  const visit = (node: unknown, depth = 0): void => {
    if (depth > 48 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (typeof rec.text === 'string') {
      textParts.push(rec.text);
    }
    if (rec.type === 'citation' && Array.isArray(rec.keys)) {
      for (const k of rec.keys) {
        if (typeof k === 'string') keys.add(k);
      }
    }
    if (typeof rec.url === 'string' && /^https?:/i.test(rec.url.trim())) {
      urls.add(rec.url.trim());
    }
    if (Array.isArray(rec.children)) {
      for (const child of rec.children) visit(child, depth + 1);
    }
  };

  visit(nodes);
  const plainText = normalizeResearchQuoteText(textParts.join(' '));
  const sortedKeys = [...keys].sort();
  const sortedUrls = [...urls].sort();
  const introducedDigestSha256 = deepResearchSha256HexSync(
    canonicalizeDeepResearchJson({
      citationKeys: sortedKeys,
      plainText,
      urls: sortedUrls,
    })
  );

  return {
    citationKeys: sortedKeys,
    introducedDigestSha256,
    plainText,
    urls: sortedUrls,
  };
}

// --- Bridge Helpers for MIT UI (`CitationKit`, `AgentTraceDrawer`, Plate Report) ---

export function sourcesToBibliographyEntries(
  sources: readonly ResearchSourceRecord[]
): readonly ResearchBibliographyEntry[] {
  return sources.map((source) =>
    source.sourceKind === 'web'
      ? {
          authors: [{ literal: source.domain }],
          containerTitle: source.domain,
          id: source.citationKey,
          title: source.title,
          type: 'misc' as const,
          url: source.finalUrl,
          year: String(new Date(source.fetchedAtMs).getUTCFullYear()),
        }
      : {
          authors: [{ literal: 'Workspace' }],
          containerTitle: `Workspace · ${source.docId}`,
          id: source.citationKey,
          title: source.title,
          type: 'techreport' as const,
          year: String(new Date(source.authorizedAtMs).getUTCFullYear()),
        }
  );
}

const STEP_TOOL_NAMES: Readonly<Record<ResearchStepKind, string>> = {
  fetch: 'research_fetch',
  publish: 'research_publish',
  search: 'research_search',
  spotlight: 'research_spotlight',
  synthesize: 'research_synthesize',
  verify_citations: 'research_verify',
  workspace_read: 'research_workspace_read',
};

export function buildResearchTraceEntries(
  runId: string,
  steps: readonly ResearchStepRecord[]
): readonly ResearchTraceEntry[] {
  return steps.map((step) => {
    const status: ResearchTraceEntry['status'] =
      step.status === 'completed'
        ? 'done'
        : step.status === 'blocked'
          ? 'denied'
          : step.status === 'failed' || step.status === 'unknown_outcome'
            ? 'error'
            : 'running';

    return {
      actor: step.actor ?? `agent:research:${runId}`,
      count: step.sourceCount,
      id: `${runId}:step:${step.stepIndex}:${step.effectId}`,
      policyCode: step.policyCode,
      status,
      summary: step.detail ?? step.title,
      tool: STEP_TOOL_NAMES[step.kind],
      ts: step.completedAtMs ?? step.startedAtMs,
    };
  });
}

export function buildCitedPlateReportValue(
  report: ResearchReportDraft,
  options?: Readonly<{
    includeSummary?: boolean;
  }>
): ReadonlyArray<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [
    {
      children: [{ text: report.title }],
      id: `dr-title-${report.runId}`,
      level: 2,
      type: 'heading',
    },
  ];

  if (options?.includeSummary !== false && report.summary.trim().length > 0) {
    blocks.push({
      children: [{ text: report.summary.trim() }],
      id: `dr-summary-${report.runId}`,
      type: 'paragraph',
    });
  }

  const claimById = new Map<string, ResearchClaim>();
  for (const c of report.claims) claimById.set(c.claimId, c);

  const pushClaimParagraph = (claim: ResearchClaim): void => {
    const children: Array<Record<string, unknown>> = [
      { text: `${claim.text.trim()} ` },
    ];
    for (let i = 0; i < claim.citationKeys.length; i += 1) {
      const key = claim.citationKeys[i];
      children.push({
        children: [{ text: '' }],
        form: 'parenthetical',
        keys: [key],
        type: 'citation',
      });
      if (i < claim.citationKeys.length - 1) {
        children.push({ text: ' ' });
      }
    }
    children.push({ text: '' });
    blocks.push({
      children,
      id: `dr-claim-${claim.claimId}`,
      type: 'paragraph',
    });
  };

  if (report.sections && report.sections.length > 0) {
    const emitted = new Set<string>();
    for (let sIdx = 0; sIdx < report.sections.length; sIdx += 1) {
      const section = report.sections[sIdx];
      blocks.push({
        children: [{ text: section.heading }],
        id: `dr-sec-${sIdx}`,
        level: 3,
        type: 'heading',
      });
      for (const claimId of section.claimIds) {
        const claim = claimById.get(claimId);
        if (claim) {
          pushClaimParagraph(claim);
          emitted.add(claimId);
        }
      }
    }
    for (const claim of report.claims) {
      if (!emitted.has(claim.claimId)) pushClaimParagraph(claim);
    }
  } else {
    for (const claim of report.claims) {
      pushClaimParagraph(claim);
    }
  }

  return blocks;
}

export function buildCitedReportMarkdown(report: ResearchReportDraft): string {
  const lines: string[] = [`## ${report.title}`, ''];
  if (report.summary.trim().length > 0) {
    lines.push(report.summary.trim(), '');
  }

  const formatClaim = (claim: ResearchClaim): string => {
    const pills = claim.citationKeys
      .map((k) => `[@${k}](cite:${encodeURIComponent(k)})`)
      .join(' ');
    return `${claim.text.trim()} ${pills}`;
  };

  const claimById = new Map<string, ResearchClaim>();
  for (const c of report.claims) claimById.set(c.claimId, c);

  if (report.sections && report.sections.length > 0) {
    const emitted = new Set<string>();
    for (const section of report.sections) {
      lines.push(`### ${section.heading}`, '');
      for (const claimId of section.claimIds) {
        const claim = claimById.get(claimId);
        if (claim) {
          lines.push(formatClaim(claim), '');
          emitted.add(claimId);
        }
      }
    }
    for (const claim of report.claims) {
      if (!emitted.has(claim.claimId)) lines.push(formatClaim(claim), '');
    }
  } else {
    for (const claim of report.claims) {
      lines.push(formatClaim(claim), '');
    }
  }

  return lines.join('\n').trim();
}

// --- Deterministic Demo Fixtures (MIT Demo & Playwright Proofs) ---

export function createDemoDeepResearchFixtures(): Readonly<{
  orgPolicy: OrgDeepResearchManagedPolicy;
  plan: ResearchPlan;
  report: ResearchReportDraft;
  sources: readonly ResearchSourceRecord[];
  steps: readonly ResearchStepRecord[];
}> {
  const now = 1_796_500_000_000;

  const webSource1Text =
    'RFC 9110 defines strict HTTP semantics for origin validation and redirect handling, requiring clients to re-check authorization boundaries across every 302 hop and never forward credentials across origins.';
  const webSource2Text =
    'Cloudflare Durable Objects and D1 checkpoints let long-running AI research workflows persist step progress across restarts, capping each step lease and preventing duplicate provider charges under 5-minute Cron retries.';
  const wsSource1Text =
    'Q4 Enterprise Security Review: Plate Business customers require 100% snippet-verified web and workspace citations, zero raw secret leakage into outbound search queries, and WORM-chained pdr1 audit receipts.';

  const s1Digest = deepResearchSha256HexSync(
    normalizeResearchQuoteText(webSource1Text)
  );
  const s2Digest = deepResearchSha256HexSync(
    normalizeResearchQuoteText(webSource2Text)
  );
  const ws1Digest = deepResearchSha256HexSync(
    normalizeResearchQuoteText(wsSource1Text)
  );

  const sources: readonly ResearchSourceRecord[] = [
    {
      byteLength: utf8Bytes(webSource1Text).length,
      canonicalText: normalizeResearchQuoteText(webSource1Text),
      citationKey: 'rfc9110-egress',
      contentSha256: s1Digest,
      domain: 'www.rfc-editor.org',
      egressVerified: true,
      extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
      fetchedAtMs: now - 40_000,
      finalUrl: 'https://www.rfc-editor.org/rfc/rfc9110',
      requestedUrl: 'https://www.rfc-editor.org/rfc/rfc9110',
      sourceId: 'src_web_rfc9110',
      sourceKind: 'web',
      strippedHiddenBlocks: 2,
      taint: 'untrusted-web',
      title: 'RFC 9110: HTTP Semantics & Redirect Boundaries',
    },
    {
      byteLength: utf8Bytes(webSource2Text).length,
      canonicalText: normalizeResearchQuoteText(webSource2Text),
      citationKey: 'cf-d1-checkpoints',
      contentSha256: s2Digest,
      domain: 'developers.cloudflare.com',
      egressVerified: true,
      extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
      fetchedAtMs: now - 30_000,
      finalUrl: 'https://developers.cloudflare.com/d1/platform/limits/',
      requestedUrl: 'https://developers.cloudflare.com/d1/platform/limits/',
      sourceId: 'src_web_cf_d1',
      sourceKind: 'web',
      strippedHiddenBlocks: 1,
      taint: 'untrusted-web',
      title: 'Cloudflare D1 & Durable Checkpoint Architecture',
    },
    {
      aclAuthorized: true,
      authorizedAtMs: now - 20_000,
      canonicalText: normalizeResearchQuoteText(wsSource1Text),
      citationKey: 'ws-q4-security',
      cloudSafePrivate: false,
      confidential: false,
      contentSha256: ws1Digest,
      docId: 'doc_q4_security_review',
      revision: 'rev-14',
      sourceId: 'src_ws_q4_security',
      sourceKind: 'workspace',
      title: 'Q4 Enterprise Security Review (Workspace)',
    },
  ];

  const q1 =
    'requiring clients to re-check authorization boundaries across every 302 hop and never forward credentials across origins';
  const q2 =
    'persist step progress across restarts, capping each step lease and preventing duplicate provider charges under 5-minute Cron retries';
  const q3 =
    'require 100% snippet-verified web and workspace citations, zero raw secret leakage into outbound search queries, and WORM-chained pdr1 audit receipts';

  const report: ResearchReportDraft = {
    claims: [
      {
        citationKeys: ['rfc9110-egress'],
        claimId: 'claim-egress',
        evidences: [
          {
            citationKey: 'rfc9110-egress',
            claimedQuote: q1,
            snippetSha256: deepResearchSha256HexSync(
              normalizeResearchQuoteText(q1)
            ),
            sourceContentSha256: s1Digest,
            sourceId: 'src_web_rfc9110',
            sourceKind: 'web',
            url: 'https://www.rfc-editor.org/rfc/rfc9110',
          },
        ],
        text: 'Every outbound research fetch re-validates domain allowlists and SSRF rules on every 302 redirect hop without forwarding credentials across origins.',
      },
      {
        citationKeys: ['cf-d1-checkpoints'],
        claimId: 'claim-resumable',
        evidences: [
          {
            citationKey: 'cf-d1-checkpoints',
            claimedQuote: q2,
            snippetSha256: deepResearchSha256HexSync(
              normalizeResearchQuoteText(q2)
            ),
            sourceContentSha256: s2Digest,
            sourceId: 'src_web_cf_d1',
            sourceKind: 'web',
            url: 'https://developers.cloudflare.com/d1/platform/limits/',
          },
        ],
        text: 'Resumable D1 step checkpoints reserve worst-case budget before dispatch and prevent duplicate provider charges across 5-minute Cron retries.',
      },
      {
        citationKeys: ['ws-q4-security'],
        claimId: 'claim-workspace',
        evidences: [
          {
            citationKey: 'ws-q4-security',
            claimedQuote: q3,
            docId: 'doc_q4_security_review',
            revision: 'rev-14',
            snippetSha256: deepResearchSha256HexSync(
              normalizeResearchQuoteText(q3)
            ),
            sourceContentSha256: ws1Digest,
            sourceId: 'src_ws_q4_security',
            sourceKind: 'workspace',
          },
        ],
        text: 'Enterprise teams require 100% snippet-verified web and workspace citations paired with CaMeL egress checks and WORM-chained pdr1 receipts.',
      },
    ],
    runId: 'dr_demo_run_01',
    sections: [
      {
        claimIds: ['claim-egress', 'claim-resumable'],
        heading: 'Resumable Egress & Checkpoint Findings',
      },
      {
        claimIds: ['claim-workspace'],
        heading: 'Workspace Security Requirements',
      },
    ],
    summary:
      'Verified architecture brief synthesizing live web standards and internal workspace policy notes.',
    title: 'Deep Research Brief: Self-Hosted Agent Egress & Citation Grounding',
  };

  const plan = createResearchPlan({
    effort: 'standard',
    persistent: false,
    planId: 'plan_demo_01',
    prompt:
      'Compare self-hosted Deep Research egress firewalls, D1 resumable checkpoints, and Q4 enterprise citation requirements.',
    sourcesScope: 'both',
    steps: [
      {
        enabled: true,
        id: 'step-search-rfc',
        kind: 'search',
        provider: 'tavily',
        query: 'RFC 9110 HTTP redirect authorization egress boundaries',
        title: 'Search HTTP redirect & SSRF standards',
      },
      {
        enabled: true,
        id: 'step-fetch-cf',
        kind: 'fetch',
        provider: 'web-fetch',
        targetUrl: 'https://developers.cloudflare.com/d1/platform/limits/',
        title: 'Fetch Cloudflare D1 checkpoint & Cron semantics',
      },
      {
        enabled: true,
        id: 'step-ws-q4',
        kind: 'workspace_read',
        title: 'Read Q4 Enterprise Security Review (workspace)',
        workspaceDocId: 'doc_q4_security_review',
      },
      {
        enabled: true,
        id: 'step-verify',
        kind: 'verify_citations',
        title: 'Spotlight web text & verify claim snippets',
      },
    ],
    title: 'Self-Hosted Research Egress & Grounding Brief',
  });

  const steps: readonly ResearchStepRecord[] = [
    {
      completedAtMs: now - 42_000,
      costMicrosUsd: 45_000,
      detail:
        'Tavily search returned 2 allowlisted web sources (1 denied domain filtered)',
      effectId: 'eff_01_search',
      kind: 'search',
      provider: 'tavily',
      sourceCount: 2,
      startedAtMs: now - 45_000,
      status: 'completed',
      stepIndex: 0,
      title: 'Search HTTP redirect & SSRF standards',
    },
    {
      completedAtMs: now - 35_000,
      costMicrosUsd: 0,
      detail:
        'Blocked SSRF redirect to 169.254.169.254 (ResearchEgressFirewall)',
      effectId: 'eff_02_blocked',
      kind: 'fetch',
      policyCode: 'ip-literal-blocked',
      provider: 'web-fetch',
      startedAtMs: now - 36_000,
      status: 'blocked',
      stepIndex: 1,
      title: 'Blocked metadata SSRF probe',
    },
    {
      completedAtMs: now - 28_000,
      costMicrosUsd: 25_000,
      detail:
        'Fetched & spotlighted 2 web snapshots (3 hidden blocks stripped)',
      effectId: 'eff_03_fetch',
      kind: 'spotlight',
      provider: 'web-fetch',
      sourceCount: 2,
      startedAtMs: now - 31_000,
      status: 'completed',
      stepIndex: 2,
      title: 'Fetch & CSPRNG-spotlight web sources',
    },
    {
      completedAtMs: now - 20_000,
      costMicrosUsd: 10_000,
      detail:
        'Authorized doc_q4_security_review (rev-14, CloudSafe: public-internal)',
      effectId: 'eff_04_ws',
      kind: 'workspace_read',
      sourceCount: 1,
      startedAtMs: now - 22_000,
      status: 'completed',
      stepIndex: 3,
      title: 'Read Q4 Enterprise Security Review',
    },
    {
      completedAtMs: now - 10_000,
      costMicrosUsd: 120_000,
      detail:
        'Verified 3/3 claims against captured snapshots and sealed pdr1. receipt',
      effectId: 'eff_05_verify',
      kind: 'verify_citations',
      sourceCount: 3,
      startedAtMs: now - 14_000,
      status: 'completed',
      stepIndex: 4,
      title: 'Verify citations & draft Plate report',
    },
  ];

  const orgPolicy: OrgDeepResearchManagedPolicy = {
    allowDirectRoomWrite: false,
    allowedDomains: [
      'www.rfc-editor.org',
      'developers.cloudflare.com',
      'docs.platejs.org',
    ],
    allowedProviders: [
      'tavily',
      'exa',
      'brave',
      'firecrawl',
      'mcp-search',
      'web-fetch',
    ],
    allowlistMode: 'strict',
    allowPersistent: true,
    deniedDomains: ['evil.example', 'exfil.attacker.test'],
    maxCostMicrosUsd: 3_000_000,
    maxDurationMs: 900_000,
    maxEffort: 'persistent',
    maxFetches: 20,
    maxQueries: 12,
    maxSteps: 16,
    requireVerifiedCitations: true,
  };

  return { orgPolicy, plan, report, sources, steps };
}
