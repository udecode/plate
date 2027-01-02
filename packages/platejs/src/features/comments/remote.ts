// The copy that one user has of a store somewhere else. What they do shows at once, waits here until the server has it, and
// goes away again when the server refuses it.
import { cloneJsonValue, remoteWaiters } from './admission';
import {
  admitComment,
  advance,
  applyComment,
  clocksOf,
  isIn,
  joinRuns,
  observed,
  seenBy,
} from './rules';
import {
  clocksMissing,
  type ClockRun,
  type CommentCommand,
  type CommentContext,
  type CommentDelta,
  type CommentPrincipal,
  type CommentReceipt,
  type CommentRow,
  type CommentStore,
  answerWith,
  createWaker,
  hashOf,
  isCommentCommand,
  nothingOf,
  receiptOf,
} from './store';

/** A command that the server has not confirmed. */
interface Pending {
  /** When the user did it, until the server says when that was. */
  readonly createdAt: number;
  readonly draft: CommentCommand;
  /** The digest of what the user did. */
  readonly original: string;
  /** The digest of what the server got, which can have other observations. */
  hash: string;
  isSent: boolean;
  timer?: ReturnType<typeof setTimeout> | undefined;
  tries: number;
  wire?: CommentCommand;
}

const MAX_TRIES = 4;
const FIRST_WAIT = 50;
const MAX_WAIT = 30_000;

/** Options of `remoteComments`. */
export type RemoteCommentsOptions = Readonly<{
  /**
   * The last edit of the document that the room has confirmed, once it has all that is typed here. A comment on text that
   * nobody else has yet waits for it.
   */
  confirmedOrder?: () => Promise<number>;
}>;

/**
 * Puts a store on the other side of a connection into the page of one user. It keeps what they write while the connection is
 * gone, and sends each command once however often it has to try.
 */
export function remoteComments(
  server: CommentStore,
  principal: CommentPrincipal,
  { confirmedOrder }: RemoteCommentsOptions = {}
): CommentStore &
  Readonly<{
    /** What this user wrote under a name that the server knows for something else. Nobody but the user can save it now. */
    conflicts: () => readonly CommentCommand[];
  }> {
  const { actor, scope, userId } = principal;
  const { clear, wake, watch } = createWaker();
  const life = new AbortController();
  const rows = new Map<string, CommentRow>();
  const changed = new Map<string, number>();
  const pending = new Map<string, Pending>();
  const conflicts = new Map<string, CommentCommand>();
  const receipts = new Map<
    string,
    CommentReceipt & { readonly revision: number }
  >();
  /** Clocks of this writer that the server never gets a command for. It has to hear of them with the next one. */
  let lost: readonly ClockRun[] = [];
  let seen: CommentContext = {};
  let cursor: string | null = null;
  let isWithdrawn = false;
  let revision = 0;
  /** The cursor that no older answer may go back behind. */
  let floor = 0;
  let resetAt = 0;
  /** How many reads in a row did not get through. */
  let failures = 0;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> | null = null;
  let lastSync: Promise<void> = Promise.resolve();
  let reads = 0;
  let latest = 0;

  const touch = (id?: string) => {
    revision += 1;
    if (id) changed.set(id, revision);
    else resetAt = revision;
    wake();
  };
  const drop = (id: string) => {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(id);
    const { clock } = entry.draft;
    lost = joinRuns([...lost, [clock, clock]]);
  };
  /** Keeps nothing that somebody said in a thread, or that could tell what it was. */
  const forget = (id: string) => {
    for (const [name, { thread }] of conflicts) {
      if (thread === id) conflicts.delete(name);
    }
    // A store that does not say what an answer is about leaves no way to know that it is about something else.
    for (const [name, { thread = id }] of receipts) {
      if (thread === id) receipts.delete(name);
    }
  };
  const finish = (answer: CommentReceipt) => {
    const { mutationId } = answer;
    const entry = pending.get(mutationId);
    let receipt = answer;
    if (entry) {
      if (
        answer.status === 'conflict' ||
        (answer.hash && answer.hash !== entry.hash)
      ) {
        receipt = { mutationId, status: 'conflict' };
        conflicts.set(mutationId, entry.draft);
      }
      drop(mutationId);
    }
    receipts.set(mutationId, {
      ...receipt,
      revision: entry ? revision + 1 : revision,
      ...(entry && { hash: entry.original, thread: entry.draft.thread }),
    });
    if (entry) touch(entry.draft.thread);
  };
  /** Forgets everything, since this user may not read it any more. */
  const purge = () => {
    for (const id of pending.keys()) drop(id);
    for (const all of [rows, changed, receipts, conflicts]) all.clear();
    cursor = null;
    seen = {};
    floor = 0;
    const wasWithdrawn = isWithdrawn;
    isWithdrawn = true;
    if (!wasWithdrawn) touch();
  };
  /** What the server has, with what it does not have yet. */
  const overlay = () => {
    const view = pending.size ? new Map(rows) : rows;
    let context = seen;
    for (const { createdAt, draft } of pending.values()) {
      const { kind, thread } = draft;
      if (kind !== 'create' && !view.has(thread)) continue;
      view.set(thread, applyComment(view.get(thread), { ...draft, createdAt }));
      context = advance(context, draft);
    }
    return { context, view };
  };
  const apply = (delta: CommentDelta) => {
    if (delta.withdrawn || delta.scope !== scope) {
      purge();
      return;
    }
    for (const id of delta.removed) {
      rows.delete(id);
      touch(id);
      for (const [name, { draft }] of pending) {
        if (draft.thread === id) drop(name);
      }
      forget(id);
    }
    // A copy of the server that is behind must not take back what another one confirmed.
    if (Number(delta.cursor) < floor) return;
    floor = Number(delta.cursor);
    isWithdrawn = false;
    ({ cursor } = delta);
    seen = seenBy(delta.seen, [actor]);
    const all = delta.rows.filter(
      (row) => row.scope === scope && !delta.removed.includes(row.id)
    );
    if (delta.reset) {
      const left = new Set(all.map(({ id }) => id));
      for (const id of rows.keys()) if (!left.has(id)) forget(id);
      rows.clear();
      touch();
    }
    for (const row of all) {
      if (row.isRemoved && !rows.get(row.id)?.isRemoved) forget(row.id);
      rows.set(row.id, row);
      touch(row.id);
    }
    for (const receipt of delta.receipts) {
      const { mutationId, thread = mutationId } = receipt;
      const row = rows.get(thread);
      // An answer about a thread that is gone could tell what somebody said there.
      const isGone = row
        ? row.isRemoved
        : !!receipt.thread || delta.removed.includes(thread);
      if (pending.has(mutationId) || !(isGone || receipts.has(mutationId))) {
        finish(receipt);
      }
    }
    for (const [mutationId, { draft }] of pending) {
      if (observed(seen, draft)) finish({ mutationId, status: 'conflict' });
      // Nothing can come into a thread that somebody removed.
      else if (rows.get(draft.thread)?.isRemoved) drop(mutationId);
    }
    const { prefix = 0 } = seen[actor] ?? {};
    lost = lost.filter(([, to]) => to > prefix);
  };
  const retry = (entry: Pending) => {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.tries = 0;
  };

  /** The command as the server can take it: with what the room confirmed, and without what the server does not have. */
  const wireOf = async (draft: CommentCommand): Promise<CommentCommand> => {
    let wire = draft;
    if (confirmedOrder) {
      if (wire.kind === 'retarget') {
        const order = await confirmedOrder();
        wire = { ...wire, anchor: { ...wire.anchor, order } };
      } else if (
        wire.kind === 'create' &&
        wire.target.type === 'range' &&
        wire.target.anchor
      ) {
        const order = await confirmedOrder();
        const anchor = { ...wire.target.anchor, order };
        wire = { ...wire, target: { anchor, type: 'range' } };
      }
    }
    const { clock, reserved: _told, ...rest } = wire;
    if (!clocksMissing(seen, { actor, clock }).length) return wire;
    const reserved = lost.filter(([, to]) => to < clock);
    // Of its own commands that leaves out the refused ones, and those of other threads that still wait.
    const known = clocksOf(draft.seen, actor).flatMap(([from, to]) =>
      clocksOf(seen, actor).flatMap(([first, last]): ClockRun[] => {
        const run = [Math.max(from, first), Math.min(to, last)] as const;
        return run[0] <= run[1] ? [run] : [];
      })
    );
    return {
      ...rest,
      clock,
      ...(reserved.length && { reserved }),
      seen: advance(
        { ...draft.seen, [actor]: undefined },
        { actor, clock: 0, reserved: known }
      ),
    };
  };
  /** Whether the server first needs an earlier command: what this one is about, or something that its writer knew of. */
  const isEarly = (draft: CommentCommand) =>
    [...pending].some(
      ([id, { draft: each }]) =>
        each !== draft &&
        each.thread === draft.thread &&
        (id === draft.thread ||
          ('message' in draft && id === draft.message) ||
          observed(draft.seen, each))
    );
  const drain = async (): Promise<void> => {
    if (isWithdrawn) return;
    if (sending) return sending.then(drain);
    const run = (async () => {
      for (const [id, entry] of pending) {
        if (entry.isSent) break;
        const { draft } = entry;
        if (entry.timer || entry.tries >= MAX_TRIES || isEarly(draft)) continue;
        try {
          if (!entry.wire) {
            const wire = await wireOf(draft);
            entry.hash = hashOf(wire);
            entry.wire = wire;
          }
          if (!pending.has(id)) continue;
          const answer = await server.submit(
            entry.wire,
            life.signal,
            clocksMissing(seen, entry.wire)
          );
          if (!pending.has(id)) continue;
          const { seq = 0, status } = answer;
          if (status === 'rejected' || status === 'conflict') {
            finish(answer);
            continue;
          }
          if (status === 'queued' || status === 'committed') {
            entry.isSent = true;
            floor = Math.max(floor, seq);
            if (status === 'committed') await sync(life.signal, false);
            if (pending.has(id)) break;
            continue;
          }
        } catch {
          // The connection is gone, which the wait below is for.
        }
        if (!pending.has(id)) continue;
        entry.timer = setTimeout(
          () => {
            entry.timer = undefined;
            void sync();
          },
          FIRST_WAIT * 2 ** entry.tries
        );
        entry.tries += 1;
      }
    })();
    sending = run;
    await run;
    if (sending === run) sending = null;
  };
  const sync = async (signal = life.signal, shouldDrain = true) => {
    reads += 1;
    const read = reads;
    const isOver = () => life.signal.aborted || signal.aborted;
    try {
      const delta = await server.pull(cursor, signal);
      if (isOver() || read < latest) {
        if (shouldDrain && sending) await sending;
        return;
      }
      latest = read;
      apply(delta);
      if (failures) pending.forEach(retry);
      failures = 0;
      clearTimeout(waiting);
      waiting = undefined;
      if (shouldDrain) await drain();
    } catch {
      if (isOver() || waiting) return;
      // The server cannot tell a page that lost the connection when it is back.
      waiting = setTimeout(
        () => {
          waiting = undefined;
          void sync();
        },
        Math.min(MAX_WAIT, FIRST_WAIT * 2 ** failures)
      );
      failures += 1;
    }
  };
  const waitOn = async (
    work: Promise<unknown>,
    signal?: AbortSignal,
    soon?: boolean
  ) => {
    if (!signal && !soon) {
      await work;
      return;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    const end = () => resolve();
    if (signal?.aborted) end();
    else signal?.addEventListener('abort', end, { once: true });
    if (soon) setTimeout(end, 0);
    await Promise.race([work, promise]);
    signal?.removeEventListener('abort', end);
  };
  const stop = server.watch(() => void sync());

  const store: CommentStore &
    Readonly<{ conflicts: () => readonly CommentCommand[] }> = {
    close() {
      life.abort();
      clearTimeout(waiting);
      clear();
      stop();
      purge();
      server.close();
    },
    conflicts: () => [...conflicts.values()],
    async pull(after, signal) {
      signal?.throwIfAborted();
      // What the user just did is here already, and does not wait for the server.
      await waitOn(sync(signal), signal, pending.size > 0);
      signal?.throwIfAborted();
      if (isWithdrawn || life.signal.aborted) return nothingOf(scope);
      const { context, view } = overlay();
      const at = Number(after);
      const reset = after === null || at < resetAt || at > revision;
      const ids = reset
        ? [...view.keys()]
        : [...changed].flatMap(([id, when]) => (when > at ? id : []));
      return {
        cursor: String(revision),
        receipts: [...receipts.values()].filter(
          (receipt) => reset || receipt.revision > at
        ),
        removed: ids.filter((id) => !view.has(id)),
        reset,
        rows: ids.flatMap((id) => view.get(id) ?? []),
        scope,
        seen: context,
        withdrawn: false,
      };
    },
    result: (mutationId, signal) =>
      answerWith(
        signal,
        () =>
          receipts.get(mutationId) ??
          receiptOf(mutationId)(
            pending.has(mutationId) ? 'queued' : 'unavailable'
          )
      ),
    submit: (given, signal, holes = []) =>
      answerWith(undefined, () => {
        const { mutationId } = given;
        const end = receiptOf(mutationId);
        if (
          !isCommentCommand(given) ||
          given.actor !== actor ||
          given.userId !== userId ||
          given.scope !== scope
        ) {
          return end('rejected');
        }
        const draft = cloneJsonValue(given);
        const hash = hashOf(draft);
        if (life.signal.aborted || signal?.aborted) return end('aborted');
        if (isWithdrawn) return end('unavailable');
        const known = receipts.get(mutationId);
        const entry = pending.get(mutationId);
        if ((entry?.original ?? known?.hash ?? hash) !== hash) {
          conflicts.set(mutationId, draft);
          return end('conflict');
        }
        if (known) return known;
        if (!entry) {
          const { context, view } = overlay();
          const { clock } = draft;
          const reserved = joinRuns([...lost, ...(draft.reserved ?? [])]);
          if (
            !admitComment(view.get(draft.thread), draft, principal) ||
            observed(context, draft) ||
            isIn(lost, [clock, clock]) ||
            clocksMissing(context, { actor, clock, reserved }).some(
              (each) => !holes.includes(each)
            )
          ) {
            return end('rejected');
          }
          lost = reserved;
          pending.set(mutationId, {
            createdAt: Date.now(),
            draft,
            hash,
            isSent: false,
            original: hash,
            tries: 0,
          });
          touch(draft.thread);
        }
        // What has to go first gets another try too.
        for (const each of pending.values()) {
          if (each.draft.thread === draft.thread) retry(each);
        }
        lastSync = sync();
        return end('queued');
      }),
    watch,
  };

  remoteWaiters.set(store, async (id, signal) => {
    await waitOn(
      lastSync.then(() => sending),
      signal
    );
    if (!signal?.aborted) return store.result(id);
    const entry = pending.get(id);
    if (entry && !entry.isSent) {
      drop(id);
      touch(entry.draft.thread);
    }
    return receiptOf(id)('aborted');
  });

  return store;
}
