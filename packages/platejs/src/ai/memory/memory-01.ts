import { hmacSha256HexSync, sha256HexSync } from '../../internal/edge-crypto';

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

/** Maximum character length accepted for an agent project title. */
export const MAX_PROJECT_NAME_CHARS = 120;

/** Maximum character length accepted for an agent project summary. */
export const MAX_PROJECT_DESCRIPTION_CHARS = 512;

/** Maximum character length permitted for project-scoped system instructions. */
export const MAX_PROJECT_INSTRUCTIONS_CHARS = 16_384;

/** Maximum number of reference files attached to a single agent project. */
export const MAX_PROJECT_FILES = 64;

/** Maximum character length permitted for an attached project file title. */
export const MAX_PROJECT_FILE_TITLE_CHARS = 180;

/** Maximum excerpt character length retained per attached project file. */
export const MAX_PROJECT_FILE_EXCERPT_CHARS = 4096;

/** Maximum character length permitted for a single stored agent memory. */
export const MAX_MEMORY_CONTENT_CHARS = 1024;

/** Maximum number of normalized tags attached to one memory entry. */
export const MAX_MEMORY_TAGS = 12;

/** Maximum character length permitted for each memory tag. */
export const MAX_MEMORY_TAG_CHARS = 48;

/** Maximum character length permitted for an optional memory label. */
export const MAX_MEMORY_LABEL_CHARS = 120;

/** Maximum number of memory items accepted in one bulk import payload. */
export const MAX_MEMORY_IMPORT_ITEMS = 100;

/** Maximum UTF-8 byte size accepted for a bulk memory import payload. */
export const MAX_MEMORY_IMPORT_BYTES = 262_144;

/** Maximum unconfirmed memories queued per user before requiring review. */
export const MAX_PENDING_MEMORIES_PER_OWNER = 100;

/** Maximum active memories retained within a single global or project scope. */
export const MAX_ACTIVE_MEMORIES_PER_SCOPE = 500;

/** Hard upper bound on memories returned by lexical recall. */
export const MAX_RECALL_RESULTS = 24;

/** Maximum distinct query tokens evaluated during lexical recall or FTS5 query construction. */
export const MAX_SEARCH_TOKENS = 16;

/** Maximum conversation branches tracked within one thread tree. */
export const MAX_THREAD_BRANCHES = 64;

/** Maximum ancestor chain depth permitted when forking conversation threads. */
export const MAX_BRANCH_DEPTH = 64;

/** Maximum character length permitted for a thread branch label. */
export const MAX_BRANCH_LABEL_CHARS = 120;

/** Discriminated binding isolating a memory entry to either global user scope or one project. */
export type MemoryScopeBinding =
  | Readonly<{ projectId: null; scope: 'global' }>
  | Readonly<{ projectId: string; scope: 'project' }>;

/** Ingress channel through which a memory candidate entered the system. */
export type MemoryWriteChannel =
  | 'agent_tool'
  | 'document_excerpt'
  | 'human_http'
  | 'import_http';

/** Origin classification used with write channel to derive authoritative taint. */
export type MemorySourceKind =
  | 'assistant_extracted'
  | 'document_excerpt'
  | 'external_retrieval'
  | 'imported'
  | 'tool_output'
  | 'user_explicit';

/** Trust level determining whether a memory activates immediately or awaits human confirmation. */
export type MemoryTaintLevel =
  | 'trusted_human'
  | 'untrusted_derived'
  | 'untrusted_external';

/** Activation state distinguishing confirmed memories from pending unverified proposals. */
export type MemoryStatus = 'active' | 'pending_confirm';

/** Audit provenance recording how a memory was created, sourced, and confirmed. */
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

/** Reference file metadata and CloudSafe flag attached to an agent project. */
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

/** Scoped agent project holding instructions, reference files, and global-memory sharing controls. */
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

/** Persisted memory record with scope binding, taint, provenance, and content digest. */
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

/** Artifact snapshot or room binding carried when forking a conversation branch. */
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

/** Single node in a conversation branch tree with parent linkage and artifact state. */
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

/** Nested tree projection of conversation branches with computed depth for sidebar rendering. */
export type ThreadBranchTreeItem = Readonly<{
  branch: ThreadBranchNode;
  children: readonly ThreadBranchTreeItem[];
  depth: number;
}>;

/** Ingress metadata used to compute authoritative memory taint server-side. */
export type MemoryTaintInput = Readonly<{
  actorIsHuman: boolean;
  channel: MemoryWriteChannel | null | undefined;
  sourceKind: MemorySourceKind;
  turnHasUntrustedContext: boolean;
}>;

/** Security or validation category flagged while screening candidate memory text. */
export type MemoryScreenFindingCategory =
  | 'cloudsafe_deny'
  | 'invalid_input'
  | 'pii'
  | 'prompt_injection'
  | 'secret';

/** Hashed screening finding recording rule identity without leaking matched sensitive text. */
export type MemoryScreenFinding = Readonly<{
  category: MemoryScreenFindingCategory;
  matchSha256: string;
  ruleId: string;
}>;

/** Candidate text and CloudSafe metadata submitted to memory content screening. */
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

/** Fail-closed screening verdict covering prompt injection, secrets, PII, and CloudSafe denials. */
export type MemoryScreenResult = Readonly<{
  findings: readonly MemoryScreenFinding[];
  hasBlockedDirectives: boolean;
  hasCloudSafeDeny: boolean;
  hasSecretsOrPii: boolean;
  normalizedContent: string;
  normalizedTags: readonly string[];
  ok: boolean;
}>;

/** Normalized memory fields hashed to detect duplicate or mutated memory payloads. */
export type MemoryPayloadDigestInput = Readonly<
  MemoryScopeBinding & {
    content: string;
    pinned: boolean;
    tags: readonly string[];
  }
>;

/** Result of stripping control characters and screening project instructions for unsafe directives. */
export type SanitizedProjectInstructions = Readonly<{
  hasBlockedDirectives: boolean;
  hasCloudSafeDeny: boolean;
  hasSecretsOrPii: boolean;
  ok: boolean;
  strippedControlChars: boolean;
  text: string;
  truncated: boolean;
}>;

/** Scope, owner, incognito, and limit constraints governing lexical memory recall. */
export type MemoryRecallOptions = Readonly<{
  allowGlobalMemory?: boolean;
  incognito: boolean;
  limit?: number;
  ownerId: string;
  projectId: string | null;
  tenantId: string;
}>;

/** Recalled memory entry paired with its lexical relevance score and matched query tokens. */
export type ScoredMemoryRecall = Readonly<{
  matchedTokens: readonly string[];
  memory: AgentMemoryEntry;
  score: number;
}>;

/** Screened memory candidate ready for confirmation after bulk JSON or Markdown import. */
export type MemoryImportCandidate = Readonly<{
  content: string;
  index: number;
  payloadSha256: string;
  provenance: MemoryProvenance;
  screen: MemoryScreenResult;
  status: 'pending_confirm';
  tags: readonly string[];
}>;

/** Import entry rejected during bulk parsing with its failure reason and triggered rules. */
export type MemoryImportRejectedItem = Readonly<{
  index: number;
  reason: string;
  ruleIds: readonly string[];
}>;

/** Aggregate outcome of parsing and screening a bulk memory import payload. */
export type MemoryImportParseResult = Readonly<{
  items: readonly MemoryImportCandidate[];
  ok: boolean;
  reason?: string;
  rejected: readonly MemoryImportRejectedItem[];
  truncated: boolean;
}>;

/** Active memories, project context, and incognito flag assembled into a prompt envelope. */
export type MemoryPromptBlockInput = Readonly<{
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  nonce?: string;
  project?: AgentProject | null;
}>;

/** Spotlit prompt block and integrity digest guaranteeing empty output in incognito sessions. */
export type MemoryPromptEnvelope = Readonly<{
  assembledSafe: boolean;
  digestSha256: string;
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  projectFiles: readonly AgentProjectFile[];
  projectInstructions: string;
  promptBlock: string;
}>;

/** Parameters for creating a validated child branch from an existing conversation message. */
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

/** Outcome of a branch fork returning the updated branch list or a structural error. */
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

/** Identity and erasure nonce used to compute a non-recoverable deletion receipt digest. */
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

export const UTF8_ENCODER = new TextEncoder();

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export function compareCodePoints(a: string, b: string): number {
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

/** Serializes memory payloads into deterministic key-sorted JSON for hashing. */
export function canonicalizeMemoryJson(value: unknown): string {
  return canonicalizeValue(value, 0);
}

/** Canonical SHA-256 digest representing an empty or incognito memory prompt envelope. */
export const EMPTY_MEMORY_DIGEST_SHA256 = sha256HexSync(
  canonicalizeMemoryJson({
    incognito: true,
    memories: [],
    projectFiles: [],
    projectInstructions: '',
  })
);

/** Normalizes untrusted scope inputs into a valid global or project scope binding. */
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

/** Removes bidi overrides, zero-width smuggling characters, and non-printable controls from memory text. */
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

/** Normalizes line endings, whitespace, and invisible characters in candidate memory content. */
export function normalizeMemoryContent(raw: string): string {
  return stripInvisibleAndControlChars(
    raw.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  )
    .normalize('NFKC')
    .replaceAll(/[ \t]+/g, ' ')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
}

/** Deduplicates, lowercases, and bounds tags attached to a memory entry. */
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

/** Computes the canonical SHA-256 digest of a memory scope, content, tags, and pin flag. */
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

/** Computes an HMAC-SHA-256 salted digest for privacy-preserving deduplication and audit proofs. */
export function computeSaltedMemoryDigest(
  salt: string,
  payloadSha256: string
): string {
  return hmacSha256HexSync(salt, `agent-memory-salted.v1:${payloadSha256}`);
}

/** Assigns fail-closed taint strictly from write channel, source kind, and human actor status. */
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

/** Returns whether a memory taint level requires explicit human approval before activation. */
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

export function inspectCloudSafeRecord(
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

export function parseSimpleFrontmatterBlock(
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

export function tryDecodeBase64Ascii(token: string): string | null {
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
