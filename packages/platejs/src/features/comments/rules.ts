// What comments become, one command after the other. A server, a copy and an offline tab run the same rules, and they end
// with the same threads in whatever order the commands came.
import { mergeRanges } from '../../core/search';
import type {
  ClockRun,
  CommentCommand,
  CommentContext,
  CommentDot,
  CommentPrincipal,
  CommentRow,
  CommentRowMessage,
  CommentRowTarget,
  Of,
} from './store';
import type { CommentAnchor } from './types';

/** The part of a command that says what its writer has used up, with its number when the store has given it one. */
export type Written = Pick<
  CommentCommand,
  'actor' | 'clock' | 'reserved' | 'seq'
>;

/** All clocks of a writer that somebody knows. Everybody knows what a store began with, which has clock 0. */
export const clocksOf = (
  context: CommentContext,
  actor: string
): readonly ClockRun[] => {
  const { exceptions = [], prefix = 0 } = context[actor] ?? {};
  return [[0, prefix], ...exceptions];
};
/** Whether some clocks have all from one to another. */
export const isIn = (
  clocks: readonly ClockRun[],
  [from, to]: ClockRun
): boolean => clocks.some(([first, last]) => first <= from && to <= last);
/** Puts runs of clocks in order, and makes one of those that touch. */
export const joinRuns = (runs: readonly ClockRun[]): readonly ClockRun[] =>
  mergeRanges(runs, 1);
/** Whether somebody had read as far as a command. */
export const hasRead = (
  context: CommentContext,
  { seq = 1 / 0 }: Pick<CommentCommand, 'seq'>
): boolean => seq <= (context['']?.prefix ?? 0);
/** Whether somebody knew of a command. */
export const observed = (
  context: CommentContext,
  op: Pick<CommentCommand, 'actor' | 'clock' | 'seq'>
): boolean =>
  hasRead(context, op) ||
  isIn(clocksOf(context, op.actor), [op.clock, op.clock]);
/**
 * What some writers have to say of all that a store knows: how far they have read, and their own clocks. It stays as small
 * however many others there are. A store that gives its commands no numbers needs all of it.
 */
export const seenBy = (
  context: CommentContext,
  actors: readonly string[]
): CommentContext =>
  context['']
    ? Object.fromEntries(
        Object.entries(context).filter(
          ([actor]) => !actor || actors.includes(actor)
        )
      )
    : context;
/** What somebody knows with a command and with the clocks that its writer gave up. */
export function advance(
  context: CommentContext,
  { actor, clock, reserved = [], seq }: Written
): CommentContext {
  const [[, prefix], ...exceptions] = joinRuns([
    ...clocksOf(context, actor),
    ...reserved,
    [clock, clock],
  ]);
  const own = { prefix, ...(exceptions.length && { exceptions }) };
  return { ...context, ...(seq && { '': { prefix: seq } }), [actor]: own };
}

const compare = (a: CommentDot, b: CommentDot) =>
  a.mutationId < b.mutationId ? -1 : 1;
/** Keeps the commands that no other one knew of, so that a command never loses to one that somebody made without it. */
function maximal<T extends CommentDot & { readonly seen: CommentContext }>(
  all: readonly T[],
  next: T,
  covers = (a: T, b: T) => observed(a.seen, b)
): readonly T[] {
  return all.some((op) => op.mutationId === next.mutationId || covers(op, next))
    ? all
    : [...all.filter((op) => !covers(next, op)), next].sort(compare);
}
/** Who resolved or reopened a thread last, as far as the writers knew of each other. Two who did not are both in it. */
export const mergeCommentStatus = (
  all: ReadonlyArray<Of<'reopen' | 'resolve'>>,
  next: Of<'reopen' | 'resolve'>
): ReadonlyArray<Of<'reopen' | 'resolve'>> => maximal(all, next);
/** A reaction wins over the removal of an earlier one. Somebody has one entry for an emoji, however often they change it. */
export const applyReaction = (
  all: ReadonlyArray<Of<'react' | 'unreact'>>,
  next: Of<'react' | 'unreact'>
): ReadonlyArray<Of<'react' | 'unreact'>> =>
  maximal(
    all,
    next,
    (a, b) =>
      a.message === b.message &&
      a.emoji === b.emoji &&
      a.userId === b.userId &&
      (observed(a.seen, b) || (a.actor === b.actor && a.clock > b.clock))
  );

/** Whether a thread is done. A reply that whoever resolved it had not read opens it again. */
export const isResolved = ({ messages, status }: CommentRow): boolean =>
  status.length > 0 &&
  status.every(
    ({ kind, seen }) =>
      kind === 'resolve' &&
      messages.every(
        (message) =>
          message.isDeleted ||
          message.kind === 'create' ||
          observed(seen, message)
      )
  );

/** Whether somebody may do this to a thread. A moderator can take away what others said, and never change it. */
export function admitComment(
  row: CommentRow | undefined,
  command: CommentCommand,
  principal: CommentPrincipal
): boolean {
  const { actor, kind, scope, seen, thread, userId } = command;
  const { canSpeakFor, isModerator } = principal;
  if (
    !principal.canWrite ||
    principal.actor !== actor ||
    principal.userId !== userId ||
    principal.scope !== scope ||
    observed(seen, command)
  ) {
    return false;
  }
  const author = 'author' in command ? command.author : undefined;
  if (author !== undefined && !canSpeakFor?.(author)) return false;
  if (kind === 'create') return !row && thread === command.mutationId;
  if (row?.id !== thread || row.scope !== scope || row.isRemoved) return false;
  if (kind === 'retarget') return row.target.type === 'range';
  const isOwn = (message: CommentRowMessage | undefined) =>
    !!message && (message.userId === userId || !!isModerator);
  if (!('message' in command) || command.message === undefined) {
    return (
      (kind !== 'data' && kind !== 'remove') ||
      isOwn(row.messages.find((each) => each.kind === 'create'))
    );
  }
  const message = row.messages.find(
    ({ mutationId }) => mutationId === command.message
  );
  if (kind === 'edit') return message?.userId === userId;
  return kind === 'react' || kind === 'unreact' ? !!message : isOwn(message);
}

/** Where the text of a thread is, the latest place first. The ones before it count again when somebody undoes a move. */
export const commentAnchorsOf = ({
  moves = [],
  target,
}: CommentRow): readonly CommentAnchor[] => [
  ...moves.map(({ anchor }) => anchor).reverse(),
  ...(target.type === 'range' && target.anchor ? [target.anchor] : []),
];

/** How many commands somebody knew of. */
const known = ({ seen }: CommentRowMessage) =>
  Object.keys(seen)
    .flatMap((actor) => clocksOf(seen, actor))
    .reduce((sum, [from, to]) => sum + to - from + 1, 0);
/** The order that the store gave them, and until then the one that their writers knew. */
const inOrder = (a: CommentRowMessage, b: CommentRowMessage) =>
  Number(b.kind === 'create') - Number(a.kind === 'create') ||
  (a.seq ?? 1 / 0) - (b.seq ?? 1 / 0) ||
  known(a) - known(b) ||
  a.clock - b.clock ||
  compare(a, b);

const erased = (message: CommentRowMessage): CommentRowMessage => ({
  ...message,
  body: [],
  data: undefined,
  edits: undefined,
  isDeleted: true,
  sets: undefined,
});
const quote = { exact: '' };
/** An anchor that says nothing of what the text was. */
export const withoutQuote = ({
  more,
  ...anchor
}: CommentAnchor): CommentAnchor => ({
  ...anchor,
  erased: true,
  quote,
  ...(more && { more: more.map((part) => ({ ...part, quote })) }),
});
const unquoted = <T extends CommentRowTarget | Of<'retarget'>>(at: T): T =>
  'anchor' in at && at.anchor ? { ...at, anchor: withoutQuote(at.anchor) } : at;
/** Puts the data of an app on a thread or on a message. */
const withData = <T extends Pick<CommentRow, 'data' | 'sets'>>(
  on: T,
  next: Of<'data'>
): T => {
  const sets = maximal(on.sets ?? [], next);
  return { ...on, data: sets.at(-1)?.data ?? undefined, sets };
};
const changed = (
  message: CommentRowMessage,
  command: Of<'data' | 'delete' | 'edit'>
): CommentRowMessage => {
  if (command.kind === 'delete') return erased(message);
  if (command.kind === 'data') return withData(message, command);
  const edits = maximal(message.edits ?? [], command);
  return { ...message, body: edits.at(-1)?.body ?? message.body, edits };
};

/** What a command makes of a thread. Nobody has to ask first whether it may. */
export function applyComment(
  row: CommentRow | undefined,
  command: CommentCommand
): CommentRow {
  if (command.kind === 'create') {
    if (row) return row;
    const { data, excerpt = '', target, ...message } = command;
    return {
      excerpt,
      id: command.thread,
      messages: [message],
      reactions: [],
      scope: command.scope,
      status: [],
      target,
      ...(data && { data }),
    };
  }
  if (!row) throw new Error('This thread is not here');
  const { messages } = row;
  if (command.kind === 'reply') {
    if (messages.some((each) => each.mutationId === command.mutationId)) {
      return row;
    }
    const { early = [], ...rest } = row;
    const next = row.isRemoved ? erased(command) : command;
    return early.reduce<CommentRow>(applyComment, {
      ...rest,
      messages: [...messages, next].sort(inOrder),
    });
  }
  if (row.isRemoved) return row;
  switch (command.kind) {
    case 'retarget': {
      const { moves = [] } = row;
      // A thread that was saved without the message that picked its text has only the mark in its anchor.
      const isGone =
        messages.some((each) => each.kind === 'create' && each.isDeleted) ||
        commentAnchorsOf(row).some((at) => at.erased);
      const move = isGone ? unquoted(command) : command;
      return { ...row, moves: maximal(moves, move) };
    }
    case 'resolve':
    case 'reopen': {
      return { ...row, status: maximal(row.status, command) };
    }
    case 'react':
    case 'unreact': {
      return { ...row, reactions: applyReaction(row.reactions, command) };
    }
    case 'remove': {
      return {
        excerpt: '',
        id: row.id,
        isRemoved: true,
        messages: messages.map(erased),
        reactions: [],
        scope: row.scope,
        status: [],
        target:
          row.target.type === 'range' ? { type: 'range' as const } : row.target,
      };
    }
    default: {
      const { message: id } = command;
      if (command.kind === 'data' && id === undefined) {
        return withData(row, command);
      }
      const at = messages.findIndex(({ mutationId }) => mutationId === id);
      const message = messages[at];
      // It came before the reply that it is about.
      if (!message) return { ...row, early: [...(row.early ?? []), command] };
      if (message.isDeleted) return row;
      const all = messages.with(at, changed(message, command));
      // The quote is what the first one picked, so it goes with that. The names of the letters stay for the others.
      return command.kind === 'delete' && message.kind === 'create'
        ? {
            ...row,
            excerpt: '',
            messages: all,
            moves: row.moves?.map(unquoted),
            target: unquoted(row.target),
          }
        : { ...row, messages: all };
    }
  }
}
