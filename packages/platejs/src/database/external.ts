import { createSignal } from '../core/signal';
import type {
  Autofill,
  ChangedRows,
  DatabaseId,
  FlushResult,
  RecordMeta,
  RecordOp,
  RecordRow,
  RecordSource,
  ResetReason,
  RowId,
  WriteFailure,
  WriteOptions,
  WriteReceipt,
  WriteRequest,
  WriteResult,
  WriteSettlement,
  WriteUnknown,
} from './contract';
import {
  type Applied,
  applyOps,
  createFeed,
  fail,
  type Rows,
  same,
  shown,
  unknown,
} from './operations';

/** One state of a table on a server. The one with the higher generation is newer, whatever the revisions are. */
export interface RecordCursor {
  /** Goes up whenever the server cannot continue its count, as after a restore of its storage. The time will do. */
  readonly generation: number;
  /** Goes up with every commit. */
  readonly revision: number;
}
/** Full table snapshot returned by a remote record adapter on load. */
export interface RecordSnapshot extends RecordCursor {
  readonly rows: readonly RecordRow[];
  readonly meta?: RecordMeta;
  /** Recent requests that are in here. Without it, a reader repeats its own write on top until that has an answer. */
  readonly requests?: readonly string[];
}
/** What the commits after `from` changed, up to `to`. Rows are as they were at `to`. */
export interface RecordCommits {
  readonly from: number;
  readonly to: number;
  readonly changed: ChangedRows;
  readonly meta?: RecordMeta;
  /** The requests that are in here, so that a reader knows its own. */
  readonly requests?: readonly string[];
}
/** Push event delivered by a remote record adapter. */
export type RecordEvent =
  | (Readonly<{ kind: 'rows'; generation: number }> & RecordCommits)
  /** Everything has to be read again. `generation` is the next one, when there is one. */
  | Readonly<{ kind: 'reset'; reason: ResetReason; generation?: number }>;
/** Server commit receipt with cursor position and optional incremental delta. */
export interface CommitReceipt extends WriteReceipt, RecordCursor {
  /** Saves the wait for the event, when the server has it at hand. */
  readonly delta?: RecordCommits;
}
/** What a host implements for a table on its server. */
export interface RecordAdapter {
  readonly isNumbered: true;
  readonly datasetId: DatabaseId;
  /** Who writes, as the server knows them. A stored request of another person never goes out. */
  readonly actor: string;
  load(): Promise<RecordSnapshot | Readonly<{ status: 'missing' | 'revoked' }>>;
  /**
   * Applies a request once, however often it comes, and none for another generation than its own. An exception means that
   * nobody knows, as `UNKNOWN` does.
   */
  commit(
    request: WriteRequest
  ): Promise<CommitReceipt | WriteFailure | WriteUnknown>;
  /** Tells about every commit, in order. Without it, the source loads again to see what a commit did. */
  watch?(listener: (event: RecordEvent) => void): () => void;
  /** Saves what an open page of these rows still holds, before an operation copies or archives them. */
  flush?(rowIds?: readonly RowId[]): Promise<void>;
  readonly autofill?: Autofill;
}
/** A host that has no numbers, such as a local store. The order in which it tells is all that there is. */
export interface PlainRecordAdapter {
  readonly datasetId: DatabaseId;
  readonly actor?: string;
  load(): Promise<readonly RecordRow[]>;
  /** `rows` are what the host has afterwards. */
  commit(
    request: Readonly<{ id: string; ops: readonly RecordOp[] }>
  ): Promise<WriteFailure | Readonly<{ ok: true; rows?: ChangedRows }>>;
  watch?(listener: (changed: ChangedRows) => void): () => void;
}
/** Numbers what a plain host says. It fits one reader, because the numbers are its own. */
function numbered(host: PlainRecordAdapter): RecordAdapter {
  const generation = 0;
  const rows: Rows = new Map();
  /** Which push told about a row last, while a request is open. */
  const pushed = new Map<RowId, number>();
  /** What each open request found at its first try. */
  const open = new Map<string, { at: number; plan: Applied | WriteFailure }>();
  let [pushes, revision] = [0, 0];
  let tell: ((event: RecordEvent) => void) | null = null;
  const emit = (changed: ChangedRows, requests: readonly string[] = []) => {
    for (const [id, row] of changed) {
      if (row) rows.set(id, row);
      else rows.delete(id);
    }
    const from = revision;
    revision += 1;
    tell?.({ kind: 'rows', generation, from, to: revision, changed, requests });
  };
  return {
    isNumbered: true,
    datasetId: host.datasetId,
    actor: host.actor ?? '',
    async load() {
      const list = await host.load();
      rows.clear();
      for (const row of list) rows.set(row.id, row);
      revision += 1;
      return { generation, revision, rows: list };
    },
    async commit({ requestId, ops }) {
      const rules = { batchId: requestId, hasPages: true };
      const first = open.get(requestId) ?? {
        at: pushes,
        plan: applyOps((id) => rows.get(id) ?? null, ops, rules),
      };
      open.set(requestId, first);
      const answer = await host.commit({ id: requestId, ops });
      const { at, plan } = first;
      const done = plan.ok ? plan : null;
      if (answer.ok) {
        const after = answer.rows ?? done?.after ?? new Map();
        // A push that came after the first try can be newer than this answer.
        const isOld = ([id]: readonly [RowId, unknown]) =>
          (pushed.get(id) ?? 0) > at;
        emit(new Map([...after].filter((entry) => !isOld(entry))), [requestId]);
      }
      open.delete(requestId);
      if (!open.size) pushed.clear();
      if (!answer.ok) return answer;
      const { inverse = [], batchId = null } = done ?? {};
      const place = { requestId, generation, revision };
      return { ok: true, ...place, inverse, created: [], batchId };
    },
    watch(listener) {
      tell = listener;
      const stop = host.watch?.((changed) => {
        // Whatever comes before the first rows is in them.
        if (!revision) return;
        pushes += 1;
        if (open.size) for (const id of changed.keys()) pushed.set(id, pushes);
        emit(changed);
      });
      return () => {
        tell = null;
        stop?.();
      };
    },
  };
}

interface Pending {
  readonly request: WriteRequest;
  readonly rows: ReadonlySet<RowId>;
  /** `lost` has no answer. `committed` has one, and the rows do not show that commit yet. */
  state: 'committed' | 'lost' | 'queued' | 'sent';
  /** The rows have it, though its answer may still be missing. */
  isSeen: boolean;
  /** Lost only because an earlier request is. */
  isHeld: boolean;
  /** Whether any try of it went to the server. */
  hasLeft: boolean;
  cursor: RecordCursor | null;
  /** What the last try said. */
  answer: PromiseWithResolvers<WriteResult>;
  /** How it ended. */
  result: WriteSettlement | null;
}
/** Options for creating an external record source. */
export interface ExternalRecordOptions {
  /**
   * Requests from an earlier page that never got an answer. After the first load, those for this state of the server and
   * this person go out again with their own ids. All others are `quarantined`.
   */
  readonly outbox?: readonly WriteRequest[];
  /** How long one request waits before it counts as lost. A late answer still settles it. */
  readonly timeoutMs?: number;
}
/** Record source backed by a remote or external record adapter. */
export interface ExternalRecordSource extends RecordSource {
  write(
    ops: readonly RecordOp[],
    options?: WriteOptions | string
  ): Promise<WriteResult>;
  /** Settles with the first rows, or with the reason why there are none. */
  readonly ready: Promise<void>;
  readonly cursor: RecordCursor | null;
  /** Requests that the server has not answered, in order. A host can store them for the next page. */
  readonly outbox: readonly WriteRequest[];
  /**
   * Requests for a state that the server does not continue. They never go out. A person can look at them and write again
   * what still makes sense.
   */
  readonly quarantined: readonly WriteRequest[];
  acknowledgeQuarantined(requestIds: readonly string[]): void;
  /** Requests that were sent and are lost. Call `write` with the same id, or `flush`, to ask again. */
  readonly unanswered: readonly string[];
  reload(): Promise<void>;
}
const isAfter = (a: RecordCursor, b: RecordCursor) =>
  a.generation > b.generation ||
  (a.generation === b.generation && a.revision > b.revision);
const ENDED = 'The access ended before there was an answer';
const CLOSED = 'The table is closed';
const MAX_KEPT = 256;
/** How often a source loads again without getting any further. */
const MAX_RELOADS = 3;
/**
 * A table on a server. Writes show at once, on top of what the server said last. They leave one after the other, and
 * one that depends on a lost write waits until that one has its answer.
 */
export function createExternalRecordSource(
  host: PlainRecordAdapter | RecordAdapter,
  { outbox = [], timeoutMs = 30_000 }: ExternalRecordOptions = {}
): ExternalRecordSource {
  const adapter = 'isNumbered' in host ? host : numbered(host);
  const feed = createFeed();
  const base: Rows = new Map();
  const queue: Pending[] = [];
  /** The last answers of this generation, so that the same request again gives the same receipt. */
  const receipts = new Map<string, WriteReceipt>();
  let quarantined: readonly WriteRequest[] = [];
  /** Who still waits for a request that was out when the access ended. Nothing else of the request stays. */
  const revokedWaiters = new Map<string, PromiseWithResolvers<WriteResult>>();
  const ends = createSignal<[string, WriteSettlement]>();
  /** Events that wait for a snapshot. */
  let early: RecordEvent[] = [];
  let cursor: RecordCursor | null = null;
  /** The next snapshot has to be at least as new. */
  let floor: RecordCursor = { generation: 0, revision: 0 };
  let loading: Promise<void> | null = null;
  let loads = 0;
  /** Settles for whoever waits when the access ends or the table closes, because the server may never answer them. */
  let gone = Promise.withResolvers<WriteUnknown>();
  let isDisposed = false;
  let isSending = false;
  /** Whether the server has another state by now. Requests for the old one would only be refused. */
  let isBehind = false;

  /** A host with numbers keeps the order tokens, which a plain one does not know. */
  const rulesOf = (requestId: string) => ({
    batchId: requestId,
    hasPages: true,
    ...(adapter === host && { orderToken: requestId }),
  });
  /** The rows with every open request on top. A request that no longer fits is left out as a whole. */
  const fold = (ids: Iterable<RowId>) => {
    const rows = new Map<RowId, RecordRow | null>();
    const read = (id: RowId) =>
      rows.has(id) ? (rows.get(id) ?? null) : (base.get(id) ?? null);
    for (const id of ids) rows.set(id, base.get(id) ?? null);
    for (const { request, isSeen, rows: touched } of queue) {
      for (const id of touched) rows.set(id, read(id));
      if (isSeen) continue;
      const result = applyOps(read, request.ops, rulesOf(request.requestId));
      if (result.ok) for (const [id, row] of result.after) rows.set(id, row);
    }
    return rows;
  };
  const refresh = (ids: Iterable<RowId> = [], meta?: RecordMeta) =>
    feed.change(fold(ids), meta);
  const drop = (entry: Pending) => {
    const at = queue.indexOf(entry);
    if (at !== -1) queue.splice(at, 1);
  };
  /** Whether the rows show this state, or a newer one. */
  const isCovered = (place: RecordCursor) =>
    !!cursor && !isAfter(place, cursor);
  /** Forgets the requests that the rows show by now. */
  const sweep = () => {
    for (const entry of [...queue]) {
      if (entry.cursor && isCovered(entry.cursor)) drop(entry);
    }
  };
  const see = (requests: readonly string[] = []) => {
    for (const entry of queue) {
      if (requests.includes(entry.request.requestId)) entry.isSeen = true;
    }
  };
  /** Puts commits into the rows. False when some are missing before them. */
  const advance = (generation: number, commits: RecordCommits): boolean => {
    if (isCovered({ generation, revision: commits.to })) return true;
    if (!isCovered({ generation, revision: commits.from })) return false;
    for (const [id, row] of commits.changed) {
      if (row) base.set(id, row);
      else base.delete(id);
    }
    cursor = { generation, revision: commits.to };
    see(commits.requests);
    const ids = new Set(commits.changed.keys());
    for (const { rows } of queue) for (const id of rows) ids.add(id);
    sweep();
    refresh(ids, commits.meta);
    return true;
  };
  /** Forgets all that this reader had, with everything that they wrote. */
  const leave = (status: 'missing' | 'revoked') => {
    base.clear();
    cursor = null;
    early = [];
    receipts.clear();
    quarantined = [];
    feed.meta = null;
    const left = queue.splice(0);
    feed.reset(
      null,
      status === 'revoked' ? 'acl-revoked' : 'checkpoint',
      status
    );
    for (const entry of left) {
      const { answer, hasLeft, request, state } = entry;
      if (state === 'committed') continue;
      if (!hasLeft) settle(entry, isGone(status));
      else if (state === 'sent') revokedWaiters.set(request.requestId, answer);
      else {
        answer.resolve(unknown(ENDED));
      }
    }
    gone.resolve(unknown(ENDED));
    gone = Promise.withResolvers();
  };
  const isGone = (status: 'missing' | 'revoked') =>
    status === 'revoked'
      ? fail('DENIED', 'There is no access any more')
      : fail('NOT_FOUND', 'There is no such table');
  /** What is left to say about a write that is there, when nobody can say any more what it replaced. */
  const bare = (requestId: string, place: RecordCursor): WriteReceipt => ({
    ok: true,
    requestId,
    generation: place.generation,
    revision: place.revision,
    inverse: [],
    created: [],
    batchId: null,
    committedOnly: true,
  });
  const isMine = ({ actor, databaseId, generation }: WriteRequest) =>
    databaseId === adapter.datasetId &&
    actor === adapter.actor &&
    generation === cursor?.generation;
  const setAside = ({ request }: Pending): WriteFailure => {
    quarantined = [...quarantined, request];
    return {
      ...fail('CONFLICT', 'The server went back to another state'),
      reason: 'stale-generation',
    };
  };
  /**
   * Takes out the requests that were made for another state than the one that is here now. One that the snapshot has is
   * done. The others stay with the person who made them.
   */
  const fence = (place: RecordCursor, requests: readonly string[] = []) => {
    const out: Array<[Pending, WriteSettlement]> = [];
    for (const entry of [...queue]) {
      const { requestId } = entry.request;
      if (isMine(entry.request)) continue;
      drop(entry);
      if (entry.result) continue;
      const isThere = requests.includes(requestId);
      out.push([entry, isThere ? bare(requestId, place) : setAside(entry)]);
    }
    return out;
  };
  const hear = (event: RecordEvent) => {
    if (isDisposed) return;
    if (event.kind === 'reset') {
      const { generation, reason } = event;
      if (reason === 'acl-revoked') {
        loads += 1;
        loading = null;
        leave('revoked');
        return;
      }
      const next = { generation: generation ?? 0, revision: 0 };
      if (generation !== undefined && isCovered(next)) return;
      isBehind = true;
      if (generation !== undefined) floor = next;
      void load(reason, true);
      return;
    }
    if (feed.status === 'revoked') return;
    if (loading) early.push(event);
    else if (!advance(event.generation, event)) {
      early.push(event);
      void load('compacted');
    } else feed.turn('ready');
  };
  /** Reads everything again. The rows that are there stay until then. An older answer never replaces a newer one. */
  function load(reason: ResetReason, isForced = false): Promise<void> {
    if (loading && !isForced) return loading;
    loads += 1;
    const turn = loads;
    const run = async () => {
      for (let tries = 0; tries < MAX_RELOADS; tries += 1) {
        const next = await adapter.load();
        if (turn !== loads || isDisposed) return;
        if ('status' in next) {
          loading = null;
          leave(next.status);
          return;
        }
        const { generation, revision, rows, meta, requests } = next;
        const place = { generation, revision };
        // The same state again can still say more about requests. An older one says nothing new.
        if (!cursor || !isCovered(place) || same(cursor, place)) {
          if (cursor?.generation !== generation) receipts.clear();
          cursor = place;
          isBehind = false;
          base.clear();
          for (const row of rows) base.set(row.id, row);
          if (meta) feed.describe(meta);
          see(requests);
          sweep();
          const fenced = fence(place, requests);
          const now = [...fold(base.keys())].filter(([, row]) => shown(row));
          feed.reset(new Map(now) as Rows, reason, 'ready');
          for (const [entry, result] of fenced) settle(entry, result);
        }
        const events = early;
        early = [];
        for (const event of events) {
          if (event.kind === 'rows' && !advance(event.generation, event)) {
            early.push(event);
          }
        }
        if (!early.length && isCovered(floor)) {
          // An event that comes right after this look at `early` would wait there for good.
          loading = null;
          feed.turn('ready');
          return;
        }
      }
      throw new Error('The snapshots of the server stay behind its events');
    };
    const mine = run()
      .catch((error: unknown) => {
        if (turn !== loads || isDisposed) return;
        early = [];
        loading = null;
        feed.turn('error');
        throw error;
      })
      .finally(() => {
        if (turn === loads) void pump();
      });
    loading = mine;
    // Whoever waits for it hears of a failure, and the status has it for the others.
    mine.catch(() => {});
    return mine;
  }

  /** The only end of a request, by whatever way it comes. Everybody who waits hears it once. */
  function settle(entry: Pending, result: WriteSettlement): void {
    if (entry.result) return;
    const { requestId } = entry.request;
    entry.result = result;
    entry.answer.resolve(result);
    if (!result.ok) {
      drop(entry);
      refresh(entry.rows);
    } else if (result.generation === cursor?.generation) {
      receipts.set(requestId, result);
      const [oldest] = receipts.keys();
      if (receipts.size > MAX_KEPT && oldest) receipts.delete(oldest);
    }
    ends.tell(requestId, result);
  }
  const receive = (entry: Pending, answer: CommitReceipt) => {
    const { delta, ...receipt } = answer;
    const { generation, revision } = receipt;
    // The inverse of another generation could undo what is not there, so it goes nowhere.
    if (generation < entry.request.generation) {
      settle(entry, setAside(entry));
      return;
    }
    if (generation > entry.request.generation) {
      floor = { generation, revision: 0 };
      recheck(entry);
      return;
    }
    entry.state = 'committed';
    entry.cursor = { generation, revision };
    settle(entry, receipt);
    if (!feed.rows || isCovered(entry.cursor)) {
      drop(entry);
      refresh(entry.rows);
      return;
    }
    if (delta && !loading) advance(generation, delta);
    if (!queue.includes(entry)) return;
    if (adapter.watch && cursor?.generation === generation) return;
    floor = entry.cursor;
    void load('checkpoint');
  };
  const lose = (entry: Pending, message: string) => {
    if (entry.state !== 'sent' || entry.result) return;
    entry.state = 'lost';
    entry.answer.resolve(unknown(message));
  };
  /** Reads the next state of the server. Its snapshot says whether it has the request. */
  const recheck = (entry: Pending) => {
    isBehind = true;
    const end = () => lose(entry, 'The server went on to another state');
    void load('checkpoint', true).then(end, end);
  };
  /** Takes the answer to a request from before the access ended. It says that the write is there, and nothing of it. */
  const release = (
    requestId: string,
    answer: CommitReceipt | WriteFailure | WriteUnknown
  ) => {
    const waiter = revokedWaiters.get(requestId);
    revokedWaiters.delete(requestId);
    const result = answer.ok ? bare(requestId, answer) : answer;
    waiter?.resolve(result);
    if (waiter && (result.ok || result.code !== 'UNKNOWN')) {
      ends.tell(requestId, result);
    }
  };
  const send = async (entry: Pending): Promise<void> => {
    const { request } = entry;
    const { requestId } = request;
    entry.state = 'sent';
    entry.isHeld = false;
    const ask = async () => {
      const isWhole = request.ops.some(
        ({ kind }) => kind === 'duplicate' || kind === 'archive'
      );
      if (isWhole) await adapter.flush?.([...entry.rows]);
      if (entry.result || !queue.includes(entry)) return;
      entry.hasLeft = true;
      const answer = await adapter.commit(request);
      release(requestId, answer);
      // The answer to an earlier try can come after this one, and after a snapshot that ended the request.
      if (isDisposed || entry.result || !queue.includes(entry)) return;
      if (answer.ok && answer.requestId === requestId) receive(entry, answer);
      else if (answer.ok) lose(entry, 'The server answered another request');
      else if (answer.code === 'UNKNOWN') lose(entry, answer.message);
      else refuse(entry, answer);
      // A late answer lets the requests go that wait for it.
      void pump();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        lose(entry, 'The server takes too long to answer');
        resolve();
      }, timeoutMs);
    });
    const miss = () => {
      lose(entry, 'The server did not answer');
      revokedWaiters.delete(requestId);
    };
    await Promise.race([ask().catch(miss), late]);
    clearTimeout(timer);
  };
  /** Takes a refusal. */
  const refuse = (entry: Pending, answer: WriteFailure) => {
    const { requestId } = entry.request;
    if (answer.reason === 'stale-generation') recheck(entry);
    else if (entry.isSeen && cursor) {
      // The rows have the write, so the refusal only says that the server has no receipt for it any more.
      drop(entry);
      settle(entry, bare(requestId, cursor));
    } else settle(entry, answer);
  };
  /** The earlier request that has to have its answer first, because it is about one of the same rows. */
  const blockerOf = (entry: Pending) =>
    queue
      .slice(0, queue.indexOf(entry))
      .find(
        ({ state, isSeen, rows }) =>
          state === 'lost' &&
          !isSeen &&
          [...rows].some((id) => entry.rows.has(id))
      );
  /** Sends one request after the other. */
  async function pump(): Promise<void> {
    if (isSending) return;
    isSending = true;
    const isReady = () => !isDisposed && !!cursor && !(loading && isBehind);
    for (;;) {
      const next =
        isReady() &&
        queue.find(
          (entry) =>
            entry.state === 'queued' || (entry.isHeld && !blockerOf(entry))
        );
      if (!next) break;
      let first = next;
      for (let at = blockerOf(next); at; at = blockerOf(at)) first = at;
      await send(first);
      if (first === next || first.state !== 'lost') continue;
      next.state = 'lost';
      next.isHeld = true;
      next.answer.resolve(unknown('An earlier write has no answer yet'));
    }
    isSending = false;
  }
  const enqueue = (request: WriteRequest): Pending => {
    const entry: Pending = {
      request,
      rows: new Set(request.ops.map(({ row }) => row)),
      state: 'queued',
      isSeen: false,
      isHeld: false,
      hasLeft: false,
      cursor: null,
      answer: Promise.withResolvers(),
      result: null,
    };
    queue.push(entry);
    return entry;
  };
  const retry = (entry: Pending) => {
    entry.state = 'queued';
    entry.isHeld = false;
    entry.answer = Promise.withResolvers();
  };
  const openOf = (rowIds?: readonly RowId[]) =>
    queue.filter(
      ({ state, rows }) =>
        state !== 'committed' && (!rowIds || rowIds.some((id) => rows.has(id)))
    );
  /** What the last try of a request says, or how it ended. */
  const outcomeOf = async (entry: Pending): Promise<WriteResult> => {
    for (;;) {
      const { answer } = entry;
      const last = await answer.promise;
      if (entry.result || entry.answer === answer) return entry.result ?? last;
    }
  };
  // An earlier page can have sent them already.
  for (const request of outbox) enqueue(request).hasLeft = true;
  const stop = adapter.watch?.(hear);
  const ready = load('checkpoint');
  return {
    id: adapter.datasetId,
    undo: 'action',
    hasPages: true,
    ready,
    get revision() {
      return feed.revision;
    },
    get status() {
      return feed.status;
    },
    get meta() {
      return feed.meta;
    },
    get cursor() {
      return cursor;
    },
    get outbox() {
      return openOf().map(({ request }) => request);
    },
    get quarantined() {
      return quarantined;
    },
    acknowledgeQuarantined(requestIds) {
      quarantined = quarantined.filter(
        ({ requestId }) => !requestIds.includes(requestId)
      );
    },
    get unanswered() {
      return queue.flatMap(({ request, state }) =>
        state === 'lost' ? [request.requestId] : []
      );
    },
    rows: () => feed.rows,
    subscribe: (listener) => feed.subscribe(listener),
    settled: (listener) => ends.subscribe(listener),
    reload: () => load('checkpoint', true),
    ...(adapter.autofill && { autofill: adapter.autofill }),
    async write(ops, options = {}) {
      const {
        requestId = crypto.randomUUID(),
        baseRevision,
        generation = cursor?.generation,
        signal,
      }: WriteOptions = typeof options === 'string'
        ? { requestId: options }
        : options;
      if (isDisposed) return fail('NOT_LOADED', CLOSED);
      if (feed.status === 'revoked' || feed.status === 'missing') {
        return isGone(feed.status);
      }
      const receipt = receipts.get(requestId);
      if (receipt) return receipt;
      const propose = (): Pending | WriteFailure => {
        if (!cursor || generation === undefined) {
          return fail('NOT_LOADED', 'The table is still loading');
        }
        if (generation !== cursor.generation) {
          return fail('CONFLICT', 'The server went back to another state');
        }
        const now = fold(ops.map(({ row }) => row));
        const read = (id: RowId) => now.get(id) ?? null;
        // A server can keep archived rows to itself. A plain host has told about all that it has.
        const isPartial = adapter === host;
        const result = applyOps(read, ops, {
          ...rulesOf(requestId),
          isPartial,
        });
        if (!result.ok) return result;
        const since = baseRevision !== undefined && { baseRevision };
        const { actor, datasetId: databaseId } = adapter;
        const place = { databaseId, actor, generation };
        const next = enqueue({ requestId, ops, ...place, ...since });
        refresh();
        return next;
      };
      const entry =
        queue.find(({ request }) => request.requestId === requestId) ??
        propose();
      if ('ok' in entry) return entry;
      if (entry.state === 'lost') retry(entry);
      const { promise } = entry.answer;
      const cancel = () => {
        if (!entry.hasLeft) {
          settle(entry, fail('CANCELLED', 'It did not leave in time'));
        }
      };
      if (signal?.aborted) cancel();
      else signal?.addEventListener('abort', cancel);
      void pump();
      return promise;
    },
    async flush(rowIds): Promise<FlushResult> {
      if (!feed.rows) return fail('NOT_LOADED', 'The table is not there');
      // Whatever is open now counts, also when it ends while the pages are saved.
      const open = new Set(openOf(rowIds));
      const ended = gone.promise.then((lost) => {
        // A write that never left is refused by now, and that says more.
        for (const { result } of open) if (result && !result.ok) return result;
        return lost;
      });
      const save = async () => {
        try {
          await adapter.flush?.(rowIds);
          return null;
        } catch {
          return unknown('An open page is not saved');
        }
      };
      const missed = await Promise.race([save(), ended]);
      if (missed) return missed;
      for (const entry of openOf(rowIds)) open.add(entry);
      // One that the end of the access took out of the queue never goes out again, so its last answer stands.
      for (const entry of open) {
        if (entry.state === 'lost' && queue.includes(entry)) retry(entry);
      }
      const asked = Promise.all([...open].map(outcomeOf));
      void pump();
      const answers = await Promise.race([asked, ended]);
      if ('ok' in answers) return answers;
      const places: RecordCursor[] = [];
      for (const answer of answers) {
        if (!answer.ok) return answer;
        places.push(answer);
      }
      // A receipt can be ahead of the rows, and so can one that came before this call.
      for (const { cursor: place, rows } of queue) {
        const isAsked = !rowIds || rowIds.some((id) => rows.has(id));
        if (place && isAsked) places.push(place);
      }
      let last = cursor;
      if (!last) return fail('NOT_LOADED', 'The table is not there');
      for (const place of places) if (isAfter(place, last)) last = place;
      return { ok: true, generation: last.generation, revision: last.revision };
    },
    dispose() {
      isDisposed = true;
      stop?.();
      feed.listeners.clear();
      ends.clear();
      for (const { answer } of queue.splice(0)) {
        answer.resolve(unknown(CLOSED));
      }
      gone.resolve(unknown(CLOSED));
    },
  };
}
