import { isRecord } from '../../core/change/json';
import { copyFields } from '../../core/change/lazy-root';
import { canonicalJsonKey } from '../../core/change/transform';
import type { ConstructionSlot } from '../../core/content-completion';
import { definePlugin } from '../../core/plugin';
import {
  canonicalRecordJson,
  getRecordEntries,
  getRecordText,
  NO_RECORD_OPS,
  type RecordOps,
  type RecordStore,
  withValueRecords,
} from '../../core/record-store';
import { hashSchemaIdentityString } from '../../core/schema-compiler';
import { isEditorJsonValue } from '../../core/value-codec';
import type { Element } from '../../interfaces/element';
import type { EditorJsonObject } from '../../interfaces/json';
import { isReserveNode, isReserveSlot, type MarkBase } from '../tree/marks';
import { isEditingChange } from './editing';

export const CONTEXTS = 'authored-contexts';
export const EVENTS = 'authored-events';
export const LANDED = 'authored-landed';
export const META = 'authored-meta';
export const RESERVES = 'authored-reserves';
export const VERDICTS = 'authored-verdicts';

/**
 * One incarnation's key, the JSON text of its change and its `inc`, or of its
 * change and its time when it has no `inc`. JSON keeps an `inc` apart from a
 * time and one change's key from another's.
 */
export const incarnationOf = ({
  at,
  change,
  inc,
}: Pick<MarkBase, 'at' | 'change' | 'inc'>) =>
  JSON.stringify(inc === undefined ? [change, at] : [change, inc]);

/** Opaque per-change incarnation token safe for external persistence and APIs. */
export const incarnationTokenOf = ({
  at,
  inc,
}: Pick<MarkBase, 'at' | 'inc'>): string =>
  inc === undefined ? `at:${at}` : `inc:${inc}`;

export const linkOf = (
  join: Pick<MarkBase, 'at' | 'change' | 'inc'> & Readonly<{ key?: string }>
) =>
  join.key === undefined
    ? incarnationOf(join)
    : JSON.stringify(
        join.inc === undefined
          ? [join.change, join.at, join.key]
          : [join.change, join.inc, join.key]
      );

export const splitLinkOf = (mark: MarkBase & Readonly<{ key: string }>) =>
  JSON.stringify([mark.author, linkOf(mark)]);

export const incarnationOfLink = (link: string) =>
  JSON.stringify((JSON.parse(link) as unknown[]).slice(0, 2));

export const changeOfLink = (link: string) => (JSON.parse(link) as [string])[0];

/** Immutable: rests on the members of `base`, then on `member`. */
export type ContextRecord = Readonly<{
  base: string | null;
  ctx: string;
  member: MarkBase;
}>;

export type Verdict = 'accept' | 'reject';

export type VerdictRecord = Readonly<{
  /** Join keys completed by this decision; history can restore them dormant. */
  completed?: readonly string[];
  /** A token minted per decision, so two peers' decisions get two keys. */
  decision: string;
  member: Pick<MarkBase, 'at' | 'change' | 'inc'>;
  /** Logical causal clock of the decided incarnation, when recorded. */
  order?: number;
  verdict: Verdict;
}>;

/**
 * Causal order metadata for one change incarnation, stored once per
 * incarnation (immutable and append-only) so join/delete/prefix resolution
 * never depends on wall clocks. `vv` holds the per-scope logical clock
 * frontier observed at record time, and `lamport` gives a strictly increasing
 * causal clock.
 */
export type EventRecord = Readonly<{
  author: string;
  clock: number;
  id: string;
  lamport: number;
  member: Pick<MarkBase, 'at' | 'change' | 'inc'>;
  scope: string;
  vv: Readonly<Record<string, number>>;
}>;

export const eventIdOf = (member: Pick<MarkBase, 'at' | 'change' | 'inc'>) =>
  incarnationOf(member);

export const eventRecordOf = ({
  author,
  clock,
  lamport,
  member,
  scope,
  vv,
}: Omit<EventRecord, 'id'>): EventRecord => {
  const cleanMember: Pick<MarkBase, 'at' | 'change' | 'inc'> = Object.freeze(
    member.inc === undefined
      ? { at: member.at, change: member.change }
      : { at: member.at, change: member.change, inc: member.inc }
  );
  const sortedVv: Record<string, number> = {};

  for (const key of Object.keys(vv).sort()) {
    sortedVv[key] = vv[key];
  }

  return Object.freeze({
    author,
    clock,
    id: eventIdOf(cleanMember),
    lamport,
    member: cleanMember,
    scope,
    vv: Object.freeze(sortedVv),
  });
};

/**
 * A format write that stands after its tags leave the key: an Editing write
 * over pending tags, or a Suggesting write a decision accepted and removed.
 * It counts only while its member is accepted, so undoing a decision voids it.
 */
export type LandedRecord = Readonly<{
  member: Pick<MarkBase, 'at' | 'change' | 'inc'>;
  write: string;
}>;

export const landedOf = ({
  at,
  change,
  id,
  inc,
}: Pick<MarkBase, 'at' | 'change' | 'inc'> & { id: string }): LandedRecord =>
  Object.freeze({
    member: Object.freeze(
      inc === undefined ? { at, change } : { at, change, inc }
    ),
    write: id,
  });

export const memberOf = ({ at, author, change, inc }: MarkBase): MarkBase =>
  Object.freeze(
    inc === undefined ? { at, author, change } : { at, author, change, inc }
  );

/** A context's id hashes its content, so peers that mint one agree on it. */
export const contextIdOf = (base: string | null, member: MarkBase) =>
  `c:${hashSchemaIdentityString(canonicalJsonKey({ base, member: memberOf(member) }))}`;

export const contextRecordOf = (
  base: string | null,
  member: MarkBase
): ContextRecord =>
  Object.freeze({
    base,
    ctx: contextIdOf(base, member),
    member: memberOf(member),
  });

// A verdict's id is the JSON text of `["v", change, inc, at, verdict,
// decision]`, with `at` null when `inc` names the incarnation, so the text
// before its verdict names its incarnation and a prefix probe finds every
// verdict on one incarnation or one change.
const verdictPrefixOf = (
  change: string,
  inc: string | null,
  at: number | null
) => `${JSON.stringify(['v', change, inc, at]).slice(0, -1)},`;

export const verdictIdOf = ({ decision, member, verdict }: VerdictRecord) =>
  `${verdictPrefixOf(
    member.change,
    member.inc ?? null,
    member.inc === undefined ? member.at : null
  )}${JSON.stringify(verdict)},${JSON.stringify(decision)}]`;

const verdictIncarnationOf = (id: string) => {
  const [, change, inc, at] = JSON.parse(id) as [
    string,
    string,
    string | null,
    number | null,
  ];

  return incarnationOf({
    at: at ?? 0,
    change,
    ...(inc === null ? {} : { inc }),
  });
};

export const verdictIncarnationsOf = (ids: Iterable<string>) => [
  ...new Set([...ids].map(verdictIncarnationOf)),
];

/** The id prefix of the verdicts on `incarnation`, or of one verdict on it. */
export const verdictProbeOf = (incarnation: string, verdict?: Verdict) => {
  const [change, which] = JSON.parse(incarnation) as [string, number | string];
  const prefix =
    typeof which === 'string'
      ? verdictPrefixOf(change, which, null)
      : verdictPrefixOf(change, null, which);

  return verdict === undefined
    ? prefix
    : `${prefix}${JSON.stringify(verdict)},`;
};

/** The id prefix of every verdict on any incarnation of `change`. */
export const changeVerdictProbeOf = (change: string) =>
  `["v",${JSON.stringify(change)},`;

const isRecordNode = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const parseMember = (node: unknown): MarkBase | null => {
  if (!isRecordNode(node)) return null;

  const { at, author, change, inc } = node;

  return typeof at === 'number' &&
    Number.isFinite(at) &&
    isText(author) &&
    isText(change) &&
    (inc === undefined || isText(inc))
    ? memberOf({ at, author, change, ...(inc === undefined ? {} : { inc }) })
    : null;
};

/** A stored context, whose id is its content hash. */
export const parseContext = (
  ctx: string,
  json: string
): ContextRecord | null => {
  const node: unknown = JSON.parse(json);

  if (!isRecordNode(node)) return null;

  const member = parseMember(node.member);
  const { base } = node;

  return member && (base === undefined || isText(base))
    ? Object.freeze({ base: base ?? null, ctx, member })
    : null;
};

/** A stored verdict, refused unless its id names its content. */
export const parseVerdict = (
  id: string,
  json: string
): VerdictRecord | null => {
  const node: unknown = JSON.parse(json);

  if (!isRecordNode(node)) return null;

  const { at, change, completed, decision, inc, order, verdict } = node;

  if (
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    !isText(change) ||
    !isText(decision) ||
    (inc !== undefined && !isText(inc)) ||
    (order !== undefined &&
      (typeof order !== 'number' ||
        !Number.isSafeInteger(order) ||
        order < 1)) ||
    (verdict !== 'accept' && verdict !== 'reject') ||
    (completed !== undefined &&
      (!Array.isArray(completed) ||
        !completed.every(isText) ||
        verdict !== 'accept'))
  ) {
    return null;
  }

  const record: VerdictRecord = Object.freeze({
    ...(Array.isArray(completed)
      ? { completed: Object.freeze(completed) }
      : {}),
    decision,
    member: Object.freeze({
      at,
      change,
      ...(inc === undefined ? {} : { inc }),
    }),
    ...(order === undefined ? {} : { order }),
    verdict,
  });

  return verdictIdOf(record) === id ? record : null;
};

const EVENT_FIELDS: ReadonlySet<string> = new Set([
  'at',
  'author',
  'change',
  'clock',
  'inc',
  'lamport',
  'scope',
  'vv',
]);

const isPositiveSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

/** A stored causal event record, refused unless its id names its incarnation. */
export const parseEvent = (id: string, json: string): EventRecord | null => {
  const node: unknown = JSON.parse(json);

  if (
    !isRecordNode(node) ||
    !Object.keys(node).every((field) => EVENT_FIELDS.has(field))
  ) {
    return null;
  }

  const { at, author, change, clock, inc, lamport, scope, vv } = node;

  if (
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    !isText(author) ||
    !isText(change) ||
    (inc !== undefined && !isText(inc)) ||
    !isPositiveSafeInt(clock) ||
    !isPositiveSafeInt(lamport) ||
    !isText(scope) ||
    !isRecordNode(vv)
  ) {
    return null;
  }

  const parsedVv: Record<string, number> = {};

  for (const [seenScope, seenClock] of Object.entries(vv)) {
    if (!isText(seenScope) || !isPositiveSafeInt(seenClock)) return null;
    parsedVv[seenScope] = seenClock;
  }

  if (parsedVv[scope] !== clock) return null;

  const record = eventRecordOf({
    author,
    clock,
    lamport,
    member: inc === undefined ? { at, change } : { at, change, inc },
    scope,
    vv: parsedVv,
  });

  return record.id === id ? record : null;
};

/** A spare block of a root's own content, as a container member holds one. */
export type ReserveRecord = MarkBase &
  Readonly<{
    built?: true;
    node: Element;
    root: string;
    slot: ConstructionSlot;
  }>;

/**
 * The JSON text of `[root, change, inc, slot]`, with `p<index>` or
 * `m<ordinal>` naming the slot. A built spare's id adds the hash of its
 * node, so a later write's spare for the same slot under the same change
 * gets an id of its own.
 */
export const reserveIdOf = ({
  built,
  change,
  inc,
  node,
  root,
  slot,
}: Pick<
  ReserveRecord,
  'built' | 'change' | 'inc' | 'node' | 'root' | 'slot'
>) =>
  JSON.stringify([
    root,
    change,
    inc ?? null,
    'prefix' in slot ? `p${slot.prefix}` : `m${slot.min}`,
    ...(built ? [`b:${hashSchemaIdentityString(canonicalJsonKey(node))}`] : []),
  ]);

export const reserveRootOf = (id: string) => (JSON.parse(id) as [string])[0];

const RESERVE_FIELDS: ReadonlySet<string> = new Set([
  'at',
  'author',
  'built',
  'change',
  'inc',
  'node',
  'root',
  'slot',
]);

/** A stored spare, refused unless its id names its root, change and slot. */
export const parseReserve = (
  id: string,
  json: string
): ReserveRecord | null => {
  const node: unknown = JSON.parse(json);

  if (!isRecordNode(node)) return null;

  const { at, author, built, change, inc, root, slot } = node;

  if (
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    !isText(author) ||
    !isText(change) ||
    (inc !== undefined && !isText(inc)) ||
    (built !== undefined && built !== true) ||
    !isText(root) ||
    !isReserveSlot(slot) ||
    !isReserveNode(node.node) ||
    !Object.keys(node).every((field) => RESERVE_FIELDS.has(field))
  ) {
    return null;
  }

  const record = node as ReserveRecord;

  return reserveIdOf(record) === id ? record : null;
};

/** The node of every spare `store` holds for a root's own content. */
export const reserveNodesIn = (store: RecordStore): Element[] =>
  [...getRecordEntries(store, RESERVES)].map(
    ([, json]) => (JSON.parse(json) as ReserveRecord).node
  );

/** The node of every spare `store` holds for a root's own content that no build took. */
export const unbuiltReserveNodesIn = (store: RecordStore): Element[] =>
  [...getRecordEntries(store, RESERVES)].flatMap(([, json]) => {
    const record = JSON.parse(json) as ReserveRecord;

    return record.built ? [] : [record.node];
  });

/**
 * The ops that delete every spare record `store` holds for one of `roots`,
 * which a change removes, so no record outlives its root.
 */
export const reserveDropsOf = (
  store: RecordStore,
  roots: ReadonlySet<string>
): RecordOps => {
  if (roots.size === 0) return NO_RECORD_OPS;

  const drops = new Map<string, null>();

  for (const [id, json] of getRecordEntries(store, RESERVES)) {
    if (roots.has((JSON.parse(json) as ReserveRecord).root)) {
      drops.set(id, null);
    }
  }

  return drops.size === 0 ? NO_RECORD_OPS : new Map([[RESERVES, drops]]);
};

export const parseLanded = (
  write: string,
  json: string
): LandedRecord | null => {
  const node: unknown = JSON.parse(json);

  if (!isRecordNode(node)) return null;

  const { at, change, inc } = node;

  return write.length > 0 &&
    typeof at === 'number' &&
    Number.isFinite(at) &&
    isText(change) &&
    (inc === undefined || isText(inc))
    ? landedOf({ at, change, id: write, ...(inc === undefined ? {} : { inc }) })
    : null;
};

export const putLanded = (records: Iterable<LandedRecord>): RecordOps => {
  const writes = new Map<string, string>();

  for (const { member, write } of records) {
    writes.set(write, canonicalRecordJson(member));
  }

  return writes.size === 0 ? NO_RECORD_OPS : new Map([[LANDED, writes]]);
};

/** The puts that store `records` in the contexts set. */
export const putContexts = (records: Iterable<ContextRecord>): RecordOps => {
  const writes = new Map<string, string>();

  for (const { base, ctx, member } of records) {
    writes.set(
      ctx,
      canonicalRecordJson(base === null ? { member } : { base, member })
    );
  }

  return writes.size === 0 ? NO_RECORD_OPS : new Map([[CONTEXTS, writes]]);
};

/** The puts that store `records` in the verdicts set. */
export const putVerdicts = (records: Iterable<VerdictRecord>): RecordOps => {
  const writes = new Map<string, string>();

  for (const record of records) {
    const { completed, decision, member, order, verdict } = record;

    writes.set(
      verdictIdOf(record),
      canonicalRecordJson({
        ...member,
        decision,
        ...(order === undefined ? {} : { order }),
        verdict,
        ...(completed?.length ? { completed } : {}),
      })
    );
  }

  return writes.size === 0 ? NO_RECORD_OPS : new Map([[VERDICTS, writes]]);
};

/** The puts that store `records` in the causal events set. */
export const putEvents = (records: Iterable<EventRecord>): RecordOps => {
  const writes = new Map<string, string>();

  for (const { author, clock, id, lamport, member, scope, vv } of records) {
    writes.set(
      id,
      canonicalRecordJson({
        ...member,
        author,
        clock,
        lamport,
        scope,
        vv,
      })
    );
  }

  return writes.size === 0 ? NO_RECORD_OPS : new Map([[EVENTS, writes]]);
};

/** `value` with its records replaced by `store`. */
export const withStore = <V extends object>(value: V, store: RecordStore): V =>
  withValueRecords(
    copyFields({}, value as Readonly<Record<string, unknown>>, [
      'records',
    ]) as V,
    store
  );

/**
 * The record sets that hold review contexts, immutable causal events,
 * proposal metadata, verdicts, landed writes and the spare blocks of a root's
 * own content. `authored()` depends on it, so a host that mirrors plugin
 * dependencies, such as Plate, names it.
 */
export type MetaRecord = Readonly<{
  at: number;
  author: string;
  change: string;
  data: EditorJsonObject;
  inc?: string;
}>;

export const AUTHORED_MAX_META_BYTES = 16 * 1024;
const AUTHORED_MAX_META_RECORD_BYTES = AUTHORED_MAX_META_BYTES + 2048;
const META_FIELDS = new Set(['at', 'author', 'change', 'data', 'inc']);

const META_TEXT_ENCODER = new TextEncoder();

const hasForbiddenMetaKey = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.some(hasForbiddenMetaKey);
  }
  if (!isRecord(value)) return false;
  if (Object.hasOwn(value, '__proto__')) return true;

  for (const key of Object.keys(value)) {
    if (hasForbiddenMetaKey(value[key])) return true;
  }

  return false;
};

export const isMetaDataObject = (value: unknown): value is EditorJsonObject => {
  if (!isRecord(value) || Array.isArray(value)) return false;

  const prototype = Object.getPrototypeOf(value);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    !isEditorJsonValue(value) ||
    hasForbiddenMetaKey(value)
  ) {
    return false;
  }

  return (
    META_TEXT_ENCODER.encode(JSON.stringify(value)).byteLength <=
    AUTHORED_MAX_META_BYTES
  );
};

export const parseMeta = (id: string, json: string): MetaRecord | null => {
  if (
    META_TEXT_ENCODER.encode(json).byteLength > AUTHORED_MAX_META_RECORD_BYTES
  ) {
    return null;
  }

  try {
    const raw: unknown = JSON.parse(json);

    if (
      !isRecord(raw) ||
      Object.hasOwn(raw, '__proto__') ||
      !Object.keys(raw).every((key) => META_FIELDS.has(key))
    ) {
      return null;
    }

    const { at, author, change, data, inc } = raw;

    if (
      typeof at !== 'number' ||
      !Number.isFinite(at) ||
      typeof author !== 'string' ||
      author.length === 0 ||
      author.includes('\0') ||
      typeof change !== 'string' ||
      change.length === 0 ||
      isEditingChange(change) ||
      (inc !== undefined && (typeof inc !== 'string' || inc.length === 0)) ||
      !isMetaDataObject(data)
    ) {
      return null;
    }

    const record: MetaRecord =
      inc === undefined
        ? { at, author, change, data }
        : { at, author, change, data, inc };

    return id === incarnationOf(record) ? record : null;
  } catch {
    return null;
  }
};

export const putMeta = (records: readonly MetaRecord[]): RecordOps => {
  const writes = new Map<string, string>();

  for (const record of records) {
    writes.set(incarnationOf(record), canonicalRecordJson(record));
  }

  return writes.size === 0 ? NO_RECORD_OPS : new Map([[META, writes]]);
};

export const dropMeta = (ids: Iterable<string>): RecordOps => {
  const drops = new Map<string, null>();

  for (const id of ids) drops.set(id, null);

  return drops.size === 0 ? NO_RECORD_OPS : new Map([[META, drops]]);
};

const deepFreezeJson = <T>(value: T): T => {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) deepFreezeJson(item);
  } else {
    for (const item of Object.values(value as Record<string, unknown>)) {
      deepFreezeJson(item);
    }
  }

  return Object.freeze(value);
};

export const readMeta = (
  store: RecordStore | undefined,
  incarnation: string
): EditorJsonObject | undefined => {
  if (!store) return undefined;

  const json = getRecordText(store, META, incarnation);

  if (json === undefined) return undefined;

  const parsed = parseMeta(incarnation, json);

  return parsed ? deepFreezeJson(parsed.data) : undefined;
};

export const sweepOrphanMetaOps = (
  store: RecordStore,
  liveIncarnations: ReadonlySet<string>
): RecordOps => {
  const drops = new Map<string, null>();

  for (const [id] of getRecordEntries(store, META)) {
    if (!liveIncarnations.has(id)) drops.set(id, null);
  }

  return drops.size === 0 ? NO_RECORD_OPS : new Map([[META, drops]]);
};

export const authoredRecords = definePlugin('authoredRecords', {
  schema: {
    records: {
      [CONTEXTS]: { history: 'retain' },
      [EVENTS]: { history: 'retain' },
      [LANDED]: {},
      [META]: {},
      [RESERVES]: {},
      [VERDICTS]: {},
    },
  },
});
