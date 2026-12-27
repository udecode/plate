import { sha256HexSync, hmacSha256HexSync } from '../../internal/edge-crypto';

/** Version included in memory tombstone digests. */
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

/** Maximum unconfirmed memories queued per user before requiring review. */
export const MAX_PENDING_MEMORIES_PER_OWNER = 100;

/** Maximum active memories retained within a single global or project scope. */
export const MAX_ACTIVE_MEMORIES_PER_SCOPE = 500;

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

/** Ingress metadata used to compute authoritative memory taint server-side. */
export type MemoryTaintInput = Readonly<{
  actorIsHuman: boolean;
  channel: MemoryWriteChannel | null | undefined;
  sourceKind: MemorySourceKind;
  turnHasUntrustedContext: boolean;
}>;

/** Normalized memory fields hashed to detect duplicate or mutated memory payloads. */
export type MemoryPayloadDigestInput = Readonly<
  MemoryScopeBinding & {
    content: string;
    pinned: boolean;
    tags: readonly string[];
  }
>;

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

/** Computes an HMAC-SHA-256 cryptographic erasure receipt without retaining deleted memory content. */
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
