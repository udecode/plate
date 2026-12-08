import {
  bindV4DocumentChange,
  type DocumentChange,
  getInternalDocumentChangeRanges,
  getInternalDocumentChangeRecords,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  isUnboundV4DocumentChange,
} from '../../core/change/document-change';
import type { DocumentIndex } from '../../core/change/document-index';
import { keptRunsOf, type RootChange } from '../../core/change/root-change';
import type { JsonEditorValue, JsonNode } from '../../core/change/tokens';
import { canonicalJsonKey } from '../../core/change/transform';
import { touchedDeltaKeys } from '../../core/change/v4/record-steps';
import { V4_REGISTER_SET } from '../../core/change/v4/types';
import { diffRecordJsonFieldKeys } from '../../core/record-policy';
import {
  getRecordText,
  getValueRecords,
  hasRecord,
} from '../../core/record-store';
import { withoutStoredElementId } from '../../core/stored-element-id';
import type { Path } from '../../interfaces/path';
import { contentRootsOf, type Roots } from '../ledger/roots';
import { heldGift } from '../tree/halves';
import type { FormatTag, LayerValue } from '../tree/layers';
import {
  AUTHORED_MARKS_KEY,
  type AsMember,
  type AuthoredMark,
  type AuthoredMember,
  AuthoredMarkError,
  type HeldDeletion,
  isKeyedSplit,
  isMovedMember,
  isSplitEnd,
  type MarkBase,
  type MovedMember,
  parseMember,
  readMembers,
  type ReserveMember,
  type SplitEnd,
} from '../tree/marks';
import type { WrittenSpare } from '../tree/reserves';
import { isEditingChange } from './editing';
import {
  claimsOf,
  factsOf,
  holdsBase,
  marksOf,
  type ReviewFacts,
} from './facts';
import {
  CONTEXTS,
  type ContextRecord,
  EVENTS,
  type EventRecord,
  incarnationOf,
  LANDED,
  type LandedRecord,
  memberOf,
  META,
  type MetaRecord,
  parseContext,
  parseEvent,
  parseLanded,
  parseMeta,
  parseReserve,
  parseVerdict,
  RESERVES,
  splitLinkOf,
  VERDICTS,
  type VerdictRecord,
} from './records';

export type AuthoredStep = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChange;
}>;

export type Claim = AuthoredMark | HeldDeletion;

export type Carrier = Readonly<{
  at: number;
  node: 'element' | 'text';
  root: string;
}>;

export type SetKey = Readonly<{
  after: LayerValue;
  before: LayerValue;
  key: string;
}>;

export type ReserveSite =
  | Readonly<{ kind: 'element'; path: Path; root: string }>
  | Readonly<{ kind: 'root'; root: string }>;

export type HeadClaim = Readonly<{ claim: Claim; released: boolean }>;

type RecordWrite<K extends string, T> =
  | Readonly<{ kind: K; op: 'drop'; was: T | null }>
  | Readonly<{ kind: K; op: 'put'; record: T }>;

export type AuthoredWrite =
  | Readonly<{ claim: Claim; kind: 'minted' }>
  | Readonly<{
      carrier: Carrier;
      kind: 'born';
      under: readonly Claim[];
      unheld: readonly Claim[];
    }>
  | Readonly<{
      carrier: Carrier;
      kind: 'removed';
      taker: Carrier | null;
      under: readonly Claim[];
      whole: boolean;
    }>
  | Readonly<{
      carrier: Carrier;
      claim: Claim;
      kind: 'claimed';
      was: readonly Claim[];
    }>
  | Readonly<{
      carrier: Carrier;
      headBlock: readonly Claim[];
      kind: 'rehomed';
      resultBlock: readonly Claim[];
      under: readonly Claim[];
    }>
  | Readonly<{
      carrier: Carrier;
      claim: Exclude<Claim, FormatTag>;
      kind: 'released';
    }>
  | Readonly<{
      carrier: Carrier;
      claim: FormatTag;
      kind: 'released';
      value: SetKey;
      was: readonly HeadClaim[];
    }>
  | Readonly<{
      added: readonly Claim[];
      carrier: Carrier;
      headOwnInserts: readonly Claim[];
      keys: readonly SetKey[];
      kind: 'set';
      ownInserts: readonly Claim[];
      under: readonly Claim[];
      was: readonly HeadClaim[];
    }>
  | Readonly<{
      base: MarkBase;
      batchPutsSlotAgain: boolean;
      kind: 'reserve';
      op: 'drop' | 'put';
      site: ReserveSite;
      spare: WrittenSpare;
      stands: boolean;
    }>
  | Readonly<{
      end: SplitEnd;
      kind: 'end';
      op: 'drop' | 'move' | 'put' | 'stay';
      placed: boolean;
    }>
  | Readonly<{
      kind: 'moved-standing';
      moved: MovedMember;
      op: 'drop' | 'put';
    }>
  | (RecordWrite<'context', ContextRecord> &
      Readonly<{
        carried: boolean;
        minted: boolean;
      }>)
  | RecordWrite<'event', EventRecord>
  | RecordWrite<'landed', LandedRecord>
  | (RecordWrite<'meta', MetaRecord> &
      Readonly<{
        id: string;
        liveAfter: boolean;
        liveAuthor: string | null;
        replacedByOwn: boolean;
      }>)
  | Readonly<{
      after: string | null;
      before: string | null;
      changedFields?: readonly string[];
      id: string;
      kind: 'external-record';
      op: 'drop' | 'put';
      set: string;
      source: 'record' | 'register';
    }>
  | RecordWrite<'verdict', VerdictRecord>;

export type AuthoredWrites = Readonly<{
  claims: readonly MarkBase[];
  moved: readonly AuthoredWrite[];
  writes: readonly AuthoredWrite[];
}>;

type Interval = readonly [number, number];

type Side = Readonly<{
  facts: ReviewFacts;
  governing: Map<string, ReadonlyMap<string, Claim>>;
  index: DocumentIndex;
}>;

type Home = Readonly<{
  headOpen: number | null;
  claims: readonly Claim[];
  root: string;
}>;

type Voucher = Readonly<{
  claims: readonly string[];
  inserts: readonly string[];
  struckBy: string | null;
}>;

export const claimKeyOf = (claim: Claim) => canonicalJsonKey(claim);

const moveKeyOf = (claim: Claim) =>
  JSON.stringify([claim.author, incarnationOf(claim)]);

const isOuter = (claim: Claim) =>
  claim.kind === 'insert' || claim.kind === 'delete';

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

const membersIn = (node: unknown): readonly AuthoredMember[] => {
  if (
    typeof node === 'object' &&
    node !== null &&
    Object.hasOwn(node, AUTHORED_MARKS_KEY) &&
    !Array.isArray((node as Record<string, unknown>)[AUTHORED_MARKS_KEY])
  ) {
    throw new AuthoredMarkError('Review marks must be a list.', []);
  }

  return readMembers(node);
};

const parsedMembersOf = (node: unknown) => {
  const members = membersIn(node);

  for (const member of members) {
    if (!parseMember(member)) {
      throw new AuthoredMarkError('A review mark is malformed.', []);
    }
  }

  return members;
};

const ownClaimsOf = (node: unknown, facts: ReviewFacts): readonly Claim[] => {
  const held = membersIn(node).filter(
    (member): member is HeldDeletion => member.kind === 'held'
  );

  return held.length === 0
    ? claimsOf(node, facts)
    : [...claimsOf(node, facts), ...held];
};

const governingOf = (side: Side, path: readonly number[]) => {
  const key = path.join(',');
  let claims = side.governing.get(key);

  if (!claims) {
    const found = new Map<string, Claim>();

    for (let depth = 1; depth < path.length; depth++) {
      for (const claim of claimsOf(
        side.index.node(path.slice(0, depth)),
        side.facts
      )) {
        if (isOuter(claim)) found.set(claimKeyOf(claim), claim);
      }
    }
    for (const claim of ownClaimsOf(side.index.node(path), side.facts)) {
      found.set(claimKeyOf(claim), claim);
    }
    claims = found;
    side.governing.set(key, claims);
  }

  return claims;
};

const ownInsertsOf = (node: unknown, facts: ReviewFacts): readonly Claim[] =>
  ownClaimsOf(node, facts).filter((claim) => claim.kind === 'insert');

const minus = (whole: Interval, holes: readonly Interval[]) => {
  const left: Interval[] = [];
  let at = whole[0];

  for (const [from, to] of [...holes].sort((a, b) => a[0] - b[0])) {
    if (from > at) left.push([at, Math.min(from, whole[1])]);
    at = Math.max(at, to);
  }
  if (at < whole[1]) left.push([at, whole[1]]);

  return left.filter(([from, to]) => from < to);
};

const overlaps = (intervals: readonly Interval[], from: number, to: number) =>
  intervals.some(([start, end]) => start < to && from < end);

const holds = (intervals: readonly Interval[], position: number) =>
  overlaps(intervals, position, position + 1);

const lettersIn = (
  node: unknown,
  from: number,
  intervals: readonly Interval[]
) => {
  const text = (node as { text?: string }).text ?? '';

  return intervals
    .map(([start, end]) =>
      text.slice(Math.max(0, start - from - 1), Math.max(0, end - from - 1))
    )
    .join('');
};

const ownPropsOf = (node: unknown) => {
  const {
    [AUTHORED_MARKS_KEY]: _members,
    children: _children,
    text: _text,
    ...props
  } = node as Record<string, unknown>;

  return props;
};

const shownOf = (node: unknown) =>
  membersIn(node).find((member): member is AsMember => member.kind === 'as');

const propsOf = (node: unknown) => {
  const props = ownPropsOf(node);
  const shown = shownOf(node);

  return shown ? { ...props, [`${AUTHORED_MARKS_KEY}:as`]: shown } : props;
};

const changedKeys = (before: unknown, after: unknown): readonly SetKey[] => {
  const left = propsOf(before);
  const right = propsOf(after);

  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter(
      (key) => canonicalJsonKey(left[key]) !== canonicalJsonKey(right[key])
    )
    .sort()
    .map((key) => ({
      after: right[key] as LayerValue,
      before: left[key] as LayerValue,
      key,
    }));
};

const reservesOf = (node: unknown) =>
  membersIn(node).filter(
    (member): member is ReserveMember => member.kind === 'reserve'
  );

const slotKeyOf = ({ slot }: Pick<ReserveMember, 'slot'>) =>
  'prefix' in slot ? `p${slot.prefix}` : `m${slot.min}`;

const baseOf = ({ at, author, change, inc }: MarkBase) =>
  memberOf({ at, author, change, ...(inc === undefined ? {} : { inc }) });

const childrenOf = (node: unknown): readonly unknown[] => {
  const { children } = node as { children?: unknown };

  return Array.isArray(children) ? children : [];
};

const textOf = (node: unknown): string => {
  const { text } = node as { text?: unknown };

  return typeof text === 'string'
    ? text
    : childrenOf(node).map(textOf).join('');
};

const shownPropsOf = (node: unknown) => ({
  ...ownPropsOf(node),
  ...shownOf(node)?.values,
});

const contentKeyOf = (node: unknown) =>
  canonicalJsonKey([withoutStoredElementId(shownPropsOf(node)), textOf(node)]);

const nodesWithin = (node: unknown): readonly unknown[] => [
  node,
  ...childrenOf(node).flatMap(nodesWithin),
];

const typeOf = (node: unknown) => (node as { type?: unknown }).type;

const valueKeyOf = (node: unknown, key: string) => {
  const props = propsOf(node);

  return canonicalJsonKey(Object.hasOwn(props, key) ? [props[key]] : []);
};

// This check reads no link or verdict, so a linked value reads as given.
const givenBySplit = (node: unknown, key: string, facts: ReviewFacts) => {
  const split = ownClaimsOf(node, facts).find(
    (claim): claim is Extract<Claim, { kind: 'split' }> =>
      claim.kind === 'split' && claim.cut === undefined
  );

  return !!split?.gave && heldGift(split.gave, propsOf(node), key);
};

const takesFormats = (
  node: unknown,
  carrier: unknown,
  facts: Readonly<{ born: ReviewFacts; carrier: ReviewFacts }>
) =>
  typeOf(node) === typeOf(carrier) &&
  ownClaimsOf(carrier, facts.carrier).every(
    (claim) =>
      claim.kind !== 'format' ||
      givenBySplit(node, claim.key, facts.born) ||
      (!givenBySplit(carrier, claim.key, facts.carrier) &&
        valueKeyOf(carrier, claim.key) === valueKeyOf(node, claim.key))
  );

const strikersOfEveryLetter = (
  node: unknown,
  facts: ReviewFacts
): readonly string[] => {
  const [first, ...rest] = nodesWithin(node)
    .filter((each) => (each as { text?: unknown }).text)
    .map(
      (text) =>
        new Set(
          claimsOf(text, facts)
            .filter((claim) => claim.kind === 'delete')
            .map(moveKeyOf)
        )
    );

  return first
    ? [...first].filter((striker) => rest.every((each) => each.has(striker)))
    : [];
};

type ParseRecord<T> = (id: string, json: string) => T | null;

const parseRecord = <T>(parse: ParseRecord<T>, id: string, json: string) => {
  const record = parse(id, json);

  if (!record) {
    throw new AuthoredMarkError(`Review record ${id} is malformed.`, []);
  }

  return record;
};

const parseStoredRecord = <T>(
  parse: ParseRecord<T>,
  id: string,
  json: string | null | undefined
) => (json == null ? null : parseRecord(parse, id, json));

const recordWritesOf = <K extends string, T>(
  kind: K,
  parse: ParseRecord<T>,
  id: string,
  json: string | null,
  stored: string | undefined
): ReadonlyArray<RecordWrite<K, T>> => {
  const was = parseStoredRecord(parse, id, stored);

  if (json === null) return [{ kind, op: 'drop', was }];

  const record = parseRecord(parse, id, json);
  const put = { kind, op: 'put', record } as const;

  return was && canonicalJsonKey(was) !== canonicalJsonKey(record)
    ? [{ kind, op: 'drop', was }, put]
    : [put];
};

const keyValueOf = (head: unknown, result: unknown, key: string): SetKey => ({
  after: propsOf(result)[key] as LayerValue,
  before: propsOf(head)[key] as LayerValue,
  key,
});

const headClaimsOf = (
  was: ReadonlyMap<string, Claim>,
  now: ReadonlyMap<string, Claim>
): readonly HeadClaim[] =>
  [...was].map(([key, claim]) => ({ claim, released: !now.has(key) }));

type Holder = Readonly<{ claims: ReadonlyMap<string, Claim>; node: unknown }>;

type Compare = (carrier: Carrier, head: Holder, result: Holder) => void;

const compareKeptChildren = (
  {
    bornElements,
    head,
    removedElements,
    result,
    root,
    rootChange,
  }: Readonly<{
    bornElements: ReadonlyArray<readonly number[]>;
    head: Side;
    removedElements: ReadonlyArray<readonly number[]>;
    result: Side;
    root: string;
    rootChange: RootChange;
  }>,
  compare: Compare
) => {
  const comparePair = (
    headPath: readonly number[] | undefined,
    resultPath: readonly number[] | undefined
  ) => {
    if (!headPath || !resultPath) return;

    const node = result.index.node(resultPath);

    compare(
      {
        at: result.index.nodeRange(resultPath).from,
        node:
          (node as { text?: unknown }).text === undefined ? 'element' : 'text',
        root,
      },
      { claims: governingOf(head, headPath), node: head.index.node(headPath) },
      { claims: governingOf(result, resultPath), node }
    );
  };
  const childPathsOf = (side: Side, path: readonly number[]) =>
    childrenOf(side.index.node(path)).map((_child, index) => [...path, index]);

  for (const path of bornElements) {
    for (const childPath of childPathsOf(result, path)) {
      const { from } = result.index.nodeRange(childPath);
      const [run] = keptRunsOf(rootChange, from, from + 1);

      if (run) comparePair(head.index.nodeStartingAt(run.at)?.path, childPath);
    }
  }
  for (const path of removedElements) {
    for (const childPath of childPathsOf(head, path)) {
      const { from } = head.index.nodeRange(childPath);
      const mapped = rootChange.mapPos(from, 1, 'after');

      if (mapped !== null) {
        comparePair(childPath, result.index.nodeStartingAt(mapped)?.path);
      }
    }
  }
};

const isSplitCopy = (claim: Claim): claim is Exclude<Claim, FormatTag> =>
  claim.kind === 'delete' || claim.kind === 'insert';

type Line = Readonly<{ from: number; root: string; text: string; to: number }>;

type LineLeft = Readonly<{ taker: Carrier | null; whole: boolean }>;

type HeldEnd = Readonly<{
  count: number;
  end: SplitEnd;
  line: Line;
  slotted: boolean;
}>;

type Ends = Readonly<{
  ends: ReadonlyMap<string, HeldEnd>;
  splits: ReadonlyMap<string, Readonly<{ before: Line | null; line: Line }>>;
}>;

const endsIn = (roots: Roots): Ends => {
  const ends = new Map<string, HeldEnd>();
  const splits = new Map<
    string,
    Readonly<{ before: Line | null; line: Line }>
  >();

  for (const [root, index] of roots) {
    const lineAt = (from: number) => {
      const entry = index.nodeStartingAt(from);

      return entry?.kind === 'element'
        ? {
            depth: entry.path.length,
            line: {
              from,
              root,
              text: textOf(index.node(entry.path)),
              to: entry.to,
            },
          }
        : null;
    };
    const splitsOn = (from: number, depth: number) => {
      const entry = index.nodeStartingAt(from);

      return new Set(
        entry?.kind === 'element' && entry.path.length === depth
          ? membersIn(index.node(entry.path)).flatMap((member) =>
              isKeyedSplit(member) ? [splitLinkOf(member)] : []
            )
          : []
      );
    };

    index.elementsOpeningIn(0, index.length, (node, from) => {
      const members = membersIn(node);
      const held = members.filter(isSplitEnd);
      const keyed = members.filter(isKeyedSplit);
      const at = held.length + keyed.length > 0 ? lineAt(from) : null;

      if (!at) return;

      const cut = held.length > 0 ? splitsOn(at.line.to, at.depth) : null;

      for (const end of held) {
        const key = canonicalJsonKey(end);

        ends.set(key, {
          count: (ends.get(key)?.count ?? 0) + 1,
          end,
          line: at.line,
          slotted: !!cut?.has(splitLinkOf(end)),
        });
      }

      const before =
        keyed.length > 0 && from > 0
          ? index
              .nodeRangesTouching(from - 1, from)
              .find(
                (entry) =>
                  entry.kind === 'element' &&
                  entry.to === from &&
                  entry.path.length === at.depth
              )
          : undefined;

      for (const split of keyed) {
        splits.set(splitLinkOf(split), {
          before: before ? (lineAt(before.from)?.line ?? null) : null,
          line: at.line,
        });
      }
    });
  }

  return { ends, splits };
};

/**
 * Judges each end a step puts, drops, moves or leaves. An end goes with its
 * split's verdict or its whole line. It sits on the block right before its
 * right half once the step writes a block there or takes its line from
 * there, and otherwise stays on its line, moves with it, goes with it into
 * the line a merge takes it into, or moves to the right half a split of its
 * line opens.
 */
const endWritesOf = ({
  change,
  heads,
  left,
  minted,
  results,
}: Readonly<{
  change: DocumentChange;
  heads: Roots;
  left: ReadonlyMap<string, LineLeft>;
  minted: readonly Claim[];
  results: Roots;
}>): readonly AuthoredWrite[] => {
  const head = endsIn(heads);
  const result = endsIn(results);
  const mintedSplits = new Set(
    minted.flatMap((claim) => (isKeyedSplit(claim) ? [splitLinkOf(claim)] : []))
  );
  const headLinks = new Set(
    [...head.ends.values()].map(({ end }) => splitLinkOf(end))
  );
  const rootChangeOf = (root: string) =>
    change.createRoots.has(root) || change.deleteRoots.has(root)
      ? null
      : (getInternalDocumentRootChange(change, root) ?? 'same');
  const headFrom = ({ from, root }: Pick<Line, 'from' | 'root'>) => {
    const rootChange = rootChangeOf(root);

    if (rootChange === null) return null;
    if (rootChange === 'same' || rootChange.empty) return from;

    return keptRunsOf(rootChange, from, from + 1)[0]?.at ?? null;
  };
  const same = (was: Line, now: Line) =>
    was.root === now.root && headFrom(now) === was.from;
  const born = (line: Line) => headFrom(line) === null;
  const mappedFrom = (was: Line) => {
    const rootChange = rootChangeOf(was.root);
    const at =
      rootChange === null
        ? null
        : rootChange === 'same' || rootChange.empty
          ? was.from
          : rootChange.mapPos(was.from, 1);

    return at !== null && headFrom({ from: at, root: was.root }) === was.from
      ? at
      : null;
  };
  const opensAfter = (was: Line, now: Line) => {
    const at = was.root === now.root ? mappedFrom(was) : null;

    return (
      at !== null && results.get(was.root)?.nodeStartingAt(at)?.to === now.from
    );
  };
  const wrapsWas = (slot: Line, was: Line) => {
    const at = was.root === slot.root ? mappedFrom(was) : null;

    return at !== null && slot.from < at && at < slot.to;
  };
  const writes: AuthoredWrite[] = [];

  for (const key of new Set([...head.ends.keys(), ...result.ends.keys()])) {
    const was = head.ends.get(key);
    const now = result.ends.get(key);
    const end = (now ?? was)?.end;

    if (!end) continue;

    const link = splitLinkOf(end);
    const half = result.splits.get(link);
    const gone = left.get(key);

    if (was?.count !== now?.count) {
      const more = (now?.count ?? 0) - (was?.count ?? 0);
      const placed =
        more > 0
          ? mintedSplits.has(link) ||
            (!headLinks.has(link) && !!half && !!now && born(now.line))
          : !half || !!gone?.whole;

      for (let each = 0; each < Math.abs(more); each++) {
        writes.push({
          end,
          kind: 'end',
          op: more > 0 ? 'put' : 'drop',
          placed,
        });
      }
      continue;
    }
    if (!was || !now || was.count !== 1) continue;

    const slot = half?.before;
    const stays = same(was.line, now.line);
    const placed =
      was.slotted &&
      half &&
      slot &&
      !born(half.line) &&
      (gone || (born(slot) && !wrapsWas(slot, was.line)))
        ? slot.root === now.line.root && slot.from === now.line.from
        : stays ||
          (!!gone && born(now.line) && was.line.text === now.line.text) ||
          (gone?.taker?.root === now.line.root &&
            gone.taker.at === now.line.from) ||
          (!gone && born(now.line) && opensAfter(was.line, now.line));

    if (!placed || !stays) {
      writes.push({ end, kind: 'end', op: stays ? 'stay' : 'move', placed });
    }
  }

  return writes;
};

export const AUTHORED_SETS: ReadonlySet<string> = new Set([
  CONTEXTS,
  EVENTS,
  LANDED,
  META,
  RESERVES,
  VERDICTS,
]);

export const authoredWritesOf = ({
  after,
  before,
  change: rawChange,
}: AuthoredStep): AuthoredWrites => {
  const change = isUnboundV4DocumentChange(rawChange)
    ? bindV4DocumentChange(rawChange, before)
    : rawChange;
  const headStore = getValueRecords(before);
  const records = getInternalDocumentChangeRecords(change);
  const headFacts = factsOf(before);
  const resultFacts = factsOf(after);
  const headClaims = new Set<string>();
  const resultClaims = new Map<string, Claim>();
  const listedByHead = new Set<string>();
  const nodeWrites = new Map<string, AuthoredWrite>();
  const born = new Map<string, AuthoredWrite[]>();
  const removed = new Map<string, AuthoredWrite[]>();
  const reserves: AuthoredWrite[] = [];
  const recordedBases: MarkBase[] = [];
  const linesLeft = new Map<string, LineLeft>();
  let touchesEnds = false;
  let touchesMoved = false;
  const vouchers = new Map<string, Voucher[]>();
  const struckVouchers = new Map<string, Voucher[]>();
  const vouched = new Map<string, readonly string[]>();

  const vouch = (
    node: unknown,
    claims: ReadonlyMap<string, Claim>,
    struckBy: string | null
  ) => {
    const content = contentKeyOf(node);
    const inserts = [...claims].flatMap(([key, claim]) =>
      claim.kind === 'insert' ? [key] : []
    );
    const entry: Voucher = { claims: [...claims.keys()], inserts, struckBy };

    vouchers.set(content, [...(vouchers.get(content) ?? []), entry]);
    if (struckBy !== null) {
      struckVouchers.set(content, [
        ...(struckVouchers.get(content) ?? []),
        entry,
      ]);
    }
  };
  const vouchedFor = (
    siteKey: string,
    node: unknown,
    under: readonly Claim[]
  ) => {
    let claims = vouched.get(siteKey);

    if (!claims) {
      const content = contentKeyOf(node);
      const offered = vouchers.get(content) ?? [];
      const moves = new Set(
        under.flatMap((claim) =>
          claim.kind === 'insert' ? [moveKeyOf(claim)] : []
        )
      );
      const deletedBy = new Set(
        under.flatMap((claim) =>
          claim.kind === 'delete' ? [moveKeyOf(claim)] : []
        )
      );
      const struckHit = (struckVouchers.get(content) ?? []).find(
        ({ struckBy }) =>
          struckBy !== null && moves.has(struckBy) && deletedBy.has(struckBy)
      );

      if (struckHit) {
        ({ claims } = struckHit);
      } else {
        const underKeys = new Set(under.map(claimKeyOf));
        const index = offered.findIndex(
          ({ inserts, struckBy }) =>
            (struckBy === null && inserts.every((key) => underKeys.has(key))) ||
            (struckBy !== null && moves.has(struckBy))
        );

        claims = index === -1 ? [] : offered.splice(index, 1)[0].claims;
      }
      vouched.set(siteKey, claims);
    }

    return claims;
  };

  const once = (key: string, write: AuthoredWrite) => {
    if (!nodeWrites.has(key)) nodeWrites.set(key, write);
  };
  const homes = new Map<AuthoredWrite, Home>();
  const tally = (
    into: Map<string, AuthoredWrite[]>,
    key: string,
    write: AuthoredWrite,
    home: Home | null = null
  ) => {
    into.set(key, [...(into.get(key) ?? []), write]);
    if (home) homes.set(write, home);
  };
  const underKey = (claims: ReadonlyMap<string, Claim>) =>
    [...claims.keys()].sort().join('|');
  const carrierKeyOf = (
    kind: Carrier['node'],
    node: unknown,
    claims: ReadonlyMap<string, Claim>,
    letters: string
  ) =>
    `${kind} ${canonicalJsonKey(propsOf(node))} ${underKey(claims)} ${letters}`;
  const compare: Compare = (carrier, head, result) => {
    const was = head.claims;
    const now = result.claims;

    for (const [key, claim] of now) {
      if (!was.has(key)) {
        once(`claimed ${carrier.node} ${key} ${underKey(was)}`, {
          carrier,
          claim,
          kind: 'claimed',
          was: [...was.values()],
        });
        if (claim.kind === 'delete') vouch(head.node, was, moveKeyOf(claim));
      }
    }
    if (carrier.node === 'element') {
      const struck = new Set(strikersOfEveryLetter(head.node, headFacts));
      const striker = strikersOfEveryLetter(result.node, resultFacts).find(
        (each) => !struck.has(each)
      );

      if (striker) vouch(head.node, was, striker);
    }
    const ownBefore = new Set(
      ownClaimsOf(head.node, headFacts).map(claimKeyOf)
    );
    const ownAfter = new Set(
      ownClaimsOf(result.node, resultFacts).map(claimKeyOf)
    );

    for (const [key, claim] of now) {
      if (was.has(key) && ownAfter.has(key) && !ownBefore.has(key)) {
        once(`claimed own ${carrier.node} ${carrier.at} ${key}`, {
          carrier,
          claim,
          kind: 'claimed',
          was: [...was.values()],
        });
      }
    }
    for (const [key, claim] of was) {
      if (
        claim.kind !== 'format' &&
        now.has(key) &&
        ownBefore.has(key) &&
        !ownAfter.has(key)
      ) {
        once(`released own ${carrier.node} ${carrier.at} ${key}`, {
          carrier,
          claim,
          kind: 'released',
        });
      }
    }
    for (const [key, claim] of was) {
      if (now.has(key)) continue;
      if (claim.kind === 'format') {
        const value = keyValueOf(head.node, result.node, claim.key);

        once(
          `released ${carrier.node} ${key} ${canonicalJsonKey(
            value
          )} ${underKey(was)} ${underKey(now)}`,
          {
            carrier,
            claim,
            kind: 'released',
            value,
            was: headClaimsOf(was, now),
          }
        );
      } else {
        once(`released ${carrier.node} ${key}`, {
          carrier,
          claim,
          kind: 'released',
        });
      }
    }
  };
  const setKeys = (
    carrier: Carrier,
    keys: readonly SetKey[],
    was: ReadonlyMap<string, Claim>,
    now: ReadonlyMap<string, Claim>,
    headNode: unknown,
    resultNode: unknown
  ) => {
    if (keys.length === 0) return;

    const headOwnInserts = ownInsertsOf(headNode, headFacts);
    const ownInserts = ownInsertsOf(resultNode, resultFacts);

    once(
      `set ${carrier.node} ${canonicalJsonKey(keys)} ${underKey(
        was
      )} ${underKey(now)} ${headOwnInserts.map(claimKeyOf).sort().join('|')} ${ownInserts.map(claimKeyOf).sort().join('|')}`,
      {
        added: [...now].flatMap(([key, claim]) =>
          was.has(key) ? [] : [claim]
        ),
        carrier,
        headOwnInserts,
        keys,
        kind: 'set',
        ownInserts,
        under: [...now.values()],
        was: headClaimsOf(was, now),
      }
    );
  };
  const reserveWrites = (
    op: 'drop' | 'put',
    members: readonly ReserveMember[],
    others: readonly ReserveMember[],
    site: ReserveSite,
    resultSite: unknown
  ) => {
    const otherKeys = new Set(others.map((other) => canonicalJsonKey(other)));

    for (const member of members) {
      if (otherKeys.has(canonicalJsonKey(member))) continue;

      const base = baseOf(member);

      reserves.push({
        base,
        batchPutsSlotAgain:
          op === 'drop' &&
          others.some(
            (other) =>
              slotKeyOf(other) === slotKeyOf(member) &&
              other.author === member.author &&
              incarnationOf(other) === incarnationOf(member) &&
              !members.some(
                (mine) => canonicalJsonKey(mine) === canonicalJsonKey(other)
              )
          ),
        kind: 'reserve',
        op,
        site,
        spare: member,
        stands:
          resultSite !== undefined &&
          holdsBase([resultSite, ...childrenOf(resultSite)], base, resultFacts),
      });
    }
  };

  const heads = contentRootsOf(before);
  const results = contentRootsOf(after);

  for (const root of new Set([...heads.keys(), ...results.keys()])) {
    const headIndex = heads.get(root);
    const resultIndex = results.get(root);
    const rootChange = getInternalDocumentRootChange(change, root);
    const whole =
      !headIndex ||
      !resultIndex ||
      change.createRoots.has(root) ||
      change.deleteRoots.has(root);

    if (!whole && (!rootChange || rootChange.empty)) continue;

    const head: Side | null = headIndex
      ? { facts: headFacts, governing: new Map(), index: headIndex }
      : null;
    const result: Side | null = resultIndex
      ? { facts: resultFacts, governing: new Map(), index: resultIndex }
      : null;
    const keptRuns = (from: number, to: number) =>
      whole || !rootChange ? [] : keptRunsOf(rootChange, from, to);
    const headPathAt = (position: number) =>
      head?.index.openContextAt(position).at(-1)?.path ?? null;
    const homeClaimsOf = (side: Side, path: readonly number[]): Claim[] => {
      const seen = new Map<string, Claim>();

      for (let len = path.length - 1; len >= 1; len -= 1) {
        const ancestor = side.index.node(path.slice(0, len));

        for (const claim of ownClaimsOf(ancestor, side.facts)) {
          seen.set(claimKeyOf(claim), claim);
        }
      }

      return [...seen.values()];
    };
    const headHomeOf = (path: readonly number[]): Home | null => {
      if (!head || path.length < 2) return null;

      const block = path.slice(0, -1);

      return {
        headOpen: head.index.nodeRange(block).from,
        claims: homeClaimsOf(head, path),
        root,
      };
    };
    const resultHomeOf = (path: readonly number[]): Home | null => {
      if (!result || path.length < 2) return null;

      const block = path.slice(0, -1);
      const { from } = result.index.nodeRange(block);

      return {
        headOpen: keptRuns(from, from + 1)[0]?.at ?? null,
        claims: homeClaimsOf(result, path),
        root,
      };
    };
    const claimsOwningToken = (position: number) =>
      !head || position < 0 || position + 1 > head.index.length
        ? []
        : head.index
            .nodeRangesTouching(position, position + 1)
            .filter(({ from, to }) => from <= position && position + 1 <= to)
            .flatMap(({ from, kind, path, to }) =>
              [...governingOf(head, path)].map(([key, claim]) => ({
                claim,
                from,
                key,
                kind,
                path,
                to,
              }))
            );
    const heldOnBothSides = (fromA: number, toA: number) => {
      const beforeClaims = claimsOwningToken(fromA - 1);
      const ownersBefore = new Set(
        beforeClaims.flatMap(({ key, kind }) =>
          kind === 'element' ? [key] : []
        )
      );
      const textOwnersBefore = new Set(
        beforeClaims.flatMap(({ from, key, kind, to }) =>
          kind === 'text' &&
          (fromA < toA
            ? from < fromA && toA < to
            : from + 1 < fromA && toA < to - 1)
            ? [`${from}:${key}`]
            : []
        )
      );

      return claimsOwningToken(toA).filter(({ from, key, kind }) =>
        kind === 'text'
          ? textOwnersBefore.has(`${from}:${key}`)
          : ownersBefore.has(key)
      );
    };
    const ranges = whole
      ? [[0, headIndex?.length ?? 0, 0, resultIndex?.length ?? 0] as const]
      : getInternalDocumentChangeRanges(change, root);
    const seenResult = new Set<number>();
    const seenHead = new Set<number>();
    const vouchedHead = new Set<number>();
    const removedHead = new Set<number>();
    const bornElements: Array<readonly number[]> = [];
    const removedElements: Array<readonly number[]> = [];
    const takerOf = (from: number, path: readonly number[]): Carrier | null => {
      if (!result || !rootChange || whole) return null;

      const inside = rootChange.mapPos(from + 1, -1);

      if (inside === null) return null;

      const container = result.index
        .openContextAt(inside)
        .findLast(
          (open) =>
            open.kind === 'element' && open.from < inside && inside < open.to
        );
      const taker =
        container && container.path.length >= path.length
          ? container
          : (result.index
              .nodeRangesTouching(Math.max(0, inside - 1), inside)
              .find(
                (entry) =>
                  entry.kind === 'element' &&
                  entry.to === inside &&
                  entry.path.length === path.length
              ) ?? container);

      return taker ? { at: taker.from, node: 'element', root } : null;
    };
    const removedTextClaimsByBlock = new Map<number, Set<string>>();
    const removedElementById = new Map<
      string,
      Readonly<{ claims: ReadonlyMap<string, Claim>; type: unknown }>
    >();
    const bornHere: Array<
      Readonly<{
        carrier: Carrier;
        continued: readonly string[];
        emptyBornText?: boolean;
        emptyInKeptBlock: boolean;
        home: Home | null;
        key: string;
        node: unknown;
        path: readonly number[];
        range: number;
        under: readonly Claim[];
        within: Interval;
      }>
    > = [];
    const headSides = ranges.map(([fromA, toA, fromB, toB]) => {
      const runs = keptRuns(fromB, toB);
      const removedAt = minus(
        [fromA, toA],
        runs.map(({ at, from, to }) => [at, at + to - from] as const)
      );
      const lostElements: Array<
        Readonly<{
          claims: ReadonlyMap<string, Claim>;
          key: string;
          node: unknown;
        }>
      > = [];
      let commonRemovedTextInserts: Set<string> | null = null;
      let commonRemovedTextBlock: number | null | undefined;
      let removedNonText = false;

      for (const entry of head?.index.nodeRangesTouching(fromA, toA) ?? []) {
        if (!head || removedHead.has(entry.from)) continue;

        const node = head.index.node(entry.path);
        const was = governingOf(head, entry.path);

        if (!seenHead.has(entry.from)) {
          seenHead.add(entry.from);
          for (const claim of ownClaimsOf(node, headFacts)) {
            headClaims.add(claimKeyOf(claim));
          }
          if (membersIn(node).some(isSplitEnd)) touchesEnds = true;
          if (membersIn(node).some(isMovedMember)) touchesMoved = true;
        }

        if (!overlaps(removedAt, entry.from, entry.to)) continue;

        const lettersGone =
          entry.kind === 'text' &&
          entry.to - entry.from > 2 &&
          overlaps(removedAt, entry.from + 1, entry.to - 1);

        const lost =
          entry.kind === 'element' ? holds(removedAt, entry.from) : lettersGone;

        if (!lost) continue;
        removedHead.add(entry.from);
        if (!vouchedHead.has(entry.from)) {
          vouchedHead.add(entry.from);
          vouch(node, was, null);
        }
        if (entry.kind === 'text') {
          const home = headHomeOf(entry.path);

          if (home?.headOpen !== null && home?.headOpen !== undefined) {
            let bucket = removedTextClaimsByBlock.get(home.headOpen);

            if (!bucket) {
              bucket = new Set();
              removedTextClaimsByBlock.set(home.headOpen, bucket);
            }
            for (const claim of ownClaimsOf(node, headFacts)) {
              if (claim.kind !== 'delete') bucket.add(claimKeyOf(claim));
            }
          }
          const inserts = new Set(
            ownClaimsOf(node, headFacts)
              .filter((claim) => claim.kind === 'insert')
              .map(claimKeyOf)
          );

          if (commonRemovedTextInserts === null) {
            commonRemovedTextInserts = inserts;
            commonRemovedTextBlock = home?.headOpen ?? null;
          } else {
            if (commonRemovedTextBlock !== (home?.headOpen ?? null)) {
              commonRemovedTextBlock = null;
            }
            for (const key of commonRemovedTextInserts) {
              if (!inserts.has(key)) commonRemovedTextInserts.delete(key);
            }
          }
        } else {
          removedNonText = true;
        }

        const key = carrierKeyOf(
          entry.kind,
          node,
          was,
          entry.kind === 'text' ? lettersIn(node, entry.from, removedAt) : ''
        );

        const removedWhole =
          minus([entry.from, entry.to], removedAt).length === 0;
        const taker =
          entry.kind === 'element' ? takerOf(entry.from, entry.path) : null;

        if (entry.kind === 'element') {
          for (const end of membersIn(node).filter(isSplitEnd)) {
            linesLeft.set(canonicalJsonKey(end), {
              taker,
              whole: removedWhole,
            });
          }
          const removedId =
            isRecord(node) && typeof node.id === 'string' ? node.id : null;

          if (removedId !== null) {
            removedElementById.set(removedId, {
              claims: was,
              type: typeOf(node),
            });
          }
          removedElements.push(entry.path);
          lostElements.push({
            claims: was,
            key,
            node,
          });
        }
        tally(
          removed,
          key,
          {
            carrier: { at: entry.from, node: entry.kind, root },
            kind: 'removed',
            taker,
            under: [...was.values()],
            whole: removedWhole,
          },
          entry.kind === 'text' ? headHomeOf(entry.path) : null
        );
      }

      return {
        around: whole ? [] : heldOnBothSides(fromA, toA),
        commonRemovedTextBlock:
          removedNonText || !commonRemovedTextInserts?.size
            ? null
            : (commonRemovedTextBlock ?? null),
        commonRemovedTextInserts:
          removedNonText || !commonRemovedTextInserts
            ? new Set<string>()
            : commonRemovedTextInserts,
        lostElements,
        runs,
      };
    });
    const heldByKeptSiblingBefore = (
      path: readonly number[],
      node: unknown
    ) => {
      const index = path.at(-1) ?? 0;

      if (!head || !result || index === 0) return [];

      const prevPath = [...path.slice(0, -1), index - 1];
      const { from } = result.index.nodeRange(prevPath);
      const [run] = keptRuns(from, from + 1);
      const headPath = run && head.index.nodeStartingAt(run.at)?.path;

      if (!headPath) return [];

      const headNode = head.index.node(headPath);
      const prevHeadClaims = governingOf(head, headPath);
      const newlyStruckDeletes = ownClaimsOf(
        result.index.node(prevPath),
        resultFacts
      ).filter(
        (claim) =>
          claim.kind === 'delete' && !prevHeadClaims.has(claimKeyOf(claim))
      );

      if (newlyStruckDeletes.length > 0) {
        const headId =
          isRecord(headNode) && typeof headNode.id === 'string'
            ? headNode.id
            : null;
        const isAsReplacement =
          headId !== null &&
          membersIn(node).some(
            (member) => member.kind === 'as' && member.values.id === headId
          );

        if (isAsReplacement) {
          const takes = takesFormats(node, headNode, {
            born: resultFacts,
            carrier: headFacts,
          });

          return [...prevHeadClaims].flatMap(([key, claim]) =>
            takes || claim.kind !== 'format' ? [key] : []
          );
        }

        const isTextReplacement =
          isRecord(node) &&
          typeof node.text === 'string' &&
          ownClaimsOf(node, resultFacts).some(
            (claim) =>
              claim.kind === 'insert' &&
              newlyStruckDeletes.some(
                (del) =>
                  del.change === claim.change && del.author === claim.author
              )
          );

        if (isTextReplacement) {
          const takes = takesFormats(node, headNode, {
            born: resultFacts,
            carrier: headFacts,
          });

          return [...prevHeadClaims].flatMap(([key, claim]) =>
            claim.kind === 'delete' || (!takes && claim.kind === 'format')
              ? []
              : [key]
          );
        }

        return [];
      }

      const takes = takesFormats(node, headNode, {
        born: resultFacts,
        carrier: headFacts,
      });

      return [...prevHeadClaims].flatMap(([key, claim]) =>
        takes || claim.kind !== 'format' ? [key] : []
      );
    };
    const heldByStruckTextSiblingBefore = (
      path: readonly number[],
      node: unknown
    ) => {
      const index = path.at(-1) ?? 0;

      if (
        !head ||
        !result ||
        index === 0 ||
        !isRecord(node) ||
        typeof node.text !== 'string'
      ) {
        return [];
      }

      const prevPath = [...path.slice(0, -1), index - 1];
      const { from, to } = result.index.nodeRange(prevPath);
      const [letterRun] = keptRuns(from + 1, to - 1);
      const headPath = letterRun ? headPathAt(letterRun.at) : null;

      if (!headPath) return [];

      const headNode = head.index.node(headPath);
      const prevHeadClaims = governingOf(head, headPath);
      const newlyStruckDeletes = ownClaimsOf(
        result.index.node(prevPath),
        resultFacts
      ).filter(
        (claim) =>
          claim.kind === 'delete' && !prevHeadClaims.has(claimKeyOf(claim))
      );

      if (newlyStruckDeletes.length === 0) return [];

      const isTextReplacement = ownClaimsOf(node, resultFacts).some(
        (claim) =>
          claim.kind === 'insert' &&
          newlyStruckDeletes.some(
            (del) => del.change === claim.change && del.author === claim.author
          )
      );

      if (!isTextReplacement) return [];

      const takes = takesFormats(node, headNode, {
        born: resultFacts,
        carrier: headFacts,
      });

      return [...prevHeadClaims].flatMap(([key, claim]) =>
        claim.kind === 'delete' || (!takes && claim.kind === 'format')
          ? []
          : [key]
      );
    };
    const heldByAncestors = (path: readonly number[]) =>
      result && path.length > 1
        ? [...governingOf(result, path.slice(0, -1))].flatMap(([key, claim]) =>
            isOuter(claim) ? [key] : []
          )
        : [];

    for (const [index, range] of ranges.entries()) {
      const [fromB, toB] = range.slice(2);
      const { runs } = headSides[index];
      const bornAt = minus(
        [fromB, toB],
        runs.map(({ from, to }) => [from, to] as const)
      );

      for (const entry of result?.index.nodeRangesTouching(fromB, toB) ?? []) {
        if (!result || seenResult.has(entry.from)) continue;
        seenResult.add(entry.from);

        const node = result.index.node(entry.path);

        if (parsedMembersOf(node).some(isSplitEnd)) touchesEnds = true;
        if (parsedMembersOf(node).some(isMovedMember)) touchesMoved = true;
        for (const claim of ownClaimsOf(node, resultFacts)) {
          resultClaims.set(claimKeyOf(claim), claim);
        }
        recordedBases.push(...reservesOf(node));
        for (const member of membersIn(node)) {
          if (
            member.kind === 'in' &&
            hasRecord(headStore, CONTEXTS, member.ctx)
          ) {
            for (const claim of claimsOf(
              { [AUTHORED_MARKS_KEY]: [member] },
              resultFacts
            )) {
              listedByHead.add(claimKeyOf(claim));
            }
          }
        }

        const carrierAt = (at: number): Carrier => ({
          at,
          node: entry.kind,
          root,
        });
        const now = governingOf(result, entry.path);

        if (entry.kind === 'element') {
          if (holds(bornAt, entry.from)) {
            bornElements.push(entry.path);
            bornHere.push({
              carrier: carrierAt(entry.from),
              continued: [
                ...heldByKeptSiblingBefore(entry.path, node),
                ...heldByAncestors(entry.path),
              ],
              emptyInKeptBlock: false,
              home: null,
              key: carrierKeyOf('element', node, now, ''),
              node,
              path: entry.path,
              range: index,
              under: [...now.values()],
              within: [entry.from, entry.to],
            });
            reserveWrites(
              'put',
              reservesOf(node),
              [],
              { kind: 'element', path: entry.path, root },
              node
            );
            continue;
          }
          if (entry.from < fromB || entry.from >= toB || !head) continue;

          const [run] = keptRuns(entry.from, entry.from + 1);
          const headPath = run && head.index.nodeStartingAt(run.at)?.path;

          if (!headPath) continue;

          const was = head.index.node(headPath);
          const claims = governingOf(head, headPath);

          compare(
            carrierAt(entry.from),
            { claims, node: was },
            { claims: now, node }
          );
          setKeys(
            carrierAt(entry.from),
            changedKeys(was, node),
            claims,
            now,
            was,
            node
          );
          reserveWrites(
            'put',
            reservesOf(node),
            reservesOf(was),
            { kind: 'element', path: entry.path, root },
            node
          );
          reserveWrites(
            'drop',
            reservesOf(was),
            reservesOf(node),
            { kind: 'element', path: headPath, root },
            node
          );
          continue;
        }

        const content: Interval = [entry.from + 1, entry.to - 1];
        const letters = keptRuns(content[0], content[1]);
        const fresh = minus(
          content,
          letters.map(({ from, to }) => [from, to] as const)
        );

        if (
          fresh.length > 0 ||
          (holds(bornAt, entry.from) &&
            ownClaimsOf(node, resultFacts).some(
              (claim) => claim.kind === 'delete'
            ) &&
            resultHomeOf(entry.path)?.headOpen === null)
        ) {
          const home = resultHomeOf(entry.path);

          bornHere.push({
            carrier: carrierAt(fresh[0]?.[0] ?? entry.from),
            continued: heldByStruckTextSiblingBefore(entry.path, node),
            emptyBornText: fresh.length === 0,
            emptyInKeptBlock: false,
            home,
            key: carrierKeyOf(
              'text',
              node,
              now,
              lettersIn(node, entry.from, fresh)
            ),
            node,
            path: entry.path,
            range: index,
            under: [...now.values()],
            within: [entry.from, entry.to],
          });
        }
        for (const run of head ? letters : []) {
          const headPath = headPathAt(run.at);

          if (!head || !headPath) continue;

          const claims = governingOf(head, headPath);
          const was = head.index.node(headPath);

          compare(
            carrierAt(run.from),
            { claims, node: was },
            { claims: now, node }
          );
          setKeys(
            carrierAt(run.from),
            changedKeys(was, node),
            claims,
            now,
            was,
            node
          );

          const home = resultHomeOf(entry.path);
          const left = headHomeOf(headPath);

          if (home && home.headOpen !== left?.headOpen) {
            once(`rehomed ${root} ${run.from}`, {
              carrier: carrierAt(run.from),
              headBlock: left?.claims ?? [],
              kind: 'rehomed',
              resultBlock: home.claims,
              under: [...claims.values()],
            });
          }
        }
        if (head && content[0] === content[1]) {
          for (const run of keptRuns(entry.from, entry.from + 1)) {
            const headPath = head.index.nodeStartingAt(run.at)?.path;

            if (!headPath) continue;

            const claims = governingOf(head, headPath);
            const was = head.index.node(headPath);

            compare(
              carrierAt(entry.from),
              { claims, node: was },
              { claims: new Map([...claims, ...now]), node: was }
            );
          }
        }
      }
    }

    if (!whole && rootChange && head && result) {
      compareKeptChildren(
        {
          bornElements,
          head,
          removedElements,
          result,
          root,
          rootChange,
        },
        compare
      );
    }

    const releaseUncopiedLineClaims = ({
      carrier,
      node,
      within,
    }: (typeof bornHere)[number]) => {
      if (!head) return;

      const own = new Set(ownClaimsOf(node, resultFacts).map(claimKeyOf));

      for (const run of keptRuns(...within)) {
        for (const kept of head.index.nodeRangesTouching(
          run.at,
          run.at + run.to - run.from - 1
        )) {
          const line =
            kept.kind === 'text'
              ? head.index.node(kept.path.slice(0, -1))
              : null;

          if (!line || typeOf(line) !== typeOf(node)) continue;
          for (const claim of ownClaimsOf(line, headFacts)) {
            const key = claimKeyOf(claim);

            if (own.has(key) || !isSplitCopy(claim)) continue;
            once(`released from ${carrier.at} ${key}`, {
              carrier,
              claim,
              kind: 'released',
            });
          }
        }
      }
    };
    for (const each of bornHere) {
      const { around, commonRemovedTextBlock, commonRemovedTextInserts } =
        headSides[each.range];
      const facts = { born: resultFacts, carrier: headFacts };
      const movedSameId =
        each.carrier.node === 'element' &&
        isRecord(each.node) &&
        typeof each.node.id === 'string'
          ? removedElementById.get(each.node.id)
          : undefined;
      const descendantVouched = result
        ? result.index
            .nodeRangesTouching(each.within[0], each.within[1])
            .filter(
              (entry) =>
                entry.from > each.within[0] && entry.to <= each.within[1]
            )
            .flatMap((entry) =>
              vouchedFor(
                `${root}:${entry.from}`,
                result.index.node(entry.path),
                each.under
              )
            )
            .filter((key) => resultClaims.get(key)?.kind !== 'format')
        : [];
      const held = new Set([
        ...around.flatMap(({ claim, key, kind, path }) =>
          claim.kind === 'delete' ||
          (each.carrier.node === 'text' && kind !== 'text') ||
          (claim.kind === 'format' &&
            !(head && takesFormats(each.node, head.index.node(path), facts)))
            ? []
            : [key]
        ),
        ...each.continued,
        ...(movedSameId && movedSameId.type === typeOf(each.node)
          ? [...movedSameId.claims.keys()]
          : []),
        ...(each.carrier.node === 'text' &&
        commonRemovedTextBlock !== null &&
        each.home?.headOpen === commonRemovedTextBlock
          ? [...commonRemovedTextInserts]
          : []),
        ...(each.emptyInKeptBlock &&
        each.home?.headOpen !== null &&
        each.home?.headOpen !== undefined
          ? [...(removedTextClaimsByBlock.get(each.home.headOpen) ?? [])]
          : []),
        ...vouchedFor(`${root}:${each.within[0]}`, each.node, each.under),
        ...descendantVouched,
        ...(head
          ? keptRuns(...each.within).flatMap((run) => {
              const keptTo = run.at + run.to - run.from;

              return head.index
                .nodeRangesTouching(run.at, keptTo - 1)
                .flatMap((kept) => {
                  const keepsNoLetter =
                    kept.kind === 'text' &&
                    !overlaps([[run.at, keptTo]], kept.from + 1, kept.to - 1);

                  if (keepsNoLetter) {
                    if (
                      each.carrier.node === 'text' &&
                      run.from === each.within[0]
                    ) {
                      return [...governingOf(head, kept.path)].flatMap(
                        ([key, claim]) => (claim.kind === 'insert' ? [key] : [])
                      );
                    }
                    return [];
                  }

                  const keepsFormats =
                    kept.kind !== 'element' ||
                    takesFormats(each.node, head.index.node(kept.path), facts);

                  return [...governingOf(head, kept.path)].flatMap(
                    ([key, claim]) =>
                      !keepsFormats && claim.kind === 'format' ? [] : [key]
                  );
                });
            })
          : []),
      ]);

      if (each.carrier.node === 'element') releaseUncopiedLineClaims(each);
      const unheld = ownClaimsOf(each.node, resultFacts).filter(
        (claim) => !held.has(claimKeyOf(claim))
      );

      if (each.emptyBornText && unheld.length === 0) continue;
      tally(
        born,
        each.key,
        {
          carrier: each.carrier,
          kind: 'born',
          under: each.under,
          unheld,
        },
        each.home
      );
    }
  }

  const spares = [...(records.get(RESERVES) ?? [])].flatMap(([id, json]) =>
    recordWritesOf(
      'reserve',
      parseReserve,
      id,
      json,
      getRecordText(headStore, RESERVES, id)
    )
  );

  for (const spare of spares) {
    if (spare.op === 'put') recordedBases.push(spare.record);

    const shape = spare.op === 'put' ? spare.record : spare.was;

    if (!shape) continue;

    const nodes = results.get(shape.root)?.nodes;

    reserves.push({
      base: baseOf(shape),
      batchPutsSlotAgain:
        spare.op === 'drop' &&
        spares.some(
          (other) =>
            other.op === 'put' &&
            other.record.root === shape.root &&
            other.record.author === shape.author &&
            slotKeyOf(other.record) === slotKeyOf(shape) &&
            incarnationOf(other.record) === incarnationOf(shape)
        ),
      kind: 'reserve',
      op: spare.op,
      site: { kind: 'root', root: shape.root },
      spare: { ...shape, type: null },
      stands: !!nodes && holdsBase(nodes.slice(), shape, resultFacts),
    });
  }

  const minted: AuthoredWrite[] = [];
  const mintedKeys = new Set<string>();

  for (const [key, claim] of resultClaims) {
    if (!headClaims.has(key) && !listedByHead.has(key)) {
      minted.push({ claim, kind: 'minted' });
      mintedKeys.add(key);
    }
  }

  const verdicts: AuthoredWrite[] = [];
  const events: AuthoredWrite[] = [];
  const landed: AuthoredWrite[] = [];
  const meta: AuthoredWrite[] = [];
  const contexts: AuthoredWrite[] = [];
  const externalRecords: AuthoredWrite[] = [];
  let livePendingIncarnations: Map<string, string> | undefined;
  const getLivePendingIncarnations = () => {
    if (livePendingIncarnations) return livePendingIncarnations;

    const live = new Map<string, string>();
    const visit = (nodes: ReadonlyArray<{ children?: readonly unknown[] }>) => {
      for (const node of nodes) {
        for (const mark of marksOf(node, resultFacts)) {
          if (isEditingChange(mark.change)) continue;
          live.set(incarnationOf(mark), mark.author);
        }
        if (Array.isArray(node.children)) {
          visit(
            node.children as ReadonlyArray<{ children?: readonly unknown[] }>
          );
        }
      }
    };

    visit(after.children);
    for (const rootNodes of Object.values(after.roots ?? {})) {
      visit(rootNodes);
    }
    livePendingIncarnations = live;

    return live;
  };

  for (const [set, ops] of records) {
    if (!AUTHORED_SETS.has(set)) {
      if (set.startsWith('authored-')) {
        throw new AuthoredMarkError(`Review record set ${set} is unknown.`, []);
      }
      for (const [id, json] of ops) {
        externalRecords.push({
          after: json,
          before: getRecordText(headStore, set, id) ?? null,
          id,
          kind: 'external-record',
          op: json === null ? 'drop' : 'put',
          set,
          source: 'record',
        });
      }
      continue;
    }
    for (const [id, json] of ops) {
      const stored = getRecordText(headStore, set, id);

      if (set === VERDICTS) {
        verdicts.push(
          ...recordWritesOf('verdict', parseVerdict, id, json, stored)
        );
      } else if (set === EVENTS) {
        events.push(...recordWritesOf('event', parseEvent, id, json, stored));
      } else if (set === LANDED) {
        landed.push(...recordWritesOf('landed', parseLanded, id, json, stored));
      } else if (set === META) {
        const metaWrites = recordWritesOf('meta', parseMeta, id, json, stored);
        const liveAuthor = getLivePendingIncarnations().get(id) ?? null;
        const liveAfter = liveAuthor !== null;
        const putWrite = metaWrites.find((entry) => entry.op === 'put');

        for (const write of metaWrites) {
          if (write.op === 'put') recordedBases.push(write.record);
          meta.push({
            ...write,
            id,
            liveAfter,
            liveAuthor,
            replacedByOwn:
              write.op === 'drop' &&
              putWrite !== undefined &&
              putWrite.record.author === liveAuthor &&
              id === incarnationOf(putWrite.record),
          });
        }
      } else if (set === CONTEXTS) {
        for (const write of recordWritesOf(
          'context',
          parseContext,
          id,
          json,
          stored
        )) {
          const member = (write.op === 'put' ? write.record : write.was)
            ?.member;
          const claim = member && claimKeyOf({ ...member, kind: 'insert' });

          if (write.op === 'put') recordedBases.push(write.record.member);
          contexts.push({
            ...write,
            carried:
              !!claim && (headClaims.has(claim) || listedByHead.has(claim)),
            minted: !!claim && mintedKeys.has(claim),
          });
        }
      }
    }
  }

  const afterStore = getValueRecords(after);

  for (const step of getV4RecordSteps(rawChange)) {
    const beforeRaw = getRecordText(headStore, step.recordSet, step.id) ?? null;
    const afterRaw = getRecordText(afterStore, step.recordSet, step.id) ?? null;
    const isSharedRegister = step.recordSet === V4_REGISTER_SET;
    const changedFields =
      step.action === 'patch'
        ? [...touchedDeltaKeys(step.delta)].sort()
        : diffRecordJsonFieldKeys(beforeRaw, afterRaw);

    externalRecords.push({
      after: afterRaw,
      before: beforeRaw,
      changedFields,
      id: step.id,
      kind: 'external-record',
      op: step.action === 'drop' ? 'drop' : 'put',
      set: step.recordSet,
      source: isSharedRegister ? 'register' : 'record',
    });
  }

  const exceptMoved = (
    mine: ReadonlyMap<string, readonly AuthoredWrite[]>,
    theirs: ReadonlyMap<string, readonly AuthoredWrite[]>
  ) =>
    [...mine].flatMap(([key, writes]) =>
      writes.slice(theirs.get(key)?.length ?? 0)
    );

  const pairedRehomes = [...removed].flatMap(([key, gone]) =>
    (born.get(key) ?? []).slice(0, gone.length).flatMap((write, index) => {
      const from = homes.get(gone[index]);
      const to = homes.get(write);

      return from &&
        to &&
        write.kind === 'born' &&
        (from.root !== to.root || from.headOpen !== to.headOpen)
        ? [
            {
              carrier: write.carrier,
              headBlock: from.claims,
              kind: 'rehomed' as const,
              resultBlock: to.claims,
              under: write.under,
            },
          ]
        : [];
    })
  );

  const movedStandingWrites = (): readonly AuthoredWrite[] => {
    if (!touchesMoved) return [];

    const collect = (doc: JsonEditorValue) => {
      const counts = new Map<string, { count: number; moved: MovedMember }>();
      const visit = (nodes: readonly JsonNode[]) => {
        for (const node of nodes) {
          for (const member of membersIn(node)) {
            if (!isMovedMember(member)) continue;
            const key = canonicalJsonKey(member);
            const entry = counts.get(key);
            if (entry) {
              entry.count += 1;
            } else {
              counts.set(key, { count: 1, moved: member });
            }
          }
          if (node.children) visit(node.children);
        }
      };

      visit(doc.children);
      for (const rootNodes of Object.values(doc.roots ?? {})) {
        visit(rootNodes);
      }

      return counts;
    };

    const beforeMoved = collect(before);
    const afterMoved = collect(after);
    const out: AuthoredWrite[] = [];

    for (const [key, { count, moved }] of afterMoved) {
      const prev = beforeMoved.get(key)?.count ?? 0;
      for (let i = prev; i < count; i += 1) {
        out.push({ kind: 'moved-standing', moved, op: 'put' });
      }
    }
    for (const [key, { count, moved }] of beforeMoved) {
      const next = afterMoved.get(key)?.count ?? 0;
      for (let i = next; i < count; i += 1) {
        out.push({ kind: 'moved-standing', moved, op: 'drop' });
      }
    }

    return out;
  };

  return {
    claims: [...resultClaims.values(), ...recordedBases],
    moved: [...removed].flatMap(([key, writes]) =>
      writes.slice(0, born.get(key)?.length ?? 0)
    ),
    writes: [
      ...minted,
      ...(touchesEnds
        ? endWritesOf({
            change,
            heads,
            left: linesLeft,
            minted: minted.flatMap((write) =>
              write.kind === 'minted' ? [write.claim] : []
            ),
            results,
          })
        : []),
      ...movedStandingWrites(),
      ...verdicts,
      ...landed,
      ...meta,
      ...contexts,
      ...reserves,
      ...events,
      ...externalRecords,
      ...exceptMoved(removed, born),
      ...exceptMoved(born, removed),
      ...pairedRehomes,
      ...nodeWrites.values(),
    ],
  };
};
