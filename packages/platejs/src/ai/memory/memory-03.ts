import { hmacSha256HexSync, sha256HexSync } from '../../internal/edge-crypto';
import {
  AGENT_MEMORY_ENGINE_VERSION,
  canonicalizeMemoryJson,
  compareCodePoints,
  computeMemoryPayloadSha256,
  EMPTY_MEMORY_DIGEST_SHA256,
  type ForkThreadBranchInput,
  type ForkThreadBranchResult,
  MAX_BRANCH_DEPTH,
  MAX_BRANCH_LABEL_CHARS,
  MAX_MEMORY_CONTENT_CHARS,
  MAX_MEMORY_IMPORT_BYTES,
  MAX_MEMORY_IMPORT_ITEMS,
  MAX_PROJECT_FILE_EXCERPT_CHARS,
  MAX_THREAD_BRANCHES,
  type MemoryImportCandidate,
  type MemoryImportParseResult,
  type MemoryImportRejectedItem,
  type MemoryPromptBlockInput,
  type MemoryPromptEnvelope,
  type MemoryScopeBinding,
  type MemoryTombstoneInput,
  stripInvisibleAndControlChars,
  type ThreadBranchNode,
  type ThreadBranchTreeItem,
  UTF8_ENCODER,
} from './memory-01';
import { sanitizeProjectInstructions, screenMemoryContent } from './memory-02';

/** Parses and screens JSON or Markdown memory exports into pending candidates and rejection reports. */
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

/** Wraps scoped memories and project files in a nonce-delimited prompt block, returning empty in incognito mode. */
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

/** Resolves the ordered ancestor chain from root branch to a target conversation branch. */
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

/** Creates a validated child branch while enforcing parent existence, depth, and branch count caps. */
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

/** Builds a deterministic nested branch tree ordered for conversation navigation UIs. */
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
