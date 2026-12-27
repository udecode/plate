import { isPrototypeKey } from '../values';
import { ENTITY_ID_RE, clampInt, isValidActorId } from './fields';
import {
  MAX_VOTERS_PER_OPTION,
  MAX_VOTING_OPTIONS,
  type VotingMode,
  type VotingTableData,
  type VotingTableOption,
  countActorVotes,
} from './voting-validate';

export {
  MAX_VOTERS_PER_OPTION,
  MAX_VOTING_OPTIONS,
  type VotingMode,
  type VotingOptionSummary,
  type VotingTableData,
  type VotingTableOption,
  type VotingTableSummary,
  type VotingTransitionFailureReason,
  type VotingTransitionOptions,
  type VotingTransitionValidationResult,
  isVotingTableData,
  summarizeVotingTable,
  validateVotingTableTransition,
} from './voting-validate';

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

const omitActorVote = (
  votes: Readonly<Record<string, number>>,
  actorId: string
): Record<string, number> => {
  const next: Record<string, number> = {};
  for (const [k, v] of Object.entries(votes)) {
    if (k !== actorId) next[k] = v;
  }
  return next;
};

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
      const targetOption =
        targetIndex === -1 ? undefined : data.options[targetIndex];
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
        const nextVotes = omitActorVote(targetOption.votes, mutation.actorId);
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
            return {
              ...opt,
              votes: omitActorVote(opt.votes, mutation.actorId),
            };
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
