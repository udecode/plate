/**
 * Pure, zero-import isomorphic engine for live external data smart chips.
 * Byte-identical across MIT copied registry, Pro `@plate-pro/smart-chips`,
 * and Business `@plate-business/security-kernel`.
 */

export type SmartChipProviderId =
  | 'github'
  | 'hubspot'
  | 'linear'
  | 'salesforce';

/** Visual presentation variant (`inline`, `card`, or `embed`) persisted on a smart chip node. */
export type SmartChipAppearance = 'card' | 'embed' | 'inline';

/** Supported write-back mutation actions (`add_comment`, `update_stage`, or `update_status`). */
export type SmartChipActionType =
  | 'add_comment'
  | 'update_stage'
  | 'update_status';

/** Recognized external entity type across GitHub, Linear, HubSpot, and Salesforce URLs. */
export type SmartChipEntityKind =
  | 'github-issue'
  | 'github-pr'
  | 'hubspot-company'
  | 'hubspot-deal'
  | 'hubspot-ticket'
  | 'linear-issue'
  | 'salesforce-account'
  | 'salesforce-case'
  | 'salesforce-contact'
  | 'salesforce-opportunity';

/** Allowlisted external metadata field name projectable onto a smart chip. */
export type SmartChipFieldName =
  | 'amount'
  | 'assignee'
  | 'ci'
  | 'labels'
  | 'owner'
  | 'priority'
  | 'stage'
  | 'status'
  | 'title'
  | 'updatedAt';

/** Normalized CI check rollup status (`passing`, `failing`, `pending`, or `neutral`). */
export type SmartChipCiState = 'failing' | 'neutral' | 'passing' | 'pending';

/** Semantic visual tone for an external issue, PR, or deal status badge. */
export type SmartChipStatusTone =
  | 'blocked'
  | 'closed'
  | 'done'
  | 'draft'
  | 'in_progress'
  | 'merged'
  | 'open';

/** Normalized connector error classification (`invalid_request`, `rate_limited`, `timeout`, or `upstream_error`). */
export type SmartChipErrorCode =
  | 'invalid_request'
  | 'rate_limited'
  | 'timeout'
  | 'upstream_error';

/** Lifecycle state of a smart chip's live resolution (`idle`, `loading`, `resolved`, `unauthorized`, `unavailable`, or `error`). */
export type SmartChipResolutionStatus =
  | 'error'
  | 'idle'
  | 'loading'
  | 'resolved'
  | 'unauthorized'
  | 'unavailable';

/** Canonicalized provider, entity kind, resource ID, and fallback label parsed from an external URL. */
export type ParsedSmartChipUrl = Readonly<{
  canonicalUrl: string;
  fallbackLabel: string;
  kind: SmartChipEntityKind;
  provider: SmartChipProviderId;
  resourceId: string;
  workspace?: string;
}>;

/** Resolved assignee display name and optional avatar URL for a smart chip. */
export type SmartChipAssignee = Readonly<{
  avatarUrl?: string;
  name: string;
}>;

/** Resolved CI check state and optional label badge for a smart chip. */
export type SmartChipCiBadge = Readonly<{
  label?: string;
  state: SmartChipCiState;
}>;

/** Resolved status label paired with its semantic `SmartChipStatusTone`. */
export type SmartChipStatusBadge = Readonly<{
  label: string;
  tone: SmartChipStatusTone;
}>;

/** Viewer-scoped, allowlisted external entity payload displayed in a resolved smart chip. */
export type SmartChipResolvedData = Readonly<{
  amount?: string;
  assignee?: SmartChipAssignee;
  ci?: SmartChipCiBadge;
  labels?: readonly string[];
  owner?: string;
  priority?: string;
  stage?: string;
  status?: SmartChipStatusBadge;
  title?: string;
  updatedAt?: string;
}>;

/** Discriminated union representing a smart chip's current resolution state and viewer-scoped payload. */
export type SmartChipResolution =
  | Readonly<{ status: 'idle' | 'loading' }>
  | Readonly<{ provider: SmartChipProviderId; status: 'unauthorized' }>
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ code: SmartChipErrorCode; retryable?: boolean; status: 'error' }>
  | Readonly<{
      appearance: SmartChipAppearance;
      data: SmartChipResolvedData;
      etag?: string;
      fetchedAt: number;
      kind: SmartChipEntityKind;
      provider: SmartChipProviderId;
      resourceId: string;
      status: 'resolved';
    }>;

/** SSRF-guarded outbound HTTP request descriptor passed to a `SmartChipGuardedFetch` adapter. */
export type SmartChipGuardedFetchInput = Readonly<{
  body?: string;
  headers: Readonly<Record<string, string>>;
  maxResponseBytes: number;
  method: 'GET' | 'PATCH' | 'POST';
  provider: SmartChipProviderId;
  timeoutMs: number;
  url: string;
}>;

/** Bounded response or typed failure returned by a `SmartChipGuardedFetch` adapter. */
export type SmartChipGuardedFetchResult =
  | Readonly<{
      bodyText: string;
      headers?: Readonly<Record<string, string>>;
      ok: true;
      status: number;
    }>
  | Readonly<{ code: SmartChipErrorCode; ok: false }>;

/** Abstracted SSRF-checked fetch function injected into provider connectors. */
export type SmartChipGuardedFetch = (
  input: SmartChipGuardedFetchInput
) => Promise<SmartChipGuardedFetchResult>;

/** Provider connector resolution outcome returning resolved data, unauthorized, unavailable, or error. */
export type SmartChipConnectorResult =
  | Readonly<{ data: SmartChipResolvedData; etag?: string; status: 'resolved' }>
  | Readonly<{ status: 'unauthorized' }>
  | Readonly<{ reason: 'forbidden' | 'not_found'; status: 'inaccessible' }>
  | Readonly<{
      code: SmartChipErrorCode;
      retryable?: boolean;
      status: 'error';
    }>;

/** Provider connector write-back outcome returning applied data/ETag, conflict, or typed refusal. */
export type SmartChipConnectorActionResult =
  | Readonly<{ data: SmartChipResolvedData; etag: string; status: 'applied' }>
  | Readonly<{ currentEtag?: string; status: 'conflict' }>
  | Readonly<{ status: 'unauthorized' }>
  | Readonly<{ reason: 'forbidden' | 'not_found'; status: 'inaccessible' }>
  | Readonly<{
      code: SmartChipErrorCode;
      retryable?: boolean;
      status: 'error';
    }>;

/** Idempotent, `If-Match`-guarded write-back request payload sent to a smart chip connector. */
export type SmartChipActionInput = Readonly<{
  action: SmartChipActionType;
  idempotencyKey: string;
  ifMatch: string;
  payload: Readonly<Record<string, string>>;
  url: string;
}>;

/** Normalized write-back response including updated ETag, replay flag, and optional audit receipt. */
export type SmartChipActionResult =
  | Readonly<{
      action: SmartChipActionType;
      auditReceipt?: string;
      etag: string;
      idempotentReplay?: boolean;
      provider: SmartChipProviderId;
      resolution: SmartChipResolution;
      resourceId: string;
      status: 'applied';
    }>
  | Readonly<{ currentEtag?: string; status: 'conflict' }>
  | Readonly<{ provider: SmartChipProviderId; status: 'unauthorized' }>
  | Readonly<{ status: 'forbidden' }>
  | Readonly<{
      code: SmartChipErrorCode;
      retryable?: boolean;
      status: 'error';
    }>;

/** On-demand hover summary result derived strictly from post-projection viewer-scoped fields. */
export type SmartChipSummaryResult =
  | Readonly<{
      generatedAt: number;
      provider: SmartChipProviderId;
      resourceId: string;
      status: 'ready';
      summary: string;
    }>
  | Readonly<{ provider: SmartChipProviderId; status: 'unauthorized' }>
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{
      code: SmartChipErrorCode;
      retryable?: boolean;
      status: 'error';
    }>;

/** Provider adapter contract implementing live resolution and optional write-back execution. */
export type SmartChipConnector = Readonly<{
  executeAction?: (
    input: Readonly<{
      accessToken: string;
      action: SmartChipActionType;
      fetch: SmartChipGuardedFetch;
      ifMatch: string;
      parsed: ParsedSmartChipUrl;
      payload: Readonly<Record<string, string>>;
    }>
  ) => Promise<SmartChipConnectorActionResult>;
  provider: SmartChipProviderId;
  resolve: (
    input: Readonly<{
      accessToken: string;
      appearance: SmartChipAppearance;
      fetch: SmartChipGuardedFetch;
      parsed: ParsedSmartChipUrl;
    }>
  ) => Promise<SmartChipConnectorResult>;
}>;

/** Exact allowlist of upstream API hostnames permitted for each smart chip provider. */
export const SMART_CHIP_PROVIDER_API_HOSTS: Readonly<
  Record<SmartChipProviderId, readonly string[]>
> = {
  github: ['api.github.com'],
  hubspot: ['api.hubapi.com'],
  linear: ['api.linear.app'],
  salesforce: [],
};

/** Exhaustive allowlist of persisted properties permitted on a `smartChip` document node. */
export const SMART_CHIP_ALLOWED_NODE_KEYS: ReadonlySet<string> = new Set([
  'appearance',
  'authored',
  'children',
  'id',
  'type',
  'url',
]);

/** Set of valid `SmartChipActionType` identifiers accepted at request boundaries. */
export const SMART_CHIP_ACTION_TYPES: ReadonlySet<SmartChipActionType> =
  new Set(['add_comment', 'update_stage', 'update_status']);

/** Type guard verifying whether an unknown value is a valid `SmartChipAppearance`. */
export function isValidSmartChipAppearance(
  value: unknown
): value is SmartChipAppearance {
  return value === 'inline' || value === 'card' || value === 'embed';
}

/** Type guard verifying whether an unknown value is a valid `SmartChipActionType`. */
export function isValidSmartChipActionType(
  value: unknown
): value is SmartChipActionType {
  return (
    typeof value === 'string' &&
    SMART_CHIP_ACTION_TYPES.has(value as SmartChipActionType)
  );
}

/** Complete ordered list of all allowlisted smart chip metadata field names. */
export const SMART_CHIP_ALL_FIELDS: readonly SmartChipFieldName[] = [
  'title',
  'status',
  'assignee',
  'ci',
  'priority',
  'updatedAt',
  'amount',
  'stage',
  'labels',
  'owner',
];

export const SMART_CHIP_CI_STATES: ReadonlySet<string> = new Set([
  'failing',
  'neutral',
  'passing',
  'pending',
]);

export const SMART_CHIP_STATUS_TONES: ReadonlySet<string> = new Set([
  'blocked',
  'closed',
  'done',
  'draft',
  'in_progress',
  'merged',
  'open',
]);

/** Allowlist of text marks permitted on a `smartChip` node's empty void leaf child. */
export const SMART_CHIP_ALLOWED_VOID_LEAF_MARKS: ReadonlySet<string> = new Set([
  'bold',
  'code',
  'italic',
  'kbd',
  'strikethrough',
  'subscript',
  'superscript',
  'underline',
]);

const SMART_CHIP_AVATAR_HOSTS: ReadonlySet<string> = new Set([
  'avatars.githubusercontent.com',
  'cdn.hubspot.net',
  'lh3.googleusercontent.com',
  'public.linear.app',
]);

const SMART_CHIP_NODE_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

const SMART_CHIP_AUTHORED_ID_RE = /^[A-Za-z0-9._:@-]{1,64}$/;

const SMART_CHIP_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

const SMART_CHIP_ACTION_PAYLOAD_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

const MAX_ACTION_PAYLOAD_KEYS = 8;

const MAX_ACTION_PAYLOAD_VALUE_LENGTH = 512;

export const MAX_AUTHORED_MEMBERS = 32;

export const MAX_AUTHORED_OVER_STEPS = 16;

export const MAX_AUTHORED_OVER_LINKS = 8;

export function isAuthoredId(value: unknown): value is string {
  return typeof value === 'string' && SMART_CHIP_AUTHORED_ID_RE.test(value);
}

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasValidMarkBase(member: Record<string, unknown>): boolean {
  if (
    !isAuthoredId(member.author) ||
    typeof member.at !== 'number' ||
    !Number.isFinite(member.at) ||
    !isAuthoredId(member.change)
  ) {
    return false;
  }
  if (member.inc !== undefined && !isAuthoredId(member.inc)) {
    return false;
  }
  return true;
}

export function hasOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>
): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

export const AUTHORED_IN_KEYS = new Set(['ctx', 'kind']);

export const AUTHORED_AS_KEYS = new Set(['kind', 'values']);

export const AUTHORED_INSERT_KEYS = new Set([
  'at',
  'author',
  'change',
  'follows',
  'inc',
  'kind',
]);

export const AUTHORED_BASE_KEYS = new Set([
  'at',
  'author',
  'change',
  'inc',
  'kind',
]);

export const AUTHORED_KEYED_KEYS = new Set([
  'at',
  'author',
  'change',
  'inc',
  'key',
  'kind',
]);

export const AUTHORED_SPLIT_KEYS = new Set([
  'at',
  'author',
  'change',
  'cut',
  'inc',
  'kept',
  'kind',
  'side',
]);

export const AUTHORED_FORMAT_KEYS = new Set([
  'at',
  'author',
  'base',
  'before',
  'change',
  'id',
  'inc',
  'key',
  'kind',
  'over',
  'split',
  'write',
]);

/** Type guard validating safe, bounded `smartChip` node identifiers. */
export function isValidSmartChipNodeId(value: unknown): value is string {
  return typeof value === 'string' && SMART_CHIP_NODE_ID_RE.test(value);
}

/** Type guard validating safe, bounded write-back `idempotencyKey` strings. */
export function isValidSmartChipIdempotencyKey(
  value: unknown
): value is string {
  return typeof value === 'string' && SMART_CHIP_IDEMPOTENCY_KEY_RE.test(value);
}

/**
 * Deterministic post-projection extractive summary over viewer-authorized
 * `SmartChipResolvedData` fields only. Never inspects unprojected fields.
 */
export function buildProjectedSmartChipSummary(
  input: Readonly<{
    data: SmartChipResolvedData;
    kind: SmartChipEntityKind;
    provider: SmartChipProviderId;
  }>
): string {
  const { data } = input;
  const parts: string[] = [];
  if (data.title) parts.push(data.title);
  if (data.status) parts.push(`status ${data.status.label}`);
  if (data.stage) parts.push(`stage ${data.stage}`);
  if (data.amount) parts.push(`amount ${data.amount}`);
  if (data.priority) parts.push(`${data.priority} priority`);
  if (data.assignee) parts.push(`assigned to ${data.assignee.name}`);
  if (data.owner) parts.push(`owned by ${data.owner}`);
  if (data.ci) parts.push(`CI ${data.ci.label ?? data.ci.state}`);
  if (data.updatedAt) parts.push(`updated ${data.updatedAt}`);
  if (parts.length === 0) {
    return `Authorized ${input.provider} record with no visible summary fields.`;
  }
  return parts.join(' · ').slice(0, 320);
}

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const GITHUB_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,100}$/;

export const GITHUB_NUMBER_RE = /^[1-9]\d{0,9}$/;

export const LINEAR_WORKSPACE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;

export const LINEAR_ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{0,9}-[1-9]\d{0,7}$/i;

export const HUBSPOT_REGIONAL_HOST_RE = /^app-[a-z0-9-]{1,12}\.hubspot\.com$/i;

export const HUBSPOT_PORTAL_RE = /^[1-9]\d{0,15}$/;

export const HUBSPOT_RECORD_RE = /^[1-9]\d{0,18}$/;

const SALESFORCE_ORG_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const SALESFORCE_RECORD_ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * Strictly validates a Salesforce My Domain hostname (`<org>.my.salesforce.com`
 * or `<org>.<sandbox|develop>.my.salesforce.com`). Rejects bare
 * `my.salesforce.com`, wildcards, punycode labels, IP literals, ports, and
 * arbitrary suffixes.
 */
export function isValidSalesforceMyDomainHost(hostname: string): boolean {
  if (typeof hostname !== 'string') return false;
  const host = hostname.trim().toLowerCase();
  if (
    !host ||
    host.length > 253 ||
    hasControlChar(host) ||
    !host.endsWith('.my.salesforce.com')
  ) {
    return false;
  }

  const prefix = host.slice(0, -'.my.salesforce.com'.length);
  if (!prefix) return false;
  const labels = prefix.split('.');
  if (labels.length === 1) {
    const org = labels[0] ?? '';
    return !org.startsWith('xn--') && SALESFORCE_ORG_LABEL_RE.test(org);
  }
  if (labels.length === 2) {
    const [org = '', env = ''] = labels;
    return (
      !org.startsWith('xn--') &&
      SALESFORCE_ORG_LABEL_RE.test(org) &&
      (env === 'sandbox' || env === 'develop')
    );
  }
  return false;
}

export function normalizeSalesforceHost(hostname: string): string | null {
  const host = hostname.trim().toLowerCase();
  if (isValidSalesforceMyDomainHost(host)) {
    return host;
  }
  if (host.endsWith('.lightning.force.com')) {
    const prefix = host.slice(0, -'.lightning.force.com'.length);
    const candidate = `${prefix}.my.salesforce.com`;
    if (isValidSalesforceMyDomainHost(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function parseSalesforceObjectType(rawType: string): Readonly<{
  canonicalObject: 'Account' | 'Case' | 'Contact' | 'Opportunity';
  kind:
    | 'salesforce-account'
    | 'salesforce-case'
    | 'salesforce-contact'
    | 'salesforce-opportunity';
  labelNoun: string;
  resourceSegment: 'account' | 'case' | 'contact' | 'opportunity';
}> | null {
  switch (rawType.toLowerCase()) {
    case 'opportunity': {
      return {
        canonicalObject: 'Opportunity',
        kind: 'salesforce-opportunity',
        labelNoun: 'Opportunity',
        resourceSegment: 'opportunity',
      };
    }
    case 'account': {
      return {
        canonicalObject: 'Account',
        kind: 'salesforce-account',
        labelNoun: 'Account',
        resourceSegment: 'account',
      };
    }
    case 'contact': {
      return {
        canonicalObject: 'Contact',
        kind: 'salesforce-contact',
        labelNoun: 'Contact',
        resourceSegment: 'contact',
      };
    }
    case 'case': {
      return {
        canonicalObject: 'Case',
        kind: 'salesforce-case',
        labelNoun: 'Case',
        resourceSegment: 'case',
      };
    }
    default: {
      return null;
    }
  }
}

export const MAX_URL_LENGTH = 2048;

const MAX_FIELD_STRING_LENGTH = 240;

export const MAX_LABEL_COUNT = 12;

export const MAX_LABEL_LENGTH = 48;

function isSafeString(
  value: unknown,
  maxLength = MAX_FIELD_STRING_LENGTH
): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= maxLength &&
    !hasControlChar(trimmed)
  );
}

export function sanitizeString(
  value: unknown,
  maxLength = MAX_FIELD_STRING_LENGTH
): string | undefined {
  if (!isSafeString(value, maxLength)) return undefined;
  return value.trim();
}

/**
 * Validates and trims a flat string-valued write-back action payload. Rejects
 * prototype-pollution keys, control characters, and oversized maps.
 */
export function sanitizeSmartChipActionPayload(
  value: unknown
): Readonly<Record<string, string>> | null {
  if (!isPlainRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > MAX_ACTION_PAYLOAD_KEYS) {
    return null;
  }
  const clean: Record<string, string> = {};
  for (const [key, raw] of entries) {
    if (
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      !SMART_CHIP_ACTION_PAYLOAD_KEY_RE.test(key)
    ) {
      return null;
    }
    const sanitized = sanitizeString(raw, MAX_ACTION_PAYLOAD_VALUE_LENGTH);
    if (!sanitized) return null;
    clean[key] = sanitized;
  }
  return clean;
}

export function sanitizeHttpsAvatarUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_URL_LENGTH ||
    hasControlChar(trimmed) ||
    trimmed.includes('\\')
  ) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !SMART_CHIP_AVATAR_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function isSafeGitHubSegment(segment: string): boolean {
  return GITHUB_SEGMENT_RE.test(segment) && segment !== '.' && segment !== '..';
}

export function parseHubSpotObjectType(rawType: string): Readonly<{
  kind: 'hubspot-company' | 'hubspot-deal' | 'hubspot-ticket';
  labelNoun: string;
  objectTypeId: '0-2' | '0-3' | '0-5';
  resourceSegment: 'company' | 'deal' | 'ticket';
}> | null {
  switch (rawType.toLowerCase()) {
    case '0-3':
    case 'deal':
    case 'deals': {
      return {
        kind: 'hubspot-deal',
        labelNoun: 'Deal',
        objectTypeId: '0-3',
        resourceSegment: 'deal',
      };
    }
    case '0-2':
    case 'company':
    case 'companies': {
      return {
        kind: 'hubspot-company',
        labelNoun: 'Company',
        objectTypeId: '0-2',
        resourceSegment: 'company',
      };
    }
    case '0-5':
    case 'ticket':
    case 'tickets': {
      return {
        kind: 'hubspot-ticket',
        labelNoun: 'Ticket',
        objectTypeId: '0-5',
        resourceSegment: 'ticket',
      };
    }
    default: {
      return null;
    }
  }
}
