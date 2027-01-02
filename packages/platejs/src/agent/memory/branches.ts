import { cleanText, compareText } from './entries';

const MAX_BRANCHES = 64;
const MAX_DEPTH = 64;

/** The artifact that a branch goes on with, or none. */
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

/** One branch of a chat thread. */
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

/** A branch with the branches that fork from it. */
export type ThreadBranchTreeItem = Readonly<{
  branch: ThreadBranchNode;
  children: readonly ThreadBranchTreeItem[];
  depth: number;
}>;

type ForkRefusal = Readonly<{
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

/** The branches from the root down to one branch. A cycle ends the walk. */
export function getThreadBranchLineage(
  branches: readonly ThreadBranchNode[],
  branchId: string
): readonly ThreadBranchNode[] {
  const byId = new Map(branches.map((branch) => [branch.id, branch]));
  const lineage = new Set<ThreadBranchNode>();
  let node = byId.get(branchId);

  while (node && !lineage.has(node) && lineage.size < MAX_DEPTH) {
    lineage.add(node);
    node = node.parentBranchId ? byId.get(node.parentBranchId) : undefined;
  }

  return [...lineage].reverse();
}

/** Forks a thread at a message, or says why it cannot. */
export function forkThreadBranch(
  branches: readonly ThreadBranchNode[],
  input: Readonly<{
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
  }>
):
  | ForkRefusal
  | Readonly<{
      branch: ThreadBranchNode;
      branches: readonly ThreadBranchNode[];
      ok: true;
    }> {
  const refuse = (code: ForkRefusal['code'], reason: string): ForkRefusal => ({
    code,
    ok: false,
    reason,
  });
  const { artifactState, ownerId, parentBranchId, projectId, tenantId } = input;
  const { nowMs, threadId } = input;

  if (input.incognito) {
    return refuse(
      'incognito-persistence-forbidden',
      'Cannot persist conversation branches while Incognito mode is enabled.'
    );
  }
  const id = input.branchId.trim();
  const label = cleanText(input.label).trim().slice(0, 120);
  const forkedFromMessageId = input.forkedFromMessageId.trim();

  if (!id || !label || !forkedFromMessageId || !threadId.trim()) {
    return refuse(
      'branch-invalid-input',
      'Branch id, thread id, forkedFromMessageId, and label are required.'
    );
  }
  if (branches.length >= MAX_BRANCHES) {
    return refuse(
      'branch-cap-exceeded',
      `Thread branch limit (${MAX_BRANCHES}) reached.`
    );
  }
  if (branches.some((branch) => branch.id === id)) {
    return refuse('branch-id-duplicate', `Branch "${id}" already exists.`);
  }
  if (parentBranchId !== null) {
    const parent = branches.find(
      (branch) =>
        branch.id === parentBranchId &&
        branch.tenantId === tenantId &&
        branch.ownerId === ownerId &&
        branch.threadId === threadId &&
        branch.projectId === projectId
    );

    if (!parent) {
      return refuse(
        'branch-parent-not-found',
        'Parent branch not found in the authorized thread scope.'
      );
    }
    if (getThreadBranchLineage(branches, parent.id).length >= MAX_DEPTH) {
      return refuse(
        'branch-depth-exceeded',
        `Thread branch depth limit (${MAX_DEPTH}) exceeded.`
      );
    }
  }
  if (
    artifactState.kind === 'checkpoint' &&
    (!artifactState.artifactId.trim() ||
      !artifactState.artifactCheckpointId.trim() ||
      !artifactState.forkedArtifactId.trim() ||
      !/^[a-f0-9]{64}$/.test(artifactState.artifactDocumentSha256))
  ) {
    return refuse(
      'branch-invalid-input',
      'Checkpoint-linked branch requires valid artifact id, checkpoint id, forkedArtifactId, and 64-hex SHA-256.'
    );
  }
  const branch: ThreadBranchNode = {
    artifactState: { ...artifactState },
    createdAtMs: nowMs,
    forkedFromMessageId,
    id,
    label,
    ownerId,
    parentBranchId,
    projectId,
    tenantId,
    threadId,
    turnCount: 0,
    updatedAtMs: nowMs,
  };

  return { branch, branches: [...branches, branch], ok: true };
}

/** Nests the branches of a thread, the oldest first on each level. */
export function buildThreadBranchTree(
  branches: readonly ThreadBranchNode[]
): readonly ThreadBranchTreeItem[] {
  const ids = new Set(branches.map(({ id }) => id));
  const parentOf = ({ parentBranchId }: ThreadBranchNode) =>
    parentBranchId && ids.has(parentBranchId) ? parentBranchId : null;
  const seen = new Set<string>();
  const levelOf = (
    parent: string | null,
    depth: number
  ): readonly ThreadBranchTreeItem[] => {
    if (depth >= MAX_DEPTH) return [];

    return branches
      .filter((branch) => parentOf(branch) === parent)
      .sort((a, b) => a.createdAtMs - b.createdAtMs || compareText(a.id, b.id))
      .flatMap((branch) => {
        if (seen.has(branch.id)) return [];
        seen.add(branch.id);

        return [{ branch, children: levelOf(branch.id, depth + 1), depth }];
      });
  };

  return levelOf(null, 0);
}
