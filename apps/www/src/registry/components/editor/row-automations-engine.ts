// Zero-import deterministic row automation engine shared byte-identically
// across MIT @plate/row-automations, Pro @plate-pro/database-block, and
// Business @plate-business/security-kernel (strict ES2023 + DOM, zero Node deps).

export type RowScalarValue =
  | boolean
  | number
  | readonly string[]
  | string
  | null;

export type RowAutomationRow = Readonly<{
  createdBy?: string;
  id: string;
  lastEditedBy?: string;
  lockApprovedAt?: string;
  lockApprovedBy?: string;
  locked?: boolean;
  lockedReason?: string;
  pendingProposers?: readonly string[];
  revision: number;
  values: Readonly<Record<string, RowScalarValue>>;
}>;

export type RowConditionOperator =
  | 'contains'
  | 'empty'
  | 'eq'
  | 'gt'
  | 'gte'
  | 'in'
  | 'lt'
  | 'lte'
  | 'neq'
  | 'notEmpty'
  | 'notIn';

export type RowFieldCondition = Readonly<{
  field: string;
  op: RowConditionOperator;
  value?: RowScalarValue;
}>;

export type RowCondition =
  | Readonly<{ all: readonly RowCondition[] }>
  | Readonly<{ any: readonly RowCondition[] }>
  | RowFieldCondition;

export type RowActionStep =
  | Readonly<{
      kind: 'approveAndLock';
      patch?: Readonly<Record<string, RowScalarValue>>;
      reason?: string;
    }>
  | Readonly<{
      kind: 'lockRow';
      reason?: string;
    }>
  | Readonly<{
      allowDecision?: boolean;
      editableFields: readonly string[];
      kind: 'requestUpdate';
      message?: string;
      recipientEmail?: string;
      recipientField?: string;
      ttlSec?: number;
      visibleFields?: readonly string[];
    }>
  | Readonly<{
      kind: 'setFields';
      patch: Readonly<Record<string, RowScalarValue>>;
    }>
  | Readonly<{
      eventType: string;
      includeFields?: readonly string[];
      kind: 'webhook';
      url: string;
    }>;

export type RowButtonVariant =
  | 'default'
  | 'destructive'
  | 'outline'
  | 'secondary';

export type RowButtonDefinition = Readonly<{
  actions: readonly RowActionStep[];
  allowedRoles?: readonly string[];
  confirmMessage?: string;
  disableIf?: RowCondition;
  id: string;
  label: string;
  requiresApproval?: boolean;
  requiresDistinctApprover?: boolean;
  variant?: RowButtonVariant;
}>;

export type RowAutomationTrigger =
  | Readonly<{ buttonId: string; kind: 'button' }>
  | Readonly<{ fields: readonly string[]; kind: 'fieldChange' }>
  | Readonly<{ cron: string; filter?: RowCondition; kind: 'schedule' }>
  | Readonly<{
      field: string;
      from?: readonly RowScalarValue[];
      kind: 'statusChange';
      to: readonly RowScalarValue[];
    }>;

export type RowAutomationRule = Readonly<{
  actions: readonly RowActionStep[];
  enabled: boolean;
  id: string;
  maxDepth?: number;
  name: string;
  trigger: RowAutomationTrigger;
  when?: RowCondition;
}>;

export type RowAutomationActor = Readonly<{
  actorId: string;
  isAgent?: boolean;
  isSystem?: boolean;
  roles?: readonly string[];
}>;

export type RowUpdateRequestStatus =
  | 'approved'
  | 'declined'
  | 'expired'
  | 'pending'
  | 'revoked'
  | 'submitted';

export type RowUpdateRequestDecision = 'approve' | 'decline';

export type RowUpdateRequest = Readonly<{
  allowDecision: boolean;
  createdAt: string;
  decision?: RowUpdateRequestDecision;
  editableFields: readonly string[];
  expiresAt: string;
  fieldDigest: string;
  message?: string;
  recipientEmail: string;
  requestId: string;
  requesterId: string;
  rowId: string;
  rowRevision: number;
  status: RowUpdateRequestStatus;
  submittedAt?: string;
  submittedBy?: string;
  submittedPatch?: Readonly<Record<string, RowScalarValue>>;
  tableId: string;
  visibleFields: readonly string[];
}>;

export type ProjectedUpdateRequestView = Readonly<{
  allowDecision: boolean;
  editableFields: readonly string[];
  editableValues: Readonly<Record<string, RowScalarValue>>;
  expiresAt: string;
  fieldDigest: string;
  message?: string;
  recipientEmail: string;
  requestId: string;
  rowId: string;
  rowRevision: number;
  status: RowUpdateRequestStatus;
  tableId: string;
  visibleFields: readonly string[];
  visibleValues: Readonly<Record<string, RowScalarValue>>;
}>;

export type PlannedWebhookDispatch = Readonly<{
  correlationId: string;
  eventId: string;
  eventType: string;
  hopDepth: number;
  maxHopDepth: number;
  payload: Readonly<Record<string, RowScalarValue>>;
  rowId: string;
  ruleId?: string;
  tableId: string;
  url: string;
  visitedRuleRows: readonly string[];
}>;

export type RowAutomationRunStatus =
  | 'blocked'
  | 'executed'
  | 'loop-capped'
  | 'replayed';

export type RowAutomationRunRecord = Readonly<{
  actorId: string;
  actorIsAgent?: boolean;
  buttonId?: string;
  changedFields: readonly string[];
  correlationId: string;
  createdUpdateRequestId?: string;
  hopDepth: number;
  idempotencyKey: string;
  reason?: string;
  requestId?: string;
  rowId: string;
  ruleId?: string;
  runId: string;
  status: RowAutomationRunStatus;
  tableId: string;
  timestamp: string;
  triggerKind:
    | 'button'
    | 'fieldChange'
    | 'schedule'
    | 'statusChange'
    | 'unlock'
    | 'updateRequest';
  webhookCount: number;
}>;

export type RowAutomationErrorCode =
  | 'actor-required'
  | 'agent-approver-forbidden'
  | 'button-disabled'
  | 'button-not-found'
  | 'cron-invalid'
  | 'duplicate-unlock-approver'
  | 'field-forbidden'
  | 'idempotency-replayed'
  | 'invalid-patch'
  | 'loop-depth-exceeded'
  | 'recipient-invalid'
  | 'role-not-authorized'
  | 'row-approved-locked'
  | 'row-not-locked'
  | 'rule-cycle-detected'
  | 'self-approval-forbidden'
  | 'step-limit-exceeded'
  | 'system-actor-forbidden'
  | 'update-request-already-consumed'
  | 'update-request-decision-forbidden'
  | 'update-request-expired'
  | 'update-request-field-forbidden'
  | 'update-request-revision-drift';

export type RowAutomationExecutionResult = Readonly<{
  code?: RowAutomationErrorCode;
  createdUpdateRequests: readonly RowUpdateRequest[];
  ok: boolean;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  reason?: string;
  row: RowAutomationRow;
  runs: readonly RowAutomationRunRecord[];
}>;

export type RowUpdateRequestSubmissionResult = Readonly<{
  code?: RowAutomationErrorCode;
  createdUpdateRequests: readonly RowUpdateRequest[];
  ok: boolean;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  reason?: string;
  request: RowUpdateRequest;
  row: RowAutomationRow;
  runs: readonly RowAutomationRunRecord[];
}>;

export type ParsedCronExpression = Readonly<{
  daysOfMonth: ReadonlySet<number>;
  daysOfWeek: ReadonlySet<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
  expression: string;
  hours: ReadonlySet<number>;
  minutes: ReadonlySet<number>;
  months: ReadonlySet<number>;
}>;

export type ExecuteRowButtonInput = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  button: RowButtonDefinition;
  completedIdempotencyKeys?: ReadonlySet<string>;
  correlationId?: string;
  hopDepth?: number;
  idempotencyKey?: string;
  maxHops?: number;
  nowMs: number;
  row: RowAutomationRow;
  rules?: readonly RowAutomationRule[];
  tableId: string;
  visitedRuleRows?: readonly string[];
}>;

export type EvaluateRowTriggersInput = Readonly<{
  actor: RowAutomationActor;
  afterRow: RowAutomationRow;
  beforeRow: RowAutomationRow;
  completedIdempotencyKeys?: ReadonlySet<string>;
  correlationId?: string;
  hopDepth?: number;
  maxHops?: number;
  nowMs: number;
  rules: readonly RowAutomationRule[];
  tableId: string;
  visitedRuleRows?: readonly string[];
}>;

export type CreateRowUpdateRequestInput = Readonly<{
  allowDecision?: boolean;
  editableFields: readonly string[];
  message?: string;
  nowMs: number;
  recipientEmail: string;
  requestId?: string;
  requesterId: string;
  row: RowAutomationRow;
  tableId: string;
  ttlSec?: number;
  visibleFields?: readonly string[];
}>;

export type SubmitRowUpdateRequestInput = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  completedIdempotencyKeys?: ReadonlySet<string>;
  decision?: RowUpdateRequestDecision;
  enforceDistinctApprover?: boolean;
  idempotencyKey?: string;
  maxHops?: number;
  nowMs: number;
  patch: Readonly<Record<string, RowScalarValue>>;
  request: RowUpdateRequest;
  row: RowAutomationRow;
  rules?: readonly RowAutomationRule[];
}>;

export type UnlockApprovedRowInput = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  nowMs: number;
  reason?: string;
  row: RowAutomationRow;
  tableId: string;
}>;

export type EvaluateCronRulesInput = Readonly<{
  afterMs: number;
  completedSlotRowKeys?: ReadonlySet<string>;
  maxHops?: number;
  maxRowsPerTick?: number;
  maxSlotsPerRule?: number;
  nowMs: number;
  rows: readonly RowAutomationRow[];
  rules: readonly RowAutomationRule[];
  tableId: string;
}>;

export type CronEvaluationResult = Readonly<{
  createdUpdateRequests: readonly RowUpdateRequest[];
  dueSlotsByRule: Readonly<Record<string, readonly string[]>>;
  executedCount: number;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  rows: readonly RowAutomationRow[];
  runs: readonly RowAutomationRunRecord[];
  skippedIdempotentCount: number;
}>;

export const DEFAULT_MAX_CASCADE_HOPS = 4;
export const HARD_MAX_CASCADE_HOPS = 10;
export const MAX_ACTIONS_PER_RULE = 25;
export const MAX_RULES_PER_TABLE = 50;
export const MAX_CONDITION_DEPTH = 8;
export const MAX_CRON_LIST_ITEMS = 64;
export const MAX_CRON_LOOKBACK_MINUTES = 7 * 24 * 60;
export const DEFAULT_UPDATE_REQUEST_TTL_SEC = 7 * 24 * 60 * 60;
export const MAX_UPDATE_REQUEST_TTL_SEC = 30 * 24 * 60 * 60;

const BLOCKED_KEYS = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'prototype',
  'toLocaleString',
  'toString',
  'valueOf',
]);

// Leap-year max days per month (1..12) to reject static impossible dates such as Feb 30 or Apr 31.
const MAX_DAYS_PER_MONTH: readonly number[] = [
  0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
];

const SHA256_K: readonly number[] = [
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
];

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function encodeUtf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input);
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const cp = input.codePointAt(i) ?? 0;
    if (cp > 0xff_ff) i += 1;
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x8_00) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x1_00_00) {
      bytes.push(
        0xe0 | (cp >> 12),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

/** Pure synchronous FIPS 180-4 SHA-256 hex digest with zero runtime imports. */
export function sha256HexSync(input: string): string {
  const bytes = encodeUtf8Bytes(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x1_00_00_00_00);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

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
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const w16 = w[i - 16] ?? 0;
      const w7 = w[i - 7] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w16 + s0 + w7 + s1) >>> 0;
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
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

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

export function isBlockedAutomationKey(key: string): boolean {
  if (!key || key.length > 128) return true;
  if (BLOCKED_KEYS.has(key) || key in Object.prototype) return true;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isValidRowScalarValue(value: unknown): value is RowScalarValue {
  if (value === null) return true;
  if (typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'string');
  }
  return false;
}

function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalAutomationJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalAutomationJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort(compareCodeUnit);
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalAutomationJson(obj[key])}`)
    .join(',')}}`;
}

export function normalizeRowScalarEquality(
  a: RowScalarValue | undefined,
  b: RowScalarValue | undefined
): boolean {
  const left = a === undefined ? null : a;
  const right = b === undefined ? null : b;
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (left[i] !== right[i]) return false;
    }
    return true;
  }
  return false;
}

function toFiniteNumber(value: RowScalarValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isEmptyScalar(value: RowScalarValue | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

export function evaluateRowCondition(
  row: RowAutomationRow,
  condition: RowCondition,
  depth = 0
): boolean {
  if (depth > MAX_CONDITION_DEPTH) return false;
  if ('all' in condition) {
    return condition.all.every((child) =>
      evaluateRowCondition(row, child, depth + 1)
    );
  }
  if ('any' in condition) {
    return condition.any.some((child) =>
      evaluateRowCondition(row, child, depth + 1)
    );
  }
  if (isBlockedAutomationKey(condition.field)) return false;

  const actual: RowScalarValue = Object.hasOwn(row.values, condition.field)
    ? (row.values[condition.field] ?? null)
    : null;
  const expected = condition.value;

  switch (condition.op) {
    case 'empty': {
      return isEmptyScalar(actual);
    }
    case 'notEmpty': {
      return !isEmptyScalar(actual);
    }
    case 'eq': {
      return normalizeRowScalarEquality(actual, expected);
    }
    case 'neq': {
      return !normalizeRowScalarEquality(actual, expected);
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const lhs = toFiniteNumber(actual);
      const rhs = toFiniteNumber(expected);
      if (lhs === null || rhs === null) return false;
      if (condition.op === 'gt') return lhs > rhs;
      if (condition.op === 'gte') return lhs >= rhs;
      if (condition.op === 'lt') return lhs < rhs;
      return lhs <= rhs;
    }
    case 'in': {
      if (!Array.isArray(expected)) return false;
      if (Array.isArray(actual)) {
        return actual.some((item) => expected.includes(item));
      }
      return typeof actual === 'string' && expected.includes(actual);
    }
    case 'notIn': {
      if (!Array.isArray(expected)) return true;
      if (Array.isArray(actual)) {
        return actual.every((item) => !expected.includes(item));
      }
      return !(typeof actual === 'string' && expected.includes(actual));
    }
    case 'contains': {
      if (typeof expected !== 'string') return false;
      const needle = expected.toLowerCase();
      if (typeof actual === 'string') {
        return actual.toLowerCase().includes(needle);
      }
      if (Array.isArray(actual)) {
        return actual.some((item) => item.toLowerCase().includes(needle));
      }
      return false;
    }
    default: {
      return false;
    }
  }
}

export function collectRowProposers(
  row: RowAutomationRow,
  extraRequesterId?: string
): ReadonlySet<string> {
  const proposers = new Set<string>();
  const add = (candidate?: string): void => {
    const trimmed = candidate?.trim();
    if (trimmed) proposers.add(trimmed.toLowerCase());
  };
  add(row.createdBy);
  add(row.lastEditedBy);
  add(extraRequesterId);
  if (row.pendingProposers) {
    for (const proposer of row.pendingProposers) {
      add(proposer);
    }
  }
  return proposers;
}

export function checkRowApprovalSod(
  input: Readonly<{
    actor: RowAutomationActor;
    allowAgentApproval?: boolean;
    enforceDistinctApprover?: boolean;
    requesterId?: string;
    row: RowAutomationRow;
  }>
): Readonly<{ code?: RowAutomationErrorCode; ok: boolean; reason?: string }> {
  const actorId = input.actor.actorId.trim();
  if (!actorId) {
    return {
      code: 'actor-required',
      ok: false,
      reason: 'An authenticated actor is required for approval.',
    };
  }
  if (input.actor.isSystem) {
    return {
      code: 'system-actor-forbidden',
      ok: false,
      reason: 'System actors cannot approve or sign off rows.',
    };
  }
  if (input.actor.isAgent && !input.allowAgentApproval) {
    return {
      code: 'agent-approver-forbidden',
      ok: false,
      reason: 'AI agents cannot approve or sign off rows.',
    };
  }
  if (input.enforceDistinctApprover !== false) {
    const proposers = collectRowProposers(input.row, input.requesterId);
    if (proposers.has(actorId.toLowerCase())) {
      return {
        code: 'self-approval-forbidden',
        ok: false,
        reason: `Actor "${actorId}" contributed to or requested this row and cannot self-approve.`,
      };
    }
  }
  return { ok: true };
}

export function isRowButtonDisabled(
  row: RowAutomationRow,
  button: RowButtonDefinition,
  actor?: Readonly<{
    actorId?: string;
    allowAgentApproval?: boolean;
    isAgent?: boolean;
    isSystem?: boolean;
    roles?: readonly string[];
  }>
): Readonly<{ disabled: boolean; reason?: string }> {
  if (row.locked) {
    return {
      disabled: true,
      reason: row.lockApprovedBy
        ? `Locked after approval by ${row.lockApprovedBy}`
        : row.lockedReason || 'Row is locked',
    };
  }
  if (button.disableIf && evaluateRowCondition(row, button.disableIf)) {
    return { disabled: true, reason: 'Disabled by row condition' };
  }
  if (button.allowedRoles && button.allowedRoles.length > 0 && actor) {
    const actorRoles = actor.roles ?? [];
    const permitted = button.allowedRoles.some((role) =>
      actorRoles.includes(role)
    );
    if (!permitted) {
      return {
        disabled: true,
        reason: `Requires role: ${button.allowedRoles.join(', ')}`,
      };
    }
  }
  const needsApprovalSod =
    button.requiresDistinctApprover === true ||
    button.requiresApproval === true ||
    button.actions.some((step) => step.kind === 'approveAndLock');
  if (needsApprovalSod && actor) {
    const sod = checkRowApprovalSod({
      actor: {
        actorId: actor.actorId ?? '',
        isAgent: actor.isAgent,
        isSystem: actor.isSystem,
        roles: actor.roles,
      },
      allowAgentApproval: actor.allowAgentApproval,
      enforceDistinctApprover: true,
      row,
    });
    if (!sod.ok) {
      return { disabled: true, reason: sod.reason };
    }
  }
  return { disabled: false };
}

function parseStrictUnsignedInt(token: string): number | null {
  if (!/^\d+$/.test(token)) return null;
  const parsed = Number(token);
  if (!Number.isSafeInteger(parsed)) return null;
  return parsed;
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  isDow = false
): ReadonlySet<number> | null {
  if (!raw || raw.length > 256) return null;
  const parts = raw.split(',');
  if (parts.length === 0 || parts.length > MAX_CRON_LIST_ITEMS) return null;

  const result = new Set<number>();

  for (const part of parts) {
    if (!part) return null;
    const slashParts = part.split('/');
    if (slashParts.length > 2) return null;

    const rangePart = slashParts[0] ?? '';
    let step = 1;
    if (slashParts.length === 2) {
      const parsedStep = parseStrictUnsignedInt(slashParts[1] ?? '');
      const maxStep = isDow ? 7 : max - min + 1;
      if (parsedStep === null || parsedStep <= 0 || parsedStep > maxStep) {
        return null;
      }
      step = parsedStep;
    }

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = min;
      end = isDow ? 6 : max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) return null;
      const parsedStart = parseStrictUnsignedInt(bounds[0] ?? '');
      const parsedEnd = parseStrictUnsignedInt(bounds[1] ?? '');
      if (
        parsedStart === null ||
        parsedEnd === null ||
        parsedStart < min ||
        parsedEnd > max ||
        parsedStart > parsedEnd
      ) {
        return null;
      }
      start = parsedStart;
      end = parsedEnd;
    } else {
      const single = parseStrictUnsignedInt(rangePart);
      if (single === null || single < min || single > max) return null;
      if (slashParts.length === 2) {
        // Vixie cron rejects ambiguous single-value step expressions without an explicit range unless explicitly bounded.
        return null;
      }
      start = single;
      end = single;
    }

    for (let value = start; value <= end; value += step) {
      result.add(isDow && value === 7 ? 0 : value);
    }
  }

  return result.size > 0 ? result : null;
}

/**
 * Strict 5-field UTC Vixie cron parser (`min hour dom month dow`).
 * - Supports `*`, integers, `a-b`, `*\/n`, `a-b/n`, comma lists.
 * - Normalizes Sunday `7 -> 0` after range expansion (`5-7` -> `{5,6,0}`).
 * - Uses POSIX/Vixie OR semantics when both `dom` and `dow` are restricted.
 * - Rejects impossible static `(dom, month)` pairs (e.g. `0 0 30 2 *`) while permitting leap day `0 0 29 2 *`.
 */
export function parseCronExpression(
  expression: string
): ParsedCronExpression | null {
  if (typeof expression !== 'string') return null;
  const trimmed = expression.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return null;

  const [rawMin, rawHour, rawDom, rawMonth, rawDow] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const minutes = parseCronField(rawMin, 0, 59, false);
  const hours = parseCronField(rawHour, 0, 23, false);
  const daysOfMonth = parseCronField(rawDom, 1, 31, false);
  const months = parseCronField(rawMonth, 1, 12, false);
  const daysOfWeek = parseCronField(rawDow, 0, 7, true);

  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) {
    return null;
  }

  const domWildcard = rawDom === '*';
  const dowWildcard = rawDow === '*';

  // Reject impossible calendar combinations when DOM is explicitly constrained and DOW is wildcard.
  if (!domWildcard && dowWildcard) {
    let anyPossibleDate = false;
    for (const month of months) {
      const maxDays = MAX_DAYS_PER_MONTH[month] ?? 0;
      for (const dom of daysOfMonth) {
        if (dom <= maxDays) {
          anyPossibleDate = true;
          break;
        }
      }
      if (anyPossibleDate) break;
    }
    if (!anyPossibleDate) return null;
  }

  return {
    daysOfMonth,
    daysOfWeek,
    domWildcard,
    dowWildcard,
    expression: trimmed,
    hours,
    minutes,
    months,
  };
}

function matchesParsedCron(parsed: ParsedCronExpression, date: Date): boolean {
  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  const dom = date.getUTCDate();
  const month = date.getUTCMonth() + 1;
  const dow = date.getUTCDay();

  if (
    !parsed.minutes.has(minute) ||
    !parsed.hours.has(hour) ||
    !parsed.months.has(month)
  ) {
    return false;
  }

  const domMatch = parsed.daysOfMonth.has(dom);
  const dowMatch = parsed.daysOfWeek.has(dow);

  if (!parsed.domWildcard && !parsed.dowWildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

export function formatUtcMinuteSlot(utcMs: number): string {
  const d = new Date(Math.floor(utcMs / 60_000) * 60_000);
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hour = String(d.getUTCHours()).padStart(2, '0');
  const minute = String(d.getUTCMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}Z`;
}

export function isCronDue(expression: string, nowMs: number): boolean {
  if (!Number.isFinite(nowMs)) return false;
  const parsed = parseCronExpression(expression);
  if (!parsed) return false;
  return matchesParsedCron(
    parsed,
    new Date(Math.floor(nowMs / 60_000) * 60_000)
  );
}

export function computeCronSlotKey(
  expression: string,
  nowMs: number
): string | null {
  if (!isCronDue(expression, nowMs)) return null;
  return formatUtcMinuteSlot(nowMs);
}

/**
 * Enumerates every due UTC minute slot strictly in `(afterMs, upToMs]`,
 * clamped to a bounded lookback window and `maxSlots` so infrequent Worker ticks
 * never skip due rules and cannot DoS CPU.
 */
export function enumerateDueCronSlots(
  expression: string,
  afterMs: number,
  upToMs: number,
  maxSlots = 60
): readonly string[] {
  if (
    !Number.isFinite(afterMs) ||
    !Number.isFinite(upToMs) ||
    upToMs < afterMs
  ) {
    return [];
  }
  const parsed = parseCronExpression(expression);
  if (!parsed) return [];

  const cap = Math.max(1, Math.min(1440, Math.floor(maxSlots)));
  const endMinuteMs = Math.floor(upToMs / 60_000) * 60_000;
  const earliestAllowedMs = endMinuteMs - MAX_CRON_LOOKBACK_MINUTES * 60_000;
  const rawStartMinuteMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const startMinuteMs = Math.max(rawStartMinuteMs, earliestAllowedMs);

  if (startMinuteMs > endMinuteMs) return [];

  const slots: string[] = [];
  for (let ms = startMinuteMs; ms <= endMinuteMs; ms += 60_000) {
    if (matchesParsedCron(parsed, new Date(ms))) {
      slots.push(formatUtcMinuteSlot(ms));
      if (slots.length >= cap) break;
    }
  }
  return slots;
}

function normalizeFieldList(fields: readonly string[]): readonly string[] {
  const unique = new Set<string>();
  for (const field of fields) {
    const trimmed = field.trim();
    if (!trimmed || isBlockedAutomationKey(trimmed)) continue;
    unique.add(trimmed);
  }
  return [...unique].sort(compareCodeUnit);
}

/**
 * Computes a deterministic SHA-256 digest over ONLY the visible and editable
 * fields of an Update Request so unrelated column mutations never break open links.
 */
export function computeUpdateRequestFieldDigest(
  row: RowAutomationRow,
  visibleFields: readonly string[],
  editableFields: readonly string[]
): string {
  const scopedFields = normalizeFieldList([
    ...visibleFields,
    ...editableFields,
  ]);
  const projected: Record<string, RowScalarValue> = {};
  for (const field of scopedFields) {
    projected[field] = Object.hasOwn(row.values, field)
      ? (row.values[field] ?? null)
      : null;
  }
  return sha256HexSync(
    canonicalAutomationJson({
      editableFields: normalizeFieldList(editableFields),
      rowId: row.id,
      values: projected,
      visibleFields: normalizeFieldList(visibleFields),
    })
  );
}

export function createRowUpdateRequest(
  input: CreateRowUpdateRequestInput
): Readonly<{
  code?: RowAutomationErrorCode;
  ok: boolean;
  reason?: string;
  request?: RowUpdateRequest;
}> {
  const requesterId = input.requesterId.trim();
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  if (!requesterId) {
    return {
      code: 'actor-required',
      ok: false,
      reason: 'Update request requires a requester identity.',
    };
  }
  if (!recipientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return {
      code: 'recipient-invalid',
      ok: false,
      reason: 'Update request requires a valid recipient email address.',
    };
  }

  const allowDecision = input.allowDecision === true;
  if (allowDecision) {
    const proposers = collectRowProposers(input.row, requesterId);
    if (proposers.has(recipientEmail)) {
      return {
        code: 'self-approval-forbidden',
        ok: false,
        reason:
          'Approval recipient cannot be the requester or an existing row contributor.',
      };
    }
  }

  const editableFields = normalizeFieldList(input.editableFields);
  const visibleFields = normalizeFieldList([
    ...(input.visibleFields ?? []),
    ...editableFields,
  ]);
  if (editableFields.length === 0 && !allowDecision) {
    return {
      code: 'field-forbidden',
      ok: false,
      reason:
        'Update request must include at least one editable field or a decision.',
    };
  }

  const ttlSec = Math.max(
    60,
    Math.min(
      MAX_UPDATE_REQUEST_TTL_SEC,
      Math.floor(input.ttlSec ?? DEFAULT_UPDATE_REQUEST_TTL_SEC)
    )
  );
  const createdAt = new Date(input.nowMs).toISOString();
  const expiresAt = new Date(input.nowMs + ttlSec * 1000).toISOString();
  const fieldDigest = computeUpdateRequestFieldDigest(
    input.row,
    visibleFields,
    editableFields
  );
  const requestId =
    input.requestId?.trim() ||
    `ur_${sha256HexSync(
      canonicalAutomationJson([
        input.tableId,
        input.row.id,
        input.row.revision,
        requesterId,
        recipientEmail,
        input.nowMs,
        fieldDigest,
      ])
    ).slice(0, 20)}`;

  return {
    ok: true,
    request: {
      allowDecision,
      createdAt,
      editableFields,
      expiresAt,
      fieldDigest,
      message: input.message,
      recipientEmail,
      requestId,
      requesterId,
      rowId: input.row.id,
      rowRevision: input.row.revision,
      status: 'pending',
      tableId: input.tableId,
      visibleFields,
    },
  };
}

/**
 * Projects ONLY the request's `visibleFields` and `editableFields` from a single row.
 * Never returns unshared columns or sibling rows.
 */
export function projectUpdateRequestView(
  row: RowAutomationRow,
  request: RowUpdateRequest
): ProjectedUpdateRequestView {
  const visibleValues: Record<string, RowScalarValue> = {};
  const editableValues: Record<string, RowScalarValue> = {};

  for (const field of request.visibleFields) {
    if (isBlockedAutomationKey(field)) continue;
    visibleValues[field] = Object.hasOwn(row.values, field)
      ? (row.values[field] ?? null)
      : null;
  }
  for (const field of request.editableFields) {
    if (isBlockedAutomationKey(field)) continue;
    editableValues[field] = Object.hasOwn(row.values, field)
      ? (row.values[field] ?? null)
      : null;
  }

  return {
    allowDecision: request.allowDecision,
    editableFields: [...request.editableFields],
    editableValues,
    expiresAt: request.expiresAt,
    fieldDigest: request.fieldDigest,
    message: request.message,
    recipientEmail: request.recipientEmail,
    requestId: request.requestId,
    rowId: request.rowId,
    rowRevision: request.rowRevision,
    status: request.status,
    tableId: request.tableId,
    visibleFields: [...request.visibleFields],
    visibleValues,
  };
}

function sanitizePatch(
  patch: Readonly<Record<string, RowScalarValue>>
): Readonly<{
  code?: RowAutomationErrorCode;
  ok: boolean;
  reason?: string;
  sanitized?: Record<string, RowScalarValue>;
}> {
  const sanitized: Record<string, RowScalarValue> = {};
  for (const key of Object.keys(patch)) {
    if (isBlockedAutomationKey(key)) {
      return {
        code: 'invalid-patch',
        ok: false,
        reason: `Blocked field key "${key}".`,
      };
    }
    const value = patch[key];
    if (!isValidRowScalarValue(value)) {
      return {
        code: 'invalid-patch',
        ok: false,
        reason: `Unsupported scalar value for field "${key}".`,
      };
    }
    sanitized[key] = Array.isArray(value) ? [...value] : value;
  }
  return { ok: true, sanitized };
}

function appendProposer(
  existing: readonly string[] | undefined,
  actor: RowAutomationActor
): readonly string[] {
  const set = new Set<string>(existing);
  if (!actor.isSystem && actor.actorId.trim()) {
    set.add(actor.actorId.trim());
  }
  return [...set].sort(compareCodeUnit);
}

function clampMaxHops(requested?: number): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) {
    return DEFAULT_MAX_CASCADE_HOPS;
  }
  return Math.max(1, Math.min(HARD_MAX_CASCADE_HOPS, Math.floor(requested)));
}

function makeDeterministicId(
  prefix: string,
  parts: readonly unknown[]
): string {
  return `${prefix}_${sha256HexSync(canonicalAutomationJson(parts)).slice(0, 20)}`;
}

function applyActionSteps(
  input: Readonly<{
    actor: RowAutomationActor;
    actions: readonly RowActionStep[];
    allowAgentApproval?: boolean;
    buttonId?: string;
    correlationId: string;
    hopDepth: number;
    idempotencyKey: string;
    maxHops: number;
    nowMs: number;
    row: RowAutomationRow;
    ruleId?: string;
    tableId: string;
    triggerKind: RowAutomationRunRecord['triggerKind'];
    visitedRuleRows: readonly string[];
  }>
): Readonly<{
  changedFields: readonly string[];
  code?: RowAutomationErrorCode;
  createdUpdateRequests: readonly RowUpdateRequest[];
  ok: boolean;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  reason?: string;
  row: RowAutomationRow;
  run: RowAutomationRunRecord;
}> {
  const timestamp = new Date(input.nowMs).toISOString();
  const runId = makeDeterministicId('run', [
    input.tableId,
    input.row.id,
    input.correlationId,
    input.hopDepth,
    input.ruleId ?? input.buttonId ?? input.triggerKind,
    input.idempotencyKey,
  ]);

  if (input.actions.length > MAX_ACTIONS_PER_RULE) {
    return {
      changedFields: [],
      code: 'step-limit-exceeded',
      createdUpdateRequests: [],
      ok: false,
      pendingWebhooks: [],
      reason: `Action step count exceeds maximum of ${MAX_ACTIONS_PER_RULE}.`,
      row: input.row,
      run: {
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        buttonId: input.buttonId,
        changedFields: [],
        correlationId: input.correlationId,
        hopDepth: input.hopDepth,
        idempotencyKey: input.idempotencyKey,
        reason: `Action step count exceeds maximum of ${MAX_ACTIONS_PER_RULE}.`,
        rowId: input.row.id,
        ruleId: input.ruleId,
        runId,
        status: 'blocked',
        tableId: input.tableId,
        timestamp,
        triggerKind: input.triggerKind,
        webhookCount: 0,
      },
    };
  }

  let currentRow: RowAutomationRow = input.row;
  const changedFieldSet = new Set<string>();
  const createdUpdateRequests: RowUpdateRequest[] = [];
  const pendingWebhooks: PlannedWebhookDispatch[] = [];

  for (let stepIndex = 0; stepIndex < input.actions.length; stepIndex += 1) {
    const step = input.actions[stepIndex];
    if (!step) continue;

    if (step.kind === 'setFields') {
      if (currentRow.locked) {
        return {
          changedFields: [],
          code: 'row-approved-locked',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: 'Row is locked and cannot be modified.',
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: 'Row is locked and cannot be modified.',
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      const checked = sanitizePatch(step.patch);
      if (!checked.ok || !checked.sanitized) {
        return {
          changedFields: [],
          code: checked.code ?? 'invalid-patch',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: checked.reason,
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: checked.reason,
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      const nextValues: Record<string, RowScalarValue> = Object.assign(
        {},
        currentRow.values
      );
      for (const [key, val] of Object.entries(checked.sanitized)) {
        if (!normalizeRowScalarEquality(nextValues[key], val)) {
          changedFieldSet.add(key);
        }
        nextValues[key] = val;
      }
      currentRow = Object.assign({}, currentRow, {
        lastEditedBy: input.actor.isSystem
          ? currentRow.lastEditedBy
          : input.actor.actorId,
        pendingProposers: appendProposer(
          currentRow.pendingProposers,
          input.actor
        ),
        revision: currentRow.revision + 1,
        values: nextValues,
      });
    } else if (step.kind === 'approveAndLock') {
      if (input.triggerKind !== 'button') {
        return {
          changedFields: [],
          code: 'system-actor-forbidden',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason:
            'Automated rules and schedules cannot execute approveAndLock.',
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason:
              'Automated rules and schedules cannot execute approveAndLock.',
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      if (currentRow.locked) {
        return {
          changedFields: [],
          code: 'row-approved-locked',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: 'Row is already approved and locked.',
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: 'Row is already approved and locked.',
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      const sod = checkRowApprovalSod({
        actor: input.actor,
        allowAgentApproval: input.allowAgentApproval,
        enforceDistinctApprover: true,
        row: currentRow,
      });
      if (!sod.ok) {
        return {
          changedFields: [],
          code: sod.code,
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: sod.reason,
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: sod.reason,
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      const nextValues: Record<string, RowScalarValue> = {
        ...currentRow.values,
      };
      if (step.patch) {
        const checked = sanitizePatch(step.patch);
        if (!checked.ok || !checked.sanitized) {
          return {
            changedFields: [],
            code: checked.code ?? 'invalid-patch',
            createdUpdateRequests: [],
            ok: false,
            pendingWebhooks: [],
            reason: checked.reason,
            row: input.row,
            run: {
              actorId: input.actor.actorId,
              actorIsAgent: input.actor.isAgent,
              buttonId: input.buttonId,
              changedFields: [],
              correlationId: input.correlationId,
              hopDepth: input.hopDepth,
              idempotencyKey: input.idempotencyKey,
              reason: checked.reason,
              rowId: input.row.id,
              ruleId: input.ruleId,
              runId,
              status: 'blocked',
              tableId: input.tableId,
              timestamp,
              triggerKind: input.triggerKind,
              webhookCount: 0,
            },
          };
        }
        for (const [key, val] of Object.entries(checked.sanitized)) {
          if (
            key !== 'status' &&
            !normalizeRowScalarEquality(nextValues[key], val)
          ) {
            return {
              changedFields: [],
              code: 'self-approval-forbidden',
              createdUpdateRequests: [],
              ok: false,
              pendingWebhooks: [],
              reason: `Approver cannot modify non-status field "${key}" while approving and locking a row.`,
              row: input.row,
              run: {
                actorId: input.actor.actorId,
                actorIsAgent: input.actor.isAgent,
                buttonId: input.buttonId,
                changedFields: [],
                correlationId: input.correlationId,
                hopDepth: input.hopDepth,
                idempotencyKey: input.idempotencyKey,
                reason: `Approver cannot modify non-status field "${key}" while approving and locking a row.`,
                rowId: input.row.id,
                ruleId: input.ruleId,
                runId,
                status: 'blocked',
                tableId: input.tableId,
                timestamp,
                triggerKind: input.triggerKind,
                webhookCount: 0,
              },
            };
          }
          if (!normalizeRowScalarEquality(nextValues[key], val)) {
            changedFieldSet.add(key);
          }
          nextValues[key] = val;
        }
      }
      currentRow = {
        ...currentRow,
        lockApprovedAt: timestamp,
        lockApprovedBy: input.actor.actorId,
        locked: true,
        lockedReason: step.reason ?? 'Approved and locked',
        revision: currentRow.revision + 1,
        values: nextValues,
      };
    } else if (step.kind === 'lockRow') {
      if (currentRow.locked) {
        return {
          changedFields: [],
          code: 'row-approved-locked',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: 'Row is already locked.',
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: 'Row is already locked.',
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      currentRow = {
        ...currentRow,
        locked: true,
        lockedReason:
          step.reason ?? currentRow.lockedReason ?? 'Locked by automation',
        revision: currentRow.revision + 1,
      };
    } else if (step.kind === 'requestUpdate') {
      const recipientFromField =
        step.recipientField && !isBlockedAutomationKey(step.recipientField)
          ? currentRow.values[step.recipientField]
          : undefined;
      const recipientEmail =
        (typeof recipientFromField === 'string' && recipientFromField.trim()) ||
        step.recipientEmail?.trim() ||
        '';
      const reqResult = createRowUpdateRequest({
        allowDecision: step.allowDecision,
        editableFields: step.editableFields,
        message: step.message,
        nowMs: input.nowMs,
        recipientEmail,
        requesterId: input.actor.actorId,
        row: currentRow,
        tableId: input.tableId,
        ttlSec: step.ttlSec,
        visibleFields: step.visibleFields,
      });
      if (!reqResult.ok || !reqResult.request) {
        return {
          changedFields: [],
          code: reqResult.code,
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: reqResult.reason,
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: reqResult.reason,
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      createdUpdateRequests.push(reqResult.request);
    } else if (step.kind === 'webhook') {
      const projected: Record<string, RowScalarValue> = {};
      const fields = step.includeFields
        ? normalizeFieldList(step.includeFields)
        : Object.keys(currentRow.values)
            .filter((k) => !isBlockedAutomationKey(k))
            .sort(compareCodeUnit);
      for (const field of fields) {
        projected[field] = Object.hasOwn(currentRow.values, field)
          ? (currentRow.values[field] ?? null)
          : null;
      }
      // Standard Webhooks forbids '.' in webhook-id; keep eventId dot-free.
      const eventId = `evt_${sha256HexSync(
        canonicalAutomationJson([
          runId,
          stepIndex,
          step.eventType,
          step.url,
          input.nowMs,
        ])
      ).slice(0, 24)}`;
      pendingWebhooks.push({
        correlationId: input.correlationId,
        eventId,
        eventType: step.eventType,
        hopDepth: input.hopDepth + 1,
        maxHopDepth: input.maxHops,
        payload: projected,
        rowId: currentRow.id,
        ruleId: input.ruleId,
        tableId: input.tableId,
        url: step.url,
        visitedRuleRows: [...input.visitedRuleRows],
      });
    }
  }

  const changedFields = [...changedFieldSet].sort(compareCodeUnit);
  return {
    changedFields,
    createdUpdateRequests,
    ok: true,
    pendingWebhooks,
    row: currentRow,
    run: {
      actorId: input.actor.actorId,
      actorIsAgent: input.actor.isAgent,
      buttonId: input.buttonId,
      changedFields,
      correlationId: input.correlationId,
      createdUpdateRequestId: createdUpdateRequests[0]?.requestId,
      hopDepth: input.hopDepth,
      idempotencyKey: input.idempotencyKey,
      rowId: currentRow.id,
      ruleId: input.ruleId,
      runId,
      status: 'executed',
      tableId: input.tableId,
      timestamp,
      triggerKind: input.triggerKind,
      webhookCount: pendingWebhooks.length,
    },
  };
}

function matchesRowTrigger(
  rule: RowAutomationRule,
  beforeRow: RowAutomationRow,
  afterRow: RowAutomationRow
): boolean {
  if (!rule.enabled) return false;
  if (rule.trigger.kind === 'statusChange') {
    const { field } = rule.trigger;
    if (isBlockedAutomationKey(field)) return false;
    const prev = beforeRow.values[field] ?? null;
    const next = afterRow.values[field] ?? null;
    if (normalizeRowScalarEquality(prev, next)) return false;
    if (
      rule.trigger.from &&
      rule.trigger.from.length > 0 &&
      !rule.trigger.from.some((f) => normalizeRowScalarEquality(prev, f))
    ) {
      return false;
    }
    if (!rule.trigger.to.some((t) => normalizeRowScalarEquality(next, t))) {
      return false;
    }
  } else if (rule.trigger.kind === 'fieldChange') {
    const anyChanged = rule.trigger.fields.some((field) => {
      if (isBlockedAutomationKey(field)) return false;
      return !normalizeRowScalarEquality(
        beforeRow.values[field] ?? null,
        afterRow.values[field] ?? null
      );
    });
    if (!anyChanged) return false;
  } else {
    return false;
  }

  if (rule.when && !evaluateRowCondition(afterRow, rule.when)) {
    return false;
  }
  return true;
}

export function evaluateRowTriggers(
  input: EvaluateRowTriggersInput
): RowAutomationExecutionResult {
  const maxHops = clampMaxHops(input.maxHops);
  const startHop = Math.max(0, Math.floor(input.hopDepth ?? 0));
  const correlationId =
    input.correlationId?.trim() ||
    makeDeterministicId('corr', [
      input.tableId,
      input.afterRow.id,
      input.afterRow.revision,
      input.nowMs,
    ]);
  const timestamp = new Date(input.nowMs).toISOString();
  const visited = new Set<string>(input.visitedRuleRows);
  const runs: RowAutomationRunRecord[] = [];
  const createdUpdateRequests: RowUpdateRequest[] = [];
  const pendingWebhooks: PlannedWebhookDispatch[] = [];
  const activeRules = input.rules.slice(0, MAX_RULES_PER_TABLE);

  let currentRow = input.afterRow;
  let prevRow = input.beforeRow;
  let hop = startHop;
  let loopCappedCode: RowAutomationErrorCode | undefined;
  let loopCappedReason: string | undefined;

  while (true) {
    const matched = activeRules.filter((rule) =>
      matchesRowTrigger(rule, prevRow, currentRow)
    );
    if (matched.length === 0) break;

    if (hop >= maxHops) {
      loopCappedCode = 'loop-depth-exceeded';
      loopCappedReason = `Cascade hop depth ${hop} reached limit ${maxHops}.`;
      runs.push({
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        changedFields: [],
        correlationId,
        hopDepth: hop,
        idempotencyKey: makeDeterministicId('cap', [correlationId, hop]),
        reason: loopCappedReason,
        rowId: currentRow.id,
        ruleId: matched[0]?.id,
        runId: makeDeterministicId('run', [correlationId, hop, 'cap']),
        status: 'loop-capped',
        tableId: input.tableId,
        timestamp,
        triggerKind:
          matched[0]?.trigger.kind === 'fieldChange'
            ? 'fieldChange'
            : 'statusChange',
        webhookCount: 0,
      });
      break;
    }

    const roundStartRow = currentRow;
    let anyRuleMutated = false;

    for (const rule of matched) {
      const ruleMaxDepth = clampMaxHops(
        rule.maxDepth !== undefined ? Math.min(rule.maxDepth, maxHops) : maxHops
      );
      if (hop >= ruleMaxDepth) {
        loopCappedCode = 'loop-depth-exceeded';
        loopCappedReason = `Rule "${rule.id}" exceeded maxDepth ${ruleMaxDepth}.`;
        runs.push({
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          changedFields: [],
          correlationId,
          hopDepth: hop,
          idempotencyKey: makeDeterministicId('cap', [
            correlationId,
            rule.id,
            hop,
          ]),
          reason: loopCappedReason,
          rowId: currentRow.id,
          ruleId: rule.id,
          runId: makeDeterministicId('run', [
            correlationId,
            rule.id,
            hop,
            'cap',
          ]),
          status: 'loop-capped',
          tableId: input.tableId,
          timestamp,
          triggerKind:
            rule.trigger.kind === 'fieldChange'
              ? 'fieldChange'
              : 'statusChange',
          webhookCount: 0,
        });
        continue;
      }

      const cycleKey = JSON.stringify([rule.id, currentRow.id]);
      if (visited.has(cycleKey)) {
        loopCappedCode = 'rule-cycle-detected';
        loopCappedReason = `Cycle blocked for rule "${rule.id}" on row "${currentRow.id}".`;
        runs.push({
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          changedFields: [],
          correlationId,
          hopDepth: hop,
          idempotencyKey: makeDeterministicId('cyc', [correlationId, rule.id]),
          reason: loopCappedReason,
          rowId: currentRow.id,
          ruleId: rule.id,
          runId: makeDeterministicId('run', [
            correlationId,
            rule.id,
            hop,
            'cyc',
          ]),
          status: 'loop-capped',
          tableId: input.tableId,
          timestamp,
          triggerKind:
            rule.trigger.kind === 'fieldChange'
              ? 'fieldChange'
              : 'statusChange',
          webhookCount: 0,
        });
        continue;
      }

      const ruleIdempotencyKey = makeDeterministicId('idem', [
        correlationId,
        rule.id,
        currentRow.id,
        currentRow.revision,
      ]);
      if (input.completedIdempotencyKeys?.has(ruleIdempotencyKey)) {
        runs.push({
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          changedFields: [],
          correlationId,
          hopDepth: hop,
          idempotencyKey: ruleIdempotencyKey,
          reason: 'Replayed idempotent trigger.',
          rowId: currentRow.id,
          ruleId: rule.id,
          runId: makeDeterministicId('run', [ruleIdempotencyKey, 'replay']),
          status: 'replayed',
          tableId: input.tableId,
          timestamp,
          triggerKind:
            rule.trigger.kind === 'fieldChange'
              ? 'fieldChange'
              : 'statusChange',
          webhookCount: 0,
        });
        continue;
      }

      visited.add(cycleKey);
      const stepRes = applyActionSteps({
        actions: rule.actions,
        actor: {
          actorId: input.actor.actorId,
          isAgent: input.actor.isAgent,
          isSystem: true,
          roles: input.actor.roles,
        },
        correlationId,
        hopDepth: hop,
        idempotencyKey: ruleIdempotencyKey,
        maxHops,
        nowMs: input.nowMs,
        row: currentRow,
        ruleId: rule.id,
        tableId: input.tableId,
        triggerKind:
          rule.trigger.kind === 'fieldChange' ? 'fieldChange' : 'statusChange',
        visitedRuleRows: [...visited],
      });
      runs.push(stepRes.run);
      if (stepRes.ok) {
        if (stepRes.row.revision !== currentRow.revision) {
          anyRuleMutated = true;
        }
        currentRow = stepRes.row;
        createdUpdateRequests.push(...stepRes.createdUpdateRequests);
        pendingWebhooks.push(...stepRes.pendingWebhooks);
      }
    }

    if (!anyRuleMutated) break;
    prevRow = roundStartRow;
    hop += 1;
  }

  return {
    code: loopCappedCode,
    createdUpdateRequests,
    ok: loopCappedCode === undefined,
    pendingWebhooks,
    reason: loopCappedReason,
    row: currentRow,
    runs,
  };
}

export function executeRowButton(
  input: ExecuteRowButtonInput
): RowAutomationExecutionResult {
  const maxHops = clampMaxHops(input.maxHops);
  const hopDepth = Math.max(0, Math.floor(input.hopDepth ?? 0));
  const correlationId =
    input.correlationId?.trim() ||
    makeDeterministicId('corr', [
      input.tableId,
      input.row.id,
      input.button.id,
      input.nowMs,
    ]);
  const idempotencyKey =
    input.idempotencyKey?.trim() ||
    makeDeterministicId('btn', [
      input.tableId,
      input.row.id,
      input.row.revision,
      input.button.id,
      input.actor.actorId,
      input.nowMs,
    ]);
  const timestamp = new Date(input.nowMs).toISOString();

  if (input.completedIdempotencyKeys?.has(idempotencyKey)) {
    return {
      code: 'idempotency-replayed',
      createdUpdateRequests: [],
      ok: true,
      pendingWebhooks: [],
      reason: 'Idempotency key already executed.',
      row: input.row,
      runs: [
        {
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          buttonId: input.button.id,
          changedFields: [],
          correlationId,
          hopDepth,
          idempotencyKey,
          reason: 'Idempotency key already executed.',
          rowId: input.row.id,
          runId: makeDeterministicId('run', [idempotencyKey, 'replay']),
          status: 'replayed',
          tableId: input.tableId,
          timestamp,
          triggerKind: 'button',
          webhookCount: 0,
        },
      ],
    };
  }

  const disabled = isRowButtonDisabled(input.row, input.button, {
    actorId: input.actor.actorId,
    allowAgentApproval: input.allowAgentApproval,
    isAgent: input.actor.isAgent,
    isSystem: input.actor.isSystem,
    roles: input.actor.roles,
  });
  if (disabled.disabled) {
    const needsApproval =
      input.button.requiresApproval ||
      input.button.requiresDistinctApprover ||
      input.button.actions.some((a) => a.kind === 'approveAndLock');
    const code: RowAutomationErrorCode = input.row.locked
      ? 'row-approved-locked'
      : needsApproval && !input.actor.actorId.trim()
        ? 'actor-required'
        : needsApproval && input.actor.isSystem
          ? 'system-actor-forbidden'
          : needsApproval && input.actor.isAgent && !input.allowAgentApproval
            ? 'agent-approver-forbidden'
            : disabled.reason?.includes('self-approve')
              ? 'self-approval-forbidden'
              : disabled.reason?.startsWith('Requires role')
                ? 'role-not-authorized'
                : 'button-disabled';

    return {
      code,
      createdUpdateRequests: [],
      ok: false,
      pendingWebhooks: [],
      reason: disabled.reason,
      row: input.row,
      runs: [
        {
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          buttonId: input.button.id,
          changedFields: [],
          correlationId,
          hopDepth,
          idempotencyKey,
          reason: disabled.reason,
          rowId: input.row.id,
          runId: makeDeterministicId('run', [idempotencyKey, 'blocked']),
          status: 'blocked',
          tableId: input.tableId,
          timestamp,
          triggerKind: 'button',
          webhookCount: 0,
        },
      ],
    };
  }

  const primary = applyActionSteps({
    actions: input.button.actions,
    actor: input.actor,
    allowAgentApproval: input.allowAgentApproval,
    buttonId: input.button.id,
    correlationId,
    hopDepth,
    idempotencyKey,
    maxHops,
    nowMs: input.nowMs,
    row: input.row,
    tableId: input.tableId,
    triggerKind: 'button',
    visitedRuleRows: input.visitedRuleRows ?? [],
  });

  if (!primary.ok) {
    return {
      code: primary.code,
      createdUpdateRequests: [],
      ok: false,
      pendingWebhooks: [],
      reason: primary.reason,
      row: input.row,
      runs: [primary.run],
    };
  }

  const allRuns: RowAutomationRunRecord[] = [primary.run];
  const allRequests: RowUpdateRequest[] = [...primary.createdUpdateRequests];
  const allWebhooks: PlannedWebhookDispatch[] = [...primary.pendingWebhooks];
  let finalRow = primary.row;
  let finalCode: RowAutomationErrorCode | undefined;
  let finalReason: string | undefined;

  if (
    input.rules &&
    input.rules.length > 0 &&
    primary.changedFields.length > 0
  ) {
    const cascade = evaluateRowTriggers({
      actor: input.actor,
      afterRow: primary.row,
      beforeRow: input.row,
      completedIdempotencyKeys: input.completedIdempotencyKeys,
      correlationId,
      hopDepth: hopDepth + 1,
      maxHops,
      nowMs: input.nowMs,
      rules: input.rules,
      tableId: input.tableId,
      visitedRuleRows: input.visitedRuleRows,
    });
    finalRow = cascade.row;
    allRuns.push(...cascade.runs);
    allRequests.push(...cascade.createdUpdateRequests);
    allWebhooks.push(...cascade.pendingWebhooks);
    if (!cascade.ok) {
      finalCode = cascade.code;
      finalReason = cascade.reason;
    }
  }

  return {
    code: finalCode,
    createdUpdateRequests: allRequests,
    ok: finalCode === undefined,
    pendingWebhooks: allWebhooks,
    reason: finalReason,
    row: finalRow,
    runs: allRuns,
  };
}

export function submitRowUpdateRequest(
  input: SubmitRowUpdateRequestInput
): RowUpdateRequestSubmissionResult {
  const timestamp = new Date(input.nowMs).toISOString();
  const correlationId = makeDeterministicId('corr', [
    input.request.tableId,
    input.request.rowId,
    input.request.requestId,
  ]);
  const idempotencyKey =
    input.idempotencyKey?.trim() || `ur_submit:${input.request.requestId}`;

  const fail = (
    code: RowAutomationErrorCode,
    reason: string,
    nextRequest: RowUpdateRequest = input.request
  ): RowUpdateRequestSubmissionResult => ({
    code,
    createdUpdateRequests: [],
    ok: false,
    pendingWebhooks: [],
    reason,
    request: nextRequest,
    row: input.row,
    runs: [
      {
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        changedFields: [],
        correlationId,
        hopDepth: 0,
        idempotencyKey,
        reason,
        requestId: input.request.requestId,
        rowId: input.row.id,
        runId: makeDeterministicId('run', [idempotencyKey, code]),
        status: 'blocked',
        tableId: input.request.tableId,
        timestamp,
        triggerKind: 'updateRequest',
        webhookCount: 0,
      },
    ],
  });

  if (input.request.status !== 'pending') {
    return fail(
      'update-request-already-consumed',
      `Update request is already ${input.request.status}.`
    );
  }

  const expiresAtMs = Date.parse(input.request.expiresAt);
  if (!Number.isFinite(expiresAtMs) || input.nowMs >= expiresAtMs) {
    return fail('update-request-expired', 'Update request link has expired.', {
      ...input.request,
      status: 'expired',
    });
  }

  if (input.row.locked) {
    return fail(
      'row-approved-locked',
      'Row is locked and cannot accept external updates.'
    );
  }

  const liveDigest = computeUpdateRequestFieldDigest(
    input.row,
    input.request.visibleFields,
    input.request.editableFields
  );
  if (liveDigest !== input.request.fieldDigest) {
    return fail(
      'update-request-revision-drift',
      'Scoped row fields changed since this Update Request was issued.'
    );
  }

  if (input.decision !== undefined && !input.request.allowDecision) {
    return fail(
      'update-request-decision-forbidden',
      'This Update Request does not permit an approve/decline decision.'
    );
  }

  if (input.decision !== undefined) {
    const sod = checkRowApprovalSod({
      actor: input.actor,
      allowAgentApproval: input.allowAgentApproval,
      enforceDistinctApprover: input.enforceDistinctApprover ?? true,
      requesterId: input.request.requesterId,
      row: input.row,
    });
    if (!sod.ok) {
      return fail(
        sod.code ?? 'self-approval-forbidden',
        sod.reason ?? 'Approval denied.'
      );
    }
  }

  const allowedEditable = new Set(input.request.editableFields);
  const checked = sanitizePatch(input.patch);
  if (!checked.ok || !checked.sanitized) {
    return fail(
      checked.code ?? 'invalid-patch',
      checked.reason ?? 'Invalid update patch.'
    );
  }
  for (const field of Object.keys(checked.sanitized)) {
    if (!allowedEditable.has(field)) {
      return fail(
        'update-request-field-forbidden',
        `Field "${field}" is not editable in this Update Request.`
      );
    }
    if (input.decision !== undefined && field === 'status') {
      return fail(
        'update-request-field-forbidden',
        'Field "status" is controlled by the approve/decline decision and cannot be patched directly.'
      );
    }
    if (
      input.decision === 'approve' &&
      !normalizeRowScalarEquality(
        input.row.values[field],
        checked.sanitized[field]
      )
    ) {
      return fail(
        'self-approval-forbidden',
        `Approver cannot modify field "${field}" in the same submission that approves and locks the row.`
      );
    }
  }

  const nextValues: Record<string, RowScalarValue> = { ...input.row.values };
  const changedFieldSet = new Set<string>();
  for (const [key, val] of Object.entries(checked.sanitized)) {
    if (!normalizeRowScalarEquality(nextValues[key], val)) {
      changedFieldSet.add(key);
    }
    nextValues[key] = val;
  }

  if (input.decision === 'approve') {
    if (!normalizeRowScalarEquality(nextValues.status, 'Approved')) {
      changedFieldSet.add('status');
    }
    nextValues.status = 'Approved';
  } else if (input.decision === 'decline') {
    if (!normalizeRowScalarEquality(nextValues.status, 'Declined')) {
      changedFieldSet.add('status');
    }
    nextValues.status = 'Declined';
  }

  const nextRow: RowAutomationRow =
    input.decision === 'approve'
      ? {
          ...input.row,
          lockApprovedAt: timestamp,
          lockApprovedBy: input.actor.actorId,
          locked: true,
          lockedReason: `Approved via Update Request ${input.request.requestId}`,
          revision: input.row.revision + 1,
          values: nextValues,
        }
      : {
          ...input.row,
          lastEditedBy: input.actor.actorId,
          pendingProposers: appendProposer(
            input.row.pendingProposers,
            input.actor
          ),
          revision: input.row.revision + 1,
          values: nextValues,
        };

  const nextStatus: RowUpdateRequestStatus =
    input.decision === 'approve'
      ? 'approved'
      : input.decision === 'decline'
        ? 'declined'
        : 'submitted';

  const nextRequest: RowUpdateRequest = {
    ...input.request,
    decision: input.decision,
    status: nextStatus,
    submittedAt: timestamp,
    submittedBy: input.actor.actorId,
    submittedPatch: checked.sanitized,
  };

  const changedFields = [...changedFieldSet].sort(compareCodeUnit);
  const primaryRun: RowAutomationRunRecord = {
    actorId: input.actor.actorId,
    actorIsAgent: input.actor.isAgent,
    changedFields,
    correlationId,
    hopDepth: 0,
    idempotencyKey,
    requestId: input.request.requestId,
    rowId: nextRow.id,
    runId: makeDeterministicId('run', [idempotencyKey, 'ok']),
    status: 'executed',
    tableId: input.request.tableId,
    timestamp,
    triggerKind: 'updateRequest',
    webhookCount: 0,
  };

  const allRuns: RowAutomationRunRecord[] = [primaryRun];
  const allRequests: RowUpdateRequest[] = [];
  const allWebhooks: PlannedWebhookDispatch[] = [];
  let finalRow = nextRow;
  let finalCode: RowAutomationErrorCode | undefined;
  let finalReason: string | undefined;

  if (input.rules && input.rules.length > 0 && changedFields.length > 0) {
    const cascade = evaluateRowTriggers({
      actor: input.actor,
      afterRow: nextRow,
      beforeRow: input.row,
      completedIdempotencyKeys: input.completedIdempotencyKeys,
      correlationId,
      hopDepth: 1,
      maxHops: input.maxHops,
      nowMs: input.nowMs,
      rules: input.rules,
      tableId: input.request.tableId,
    });
    finalRow = cascade.row;
    allRuns.push(...cascade.runs);
    allRequests.push(...cascade.createdUpdateRequests);
    allWebhooks.push(...cascade.pendingWebhooks);
    if (!cascade.ok) {
      finalCode = cascade.code;
      finalReason = cascade.reason;
    }
  }

  return {
    code: finalCode,
    createdUpdateRequests: allRequests,
    ok: finalCode === undefined,
    pendingWebhooks: allWebhooks,
    reason: finalReason,
    request: nextRequest,
    row: finalRow,
    runs: allRuns,
  };
}

/**
 * Dual-control unlock for an approval-locked row.
 * Never callable from trigger rules, cron jobs, or Update Requests.
 * Requires a distinct non-agent approver and clears approval lock metadata.
 */
export function unlockApprovedRow(
  input: UnlockApprovedRowInput
): RowAutomationExecutionResult {
  const timestamp = new Date(input.nowMs).toISOString();
  const correlationId = makeDeterministicId('corr', [
    input.tableId,
    input.row.id,
    'unlock',
    input.nowMs,
  ]);
  const idempotencyKey = makeDeterministicId('unlock', [
    input.tableId,
    input.row.id,
    input.row.revision,
    input.actor.actorId,
    input.nowMs,
  ]);

  const fail = (
    code: RowAutomationErrorCode,
    reason: string
  ): RowAutomationExecutionResult => ({
    code,
    createdUpdateRequests: [],
    ok: false,
    pendingWebhooks: [],
    reason,
    row: input.row,
    runs: [
      {
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        changedFields: [],
        correlationId,
        hopDepth: 0,
        idempotencyKey,
        reason,
        rowId: input.row.id,
        runId: makeDeterministicId('run', [idempotencyKey, code]),
        status: 'blocked',
        tableId: input.tableId,
        timestamp,
        triggerKind: 'unlock',
        webhookCount: 0,
      },
    ],
  });

  if (!input.row.locked) {
    return fail('row-not-locked', 'Row is not locked.');
  }
  const actorId = input.actor.actorId.trim();
  if (!actorId) {
    return fail(
      'actor-required',
      'An authenticated actor is required to unlock.'
    );
  }
  if (input.actor.isSystem) {
    return fail(
      'system-actor-forbidden',
      'System actors cannot unlock approval-locked rows.'
    );
  }
  if (input.actor.isAgent && !input.allowAgentApproval) {
    return fail(
      'agent-approver-forbidden',
      'AI agents cannot unlock approval-locked rows.'
    );
  }
  if (
    input.row.lockApprovedBy &&
    input.row.lockApprovedBy.trim().toLowerCase() === actorId.toLowerCase()
  ) {
    return fail(
      'duplicate-unlock-approver',
      'Dual-control unlock requires an approver distinct from the original approver.'
    );
  }
  const proposers = collectRowProposers(input.row);
  if (proposers.has(actorId.toLowerCase())) {
    return fail(
      'self-approval-forbidden',
      'Dual-control unlock requires an approver who did not author or propose the locked row.'
    );
  }

  const nextValues: Record<string, RowScalarValue> = { ...input.row.values };
  const changedFields: string[] = [];
  if (nextValues.status === 'Approved') {
    nextValues.status = 'Pending Review';
    changedFields.push('status');
  }

  const unlockedRow: RowAutomationRow = {
    ...input.row,
    lockApprovedAt: undefined,
    lockApprovedBy: undefined,
    locked: false,
    lockedReason: undefined,
    pendingProposers: appendProposer(input.row.pendingProposers, input.actor),
    revision: input.row.revision + 1,
    values: nextValues,
  };

  return {
    createdUpdateRequests: [],
    ok: true,
    pendingWebhooks: [],
    row: unlockedRow,
    runs: [
      {
        actorId,
        actorIsAgent: input.actor.isAgent,
        changedFields,
        correlationId,
        hopDepth: 0,
        idempotencyKey,
        reason: input.reason ?? 'Dual-control unlock cleared prior approval.',
        rowId: unlockedRow.id,
        runId: makeDeterministicId('run', [idempotencyKey, 'ok']),
        status: 'executed',
        tableId: input.tableId,
        timestamp,
        triggerKind: 'unlock',
        webhookCount: 0,
      },
    ],
  };
}

export function evaluateCronRules(
  input: EvaluateCronRulesInput
): CronEvaluationResult {
  const maxHops = clampMaxHops(input.maxHops);
  const maxRowsPerTick = Math.max(
    1,
    Math.min(500, Math.floor(input.maxRowsPerTick ?? 100))
  );
  const maxSlotsPerRule = Math.max(
    1,
    Math.min(60, Math.floor(input.maxSlotsPerRule ?? 12))
  );
  const dueSlotsByRule: Record<string, readonly string[]> = {};
  const runs: RowAutomationRunRecord[] = [];
  const createdUpdateRequests: RowUpdateRequest[] = [];
  const pendingWebhooks: PlannedWebhookDispatch[] = [];
  const rowMap = new Map<string, RowAutomationRow>(
    input.rows.map((r) => [r.id, r])
  );
  const localCompleted = new Set<string>(input.completedSlotRowKeys);
  let executedCount = 0;
  let skippedIdempotentCount = 0;

  const scheduleRules = input.rules
    .slice(0, MAX_RULES_PER_TABLE)
    .filter((rule) => rule.enabled && rule.trigger.kind === 'schedule');

  for (const rule of scheduleRules) {
    if (rule.trigger.kind !== 'schedule') continue;
    const dueSlots = enumerateDueCronSlots(
      rule.trigger.cron,
      input.afterMs,
      input.nowMs,
      maxSlotsPerRule
    );
    dueSlotsByRule[rule.id] = dueSlots;
    if (dueSlots.length === 0) continue;

    let processedForRule = 0;
    for (const slot of dueSlots) {
      for (const row of rowMap.values()) {
        if (processedForRule >= maxRowsPerTick) break;
        if (
          rule.trigger.filter &&
          !evaluateRowCondition(row, rule.trigger.filter)
        ) {
          continue;
        }
        if (rule.when && !evaluateRowCondition(row, rule.when)) {
          continue;
        }

        const slotKey = JSON.stringify([
          'cron',
          input.tableId,
          rule.id,
          slot,
          row.id,
        ]);
        if (localCompleted.has(slotKey)) {
          skippedIdempotentCount += 1;
          continue;
        }

        const correlationId = makeDeterministicId('corr', [slotKey]);
        const res = applyActionSteps({
          actions: rule.actions,
          actor: { actorId: 'system-cron', isSystem: true },
          correlationId,
          hopDepth: 0,
          idempotencyKey: slotKey,
          maxHops,
          nowMs: input.nowMs,
          row,
          ruleId: rule.id,
          tableId: input.tableId,
          triggerKind: 'schedule',
          visitedRuleRows: [JSON.stringify([rule.id, row.id])],
        });
        runs.push(res.run);
        localCompleted.add(slotKey);
        processedForRule += 1;

        if (res.ok) {
          executedCount += 1;
          let updatedRow = res.row;
          createdUpdateRequests.push(...res.createdUpdateRequests);
          pendingWebhooks.push(...res.pendingWebhooks);

          if (res.changedFields.length > 0) {
            const cascade = evaluateRowTriggers({
              actor: { actorId: 'system-cron', isSystem: true },
              afterRow: updatedRow,
              beforeRow: row,
              correlationId,
              hopDepth: 1,
              maxHops,
              nowMs: input.nowMs,
              rules: input.rules,
              tableId: input.tableId,
              visitedRuleRows: [JSON.stringify([rule.id, row.id])],
            });
            updatedRow = cascade.row;
            runs.push(...cascade.runs);
            createdUpdateRequests.push(...cascade.createdUpdateRequests);
            pendingWebhooks.push(...cascade.pendingWebhooks);
          }

          rowMap.set(row.id, updatedRow);
        }
      }
    }
  }

  return {
    createdUpdateRequests,
    dueSlotsByRule,
    executedCount,
    pendingWebhooks,
    rows: input.rows.map((r) => rowMap.get(r.id) ?? r),
    runs,
    skippedIdempotentCount,
  };
}
