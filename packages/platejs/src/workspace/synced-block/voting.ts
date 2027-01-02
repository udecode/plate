import { isRecord, isReserved } from '../../internal/engine-kit';
import {
  clampInt,
  compact,
  isEntityId,
  isOptionalText,
  isText,
  isTitle,
  isValidActorId,
  trimTitle,
} from './fields';

/** Constant max voting options used by the workspace synced block graph, projection, and voting engine. */
export const MAX_VOTING_OPTIONS = 64;

/** Constant max voters per option used by the workspace synced block graph, projection, and voting engine. */
export const MAX_VOTERS_PER_OPTION = 512;

const MAX_QUORUM = 10_000;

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

const isCount = (value: unknown, max: number): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= max;

/** Evaluates is voting table data in the workspace synced block graph, projection, and voting engine. */
export function isVotingTableData(value: unknown): value is VotingTableData {
  if (
    !isRecord(value) ||
    !isText(value.title, 200) ||
    (value.voteMode !== 'single' && value.voteMode !== 'multi') ||
    typeof value.closed !== 'boolean' ||
    !isCount(value.quorum, MAX_QUORUM) ||
    !isCount(value.maxVotesPerActor, MAX_VOTING_OPTIONS) ||
    (value.voteMode === 'single' && value.maxVotesPerActor !== 1) ||
    !Array.isArray(value.options) ||
    value.options.length > MAX_VOTING_OPTIONS
  ) {
    return false;
  }
  const seen = new Set<string>();
  const totals = new Map<string, number>();
  for (const option of value.options) {
    if (
      !isRecord(option) ||
      !isEntityId(option.id) ||
      seen.has(option.id) ||
      !isTitle(option.label, 240) ||
      !isOptionalText(option.pros, 500) ||
      !isOptionalText(option.cons, 500) ||
      !isOptionalText(option.owner, 120) ||
      !isRecord(option.votes)
    ) {
      return false;
    }
    seen.add(option.id);
    const votes = Object.entries(option.votes);
    if (votes.length > MAX_VOTERS_PER_OPTION) return false;
    for (const [actorId, count] of votes) {
      const total = (totals.get(actorId) ?? 0) + 1;
      if (
        count !== 1 ||
        !isValidActorId(actorId) ||
        total > value.maxVotesPerActor
      ) {
        return false;
      }
      totals.set(actorId, total);
    }
  }
  return true;
}

/** Evaluates summarize voting table in the workspace synced block graph, projection, and voting engine. */
export function summarizeVotingTable(
  data: VotingTableData
): VotingTableSummary {
  const { closed, maxVotesPerActor, quorum, voteMode } = data;
  const options = data.options.map(({ id, label, votes }) => {
    const voters = Object.keys(votes)
      .filter((actorId) => votes[actorId] === 1)
      .sort();
    return { count: voters.length, id, label, voters };
  });
  const voters = options.flatMap((option) => option.voters);
  const uniqueVoters = [...new Set(voters)].sort();
  // An option without a vote never leads.
  const highest = Math.max(1, ...options.map(({ count }) => count));
  return {
    closed,
    leadingOptionIds: options
      .filter(({ count }) => count === highest)
      .map(({ id }) => id),
    maxVotesPerActor,
    options,
    quorum,
    quorumReached: uniqueVoters.length >= quorum,
    totalVotes: voters.length,
    uniqueVoters,
    voteMode,
  };
}

const SETTINGS = ['title', 'quorum', 'voteMode', 'maxVotesPerActor'] as const;
const OPTION_TEXTS = ['label', 'pros', 'cons', 'owner'] as const;

/** Evaluates validate voting table transition in the workspace synced block graph, projection, and voting engine. */
export function validateVotingTableTransition(
  before: VotingTableData | null,
  after: VotingTableData,
  actor: string,
  options?: VotingTransitionOptions
): VotingTransitionValidationResult {
  const fail = (reason: VotingTransitionFailureReason) =>
    ({ ok: false, reason }) as const;
  if (!isValidActorId(actor)) return fail('invalid-actor');
  // This also holds every actor to the vote limit.
  if (!isVotingTableData(after)) return fail('invalid-after-state');

  const isManager = options?.canManageQuorum ?? false;
  const last = new Map(before?.options.map((option) => [option.id, option]));
  const kept = new Set(after.options.map(({ id }) => id));
  const isReset =
    before !== null &&
    (SETTINGS.some((name) => before[name] !== after[name]) ||
      [...last.keys()].some((id) => !kept.has(id)));
  const isToggled = (before?.closed ?? false) !== after.closed;
  if (!isManager && (isReset || isToggled)) {
    return fail('quorum-management-denied');
  }

  let isChanged = isReset;
  for (const option of after.options) {
    const known = last.get(option.id);
    const isEdited =
      !!known && OPTION_TEXTS.some((name) => known[name] !== option[name]);
    if (isEdited && !isManager) return fail('quorum-management-denied');
    const votes = known?.votes ?? {};
    const voters = Object.keys({ ...votes, ...option.votes }).filter(
      (voter) => (votes[voter] ?? 0) !== (option.votes[voter] ?? 0)
    );
    if (voters.some((voter) => voter !== actor)) {
      return fail('other-actor-vote-modified');
    }
    isChanged ||= !known || isEdited || voters.length > 0;
  }
  // A closed table takes no change from anybody, managers included, until it is open again.
  return before?.closed && after.closed && isChanged
    ? fail('voting-closed')
    : { ok: true };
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
  const voteMode = input?.voteMode ?? 'single';
  return {
    closed: input?.closed ?? false,
    maxVotesPerActor:
      voteMode === 'single'
        ? 1
        : clampInt(input?.maxVotesPerActor ?? 2, 1, MAX_VOTING_OPTIONS),
    options: (input?.options ?? []).map(
      ({ cons, id, label, owner, pros, votes }) => {
        const valid = Object.entries(votes ?? {}).filter(
          ([actorId, count]) => count === 1 && isValidActorId(actorId)
        );
        return compact({
          cons,
          id,
          label,
          owner,
          pros,
          votes: Object.fromEntries(valid),
        });
      }
    ),
    quorum: clampInt(input?.quorum ?? 3, 1, MAX_QUORUM),
    title: input?.title ?? 'Decision Vote',
    voteMode,
  };
}

const refuse = (reason: VoteMutationFailureReason): VoteMutationResult => ({
  ok: false,
  reason,
});

const withoutVote = (
  option: VotingTableOption,
  actorId: string
): VotingTableOption => ({
  ...option,
  votes: Object.fromEntries(
    Object.entries(option.votes).filter(
      ([id]) => id !== actorId && !isReserved(id)
    )
  ),
});

function applyVote(
  data: VotingTableData,
  mutation: Extract<VoteMutation, { type: 'set_vote' | 'toggle_vote' }>
): VoteMutationResult {
  const { actorId, optionId, type } = mutation;
  const target = data.options.find(({ id }) => id === optionId);
  if (!target) return refuse('unknown-option');
  const hasVoted = target.votes[actorId] === 1;
  const isWanted = type === 'set_vote' ? mutation.voted : !hasVoted;
  if (isWanted === hasVoted) return { data, ok: true };

  const isSingle = data.voteMode === 'single';
  // A toggle moves the only vote of an actor. `set_vote` names one option, so it leaves the others alone.
  const isMove = isWanted && isSingle && type === 'toggle_vote';
  if (isWanted) {
    if (Object.keys(target.votes).length >= MAX_VOTERS_PER_OPTION) {
      return refuse('max-voters-exceeded');
    }
    const used = data.options.filter(({ votes }) => votes[actorId] === 1);
    if (!isMove && used.length >= (isSingle ? 1 : data.maxVotesPerActor)) {
      return refuse('vote-limit-exceeded');
    }
  }
  const options = data.options.map((option) => {
    if (option === target && isWanted) {
      return { ...option, votes: { ...option.votes, [actorId]: 1 } };
    }
    const isCleared = option === target || isMove;
    return isCleared && option.votes[actorId] === 1
      ? withoutVote(option, actorId)
      : option;
  });
  return { data: { ...data, options }, ok: true };
}

/** Evaluates apply vote mutation in the workspace synced block graph, projection, and voting engine. */
export function applyVoteMutation(
  data: VotingTableData,
  mutation: VoteMutation
): VoteMutationResult {
  const update = (changes: Partial<VotingTableData>): VoteMutationResult => ({
    data: { ...data, ...changes },
    ok: true,
  });
  if (!isValidActorId(mutation.actorId)) return refuse('invalid-actor');

  switch (mutation.type) {
    case 'set_title': {
      if (data.closed) return refuse('voting-closed');
      if (mutation.canManageQuorum !== true) {
        return refuse('quorum-management-denied');
      }
      const title = trimTitle(mutation.title);
      return isTitle(title, 200) ? update({ title }) : refuse('invalid-title');
    }

    case 'set_closed': {
      const { closed } = mutation;
      if (mutation.canManageQuorum !== true) {
        return refuse('quorum-management-denied');
      }
      return typeof closed === 'boolean'
        ? update({ closed })
        : refuse('invalid-option');
    }

    case 'set_quorum': {
      const { quorum } = mutation;
      if (data.closed) return refuse('voting-closed');
      if (mutation.canManageQuorum !== true) {
        return refuse('quorum-management-denied');
      }
      return isCount(quorum, MAX_QUORUM)
        ? update({ quorum })
        : refuse('invalid-quorum');
    }

    case 'add_option': {
      const { cons, id, owner, pros } = mutation;
      const label = trimTitle(mutation.label);
      if (data.closed) return refuse('voting-closed');
      if (data.options.length >= MAX_VOTING_OPTIONS) {
        return refuse('max-options-exceeded');
      }
      if (
        !isEntityId(id) ||
        !isTitle(label, 240) ||
        !isOptionalText(cons) ||
        !isOptionalText(owner) ||
        !isOptionalText(pros)
      ) {
        return refuse('invalid-option');
      }
      if (data.options.some((option) => option.id === id)) {
        return refuse('duplicate-option-id');
      }
      const option = compact({
        cons: cons?.slice(0, 500),
        id,
        label,
        owner: owner?.slice(0, 120),
        pros: pros?.slice(0, 500),
        votes: {},
      });
      return update({ options: [...data.options, option] });
    }

    case 'remove_option': {
      if (data.closed) return refuse('voting-closed');
      if (mutation.canManageQuorum !== true) {
        return refuse('quorum-management-denied');
      }
      const { optionId } = mutation;
      const options = data.options.filter(({ id }) => id !== optionId);
      const isKnown =
        typeof optionId === 'string' && options.length < data.options.length;
      return isKnown ? update({ options }) : refuse('unknown-option');
    }

    case 'toggle_vote':
    case 'set_vote': {
      if (data.closed) return refuse('voting-closed');
      const isValid =
        typeof mutation.optionId === 'string' &&
        (mutation.type === 'toggle_vote' ||
          typeof mutation.voted === 'boolean');
      return isValid ? applyVote(data, mutation) : refuse('invalid-option');
    }

    default: {
      return refuse('invalid-option');
    }
  }
}
