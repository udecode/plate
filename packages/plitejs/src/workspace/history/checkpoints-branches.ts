import { ContextValidationError } from '../../context';
import type {
  StorageAdapter,
  StorageKey,
} from '../../sync/wire/storage-adapter';
import { validateNonEmptyId } from './checkpoints-shared';
import type {
  CheckpointBranch,
  CheckpointBranchStore,
  CheckpointBranchTreeNode,
  NamedCheckpoint,
} from './checkpoints-types';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

const branchKeyFor = (namespace: string, id: string): StorageKey => [
  namespace,
  'branch',
  id,
];

const persistBranchRecord = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  branch: CheckpointBranch
): Promise<void> => {
  if (!storage) return;
  const bytes = utf8Encoder.encode(JSON.stringify(branch));

  await storage.save(branchKeyFor(namespace, branch.id), bytes);
};

const removeBranchRecord = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  id: string
): Promise<void> => {
  if (!storage) return;
  await storage.remove(branchKeyFor(namespace, id));
};

const isValidCheckpointBranch = (value: unknown): value is CheckpointBranch => {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;

  if (
    typeof rec.id !== 'string' ||
    rec.id.trim().length === 0 ||
    typeof rec.name !== 'string' ||
    rec.name.trim().length === 0 ||
    typeof rec.createdAt !== 'number' ||
    !Number.isFinite(rec.createdAt) ||
    typeof rec.updatedAt !== 'number' ||
    !Number.isFinite(rec.updatedAt)
  ) {
    return false;
  }
  if (
    rec.parentBranchId !== null &&
    (typeof rec.parentBranchId !== 'string' ||
      rec.parentBranchId.trim().length === 0)
  ) {
    return false;
  }
  if (
    rec.baseCheckpointId !== undefined &&
    (typeof rec.baseCheckpointId !== 'string' ||
      rec.baseCheckpointId.trim().length === 0)
  ) {
    return false;
  }

  return true;
};

const loadBranchRecords = async (
  storage: StorageAdapter | undefined,
  namespace: string
): Promise<readonly CheckpointBranch[]> => {
  if (!storage) return [];
  const chunks = await storage.loadRange([namespace, 'branch']);
  const loaded: CheckpointBranch[] = [];

  for (const chunk of chunks) {
    if (!chunk.data) continue;
    try {
      const parsed: unknown = JSON.parse(utf8Decoder.decode(chunk.data));

      if (isValidCheckpointBranch(parsed)) {
        loaded.push(
          Object.freeze({
            ...(parsed.baseCheckpointId !== undefined
              ? { baseCheckpointId: parsed.baseCheckpointId }
              : {}),
            createdAt: parsed.createdAt,
            id: parsed.id,
            ...(parsed.metadata
              ? { metadata: Object.freeze({ ...parsed.metadata }) }
              : {}),
            name: parsed.name,
            parentBranchId: parsed.parentBranchId,
            updatedAt: parsed.updatedAt,
          })
        );
      }
    } catch {
      // Ignore corrupt storage entries fail-closed.
    }
  }

  loaded.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

  return loaded;
};

const assertAcyclicBranches = (
  branches: ReadonlyMap<string, CheckpointBranch>
): void => {
  const state = new Map<string, 'visiting' | 'visited'>();

  for (const id of branches.keys()) {
    if (state.get(id) === 'visited') continue;
    const stack: string[] = [];
    let current: string | null = id;

    while (current !== null) {
      const mark = state.get(current);

      if (mark === 'visiting') {
        throw new ContextValidationError(
          `Branch lineage contains a cycle involving "${current}".`
        );
      }
      if (mark === 'visited') break;
      const branch = branches.get(current);

      if (!branch) break;
      state.set(current, 'visiting');
      stack.push(current);
      current = branch.parentBranchId;
    }

    for (const nodeId of stack) {
      state.set(nodeId, 'visited');
    }
  }
};

const compareBranchesDeterministic = (
  a: CheckpointBranch,
  b: CheckpointBranch
): number => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

type InternalBranchController = Readonly<{
  branchesMap: Map<string, CheckpointBranch>;
  loadIntoMemory: () => Promise<void>;
  referencedCheckpointIds: () => ReadonlySet<string>;
  store: CheckpointBranchStore;
}>;

/**
 * Shared persisted branch-lineage controller used by both `DocumentCheckpoints`
 * and `WorkspaceCheckpoints`. Derives `headCheckpointId` and `rootBranchId` on
 * read so persisted records have a single atomic key per branch with zero split-brain.
 */
export const createCheckpointBranchController = (params: {
  initialBranches?: readonly CheckpointBranch[];
  namespace: string;
  notify: () => void;
  order: readonly string[];
  records: ReadonlyMap<string, NamedCheckpoint>;
  storage: StorageAdapter | undefined;
}): InternalBranchController => {
  const { namespace, notify, order, records, storage } = params;
  const branchesMap = new Map<string, CheckpointBranch>();
  let branchSeq = 0;

  const normalizeBranch = (raw: CheckpointBranch): CheckpointBranch => {
    if (!isValidCheckpointBranch(raw)) {
      throw new ContextValidationError('Invalid CheckpointBranch record.');
    }

    return Object.freeze({
      ...(raw.baseCheckpointId !== undefined
        ? { baseCheckpointId: raw.baseCheckpointId }
        : {}),
      createdAt: raw.createdAt,
      id: raw.id,
      ...(raw.metadata ? { metadata: Object.freeze({ ...raw.metadata }) } : {}),
      name: raw.name,
      parentBranchId: raw.parentBranchId,
      updatedAt: raw.updatedAt,
    });
  };

  if (params.initialBranches) {
    const staged = new Map<string, CheckpointBranch>();

    for (const raw of params.initialBranches) {
      const branch = normalizeBranch(raw);

      staged.set(branch.id, branch);
    }
    assertAcyclicBranches(staged);
    for (const [id, branch] of staged) {
      branchesMap.set(id, branch);
    }
  }

  const head = (branchId: string): NamedCheckpoint | undefined => {
    const branch = branchesMap.get(branchId);

    if (!branch) return undefined;
    for (let i = order.length - 1; i >= 0; i -= 1) {
      const id = order[i];
      const rec = id !== undefined ? records.get(id) : undefined;

      if (rec?.branchId === branchId) return rec;
    }

    if (branch.baseCheckpointId !== undefined) {
      return records.get(branch.baseCheckpointId);
    }

    return undefined;
  };

  const lineage = (branchId: string): readonly CheckpointBranch[] => {
    const start = branchesMap.get(branchId);

    if (!start) return Object.freeze([]);
    const chain: CheckpointBranch[] = [];
    const visited = new Set<string>();
    let current: CheckpointBranch | undefined = start;

    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      chain.push(current);
      current =
        current.parentBranchId !== null
          ? branchesMap.get(current.parentBranchId)
          : undefined;
    }

    chain.reverse();

    return Object.freeze(chain);
  };

  const list = (): readonly CheckpointBranch[] =>
    Object.freeze([...branchesMap.values()].sort(compareBranchesDeterministic));

  const tree = (): readonly CheckpointBranchTreeNode[] => {
    const sorted = [...branchesMap.values()].sort(compareBranchesDeterministic);
    const childrenByParent = new Map<string, CheckpointBranch[]>();
    const roots: CheckpointBranch[] = [];

    for (const branch of sorted) {
      if (
        branch.parentBranchId === null ||
        !branchesMap.has(branch.parentBranchId)
      ) {
        roots.push(branch);
      } else {
        const listForParent = childrenByParent.get(branch.parentBranchId);

        if (listForParent) {
          listForParent.push(branch);
        } else {
          childrenByParent.set(branch.parentBranchId, [branch]);
        }
      }
    }

    const visited = new Set<string>();

    const buildNode = (
      branch: CheckpointBranch,
      depth: number,
      rootBranchId: string
    ): CheckpointBranchTreeNode => {
      visited.add(branch.id);
      const rawChildren = childrenByParent.get(branch.id) ?? [];
      const childNodes: CheckpointBranchTreeNode[] = [];

      for (const child of rawChildren) {
        if (visited.has(child.id)) continue;
        childNodes.push(buildNode(child, depth + 1, rootBranchId));
      }

      const headCp = head(branch.id);

      return Object.freeze({
        branch,
        children: Object.freeze(childNodes),
        depth,
        ...(headCp ? { headCheckpointId: headCp.id } : {}),
        rootBranchId,
      });
    };

    const forest: CheckpointBranchTreeNode[] = [];

    for (const root of roots) {
      if (visited.has(root.id)) continue;
      forest.push(buildNode(root, 0, root.id));
    }

    for (const branch of sorted) {
      if (visited.has(branch.id)) continue;
      forest.push(buildNode(branch, 0, branch.id));
    }

    return Object.freeze(forest);
  };

  const referencedCheckpointIds = (): ReadonlySet<string> => {
    const refs = new Set<string>();

    for (const branch of branchesMap.values()) {
      if (branch.baseCheckpointId !== undefined) {
        refs.add(branch.baseCheckpointId);
      }
      const headCp = head(branch.id);

      if (headCp) refs.add(headCp.id);
    }

    return refs;
  };

  const create: CheckpointBranchStore['create'] = async (input) => {
    if (typeof input.name !== 'string' || input.name.trim().length === 0) {
      throw new ContextValidationError('Branch name must be non-empty.');
    }

    branchSeq += 1;
    const id =
      input.id !== undefined
        ? validateNonEmptyId(input.id, 'Branch id')
        : `branch-${Date.now()}-${branchSeq}`;

    if (branchesMap.has(id)) {
      throw new ContextValidationError(`Branch "${id}" already exists.`);
    }

    let baseCheckpoint: NamedCheckpoint | undefined;

    if (input.baseCheckpointId !== undefined) {
      validateNonEmptyId(input.baseCheckpointId, 'baseCheckpointId');
      baseCheckpoint = records.get(input.baseCheckpointId);
      if (!baseCheckpoint) {
        throw new ContextValidationError(
          `Base checkpoint "${input.baseCheckpointId}" was not found.`
        );
      }
    }

    let resolvedParentId: string | null;

    if (input.parentBranchId === null) {
      resolvedParentId = null;
    } else if (input.parentBranchId !== undefined) {
      validateNonEmptyId(input.parentBranchId, 'parentBranchId');
      if (input.parentBranchId === id) {
        throw new ContextValidationError('Branch cannot be its own parent.');
      }
      if (!branchesMap.has(input.parentBranchId)) {
        throw new ContextValidationError(
          `Parent branch "${input.parentBranchId}" was not found.`
        );
      }
      resolvedParentId = input.parentBranchId;
    } else if (
      baseCheckpoint?.branchId !== undefined &&
      branchesMap.has(baseCheckpoint.branchId)
    ) {
      resolvedParentId = baseCheckpoint.branchId;
    } else {
      resolvedParentId = null;
    }

    const createdAt = input.createdAt ?? Date.now();
    const record: CheckpointBranch = Object.freeze({
      ...(input.baseCheckpointId !== undefined
        ? { baseCheckpointId: input.baseCheckpointId }
        : {}),
      createdAt,
      id,
      ...(input.metadata
        ? { metadata: Object.freeze({ ...input.metadata }) }
        : {}),
      name: input.name,
      parentBranchId: resolvedParentId,
      updatedAt: createdAt,
    });

    branchesMap.set(id, record);
    await persistBranchRecord(storage, namespace, record);
    notify();

    return record;
  };

  const update: CheckpointBranchStore['update'] = async (id, patch) => {
    const existing = branchesMap.get(id);

    if (!existing) return undefined;

    if (
      patch.name !== undefined &&
      (typeof patch.name !== 'string' || patch.name.trim().length === 0)
    ) {
      throw new ContextValidationError('Branch name must be non-empty.');
    }

    const nextName = patch.name ?? existing.name;
    const nextMetadata =
      patch.metadata === null
        ? undefined
        : patch.metadata !== undefined
          ? Object.freeze({ ...patch.metadata })
          : existing.metadata;

    const updated: CheckpointBranch = Object.freeze({
      ...(existing.baseCheckpointId !== undefined
        ? { baseCheckpointId: existing.baseCheckpointId }
        : {}),
      createdAt: existing.createdAt,
      id: existing.id,
      ...(nextMetadata !== undefined ? { metadata: nextMetadata } : {}),
      name: nextName,
      parentBranchId: existing.parentBranchId,
      updatedAt: patch.updatedAt ?? Date.now(),
    });

    branchesMap.set(id, updated);
    await persistBranchRecord(storage, namespace, updated);
    notify();

    return updated;
  };

  const remove: CheckpointBranchStore['delete'] = async (id) => {
    const existing = branchesMap.get(id);

    if (!existing) return false;

    const now = Date.now();
    const reparented: CheckpointBranch[] = [];

    for (const candidate of branchesMap.values()) {
      if (candidate.parentBranchId === id) {
        reparented.push(
          Object.freeze({
            ...(candidate.baseCheckpointId !== undefined
              ? { baseCheckpointId: candidate.baseCheckpointId }
              : {}),
            createdAt: candidate.createdAt,
            id: candidate.id,
            ...(candidate.metadata !== undefined
              ? { metadata: candidate.metadata }
              : {}),
            name: candidate.name,
            parentBranchId: existing.parentBranchId,
            updatedAt: now,
          })
        );
      }
    }

    // Persist reparented children before removing the parent so crashes never orphan children.
    for (const child of reparented) {
      await persistBranchRecord(storage, namespace, child);
      branchesMap.set(child.id, child);
    }

    branchesMap.delete(id);
    await removeBranchRecord(storage, namespace, id);
    notify();

    return true;
  };

  const importBranches: CheckpointBranchStore['import'] = async (incoming) => {
    const staged = new Map(branchesMap);
    const normalized: CheckpointBranch[] = [];

    for (const raw of incoming) {
      const branch = normalizeBranch(raw);

      staged.set(branch.id, branch);
      normalized.push(branch);
    }
    assertAcyclicBranches(staged);

    for (const branch of normalized) {
      branchesMap.set(branch.id, branch);
      await persistBranchRecord(storage, namespace, branch);
    }
    notify();
  };

  const loadIntoMemory = async (): Promise<void> => {
    const loaded = await loadBranchRecords(storage, namespace);
    const staged = new Map(branchesMap);

    for (const branch of loaded) {
      staged.set(branch.id, branch);
    }

    try {
      assertAcyclicBranches(staged);
      for (const branch of loaded) {
        branchesMap.set(branch.id, branch);
      }
    } catch {
      for (const branch of loaded) {
        const probe = new Map(branchesMap);

        probe.set(branch.id, branch);
        try {
          assertAcyclicBranches(probe);
          branchesMap.set(branch.id, branch);
        } catch {
          // Drop corrupt cyclic branch fail-closed.
        }
      }
    }
  };

  const store: CheckpointBranchStore = Object.freeze({
    create,
    delete: remove,
    export: list,
    get: (id) => branchesMap.get(id),
    head,
    import: importBranches,
    lineage,
    list,
    tree,
    update,
  });

  return Object.freeze({
    branchesMap,
    loadIntoMemory,
    referencedCheckpointIds,
    store,
  });
};
