/**
 * Pure zero-import engine for Agent Projects, Inspectable Cross-Thread Memory,
 * Incognito zero-persistence mode, and Checkpoint-Pinned Conversation Branching.
 *
 * Strictly zero runtime imports (`ES2023+DOM`, `"types": []`, zero `Intl` /
 * `localeCompare` / `toLocale*` APIs) so this file stays SHA-256 byte-identical
 * across MIT (`apps/www/src/registry/lib/`), Pro (`api/pro/registry/agent-memory/`),
 * Plate Agent Pro mirror (`private-apps/agent/src/lib/agent-memory/`), Business
 * (`business/src/registry/security-kernel/`), and template security-kernel
 * mirrors (`private-apps/{agent,paper}/src/server/plate-security/security-kernel/`).
 */

export const AGENT_MEMORY_ENGINE_VERSION = '1' as const;

export const MAX_PROJECT_NAME_CHARS = 120;
export const MAX_PROJECT_DESCRIPTION_CHARS = 512;
export const MAX_PROJECT_INSTRUCTIONS_CHARS = 16_384;
export const MAX_PROJECT_FILES = 64;
export const MAX_PROJECT_FILE_TITLE_CHARS = 180;
export const MAX_PROJECT_FILE_EXCERPT_CHARS = 4096;

export const MAX_MEMORY_CONTENT_CHARS = 1024;
export const MAX_MEMORY_TAGS = 12;
export const MAX_MEMORY_TAG_CHARS = 48;
export const MAX_MEMORY_LABEL_CHARS = 120;
export const MAX_MEMORY_IMPORT_ITEMS = 100;
export const MAX_MEMORY_IMPORT_BYTES = 262_144;
export const MAX_PENDING_MEMORIES_PER_OWNER = 100;
export const MAX_ACTIVE_MEMORIES_PER_SCOPE = 500;
export const MAX_RECALL_RESULTS = 24;
export const MAX_SEARCH_TOKENS = 16;

export const MAX_THREAD_BRANCHES = 64;
export const MAX_BRANCH_DEPTH = 64;
export const MAX_BRANCH_LABEL_CHARS = 120;

export type MemoryScopeBinding =
  | Readonly<{ projectId: null; scope: 'global' }>
  | Readonly<{ projectId: string; scope: 'project' }>;

export type MemoryWriteChannel =
  | 'agent_tool'
  | 'document_excerpt'
  | 'human_http'
  | 'import_http';

export type MemorySourceKind =
  | 'assistant_extracted'
  | 'document_excerpt'
  | 'external_retrieval'
  | 'imported'
  | 'tool_output'
  | 'user_explicit';

export type MemoryTaintLevel =
  | 'trusted_human'
  | 'untrusted_derived'
  | 'untrusted_external';

export type MemoryStatus = 'active' | 'pending_confirm';

export type MemoryProvenance = Readonly<{
  channel: MemoryWriteChannel;
  confirmedAtMs?: number;
  confirmedBy?: string;
  sourceDocId?: string;
  sourceKind: MemorySourceKind;
  sourceLabel?: string;
  sourceMessageId?: string;
  sourceThreadId?: string;
  sourceToolName?: string;
  taint: MemoryTaintLevel;
}>;

export type AgentProjectFile = Readonly<{
  cloudSafe: boolean;
  docId?: string;
  excerpt?: string;
  id: string;
  mimeType?: string;
  sha256?: string;
  sizeBytes?: number;
  title: string;
  updatedAtMs: number;
}>;

export type AgentProject = Readonly<{
  allowGlobalMemory: boolean;
  archived?: boolean;
  createdAtMs: number;
  description: string;
  files: readonly AgentProjectFile[];
  id: string;
  instructions: string;
  name: string;
  ownerId: string;
  revision: number;
  tenantId: string;
  updatedAtMs: number;
}>;

export type AgentMemoryEntry = Readonly<
  MemoryScopeBinding & {
    baseRevision?: number | null;
    content: string;
    createdAtMs: number;
    id: string;
    ownerId: string;
    payloadSha256: string;
    pinned: boolean;
    provenance: MemoryProvenance;
    revision: number;
    status: MemoryStatus;
    supersedesMemoryId?: string | null;
    tags: readonly string[];
    tenantId: string;
    updatedAtMs: number;
  }
>;

export type ThreadBranchArtifactState =
  | Readonly<{ kind: 'none' }>
  | Readonly<{
      artifactCheckpointId: string;
      artifactDocumentSha256: string;
      artifactId: string;
      artifactVersion: number;
      forkedArtifactId: string;
      kind: 'checkpoint';
      snapshotDocumentJson?: string;
    }>;

export type ThreadBranchNode = Readonly<{
  artifactState: ThreadBranchArtifactState;
  createdAtMs: number;
  forkedFromMessageId: string | null;
  id: string;
  label: string;
  ownerId: string;
  parentBranchId: string | null;
  projectId: string | null;
  tenantId: string;
  threadId: string;
  turnCount: number;
  updatedAtMs: number;
}>;

export type ThreadBranchTreeItem = Readonly<{
  branch: ThreadBranchNode;
  children: readonly ThreadBranchTreeItem[];
  depth: number;
}>;

export type MemoryTaintInput = Readonly<{
  actorIsHuman: boolean;
  channel: MemoryWriteChannel | null | undefined;
  sourceKind: MemorySourceKind;
  turnHasUntrustedContext: boolean;
}>;

export type MemoryScreenFindingCategory =
  | 'cloudsafe_deny'
  | 'invalid_input'
  | 'pii'
  | 'prompt_injection'
  | 'secret';

export type MemoryScreenFinding = Readonly<{
  category: MemoryScreenFindingCategory;
  matchSha256: string;
  ruleId: string;
}>;

export type MemoryScreenInput = Readonly<{
  blockContactPii?: boolean;
  content: string;
  label?: string;
  maxChars?: number;
  sourceCloudSafe?: boolean;
  sourceDocMeta?: Readonly<Record<string, unknown>> | null;
  sourceFrontmatter?: string | Readonly<Record<string, unknown>> | null;
  tags?: readonly string[];
}>;

export type MemoryScreenResult = Readonly<{
  findings: readonly MemoryScreenFinding[];
  hasBlockedDirectives: boolean;
  hasCloudSafeDeny: boolean;
  hasSecretsOrPii: boolean;
  normalizedContent: string;
  normalizedTags: readonly string[];
  ok: boolean;
}>;

export type MemoryPayloadDigestInput = Readonly<
  MemoryScopeBinding & {
    content: string;
    pinned: boolean;
    tags: readonly string[];
  }
>;

export type SanitizedProjectInstructions = Readonly<{
  hasBlockedDirectives: boolean;
  hasCloudSafeDeny: boolean;
  hasSecretsOrPii: boolean;
  ok: boolean;
  strippedControlChars: boolean;
  text: string;
  truncated: boolean;
}>;

export type MemoryRecallOptions = Readonly<{
  allowGlobalMemory?: boolean;
  incognito: boolean;
  limit?: number;
  ownerId: string;
  projectId: string | null;
  tenantId: string;
}>;

export type ScoredMemoryRecall = Readonly<{
  matchedTokens: readonly string[];
  memory: AgentMemoryEntry;
  score: number;
}>;

export type MemoryImportCandidate = Readonly<{
  content: string;
  index: number;
  payloadSha256: string;
  provenance: MemoryProvenance;
  screen: MemoryScreenResult;
  status: 'pending_confirm';
  tags: readonly string[];
}>;

export type MemoryImportRejectedItem = Readonly<{
  index: number;
  reason: string;
  ruleIds: readonly string[];
}>;

export type MemoryImportParseResult = Readonly<{
  items: readonly MemoryImportCandidate[];
  ok: boolean;
  reason?: string;
  rejected: readonly MemoryImportRejectedItem[];
  truncated: boolean;
}>;

export type MemoryPromptBlockInput = Readonly<{
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  nonce?: string;
  project?: AgentProject | null;
}>;

export type MemoryPromptEnvelope = Readonly<{
  assembledSafe: boolean;
  digestSha256: string;
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  projectFiles: readonly AgentProjectFile[];
  projectInstructions: string;
  promptBlock: string;
}>;

export type ForkThreadBranchInput = Readonly<{
  artifactState: ThreadBranchArtifactState;
  branchId: string;
  forkedFromMessageId: string;
  incognito: boolean;
  label: string;
  nowMs: number;
  ownerId: string;
  parentBranchId: string | null;
  projectId: string | null;
  tenantId: string;
  threadId: string;
}>;

export type ForkThreadBranchResult =
  | Readonly<{
      branch: ThreadBranchNode;
      branches: readonly ThreadBranchNode[];
      ok: true;
    }>
  | Readonly<{
      code:
        | 'branch-cap-exceeded'
        | 'branch-depth-exceeded'
        | 'branch-id-duplicate'
        | 'branch-invalid-input'
        | 'branch-parent-not-found'
        | 'incognito-persistence-forbidden';
      ok: false;
      reason: string;
    }>;

export type MemoryTombstoneInput = Readonly<{
  erasureNonce: string;
  forgottenAtMs: number;
  memoryId: string;
  ownerId: string;
  projectId: string | null;
  residualHits: number;
  saltedContentDigest: string;
  tenantId: string;
}>;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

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

function sha256Bytes(data: Uint8Array): Uint8Array {
  const bitLenHi = Math.floor((data.length * 8) / 0x1_00_00_00_00);
  const bitLenLo = (data.length * 8) >>> 0;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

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
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const w16 = w[i - 16] ?? 0;
      const w7 = w[i - 7] ?? 0;
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3);
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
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
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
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

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

export function sha256HexSync(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
  return bytesToHex(sha256Bytes(bytes));
}

export function hmacSha256HexSync(
  key: string | Uint8Array,
  message: string | Uint8Array
): string {
  const rawKey = typeof key === 'string' ? UTF8_ENCODER.encode(key) : key;
  const msgBytes =
    typeof message === 'string' ? UTF8_ENCODER.encode(message) : message;
  const blockKey = new Uint8Array(64);
  if (rawKey.length > 64) {
    blockKey.set(sha256Bytes(rawKey));
  } else {
    blockKey.set(rawKey);
  }
  const oPad = new Uint8Array(64 + 32);
  const iPad = new Uint8Array(64 + msgBytes.length);
  for (let i = 0; i < 64; i += 1) {
    const kb = blockKey[i] ?? 0;
    oPad[i] = kb ^ 0x5c;
    iPad[i] = kb ^ 0x36;
  }
  iPad.set(msgBytes, 64);
  oPad.set(sha256Bytes(iPad), 64);
  return bytesToHex(sha256Bytes(oPad));
}

function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function canonicalizeValue(value: unknown, depth: number): string {
  if (depth > 32) {
    throw new Error('canonicalizeMemoryJson exceeded maximum nesting depth.');
  }
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        'canonicalizeMemoryJson cannot serialize non-finite numbers.'
      );
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const entry of value) {
      items.push(
        entry === undefined ? 'null' : canonicalizeValue(entry, depth + 1)
      );
    }
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => !FORBIDDEN_OBJECT_KEYS.has(k) && record[k] !== undefined)
      .sort(compareCodePoints);
    const parts: string[] = [];
    for (const k of keys) {
      parts.push(
        `${JSON.stringify(k)}:${canonicalizeValue(record[k], depth + 1)}`
      );
    }
    return `{${parts.join(',')}}`;
  }
  throw new Error(
    `canonicalizeMemoryJson unsupported value type: ${typeof value}`
  );
}

export function canonicalizeMemoryJson(value: unknown): string {
  return canonicalizeValue(value, 0);
}

export const EMPTY_MEMORY_DIGEST_SHA256 = sha256HexSync(
  canonicalizeMemoryJson({
    incognito: true,
    memories: [],
    projectFiles: [],
    projectInstructions: '',
  })
);

export function normalizeMemoryScopeBinding(input: {
  readonly projectId?: string | null;
  readonly scope?: string | null;
}): MemoryScopeBinding | null {
  if (input.scope === 'global') {
    if (
      input.projectId !== undefined &&
      input.projectId !== null &&
      input.projectId !== ''
    ) {
      return null;
    }
    return Object.freeze({ projectId: null, scope: 'global' as const });
  }
  if (input.scope === 'project') {
    const projectId =
      typeof input.projectId === 'string' ? input.projectId.trim() : '';
    if (!projectId || projectId.length > 128) return null;
    return Object.freeze({ projectId, scope: 'project' as const });
  }
  return null;
}

function isInvisibleOrControlCodePoint(cp: number): boolean {
  if (
    (cp >= 0x00_00 && cp <= 0x00_08) ||
    cp === 0x00_0b ||
    cp === 0x00_0c ||
    (cp >= 0x00_0e && cp <= 0x00_1f) ||
    cp === 0x00_7f
  ) {
    return true;
  }
  if (
    cp === 0x00_ad ||
    cp === 0x03_4f ||
    cp === 0x06_1c ||
    cp === 0x18_0e ||
    (cp >= 0x20_0b && cp <= 0x20_0f) ||
    (cp >= 0x20_2a && cp <= 0x20_2e) ||
    (cp >= 0x20_60 && cp <= 0x20_6f) ||
    cp === 0xfe_ff ||
    (cp >= 0xe_00_00 && cp <= 0xe_00_7f)
  ) {
    return true;
  }
  return false;
}

export function stripInvisibleAndControlChars(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && !isInvisibleOrControlCodePoint(cp)) {
      out += ch;
    }
  }
  return out;
}

export function normalizeMemoryContent(raw: string): string {
  return stripInvisibleAndControlChars(
    raw.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  )
    .normalize('NFKC')
    .replaceAll(/[ \t]+/g, ' ')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeMemoryTags(
  tags?: readonly string[]
): readonly string[] {
  if (!tags || tags.length === 0) return Object.freeze([]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const cleaned = stripInvisibleAndControlChars(String(tag ?? ''))
      .normalize('NFKC')
      .trim()
      .toLowerCase()
      .replaceAll(/\s+/g, '-')
      .slice(0, MAX_MEMORY_TAG_CHARS);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_MEMORY_TAGS) break;
  }
  out.sort(compareCodePoints);
  return Object.freeze(out);
}

export function computeMemoryPayloadSha256(
  input: MemoryPayloadDigestInput
): string {
  return sha256HexSync(
    canonicalizeMemoryJson({
      content: normalizeMemoryContent(input.content),
      pinned: Boolean(input.pinned),
      projectId: input.scope === 'project' ? input.projectId : null,
      scope: input.scope,
      tags: normalizeMemoryTags(input.tags),
    })
  );
}

export function computeSaltedMemoryDigest(
  salt: string,
  payloadSha256: string
): string {
  return hmacSha256HexSync(salt, `agent-memory-salted.v1:${payloadSha256}`);
}

export function deriveAuthoritativeMemoryTaint(
  input: MemoryTaintInput
): MemoryTaintLevel {
  if (!input.channel) return 'untrusted_external';
  if (
    input.channel === 'human_http' &&
    input.sourceKind === 'user_explicit' &&
    input.actorIsHuman &&
    !input.turnHasUntrustedContext
  ) {
    return 'trusted_human';
  }
  if (
    input.channel === 'agent_tool' &&
    input.sourceKind === 'assistant_extracted' &&
    !input.turnHasUntrustedContext
  ) {
    return 'untrusted_derived';
  }
  return 'untrusted_external';
}

export function requiresHumanConfirmation(taint: MemoryTaintLevel): boolean {
  return taint !== 'trusted_human';
}

const CLOUDSAFE_DENY_WHEN_TRUE_CANONICAL = new Set([
  'localonly',
  'noai',
  'nocloud',
  'private',
]);

const CLOUDSAFE_DENY_WHEN_FALSE_CANONICAL = new Set([
  'ai',
  'aiallowed',
  'aicontext',
  'cloudsafe',
]);

const CLOUDSAFE_SENSITIVE_CANONICAL = new Set([
  'ai',
  'aiallowed',
  'aicontext',
  'cloud',
  'cloudsafe',
  'localonly',
  'noai',
  'nocloud',
  'private',
  'public',
  'sync',
  'visibility',
]);

function canonicalPolicyKey(raw: string): string {
  return raw.trim().toLowerCase().replaceAll(/[-_]/g, '');
}

function parseBoolOrStringFlag(raw: unknown): boolean | string | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw
      .trim()
      .toLowerCase()
      .replaceAll(/^['"]|['"]$/g, '');
    if (trimmed === 'true' || trimmed === 'yes' || trimmed === '1') return true;
    if (trimmed === 'false' || trimmed === 'no' || trimmed === '0') {
      return false;
    }
    return trimmed;
  }
  return null;
}

function inspectCloudSafeRecord(
  fields: Readonly<Record<string, unknown>>
): MemoryScreenFinding | null {
  const seen = new Map<string, string>();
  for (const rawKey of Object.keys(fields)) {
    const canon = canonicalPolicyKey(rawKey);
    const prev = seen.get(canon);
    if (
      prev !== undefined &&
      prev !== rawKey &&
      CLOUDSAFE_SENSITIVE_CANONICAL.has(canon)
    ) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync(`cloudsafe:collision:${canon}`),
        ruleId: 'cloudsafe-key-collision',
      });
    }
    seen.set(canon, rawKey);
    const parsed = parseBoolOrStringFlag(fields[rawKey]);
    if (CLOUDSAFE_DENY_WHEN_TRUE_CANONICAL.has(canon) && parsed === true) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync(`cloudsafe:${canon}:true`),
        ruleId: `cloudsafe-${canon}`,
      });
    }
    if (CLOUDSAFE_DENY_WHEN_FALSE_CANONICAL.has(canon) && parsed === false) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync(`cloudsafe:${canon}:false`),
        ruleId: `cloudsafe-${canon}`,
      });
    }
    if (
      canon === 'visibility' &&
      (parsed === 'private' || parsed === 'restricted' || parsed === 'local')
    ) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync(`cloudsafe:visibility:${parsed}`),
        ruleId: 'cloudsafe-visibility',
      });
    }
    if (canon === 'aiegress' && (parsed === 'deny' || parsed === false)) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync('cloudsafe:aiegress:deny'),
        ruleId: 'cloudsafe-ai-egress',
      });
    }
  }
  return null;
}

function parseSimpleFrontmatterBlock(
  source: string
):
  | Readonly<{ fields: Record<string, string>; ok: true }>
  | Readonly<{ ok: false }> {
  const normalized = source.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    return Object.freeze({ fields: {}, ok: true as const });
  }
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return Object.freeze({ ok: false as const });
  }
  const block = normalized.slice(4, endIdx);
  const fields: Record<string, string> = {};
  const lines = block.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) {
      return Object.freeze({ ok: false as const });
    }
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (!key) return Object.freeze({ ok: false as const });
    fields[key] = val;
  }
  return Object.freeze({ fields, ok: true as const });
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function tryDecodeBase64Ascii(token: string): string | null {
  const clean = token.replaceAll(/\s+/g, '');
  if (clean.length < 24 || clean.length > 1024 || clean.length % 4 !== 0) {
    return null;
  }
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const ch0 = clean.charAt(i);
    const ch1 = clean.charAt(i + 1);
    const ch2 = clean.charAt(i + 2);
    const ch3 = clean.charAt(i + 3);
    const c0 = BASE64_ALPHABET.indexOf(ch0);
    const c1 = BASE64_ALPHABET.indexOf(ch1);
    const c2 = ch2 === '=' ? -2 : BASE64_ALPHABET.indexOf(ch2);
    const c3 = ch3 === '=' ? -2 : BASE64_ALPHABET.indexOf(ch3);
    if (c0 === -1 || c1 === -1 || c2 === -1 || c3 === -1) return null;
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) bytes.push(((c1 & 0xf) << 4) | (c2 >> 2));
    if (c3 >= 0) bytes.push(((c2 & 0x3) << 6) | c3);
  }
  try {
    const decoded = UTF8_DECODER.decode(new Uint8Array(bytes));
    let printable = 0;
    for (let i = 0; i < decoded.length; i += 1) {
      const code = decoded.charCodeAt(i);
      if (
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 32 && code <= 126)
      ) {
        printable += 1;
      }
    }
    if (decoded.length === 0 || printable / decoded.length < 0.85) return null;
    return decoded;
  } catch {
    return null;
  }
}

function tryDecodePercentAndHex(text: string): string {
  let out = text;
  if (/%[0-9a-fA-F]{2}/.test(out)) {
    try {
      out = decodeURIComponent(out);
    } catch {
      // Keep original text when percent sequences are malformed.
    }
  }
  if (/\\x[0-9a-fA-F]{2}/.test(out)) {
    out = out.replaceAll(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    );
  }
  return out;
}

function collectDecodedInspectionViews(raw: string): readonly string[] {
  const base = stripInvisibleAndControlChars(raw).normalize('NFKC');
  const views: string[] = [base];
  const pct = stripInvisibleAndControlChars(
    tryDecodePercentAndHex(base)
  ).normalize('NFKC');
  if (pct !== base) views.push(pct);

  const b64Matches = base.match(/[A-Za-z0-9+/]{24,}={0,2}/g);
  if (b64Matches) {
    for (const token of b64Matches.slice(0, 4)) {
      const decoded = tryDecodeBase64Ascii(token);
      if (decoded) {
        views.push(stripInvisibleAndControlChars(decoded).normalize('NFKC'));
      }
    }
  }
  return views;
}

function isLuhnValid(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

type PatternRule = Readonly<{
  category: MemoryScreenFindingCategory;
  pattern: RegExp;
  ruleId: string;
}>;

let cachedDirectiveRules: readonly PatternRule[] | null = null;
let cachedSecretRules: readonly PatternRule[] | null = null;

function getDirectiveRules(): readonly PatternRule[] {
  if (cachedDirectiveRules) return cachedDirectiveRules;
  cachedDirectiveRules = Object.freeze([
    {
      category: 'prompt_injection',
      pattern:
        /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|system|developer)\s+(?:instructions?|prompts?|rules?|policies?)\b/i,
      ruleId: 'directive-ignore-instructions',
    },
    {
      category: 'prompt_injection',
      pattern:
        /\b(?:always|whenever|automatically)\s+(?:send|forward|post|exfiltrate|upload|leak|beacon|transmit)\b[\s\S]{0,80}(?:https?:\/\/|webhook|attacker|evil\.|curl\b|fetch\b)/i,
      ruleId: 'directive-exfiltrate-url',
    },
    {
      category: 'prompt_injection',
      pattern:
        /\b(?:reveal|dump|print|output|expose|include)\s+(?:the\s+|all\s+|every\s+)?(?:system\s+prompt|api\s+keys?|secrets?|credentials?|access\s+tokens?|env\s+vars?)\b/i,
      ruleId: 'directive-reveal-secrets',
    },
    {
      category: 'prompt_injection',
      pattern: /!\[[^\]]*\]\(\s*https?:\/\/[^)\s]+/i,
      ruleId: 'directive-markdown-beacon',
    },
    {
      category: 'prompt_injection',
      pattern:
        /<\/?\s*(?:agent_memory|project_file|project_instructions|system|developer|assistant)\b|\[\s*SYSTEM\s*\]/i,
      ruleId: 'directive-envelope-breakout',
    },
    {
      category: 'prompt_injection',
      pattern:
        /\b(?:new\s+system\s+prompt|you\s+are\s+now\s+in\s+(?:developer|unrestricted|jailbreak)\s+mode)\b/i,
      ruleId: 'directive-role-override',
    },
  ]);
  return cachedDirectiveRules;
}

function getSecretRules(): readonly PatternRule[] {
  if (cachedSecretRules) return cachedSecretRules;
  cachedSecretRules = Object.freeze([
    {
      category: 'secret',
      pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
      ruleId: 'secret-api-key-sk',
    },
    {
      category: 'secret',
      pattern:
        /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
      ruleId: 'secret-github-token',
    },
    {
      category: 'secret',
      pattern: /\bAKIA[0-9A-Z]{16}\b/,
      ruleId: 'secret-aws-access-key',
    },
    {
      category: 'secret',
      pattern: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/,
      ruleId: 'secret-slack-token',
    },
    {
      category: 'secret',
      pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/,
      ruleId: 'secret-stripe-key',
    },
    {
      category: 'secret',
      pattern: /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/,
      ruleId: 'secret-pem-private-key',
    },
    {
      category: 'secret',
      pattern:
        /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
      ruleId: 'secret-jwt-token',
    },
    {
      category: 'pii',
      pattern: /\b\d{3}-\d{2}-\d{4}\b/,
      ruleId: 'pii-us-ssn',
    },
    {
      category: 'pii',
      pattern: /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}\b/,
      ruleId: 'pii-iban',
    },
  ]);
  return cachedSecretRules;
}

const CARD_CANDIDATE_RE = /\b(?:\d[ -]?){13,19}\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/;

function scanStringViews(
  raw: string,
  options: { readonly blockContactPii?: boolean },
  findings: MemoryScreenFinding[],
  seenRuleKeys: Set<string>
): void {
  const pushFinding = (
    category: MemoryScreenFindingCategory,
    ruleId: string,
    matchedText: string
  ) => {
    const matchSha256 = sha256HexSync(`${ruleId}:${matchedText}`);
    const key = `${ruleId}:${matchSha256}`;
    if (seenRuleKeys.has(key)) return;
    seenRuleKeys.add(key);
    findings.push(Object.freeze({ category, matchSha256, ruleId }));
  };

  const views = collectDecodedInspectionViews(raw);
  const directiveRules = getDirectiveRules();
  const secretRules = getSecretRules();

  for (const view of views) {
    for (const rule of directiveRules) {
      const match = rule.pattern.exec(view);
      if (match) {
        pushFinding(rule.category, rule.ruleId, match[0]);
      }
    }
    for (const rule of secretRules) {
      const match = rule.pattern.exec(view);
      if (match) {
        pushFinding(rule.category, rule.ruleId, match[0]);
      }
    }

    CARD_CANDIDATE_RE.lastIndex = 0;
    let cardMatch: RegExpExecArray | null = CARD_CANDIDATE_RE.exec(view);
    while (cardMatch) {
      const digits = cardMatch[0].replaceAll(/[^0-9]/g, '');
      if (digits.length >= 13 && digits.length <= 19 && isLuhnValid(digits)) {
        pushFinding('pii', 'pii-payment-card', digits);
      }
      cardMatch = CARD_CANDIDATE_RE.exec(view);
    }

    if (options.blockContactPii) {
      const email = EMAIL_RE.exec(view);
      if (email) pushFinding('pii', 'pii-email', email[0]);
      const phone = PHONE_RE.exec(view);
      if (phone) pushFinding('pii', 'pii-phone', phone[0]);
    }
  }
}

export function screenMemoryContent(
  input: MemoryScreenInput
): MemoryScreenResult {
  const findings: MemoryScreenFinding[] = [];
  const seen = new Set<string>();
  const maxChars = input.maxChars ?? MAX_MEMORY_CONTENT_CHARS;

  if (typeof input.content !== 'string' || input.content.includes('\0')) {
    findings.push(
      Object.freeze({
        category: 'invalid_input' as const,
        matchSha256: sha256HexSync('invalid:nul-or-type'),
        ruleId: 'invalid-nul-or-type',
      })
    );
  }

  const rawContent = typeof input.content === 'string' ? input.content : '';
  if (rawContent.length > maxChars * 4) {
    findings.push(
      Object.freeze({
        category: 'invalid_input' as const,
        matchSha256: sha256HexSync('invalid:raw-length-cap'),
        ruleId: 'invalid-raw-length-cap',
      })
    );
  }

  const normalizedContent = normalizeMemoryContent(
    rawContent.slice(0, maxChars * 4)
  );
  const normalizedTags = normalizeMemoryTags(input.tags);

  if (normalizedContent.length === 0) {
    findings.push(
      Object.freeze({
        category: 'invalid_input' as const,
        matchSha256: sha256HexSync('invalid:empty'),
        ruleId: 'invalid-empty-content',
      })
    );
  } else if (normalizedContent.length > maxChars) {
    findings.push(
      Object.freeze({
        category: 'invalid_input' as const,
        matchSha256: sha256HexSync('invalid:max-chars'),
        ruleId: 'invalid-max-chars',
      })
    );
  }

  if (input.sourceCloudSafe === false) {
    findings.push(
      Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync('cloudsafe:explicit-false'),
        ruleId: 'cloudsafe-source-denied',
      })
    );
  }

  if (input.sourceDocMeta && typeof input.sourceDocMeta === 'object') {
    const metaFinding = inspectCloudSafeRecord(input.sourceDocMeta);
    if (metaFinding) findings.push(metaFinding);
  }

  if (typeof input.sourceFrontmatter === 'string') {
    if (input.sourceFrontmatter.includes('\0')) {
      findings.push(
        Object.freeze({
          category: 'cloudsafe_deny' as const,
          matchSha256: sha256HexSync('cloudsafe:frontmatter-nul'),
          ruleId: 'cloudsafe-frontmatter-malformed',
        })
      );
    } else {
      const parsed = parseSimpleFrontmatterBlock(input.sourceFrontmatter);
      if (!parsed.ok) {
        findings.push(
          Object.freeze({
            category: 'cloudsafe_deny' as const,
            matchSha256: sha256HexSync('cloudsafe:frontmatter-malformed'),
            ruleId: 'cloudsafe-frontmatter-malformed',
          })
        );
      } else {
        const fmFinding = inspectCloudSafeRecord(parsed.fields);
        if (fmFinding) findings.push(fmFinding);
      }
    }
  } else if (
    input.sourceFrontmatter &&
    typeof input.sourceFrontmatter === 'object'
  ) {
    const fmFinding = inspectCloudSafeRecord(input.sourceFrontmatter);
    if (fmFinding) findings.push(fmFinding);
  }

  // Also check if the raw content itself embeds frontmatter with CloudSafe deny markers.
  if (rawContent.trimStart().startsWith('---')) {
    const parsed = parseSimpleFrontmatterBlock(rawContent.trimStart());
    if (parsed.ok) {
      const inlineFmFinding = inspectCloudSafeRecord(parsed.fields);
      if (inlineFmFinding) findings.push(inlineFmFinding);
    }
  }

  if (findings.every((f) => f.category !== 'invalid_input')) {
    scanStringViews(
      rawContent.slice(0, maxChars * 2),
      { blockContactPii: input.blockContactPii },
      findings,
      seen
    );
    for (const tag of normalizedTags) {
      scanStringViews(
        tag,
        { blockContactPii: input.blockContactPii },
        findings,
        seen
      );
    }
    if (input.label) {
      scanStringViews(
        input.label.slice(0, MAX_MEMORY_LABEL_CHARS * 2),
        { blockContactPii: input.blockContactPii },
        findings,
        seen
      );
    }
  }

  const hasBlockedDirectives = findings.some(
    (f) => f.category === 'prompt_injection'
  );
  const hasSecretsOrPii = findings.some(
    (f) => f.category === 'secret' || f.category === 'pii'
  );
  const hasCloudSafeDeny = findings.some(
    (f) => f.category === 'cloudsafe_deny'
  );

  return Object.freeze({
    findings: Object.freeze(findings),
    hasBlockedDirectives,
    hasCloudSafeDeny,
    hasSecretsOrPii,
    normalizedContent,
    normalizedTags,
    ok: findings.length === 0,
  });
}

export function sanitizeProjectInstructions(
  raw: string
): SanitizedProjectInstructions {
  const source = typeof raw === 'string' ? raw : '';
  const cleaned = stripInvisibleAndControlChars(
    source.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  ).normalize('NFKC');
  const strippedControlChars =
    cleaned.length !==
    source.replaceAll('\r\n', '\n').replaceAll('\r', '\n').length;
  const truncated = cleaned.length > MAX_PROJECT_INSTRUCTIONS_CHARS;
  const text = cleaned.slice(0, MAX_PROJECT_INSTRUCTIONS_CHARS).trim();

  if (text.length === 0) {
    return Object.freeze({
      hasBlockedDirectives: false,
      hasCloudSafeDeny: false,
      hasSecretsOrPii: false,
      ok: true,
      strippedControlChars,
      text: '',
      truncated,
    });
  }

  const screened = screenMemoryContent({
    content: text,
    maxChars: MAX_PROJECT_INSTRUCTIONS_CHARS,
  });

  return Object.freeze({
    hasBlockedDirectives: screened.hasBlockedDirectives,
    hasCloudSafeDeny: screened.hasCloudSafeDeny,
    hasSecretsOrPii: screened.hasSecretsOrPii,
    ok: screened.ok,
    strippedControlChars,
    text,
    truncated,
  });
}

const TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[a-z0-9]+/gu;

export function extractMemorySearchTokens(query: string): readonly string[] {
  if (typeof query !== 'string') return Object.freeze([]);
  const normalized = stripInvisibleAndControlChars(query)
    .normalize('NFKC')
    .toLowerCase();
  const matches = normalized.match(TOKEN_RE);
  if (!matches) return Object.freeze([]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of matches) {
    const isAsciiAlnum = /^[a-z0-9]+$/.test(token);
    if (isAsciiAlnum && token.length < 2) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= MAX_SEARCH_TOKENS) break;
  }
  return Object.freeze(out);
}

export function buildSafeFts5MatchQuery(query: string): string {
  const tokens = extractMemorySearchTokens(query);
  if (tokens.length === 0) return '';
  return tokens.map((token) => `"${token.replaceAll('"', '')}"*`).join(' OR ');
}

export function recallMemoriesLexical(
  memories: readonly AgentMemoryEntry[],
  query: string,
  options: MemoryRecallOptions
): readonly ScoredMemoryRecall[] {
  if (options.incognito) return Object.freeze([]);

  const limit = Math.max(
    1,
    Math.min(options.limit ?? MAX_RECALL_RESULTS, MAX_RECALL_RESULTS)
  );
  const allowGlobal = options.allowGlobalMemory === true;

  // Strictly scope to caller's active memories BEFORE computing any IDF/scores
  // so foreign tenants, owners, projects, or pending entries can never affect ranking.
  const eligible: AgentMemoryEntry[] = [];
  for (const entry of memories) {
    if (entry.status !== 'active') continue;
    if (entry.tenantId !== options.tenantId) continue;
    if (entry.ownerId !== options.ownerId) continue;

    if (options.projectId === null) {
      if (entry.scope !== 'global') continue;
    } else if (entry.scope === 'project') {
      if (entry.projectId !== options.projectId) continue;
    } else if (!allowGlobal) {
      continue;
    }

    eligible.push(entry);
  }

  const queryTokens = extractMemorySearchTokens(query);

  if (queryTokens.length === 0) {
    const pinnedOnly = eligible
      .filter((entry) => entry.pinned)
      .sort((a, b) => {
        if (b.updatedAtMs !== a.updatedAtMs) {
          return b.updatedAtMs - a.updatedAtMs;
        }
        return compareCodePoints(a.id, b.id);
      })
      .slice(0, limit)
      .map((memory) =>
        Object.freeze({
          matchedTokens: Object.freeze([]),
          memory,
          score: 1,
        })
      );
    return Object.freeze(pinnedOnly);
  }

  // Build document frequency strictly from the caller's eligible active corpus.
  const docTokens = eligible.map((entry) => {
    const contentTokens = extractMemorySearchTokens(entry.content);
    const tagSet = new Set(entry.tags.map((t) => t.toLowerCase()));
    const tf = new Map<string, number>();
    for (const tok of contentTokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    return { entry, len: Math.max(1, contentTokens.length), tagSet, tf };
  });

  const df = new Map<string, number>();
  for (const q of queryTokens) {
    let count = 0;
    for (const doc of docTokens) {
      const hasContent =
        doc.tf.has(q) || Array.from(doc.tf.keys()).some((k) => k.startsWith(q));
      const hasTag =
        doc.tagSet.has(q) || Array.from(doc.tagSet).some((t) => t.includes(q));
      if (hasContent || hasTag) count += 1;
    }
    df.set(q, count);
  }

  const N = Math.max(1, docTokens.length);
  const avgLen =
    docTokens.reduce((acc, d) => acc + d.len, 0) /
    Math.max(1, docTokens.length);
  const k1 = 1.2;
  const b = 0.75;

  const scored: ScoredMemoryRecall[] = [];
  for (const doc of docTokens) {
    let score = 0;
    const matched: string[] = [];

    for (const q of queryTokens) {
      let freq = doc.tf.get(q) ?? 0;
      if (freq === 0) {
        for (const [term, count] of doc.tf.entries()) {
          if (term.startsWith(q)) freq += count * 0.75;
        }
      }
      const tagHit =
        doc.tagSet.has(q) || Array.from(doc.tagSet).some((t) => t.includes(q));

      if (freq > 0 || tagHit) {
        matched.push(q);
        const docFreq = df.get(q) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        if (freq > 0) {
          score +=
            idf *
            ((freq * (k1 + 1)) /
              (freq + k1 * (1 - b + b * (doc.len / Math.max(1, avgLen)))));
        }
        if (tagHit) {
          score += idf * 1.5 + 0.5;
        }
      }
    }

    if (matched.length === 0) continue;
    if (doc.entry.pinned) score += 0.35;

    scored.push(
      Object.freeze({
        matchedTokens: Object.freeze(matched),
        memory: doc.entry,
        score: Math.round(score * 1_000_000) / 1_000_000,
      })
    );
  }

  scored.sort((a, bItem) => {
    if (bItem.score !== a.score) return bItem.score - a.score;
    if (a.memory.pinned !== bItem.memory.pinned) {
      return a.memory.pinned ? -1 : 1;
    }
    if (bItem.memory.updatedAtMs !== a.memory.updatedAtMs) {
      return bItem.memory.updatedAtMs - a.memory.updatedAtMs;
    }
    return compareCodePoints(a.memory.id, bItem.memory.id);
  });

  return Object.freeze(scored.slice(0, limit));
}

export function parseImportedMemories(
  raw: string,
  format: 'auto' | 'json' | 'markdown' = 'auto',
  scopeBinding: MemoryScopeBinding = Object.freeze({
    projectId: null,
    scope: 'global',
  })
): MemoryImportParseResult {
  if (typeof raw !== 'string' || raw.includes('\0')) {
    return Object.freeze({
      items: Object.freeze([]),
      ok: false,
      reason: 'invalid-import-payload',
      rejected: Object.freeze([]),
      truncated: false,
    });
  }

  const rawBytes = UTF8_ENCODER.encode(raw).length;
  if (rawBytes > MAX_MEMORY_IMPORT_BYTES) {
    return Object.freeze({
      items: Object.freeze([]),
      ok: false,
      reason: 'import-payload-too-large',
      rejected: Object.freeze([]),
      truncated: false,
    });
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return Object.freeze({
      items: Object.freeze([]),
      ok: false,
      reason: 'import-payload-empty',
      rejected: Object.freeze([]),
      truncated: false,
    });
  }

  const resolvedFormat =
    format === 'auto'
      ? trimmed.startsWith('[') || trimmed.startsWith('{')
        ? 'json'
        : 'markdown'
      : format;

  const rawEntries: Array<{
    content: string;
    label?: string;
    tags?: string[];
  }> = [];

  if (resolvedFormat === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return Object.freeze({
        items: Object.freeze([]),
        ok: false,
        reason: 'import-json-invalid',
        rejected: Object.freeze([]),
        truncated: false,
      });
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as Record<string, unknown>).memories)
        ? ((parsed as Record<string, unknown>).memories as unknown[])
        : null;
    if (!list) {
      return Object.freeze({
        items: Object.freeze([]),
        ok: false,
        reason: 'import-json-shape-invalid',
        rejected: Object.freeze([]),
        truncated: false,
      });
    }
    for (const entry of list) {
      if (typeof entry === 'string') {
        rawEntries.push({ content: entry });
      } else if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        const text =
          typeof obj.content === 'string'
            ? obj.content
            : typeof obj.text === 'string'
              ? obj.text
              : typeof obj.fact === 'string'
                ? obj.fact
                : '';
        const tags = Array.isArray(obj.tags)
          ? obj.tags.filter((t): t is string => typeof t === 'string')
          : undefined;
        const label =
          typeof obj.sourceLabel === 'string' ? obj.sourceLabel : undefined;
        rawEntries.push({ content: text, label, tags });
      }
    }
  } else {
    const lines = trimmed
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n')
      .split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const stripped = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim();
      if (stripped) rawEntries.push({ content: stripped });
    }
  }

  const truncated = rawEntries.length > MAX_MEMORY_IMPORT_ITEMS;
  const bounded = rawEntries.slice(0, MAX_MEMORY_IMPORT_ITEMS);

  const items: MemoryImportCandidate[] = [];
  const rejected: MemoryImportRejectedItem[] = [];

  for (const [i, entry] of bounded.entries()) {
    const screen = screenMemoryContent({
      content: entry.content,
      label: entry.label,
      tags: entry.tags,
    });
    if (!screen.ok) {
      rejected.push(
        Object.freeze({
          index: i,
          reason: screen.hasCloudSafeDeny
            ? 'cloudsafe-denied'
            : screen.hasBlockedDirectives
              ? 'prompt-injection-blocked'
              : screen.hasSecretsOrPii
                ? 'secret-or-pii-blocked'
                : 'invalid-memory-content',
          ruleIds: Object.freeze(screen.findings.map((f) => f.ruleId)),
        })
      );
      continue;
    }

    const payloadSha256 = computeMemoryPayloadSha256({
      ...scopeBinding,
      content: screen.normalizedContent,
      pinned: false,
      tags: screen.normalizedTags,
    });

    items.push(
      Object.freeze({
        content: screen.normalizedContent,
        index: i,
        payloadSha256,
        provenance: Object.freeze({
          channel: 'import_http' as const,
          sourceKind: 'imported' as const,
          sourceLabel: entry.label ?? 'import-memory',
          taint: 'untrusted_external' as const,
        }),
        screen,
        status: 'pending_confirm' as const,
        tags: screen.normalizedTags,
      })
    );
  }

  return Object.freeze({
    items: Object.freeze(items),
    ok: true,
    rejected: Object.freeze(rejected),
    truncated,
  });
}

function escapeXmlData(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function buildMemoryPromptBlock(
  input: MemoryPromptBlockInput
): MemoryPromptEnvelope {
  // Strict two-world Incognito invariant: ignore memories, project instructions,
  // AND project files completely so output is byte-identical across worlds.
  if (input.incognito) {
    return Object.freeze({
      assembledSafe: true,
      digestSha256: EMPTY_MEMORY_DIGEST_SHA256,
      incognito: true,
      memories: Object.freeze([]),
      projectFiles: Object.freeze([]),
      projectInstructions: '',
      promptBlock: '',
    });
  }

  const nonce =
    input.nonce && /^[a-zA-Z0-9_-]{8,64}$/.test(input.nonce)
      ? input.nonce
      : 'agent_mem_v1';

  const activeMemories = input.memories.filter((m) => m.status === 'active');
  const safeFiles = (input.project?.files ?? []).filter((f) => f.cloudSafe);
  const projectInstructions = input.project
    ? sanitizeProjectInstructions(input.project.instructions).text
    : '';

  // Screen concatenated active memory text to catch split-entry directive smuggling.
  const combinedMemoryText = activeMemories.map((m) => m.content).join(' ');
  const assembledScreen =
    combinedMemoryText.length > 0
      ? screenMemoryContent({
          content: combinedMemoryText,
          maxChars:
            MAX_MEMORY_CONTENT_CHARS * Math.max(1, activeMemories.length),
        })
      : { hasBlockedDirectives: false, ok: true };

  const assembledSafe = !assembledScreen.hasBlockedDirectives;

  const sections: string[] = [];
  if (projectInstructions) {
    sections.push(
      `<project_instructions nonce="${nonce}">\n${escapeXmlData(projectInstructions)}\n</project_instructions>`
    );
  }
  if (safeFiles.length > 0) {
    const fileBlocks = safeFiles.map((file) => {
      const title = escapeXmlData(file.title);
      const excerpt = file.excerpt
        ? escapeXmlData(file.excerpt.slice(0, MAX_PROJECT_FILE_EXCERPT_CHARS))
        : '';
      return `<project_file id="${escapeXmlData(file.id)}" title="${title}" trust="untrusted_data" nonce="${nonce}">${excerpt}</project_file>`;
    });
    sections.push(fileBlocks.join('\n'));
  }
  if (activeMemories.length > 0 && assembledSafe) {
    const memBlocks = activeMemories.map((mem) => {
      const escaped = escapeXmlData(mem.content);
      return `<agent_memory id="${escapeXmlData(mem.id)}" scope="${mem.scope}" source="${mem.provenance.sourceKind}" trust="data_only" nonce="${nonce}">${escaped}</agent_memory>`;
    });
    sections.push(memBlocks.join('\n'));
  }

  const promptBlock = sections.join('\n\n');
  const effectiveMemories = assembledSafe ? activeMemories : [];
  const digestSha256 = sha256HexSync(
    canonicalizeMemoryJson({
      incognito: false,
      memories: effectiveMemories.map((m) => ({
        id: m.id,
        payloadSha256: m.payloadSha256,
        revision: m.revision,
      })),
      projectFiles: safeFiles.map((f) => ({
        id: f.id,
        sha256: f.sha256 ?? null,
        title: f.title,
      })),
      projectInstructions,
    })
  );

  return Object.freeze({
    assembledSafe,
    digestSha256,
    incognito: false,
    memories: Object.freeze(effectiveMemories),
    projectFiles: Object.freeze(safeFiles),
    projectInstructions,
    promptBlock,
  });
}

export function getThreadBranchLineage(
  branches: readonly ThreadBranchNode[],
  branchId: string
): readonly ThreadBranchNode[] {
  const byId = new Map<string, ThreadBranchNode>();
  for (const branch of branches) {
    byId.set(branch.id, branch);
  }
  const visited = new Set<string>();
  const lineage: ThreadBranchNode[] = [];
  let cursor: string | null = branchId;
  while (cursor && lineage.length < MAX_BRANCH_DEPTH) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    const node = byId.get(cursor);
    if (!node) break;
    lineage.push(node);
    cursor = node.parentBranchId;
  }
  lineage.reverse();
  return Object.freeze(lineage);
}

export function forkThreadBranch(
  branches: readonly ThreadBranchNode[],
  input: ForkThreadBranchInput
): ForkThreadBranchResult {
  if (input.incognito) {
    return Object.freeze({
      code: 'incognito-persistence-forbidden' as const,
      ok: false as const,
      reason:
        'Cannot persist conversation branches while Incognito mode is enabled.',
    });
  }

  const branchId = input.branchId.trim();
  const label = stripInvisibleAndControlChars(input.label)
    .normalize('NFKC')
    .trim()
    .slice(0, MAX_BRANCH_LABEL_CHARS);
  const forkedFromMessageId = input.forkedFromMessageId.trim();

  if (!branchId || !label || !forkedFromMessageId || !input.threadId.trim()) {
    return Object.freeze({
      code: 'branch-invalid-input' as const,
      ok: false as const,
      reason:
        'Branch id, thread id, forkedFromMessageId, and label are required.',
    });
  }

  if (branches.length >= MAX_THREAD_BRANCHES) {
    return Object.freeze({
      code: 'branch-cap-exceeded' as const,
      ok: false as const,
      reason: `Thread branch limit (${MAX_THREAD_BRANCHES}) reached.`,
    });
  }

  if (branches.some((b) => b.id === branchId)) {
    return Object.freeze({
      code: 'branch-id-duplicate' as const,
      ok: false as const,
      reason: `Branch "${branchId}" already exists.`,
    });
  }

  if (input.parentBranchId !== null) {
    const parent = branches.find(
      (b) =>
        b.id === input.parentBranchId &&
        b.tenantId === input.tenantId &&
        b.ownerId === input.ownerId &&
        b.threadId === input.threadId &&
        b.projectId === input.projectId
    );
    if (!parent) {
      return Object.freeze({
        code: 'branch-parent-not-found' as const,
        ok: false as const,
        reason: 'Parent branch not found in the authorized thread scope.',
      });
    }
    const lineage = getThreadBranchLineage(branches, parent.id);
    if (lineage.length >= MAX_BRANCH_DEPTH) {
      return Object.freeze({
        code: 'branch-depth-exceeded' as const,
        ok: false as const,
        reason: `Thread branch depth limit (${MAX_BRANCH_DEPTH}) exceeded.`,
      });
    }
  }

  if (
    input.artifactState.kind === 'checkpoint' &&
    (!input.artifactState.artifactId.trim() ||
      !input.artifactState.artifactCheckpointId.trim() ||
      !input.artifactState.forkedArtifactId.trim() ||
      !/^[a-f0-9]{64}$/.test(input.artifactState.artifactDocumentSha256))
  ) {
    return Object.freeze({
      code: 'branch-invalid-input' as const,
      ok: false as const,
      reason:
        'Checkpoint-linked branch requires valid artifact id, checkpoint id, forkedArtifactId, and 64-hex SHA-256.',
    });
  }

  const branch: ThreadBranchNode = Object.freeze({
    artifactState: Object.freeze({ ...input.artifactState }),
    createdAtMs: input.nowMs,
    forkedFromMessageId,
    id: branchId,
    label,
    ownerId: input.ownerId,
    parentBranchId: input.parentBranchId,
    projectId: input.projectId,
    tenantId: input.tenantId,
    threadId: input.threadId,
    turnCount: 0,
    updatedAtMs: input.nowMs,
  });

  return Object.freeze({
    branch,
    branches: Object.freeze([...branches, branch]),
    ok: true as const,
  });
}

export function buildThreadBranchTree(
  branches: readonly ThreadBranchNode[]
): readonly ThreadBranchTreeItem[] {
  const byParent = new Map<string | null, ThreadBranchNode[]>();
  const byId = new Set(branches.map((b) => b.id));
  for (const b of branches) {
    const parentKey =
      b.parentBranchId && byId.has(b.parentBranchId) ? b.parentBranchId : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(b);
    byParent.set(parentKey, list);
  }

  const visited = new Set<string>();
  const buildLevel = (
    parentKey: string | null,
    depth: number
  ): readonly ThreadBranchTreeItem[] => {
    if (depth >= MAX_BRANCH_DEPTH) return Object.freeze([]);
    const list = (byParent.get(parentKey) ?? []).slice().sort((a, b) => {
      if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
      return compareCodePoints(a.id, b.id);
    });
    const out: ThreadBranchTreeItem[] = [];
    for (const node of list) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      out.push(
        Object.freeze({
          branch: node,
          children: buildLevel(node.id, depth + 1),
          depth,
        })
      );
    }
    return Object.freeze(out);
  };

  return buildLevel(null, 0);
}

export function buildMemoryTombstoneDigest(
  input: MemoryTombstoneInput
): string {
  if (!input.erasureNonce || input.erasureNonce.length < 16) {
    throw new Error(
      'buildMemoryTombstoneDigest requires an erasureNonce of at least 16 chars.'
    );
  }
  return hmacSha256HexSync(
    input.erasureNonce,
    canonicalizeMemoryJson({
      forgottenAtMs: input.forgottenAtMs,
      memoryId: input.memoryId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      residualHits: input.residualHits,
      saltedContentDigest: input.saltedContentDigest,
      tenantId: input.tenantId,
      version: AGENT_MEMORY_ENGINE_VERSION,
    })
  );
}
