import {
  type DocumentChange,
  getInternalDocumentChangeRecords,
} from '../../core/change/document-change';
import {
  type DocumentIndex,
  NO_NODES,
  type NodeList,
  rootNodesOf,
} from '../../core/change/document-index';
import { isFrozenWithRoots, visitRootNames } from '../../core/change/lazy-root';
import type { JsonEditorValue } from '../../core/change/tokens';
import { EditorMissingReferenceError } from '../../core/missing-reference';
import {
  getRecordCount,
  getRecordEntries,
  getRecordIds,
  getRecordSetTransition,
  getRecordSetVersion,
  getRecordText,
  getRecordsWithPrefix,
  getValueRecords,
  hasRecord,
  hasRecordWithPrefix,
  type RecordOps,
  type RecordSetTransition,
  type RecordSetVersion,
  type RecordStore,
} from '../../core/record-store';
import type { EditorDocumentRecords } from '../../interfaces/editor';
import { getDefined } from '../../internal/get-defined';
import { rootOf } from '../ledger/roots';
import { countLedgerWork } from '../ledger/work';
import { type IsLanded, splitHistoryOf } from '../tree/layers';
import {
  type AuthoredMark,
  AuthoredMarkError,
  type MarkBase,
  moveOf,
  readAuthoredMarks,
  readRestsOn,
} from '../tree/marks';
import type { AuthoredOutcome } from '../types';
import { isEditingChange } from './editing';
import {
  CONTEXTS,
  type ContextRecord,
  EVENTS,
  type EventRecord,
  changeVerdictProbeOf,
  contextIdOf,
  contextRecordOf,
  incarnationOf,
  incarnationOfLink,
  incarnationTokenOf,
  linkOf,
  LANDED,
  META,
  parseContext,
  parseEvent,
  parseLanded,
  parseMeta,
  parseReserve,
  parseVerdict,
  RESERVES,
  type ReserveRecord,
  type Verdict,
  VERDICTS,
  verdictIncarnationsOf,
  verdictProbeOf,
} from './records';

export type EventFrontier = Readonly<{
  maxClocks: Readonly<Record<string, number>>;
  maxLamport: number;
}>;

export type ReviewFacts = Readonly<{
  allEvents: () => ReadonlyMap<string, EventRecord>;
  completedJoin: (link: string) => boolean;
  contexts: ContextLookup['contexts'];
  eventFrontier: () => EventFrontier;
  eventOf: (incarnation: string) => EventRecord | null;
  happenedBefore: (
    earlier: Pick<MarkBase, 'at' | 'change' | 'inc'>,
    later: Pick<MarkBase, 'at' | 'change' | 'inc'>
  ) => boolean;
  hasEvents: boolean;
  maxClockOf: (author: string) => number;
  maxLamport: () => number;
  maxLamportForVv: (
    vv: Readonly<Record<string, number>>,
    selfAuthor?: string,
    selfClock?: number
  ) => number;
  verdictOrderOf: (incarnation: string) => number | undefined;
  verdictOf: (
    change: string,
    incarnation?: string
  ) => Exclude<AuthoredOutcome, 'pending'> | null;
  /** Whether any verdict is stored. */
  hasVerdicts: boolean;
  /** Whether a verdict, or one with `verdict`, names `incarnation`. */
  hasVerdict: (incarnation: string, verdict?: Verdict) => boolean;
  insertedIncarnations: () => Readonly<{
    has: (incarnation: string) => boolean;
  }>;
  landed: IsLanded;
  /** The spare blocks stored for `root`'s own content. */
  reserves: (root: string) => readonly ReserveRecord[];
}>;

/** Where context records are read from: a document's, or a recording's that adds to them. */
export type ContextLookup = Readonly<{
  contexts: Readonly<{
    get: (ctx: string) => ContextRecord | undefined;
    has: (ctx: string) => boolean;
  }>;
}>;

type Roots = Readonly<Record<string, readonly unknown[]>>;

type Value = Readonly<{
  children: readonly unknown[];
  records?: EditorDocumentRecords;
  roots?: Roots;
}>;

const EMPTY: readonly unknown[] = Object.freeze([]);

// Parsed contexts by id, each checked against its stored text before reuse.
// A context's id hashes its content, so one entry serves every version and
// document that holds it.
const PARSED = new Map<
  string,
  Readonly<{ json: string; record: ContextRecord }>
>();
const PARSED_LIMIT = 1 << 15;

const readContext = (
  store: RecordStore,
  ctx: string
): ContextRecord | undefined => {
  const json = getRecordText(store, CONTEXTS, ctx);

  if (json === undefined) return undefined;

  const cached = PARSED.get(ctx);

  if (cached?.json === json) return cached.record;

  const record = parseContext(ctx, json);

  if (!record) {
    throw new AuthoredMarkError(`Review context ${ctx} is malformed.`, []);
  }
  if (PARSED.size >= PARSED_LIMIT) {
    PARSED.delete(PARSED.keys().next().value as string);
  }
  PARSED.set(ctx, { json, record });

  return record;
};

const missingBase = (ctx: string, base: string) =>
  new AuthoredMarkError(
    `Review context ${ctx} rests on missing context ${base}.`,
    [],
    { cause: new EditorMissingReferenceError(base) }
  );

const assertContentId = (record: ContextRecord) => {
  if (record.ctx !== contextIdOf(record.base, record.member)) {
    throw new AuthoredMarkError(
      `Review context ${record.ctx} does not match its content.`,
      []
    );
  }
};

// A content id makes a cycle a hash collision, and FNV-1a preimages can be
// computed, so a peer could forge one; every chain must reach a root context.
const assertChainEnds = (
  record: ContextRecord,
  get: (ctx: string) => ContextRecord | undefined,
  ended: Set<string>
) => {
  const walked = new Set<string>();
  let current: ContextRecord | undefined = record;

  while (current && !ended.has(current.ctx)) {
    if (walked.has(current.ctx)) {
      throw new AuthoredMarkError(
        `Review context ${record.ctx} rests on itself.`,
        []
      );
    }
    walked.add(current.ctx);
    if (current.base === null) break;

    const base = get(current.base);

    if (!base) throw missingBase(current.ctx, current.base);
    current = base;
  }
  for (const ctx of walked) ended.add(ctx);
};

// The record sets whose records each stand alone, checked one by one.
const PARSERS: ReadonlyArray<
  readonly [
    set: string,
    name: string,
    parse: (id: string, json: string) => unknown,
  ]
> = [
  [EVENTS, 'event', parseEvent],
  [VERDICTS, 'verdict', parseVerdict],
  [LANDED, 'landed write', parseLanded],
  [META, 'metadata', parseMeta],
  [RESERVES, 'spare block', parseReserve],
];

const assertParsed = (
  name: string,
  parse: (id: string, json: string) => unknown,
  id: string,
  json: string
) => {
  if (!parse(id, json)) {
    throw new AuthoredMarkError(`Review ${name} ${id} is malformed.`, []);
  }
};

/**
 * Check the review records `ops` writes into `store`, the records after them.
 * A stored context was checked when it was written, so a chain walk stops at
 * the first context this write did not add.
 */
export const assertRecordWrites = (store: RecordStore, ops: RecordOps) => {
  const contexts = ops.get(CONTEXTS);

  if (contexts) {
    const written = new Map<string, ContextRecord>();

    for (const [ctx, json] of contexts) {
      if (json === null) continue;

      const record = parseContext(ctx, json);

      if (!record) {
        throw new AuthoredMarkError(`Review context ${ctx} is malformed.`, []);
      }
      written.set(ctx, record);
    }

    const ended = new Set<string>();
    const get = (ctx: string) => {
      const record = written.get(ctx);

      if (record) return record;
      if (hasRecord(store, CONTEXTS, ctx)) ended.add(ctx);

      return readContext(store, ctx);
    };

    for (const record of written.values()) {
      assertChainEnds(record, get, ended);
    }
    written.forEach(assertContentId);

    const dropped = new Set(
      [...contexts].flatMap(([ctx, json]) => (json === null ? [ctx] : []))
    );

    if (dropped.size > 0) {
      for (const ctx of getRecordIds(store, CONTEXTS)) {
        const base = readContext(store, ctx)?.base;

        if (base != null && dropped.has(base)) {
          throw new AuthoredMarkError(
            `Review context ${base} was dropped while context ${ctx} rests on it.`,
            []
          );
        }
      }
    }
  }
  for (const [set, name, parse] of PARSERS) {
    for (const [id, json] of ops.get(set) ?? []) {
      if (json !== null) assertParsed(name, parse, id, json);
    }
  }
};

/** Check every review record `store` holds, as a load does once. */
export const assertRecordStore = (store: RecordStore) => {
  const ended = new Set<string>();
  const get = (ctx: string) => readContext(store, ctx);

  const records = [...getRecordIds(store, CONTEXTS)].map((ctx) =>
    getRecordDefined(get(ctx))
  );

  for (const record of records) assertChainEnds(record, get, ended);
  records.forEach(assertContentId);
  for (const [set, name, parse] of PARSERS) {
    for (const [id, json] of getRecordEntries(store, set)) {
      assertParsed(name, parse, id, json);
    }
  }
};

const getRecordDefined = (record: ContextRecord | undefined) => {
  if (!record) throw new Error('A listed context has no record.');

  return record;
};

type RecordFacts = Omit<ReviewFacts, 'insertedIncarnations'>;

const RECORD_FACTS = new WeakMap<object, RecordFacts>();

const EMPTY_EVENTS: ReadonlyMap<string, EventRecord> = new Map();

const EMPTY_EVENT_FRONTIER: EventFrontier = Object.freeze({
  maxClocks: Object.freeze({}),
  maxLamport: 0,
});

const EVENT_FRONTIERS = new WeakMap<object, EventFrontier>();

const advanceFrontierWithWrites = (
  base: EventFrontier,
  writes: ReadonlyMap<string, string | null>
): EventFrontier | null => {
  let { maxLamport } = base;
  let clocks: Record<string, number> | null = null;

  for (const [id, json] of writes) {
    if (json === null) return null;

    const event = parseEvent(id, json);

    if (!event) continue;
    if (event.lamport > maxLamport) maxLamport = event.lamport;
    for (const [seenScope, seenClock] of Object.entries(event.vv)) {
      const current = (clocks ?? base.maxClocks)[seenScope] ?? 0;

      if (seenClock > current) {
        clocks ??= { ...base.maxClocks };
        clocks[seenScope] = seenClock;
      }
    }
  }

  if (clocks === null && maxLamport === base.maxLamport) return base;

  return Object.freeze({
    maxClocks: clocks ? Object.freeze(clocks) : base.maxClocks,
    maxLamport,
  });
};

const NO_RECORD_FACTS: RecordFacts = Object.freeze({
  allEvents: () => EMPTY_EVENTS,
  completedJoin: () => false,
  contexts: Object.freeze({ get: () => undefined, has: () => false }),
  eventFrontier: () => EMPTY_EVENT_FRONTIER,
  eventOf: () => null,
  happenedBefore: (earlier, later) => earlier.at <= later.at,
  hasEvents: false,
  maxClockOf: () => 0,
  maxLamport: () => 0,
  maxLamportForVv: () => 0,
  verdictOrderOf: () => undefined,
  verdictOf: () => {
    countLedgerWork('verdictLookups');

    return null;
  },
  hasVerdict: () => {
    countLedgerWork('verdictLookups');

    return false;
  },
  hasVerdicts: false,
  landed: () => false,
  reserves: () => [],
});

const recordFactsOf = (store: RecordStore): RecordFacts => {
  if (
    getRecordSetVersion(store, CONTEXTS) === null &&
    getRecordSetVersion(store, EVENTS) === null &&
    getRecordSetVersion(store, LANDED) === null &&
    getRecordSetVersion(store, RESERVES) === null &&
    getRecordSetVersion(store, VERDICTS) === null
  ) {
    return NO_RECORD_FACTS;
  }

  let facts = RECORD_FACTS.get(store);

  if (!facts) {
    const hasVerdict = (incarnation: string, verdict?: Verdict) => {
      countLedgerWork('verdictLookups');

      return hasRecordWithPrefix(
        store,
        VERDICTS,
        verdictProbeOf(incarnation, verdict)
      );
    };
    let reserves: Map<string, ReserveRecord[]> | null = null;
    let eventsMap: Map<string, EventRecord> | null = null;
    const eventCache = new Map<string, EventRecord | null>();
    const completed = new Map<string, boolean>();
    const eventsVersion = getRecordSetVersion(store, EVENTS);
    const hasEvents = eventsVersion !== null;

    const eventOf = (incarnation: string): EventRecord | null => {
      if (!hasEvents) return null;
      if (eventCache.has(incarnation)) {
        return eventCache.get(incarnation) ?? null;
      }

      const json = getRecordText(store, EVENTS, incarnation);
      const parsed = json === undefined ? null : parseEvent(incarnation, json);

      eventCache.set(incarnation, parsed);

      return parsed;
    };

    const allEvents = (): ReadonlyMap<string, EventRecord> => {
      if (!hasEvents) return EMPTY_EVENTS;
      if (!eventsMap) {
        eventsMap = new Map();
        for (const [id, json] of getRecordEntries(store, EVENTS)) {
          const parsed = parseEvent(id, json);

          if (parsed) {
            eventsMap.set(id, parsed);
            eventCache.set(id, parsed);
          }
        }
      }

      return eventsMap;
    };

    const eventFrontier = (): EventFrontier => {
      if (!eventsVersion) return EMPTY_EVENT_FRONTIER;

      const cached = EVENT_FRONTIERS.get(eventsVersion);

      if (cached) return cached;

      const chain: Array<
        Readonly<{
          transition: RecordSetTransition;
          version: NonNullable<RecordSetVersion>;
        }>
      > = [];
      let cursor: RecordSetVersion = eventsVersion;
      let baseFrontier: EventFrontier | null = null;
      const limit = getRecordCount(store, EVENTS);

      while (cursor && chain.length <= limit) {
        const hit = EVENT_FRONTIERS.get(cursor);

        if (hit) {
          baseFrontier = hit;
          break;
        }

        const transition = getRecordSetTransition(cursor);

        if (!transition) break;
        chain.push({ transition, version: cursor });
        cursor = transition.before;
      }
      if (cursor === null) baseFrontier = EMPTY_EVENT_FRONTIER;

      if (baseFrontier) {
        let current: EventFrontier | null = baseFrontier;

        for (let index = chain.length - 1; index >= 0; index -= 1) {
          const { transition, version } = chain[index];

          current = advanceFrontierWithWrites(current, transition.writes);
          if (!current) break;
          EVENT_FRONTIERS.set(version, current);
        }
        if (current) return current;
      }

      let highestLamport = 0;
      const clocks: Record<string, number> = {};

      for (const event of allEvents().values()) {
        if (event.lamport > highestLamport) highestLamport = event.lamport;
        for (const [seenScope, seenClock] of Object.entries(event.vv)) {
          if (seenClock > (clocks[seenScope] ?? 0)) {
            clocks[seenScope] = seenClock;
          }
        }
      }

      const computed: EventFrontier = Object.freeze({
        maxClocks: Object.freeze(clocks),
        maxLamport: highestLamport,
      });

      EVENT_FRONTIERS.set(eventsVersion, computed);

      return computed;
    };

    const maxClockOf = (scope: string) => eventFrontier().maxClocks[scope] ?? 0;

    const maxLamport = () => eventFrontier().maxLamport;

    const maxLamportForVv = (
      vv: Readonly<Record<string, number>>,
      selfScope?: string,
      selfClock?: number
    ) => {
      if (!hasEvents) return 0;

      let max = 0;

      for (const event of allEvents().values()) {
        const seen =
          selfScope !== undefined && event.scope === selfScope
            ? event.clock < (selfClock ?? 0)
            : (vv[event.scope] ?? 0) >= event.clock;

        if (seen && event.lamport > max) {
          max = event.lamport;
        }
      }

      return max;
    };

    const verdictOrderOf = (incarnation: string): number | undefined => {
      if (getRecordCount(store, VERDICTS) === 0) return undefined;

      let max: number | undefined;

      for (const [id, json] of getRecordsWithPrefix(
        store,
        VERDICTS,
        verdictProbeOf(incarnation)
      )) {
        const record = parseVerdict(id, json);

        if (
          record?.order !== undefined &&
          (max === undefined || record.order > max)
        ) {
          max = record.order;
        }
      }

      return max;
    };

    const happenedBefore = (
      earlier: Pick<MarkBase, 'at' | 'change' | 'inc'>,
      later: Pick<MarkBase, 'at' | 'change' | 'inc'>
    ) => {
      const earlierEvent = eventOf(incarnationOf(earlier));
      const laterEvent = eventOf(incarnationOf(later));

      if (earlierEvent && laterEvent) {
        return (laterEvent.vv[earlierEvent.scope] ?? 0) >= earlierEvent.clock;
      }
      if (!earlierEvent && laterEvent) return true;
      if (earlierEvent && !laterEvent) return false;

      return earlier.at <= later.at;
    };

    facts = Object.freeze({
      allEvents,
      // Reads only the accepts of the link's incarnation, so a keystroke's
      // work does not grow with the decided history.
      completedJoin: (link: string) => {
        let found = completed.get(link);

        if (found === undefined) {
          found = false;
          for (const [id, json] of getRecordsWithPrefix(
            store,
            VERDICTS,
            verdictProbeOf(incarnationOfLink(link), 'accept')
          )) {
            const record = parseVerdict(id, json);

            if (
              record?.completed?.some(
                (key) => linkOf({ ...record.member, key }) === link
              )
            ) {
              found = true;
              break;
            }
          }
          completed.set(link, found);
        }

        return found;
      },
      contexts: Object.freeze({
        get: (ctx: string) => readContext(store, ctx),
        has: (ctx: string) => hasRecord(store, CONTEXTS, ctx),
      }),
      eventFrontier,
      eventOf,
      happenedBefore,
      hasEvents,
      maxClockOf,
      maxLamport,
      maxLamportForVv,
      verdictOrderOf,
      verdictOf: (change: string, incarnation?: string) => {
        countLedgerWork('verdictLookups');

        let latestHasOrder = false;
        let latest = Number.NEGATIVE_INFINITY;
        const verdicts = new Set<Verdict>();

        for (const [id, json] of getRecordsWithPrefix(
          store,
          VERDICTS,
          changeVerdictProbeOf(change)
        )) {
          const record = parseVerdict(id, json);

          if (!record) continue;
          if (incarnation !== undefined) {
            if (incarnationTokenOf(record.member) !== incarnation) continue;
            verdicts.add(record.verdict);
            continue;
          }

          const logical =
            record.order ?? eventOf(incarnationOf(record.member))?.lamport;
          const hasOrder = logical !== undefined;
          const rank = hasOrder ? logical : record.member.at;

          if (latestHasOrder && !hasOrder) continue;
          if ((!latestHasOrder && hasOrder) || rank > latest) {
            latestHasOrder = hasOrder;
            latest = rank;
            verdicts.clear();
          } else if (rank < latest) {
            continue;
          }
          verdicts.add(record.verdict);
        }

        if (verdicts.size === 0) return null;
        if (verdicts.size > 1) return 'contested';

        return verdicts.has('accept') ? 'accepted' : 'rejected';
      },
      hasVerdict,
      hasVerdicts: getRecordCount(store, VERDICTS) > 0,
      landed: (write: string) => {
        const json = getRecordText(store, LANDED, write);
        const member =
          json === undefined ? null : parseLanded(write, json)?.member;

        return (
          !!member &&
          (isEditingChange(member.change) ||
            hasVerdict(incarnationOf(member), 'accept'))
        );
      },
      reserves: (root: string) => {
        if (!reserves) {
          reserves = new Map();
          for (const [, json] of getRecordEntries(store, RESERVES)) {
            const record = JSON.parse(json) as ReserveRecord;

            reserves.set(record.root, [
              ...(reserves.get(record.root) ?? []),
              record,
            ]);
          }
        }

        return reserves.get(root) ?? [];
      },
    });
    RECORD_FACTS.set(store, facts);
  }

  return facts;
};

export const contentRootsOf = <T>(
  value: Readonly<{
    children: readonly T[];
    roots?: Readonly<Record<string, readonly T[]>>;
  }>
) =>
  new Map<string, NodeList<T>>([
    ['main', rootNodesOf(value, 'children')],
    ...visitRootNames(value.roots).map(
      (root) => [root, rootNodesOf(value.roots ?? {}, root)] as const
    ),
  ]);

const contentOf = (value: Value) => [...contentRootsOf(value).values()];

const carriedInsertions = (
  node: unknown,
  lookup: ContextLookup,
  carry: (incarnation: string) => void
) => {
  if ((node as { text?: unknown }).text === '') return;

  const contexts = readRestsOn(node);
  const carried = contexts.length === 0 ? null : new Set<string>();
  const once = (incarnation: string) => {
    if (carried?.has(incarnation)) return;
    carried?.add(incarnation);
    carry(incarnation);
  };

  for (const mark of readAuthoredMarks(node)) {
    if (mark.kind === 'insert') once(incarnationOf(mark));
  }
  for (const { ctx } of contexts) {
    for (const member of membersIn(lookup, ctx)) once(incarnationOf(member));
  }
};

const DOCUMENT_FACTS = new WeakMap<
  NodeList<unknown>,
  Readonly<{
    content: ReadonlyArray<NodeList<unknown>>;
    facts: ReviewFacts;
    records: RecordFacts;
  }>
>();

const FROZEN_FACTS = new WeakMap<
  object,
  Readonly<{ facts: ReviewFacts; records: RecordFacts }>
>();

export const factsOf = (value: Value): ReviewFacts => {
  const records = recordFactsOf(getValueRecords(value));
  const known = FROZEN_FACTS.get(value);

  if (known?.records === records) return known.facts;

  const content = contentOf(value);
  const main = getDefined(content[0]);
  const cached = DOCUMENT_FACTS.get(main);

  if (
    cached &&
    cached.content.length === content.length &&
    cached.content.every((children, index) => children === content[index]) &&
    cached.records === records
  ) {
    if (isFrozenWithRoots(value)) {
      FROZEN_FACTS.set(value, { facts: cached.facts, records });
    }

    return cached.facts;
  }

  countLedgerWork('documentFacts');

  let inserted: IncarnationCounts | null = null;
  // Admission keeps each admitted document's counts, so this reads them
  // instead of the document.
  const facts: ReviewFacts = Object.freeze({
    ...records,
    insertedIncarnations: () => (inserted ??= insertionsOf(value).counts),
  });

  DOCUMENT_FACTS.set(main, { content, facts, records });
  if (isFrozenWithRoots(value)) FROZEN_FACTS.set(value, { facts, records });

  return facts;
};

export const NO_FACTS: ReviewFacts = factsOf({ children: EMPTY });

export type NodesPerIncarnation = ReadonlyMap<string, number>;

type Undo = Readonly<{
  next: IncarnationCounts;
  undo: ReadonlyArray<readonly [string, number | undefined]>;
}>;

/**
 * How many nodes carry each incarnation's insertion, in one version of a
 * document. Versions share one map: the version read last holds it, and every
 * other holds the writes that turn the version it points to back into itself,
 * so admitting a commit costs the counts it changed, not every count.
 */
export class IncarnationCounts {
  private state: Map<string, number> | Undo;

  private constructor(state: Map<string, number> | Undo) {
    this.state = state;
  }

  static of(counts: Map<string, number>) {
    return new IncarnationCounts(counts);
  }

  get(incarnation: string) {
    return this.counts().get(incarnation);
  }

  has(incarnation: string) {
    return this.counts().has(incarnation);
  }

  /** A version with each of `writes` set, or deleted where it is undefined. */
  with(writes: ReadonlyMap<string, number | undefined>) {
    const counts = this.counts();
    const next = new IncarnationCounts(counts);
    const undo: Array<readonly [string, number | undefined]> = [];

    for (const [incarnation, count] of writes) {
      undo.push([incarnation, counts.get(incarnation)]);
      if (count === undefined) counts.delete(incarnation);
      else counts.set(incarnation, count);
    }
    countLedgerWork('insertionCounts', writes.size);
    this.state = { next, undo };

    return next;
  }

  private counts(): Map<string, number> {
    const path: IncarnationCounts[] = [this];

    for (
      let { state } = this;
      !(state instanceof Map);
      { state } = state.next
    ) {
      path.push(state.next);
    }

    const counts = getDefined(path.at(-1)).state as Map<string, number>;

    for (let at = path.length - 2; at >= 0; at -= 1) {
      const version = getDefined(path[at]);
      const holder = getDefined(path[at + 1]);
      const { undo } = version.state as Undo;
      const redo = undo.map(
        ([incarnation]) => [incarnation, counts.get(incarnation)] as const
      );

      for (const [incarnation, count] of undo) {
        if (count === undefined) counts.delete(incarnation);
        else counts.set(incarnation, count);
      }
      countLedgerWork('insertionCounts', undo.length);
      holder.state = { next: version, undo: redo };
      version.state = counts;
    }

    return counts;
  }
}

type Insertions = Readonly<{
  counts: IncarnationCounts;
  roots: ReadonlyMap<string, NodeList<unknown>>;
}>;

const NONE: NodesPerIncarnation = new Map();
const SUMMARIES = new WeakMap<object, NodesPerIncarnation>();
const INSERTIONS = new WeakMap<NodeList<unknown>, Insertions>();

export const addCounts = (
  counts: Map<string, number>,
  added: NodesPerIncarnation,
  sign: 1 | -1
) => {
  for (const [incarnation, count] of added) {
    const now = (counts.get(incarnation) ?? 0) + sign * count;

    if (now === 0) counts.delete(incarnation);
    else counts.set(incarnation, now);
  }
};

export const insertionsIn = (
  node: unknown,
  facts: ReviewFacts
): NodesPerIncarnation => {
  if (typeof node !== 'object' || node === null) return NONE;

  const cached = SUMMARIES.get(node);

  if (cached) return cached;

  const counts = new Map<string, number>();
  const { children } = node as { children?: unknown };

  carriedInsertions(node, facts, (incarnation) =>
    counts.set(incarnation, (counts.get(incarnation) ?? 0) + 1)
  );
  if (Array.isArray(children)) {
    countLedgerWork('summaryChildren', children.length);
    for (const child of children) {
      addCounts(counts, insertionsIn(child, facts), 1);
    }
  }

  const summary = counts.size === 0 ? NONE : counts;

  SUMMARIES.set(node, summary);

  return summary;
};

const FROZEN_INSERTIONS = new WeakMap<object, Insertions>();

const rememberedInsertions = (value: Value) => {
  const known = FROZEN_INSERTIONS.get(value);

  if (known) return known;

  const roots = contentRootsOf(value);
  const cached = INSERTIONS.get(getDefined(roots.get('main')));

  if (
    !cached ||
    cached.roots.size !== roots.size ||
    [...roots].some(([root, nodes]) => cached.roots.get(root) !== nodes)
  ) {
    return null;
  }
  if (isFrozenWithRoots(value)) FROZEN_INSERTIONS.set(value, cached);

  return cached;
};

export const insertionsOf = (value: Value): Insertions => {
  const cached = rememberedInsertions(value);

  if (cached) return cached;

  const roots = contentRootsOf(value);
  const facts = factsOf(value);
  const counts = new Map<string, number>();

  for (const nodes of roots.values()) {
    nodes.forEach((node) => {
      addCounts(counts, insertionsIn(node, facts), 1);
    });
  }

  return rememberInsertions(value, IncarnationCounts.of(counts));
};

export const rememberInsertions = (
  value: Value,
  counts: IncarnationCounts
): Insertions => {
  const insertions = { counts, roots: contentRootsOf(value) };

  INSERTIONS.set(getDefined(insertions.roots.get('main')), insertions);
  if (isFrozenWithRoots(value)) FROZEN_INSERTIONS.set(value, insertions);

  return insertions;
};

export const primeInsertions = (value: Value) => {
  insertionsOf(value);
};

export const changedChildrenOf = (
  change: DocumentChange,
  root: string,
  before: JsonEditorValue,
  after: DocumentIndex
): ReadonlyArray<readonly [number, number, number, number]> => {
  if (change.createRoots.has(root) || change.deleteRoots.has(root)) {
    return [
      [
        0,
        change.createRoots.has(root) ? 0 : rootOf(before, root).size,
        0,
        after.size,
      ],
    ];
  }

  return rootOf(before, root).changedChildren(after);
};

const DECIDED = new WeakMap<object, WeakMap<object, readonly string[]>>();

/**
 * The incarnations a commit from `before` to `after` decides: each one a
 * verdict `change` writes names, and each one a verdict names whose insertion
 * count changed sign, since `outcomeOf` reads that count for a rejected
 * format or deletion. It counts from the children `change` replaced and
 * remembers `after`'s counts, so admission reads them and a second call for
 * the same commit reads this one's result.
 */
export const decidedIn = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  change: DocumentChange,
  indexOf: (root: string) => DocumentIndex
): readonly string[] => {
  const known = DECIDED.get(after)?.get(before);

  if (known) return known;

  const previous = insertionsOf(before);
  const roots = contentRootsOf(after);
  const beforeFacts = factsOf(before);
  const facts = factsOf(after);
  const added = new Map<string, number>();

  for (const root of new Set([...previous.roots.keys(), ...roots.keys()])) {
    const old = previous.roots.get(root) ?? NO_NODES;
    const next = roots.get(root) ?? NO_NODES;

    if (old === next) continue;
    for (const [fromBefore, toBefore, from, to] of changedChildrenOf(
      change,
      root,
      before,
      indexOf(root)
    )) {
      for (const node of old.slice(fromBefore, toBefore)) {
        addCounts(added, insertionsIn(node, beforeFacts), -1);
      }
      for (const node of next.slice(from, to)) {
        addCounts(added, insertionsIn(node, facts), 1);
      }
    }
  }

  const writes = new Map<string, number | undefined>();
  const flipped: string[] = [];

  for (const [incarnation, count] of added) {
    const was = previous.counts.get(incarnation) ?? 0;
    const now = was + count;

    writes.set(incarnation, now === 0 ? undefined : now);
    // A replaced block takes its insertions away and back, so only an
    // incarnation whose count changed sign across the commit flipped.
    if (was > 0 !== now > 0 && facts.hasVerdict(incarnation)) {
      flipped.push(incarnation);
    }
  }
  if (!rememberedInsertions(after)) {
    rememberInsertions(after, previous.counts.with(writes));
  }

  const decided = [
    ...verdictIncarnationsOf(
      getInternalDocumentChangeRecords(change).get(VERDICTS)?.keys() ?? []
    ),
    ...flipped,
  ];

  DECIDED.set(after, new WeakMap([[before, decided]]));

  return decided;
};

const MEMBERS = new WeakMap<ContextRecord, readonly MarkBase[]>();

/** The members `ctx` lists, outer to inner. */
export const membersOf = (
  facts: ReviewFacts,
  ctx: string
): readonly MarkBase[] => membersIn(facts, ctx);

const membersIn = (facts: ContextLookup, ctx: string): readonly MarkBase[] => {
  const record = facts.contexts.get(ctx);

  if (!record) {
    throw new AuthoredMarkError(`Review context ${ctx} is missing.`, [], {
      cause: new EditorMissingReferenceError(ctx),
    });
  }

  let members = MEMBERS.get(record);

  if (!members) {
    const chain: MarkBase[] = [];

    for (
      let current: ContextRecord | undefined = record;
      current;
      current =
        current.base === null ? undefined : facts.contexts.get(current.base)
    ) {
      countLedgerWork('contextHops');
      chain.push(current.member);
    }
    members = Object.freeze(chain.reverse());
    MEMBERS.set(record, members);
  }

  return members;
};

/** The context that lists `members`, outer to inner, and the records to add for it. */
export const contextFor = (
  facts: ContextLookup,
  members: readonly MarkBase[]
): Readonly<{ ctx: string | null; records: readonly ContextRecord[] }> => {
  const records: ContextRecord[] = [];
  let ctx: string | null = null;

  for (const member of members) {
    const record = contextRecordOf(ctx, member);

    if (!facts.contexts.has(record.ctx)) {
      countLedgerWork('contextsMinted');
      records.push(record);
    }
    ({ ctx } = record);
  }

  return { ctx, records };
};

const SETTLED_BY_REJECT: ReadonlySet<AuthoredMark['kind']> = new Set([
  'delete',
  'format',
]);
const REJECTION_OUTRANKS_ACCEPT: ReadonlySet<AuthoredMark['kind']> = new Set([
  'join',
  'joined',
]);

export const outcomeOf = (
  facts: ReviewFacts,
  mark: AuthoredMark
): 'accept' | 'pending' | 'reject' => {
  if (isEditingChange(mark.change)) return 'accept';

  const key = incarnationOf(mark);

  if (!facts.hasVerdict(key)) return 'pending';
  const isMove = moveOf(mark) !== undefined;

  if (
    (REJECTION_OUTRANKS_ACCEPT.has(mark.kind) || isMove) &&
    facts.hasVerdict(key, 'reject')
  ) {
    return 'reject';
  }
  if (facts.hasVerdict(key, 'accept')) return 'accept';

  const replacementPending = facts.insertedIncarnations().has(key);

  return SETTLED_BY_REJECT.has(mark.kind) && !replacementPending
    ? 'reject'
    : 'pending';
};

const INSERTS = new WeakMap<MarkBase, AuthoredMark>();

const insertOf = (member: MarkBase): AuthoredMark => {
  let mark = INSERTS.get(member);

  if (!mark) {
    mark = Object.freeze({ ...member, kind: 'insert' as const });
    INSERTS.set(member, mark);
  }

  return mark;
};

const NO_CLAIMS: readonly AuthoredMark[] = Object.freeze([]);

/** The insertions the context `ctx` carries, its bases' included. */
export const contextInsertsOf = (
  facts: ContextLookup,
  ctx: string
): readonly AuthoredMark[] => membersIn(facts, ctx).map(insertOf);

/** The members of a node's context it holds no own insertion of. */
export const contextClaimsOf = (
  node: unknown,
  facts: ContextLookup
): readonly AuthoredMark[] => {
  const claims = readAuthoredMarks(node);
  const contexts = readRestsOn(node);

  if (contexts.length === 0) return NO_CLAIMS;

  const inserted = new Set(
    claims.flatMap((mark) =>
      mark.kind === 'insert' ? [incarnationOf(mark)] : []
    )
  );
  const members = contexts.flatMap(({ ctx }) =>
    membersIn(facts, ctx).filter((member) => {
      const key = incarnationOf(member);

      if (inserted.has(key)) return false;
      inserted.add(key);

      return true;
    })
  );

  return members.map(insertOf);
};

const CLAIMS = new WeakMap<
  object,
  Readonly<{ claims: readonly AuthoredMark[]; records: readonly unknown[] }>
>();

/** A node's claims, its context's members first as insertions, decided or not. */
export const claimsOf = (
  node: unknown,
  facts: ContextLookup
): readonly AuthoredMark[] => {
  const contexts = readRestsOn(node);

  if (contexts.length === 0) return readAuthoredMarks(node);

  const records = contexts.map(({ ctx }) => facts.contexts.get(ctx));
  const cached = CLAIMS.get(node as object);

  if (
    cached &&
    cached.records.length === records.length &&
    cached.records.every((record, index) => record === records[index])
  ) {
    return cached.claims;
  }

  const claims = Object.freeze([
    ...contextClaimsOf(node, facts),
    ...readAuthoredMarks(node),
  ]);

  CLAIMS.set(node as object, { claims, records });

  return claims;
};

export const holdsBase = (
  nodes: readonly unknown[],
  base: MarkBase,
  facts: ContextLookup
) => {
  const incarnation = incarnationOf(base);

  return nodes.some((node) =>
    claimsOf(node, facts).some(
      (claim) =>
        claim.author === base.author && incarnationOf(claim) === incarnation
    )
  );
};

export const marksOf = (
  node: unknown,
  facts: ReviewFacts
): readonly AuthoredMark[] => {
  const claims = claimsOf(node, facts);

  return !facts.hasVerdicts &&
    !claims.some((mark) => isEditingChange(mark.change))
    ? claims
    : claims.filter((mark) => outcomeOf(facts, mark) === 'pending');
};

/**
 * A node's claims a decision still acts on: the pending ones and the accepted
 * ones still stored, which are Editing's claims and structure whose landing
 * waited. Only a rejection settles a claim away, and not in a split's
 * history, which `decideKey` reads whole.
 */
export const standingClaimsOf = (
  node: unknown,
  facts: ReviewFacts,
  lookup: ContextLookup
): readonly AuthoredMark[] => {
  const claims = claimsOf(node, lookup);

  if (!facts.hasVerdicts) return claims;

  const history = splitHistoryOf(claims);

  return claims.filter(
    (mark) =>
      !isCompletedJoin(facts, mark) &&
      (history.has(mark) || outcomeOf(facts, mark) !== 'reject')
  );
};

export const isCompletedJoin = (facts: ReviewFacts, mark: AuthoredMark) =>
  mark.kind === 'join' &&
  mark.key !== undefined &&
  facts.completedJoin(linkOf(mark));

export const isAccepted = (
  facts: ReviewFacts,
  member: Pick<MarkBase, 'at' | 'change' | 'inc'>
) =>
  isEditingChange(member.change) ||
  (facts.hasVerdicts && facts.hasVerdict(incarnationOf(member), 'accept'));

export const isRejected = (facts: ReviewFacts, mark: AuthoredMark) =>
  facts.hasVerdicts && outcomeOf(facts, mark) === 'reject';

/**
 * Whether `mark` is a join set aside, which lands nowhere and waits on
 * nothing: one an accept completed, or one an undo or a late update brought
 * back while its change's rejection stands. A storing resolve and settle keep
 * it where it sits, so once its verdict goes it is pending again.
 */
export const isJoinAside = (facts: ReviewFacts, mark: AuthoredMark) =>
  isCompletedJoin(facts, mark) ||
  (mark.kind === 'join' && isRejected(facts, mark));

export const undecided = (facts: ReviewFacts, mark: AuthoredMark) =>
  !isAccepted(facts, mark) && !isRejected(facts, mark);

export const keepsPending = (facts: ReviewFacts, mark: AuthoredMark) =>
  mark.kind === 'join' ? !isJoinAside(facts, mark) : undecided(facts, mark);

export const isSettledDeletion = (node: unknown, facts: ReviewFacts) =>
  readAuthoredMarks(node).some(
    (mark) => mark.kind === 'delete' && isAccepted(facts, mark)
  );
