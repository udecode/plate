// What a place that keeps comments takes and gives. The commands can come from anybody, so this is also where they are
// checked before the rules see them.
import { stableJson } from '../../core/json';
import { createSignal } from '../../core/signal';
import { sha256HexSync } from '../../internal/edge-crypto';
import {
  hasShape,
  isCommentAnchor,
  isCommentId,
  isCommentTarget,
  isExactly,
  isListOf,
  isOffset,
  isPlainJsonValue,
  isPlainRecord,
  isText,
  isSaid,
  maybe,
  nodesOf,
  orNull,
  type Shape,
} from './admission';
import {
  admitComment,
  advance,
  applyComment,
  clocksOf,
  hasRead,
  isIn,
  observed,
  seenBy,
  type Written,
} from './rules';
import type {
  CommentAnchor,
  CommentBodyValue,
  CommentData,
  CommentTarget,
} from './types';

/** Clocks from one to another, both of them included. */
export type ClockRun = readonly [from: number, to: number];
/**
 * What somebody knew of when they wrote a command: for each writer all clocks up to one, and some after it. The empty name
 * has the `seq` up to which they had read everything of everybody.
 */
export type CommentContext = Readonly<
  Record<
    string,
    Readonly<{ exceptions?: readonly ClockRun[]; prefix: number }> | undefined
  >
>;
/** The name of a command: who wrote it and how many they had written then. */
export type CommentDot = Readonly<{
  /** One copy of the editor. Two tabs of a user are two writers. */
  actor: string;
  clock: number;
  /** `actor~clock`. */
  mutationId: string;
}>;
/** Who uses a store, and what they may do there. */
export type CommentPrincipal = Readonly<{
  actor: string;
  canWrite: boolean;
  /** Whether this user may sign for somebody else, as for an assistant that they asked. */
  canSpeakFor?: (author: string) => boolean;
  /** May delete what others said. Nobody may edit it. */
  isModerator?: boolean;
  /** The audience that reads and writes the same comments. */
  scope: string;
  userId: string;
}>;
type Header = CommentDot &
  Readonly<{
    /** When the store took it, in milliseconds. */
    createdAt?: number;
    /** Clocks that this writer has given up. */
    reserved?: readonly ClockRun[];
    scope: string;
    seen: CommentContext;
    /** Its place among all that the store took. */
    seq?: number;
    thread: string;
    userId: string;
  }>;
type Said = Readonly<{
  /** Who the message is by when it is not the user who wrote the command. */
  author?: string;
  body: CommentBodyValue;
  data?: CommentData;
}>;
type About = Readonly<{ message: string }>;
/** What a thread is about, with the place of its text. */
export type CommentRowTarget =
  | Exclude<CommentTarget, { type: 'range' }>
  | Readonly<{ anchor?: CommentAnchor; type: 'range' }>;
/** One change of a thread. Stores keep commands, so that two people who change a thread at once both keep their change. */
export type CommentCommand =
  | (Header &
      Said &
      Readonly<{
        excerpt?: string;
        kind: 'create';
        target: CommentRowTarget;
      }>)
  | (Header & Said & Readonly<{ kind: 'reply' }>)
  | (Header & About & Readonly<{ body: CommentBodyValue; kind: 'edit' }>)
  | (Header & About & Readonly<{ kind: 'delete' }>)
  | (Header & About & Readonly<{ emoji: string; kind: 'react' | 'unreact' }>)
  | (Header &
      Partial<About> &
      Readonly<{ data: CommentData | null; kind: 'data' }>)
  | (Header & Readonly<{ kind: 'remove' }>)
  | (Header & Readonly<{ kind: 'reopen' | 'resolve' }>)
  | (Header & Readonly<{ anchor: CommentAnchor; kind: 'retarget' }>);
/** A command of one kind, or of some. */
export type Of<K extends CommentCommand['kind']> = Extract<
  CommentCommand,
  { kind: K }
>;
/** A message as a store keeps it, with every edit that no other one has seen. */
export type CommentRowMessage = Header &
  Said &
  Readonly<{
    edits?: ReadonlyArray<Of<'edit'>>;
    isDeleted?: boolean;
    kind: 'create' | 'reply';
    sets?: ReadonlyArray<Of<'data'>>;
  }>;
/** A thread as a store keeps it. `commentThreadOf` reads it. */
export type CommentRow = Readonly<{
  data?: CommentData;
  /** What came before the reply that it is about. */
  early?: ReadonlyArray<Of<'data' | 'delete' | 'edit'>>;
  excerpt: string;
  id: string;
  isRemoved?: boolean;
  messages: readonly CommentRowMessage[];
  moves?: ReadonlyArray<Of<'retarget'>>;
  reactions: ReadonlyArray<Of<'react' | 'unreact'>>;
  scope: string;
  /** The number of the last command that the store took for it, also of one that left nothing else. */
  seq?: number;
  sets?: ReadonlyArray<Of<'data'>>;
  status: ReadonlyArray<Of<'reopen' | 'resolve'>>;
  target: CommentRowTarget;
  /** What the app calls this state of the thread. */
  version?: number;
}>;
/** What became of a command. `queued` means that the store has it and will send it. */
export type CommentReceipt = Readonly<{
  /** Why the store refused it, in words of the app. */
  code?: string;
  hash?: string;
  mutationId: string;
  seq?: number;
  status:
    | 'aborted'
    | 'committed'
    | 'conflict'
    | 'queued'
    | 'rejected'
    | 'unavailable';
  /** What the command was about. A copy of the store forgets the answer together with the thread. */
  thread?: string;
}>;
/** Makes the answers to a command. */
export const receiptOf =
  (mutationId: string) =>
  (status: CommentReceipt['status']): CommentReceipt => ({
    mutationId,
    status,
  });
/** What changed in a store since a cursor. */
export type CommentDelta = Readonly<{
  cursor: string;
  receipts: readonly CommentReceipt[];
  /** Threads that this user does not see any more. */
  removed: readonly string[];
  /** Whether `rows` is everything there is. */
  reset: boolean;
  rows: readonly CommentRow[];
  scope: string;
  /** What a command may say that its writer knew. With the empty name in it, a writer needs no entry but their own. */
  seen: CommentContext;
  /** Whether this user may not read the comments any more. Then nothing of them stays on the page. */
  withdrawn: boolean;
}>;
/** Keeps the comments of one document, outside of it. An app can have its own. */
export interface CommentStore {
  close(): void;
  /** What changed after a cursor, or everything for null. */
  pull(after: string | null, signal?: AbortSignal): Promise<CommentDelta>;
  /** What became of a command that it got before. */
  result(mutationId: string, signal?: AbortSignal): Promise<CommentReceipt>;
  /** `holes` are earlier clocks of this writer that can still come, as when another thread has to wait. */
  submit(
    command: CommentCommand,
    signal?: AbortSignal,
    holes?: readonly number[]
  ): Promise<CommentReceipt>;
  /** Calls back when a pull could give something new. */
  watch(wake: () => void): () => void;
}

/** Tells whether two commands with one name say the same. It also works without https, where the browser makes no digest. */
export const hashOf = (command: CommentCommand): string =>
  sha256HexSync(stableJson(command));

const MAX_BYTES = 128 * 1024;
const MAX_TEXT = 8192;
const MAX_NODES = 256;
export const MAX_CLOCKS = 32;
const MAX_RUNS = 32;
const MAX_WRITERS = 256;
const isActor = (value: unknown) =>
  isText()(value) &&
  /^[\w-]{1,128}$/.test(value) &&
  !(value in Object.prototype);
const isJson = (value: unknown, most: number) =>
  isPlainJsonValue(value) && JSON.stringify(value).length <= most;
const isBody = (value: unknown) => {
  if (!isJson(value, MAX_BYTES / 2) || !isSaid(value)) return false;
  const nodes = nodesOf(value);
  const text = nodes.map((node) => node.text).join('');
  return nodes.length <= MAX_NODES && text.length <= MAX_TEXT;
};
const isData = (value: unknown) =>
  isPlainRecord(value) && isJson(value, MAX_BYTES / 8);
const isRun = (value: unknown): value is ClockRun =>
  isListOf(isOffset, 2)(value) && value.length === 2;
/** Runs that go up, after one clock and before another. */
const areRuns = (value: unknown, after: number, before = 1 / 0) =>
  isListOf(isRun, MAX_RUNS)(value) &&
  value.length > 0 &&
  value.every(
    ([from, to], i) =>
      from > (value[i - 1]?.[1] ?? after) && from <= to && to < before
  );
const isContext = (value: unknown): boolean =>
  isPlainRecord(value) &&
  Object.keys(value).length <= MAX_WRITERS &&
  Object.entries(value).every(
    ([actor, row]) =>
      (!actor || isActor(actor)) &&
      isPlainRecord(row) &&
      isExactly(row, {
        exceptions: maybe((all) => areRuns(all, Number(row.prefix) + 1)),
        prefix: isOffset,
      })
  );
/** Whether something is a command, with nothing else in it. `order` is the last edit of the document that can be known. */
export function isCommentCommand(
  value: unknown,
  order = 1 / 0
): value is CommentCommand {
  const isAnchor = (anchor: unknown) =>
    isCommentAnchor(anchor) && (anchor.order ?? 0) <= order;
  const said = {
    author: maybe(isCommentId),
    body: isBody,
    data: maybe(isData),
  };
  const about = { message: isCommentId };
  const reaction = { ...about, emoji: isText(32, 1) };
  const fields: Record<CommentCommand['kind'], Shape> = {
    create: {
      ...said,
      excerpt: maybe(isText(MAX_BYTES / 8)),
      target: (target) =>
        isPlainRecord(target) && target.type === 'range' && target.anchor
          ? Object.keys(target).length === 2 && isAnchor(target.anchor)
          : isCommentTarget(target),
    },
    data: { data: orNull(isData), message: maybe(isCommentId) },
    delete: about,
    edit: { ...about, body: isBody },
    react: reaction,
    remove: {},
    reopen: {},
    reply: said,
    resolve: {},
    retarget: { anchor: isAnchor },
    unreact: reaction,
  };
  try {
    if (!hasShape(value, { clock: isOffset })) return false;
    const { actor, kind } = value;
    const clock = Number(value.clock);
    return (
      Object.hasOwn(fields, String(kind)) &&
      isExactly(value, {
        actor: isActor,
        clock: () => clock > 0,
        kind: isCommentId,
        mutationId: (id) => id === `${String(actor)}~${clock}`,
        reserved: maybe((all) => areRuns(all, 0, clock)),
        scope: isCommentId,
        seen: isContext,
        thread: isCommentId,
        userId: isCommentId,
        ...fields[kind as CommentCommand['kind']],
      }) &&
      // What it knew has limits of its own, or the command of one more writer could be too much for all the others.
      new TextEncoder().encode(JSON.stringify({ ...value, seen: 0 })).length <=
        MAX_BYTES
    );
  } catch {
    return false;
  }
}

/** Whether somebody knows all that somebody else does. */
const covers = (all: CommentContext, some: CommentContext): boolean =>
  Object.keys(some).every((actor) =>
    clocksOf(some, actor).every((run) => isIn(clocksOf(all, actor), run))
  );
/** What the writer of a command knew. Somebody who knows of the command knows of that too. */
export type CommentCause = Pick<
  CommentCommand,
  'actor' | 'clock' | 'seen' | 'seq'
>;
/** All commands that are left in a thread. */
const commandsIn = (row: CommentRow): readonly Header[] => {
  const { early, messages, moves, reactions, sets, status } = row;
  const changes = messages.flatMap((each) => [each.edits, each.sets]);
  const all: ReadonlyArray<readonly Header[] | undefined> = [
    ...[messages, ...changes, early],
    ...[moves, reactions, sets, status],
  ];
  return all.flatMap((each) => each ?? []);
};
/** Whether somebody can know just that. Who has read up to a command has read all that its writer had. */
const isCausal = (seen: CommentContext, causes: readonly CommentCause[]) =>
  causes.every(
    (cause) =>
      hasRead(seen, cause) || !observed(seen, cause) || covers(seen, cause.seen)
  );
/** Whether a writer can name all that they know and have used up. */
export const isSayable = (known: CommentContext, { actor }: Written) =>
  isContext(seenBy(known, [actor]));
/** The clocks of a writer before a command that nobody has or gave up, as far as a store takes that and one more. */
export function clocksMissing(
  known: CommentContext,
  command: Written
): readonly number[] {
  const { actor, clock } = command;
  const missing: number[] = [];
  let next = 0;
  for (const [from, to] of clocksOf(advance(known, command), actor)) {
    const end = Math.min(from, clock);
    for (; next < end && missing.length <= MAX_CLOCKS; next += 1) {
      missing.push(next);
    }
    next = to + 1;
  }
  return missing;
}
/** The thread with a command in it, or null when the store must refuse that. */
export function reduceRequest(
  row: CommentRow | undefined,
  command: CommentCommand,
  principal: CommentPrincipal,
  known: CommentContext,
  {
    causes = [],
    holes = [],
    order,
    stamp,
  }: Readonly<{
    /** Commands that `seen` names, for a store that does not read all messages of the thread. */
    causes?: readonly CommentCause[];
    holes?: readonly number[];
    order?: number;
    /** `seq` counts the commands of a scope from 1. */
    stamp?: Readonly<{ createdAt: number; seq: number }>;
  }> = {}
): CommentRow | null {
  return isCommentCommand(command, order) &&
    !observed(known, command) &&
    covers(known, command.seen) &&
    isCausal(command.seen, [...(row ? commandsIn(row) : []), ...causes]) &&
    admitComment(row, command, principal) &&
    clocksMissing(known, command).every(
      (clock, i) => i < MAX_CLOCKS && holes.includes(clock)
    ) &&
    isSayable(advance(known, command), command)
    ? applyComment(row, { ...command, ...stamp })
    : null;
}

/** What somebody gets who may not read the comments. */
export const nothingOf = (scope: string): CommentDelta => ({
  cursor: '0',
  receipts: [],
  removed: [],
  reset: true,
  rows: [],
  scope,
  seen: {},
  withdrawn: true,
});
/** The threads that the commands of a scope make one after the other, for a store that takes the commands itself. */
export function createCommentLog(
  scope: string,
  saved: readonly CommentRow[] = []
) {
  let last = 0;
  let seen: CommentContext = {};
  const rows = new Map<string, CommentRow>();
  for (const row of saved) {
    let { seq = 0 } = row;
    for (const each of commandsIn(row)) {
      // What an app saved without numbers is from before the first one.
      if (!each.seq || each.seq < 1) continue;
      seq = Math.max(seq, each.seq);
      // The store had all that a writer knew, also what a later command replaced.
      const reserved = clocksOf(each.seen, each.actor).concat(
        each.reserved ?? []
      );
      seen = advance(seen, { ...each, reserved });
    }
    last = Math.max(last, seq);
    rows.set(row.id, { ...row, scope, seq });
  }
  const log = {
    /** The number of the last command. */
    order: last,
    receipts: new Map<string, CommentReceipt & { readonly seq: number }>(),
    rows,
    seen: last ? { ...seen, '': { prefix: last } } : seen,
    delta: (after: string | null, actors: readonly string[]): CommentDelta => {
      const at = Number(after);
      const reset = after === null || at > log.order;
      const isNew = ({ seq = 0 }) => reset || seq > at;
      return {
        cursor: String(log.order),
        receipts: [...log.receipts.values()].filter(isNew),
        removed: [],
        reset,
        rows: [...log.rows.values()].filter(isNew),
        scope,
        seen: seenBy(log.seen, actors),
        withdrawn: false,
      };
    },
    /** Puts a command in its thread, unless the rules are against it. */
    take(
      command: CommentCommand,
      principal: CommentPrincipal,
      stamp: Readonly<{ createdAt: number; seq: number }>,
      holes?: readonly number[],
      order?: number
    ): boolean {
      const { thread } = command;
      const row = reduceRequest(
        log.rows.get(thread),
        command,
        principal,
        log.seen,
        { holes, order, stamp }
      );
      if (!row) return false;
      log.rows.set(thread, { ...row, seq: stamp.seq });
      log.seen = advance(log.seen, { ...command, ...stamp });
      return true;
    },
  };
  return log;
}

/** What a store knows already, as a promise like the rest of it. */
export const answerWith = <T>(
  signal: AbortSignal | undefined,
  read: () => T
): Promise<T> =>
  new Promise((resolve) => {
    signal?.throwIfAborted();
    resolve(read());
  });

/** Listeners of a store. One that throws neither undoes what the store did nor keeps the others from hearing of it. */
export function createWaker() {
  const { clear, subscribe, tell } = createSignal();
  return {
    clear,
    wake: tell,
    watch: (listener: () => void) =>
      subscribe(() => {
        try {
          listener();
        } catch (error) {
          queueMicrotask(() => {
            throw error;
          });
        }
      }),
  };
}
