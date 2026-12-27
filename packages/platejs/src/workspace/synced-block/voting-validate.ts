import { isPrototypeKey, isRecord } from '../values';
import { ENTITY_ID_RE, createNullRecord, isValidActorId } from './fields';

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

export const countActorVotes = (
  data: VotingTableData,
  actorId: string
): number => {
  let count = 0;
  for (const option of data.options) {
    if (option.votes[actorId] === 1) count += 1;
  }
  return count;
};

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
