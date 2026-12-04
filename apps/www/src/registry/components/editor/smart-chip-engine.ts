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

export type SmartChipAppearance = 'card' | 'embed' | 'inline';

export type SmartChipActionType =
  | 'add_comment'
  | 'update_stage'
  | 'update_status';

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

export type SmartChipCiState = 'failing' | 'neutral' | 'passing' | 'pending';

export type SmartChipStatusTone =
  | 'blocked'
  | 'closed'
  | 'done'
  | 'draft'
  | 'in_progress'
  | 'merged'
  | 'open';

export type SmartChipErrorCode =
  | 'invalid_request'
  | 'rate_limited'
  | 'timeout'
  | 'upstream_error';

export type SmartChipResolutionStatus =
  | 'error'
  | 'idle'
  | 'loading'
  | 'resolved'
  | 'unauthorized'
  | 'unavailable';

export type ParsedSmartChipUrl = Readonly<{
  canonicalUrl: string;
  fallbackLabel: string;
  kind: SmartChipEntityKind;
  provider: SmartChipProviderId;
  resourceId: string;
  workspace?: string;
}>;

export type SmartChipAssignee = Readonly<{
  avatarUrl?: string;
  name: string;
}>;

export type SmartChipCiBadge = Readonly<{
  label?: string;
  state: SmartChipCiState;
}>;

export type SmartChipStatusBadge = Readonly<{
  label: string;
  tone: SmartChipStatusTone;
}>;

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

export type SmartChipGuardedFetchInput = Readonly<{
  body?: string;
  headers: Readonly<Record<string, string>>;
  maxResponseBytes: number;
  method: 'GET' | 'PATCH' | 'POST';
  provider: SmartChipProviderId;
  timeoutMs: number;
  url: string;
}>;

export type SmartChipGuardedFetchResult =
  | Readonly<{
      bodyText: string;
      headers?: Readonly<Record<string, string>>;
      ok: true;
      status: number;
    }>
  | Readonly<{ code: SmartChipErrorCode; ok: false }>;

export type SmartChipGuardedFetch = (
  input: SmartChipGuardedFetchInput
) => Promise<SmartChipGuardedFetchResult>;

export type SmartChipConnectorResult =
  | Readonly<{ data: SmartChipResolvedData; etag?: string; status: 'resolved' }>
  | Readonly<{ status: 'unauthorized' }>
  | Readonly<{ reason: 'forbidden' | 'not_found'; status: 'inaccessible' }>
  | Readonly<{
      code: SmartChipErrorCode;
      retryable?: boolean;
      status: 'error';
    }>;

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

export type SmartChipActionInput = Readonly<{
  action: SmartChipActionType;
  idempotencyKey: string;
  ifMatch: string;
  payload: Readonly<Record<string, string>>;
  url: string;
}>;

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

export const SMART_CHIP_PROVIDER_API_HOSTS: Readonly<
  Record<SmartChipProviderId, readonly string[]>
> = {
  github: ['api.github.com'],
  hubspot: ['api.hubapi.com'],
  linear: ['api.linear.app'],
  salesforce: [],
};

export const SMART_CHIP_ALLOWED_NODE_KEYS: ReadonlySet<string> = new Set([
  'appearance',
  'authored',
  'children',
  'id',
  'type',
  'url',
]);

export const SMART_CHIP_ACTION_TYPES: ReadonlySet<SmartChipActionType> =
  new Set(['add_comment', 'update_stage', 'update_status']);

export function isValidSmartChipAppearance(
  value: unknown
): value is SmartChipAppearance {
  return value === 'inline' || value === 'card' || value === 'embed';
}

export function isValidSmartChipActionType(
  value: unknown
): value is SmartChipActionType {
  return (
    typeof value === 'string' &&
    SMART_CHIP_ACTION_TYPES.has(value as SmartChipActionType)
  );
}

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

const SMART_CHIP_CI_STATES: ReadonlySet<string> = new Set([
  'failing',
  'neutral',
  'passing',
  'pending',
]);

const SMART_CHIP_STATUS_TONES: ReadonlySet<string> = new Set([
  'blocked',
  'closed',
  'done',
  'draft',
  'in_progress',
  'merged',
  'open',
]);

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
const MAX_AUTHORED_MEMBERS = 32;
const MAX_AUTHORED_OVER_STEPS = 16;
const MAX_AUTHORED_OVER_LINKS = 8;

function isAuthoredId(value: unknown): value is string {
  return typeof value === 'string' && SMART_CHIP_AUTHORED_ID_RE.test(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidSmartChipFormatKeyValue(key: string, value: unknown): boolean {
  if (SMART_CHIP_ALLOWED_VOID_LEAF_MARKS.has(key)) {
    return typeof value === 'boolean';
  }
  if (key === 'appearance') {
    return isValidSmartChipAppearance(value);
  }
  if (key === 'id') {
    return isValidSmartChipNodeId(value);
  }
  if (key === 'url') {
    return typeof value === 'string' && isCanonicalSmartChipUrl(value);
  }
  return false;
}

function isValidSmartChipFormatWrite(key: string, value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  if (value.kind === 'remove') {
    return keys.length === 1;
  }
  if (value.kind === 'set') {
    return (
      keys.length === 2 &&
      'value' in value &&
      isValidSmartChipFormatKeyValue(key, value.value)
    );
  }
  return false;
}

function isValidSmartChipFormatRecord(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > 12) return false;
  for (const [k, v] of entries) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      return false;
    }
    if (!isValidSmartChipFormatKeyValue(k, v)) {
      return false;
    }
  }
  return true;
}

function hasValidMarkBase(member: Record<string, unknown>): boolean {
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

function hasOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>
): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

const AUTHORED_IN_KEYS = new Set(['ctx', 'kind']);
const AUTHORED_AS_KEYS = new Set(['kind', 'values']);
const AUTHORED_INSERT_KEYS = new Set([
  'at',
  'author',
  'change',
  'follows',
  'inc',
  'kind',
]);
const AUTHORED_BASE_KEYS = new Set(['at', 'author', 'change', 'inc', 'kind']);
const AUTHORED_KEYED_KEYS = new Set([
  'at',
  'author',
  'change',
  'inc',
  'key',
  'kind',
]);
const AUTHORED_SPLIT_KEYS = new Set([
  'at',
  'author',
  'change',
  'cut',
  'inc',
  'kept',
  'kind',
  'side',
]);
const AUTHORED_FORMAT_KEYS = new Set([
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

function isValidSmartChipAuthoredMember(member: unknown): boolean {
  if (!isPlainRecord(member) || typeof member.kind !== 'string') {
    return false;
  }

  switch (member.kind) {
    case 'in': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_IN_KEYS) && isAuthoredId(member.ctx)
      );
    }
    case 'as': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_AS_KEYS) &&
        isValidSmartChipFormatRecord(member.values)
      );
    }
    case 'insert': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_INSERT_KEYS) &&
        hasValidMarkBase(member) &&
        (member.follows === undefined || isAuthoredId(member.follows))
      );
    }
    case 'delete':
    case 'held':
    case 'unwrap':
    case 'wrap': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_BASE_KEYS) &&
        hasValidMarkBase(member)
      );
    }
    case 'end': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_KEYED_KEYS) &&
        hasValidMarkBase(member) &&
        isAuthoredId(member.key)
      );
    }
    case 'join':
    case 'joined': {
      return (
        hasOnlyAllowedKeys(member, AUTHORED_KEYED_KEYS) &&
        hasValidMarkBase(member) &&
        (member.key === undefined || isAuthoredId(member.key))
      );
    }
    case 'split': {
      if (
        !hasOnlyAllowedKeys(member, AUTHORED_SPLIT_KEYS) ||
        !hasValidMarkBase(member) ||
        !isAuthoredId(member.cut) ||
        (member.side !== 'start' && member.side !== 'end')
      ) {
        return false;
      }
      if (
        member.kept !== undefined &&
        !isValidSmartChipFormatRecord(member.kept)
      ) {
        return false;
      }
      return true;
    }
    case 'format': {
      if (
        !hasOnlyAllowedKeys(member, AUTHORED_FORMAT_KEYS) ||
        !hasValidMarkBase(member) ||
        !isAuthoredId(member.id) ||
        typeof member.key !== 'string' ||
        (!SMART_CHIP_ALLOWED_VOID_LEAF_MARKS.has(member.key) &&
          member.key !== 'appearance' &&
          member.key !== 'id' &&
          member.key !== 'url')
      ) {
        return false;
      }
      const { key } = member;
      if (!isValidSmartChipFormatWrite(key, member.write)) {
        return false;
      }
      if (
        member.base !== undefined &&
        !isValidSmartChipFormatWrite(key, member.base)
      ) {
        return false;
      }
      if (
        member.before !== undefined &&
        member.before !== null &&
        !isValidSmartChipFormatKeyValue(key, member.before)
      ) {
        return false;
      }
      if (member.split !== undefined && !isAuthoredId(member.split)) {
        return false;
      }
      if (member.over !== undefined) {
        if (
          !Array.isArray(member.over) ||
          member.over.length > MAX_AUTHORED_OVER_STEPS
        ) {
          return false;
        }
        for (const step of member.over) {
          if (!Array.isArray(step) || step.length > MAX_AUTHORED_OVER_LINKS) {
            return false;
          }
          for (const link of step) {
            if (
              !isPlainRecord(link) ||
              Object.keys(link).length !== 2 ||
              !isAuthoredId(link.id) ||
              !isValidSmartChipFormatWrite(key, link.write)
            ) {
              return false;
            }
          }
        }
      }
      return true;
    }
    default: {
      return false;
    }
  }
}

export function isValidSmartChipAuthoredValue(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_AUTHORED_MEMBERS) {
    return false;
  }
  return value.every((member) => isValidSmartChipAuthoredMember(member));
}

export function isValidSmartChipNodeId(value: unknown): value is string {
  return typeof value === 'string' && SMART_CHIP_NODE_ID_RE.test(value);
}

export function isValidSmartChipIdempotencyKey(
  value: unknown
): value is string {
  return typeof value === 'string' && SMART_CHIP_IDEMPOTENCY_KEY_RE.test(value);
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

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const GITHUB_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const GITHUB_NUMBER_RE = /^[1-9]\d{0,9}$/;
const LINEAR_WORKSPACE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const LINEAR_ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{0,9}-[1-9]\d{0,7}$/i;
const HUBSPOT_REGIONAL_HOST_RE = /^app-[a-z0-9-]{1,12}\.hubspot\.com$/i;
const HUBSPOT_PORTAL_RE = /^[1-9]\d{0,15}$/;
const HUBSPOT_RECORD_RE = /^[1-9]\d{0,18}$/;
const SALESFORCE_ORG_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SALESFORCE_RECORD_ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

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

function normalizeSalesforceHost(hostname: string): string | null {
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

function parseSalesforceObjectType(rawType: string): Readonly<{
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

const MAX_URL_LENGTH = 2048;
const MAX_FIELD_STRING_LENGTH = 240;
const MAX_LABEL_COUNT = 12;
const MAX_LABEL_LENGTH = 48;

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

function sanitizeString(
  value: unknown,
  maxLength = MAX_FIELD_STRING_LENGTH
): string | undefined {
  if (!isSafeString(value, maxLength)) return undefined;
  return value.trim();
}

function sanitizeHttpsAvatarUrl(value: unknown): string | undefined {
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

function isSafeGitHubSegment(segment: string): boolean {
  return GITHUB_SEGMENT_RE.test(segment) && segment !== '.' && segment !== '..';
}

function parseHubSpotObjectType(rawType: string): Readonly<{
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

/**
 * Parses and canonicalizes a supported GitHub PR/issue, Linear issue, or
 * HubSpot deal/company/ticket HTTPS URL. Strips query parameters and fragments
 * so callers never persist untrusted query or fragment text in document JSON.
 */
export function parseSmartChipUrl(rawUrl: string): ParsedSmartChipUrl | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_URL_LENGTH ||
    hasControlChar(trimmed) ||
    trimmed.includes('\\')
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== ''
  ) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);

  if (host === 'github.com') {
    if (segments.length < 4 || segments.length > 5) return null;
    const [owner = '', repo = '', kindSegment = '', num = '', extra] = segments;
    if (!isSafeGitHubSegment(owner) || !isSafeGitHubSegment(repo)) return null;
    if (kindSegment !== 'pull' && kindSegment !== 'issues') return null;
    if (!GITHUB_NUMBER_RE.test(num)) return null;
    if (
      extra !== undefined &&
      extra !== 'files' &&
      extra !== 'commits' &&
      extra !== 'checks'
    ) {
      return null;
    }

    const kind: SmartChipEntityKind =
      kindSegment === 'pull' ? 'github-pr' : 'github-issue';
    const resourceKind = kind === 'github-pr' ? 'pr' : 'issue';
    return {
      canonicalUrl: `https://github.com/${owner}/${repo}/${kindSegment}/${num}`,
      fallbackLabel: `${owner}/${repo}#${num}`,
      kind,
      provider: 'github',
      resourceId: `github:${owner.toLowerCase()}/${repo.toLowerCase()}:${resourceKind}:${num}`,
      workspace: owner.toLowerCase(),
    };
  }

  if (host === 'linear.app') {
    if (segments.length < 3 || segments.length > 4) return null;
    const [workspace = '', kindSegment = '', issueKey = ''] = segments;
    if (kindSegment !== 'issue') return null;
    if (!LINEAR_WORKSPACE_RE.test(workspace)) return null;
    if (!LINEAR_ISSUE_KEY_RE.test(issueKey)) return null;

    const normalizedWorkspace = workspace.toLowerCase();
    const normalizedKey = issueKey.toUpperCase();
    return {
      canonicalUrl: `https://linear.app/${normalizedWorkspace}/issue/${normalizedKey}`,
      fallbackLabel: normalizedKey,
      kind: 'linear-issue',
      provider: 'linear',
      resourceId: `linear:${normalizedWorkspace}:${normalizedKey}`,
      workspace: normalizedWorkspace,
    };
  }

  if (host === 'app.hubspot.com' || HUBSPOT_REGIONAL_HOST_RE.test(host)) {
    if (segments[0] !== 'contacts') return null;
    const portalId = segments[1] ?? '';
    if (!HUBSPOT_PORTAL_RE.test(portalId)) return null;

    let rawObjectType = '';
    let recordId = '';

    if (segments.length === 5 && segments[2] === 'record') {
      rawObjectType = segments[3] ?? '';
      recordId = segments[4] ?? '';
    } else if (segments.length === 4) {
      rawObjectType = segments[2] ?? '';
      recordId = segments[3] ?? '';
    } else {
      return null;
    }

    if (!HUBSPOT_RECORD_RE.test(recordId)) return null;
    const mapped = parseHubSpotObjectType(rawObjectType);
    if (!mapped) return null;

    return {
      canonicalUrl: `https://${host}/contacts/${portalId}/record/${mapped.objectTypeId}/${recordId}`,
      fallbackLabel: `HubSpot ${mapped.labelNoun} #${recordId}`,
      kind: mapped.kind,
      provider: 'hubspot',
      resourceId: `hubspot:${portalId}:${mapped.resourceSegment}:${recordId}`,
      workspace: portalId,
    };
  }

  const sfHost = normalizeSalesforceHost(host);
  if (sfHost) {
    if (
      (segments.length === 4 || segments.length === 5) &&
      segments[0] === 'lightning' &&
      segments[1] === 'r' &&
      (segments.length === 4 || segments[4] === 'view')
    ) {
      const mapped = parseSalesforceObjectType(segments[2] ?? '');
      const recordId = segments[3] ?? '';
      if (!mapped || !SALESFORCE_RECORD_ID_RE.test(recordId)) {
        return null;
      }

      return {
        canonicalUrl: `https://${sfHost}/lightning/r/${mapped.canonicalObject}/${recordId}/view`,
        fallbackLabel: `Salesforce ${mapped.labelNoun} #${recordId}`,
        kind: mapped.kind,
        provider: 'salesforce',
        resourceId: `salesforce:${sfHost}:${mapped.resourceSegment}:${recordId}`,
        workspace: sfHost,
      };
    }
    return null;
  }

  return null;
}

/**
 * Returns true only when `rawUrl` is already in exact canonical smart-chip form
 * (lowercase host, no query string, no fragment, no leading/trailing spaces).
 */
export function isCanonicalSmartChipUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const parsed = parseSmartChipUrl(rawUrl);
  return parsed !== null && parsed.canonicalUrl === rawUrl;
}

/**
 * Allowlist-only viewer field projector. Returns ONLY validated fields listed
 * in `allowedFields` and never emits a data-dependent `redactedFields` oracle.
 */
export function projectSmartChipFields(
  data: SmartChipResolvedData,
  allowedFields: readonly SmartChipFieldName[]
): SmartChipResolvedData {
  if (!data || typeof data !== 'object' || !Array.isArray(allowedFields)) {
    return {};
  }

  const allowed = new Set<SmartChipFieldName>(allowedFields);
  const projected: {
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
  } = {};

  if (allowed.has('title')) {
    const title = sanitizeString(data.title);
    if (title) projected.title = title;
  }

  if (allowed.has('status') && data.status && typeof data.status === 'object') {
    const label = sanitizeString(data.status.label, 64);
    const { tone } = data.status;
    if (
      label &&
      typeof tone === 'string' &&
      SMART_CHIP_STATUS_TONES.has(tone)
    ) {
      projected.status = { label, tone };
    }
  }

  if (
    allowed.has('assignee') &&
    data.assignee &&
    typeof data.assignee === 'object'
  ) {
    const name = sanitizeString(data.assignee.name, 96);
    if (name) {
      const avatarUrl = sanitizeHttpsAvatarUrl(data.assignee.avatarUrl);
      projected.assignee = avatarUrl ? { avatarUrl, name } : { name };
    }
  }

  if (allowed.has('ci') && data.ci && typeof data.ci === 'object') {
    const { state } = data.ci;
    if (typeof state === 'string' && SMART_CHIP_CI_STATES.has(state)) {
      const label = sanitizeString(data.ci.label, 64);
      projected.ci = label ? { label, state } : { state };
    }
  }

  if (allowed.has('priority')) {
    const priority = sanitizeString(data.priority, 48);
    if (priority) projected.priority = priority;
  }

  if (allowed.has('updatedAt')) {
    const updatedAt = sanitizeString(data.updatedAt, 64);
    if (updatedAt) projected.updatedAt = updatedAt;
  }

  if (allowed.has('amount')) {
    const amount = sanitizeString(data.amount, 64);
    if (amount) projected.amount = amount;
  }

  if (allowed.has('stage')) {
    const stage = sanitizeString(data.stage, 64);
    if (stage) projected.stage = stage;
  }

  if (allowed.has('owner')) {
    const owner = sanitizeString(data.owner, 96);
    if (owner) projected.owner = owner;
  }

  if (allowed.has('labels') && Array.isArray(data.labels)) {
    const cleanLabels: string[] = [];
    for (const raw of data.labels) {
      if (cleanLabels.length >= MAX_LABEL_COUNT) break;
      const clean = sanitizeString(raw, MAX_LABEL_LENGTH);
      if (clean && !cleanLabels.includes(clean)) {
        cleanLabels.push(clean);
      }
    }
    if (cleanLabels.length > 0) {
      projected.labels = cleanLabels;
    }
  }

  return projected;
}

/**
 * Collapses `forbidden` and `not_found` into one identical opaque wire shell so
 * unauthorized viewers cannot probe whether a private resource exists.
 */
export function collapseInaccessibleResolution(
  _reason: 'forbidden' | 'not_found'
): Readonly<{ status: 'unavailable' }> {
  return { status: 'unavailable' };
}

/**
 * Validates that a `smartChip` AST node carries strictly canonical identity
 * (`{ type, url, children: [{ text: '' }], id?, authored? }`) and zero
 * smuggled external metadata on the element or its void leaf.
 */
export function findSmartChipViolations(
  node: Readonly<Record<string, unknown>>
): readonly string[] {
  const violations: string[] = [];

  if (node.type !== 'smartChip') {
    violations.push('invalid-node-type');
  }

  for (const key of Object.keys(node)) {
    if (!SMART_CHIP_ALLOWED_NODE_KEYS.has(key)) {
      violations.push(`disallowed-prop:${key}`);
    }
  }

  if (
    node.appearance !== undefined &&
    !isValidSmartChipAppearance(node.appearance)
  ) {
    violations.push('invalid-appearance');
  }

  if (node.id !== undefined && !isValidSmartChipNodeId(node.id)) {
    violations.push('invalid-node-id');
  }

  if (
    node.authored !== undefined &&
    !isValidSmartChipAuthoredValue(node.authored)
  ) {
    violations.push('invalid-authored-prop');
  }

  if (typeof node.url !== 'string' || !isCanonicalSmartChipUrl(node.url)) {
    violations.push('non-canonical-url');
  }

  const { children } = node;
  if (!Array.isArray(children) || children.length !== 1) {
    violations.push('invalid-void-children');
    return violations;
  }

  const leaf = children[0];
  if (!leaf || typeof leaf !== 'object' || Array.isArray(leaf)) {
    violations.push('invalid-void-leaf');
    return violations;
  }

  const leafRecord = leaf as Record<string, unknown>;
  if (leafRecord.text !== '') {
    violations.push('non-empty-void-text');
  }

  for (const [key, value] of Object.entries(leafRecord)) {
    if (key === 'text') continue;
    if (key === 'authored') {
      if (!isValidSmartChipAuthoredValue(value)) {
        violations.push('invalid-leaf-authored');
      }
      continue;
    }
    if (!SMART_CHIP_ALLOWED_VOID_LEAF_MARKS.has(key)) {
      violations.push(`disallowed-leaf-prop:${key}`);
      continue;
    }
    if (typeof value !== 'boolean') {
      violations.push(`disallowed-leaf-value:${key}`);
    }
  }

  return violations;
}
