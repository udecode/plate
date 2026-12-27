import { isRecord, isPrototypeKey } from '../values';
import {
  ENTITY_ID_RE,
  clampInt,
  createNullRecord,
  isValidActorId,
} from './fields';

/** Constant max voting options used by the workspace synced block graph, projection, and voting engine. */
export const MAX_VOTING_OPTIONS = 64;

/** Constant max voters per option used by the workspace synced block graph, projection, and voting engine. */
export const MAX_VOTERS_PER_OPTION = 512;

/** Allowed voting mode values ('multi' | 'single') in the workspace synced block graph, projection, and voting engine. */
export type VotingMode = 'multi' | 'single';

/** Structured voting table option contract in the workspace synced block graph, projection, and voting engine. */
export type VotingTableOption = Readonly<{
  cons?: string;
  id: string;
  label: string;
  owner?: string;
  pros?: string;
  votes: Readonly<Record<string, number>>;
}>;

/** Structured voting table data contract in the workspace synced block graph, projection, and voting engine. */
export type VotingTableData = Readonly<{
  closed: boolean;
  maxVotesPerActor: number;
  options: readonly VotingTableOption[];
  quorum: number;
  title: string;
  voteMode: VotingMode;
}>;

/** Union of 7 vote mutation shapes in the workspace synced block graph, projection, and voting engine. */
export type VoteMutation =
  | Readonly<{
      actorId: string;
      optionId: string;
      type: 'toggle_vote';
    }>
  | Readonly<{
      actorId: string;
      optionId: string;
      type: 'set_vote';
      voted: boolean;
    }>
  | Readonly<{
      actorId: string;
      cons?: string;
      id: string;
      label: string;
      owner?: string;
      pros?: string;
      type: 'add_option';
    }>
  | Readonly<{
      actorId: string;
      canManageQuorum?: boolean;
      optionId: string;
      type: 'remove_option';
    }>
  | Readonly<{
      actorId: string;
      canManageQuorum?: boolean;
      closed: boolean;
      type: 'set_closed';
    }>
  | Readonly<{
      actorId: string;
      canManageQuorum?: boolean;
      quorum: number;
      type: 'set_quorum';
    }>
  | Readonly<{
      actorId: string;
      canManageQuorum?: boolean;
      title: string;
      type: 'set_title';
    }>;

/** Allowed vote mutation failure reason values ('duplicate-option-id' | 'invalid-actor' | 'invalid-option' | 'invalid-quorum' | 'invalid-title' (11 variants)) in the workspace synced block graph, projection, and voting engine. */
export type VoteMutationFailureReason =
  | 'duplicate-option-id'
  | 'invalid-actor'
  | 'invalid-option'
  | 'invalid-quorum'
  | 'invalid-title'
  | 'max-options-exceeded'
  | 'max-voters-exceeded'
  | 'quorum-management-denied'
  | 'unknown-option'
  | 'vote-limit-exceeded'
  | 'voting-closed';

/** Union of 2 vote mutation result shapes in the workspace synced block graph, projection, and voting engine. */
export type VoteMutationResult =
  | Readonly<{ data: VotingTableData; ok: true }>
  | Readonly<{ ok: false; reason: VoteMutationFailureReason }>;

/** Structured voting option summary contract in the workspace synced block graph, projection, and voting engine. */
export type VotingOptionSummary = Readonly<{
  count: number;
  id: string;
  label: string;
  voters: readonly string[];
}>;

/** Structured voting table summary contract in the workspace synced block graph, projection, and voting engine. */
export type VotingTableSummary = Readonly<{
  closed: boolean;
  leadingOptionIds: readonly string[];
  maxVotesPerActor: number;
  options: readonly VotingOptionSummary[];
  quorum: number;
  quorumReached: boolean;
  totalVotes: number;
  uniqueVoters: readonly string[];
  voteMode: VotingMode;
}>;

/** Structured voting transition options contract in the workspace synced block graph, projection, and voting engine. */
export type VotingTransitionOptions = Readonly<{
  canManageQuorum?: boolean;
}>;

/** Allowed voting transition failure reason values ('invalid-actor' | 'invalid-after-state' | 'other-actor-vote-modified' | 'quorum-management-denied' | 'vote-limit-exceeded' (6 variants)) in the workspace synced block graph, projection, and voting engine. */
export type VotingTransitionFailureReason =
  | 'invalid-actor'
  | 'invalid-after-state'
  | 'other-actor-vote-modified'
  | 'quorum-management-denied'
  | 'vote-limit-exceeded'
  | 'voting-closed';

/** Union of 2 voting transition validation result shapes in the workspace synced block graph, projection, and voting engine. */
export type VotingTransitionValidationResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; reason: VotingTransitionFailureReason }>;

/** Evaluates is voting table data in the workspace synced block graph, projection, and voting engine. */
export function isVotingTableData(value: unknown): value is VotingTableData {
  if (!isRecord(value)) return false;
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
    if (!isRecord(opt)) return false;
    if (typeof opt.id !== 'string' || !ENTITY_ID_RE.test(opt.id)) return false;
    if (isPrototypeKey(opt.id) || optionIds.has(opt.id)) return false;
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
    if (!isRecord(opt.votes)) return false;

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
        isPrototypeKey(mutation.id) ||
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
