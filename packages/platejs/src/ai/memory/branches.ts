import { stripInvisibleAndControlChars, compareCodePoints } from './entries';

/** Maximum conversation branches tracked within one thread tree. */
export const MAX_THREAD_BRANCHES = 64;

/** Maximum ancestor chain depth permitted when forking conversation threads. */
export const MAX_BRANCH_DEPTH = 64;

/** Maximum character length permitted for a thread branch label. */
export const MAX_BRANCH_LABEL_CHARS = 120;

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
