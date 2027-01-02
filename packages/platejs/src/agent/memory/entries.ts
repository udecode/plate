import { hmacSha256HexSync, sha256HexSync } from '../../internal/edge-crypto';
import { stripUnseen } from '../../safety/untrusted';
import { strictJson } from '../canonical-json';

/** Most characters of a project name. */
export const MAX_PROJECT_NAME_CHARS = 120;
/** Most characters of a project description. */
export const MAX_PROJECT_DESCRIPTION_CHARS = 512;
export const MAX_PROJECT_INSTRUCTIONS_CHARS = 16_384;
/** Most reference files of a project. */
export const MAX_PROJECT_FILES = 64;
/** Most characters of the title of a project file. */
export const MAX_PROJECT_FILE_TITLE_CHARS = 180;
/** Most characters that a prompt takes from a project file. */
export const MAX_PROJECT_FILE_EXCERPT_CHARS = 4096;
/** Most characters of one memory. */
export const MAX_MEMORY_CONTENT_CHARS = 1024;
/** Most tags of one memory. */
export const MAX_MEMORY_TAGS = 12;
/** Most characters of one tag. */
export const MAX_MEMORY_TAG_CHARS = 48;
export const MAX_MEMORY_LABEL_CHARS = 120;
/** Most memories of one person that wait for a review. */
export const MAX_PENDING_MEMORIES_PER_OWNER = 100;
/** Most active memories of one project, or of the global scope. */
export const MAX_ACTIVE_MEMORIES_PER_SCOPE = 500;

/** Whether a memory belongs to one project or to every chat of its owner. */
export type MemoryScopeBinding =
  | Readonly<{ projectId: null; scope: 'global' }>
  | Readonly<{ projectId: string; scope: 'project' }>;

/** The way a memory came in. */
export type MemoryWriteChannel =
  | 'agent_tool'
  | 'document_excerpt'
  | 'human_http'
  | 'import_http';

/** What a memory was read from. */
export type MemorySourceKind =
  | 'assistant_extracted'
  | 'document_excerpt'
  | 'external_retrieval'
  | 'imported'
  | 'tool_output'
  | 'user_explicit';

/** How far a memory is trusted. Only `trusted_human` is active at once. */
export type MemoryTaintLevel =
  | 'trusted_human'
  | 'untrusted_derived'
  | 'untrusted_external';

/** Whether prompts use a memory, or a person has to confirm it first. */
export type MemoryStatus = 'active' | 'pending_confirm';

/** Where a memory came from, and who confirmed it. */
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

/** A reference file of a project. Prompts take it only when `cloudSafe` is set. */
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

/** A project with its own instructions, files and memories. */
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

/** One stored memory. */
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

export const compareText = (a: string, b: string): number =>
  a < b ? -1 : Number(a > b);

export const unixLines = (text: string): string => text.replace(/\r\n?/g, '\n');

/** Removes unseen characters, and gives look-alike letters one form. */
export const cleanText = (text: string): string =>
  stripUnseen(text).normalize('NFKC');

/** Canonical JSON of a memory payload, which its digests are taken from. */
export const canonicalizeMemoryJson = (value: unknown): string =>
  strictJson(value, { allowLoneSurrogates: true });

/** The digest of a prompt block without memories, as every incognito chat has it. */
export const EMPTY_MEMORY_DIGEST_SHA256: string = sha256HexSync(
  canonicalizeMemoryJson({
    incognito: true,
    memories: [],
    projectFiles: [],
    projectInstructions: '',
  })
);

/** Reads a scope that came over the wire. Null where it contradicts itself. */
export function normalizeMemoryScopeBinding(
  input: Readonly<{ projectId?: string | null; scope?: string | null }>
): MemoryScopeBinding | null {
  const { projectId, scope } = input;

  if (scope === 'global') return projectId ? null : { projectId: null, scope };
  if (scope !== 'project' || typeof projectId !== 'string') return null;
  const id = projectId.trim();

  return id && id.length <= 128 ? { projectId: id, scope } : null;
}

/** The form in which a memory is compared, hashed and stored. */
export const normalizeMemoryContent = (raw: string): string =>
  cleanText(unixLines(raw))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** Lowercases, sorts and bounds the tags of a memory, each one once. */
export function normalizeMemoryTags(
  tags: readonly string[] = []
): readonly string[] {
  const unique = new Set(
    tags.map((tag) =>
      cleanText(String(tag ?? ''))
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '-')
        .slice(0, MAX_MEMORY_TAG_CHARS)
    )
  );

  unique.delete('');

  return [...unique].slice(0, MAX_MEMORY_TAGS).sort(compareText);
}

/** The digest that finds a memory with the same scope, text, tags and pin. */
export const computeMemoryPayloadSha256 = (
  input: Readonly<
    MemoryScopeBinding & {
      content: string;
      pinned: boolean;
      tags: readonly string[];
    }
  >
): string =>
  sha256HexSync(
    canonicalizeMemoryJson({
      content: normalizeMemoryContent(input.content),
      pinned: Boolean(input.pinned),
      projectId: input.scope === 'project' ? input.projectId : null,
      scope: input.scope,
      tags: normalizeMemoryTags(input.tags),
    })
  );

/** A keyed digest, so that nobody can guess a short memory from its hash. */
export const computeSaltedMemoryDigest = (
  salt: string,
  payloadSha256: string
): string => hmacSha256HexSync(salt, `agent-memory-salted.v1:${payloadSha256}`);

/** Decides how far to trust a memory, from facts that only the server knows. */
export function deriveAuthoritativeMemoryTaint(
  input: Readonly<{
    actorIsHuman: boolean;
    channel: MemoryWriteChannel | null | undefined;
    sourceKind: MemorySourceKind;
    turnHasUntrustedContext: boolean;
  }>
): MemoryTaintLevel {
  const { actorIsHuman, channel, sourceKind, turnHasUntrustedContext } = input;

  if (turnHasUntrustedContext) return 'untrusted_external';
  if (channel === 'human_http' && sourceKind === 'user_explicit') {
    return actorIsHuman ? 'trusted_human' : 'untrusted_external';
  }

  return channel === 'agent_tool' && sourceKind === 'assistant_extracted'
    ? 'untrusted_derived'
    : 'untrusted_external';
}

/** Whether a person has to confirm a memory before prompts use it. */
export const requiresHumanConfirmation = (taint: MemoryTaintLevel): boolean =>
  taint !== 'trusted_human';

/** The receipt of an erased memory. It proves the erasure without the text. */
export function buildMemoryTombstoneDigest(
  input: Readonly<{
    erasureNonce: string;
    forgottenAtMs: number;
    memoryId: string;
    ownerId: string;
    projectId: string | null;
    residualHits: number;
    saltedContentDigest: string;
    tenantId: string;
  }>
): string {
  const { erasureNonce, ...receipt } = input;

  if (!erasureNonce || erasureNonce.length < 16) {
    throw new Error(
      'buildMemoryTombstoneDigest requires an erasureNonce of at least 16 chars.'
    );
  }

  return hmacSha256HexSync(
    erasureNonce,
    canonicalizeMemoryJson({
      forgottenAtMs: receipt.forgottenAtMs,
      memoryId: receipt.memoryId,
      ownerId: receipt.ownerId,
      projectId: receipt.projectId,
      residualHits: receipt.residualHits,
      saltedContentDigest: receipt.saltedContentDigest,
      tenantId: receipt.tenantId,
      version: '1',
    })
  );
}
