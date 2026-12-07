import {
  DEFAULT_MAX_SYNCED_COMPONENTS,
  DEFAULT_MAX_SYNCED_DEPTH,
  ENTITY_ID_RE,
  HARD_MAX_SYNCED_DEPTH,
  MAX_TRACKER_ITEMS,
  MAX_VOTERS_PER_OPTION,
  MAX_VOTING_OPTIONS,
  PROTOTYPE_KEYS,
  type StatusTrackerData,
  type StatusTrackerItem,
  type SyncedGraphValidationOptions,
  type SyncedGraphValidationResult,
  type VoteMutation,
  type VoteMutationResult,
  type VotingMode,
  type VotingOptionSummary,
  type VotingTableData,
  type VotingTableOption,
  type VotingTableSummary,
  type VotingTransitionOptions,
  type VotingTransitionValidationResult,
  clampInt,
  createNullRecord,
  isPlainObject,
  isValidActorId,
  isValidStatus,
  isValidSyncedId,
} from './synced-block-01';

/** Evaluates validate synced graph in the workspace synced block graph, projection, and voting engine. */
export function validateSyncedGraph(
  edges: Readonly<Record<string, readonly string[]>>,
  options?: SyncedGraphValidationOptions
): SyncedGraphValidationResult {
  const maxDepth = clampInt(
    options?.maxDepth ?? DEFAULT_MAX_SYNCED_DEPTH,
    0,
    HARD_MAX_SYNCED_DEPTH
  );
  const maxComponents = clampInt(
    options?.maxComponents ?? DEFAULT_MAX_SYNCED_COMPONENTS,
    1,
    4096
  );

  const normalized = createNullRecord<readonly string[]>();
  const allNodes = new Set<string>();

  for (const [rawFrom, rawTargets] of Object.entries(edges)) {
    if (!isValidSyncedId(rawFrom)) {
      return { invalidId: rawFrom, ok: false, reason: 'invalid-id' };
    }
    allNodes.add(rawFrom);
    if (!Array.isArray(rawTargets)) {
      return { invalidId: rawFrom, ok: false, reason: 'invalid-id' };
    }
    const deduped: string[] = [];
    const seenTargets = new Set<string>();
    for (const rawTo of rawTargets) {
      if (typeof rawTo !== 'string' || !isValidSyncedId(rawTo)) {
        return {
          invalidId: String(rawTo),
          ok: false,
          reason: 'invalid-id',
        };
      }
      allNodes.add(rawTo);
      if (!seenTargets.has(rawTo)) {
        seenTargets.add(rawTo);
        deduped.push(rawTo);
      }
    }
    normalized[rawFrom] = deduped;
  }

  if (allNodes.size > maxComponents) {
    return {
      maxComponents,
      ok: false,
      reason: 'max-components-exceeded',
    };
  }

  const state = createNullRecord<'done' | 'visiting'>();
  const memoDepth = createNullRecord<number>();
  const memoPath = createNullRecord<readonly string[]>();
  const activeStack: string[] = [];
  let maxObservedDepth = 0;

  const dfs = (
    node: string
  ):
    | { depth: number; ok: true; path: readonly string[] }
    | {
        cyclePath?: readonly string[];
        depth?: number;
        ok: false;
        path?: readonly string[];
        reason: 'cycle' | 'max-depth-exceeded';
      } => {
    const current = state[node];
    if (current === 'visiting') {
      const cycleStart = activeStack.indexOf(node);
      const cyclePath = [...activeStack.slice(Math.max(0, cycleStart)), node];
      return { cyclePath, ok: false, reason: 'cycle' };
    }
    if (current === 'done') {
      return {
        depth: memoDepth[node] ?? 0,
        ok: true,
        path: memoPath[node] ?? [node],
      };
    }

    state[node] = 'visiting';
    activeStack.push(node);

    let deepest = 0;
    let deepestPath: readonly string[] = [node];
    const children = normalized[node] ?? [];

    for (const child of children) {
      const res = dfs(child);
      if (!res.ok) return res;
      const candidateDepth = res.depth + 1;
      if (candidateDepth > deepest) {
        deepest = candidateDepth;
        deepestPath = [node, ...res.path];
      }
      if (candidateDepth > maxDepth) {
        return {
          depth: candidateDepth,
          ok: false,
          path: [node, ...res.path],
          reason: 'max-depth-exceeded',
        };
      }
    }

    activeStack.pop();
    state[node] = 'done';
    memoDepth[node] = deepest;
    memoPath[node] = deepestPath;
    if (deepest > maxObservedDepth) {
      maxObservedDepth = deepest;
    }
    return { depth: deepest, ok: true, path: deepestPath };
  };

  for (const node of allNodes) {
    const res = dfs(node);
    if (!res.ok) {
      return res.reason === 'cycle'
        ? { cyclePath: res.cyclePath, ok: false, reason: 'cycle' }
        : {
            depth: res.depth,
            maxDepth,
            ok: false,
            path: res.path,
            reason: 'max-depth-exceeded',
          };
    }
  }

  return {
    componentCount: allNodes.size,
    maxObservedDepth,
    ok: true,
  };
}

/** Evaluates is voting table data in the workspace synced block graph, projection, and voting engine. */
export function isVotingTableData(value: unknown): value is VotingTableData {
  if (!isPlainObject(value)) return false;
  if (typeof value.title !== 'string' || value.title.length > 200) return false;
  if (value.voteMode !== 'single' && value.voteMode !== 'multi') return false;
  if (typeof value.closed !== 'boolean') return false;
  if (
    typeof value.quorum !== 'number' ||
    !Number.isInteger(value.quorum) ||
    value.quorum < 1 ||
    value.quorum > 10_000
  ) {
    return false;
  }
  if (
    typeof value.maxVotesPerActor !== 'number' ||
    !Number.isInteger(value.maxVotesPerActor) ||
    value.maxVotesPerActor < 1 ||
    value.maxVotesPerActor > MAX_VOTING_OPTIONS
  ) {
    return false;
  }
  if (value.voteMode === 'single' && value.maxVotesPerActor !== 1) return false;
  if (
    !Array.isArray(value.options) ||
    value.options.length > MAX_VOTING_OPTIONS
  ) {
    return false;
  }

  const optionIds = new Set<string>();
  const actorTotals = createNullRecord<number>();

  for (const opt of value.options) {
    if (!isPlainObject(opt)) return false;
    if (typeof opt.id !== 'string' || !ENTITY_ID_RE.test(opt.id)) return false;
    if (PROTOTYPE_KEYS.has(opt.id) || optionIds.has(opt.id)) return false;
    optionIds.add(opt.id);

    if (
      typeof opt.label !== 'string' ||
      opt.label.trim().length === 0 ||
      opt.label.length > 240
    ) {
      return false;
    }
    if (
      opt.pros !== undefined &&
      (typeof opt.pros !== 'string' || opt.pros.length > 500)
    ) {
      return false;
    }
    if (
      opt.cons !== undefined &&
      (typeof opt.cons !== 'string' || opt.cons.length > 500)
    ) {
      return false;
    }
    if (
      opt.owner !== undefined &&
      (typeof opt.owner !== 'string' || opt.owner.length > 120)
    ) {
      return false;
    }
    if (!isPlainObject(opt.votes)) return false;

    const entries = Object.entries(opt.votes);
    if (entries.length > MAX_VOTERS_PER_OPTION) return false;

    for (const [actorId, count] of entries) {
      if (!isValidActorId(actorId)) return false;
      if (count !== 1) return false;
      const nextTotal = (actorTotals[actorId] ?? 0) + 1;
      if (nextTotal > value.maxVotesPerActor) return false;
      actorTotals[actorId] = nextTotal;
    }
  }

  return true;
}

/** Evaluates create voting table data in the workspace synced block graph, projection, and voting engine. */
export function createVotingTableData(input?: {
  closed?: boolean;
  maxVotesPerActor?: number;
  options?: ReadonlyArray<{
    cons?: string;
    id: string;
    label: string;
    owner?: string;
    pros?: string;
    votes?: Readonly<Record<string, number>>;
  }>;
  quorum?: number;
  title?: string;
  voteMode?: VotingMode;
}): VotingTableData {
  const voteMode: VotingMode = input?.voteMode ?? 'single';
  const maxVotesPerActor =
    voteMode === 'single'
      ? 1
      : clampInt(input?.maxVotesPerActor ?? 2, 1, MAX_VOTING_OPTIONS);
  const quorum = clampInt(input?.quorum ?? 3, 1, 10_000);
  const options: VotingTableOption[] = (input?.options ?? []).map((opt) => {
    const votes: Record<string, number> = {};
    if (opt.votes) {
      for (const [actorId, count] of Object.entries(opt.votes)) {
        if (isValidActorId(actorId) && count === 1) {
          votes[actorId] = 1;
        }
      }
    }
    return {
      ...(opt.cons !== undefined ? { cons: opt.cons } : {}),
      id: opt.id,
      label: opt.label,
      ...(opt.owner !== undefined ? { owner: opt.owner } : {}),
      ...(opt.pros !== undefined ? { pros: opt.pros } : {}),
      votes,
    };
  });

  return {
    closed: input?.closed ?? false,
    maxVotesPerActor,
    options,
    quorum,
    title: input?.title ?? 'Decision Vote',
    voteMode,
  };
}

const countActorVotes = (data: VotingTableData, actorId: string): number => {
  let count = 0;
  for (const option of data.options) {
    if (option.votes[actorId] === 1) count += 1;
  }
  return count;
};

/** Evaluates apply vote mutation in the workspace synced block graph, projection, and voting engine. */
export function applyVoteMutation(
  data: VotingTableData,
  mutation: VoteMutation
): VoteMutationResult {
  if (!isValidActorId(mutation.actorId)) {
    return { ok: false, reason: 'invalid-actor' };
  }

  switch (mutation.type) {
    case 'set_title': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (mutation.canManageQuorum !== true) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
      if (typeof mutation.title !== 'string') {
        return { ok: false, reason: 'invalid-title' };
      }
      const title = mutation.title.trim();
      if (title.length === 0 || title.length > 200) {
        return { ok: false, reason: 'invalid-title' };
      }
      return { data: { ...data, title }, ok: true };
    }

    case 'set_closed': {
      if (mutation.canManageQuorum !== true) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
      if (typeof mutation.closed !== 'boolean') {
        return { ok: false, reason: 'invalid-option' };
      }
      return { data: { ...data, closed: mutation.closed }, ok: true };
    }

    case 'set_quorum': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (mutation.canManageQuorum !== true) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
      if (
        !Number.isInteger(mutation.quorum) ||
        mutation.quorum < 1 ||
        mutation.quorum > 10_000
      ) {
        return { ok: false, reason: 'invalid-quorum' };
      }
      return { data: { ...data, quorum: mutation.quorum }, ok: true };
    }

    case 'add_option': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (data.options.length >= MAX_VOTING_OPTIONS) {
        return { ok: false, reason: 'max-options-exceeded' };
      }
      if (
        typeof mutation.id !== 'string' ||
        typeof mutation.label !== 'string' ||
        (mutation.cons !== undefined && typeof mutation.cons !== 'string') ||
        (mutation.owner !== undefined && typeof mutation.owner !== 'string') ||
        (mutation.pros !== undefined && typeof mutation.pros !== 'string')
      ) {
        return { ok: false, reason: 'invalid-option' };
      }
      const label = mutation.label.trim();
      if (
        !ENTITY_ID_RE.test(mutation.id) ||
        PROTOTYPE_KEYS.has(mutation.id) ||
        label.length === 0 ||
        label.length > 240
      ) {
        return { ok: false, reason: 'invalid-option' };
      }
      if (data.options.some((opt) => opt.id === mutation.id)) {
        return { ok: false, reason: 'duplicate-option-id' };
      }
      const nextOption: VotingTableOption = {
        ...(mutation.cons !== undefined
          ? { cons: mutation.cons.slice(0, 500) }
          : {}),
        id: mutation.id,
        label,
        ...(mutation.owner !== undefined
          ? { owner: mutation.owner.slice(0, 120) }
          : {}),
        ...(mutation.pros !== undefined
          ? { pros: mutation.pros.slice(0, 500) }
          : {}),
        votes: {},
      };
      return {
        data: { ...data, options: [...data.options, nextOption] },
        ok: true,
      };
    }

    case 'remove_option': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (mutation.canManageQuorum !== true) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
      if (
        typeof mutation.optionId !== 'string' ||
        !data.options.some((opt) => opt.id === mutation.optionId)
      ) {
        return { ok: false, reason: 'unknown-option' };
      }
      return {
        data: {
          ...data,
          options: data.options.filter((opt) => opt.id !== mutation.optionId),
        },
        ok: true,
      };
    }

    case 'toggle_vote':
    case 'set_vote': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (
        typeof mutation.optionId !== 'string' ||
        (mutation.type === 'set_vote' && typeof mutation.voted !== 'boolean')
      ) {
        return { ok: false, reason: 'invalid-option' };
      }

      const targetIndex = data.options.findIndex(
        (opt) => opt.id === mutation.optionId
      );
      if (targetIndex === -1) {
        return { ok: false, reason: 'unknown-option' };
      }

      const targetOption = data.options[targetIndex];
      if (!targetOption) {
        return { ok: false, reason: 'unknown-option' };
      }
      const hasVoted = targetOption.votes[mutation.actorId] === 1;
      const desired =
        mutation.type === 'toggle_vote' ? !hasVoted : mutation.voted;

      if (desired === hasVoted) {
        return { data, ok: true };
      }

      if (!desired) {
        const nextVotes: Record<string, number> = {};
        for (const [k, v] of Object.entries(targetOption.votes)) {
          if (k !== mutation.actorId) nextVotes[k] = v;
        }
        const nextOptions = data.options.map((opt, idx) =>
          idx === targetIndex ? { ...opt, votes: nextVotes } : opt
        );
        return { data: { ...data, options: nextOptions }, ok: true };
      }

      if (Object.keys(targetOption.votes).length >= MAX_VOTERS_PER_OPTION) {
        return { ok: false, reason: 'max-voters-exceeded' };
      }

      const currentTotal = countActorVotes(data, mutation.actorId);
      if (data.voteMode === 'single') {
        if (mutation.type === 'set_vote' && currentTotal >= 1) {
          return { ok: false, reason: 'vote-limit-exceeded' };
        }
        // In single-vote toggle mode, switching moves the actor's one vote cleanly.
        const nextOptions = data.options.map((opt, idx) => {
          if (idx === targetIndex) {
            return {
              ...opt,
              votes: { ...opt.votes, [mutation.actorId]: 1 },
            };
          }
          if (opt.votes[mutation.actorId] === 1) {
            const stripped: Record<string, number> = {};
            for (const [k, v] of Object.entries(opt.votes)) {
              if (k !== mutation.actorId) stripped[k] = v;
            }
            return { ...opt, votes: stripped };
          }
          return opt;
        });
        return { data: { ...data, options: nextOptions }, ok: true };
      }

      if (currentTotal + 1 > data.maxVotesPerActor) {
        return { ok: false, reason: 'vote-limit-exceeded' };
      }

      const nextOptions = data.options.map((opt, idx) =>
        idx === targetIndex
          ? { ...opt, votes: { ...opt.votes, [mutation.actorId]: 1 } }
          : opt
      );
      return { data: { ...data, options: nextOptions }, ok: true };
    }

    default: {
      return { ok: false, reason: 'invalid-option' };
    }
  }
}

/** Evaluates summarize voting table in the workspace synced block graph, projection, and voting engine. */
export function summarizeVotingTable(
  data: VotingTableData
): VotingTableSummary {
  const uniqueSet = new Set<string>();
  let totalVotes = 0;
  let maxCount = 0;

  const options: VotingOptionSummary[] = data.options.map((opt) => {
    const voters = Object.keys(opt.votes)
      .filter((actorId) => opt.votes[actorId] === 1)
      .sort();
    for (const voter of voters) uniqueSet.add(voter);
    totalVotes += voters.length;
    if (voters.length > maxCount) maxCount = voters.length;
    return {
      count: voters.length,
      id: opt.id,
      label: opt.label,
      voters,
    };
  });

  const uniqueVoters = [...uniqueSet].sort();
  const leadingOptionIds =
    maxCount > 0
      ? options.filter((opt) => opt.count === maxCount).map((opt) => opt.id)
      : [];

  return {
    closed: data.closed,
    leadingOptionIds,
    maxVotesPerActor: data.maxVotesPerActor,
    options,
    quorum: data.quorum,
    quorumReached: uniqueVoters.length >= data.quorum,
    totalVotes,
    uniqueVoters,
    voteMode: data.voteMode,
  };
}

/** Evaluates validate voting table transition in the workspace synced block graph, projection, and voting engine. */
export function validateVotingTableTransition(
  before: VotingTableData | null,
  after: VotingTableData,
  actor: string,
  options?: VotingTransitionOptions
): VotingTransitionValidationResult {
  if (!isValidActorId(actor)) {
    return { ok: false, reason: 'invalid-actor' };
  }
  if (!isVotingTableData(after)) {
    return { ok: false, reason: 'invalid-after-state' };
  }

  const canManageQuorum = options?.canManageQuorum ?? false;

  if (before === null) {
    if (after.closed && !canManageQuorum) {
      return { ok: false, reason: 'quorum-management-denied' };
    }
    for (const opt of after.options) {
      for (const voter of Object.keys(opt.votes)) {
        if (voter !== actor) {
          return { ok: false, reason: 'other-actor-vote-modified' };
        }
      }
    }
    if (countActorVotes(after, actor) > after.maxVotesPerActor) {
      return { ok: false, reason: 'vote-limit-exceeded' };
    }
    return { ok: true };
  }

  const nonCloseMetaChanged =
    before.title !== after.title ||
    before.quorum !== after.quorum ||
    before.voteMode !== after.voteMode ||
    before.maxVotesPerActor !== after.maxVotesPerActor;
  const metaChanged = nonCloseMetaChanged || before.closed !== after.closed;

  if (metaChanged && !canManageQuorum) {
    return { ok: false, reason: 'quorum-management-denied' };
  }

  const beforeMap = new Map<string, VotingTableOption>();
  for (const opt of before.options) beforeMap.set(opt.id, opt);

  const afterMap = new Map<string, VotingTableOption>();
  for (const opt of after.options) afterMap.set(opt.id, opt);

  let votesChanged = false;
  let optionsMutated = false;
  for (const [id] of beforeMap) {
    if (!afterMap.has(id)) {
      optionsMutated = true;
      if (!canManageQuorum) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
    }
  }

  for (const [id, afterOpt] of afterMap) {
    const beforeOpt = beforeMap.get(id);
    if (!beforeOpt) {
      optionsMutated = true;
    } else if (
      beforeOpt.label !== afterOpt.label ||
      beforeOpt.pros !== afterOpt.pros ||
      beforeOpt.cons !== afterOpt.cons ||
      beforeOpt.owner !== afterOpt.owner
    ) {
      optionsMutated = true;
      if (!canManageQuorum) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
    }
    const beforeVotes = beforeOpt?.votes ?? {};
    const afterVotes = afterOpt.votes;
    const allVoters = new Set([
      ...Object.keys(beforeVotes),
      ...Object.keys(afterVotes),
    ]);
    for (const voter of allVoters) {
      const prev = beforeVotes[voter] ?? 0;
      const next = afterVotes[voter] ?? 0;
      if (prev !== next) {
        votesChanged = true;
        if (voter !== actor) {
          return { ok: false, reason: 'other-actor-vote-modified' };
        }
      }
    }
  }

  // While a voting table is closed, reject votes, option changes, and title/config
  // edits for everyone (including quorum managers) until it is reopened first.
  if (
    before.closed &&
    after.closed &&
    (votesChanged || optionsMutated || nonCloseMetaChanged)
  ) {
    return { ok: false, reason: 'voting-closed' };
  }

  if (countActorVotes(after, actor) > after.maxVotesPerActor) {
    return { ok: false, reason: 'vote-limit-exceeded' };
  }

  return { ok: true };
}

/** Evaluates is status tracker data in the workspace synced block graph, projection, and voting engine. */
export function isStatusTrackerData(
  value: unknown
): value is StatusTrackerData {
  if (!isPlainObject(value)) return false;
  if (typeof value.title !== 'string' || value.title.length > 200) return false;
  if (!Array.isArray(value.items) || value.items.length > MAX_TRACKER_ITEMS) {
    return false;
  }
  const seen = new Set<string>();
  for (const item of value.items) {
    if (!isPlainObject(item)) return false;
    if (
      typeof item.id !== 'string' ||
      !ENTITY_ID_RE.test(item.id) ||
      PROTOTYPE_KEYS.has(item.id) ||
      seen.has(item.id)
    ) {
      return false;
    }
    seen.add(item.id);
    if (
      typeof item.title !== 'string' ||
      item.title.trim().length === 0 ||
      item.title.length > 240
    ) {
      return false;
    }
    if (typeof item.owner !== 'string' || item.owner.length > 120) return false;
    if (!isValidStatus(item.status)) return false;
    if (
      item.dueDate !== undefined &&
      (typeof item.dueDate !== 'string' || item.dueDate.length > 64)
    ) {
      return false;
    }
    if (
      item.notes !== undefined &&
      (typeof item.notes !== 'string' || item.notes.length > 500)
    ) {
      return false;
    }
  }
  return true;
}

/** Evaluates create status tracker data in the workspace synced block graph, projection, and voting engine. */
export function createStatusTrackerData(input?: {
  items?: readonly StatusTrackerItem[];
  title?: string;
}): StatusTrackerData {
  return {
    items: (input?.items ?? []).map((item) => ({
      ...(item.dueDate !== undefined ? { dueDate: item.dueDate } : {}),
      id: item.id,
      ...(item.notes !== undefined ? { notes: item.notes } : {}),
      owner: item.owner,
      status: item.status,
      title: item.title,
    })),
    title: input?.title ?? 'Status Tracker',
  };
}
