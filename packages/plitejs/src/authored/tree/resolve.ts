import type { AuthoredProjectionDiagnostic } from '../../core/authored-document-capability';
import { valueRootNodes } from '../../core/change/document-change';
import type { NodeList } from '../../core/change/document-index';
import type { JsonRecord } from '../../core/change/json';
import { jsonEqual } from '../../core/change/json';
import type { JsonEditorValue, JsonNode } from '../../core/change/tokens';
import {
  computeOrderedPrefixContractions,
  type ConstructionSlot,
  type OrderedPrefixEvent,
  type PrefixOccupantFate,
} from '../../core/content-completion';
import { elementSplitOutput } from '../../core/default-storage';
import { ownedRootsOf } from '../../core/element-owned-root-index';
import { readingCovered } from '../../core/property-validity';
import {
  composeRecordOps,
  deriveValue,
  getValueRecords,
  NO_RECORD_OPS,
  withoutValueRoots,
} from '../../core/record-store';
import type { ListPart } from '../../core/representation';
import {
  orphanedValueRoots,
  schemaHasContentRoots,
} from '../../core/root-ownership';
import {
  type CompiledEditorSchema,
  handoverKeysOf,
  splitDroppedContentKeysOf,
  splitDroppedKeysOf,
} from '../../core/schema-compiler';
import {
  gridHoldersOf,
  gridPartsOf,
  leftWithNoGridPart,
  survivalUnder,
} from '../../core/survival';
import { type Path, PathApi } from '../../interfaces/path';
import { getDefined } from '../../internal/get-defined';
import { readNamedRootChildren } from '../../internal/root-location';
import { createDependencies, type Dependencies } from '../facts/dependencies';
import { isEditingChange } from '../facts/editing';
import {
  factsOf,
  isAccepted,
  isJoinAside,
  isRejected,
  NO_FACTS,
  type ReviewFacts,
  standingClaimsOf,
  undecided as isUndecided,
} from '../facts/facts';
import {
  changeOfLink,
  incarnationOf,
  incarnationOfLink,
  type LandedRecord,
  landedOf,
  linkOf,
  putContexts,
  putLanded,
  RESERVES,
  reserveDropsOf,
  reserveNodesIn,
} from '../facts/records';
import { countLedgerWork } from '../ledger/work';
import { cutsOf, joinedShell, joinRejectedCuts } from './cuts';
import {
  type Around,
  type Assignment,
  type Half,
  type Halves,
  leftSupplies,
  type Settled,
  supplies,
  type Verdict,
  verdictOf,
} from './halves';
import { shownOf } from './holders';
import { coverStoredValues, heldNode, heldProps, type Place } from './holds';
import {
  decideKey,
  copyKeyOf,
  type FormatTag,
  type KeyReading,
  type LayerValue,
  splitCopiesOf,
  splitHistoryOf,
  tipsWrittenValue,
} from './layers';
import {
  type AuthoredMark,
  type AuthoredMember,
  AUTHORED_MARKS_KEY,
  type CutTag,
  followsOf,
  heldOf,
  isClaim,
  isPlaceChange,
  isKeyedSplit,
  isSplitEnd,
  isStructureChange,
  type SplitEnd,
  splitNamedBy,
  readAuthoredMarks,
  readMembers,
  dissolveClaimsOf,
  withMembers,
} from './marks';
import {
  putRootSpares,
  type Spare,
  slotKeyOf,
  sparesIn,
  takeSpare,
  withBuiltSpares,
} from './spares';

/**
 * One verdict for every change, as a projection reads them, or one per
 * change, where 'keep' leaves it pending.
 */
export type AuthoredOutcome =
  | 'accept'
  | 'reject'
  | ((changeId: string) => 'accept' | 'keep' | 'reject');

type Completion<N> = Readonly<{
  built: ReadonlyArray<Readonly<{ node: N; slot: ConstructionSlot }>>;
  children: readonly N[];
  /** At each index of `children`, the node before the canonical pass. */
  sources?: readonly N[];
}>;

/**
 * The declarative content facts the resolver reads; it runs no plugin code.
 * A `null` type or parent stands for the root being resolved.
 */
export type AuthoredResolveSchema = Readonly<{
  /**
   * Canonical children at their site, the element and its ancestors nearest
   * first or none at the root, as Editing's completion gives them, and each
   * element it built; `occupant` gives the fate of each prefix slot's
   * starting occupant, and `take` gives the spare a build of the children
   * takes.
   */
  complete?: (
    children: readonly JsonNode[],
    site: readonly JsonRecord[],
    root: string,
    occupant: (slot: number, candidate: JsonNode) => PrefixOccupantFate,
    part?: ListPart,
    take?: (type: string, slot: ConstructionSlot) => JsonNode | null
  ) => Completion<JsonNode>;
  /** Whether `node` can stand in prefix slot `slot` of `root`. */
  fitsPrefix?: (node: JsonNode, slot: number, root: string) => boolean;
  /**
   * A text's properties made canonical for the element it sits in, given by
   * type with the types of its ancestors, nearest first.
   */
  canonicalizeTextProperties?: (
    props: JsonRecord,
    types: readonly string[],
    root: string,
    preferredKey: string
  ) => Readonly<JsonRecord>;
  content: (
    type: string | null,
    root: string
  ) => Readonly<{
    allowsText: boolean;
    max: number | null;
    min: number;
    prefix: number;
  }> | null;
  /**
   * The type Editing's split of `source` gives the element after it at
   * `slot` of the container `site` names, nearest first or none at a root:
   * the slot's own type when `source` cannot stand there.
   */
  continuationType?: (
    source: JsonNode,
    slot: number,
    site: readonly JsonRecord[],
    root: string
  ) => string | null;
  ownership: CompiledEditorSchema;
  /** Whether the schema stores spares, so a block can show an `as` value. */
  storesSpares?: boolean;
}>;

export type AuthoredResolution = Readonly<{
  /** Pending changes the decision waits on, which must be decided with it. */
  blockers: readonly string[];
  children: readonly JsonNode[];
  decided: readonly string[];
  diagnostics: readonly AuthoredProjectionDiagnostic[];
  landed: readonly LandedRecord[];
  /**
   * The stored blocks the decision shows away from their stored place, in the
   * order they land: each lands as the next sibling of `after`, once the
   * placements before it have landed. A block goes with a join it follows,
   * merges into a block that does, or stands, as a rejected split's piece, in
   * the place of the piece it rejoins when the decision empties that piece, or
   * of a removed block when the decision empties the container that held it.
   * It counts only when a line the decision shows lies between its place and
   * its landing point, or it leaves an element the decision shows.
   */
  placements: readonly AuthoredPlacement[];
  /** The blocks the decision hides whole, with the shown block each collapses into. */
  hidden: readonly AuthoredHiddenBlock[];
  /**
   * The root's spare records a storing decision rewrites, by id: each one of
   * a slot it built, marked built, or null for each one once no pending claim
   * could change what completing the root builds.
   */
  spares: ReadonlyMap<string, string | null>;
  /**
   * The node an original node became in the resolved tree, or null when a
   * decision removed it or merged it into the block before it, the canonical
   * form merged a text with its neighbour, or the canonical pass after
   * completion rewrote it.
   */
  resolvedOf: (original: unknown) => JsonNode | null;
  takenWhole: ReadonlySet<unknown>;
  /**
   * Content no level of the schema accepts, such as text an unwrap leaves
   * among blocks.
   */
  unplaceable: boolean;
  /**
   * The elements completion built that `children` holds, which no stored
   * node becomes. One a later completion flattened away is not among them.
   */
  unstored: ReadonlySet<JsonNode>;
}>;

export type AuthoredPlacement = Readonly<{ after: JsonNode; node: JsonNode }>;

export type AuthoredHiddenBlock = Readonly<{
  /** The block's path in the children the decision was given. */
  at: readonly number[];
  /**
   * The path in the resolved children of the shown block it collapses into,
   * or null when it collapses between top-level blocks.
   */
  owner: readonly number[] | null;
}>;

type Node = JsonRecord & { children?: readonly Node[]; text?: string };

const isText = (node: Node) => typeof node.text === 'string';

const notSpare = (member: AuthoredMember) => member.kind !== 'reserve';

/** @internal */
export const acceptedOwnShape = (
  node: Node
): 'bail' | 'drop' | 'keep' | 'liftChildren' | 'mergeUp' => {
  const marks = readAuthoredMarks(node);

  if (marks.some((mark) => mark.kind === 'delete')) return 'drop';

  const joins = !isText(node) && marks.some((mark) => mark.kind === 'join');
  const unwraps = marks.some((mark) => mark.kind === 'unwrap');

  if (
    (joins && unwraps) ||
    marks.some(
      (mark) =>
        mark.kind !== 'insert' &&
        mark.kind !== 'format' &&
        mark.kind !== 'joined' &&
        mark.kind !== 'unwrap' &&
        mark.kind !== 'wrap' &&
        !(mark.kind === 'split' && mark.cut === undefined) &&
        !(joins && mark.kind === 'join')
    )
  ) {
    return 'bail';
  }
  if (joins) return 'mergeUp';

  return unwraps ? 'liftChildren' : 'keep';
};

export type JoinBlock<N> = Readonly<{
  index: number;
  mark: AuthoredMark;
  node: N;
}>;

export type Links<N> = Readonly<{
  sourceOf: (links: Iterable<string>, order: number) => JoinBlock<N> | null;
  holderOf: (link: string, order: number) => JoinBlock<N> | null;
  suggestionJoinsOf: (link: string) => ReadonlyArray<JoinBlock<N>>;
}>;

const nearest = <N>(
  blocks: ReadonlyArray<JoinBlock<N>>,
  order: number
): JoinBlock<N> | undefined => {
  const sorted = blocks.toSorted((left, right) => left.index - right.index);

  return sorted.findLast(({ index }) => index < order) ?? sorted[0];
};

const isKeyedLink = (link: string) =>
  (JSON.parse(link) as unknown[]).length > 2;

// A keyless link has no holder of its own unless a block keeps a keyless join
// of its suggestion, so only a nearest `joined` one makes it inert.
const isLive = (link: string, holder: AuthoredMark['kind'] | undefined) =>
  isKeyedLink(link) ? holder === 'join' : holder !== 'joined';

/**
 * A keyed link is live while the nearest block holding its exact key, before
 * the line or else the first after it, holds a join `isPending` accepts; a
 * live link places its line with the nearest such join of its suggestion
 * before the line, or else the first after it.
 */
const linksIn = <N>(
  visit: (each: (node: N, index: number) => void) => void,
  claimsOf: (node: N) => readonly AuthoredMark[],
  isPending: (mark: AuthoredMark) => boolean
): Links<N> => {
  let holders:
    | Readonly<{
        byLink: Map<string, Array<JoinBlock<N>>>;
        bySuggestion: Map<string, Array<JoinBlock<N>>>;
      }>
    | undefined;
  const holdersIn = () => {
    if (!holders) {
      const byLink = new Map<string, Array<JoinBlock<N>>>();
      const bySuggestion = new Map<string, Array<JoinBlock<N>>>();

      visit((node, index) => {
        for (const mark of claimsOf(node)) {
          if (
            mark.kind !== 'joined' &&
            !(mark.kind === 'join' && isPending(mark))
          ) {
            continue;
          }

          const block = { index, mark, node };
          const key = linkOf(mark);

          byLink.set(key, [...(byLink.get(key) ?? []), block]);
          if (mark.kind === 'join') {
            const suggestion = incarnationOf(mark);

            bySuggestion.set(suggestion, [
              ...(bySuggestion.get(suggestion) ?? []),
              block,
            ]);
          }
        }
      });
      holders = { byLink, bySuggestion };
    }

    return holders;
  };
  const holderOf = (link: string, order: number) =>
    nearest(holdersIn().byLink.get(link) ?? [], order);
  const suggestionJoinsOf = (link: string) =>
    holdersIn().bySuggestion.get(incarnationOfLink(link)) ?? [];
  const placementOf = (link: string, order: number) =>
    isLive(link, holderOf(link, order)?.mark.kind)
      ? nearest(suggestionJoinsOf(link), order)
      : undefined;

  return {
    holderOf: (link, order) => holderOf(link, order) ?? null,
    suggestionJoinsOf,
    sourceOf: (links, order) =>
      nearest(
        [...links].flatMap((link) => placementOf(link, order) ?? []),
        order
      ) ?? null,
  };
};

export const placementLinksIn = <
  N extends Readonly<{ children?: readonly N[] }>,
>(
  eachBlock: (visit: (node: N) => void) => void,
  claimsOf: (node: N) => readonly AuthoredMark[],
  isPending: (mark: AuthoredMark) => boolean
) => {
  const blocks: N[] = [];
  const orders = new Map<N, number>();
  const visit = (node: N) => {
    orders.set(node, blocks.length);
    if (isTextBlock(node)) blocks.push(node);
    else node.children?.forEach(visit);
  };

  eachBlock(visit);

  const links = linksIn<N>((each) => blocks.forEach(each), claimsOf, isPending);

  return (link: string, node: N) =>
    links.sourceOf([link], getDefined(orders.get(node)));
};

export const decidedJoinLeavesInPlace = <M extends AuthoredMark>(
  mark: M,
  rejected: (mark: M) => boolean,
  decided: (mark: M) => boolean
) =>
  (mark.kind === 'join' || mark.kind === 'joined') &&
  (rejected(mark) || (mark.kind === 'joined' && decided(mark)));

/**
 * The keys, by incarnation, of the keyed joins and `joined` claims among an
 * accept's `occurrences` that its resolution leaves no block holding. Such a
 * join is complete, so an undo that brings its mark back leaves it dormant.
 * Two blocks can hold one key, and one that still waits keeps it live.
 */
export const completedJoinKeys = (
  occurrences: Iterable<Readonly<{ mark: AuthoredMark; node: unknown }>>,
  resolvedOf: (original: unknown) => unknown
) => {
  const held = new Map<
    string,
    { incarnation: string; key: string; stays: boolean }
  >();

  for (const { mark, node } of occurrences) {
    if ((mark.kind !== 'join' && mark.kind !== 'joined') || !mark.key) continue;
    const link = linkOf(mark);
    const output = resolvedOf(node);
    const entry = held.get(link) ?? {
      incarnation: incarnationOf(mark),
      key: mark.key,
      stays: false,
    };

    entry.stays ||=
      !!output &&
      readAuthoredMarks(output).some(
        (member) =>
          (member.kind === 'join' || member.kind === 'joined') &&
          linkOf(member) === link
      );
    held.set(link, entry);
  }

  const completed = new Map<string, string[]>();

  for (const { incarnation, key, stays } of held.values()) {
    if (!stays) {
      completed.set(incarnation, [...(completed.get(incarnation) ?? []), key]);
    }
  }

  return completed;
};

/** Whether `node` holds a join not set aside, so lands when accepted. */
export const hasLiveJoinMark = (node: unknown, facts: ReviewFacts) =>
  readAuthoredMarks(node).some(
    (mark) => mark.kind === 'join' && !isJoinAside(facts, mark)
  );

/** @internal */
export const claimsBreakBefore = (node: unknown) =>
  readAuthoredMarks(node).some(
    (mark) =>
      mark.kind === 'join' || (mark.kind === 'split' && mark.cut === undefined)
  );

/** @internal */
export const hasBoundaryMark = (node: unknown) =>
  readAuthoredMarks(node).some(
    (mark) => mark.kind === 'join' || mark.kind === 'split'
  );

type JoinMoment = Readonly<{
  marks: readonly AuthoredMark[];
  own: ReadonlySet<string>;
}>;

const deletesBeforeJoin = (
  mark: AuthoredMark,
  join: JoinMoment,
  facts: ReviewFacts
) =>
  !join.own.has(incarnationOf(mark)) &&
  join.marks.some((joinMark) => facts.happenedBefore(mark, joinMark));

type OrderStamp =
  | Readonly<{ kind: 'before' }>
  | Readonly<{
      key: string;
      kind: 'event' | 'legacy';
      rank: number;
      seq: number;
    }>;

const BEFORE_ALL: OrderStamp = Object.freeze({ kind: 'before' });

const compareOrderStamp = (left: OrderStamp, right: OrderStamp): number => {
  if (left.kind === 'before' && right.kind === 'before') return 0;
  if (left.kind === 'before') return -1;
  if (right.kind === 'before') return 1;
  if (left.kind !== right.kind) return left.kind === 'legacy' ? -1 : 1;
  if (left.rank !== right.rank) return left.rank - right.rank;
  if (left.seq !== right.seq) return left.seq - right.seq;
  if (left.key === right.key) return 0;

  return left.key < right.key ? -1 : 1;
};

const orderStampOf = (mark: AuthoredMark, facts: ReviewFacts): OrderStamp => {
  const key = incarnationOf(mark);
  const event = facts.eventOf(key);
  const seq = 'seq' in mark && typeof mark.seq === 'number' ? mark.seq : -1;

  return event
    ? { key: event.id, kind: 'event', rank: event.lamport, seq }
    : { key, kind: 'legacy', rank: mark.at, seq };
};

const earliestOrderStamp = (
  marks: readonly AuthoredMark[],
  facts: ReviewFacts
): OrderStamp => {
  let best = orderStampOf(marks[0], facts);

  for (let index = 1; index < marks.length; index += 1) {
    const candidate = orderStampOf(marks[index], facts);

    if (compareOrderStamp(candidate, best) < 0) best = candidate;
  }

  return best;
};

/** The review children of a level that hold its prefix slots at the start. */
export const startOccupants = <N>(
  level: readonly N[],
  isInserted: (node: unknown) => boolean
) => level.filter((node) => !isInserted(node));

/**
 * The fate of prefix slot `slot`'s start occupant when `original`, as the
 * review tree holds it, is the slot's candidate: kept when it is that occupant
 * or an inserted node, joined when `contracted` start occupants before
 * `original` leave it in the slot, as Editing reads a join's tokens, and
 * otherwise displaced, so the decision builds a fresh element there and never
 * promotes a later sibling.
 */
export const slotFate = (
  start: readonly unknown[],
  slot: number,
  original: unknown,
  isInserted: (node: unknown) => boolean,
  contracted: (node: unknown) => boolean = () => false
): PrefixOccupantFate => {
  if (original === start[slot] || isInserted(original)) return 'kept';

  const at = start.indexOf(original, slot + 1);

  return at !== -1 && at - start.slice(0, at).filter(contracted).length <= slot
    ? 'joined'
    : 'displaced';
};

/**
 * The start occupants that leave no slot behind them, in Editing's order of
 * events: one a join merged into an earlier block, at `joinedAt`, and one
 * removed at `removedAt` from past the `slots` prefix slots, judged where it
 * stood then, after the contractions before it. A removal from a prefix slot
 * keeps its slot, which Editing fills afresh.
 */
const contractedStart = <N>(
  start: readonly N[],
  slots: number,
  joinedAt: (node: N) => OrderStamp | null,
  removedAt: (node: N) => OrderStamp | null
): ReadonlySet<N> => {
  const events: Array<
    OrderedPrefixEvent<N> & { index: number; stamp: OrderStamp }
  > = [];

  for (const [index, node] of start.entries()) {
    const joined = joinedAt(node);

    if (joined !== null) {
      events.push({ index, kind: 'join', node, stamp: joined });
      continue;
    }

    const removed = removedAt(node);

    if (removed !== null) {
      events.push({ index, kind: 'remove', node, stamp: removed });
    }
  }

  events.sort((a, b) => {
    const cmp = compareOrderStamp(a.stamp, b.stamp);

    return cmp !== 0 ? cmp : a.index - b.index;
  });

  return computeOrderedPrefixContractions(start, slots, events);
};

export const slotDecidingInsertions = <N>(
  level: readonly N[],
  completed: Completion<N>,
  completeHere: (nodes: readonly N[]) => Completion<N>,
  slots: number,
  isStart: (node: N) => boolean,
  isInserted: (node: N) => boolean
): readonly N[] => {
  const occupied = level.findIndex(isStart);
  const front = new Set(
    level.slice(0, (occupied === -1 ? level.length : occupied) + slots)
  );
  const inserted = [...front].filter(isInserted);

  if (inserted.length === 0) return [];

  const without = completeHere(
    level.filter((node) => !front.has(node) || !isInserted(node))
  );

  return prefixHead(completed, slots) === prefixHead(without, slots)
    ? []
    : inserted;
};

/** The types completion puts in the first `slots` places, each it built marked. */
const prefixHead = <N>({ built, children }: Completion<N>, slots: number) =>
  children
    .slice(0, slots)
    .map(
      (node) =>
        `${built.some((item) => item.node === node) ? '+' : ''}${typeOf(
          node as Node
        )}`
    )
    .join(',');

export const isTextBlock = (node: unknown) => {
  const { children, text } = (node ?? {}) as Node;

  return (
    typeof text !== 'string' &&
    !!children &&
    (children.length === 0 || children.some(isText))
  );
};

const typeOf = (node: Node) =>
  typeof node.type === 'string' ? node.type : null;

const withMarks = (node: Node, marks: readonly unknown[]): Node => {
  const { [AUTHORED_MARKS_KEY]: _marks, ...rest } = node;

  return marks.length > 0 ? { ...rest, [AUTHORED_MARKS_KEY]: marks } : rest;
};

export type AuthoredResolveOptions = Readonly<{
  /** Writes the insertions an element built inside pending ones rests on. */
  dependencies?: Dependencies;
  facts?: ReviewFacts;
  /**
   * Resolves for storage: keeps held members and holds rejected deletions of
   * inserted content.
   */
  stores?: boolean;
  /**
   * The rejected changes are withdrawn by their writer, so no later edit can
   * reopen them and their deletions leave no held member.
   */
  withdraws?: boolean;
  /**
   * The part of a root the children resolve as. A part with fewer nodes than
   * its minimum completes even when no decision changed it, because blocks
   * the rest of the root dropped leave the root short.
   */
  part?: ListPart;
  /**
   * Children the caller hides whole before deciding, which the resolution
   * records in `hidden` and otherwise never reads.
   */
  removed?: ReadonlySet<JsonNode>;
  /** The containers the children sit in, nearest first; none at a root. */
  site?: readonly JsonNode[];
  cutIndex?: CutIndex;
  deciding?: DecidingCards | 'every';
  documentRoots?: Readonly<Record<string, readonly JsonNode[]>>;
}>;

type DecidingCards = Readonly<{
  authors: ReadonlySet<string>;
  changes: ReadonlySet<string>;
}>;

type LeftFragment = Readonly<{ block: TextBlock; node: Node; root: string }>;

type CutIndex = Readonly<{
  copiedFrom: (key: string) => readonly SplitCopies[];
  hasRight?: (cut: string) => boolean;
  leftOf?: (cut: string) => LeftFragment | undefined;
}>;

type SplitCopies = Readonly<{
  copied: ReadonlySet<string>;
  cut: CutTag;
  right: Readonly<{ block: Node; root: string }>;
}>;

type CutSides = {
  end?: number;
  endNode?: Node;
  start?: number;
  startNode?: Node;
  tag: CutTag;
};

const propsOf = (node: Node) => {
  const { children: _children, text: _text, ...props } = node;

  return props;
};

type Result = 'accept' | 'keep' | 'reject' | undefined;

/** @internal */
export const isMovedStanding = (node: unknown, mark: AuthoredMark): boolean =>
  mark.kind === 'insert' &&
  readMembers(node).some(
    (member) => member.kind === 'moved' && member.of === incarnationOf(mark)
  );

/** @internal */
export const removes = (mark: AuthoredMark, result: Result) =>
  (mark.kind === 'insert' && result === 'reject') ||
  (mark.kind === 'delete' && result === 'accept');

/**
 * Whether deciding `mark` with `result` removes `node` (false for an
 * Editing-moved standing insertion, whose content survives rejection).
 *
 * @internal
 */
export const markRemovesNode = (
  node: unknown,
  mark: AuthoredMark,
  result: Result
): boolean => removes(mark, result) && !isMovedStanding(node, mark);

/**
 * Whether `mark` is an unmoved pending insertion on `node` (so rejecting it
 * removes `node`).
 *
 * @internal
 */
export const markInsertsNode = (
  node: unknown,
  mark: AuthoredMark
): mark is Extract<AuthoredMark, { kind: 'insert' }> =>
  mark.kind === 'insert' && !isMovedStanding(node, mark);

/** @internal */
export const mergesUp = (mark: AuthoredMark, result: Result) =>
  (mark.kind === 'join' && result === 'accept') ||
  (mark.kind === 'split' &&
    !('side' in mark && mark.side === 'end') &&
    result === 'reject');

/**
 * Whether rejecting `mark` takes away the element that carries it: an
 * insertion's element, a split's second half or a wrap's wrapper.
 *
 * @internal
 */
export const buildsElement = (mark: AuthoredMark) =>
  removes(mark, 'reject') || mergesUp(mark, 'reject') || mark.kind === 'wrap';

/**
 * Whether some verdict on `mark` can change what completing a container
 * builds: on the container, a type or structure change, which picks the
 * content a build waits on; on a child, a removal `removes` decides, a merge
 * `mergesUp` decides or another structure change a build waits on. A format
 * tag on a child changes nothing a completion builds.
 *
 * @internal
 */
export const changesBuild = (mark: AuthoredMark, on: 'child' | 'container') =>
  on === 'container'
    ? isPlaceChange(mark)
    : removes(mark, 'accept') ||
      removes(mark, 'reject') ||
      mergesUp(mark, 'accept') ||
      mergesUp(mark, 'reject') ||
      isStructureChange(mark);

export type BuildReach<N> = Readonly<{
  kept?: (child: N) => boolean;
  min?: number;
  slots: readonly ConstructionSlot[];
  unlistedStanding?: number;
}>;

const minLimitOf = (
  slots: readonly ConstructionSlot[],
  min = 0,
  prefixCount = 0
) => {
  const maxSlot = Math.max(
    ...slots.map((slot) => ('min' in slot ? slot.min : -1))
  );

  return maxSlot < 0 ? -1 : Math.max(maxSlot, min - prefixCount - 1);
};

const someSlotInReach = (
  slots: readonly ConstructionSlot[],
  standingUnderEveryVerdict: number,
  min = 0
) =>
  slots.some((slot) => 'prefix' in slot) ||
  standingUnderEveryVerdict <= minLimitOf(slots, min);

export const decidedMarkRemoves = (
  mark: AuthoredMark,
  decision: 'accept' | 'keep' | 'reject'
) =>
  decision !== 'keep' &&
  (removes(mark, decision) ||
    (mark.kind === 'format' && mark.key === 'type' && decision === 'accept'));

/**
 * The claims that can change what completing a container builds: the
 * container's own and each child's that `changesBuild` names, among those
 * `isPending` keeps, and each pending join a child goes with, which takes
 * the child out of the container when it lands. `claimsOf` reads a node's
 * standing claims, decided ones included, since a follower's own claim can
 * be decided while its join stays pending; `joinOf` gives the pending join
 * a child's link names, as placement reads it, or null.
 *
 * @internal
 */
export const buildClaimsOf = <N extends Readonly<{ children?: readonly N[] }>>(
  container: N | null,
  children: readonly N[],
  claimsOf: (node: N) => readonly AuthoredMark[],
  isPending: (mark: AuthoredMark) => boolean,
  joinOf: (link: string, child: N) => AuthoredMark | null,
  reach?: BuildReach<N>,
  gridHolder?: (node: N) => boolean,
  decidedRemoves?: (mark: AuthoredMark) => boolean
): AuthoredMark[] => {
  const containerPending =
    container === null ? [] : claimsOf(container).filter(isPending);
  const own = containerPending.filter((mark) =>
    changesBuild(mark, 'container')
  );
  const containerFates = new Set(
    containerPending.flatMap((mark) =>
      mark.kind === 'insert' || mark.kind === 'delete'
        ? [`${mark.kind}\u0000${mark.change}\u0000${mark.inc ?? ''}`]
        : []
    )
  );
  const changesChild = (mark: AuthoredMark) =>
    isPending(mark) &&
    changesBuild(mark, 'child') &&
    !(
      (mark.kind === 'insert' || mark.kind === 'delete') &&
      containerFates.has(
        `${mark.kind}\u0000${mark.change}\u0000${mark.inc ?? ''}`
      )
    );
  const removesDecidedChild = (child: N) =>
    decidedRemoves !== undefined &&
    claimsOf(child).some((mark) => !isPending(mark) && decidedRemoves(mark));
  const claimsOnChild = (child: N): AuthoredMark[] => {
    const direct = claimsOf(child).flatMap((mark) => {
      const follows = followsOf(mark);
      const join = follows === undefined ? null : joinOf(follows, child);

      return [...(changesChild(mark) ? [mark] : []), ...(join ? [join] : [])];
    });

    if (direct.length > 0 || !gridHolder?.(child)) return direct;

    return buildClaimsOf(
      child,
      child.children ?? [],
      claimsOf,
      isPending,
      joinOf,
      { slots: [{ min: 0 }] },
      gridHolder,
      decidedRemoves
    );
  };

  const staysAtLeastOne = (child: N, childClaims: readonly AuthoredMark[]) =>
    (childClaims.length === 0 && !removesDecidedChild(child)) ||
    (childClaims.length > 0 &&
      childClaims.every((mark) => mark.kind === 'wrap') &&
      !removesDecidedChild(child) &&
      (child.children ?? []).some(
        (grandchild) =>
          claimsOnChild(grandchild).length === 0 &&
          !removesDecidedChild(grandchild)
      ));
  const prefixStanding = (child: N, childClaims: readonly AuthoredMark[]) =>
    childClaims.length === 0 &&
    !removesDecidedChild(child) &&
    !claimsOf(child).some(
      (mark) =>
        mark.kind === 'format' &&
        mark.key === 'type' &&
        (isPending(mark) || (decidedRemoves?.(mark) ?? false))
    );

  if (reach && own.length === 0) {
    const unlisted = reach.unlistedStanding ?? 0;

    if (!someSlotInReach(reach.slots, unlisted, reach.min)) return [];
    const hasPrefix = reach.slots.some((slot) => 'prefix' in slot);

    if (!hasPrefix) {
      const limit = minLimitOf(reach.slots, reach.min);
      let standing = unlisted;
      let previousStandingIsText = false;
      const found: AuthoredMark[] = [];

      for (const child of children) {
        const childClaims = claimsOnChild(child);

        if (staysAtLeastOne(child, childClaims)) {
          if (reach.kept?.(child) ?? true) {
            const childIsText =
              typeof (child as { text?: unknown }).text === 'string';

            if (!(childIsText && previousStandingIsText)) {
              standing += 1;
              if (standing > limit) return [];
            }
            previousStandingIsText = childIsText;
          }
        } else {
          found.push(...childClaims);
        }
      }

      return found;
    }
  }

  const perChild = children.map(claimsOnChild);
  const claims = [...own, ...perChild.flat()];

  if (!reach || own.length > 0 || claims.length === 0) return claims;

  const prefixCount = Math.max(
    0,
    ...reach.slots.map((slot) => ('prefix' in slot ? slot.prefix + 1 : 0))
  );

  if (
    prefixCount > 0 &&
    (reach.unlistedStanding ?? 0) === 0 &&
    children.length >= prefixCount &&
    children
      .slice(0, prefixCount)
      .every((child, index) => prefixStanding(child, perChild[index] ?? []))
  ) {
    const limit = minLimitOf(reach.slots, reach.min, prefixCount);

    if (limit < 0) return [];

    let standing = 0;
    let previousStandingIsText = false;

    for (let index = prefixCount; index < children.length; index += 1) {
      const child = children[index];

      if (
        (reach.kept?.(child) ?? true) &&
        staysAtLeastOne(child, perChild[index] ?? [])
      ) {
        const childIsText =
          typeof (child as { text?: unknown }).text === 'string';

        if (!(childIsText && previousStandingIsText)) {
          standing += 1;
          if (standing > limit) return [];
        }
        previousStandingIsText = childIsText;
      }
    }

    return claims;
  }

  return claims;
};

export const joinKeysOf = (marks: readonly AuthoredMark[]) =>
  new Set(
    marks.flatMap((mark) => (mark.kind === 'join' ? [linkOf(mark)] : []))
  );

const followerPassage = (
  children: NodeList<Node>,
  claimsOf: (node: Node) => readonly AuthoredMark[]
) => {
  const blocks = textBlocksIn(children, []);
  const firstHolders = new Map<
    string,
    Readonly<{ kind: 'join' | 'joined'; path: Path }>
  >();
  const firstJoins = new Map<string, Path>();
  // Scans only as far as the first block it asks for, so a key beside a join
  // near the top of a long level reads no block past it.
  const firstIn = <T>(found: Map<string, T>, key: string) => {
    while (!found.has(key)) {
      const next = blocks.next();

      if (next.done) break;
      countLedgerWork('joinScans');
      for (const mark of claimsOf(next.value.node)) {
        if (mark.kind !== 'join' && mark.kind !== 'joined') continue;

        const link = linkOf(mark);
        const suggestion = incarnationOf(mark);

        if (!firstHolders.has(link)) {
          firstHolders.set(link, { kind: mark.kind, path: next.value.path });
        }
        if (mark.kind === 'join' && !firstJoins.has(suggestion)) {
          firstJoins.set(suggestion, next.value.path);
        }
      }
    }

    return found.get(key);
  };
  const followsAt = (path: Path) => {
    const keys = new Set<string>();
    let level = children;

    for (const index of path) {
      const node = getDefined(level.at(index));

      for (const mark of claimsOf(node)) {
        const key = followsOf(mark);

        if (key) keys.add(key);
      }
      level = node.children ?? [];
    }

    return keys;
  };

  return {
    /** Whether the block at `path` or an element above it goes with a join. */
    goesWithJoin: (path: Path) => followsAt(path).size > 0,
    passesOver: (path: Path, keys: ReadonlySet<string>) => {
      if (keys.size === 0) return false;

      const follows = followsAt(path);

      if (follows.size === 0) return false;

      const suggestions = new Set([...keys].map(incarnationOfLink));

      // The line goes with the suggestion's first join while its link is
      // live: before that join, the nearest holder of its key is the first.
      return [...follows].some((key) => {
        const suggestion = incarnationOfLink(key);

        if (!suggestions.has(suggestion)) return false;

        const first = firstIn(firstJoins, suggestion);

        if (!first || !PathApi.isBefore(path, first)) return false;

        return isLive(key, firstIn(firstHolders, key)?.kind);
      });
    },
  };
};

export const joinPassage = (
  children: NodeList,
  claimsOf: (node: Node) => readonly AuthoredMark[],
  survives: (node: JsonNode) => boolean
) => ({
  ...followerPassage(children, claimsOf),
  /**
   * Whether the join on the text block at `path` stops before `from`: a
   * surviving element that does not unwrap encloses the block and not
   * `from`, which makes it the join's boundary.
   */
  stopsBefore: (from: Path, path: Path) => {
    const shared = PathApi.common(from, path).length;
    let level = children;

    for (const [depth, index] of path.slice(0, -1).entries()) {
      const node = getDefined(level.at(index));

      if (
        depth >= shared &&
        survives(node) &&
        !claimsOf(node).some((mark) => mark.kind === 'unwrap')
      ) {
        return true;
      }
      level = node.children ?? [];
    }

    return false;
  },
});

type TextBlock = Readonly<{
  ancestors: readonly Node[];
  node: Node;
  path: Path;
}>;

function* textBlocksIn(
  nodes: NodeList<Node>,
  base: Path
): Generator<Readonly<{ node: Node; path: Path }>> {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = getDefined(nodes.at(index));

    if (isText(node)) continue;
    if (isTextBlock(node)) yield { node, path: [...base, index] };
    else yield* textBlocksIn(node.children ?? [], [...base, index]);
  }
}

const textBlocksOf = (children: NodeList<Node>) => {
  const blocks: TextBlock[] = [];
  const collect = (
    nodes: NodeList<Node>,
    ancestors: readonly Node[],
    base: Path
  ) => {
    nodes.forEach((node, index) => {
      const path = [...base, index];

      if (isText(node)) return;
      if (isTextBlock(node)) blocks.push({ ancestors, node, path });
      else collect(node.children ?? [], [...ancestors, node], path);
    });
  };

  collect(children, [], []);

  return blocks;
};

const cutIndexIn = (
  value: JsonEditorValue,
  dependencies: Dependencies,
  schema: AuthoredResolveSchema | null
): CutIndex => {
  const ownedRootsDropLate =
    !!schema && schemaHasContentRoots(schema.ownership);
  let index:
    | Readonly<{
        copies: Map<string, SplitCopies[]>;
        fragments: Map<string, LeftFragment>;
        rights: Set<string>;
      }>
    | undefined;
  const read = () => {
    if (index) return index;
    const fragments = new Map<string, LeftFragment>();
    const copies = new Map<string, SplitCopies[]>();
    const rights = new Set<string>();
    const visit = (nodes: readonly Node[], block: TextBlock, root: string) => {
      for (const node of nodes) {
        for (const tag of cutsOf(node)) {
          if (tag.side === 'end') {
            fragments.set(tag.cut, { block, node, root });
            continue;
          }
          rights.add(tag.cut);
          const copied = splitCopiesOf(dependencies.marks(node), tag.change);

          const entry = {
            copied,
            cut: tag,
            right: { block: block.node, root },
          };

          for (const key of copied) {
            const list = copies.get(key);

            if (list) list.push(entry);
            else copies.set(key, [entry]);
          }
        }
        if (node.children) visit(node.children, block, root);
      }
    };

    for (const [root, children] of [
      ['main', value.children] as const,
      ...Object.entries(value.roots ?? {}),
    ]) {
      for (const block of textBlocksOf(children)) {
        visit(block.node.children ?? [], block, root);
      }
    }
    index = { copies, fragments, rights };

    return index;
  };

  return {
    copiedFrom: (key) => read().copies.get(key) ?? [],
    ...(ownedRootsDropLate
      ? {}
      : {
          hasRight: (cut: string) => read().rights.has(cut),
          leftOf: (cut: string) => read().fragments.get(cut),
        }),
  };
};

export const pastFollowers = (
  children: NodeList<Node>,
  from: number,
  claimsOf: (node: Node) => readonly AuthoredMark[]
) => {
  let end = from;

  while (
    end < children.length &&
    claimsOf(getDefined(children.at(end))).some(
      (mark) => followsOf(mark) !== undefined
    )
  ) {
    end += 1;
  }

  return end;
};

const subtreesOf = (roots: readonly Node[]) => {
  const nodes = new WeakSet<Node>();
  const add = (node: Node) => {
    nodes.add(node);
    for (const child of node.children ?? []) add(child);
  };

  roots.forEach(add);

  return nodes;
};

type Landing = { children: Landing[]; node: Node; parent: Landing | null };

/**
 * The landings phase two made, applied in order to a model of the stored
 * elements, keeping each one that moves a block past a line the resolved
 * tree shows, or out of an element it shows. A landing that passes only
 * lines it does not show already shows where the stored order puts it, and
 * so do all of them when the elements the tree shows keep their stored order
 * and nesting.
 */
const placementsOf = (
  children: readonly Node[],
  landings: readonly AuthoredPlacement[],
  shows: (node: Node) => boolean
): AuthoredPlacement[] => {
  if (landings.length === 0) return [];

  const items = new Map<Node, Landing>();
  const top: Landing = { children: [], node: {}, parent: null };
  const build = (nodes: readonly Node[], parent: Landing) => {
    for (const node of nodes) {
      if (isText(node)) continue;

      const item: Landing = { children: [], node, parent };

      items.set(node, item);
      parent.children.push(item);
      if (!isTextBlock(node)) build(node.children ?? [], item);
    }
  };

  build(children, top);

  const linesOf = (item: Landing): Landing[] =>
    item !== top && isTextBlock(item.node)
      ? [item]
      : item.children.flatMap(linesOf);
  const holds = (outer: Landing, inner: Landing) => {
    for (let at: Landing | null = inner; at; at = at.parent) {
      if (at === outer) return true;
    }

    return false;
  };
  const outline = (item: Landing, into: Array<Node | null> = []) => {
    for (const child of item.children) {
      const shown = shows(child.node);

      if (shown) into.push(child.node);
      outline(child, into);
      if (shown) into.push(null);
    }

    return into;
  };
  const stored = outline(top);
  const placements: AuthoredPlacement[] = [];

  for (const placement of landings) {
    const item = items.get(placement.node);
    const target = items.get(placement.after);

    if (!item || !target || holds(item, target) || holds(target, item)) {
      continue;
    }

    const lines = linesOf(top);
    const own = linesOf(item);
    const first = own[0] ? lines.indexOf(own[0]) : -1;
    const landing = lines.indexOf(getDefined(linesOf(target).at(-1))) + 1;
    const from = getDefined(item.parent);
    const into = getDefined(target.parent);

    if (
      first === -1 ||
      !(
        (first < landing
          ? lines.slice(first + own.length, landing)
          : lines.slice(landing, first)
        ).some((line) => shows(line.node)) ||
        (from !== into && from !== top && shows(from.node))
      )
    ) {
      continue;
    }

    from.children.splice(from.children.indexOf(item), 1);
    into.children.splice(into.children.indexOf(target) + 1, 0, item);
    item.parent = into;
    placements.push(placement);
  }

  const shown = outline(top);

  return shown.length === stored.length &&
    shown.every((node, index) => node === stored[index])
    ? []
    : placements;
};

/**
 * The only implementation of accept and reject. Phase one finds, against the
 * input document, where each accepted join or rejected split lands: it merges
 * its block into the nearest preceding text block the decision keeps, never
 * leaving a container the decision keeps. Phase two rebuilds the document:
 * text goes when one of its insert marks is rejected or one of its delete
 * marks is accepted, a block goes when its own mark says so and nothing
 * inside it survives, and an accepted unwrap or rejected wrap lifts the
 * block's children. Decided format marks keep or restore their values.
 * Undecided marks stay.
 */
export const resolveAuthoredChildren = (
  given: readonly JsonNode[],
  outcome: AuthoredOutcome,
  schema: AuthoredResolveSchema | null = null,
  root = 'main',
  options: AuthoredResolveOptions = {}
): AuthoredResolution =>
  readingCovered({
    cover: () => schema && coverStoredValues(schema.ownership, given),
    read: () =>
      getDefined(resolveIn(given, outcome, schema, root, options, null)),
  });

/**
 * A run that reads one rejected cut's verdict under an assignment: the cut
 * an inline cut's id names, or the right block of a block split, with the
 * left half the deciding run found. It stops once it has the verdict.
 */
type Probe = {
  active: ReadonlySet<string | Node>;
  othersPending: ReadonlySet<string>;
  key: string | Node;
  left: Node;
  /** The keys the deciding run's join takes from the right half. */
  rightKeys: ReadonlySet<string>;
  settled: Settled | undefined;
};

const lineHandover = (
  keys: ReadonlySet<string>,
  decidedPropsOf: (node: Node) => JsonRecord
) => {
  const taken = new Map<Node, JsonRecord>();
  const sources = new Map<Node, Node>();
  const valuesOf = (node: Node): JsonRecord => {
    const passed = taken.get(node);

    if (passed) return passed;

    const props = decidedPropsOf(node);

    return Object.fromEntries(
      [...keys].flatMap((key) =>
        Object.hasOwn(props, key) ? [[key, props[key]]] : []
      )
    );
  };

  return {
    keys,
    takeFrom: (node: Node, source: Node) => {
      sources.set(node, source);
    },
    pass: (node: Node, line: Node) => {
      if (keys.size > 0) taken.set(line, valuesOf(sources.get(node) ?? node));
    },
    takenBy: (line: Node) => taken.get(line),
    apply: (props: JsonRecord, values: JsonRecord) => {
      let next: JsonRecord | null = null;

      for (const key of keys) {
        const has = Object.hasOwn(values, key);

        if (
          has === Object.hasOwn(props, key) &&
          (!has || jsonEqual(props[key], values[key]))
        ) {
          continue;
        }
        next ??= { ...props };
        if (has) next[key] = values[key];
        else delete next[key];
      }

      return next ?? props;
    },
  };
};

const resolveIn = (
  given: readonly JsonNode[],
  outcome: AuthoredOutcome,
  schema: AuthoredResolveSchema | null,
  root: string,
  options: AuthoredResolveOptions,
  probe: Probe | null
): AuthoredResolution | null => {
  const {
    facts = NO_FACTS,
    // Callers that omit `dependencies` do not collect minted context records,
    // so keep stacked insertions inline rather than emitting dangling `in` refs.
    dependencies = createDependencies(facts, undefined, { mint: false }),
    stores = false,
    withdraws = false,
    part,
    removed,
    site = [],
    cutIndex,
    documentRoots,
  } = options;
  const children = removed ? given.filter((node) => !removed.has(node)) : given;
  const outcomeOf = typeof outcome === 'string' ? () => outcome : outcome;
  const pending = (node: unknown) =>
    standingClaimsOf(node, facts, dependencies).filter(
      (mark) => mark.kind !== 'joined'
    );
  const removesOn = (node: unknown, mark: AuthoredMark, result: Result) =>
    markRemovesNode(node, mark, result);
  const isInserted = (node: unknown) =>
    pending(node).some((mark) => markInsertsNode(node, mark));
  const keepsRejectedDeletion = (mark: AuthoredMark) =>
    stores &&
    !withdraws &&
    mark.kind === 'delete' &&
    mark.move === undefined &&
    facts.insertedIncarnations().has(incarnationOf(mark));
  const keptMembers = (
    node: Node,
    pendingMarks: readonly AuthoredMark[],
    keeps: (mark: AuthoredMark) => boolean,
    keepsSpares: boolean
  ) => {
    const pendingSet = new Set<unknown>(pendingMarks);
    const stored = readMembers(node);
    const contextual = pendingMarks.filter((mark) => !stored.includes(mark));
    const resting = contextual.filter((mark) => decisionOf(mark) === 'keep');
    const contextIntact = resting.length === contextual.length;
    const kept = stored.flatMap((member): AuthoredMember[] => {
      if (member.kind === 'held' || member.kind === 'as') {
        return stores ? [member] : [];
      }
      if (member.kind === 'reserve') {
        return stores && keepsSpares ? [member] : [];
      }
      if (member.kind === 'in') {
        return resting.length > 0 && contextIntact ? [member] : [];
      }
      if (member.kind === 'end') return endStands(member) ? [member] : [];
      if (member.kind === 'moved') {
        if (!stores) return [];
        const stillPending = pendingMarks.some(
          (mark) =>
            mark.kind === 'insert' &&
            incarnationOf(mark) === member.of &&
            decisionOf(mark) === 'keep'
        );

        return stillPending ? [member] : [];
      }

      if (isJoinAside(facts, member)) return stores ? [member] : [];

      if (
        decidedJoinLeavesInPlace(
          member,
          (mark) => isRejected(facts, mark),
          (mark) => resultOf(mark) !== 'keep'
        )
      ) {
        return [];
      }

      const settledByVerdict =
        member.kind !== 'joined' && !pendingSet.has(member);

      if (settledByVerdict || keeps(member)) {
        return [member];
      }

      return resultOf(member) === 'reject' && keepsRejectedDeletion(member)
        ? [heldOf(member)]
        : [];
    });

    if (
      resting.length === 0 ||
      (contextIntact && kept.some((member) => member.kind === 'insert'))
    ) {
      return kept;
    }

    return readMembers(
      dependencies.props(withMembers({}, kept), [
        ...resting,
        ...kept.filter(isClaim),
      ])
    );
  };
  const contentOf = (type: string | null) =>
    schema?.content(type, root) ?? null;
  // The spares each container's builds take, by its stored node, and the
  // slots this run's outcome built from them.
  type Pool = Readonly<{ spares: Spare[]; used: Set<string> }>;
  const pools = new Map<object, Pool>();
  const rootSpares = site.length === 0 ? facts.reserves(root) : [];
  /** `container`'s pool, or the root's; `from` adds the spares a join merged. */
  const poolOf = (
    container: Node | undefined,
    from: Node | undefined = container
  ) => {
    const key = container ?? pools;
    let pool = pools.get(key);

    if (!pool) {
      pool = {
        spares: container
          ? [...sparesIn(container)]
          : rootSpares.map((record) => ({ ...record, type: null })),
        used: new Set(),
      };
      pools.set(key, pool);
    }
    if (from && from !== container) {
      for (const spare of sparesIn(from)) {
        if (!pool.spares.includes(spare)) pool.spares.push(spare);
      }
    }

    return pool;
  };
  // Without a schema, a text block a decision empties keeps an empty text.
  // `taken` holds the slots the built elements took spares from, which a
  // committing build counts as built for the rest of the run.
  const complete = (
    nodes: readonly Node[],
    at: readonly Node[],
    startLevel: readonly Node[],
    occupant: (slot: number, candidate: Node) => PrefixOccupantFate,
    listPart: ListPart | undefined,
    pool: Pool,
    commit: boolean
  ): Completion<Node> & Readonly<{ taken: readonly string[] }> => {
    if (!schema?.complete) {
      return {
        built: [],
        children:
          nodes.length === 0 && at.length > 0 && startLevel.some(isText)
            ? [{ text: '' }]
            : mergeTextsWithEqualProps(nodes),
        taken: [],
      };
    }

    const tentative = new Set(pool.used);
    const takenAt = new Map<string, string>();
    const completion = schema.complete(
      nodes as readonly JsonNode[],
      at,
      root,
      occupant,
      listPart,
      pool.spares.length === 0
        ? undefined
        : (nodeType, slot) => {
            const [parentType = null, ...outer] = at.map(typeOf);
            const spare = takeSpare(
              pool.spares,
              parentType,
              nodeType,
              slot,
              tentative
            );

            if (!spare) return null;
            takenAt.set(slotKeyOf(slot), spare.key);

            // A spare stored elsewhere lands here as a moved node does.
            return heldNode(schema.ownership, spare.node, {
              outerTypes: outer.flatMap((outerType) => outerType ?? []),
              parentType,
              root,
            });
          }
    ) as Completion<Node>;
    const taken = completion.built.flatMap(({ slot }) => {
      const key = takenAt.get(slotKeyOf(slot));

      return key ? [key] : [];
    });

    if (commit) for (const key of taken) pool.used.add(key);

    return { ...completion, taken };
  };
  const decided = new Set<string>();
  const unstored = new Set<Node>();
  const waits = new Set<string>();
  const landings = new Map<string, LandedRecord>();
  const diagnostics: AuthoredProjectionDiagnostic[] = [];
  const origins = new Map<object, object>();
  // Elements whose children or properties a decision changed, which the
  // completion pass brings to canonical form, and for each element on the way
  // to one, the indexes of its children that lead there.
  const touched = new WeakSet<Node>();
  const dirtyChildren = new WeakMap<Node, readonly number[]>();
  let unplaceable = false;
  const decisionOf = (mark: AuthoredMark) =>
    isAccepted(facts, mark)
      ? ('accept' as const)
      : isRejected(facts, mark)
        ? ('reject' as const)
        : outcomeOf(mark.change);
  const endStands = (end: SplitEnd) => decisionOf(splitNamedBy(end)) === 'keep';
  const resultOf = (mark: AuthoredMark) => {
    if (isAccepted(facts, mark)) return 'accept';

    const result = outcomeOf(mark.change);

    if (result !== 'keep') decided.add(mark.change);

    return result;
  };
  const wait = (marks: readonly AuthoredMark[]) => {
    for (const mark of marks) {
      if (decisionOf(mark) === 'keep') waits.add(mark.change);
    }
  };
  let { deciding } = options;
  const decidingIn = (
    nodes: readonly Node[],
    into: { authors: Set<string>; changes: Set<string> }
  ) => {
    for (const node of nodes) {
      for (const mark of readAuthoredMarks(node)) {
        if (outcomeOf(mark.change) === 'keep') continue;
        into.authors.add(mark.author);
        into.changes.add(mark.change);
      }
      decidingIn(node.children ?? [], into);
    }

    return into;
  };
  const decidingCards = () =>
    (deciding ??=
      typeof outcome === 'string'
        ? 'every'
        : decidingIn(children, { authors: new Set(), changes: new Set() }));
  const onAnotherCard = (mark: AuthoredMark) => {
    const cards = decidingCards();

    return (
      !isEditingChange(mark.change) &&
      cards !== 'every' &&
      !cards.changes.has(mark.change)
    );
  };
  const onAnotherAuthorsCard = (mark: AuthoredMark) => {
    const cards = decidingCards();

    return (
      onAnotherCard(mark) &&
      cards !== 'every' &&
      !cards.authors.has(mark.author)
    );
  };
  const waitOnOwn = (
    marks: readonly AuthoredMark[],
    apart: (mark: AuthoredMark) => boolean
  ) => {
    for (const mark of marks) {
      if (decisionOf(mark) === 'keep' && !apart(mark)) {
        waits.add(mark.change);
      }
    }
  };
  const waitOnType = (marks: readonly AuthoredMark[]) =>
    waitOnOwn(
      marks.filter((mark) => mark.kind === 'format' && mark.key === 'type'),
      onAnotherAuthorsCard
    );
  const waitOnPlaceChanges = (at: readonly Node[]) => {
    for (const node of at) wait(pending(node).filter(isPlaceChange));
  };
  const subtreeMarks = (node: Node): AuthoredMark[] => [
    ...pending(node),
    ...(node.children ?? []).flatMap(subtreeMarks),
  ];
  const retainedJoins = new Set<Node>();
  const retainedFollowers = new Map<Node, Set<string>>();
  const followerKeyOf = (mark: AuthoredMark) =>
    JSON.stringify([mark.kind, incarnationOf(mark), followsOf(mark)]);
  const retainFollowers = (node: Node, marks: readonly AuthoredMark[]) => {
    if (marks.length === 0) return;

    retainedFollowers.set(
      node,
      new Set([
        ...(retainedFollowers.get(node) ?? []),
        ...marks.map(followerKeyOf),
      ])
    );
  };
  const track = <T extends Node>(node: T, original: object | undefined) => {
    if (original) origins.set(node, original);

    return node;
  };

  const ownRemovalMemo = new WeakMap<Node, boolean>();
  let nextLines: Map<Node, Node> | undefined;
  const keptForPendingJoin = (
    node: Node,
    removing: readonly AuthoredMark[]
  ) => {
    nextLines ??= new Map(
      textBlocksOf(children).flatMap(({ node: line, path }, at, lines) => {
        const next = lines[at + 1];

        return next &&
          next.path.length === path.length &&
          next.path.at(-1) === getDefined(path.at(-1)) + 1 &&
          next.path.slice(0, -1).every((step, depth) => step === path[depth])
          ? [[line, next.node] as const]
          : [];
      })
    );
    const next = nextLines.get(node);

    return (
      !!next &&
      !readAuthoredMarks(node).some((mark) => followsOf(mark) !== undefined) &&
      removing.every(
        (mark) =>
          (mark.kind === 'insert' || mark.kind === 'delete') &&
          !isEditingChange(mark.change)
      ) &&
      !pending(next).some((mark) => removesOn(next, mark, resultOf(mark))) &&
      pending(next).some(
        (mark) =>
          mark.kind === 'join' &&
          !isEditingChange(mark.change) &&
          decisionOf(mark) === 'keep' &&
          removing.every((removal) => removal.author !== mark.author)
      )
    );
  };
  const ownMarkRemoves = (node: Node) => {
    let value = ownRemovalMemo.get(node);

    if (value === undefined) {
      value =
        pending(node).some((mark) => removesOn(node, mark, resultOf(mark))) &&
        !(
          isTextBlock(node) &&
          keptForPendingJoin(
            node,
            pending(node).filter((mark) =>
              removesOn(node, mark, resultOf(mark))
            )
          )
        );
      ownRemovalMemo.set(node, value);
    }

    return value;
  };
  const gridPart = schema ? gridPartsOf(schema.ownership) : () => false;
  const pendingMarksInOwnedRoots = (node: Node): AuthoredMark[] => {
    if (!schema || !documentRoots) return [];

    const visited = new Set<string>();
    const marks: AuthoredMark[] = [];
    const visitNode = (current: Node) => {
      if (isText(current)) return;
      for (const childRoot of ownedRootsOf(schema.ownership, current)) {
        if (
          visited.has(childRoot) ||
          !Object.hasOwn(documentRoots, childRoot)
        ) {
          continue;
        }
        visited.add(childRoot);
        for (const child of documentRoots[childRoot] as readonly Node[]) {
          marks.push(...subtreeMarks(child));
          visitNode(child);
        }
      }
      for (const child of current.children ?? []) visitNode(child);
    };

    visitNode(node);

    return marks;
  };
  const wholeGridPart = (node: Node) => {
    if (!gridPart(node)) return false;
    if (!withdraws) return true;

    return !(
      pending(node).some((mark) => decisionOf(mark) === 'keep') ||
      (node.children ?? [])
        .flatMap(subtreeMarks)
        .some((mark) => decisionOf(mark) === 'keep') ||
      pendingMarksInOwnedRoots(node).some((mark) => decisionOf(mark) === 'keep')
    );
  };
  const takesWhole = (node: Node) =>
    ownMarkRemoves(node) && wholeGridPart(node);
  const decidedWholeByGridPart = (mark: AuthoredMark, above: readonly Node[]) =>
    (mark.kind === 'insert' || mark.kind === 'delete') &&
    above.some(
      (ancestor) =>
        wholeGridPart(ancestor) &&
        pending(ancestor).some(
          (outer) => outer.kind === mark.kind && outer.change === mark.change
        )
    );
  const gridHolder = schema ? gridHoldersOf(schema.ownership) : () => false;
  const { liveContent, survives } = survivalUnder(
    ownMarkRemoves,
    wholeGridPart
  );
  const reading: KeyReading = {
    accepted: (member) => isAccepted(facts, member),
    landed: facts.landed,
    outcome: (tag) =>
      isRejected(facts, tag) ? 'reject' : outcomeOf(tag.change),
    output: elementSplitOutput(schema?.ownership ?? null),
    onAnotherAuthorsCard,
  };
  const decidedPropsOf = (node: Node) =>
    decideFormats(propsOf(node), pending(node), reading)?.props ??
    propsOf(node);
  /** The place of a node under `chain`, its containers nearest first. */
  const placeUnder = (chain: readonly Node[]): Place => {
    const [parent = null, ...outer] = chain.map((node) =>
      typeOf(decidedPropsOf(node))
    );

    return {
      outerTypes: outer.flatMap((type) => type ?? []),
      parentType: parent,
      root,
    };
  };
  /** One side of a cut, from the claims its verdict site already read. */
  const halfOf = (
    node: Node,
    claims: readonly AuthoredMark[],
    place: Place,
    othersStayJoined: (tag: FormatTag) => boolean = () => false
  ): Half => {
    const formats = decideFormats(propsOf(node), claims, {
      ...reading,
      outcome: (tag) =>
        othersStayJoined(tag) ? 'reject' : reading.outcome(tag),
    });
    const values = formats?.props ?? propsOf(node);

    return {
      decided: values,
      splitHistory: splitHistoryOf(claims),
      node,
      pending: claims.filter((mark) => decisionOf(mark) === 'keep'),
      readsCopies: formats?.readsCopies ?? new Set(),
      props: schema
        ? heldProps(schema.ownership, values, { ...place, text: false })
        : values,
    };
  };
  const pendingOf =
    typeof outcome === 'string'
      ? null
      : (node: Node) =>
          pending(node).filter((mark) => decisionOf(mark) === 'keep');
  const valuesOf = (props: Readonly<JsonRecord>) => {
    const { [AUTHORED_MARKS_KEY]: _marks, ...values } = props;

    return values;
  };
  const handover = lineHandover(
    schema ? handoverKeysOf(schema.ownership) : new Set(),
    decidedPropsOf
  );
  const splitDropped: ReadonlySet<string> = schema
    ? splitDroppedKeysOf(schema.ownership)
    : new Set();
  const splitDroppedContent: ReadonlySet<string> = schema
    ? splitDroppedContentKeysOf(schema.ownership)
    : new Set();
  const otherValuesOf = (props: Readonly<JsonRecord>) => {
    const values: JsonRecord = valuesOf(props);

    for (const key of splitDropped) delete values[key];

    return values;
  };
  const probeCutWaits = new Set<string>();
  const settleProbe = (settled: Settled): Settled =>
    probeCutWaits.size === 0
      ? settled
      : {
          waits: [
            ...new Set([
              ...('waits' in settled ? settled.waits : []),
              ...probeCutWaits,
            ]),
          ],
        };
  const probed = new Map<string | Node, Map<string, Settled>>();
  const probeUnder = (
    assignment: Assignment,
    key: string | Node,
    left: Node,
    rightKeys: ReadonlySet<string>,
    othersPending: ReadonlySet<string>
  ) => {
    const id = [
      ...[...assignment].map(([change, action]) => `${action}:${change}`),
      ...[...othersPending].map((change) => `others:${change}`),
    ].join(' ');
    const known = probed.get(key)?.get(id);

    if (known) return known;

    const run: Probe = {
      active: new Set([...(probe?.active ?? []), key]),
      othersPending,
      key,
      left,
      rightKeys,
      settled: undefined,
    };

    resolveIn(
      given,
      (change) => assignment.get(change) ?? outcomeOf(change),
      schema,
      root,
      {
        ...options,
        deciding: decidingCards(),
        dependencies: createDependencies(facts),
        facts,
      },
      run
    );
    const found = getDefined(run.settled);

    probed.set(key, (probed.get(key) ?? new Map()).set(id, found));

    return found;
  };
  // Whether the join the deciding run makes while this probe's changes are
  // pending stores what a join made after them does, so no order of
  // decisions changes the joined values.
  const joinKeeps = (
    key: string | Node,
    halves: Halves,
    rightKeys: ReadonlySet<string>
  ) => {
    const { left, right } = halves;
    const fromLeft = leftSupplies(schema?.ownership ?? null, halves);
    const later = Object.fromEntries(
      [
        ...new Set([
          ...Object.keys(valuesOf(left.decided)),
          ...Object.keys(valuesOf(right.decided)),
        ]),
      ].flatMap((name) => {
        const from = fromLeft(name) ? left.decided : right.decided;

        return Object.hasOwn(from, name) ? [[name, from[name]]] : [];
      })
    );

    return jsonEqual(
      valuesOf(
        decidedPropsOf(
          joinedShell(
            left.node,
            right.node,
            typeof key === 'string' ? key : null,
            dependencies,
            (name) => !rightKeys.has(name)
          )
        )
      ),
      later
    );
  };
  const rightKeysOf = (halves: Halves) => {
    const fromLeft = leftSupplies(schema?.ownership ?? null, halves);

    return new Set(
      [
        ...Object.keys(propsOf(halves.right.node)),
        ...halves.right.pending.flatMap((mark) =>
          mark.kind === 'format' ? [mark.key] : []
        ),
      ].filter((name) => !fromLeft(name))
    );
  };
  const cutVerdict = (
    key: string | Node,
    storedLeft: Node,
    halves: Halves,
    around: Around,
    stays?: (mark: AuthoredMark) => boolean
  ): Verdict | 'wait' => {
    let rightKeys: ReadonlySet<string> | undefined;
    const others = new Set<string>();
    const settleWithOthersPending = (othersPending: ReadonlySet<string>) => {
      const undecided = (mark: AuthoredMark) => {
        if (onAnotherAuthorsCard(mark)) others.add(mark.change);

        return (
          !decidedWholeByGridPart(mark, around.place) &&
          !stays?.(mark) &&
          !othersPending.has(mark.change)
        );
      };
      const unheld = (half: Half) => ({
        ...half,
        pending: half.pending.filter(undecided),
      });

      return verdictOf(
        schema?.ownership ?? null,
        { ...halves, left: unheld(halves.left), right: unheld(halves.right) },
        around,
        {
          pendingOf: pendingOf && ((node) => pendingOf(node).filter(undecided)),
          probe:
            probe && (probe.active.has(key) || probe.active.size >= 4)
              ? null
              : (assignment) =>
                  probeUnder(
                    assignment,
                    key,
                    storedLeft,
                    (rightKeys ??= rightKeysOf(halves)),
                    othersPending
                  ),
          survives,
        }
      );
    };
    let othersPending =
      probe?.key === key ? probe.othersPending : new Set<string>();
    let result = settleWithOthersPending(othersPending);

    if (probe?.key !== key) {
      while (
        'waits' in result &&
        result.waits.length > 0 &&
        result.waits.every(
          (change) => others.has(change) && !othersPending.has(change)
        )
      ) {
        othersPending = new Set([...othersPending, ...result.waits]);
        result = settleWithOthersPending(othersPending);
      }
    }

    if (probe?.key === key) {
      probe.settled = settleProbe(
        probe.left !== storedLeft
          ? { verdict: 'apart' }
          : 'verdict' in result &&
              result.verdict === 'together' &&
              !joinKeeps(key, halves, probe.rightKeys)
            ? { waits: [] }
            : result
      );
    }
    if ('waits' in result) {
      for (const change of result.waits) {
        waits.add(change);
        if (probe && probe.key !== key) probeCutWaits.add(change);
      }

      return 'wait';
    }

    return result.verdict;
  };
  let marksOnText: Set<string> | undefined;
  const textMarksIn = (nodes: readonly Node[], into: Set<string>) => {
    for (const node of nodes) {
      if (typeof node.text === 'string') {
        if (node.text === '') continue;
        for (const mark of readAuthoredMarks(node)) {
          into.add(`${mark.kind} ${incarnationOf(mark)}`);
        }
      } else textMarksIn(node.children ?? [], into);
    }

    return into;
  };
  const marksNonEmptyText = (mark: AuthoredMark) =>
    (marksOnText ??= textMarksIn(children, new Set())).has(
      `${mark.kind} ${incarnationOf(mark)}`
    );
  // Insert and delete marks of content the decision leaves standing, whose
  // own decisions say whether it stays.
  const contentMarksIn = (node: Node): AuthoredMark[] => [
    ...(ownMarkRemoves(node)
      ? []
      : pending(node).filter(
          (mark) => mark.kind === 'insert' || mark.kind === 'delete'
        )),
    ...(node.children ?? []).flatMap(contentMarksIn),
  ];
  const structureOf = (node: Node) => {
    let editingJoin = false;
    let join = false;
    let unwrap = false;

    for (const mark of pending(node)) {
      const result = resultOf(mark);

      if (mergesUp(mark, result) && !isStranded(node, mark)) {
        join = true;
        if (isEditingChange(mark.change)) editingJoin = true;
      }
      if (
        (mark.kind === 'unwrap' && result === 'accept') ||
        (mark.kind === 'wrap' && result === 'reject')
      ) {
        unwrap = true;
      }
    }

    return { editingJoin, join: join || joinsSource.has(node), unwrap };
  };

  const outsideTakenPart = ({ ancestors }: TextBlock) =>
    !ancestors.some(takesWhole);
  const blocks = textBlocksOf(children).filter(outsideTakenPart);
  // A keyed block split names the line it cut by the `end` member it left
  // there. Rejecting it joins that line with the first block the decision
  // keeps after it in its parent, when that block is a text block, and a
  // right half that is not that block stays where it is. Accepting the join
  // the split follows takes the right half along only while it is that
  // block. Both read the line and what stands after it, which no other
  // decision moves.
  const sourceLines = new Map<string, TextBlock>();

  for (const block of blocks) {
    for (const member of readMembers(block.node)) {
      if (isSplitEnd(member) && !sourceLines.has(linkOf(member))) {
        sourceLines.set(linkOf(member), block);
      }
    }
  }
  const keptAfter = ({ ancestors, path }: TextBlock) => {
    const siblings = ancestors.at(-1)?.children ?? children;

    for (let at = getDefined(path.at(-1)) + 1; at < siblings.length; at += 1) {
      const sibling = getDefined(siblings[at]);

      if (survives(sibling)) return sibling;
    }

    return null;
  };
  const sourceOf = (mark: AuthoredMark) => {
    const source = isKeyedSplit(mark)
      ? sourceLines.get(linkOf(mark))
      : undefined;

    return source && survives(source.node) ? source : undefined;
  };
  const movedAway = (mark: AuthoredMark, node: Node) => {
    const source = sourceOf(mark);

    return !!source && keptAfter(source) !== node;
  };
  const strandedOn = new Map<Node, Set<string>>();
  const joinsSource = new Map<Node, AuthoredMark>();
  const isStranded = (node: Node, mark: AuthoredMark) =>
    isKeyedSplit(mark) && (strandedOn.get(node)?.has(linkOf(mark)) ?? false);

  // A pending whole-line claim on the line after the one a rejected split cut
  // decides which line the cut line joins, so the reject waits for it.
  const lineAfter = ({ ancestors, path }: TextBlock) =>
    (ancestors.at(-1)?.children ?? children)[getDefined(path.at(-1)) + 1];
  // A claim of the line alone, not of the element around it, such as a table
  // inserted or deleted whole.
  const ownLineClaims = (line: Node | undefined, { ancestors }: TextBlock) => {
    const around = new Set(
      readAuthoredMarks(ancestors.at(-1)).map((mark) => mark.change)
    );

    return readAuthoredMarks(line).filter((mark) => !around.has(mark.change));
  };
  const pendingLineClaims = (line: TextBlock, split: AuthoredMark) =>
    ownLineClaims(lineAfter(line), line).filter(
      (mark) =>
        (mark.kind === 'insert' || mark.kind === 'delete') &&
        mark.change !== split.change &&
        isUndecided(facts, mark) &&
        outcomeOf(mark.change) === 'keep'
    );

  for (const { node } of blocks) {
    for (const mark of readAuthoredMarks(node)) {
      if (
        !isKeyedSplit(mark) ||
        !isUndecided(facts, mark) ||
        outcomeOf(mark.change) !== 'reject'
      ) {
        continue;
      }

      const line = sourceLines.get(linkOf(mark));

      if (!line) continue;

      const waitsOn = pendingLineClaims(line, mark);

      if (waitsOn.length > 0) {
        for (const claim of waitsOn) waits.add(claim.change);
        continue;
      }

      // When a decision removes the line the split cut, the break goes with
      // it and the right half stays where it stands.
      const cut = survives(line.node);

      if (cut && !movedAway(mark, node)) continue;
      strandedOn.set(
        node,
        new Set([...(strandedOn.get(node) ?? []), linkOf(mark)])
      );
      if (!cut) continue;
      const next = keptAfter(getDefined(sourceOf(mark)));

      if (next && isTextBlock(next) && !joinsSource.has(next)) {
        joinsSource.set(next, mark);
      }
    }
  }

  // Accepting the deletion of the line a pending split cut, or a join of the
  // line after it, removes the break that split made, so that decision waits
  // for the split.
  const decidedNow = (mark: AuthoredMark, verdict: 'accept' | 'reject') =>
    isUndecided(facts, mark) && outcomeOf(mark.change) === verdict;

  for (const line of sourceLines.values()) {
    const removesBreak =
      ownLineClaims(line.node, line).some(
        (mark) => mark.kind === 'delete' && decidedNow(mark, 'accept')
      ) ||
      ownLineClaims(lineAfter(line), line).some(
        (mark) => mark.kind === 'join' && decidedNow(mark, 'accept')
      );

    if (!removesBreak) continue;
    for (const member of readMembers(line.node)) {
      if (isSplitEnd(member) && endStands(member)) waits.add(member.change);
    }
  }

  // Phase one: where each decided join lands.
  const mergedInto = new Map<Node, Node>();
  const mergedBlocks = new Map<Node, Node[]>();
  const pendingOnMergedText = new Set<string>();
  const mergesBeyondMark = (node: Node, mark: AuthoredMark) =>
    pendingOnMergedText.has(incarnationOf(mark)) &&
    (mergedBlocks.get(node) ?? []).some(
      (block) =>
        !pending(block).some(
          (other) =>
            other.kind === mark.kind &&
            incarnationOf(other) === incarnationOf(mark)
        )
    );
  const emptiedTargets = new Set<Node>();
  const standsFor = new Map<Node, Node>();
  const standsIn = new Set<Node>();
  const lastIn = (links: ReadonlyMap<Node, Node>) => (node: Node) => {
    let current = node;

    for (let next = links.get(current); next; next = links.get(current)) {
      current = next;
    }

    return current;
  };
  const finalOf = lastIn(mergedInto);
  const standingOf = lastIn(standsFor);
  const keepsContent = (target: Node, join: JoinMoment) => {
    const { liveContent: liveAt } = survivalUnder<Node>(
      (node) =>
        pending(node).some(
          (mark) =>
            removesOn(node, mark, resultOf(mark)) &&
            (mark.kind !== 'delete' || deletesBeforeJoin(mark, join, facts))
        ),
      gridPart
    );

    return (
      (target.children ?? []).some(liveAt) ||
      (mergedBlocks.get(target) ?? []).some((block) =>
        (block.children ?? []).some(liveAt)
      )
    );
  };
  const emptiedByJoin = (target: Node, join: JoinMoment, editing: boolean) => {
    const ownRemoved = (child: Node) =>
      pending(child).some(
        (mark) =>
          mark.kind === 'delete' &&
          resultOf(mark) === 'accept' &&
          join.own.has(incarnationOf(mark))
      );
    const { liveContent: liveNow } = survivalUnder<Node>(
      () => false,
      wholeGridPart
    );
    const { liveContent: liveAfter } = survivalUnder<Node>(
      ownRemoved,
      wholeGridPart
    );
    const pieces = [target, ...(mergedBlocks.get(target) ?? [])];
    const hasLiveNow = pieces.some((block) =>
      (block.children ?? []).some(liveNow)
    );
    const hasLiveAfter = pieces.some((block) =>
      (block.children ?? []).some(liveAfter)
    );

    return editing ? !hasLiveNow : hasLiveNow && !hasLiveAfter;
  };
  const { liveContent: keptContent } = survivalUnder<Node>(
    (node) =>
      pending(node).some(
        (mark) =>
          removesOn(node, mark, decisionOf(mark)) ||
          ((mark.kind === 'delete' || markInsertsNode(node, mark)) &&
            decisionOf(mark) === 'keep')
      ),
    wholeGridPart
  );
  const joinOf = (node: Node) => {
    const source = joinsSource.get(node);
    const marks = [
      ...pending(node).filter(
        (mark) => mergesUp(mark, resultOf(mark)) && !isStranded(node, mark)
      ),
      ...(source ? [source] : []),
    ];

    return {
      marks,
      own: new Set(marks.map(incarnationOf)),
    };
  };
  const rejoinsSplit = (node: Node) =>
    pending(node).some(
      (mark) =>
        mark.kind === 'split' &&
        resultOf(mark) === 'reject' &&
        !isStranded(node, mark)
    );
  // The rejected split a block rejoins the line before it by, unless an
  // accepted join merges it whatever the halves read.
  const rejectedSplitOf = (node: Node, claims: readonly AuthoredMark[]) =>
    claims.some((mark) => mark.kind === 'join' && resultOf(mark) === 'accept')
      ? undefined
      : claims.find(
          (mark) =>
            mark.kind === 'split' &&
            mark.cut === undefined &&
            resultOf(mark) === 'reject' &&
            !isStranded(node, mark)
        );
  // Each rejoined block, with the target's half it was judged against.
  const rejoined = new Map<Node, Half>();
  /**
   * The left half a rejected block split rejoins `into` with, or null when
   * the halves stay apart or wait. `own` and `target` are the blocks'
   * claims, which phase one already read.
   */
  const rejoinOf = (
    cut: AuthoredMark,
    node: Node,
    own: readonly AuthoredMark[],
    into: Node,
    target: readonly AuthoredMark[],
    ancestors: readonly Node[]
  ): Half | null => {
    const chain: readonly Node[] = [...[...ancestors].reverse(), ...site];
    const place = placeUnder(chain);
    const uncopied = (tag: FormatTag) =>
      onAnotherAuthorsCard(tag) &&
      !own.some((mark) => mark.kind === 'format' && mark.id === tag.id);
    const left = halfOf(into, target, place, uncopied);
    // A save from before the recorder tagged the continuation's type shows
    // only the type Editing's split would have forced there.
    const typed = own.some(
      (mark) =>
        mark.kind === 'format' &&
        mark.key === 'type' &&
        mark.change === cut.change
    );
    const forced =
      typed || !schema?.continuationType
        ? null
        : schema.continuationType(
            { ...left.props, children: into.children ?? [] } as JsonNode,
            (ancestors.at(-1)?.children ?? children).indexOf(node),
            chain,
            root
          );

    return cutVerdict(
      node,
      into,
      {
        change: cut.change,
        forced,
        left,
        place,
        right: halfOf(node, own, place),
      },
      { between: [], place: chain },
      (mark) =>
        (mark.kind === 'insert' || mark.kind === 'delete') &&
        mark.author !== cut.author &&
        decisionOf(mark) === 'keep'
    ) === 'together'
      ? left
      : null;
  };
  const landingOf = (node: Node, into: Node) => {
    const rejoins = rejoinsSplit(node);

    if (!rejoins && !ownMarkRemoves(into)) {
      return { merges: true, reads: [] };
    }

    // Content no pending change touches keeps the piece either way.
    const reads = (into.children ?? []).some(keptContent)
      ? []
      : (into.children ?? []).flatMap(contentMarksIn);

    const shapedByAnother = () =>
      pending(into).some(
        (mark) =>
          (isStructureChange(mark) && onAnotherCard(mark)) ||
          (mark.kind === 'format' &&
            isUndecided(facts, mark) &&
            onAnotherAuthorsCard(mark))
      );
    const keepsSplitDroppedContent = () => {
      if (splitDroppedContent.size === 0) return false;

      const intoProps = decidedPropsOf(into);

      for (const key of splitDroppedContent) {
        if (
          Object.hasOwn(intoProps, key) ||
          pending(into).some(
            (mark) => mark.kind === 'format' && mark.key === key
          )
        ) {
          return true;
        }
      }

      return false;
    };
    return !rejoins ||
      keepsContent(into, joinOf(node)) ||
      shapedByAnother() ||
      keepsSplitDroppedContent()
      ? { merges: true, reads }
      : { merges: false, reads: [...reads, ...subtreeMarks(into)] };
  };
  const emptyLines = new Map<Node, Node | null>();
  // The spare slots each host's line took, built only once its piece lands.
  const lineSpares = new Map<Node, readonly string[]>();
  const landedSpares = new Map<Node, Set<string>>();
  const emptyLineOf = (host: Node, outer: readonly Node[]) => {
    let line = emptyLines.get(host);

    if (line === undefined) {
      const props = decidedPropsOf(host);
      const hasPrefixSlots = (contentOf(typeOf(props))?.prefix ?? 0) > 0;
      const refill = hasPrefixSlots
        ? null
        : complete(
            [],
            [{ ...props, children: [] }, ...outer],
            host.children ?? [],
            () => 'kept',
            undefined,
            poolOf(host),
            false
          );
      const built = refill?.children ?? [];

      line =
        built.length === 1 &&
        (built[0].children ?? []).every((child) => child.text === '')
          ? built[0]
          : null;
      emptyLines.set(host, line);
      if (line && refill) lineSpares.set(host, refill.taken);
    }

    return line;
  };
  const landLine = (host: Node) => {
    const pool = poolOf(host);
    const landed = landedSpares.get(host) ?? new Set();

    for (const key of lineSpares.get(host) ?? []) {
      pool.used.add(key);
      landed.add(key);
    }
    landedSpares.set(host, landed);
  };
  const emptiedDepthOf = (ancestors: readonly Node[]) => {
    const depth = ancestors.findLastIndex(survives);
    const host = ancestors[depth];

    return host &&
      (structureOf(host).unwrap || !(host.children ?? []).some(survives))
      ? depth
      : -1;
  };
  const emptiedPlaceOf = (
    { ancestors, node }: TextBlock,
    depth: number,
    split: Node
  ) => {
    const host = ancestors[depth];

    if (structureOf(host).unwrap) return null;

    const outer = [...ancestors.slice(0, depth).toReversed(), ...site];
    const line = emptyLineOf(host, outer);

    if (
      !line ||
      pending(split).some(
        (mark) => mark.kind === 'format' && !splitDropped.has(mark.key)
      ) ||
      !jsonEqual(otherValuesOf(propsOf(line)), otherValuesOf(propsOf(split)))
    ) {
      return null;
    }

    const occupant = ancestors[depth + 1] ?? node;
    const removal = [
      ...(occupant.children ?? []).flatMap(contentMarksIn),
      ...cutsOf(occupant),
    ];
    const emptying = pending(host);
    const refilling = outer.flatMap((item) =>
      pending(item).filter(
        (mark) => mark.kind === 'insert' || isStructureChange(mark)
      )
    );

    return {
      host,
      line,
      occupant,
      reads: [...removal, ...emptying, ...refilling],
    };
  };
  const holderClaims = (node: Node) => [
    ...pending(node),
    ...readAuthoredMarks(node).filter(({ kind }) => kind === 'joined'),
  ];
  const links = linksIn<Node>(
    (each) => blocks.forEach(({ node }, index) => each(node, index)),
    holderClaims,
    () => true
  );
  // Blocks that go with a pending join, in document order, each with the
  // number of lines before it, which orders it among the join's blocks.
  const followers: Array<
    Readonly<{
      follows: ReadonlySet<string>;
      node: Node;
      order: number;
    }>
  > = [];
  const followerOrders = new Map<Node, number>();
  let lines = 0;
  const collectFollowers = (nodes: readonly Node[]) => {
    for (const node of nodes) {
      if (isText(node)) continue;

      const follows = new Set(
        pending(node).flatMap((mark) => {
          const key = followsOf(mark);

          return key && !movedAway(mark, node) ? [key] : [];
        })
      );

      if (follows.size > 0) {
        followers.push({ follows, node, order: lines });
        followerOrders.set(node, lines);
      }
      if (isTextBlock(node)) lines += 1;
      else collectFollowers(node.children ?? []);
    }
  };

  collectFollowers(children);

  const passage = joinPassage(children, holderClaims, survives);
  const precedesJoin = ({ path }: TextBlock, keys: ReadonlySet<string>) =>
    followers.length > 0 && passage.passesOver(path, keys);

  blocks.forEach(({ ancestors, node }, index) => {
    const { editingJoin, join } = structureOf(node);

    if (!join) return;
    const othersPendingOnText = (mark: AuthoredMark) =>
      !editingJoin &&
      (mark.kind === 'insert' || mark.kind === 'delete') &&
      onAnotherAuthorsCard(mark) &&
      marksNonEmptyText(mark);
    let target: Node | null = null;
    const waited =
      editingJoin || (node.children ?? []).some(keptContent)
        ? []
        : contentMarksIn(node);
    const land = (effect?: () => void) => {
      const waiting = waited.filter(
        (mark) =>
          !decidedWholeByGridPart(mark, ancestors) &&
          !(decisionOf(mark) === 'keep' && othersPendingOnText(mark))
      );

      if (target && effect) {
        for (const mark of waited) {
          if (decisionOf(mark) === 'keep' && othersPendingOnText(mark)) {
            pendingOnMergedText.add(incarnationOf(mark));
          }
        }
      }

      if (
        waiting.some((mark) => decisionOf(mark) === 'keep') &&
        pending(node).some(
          (mark) => mark.kind === 'join' && isEditingChange(mark.change)
        )
      ) {
        retainedJoins.add(node);
        return;
      }
      waitOnOwn(waiting, onAnotherAuthorsCard);
      effect?.();
    };

    if (!survives(node)) {
      land();
      return;
    }

    const boundary =
      [...ancestors]
        .reverse()
        .find(
          (ancestor) => survives(ancestor) && !structureOf(ancestor).unwrap
        ) ?? null;
    // Rejecting a split makes its pieces one block again, and both pieces
    // carry the insertions of the block that was cut. A piece that goes only
    // because one of those insertions goes is still the block the rejected
    // split rejoins, which this block's surviving content keeps.
    const cutFrom = rejoinsSplit(node)
      ? new Set(
          pending(node).flatMap((mark) =>
            mark.kind === 'insert' ? [incarnationOf(mark)] : []
          )
        )
      : null;
    const rejoins = (candidate: Node) => {
      const removing = pending(candidate).filter((mark) =>
        removesOn(candidate, mark, resultOf(mark))
      );

      return (
        !!cutFrom &&
        removing.length > 0 &&
        removing.every(
          (mark) => mark.kind === 'insert' && cutFrom.has(incarnationOf(mark))
        )
      );
    };

    const keys = new Set(
      pending(node).flatMap((mark) =>
        mark.kind === 'join' ? [linkOf(mark)] : []
      )
    );

    let seeksEmptied = !!cutFrom;
    let emptied: ReturnType<typeof emptiedPlaceOf> = null;

    for (let previous = index - 1; previous >= 0; previous -= 1) {
      const candidate = blocks[previous];

      if (boundary && !candidate.ancestors.includes(boundary)) {
        // Unwrapping the boundary would let the join reach further, so its
        // pending enclosure decides with the join.
        waited.push(
          ...pending(boundary).filter(
            (mark) => mark.kind === 'unwrap' || mark.kind === 'wrap'
          )
        );
        break;
      }
      if (emptiedTargets.has(candidate.node)) continue;
      if (!survives(candidate.node) && !rejoins(candidate.node)) {
        const depth = seeksEmptied ? emptiedDepthOf(candidate.ancestors) : -1;

        if (depth >= 0) {
          seeksEmptied = false;
          emptied = emptiedPlaceOf(candidate, depth, node);
          if (emptied) break;
        }
        continue;
      }
      if (precedesJoin(candidate, keys)) continue;
      target = finalOf(candidate.node);
      break;
    }

    const stand = (into: Node) =>
      land(() => {
        emptiedTargets.add(into);
        standsFor.set(into, node);
        standsIn.add(node);
      });

    if (emptied) {
      waited.push(...emptied.reads);
      // The piece lands as the line completion builds in the container, so
      // it takes that line's values, as it does when the container was
      // completed by an earlier decision.
      handover.takeFrom(emptied.occupant, emptied.line);
      landLine(emptied.host);
      stand(emptied.occupant);
      return;
    }
    // With no block to merge into, the join drops and its block stays.
    if (!target) {
      land();
      return;
    }

    const into = target;
    const landing = landingOf(node, into);

    // The target's own pending content and enclosure decide whether the join
    // reaches it.
    const intoClaims = pending(into);

    waited.push(
      ...intoClaims.filter((mark) =>
        CONTENT_AND_ENCLOSURE_KINDS.has(mark.kind)
      ),
      ...landing.reads
    );
    if (!landing.merges) {
      stand(into);
      return;
    }
    const own = pending(node);
    const cut = rejectedSplitOf(node, own);
    const left = cut && rejoinOf(cut, node, own, into, intoClaims, ancestors);

    // A rejected split waits only on what its verdict reads. An accepted join
    // lands with the block's own pending marks, which decide with it, except
    // the format tags an Editing join drops with the block.
    if (!cut) {
      waited.push(...(editingJoin ? own.filter(shapesMergedLine) : own));
    } else if (!left) {
      land();
      return;
    }
    land(() => {
      if (left) rejoined.set(node, left);
      if (
        !cut &&
        handover.keys.size > 0 &&
        typeOf(decidedPropsOf(into)) === typeOf(decidedPropsOf(node)) &&
        emptiedByJoin(into, joinOf(node), editingJoin) &&
        (ancestors.length > 0 ||
          site.length > 0 ||
          blocks.some(
            (block) =>
              block.node !== into && block.node !== node && survives(block.node)
          ) ||
          (node.children ?? []).some(
            (child) =>
              liveContent(child) &&
              !pending(child).some(
                (mark) =>
                  mark.kind === 'insert' &&
                  joinOf(node).own.has(incarnationOf(mark))
              )
          ))
      ) {
        handover.pass(node, into);
      }
      mergedInto.set(node, into);
      mergedBlocks.set(into, [...(mergedBlocks.get(into) ?? []), node]);
    });
  });

  if (probe && typeof probe.key !== 'string') {
    probe.settled ??= settleProbe({
      verdict: survives(probe.left) ? 'apart' : 'gone',
    });

    return null;
  }

  // A block that goes with an accepted join lands right after the joined
  // line, wherever the join takes it.
  const placedAfter = new Map<Node, Node[]>();
  const placed = new Set<Node>();
  const editingClaimOutlivesItsJoin = (mark: AuthoredMark, order: number) => {
    const link = getDefined(followsOf(mark));
    const change = changeOfLink(link);

    if (
      !isEditingChange(mark.change) ||
      resultOf(mark) !== 'accept' ||
      isEditingChange(change)
    ) {
      return false;
    }
    if (!isLive(link, links.holderOf(link, order)?.mark.kind)) return true;

    const keyedJoinCanReturn =
      isKeyedLink(link) &&
      !links
        .suggestionJoinsOf(link)
        .some(
          (holder) => holder.mark.kind === 'join' && survives(holder.node)
        ) &&
      outcomeOf(change) === 'keep';

    return keyedJoinCanReturn;
  };

  for (const { follows, node, order } of followers) {
    const claims = pending(node).filter(
      (mark) => followsOf(mark) && !movedAway(mark, node)
    );

    if (
      rejoinsSplit(node) ||
      mergedInto.has(node) ||
      standsIn.has(node) ||
      !survives(node)
    ) {
      continue;
    }

    const source = links.sourceOf(follows, order);

    if (
      stores &&
      (!source || !survives(source.node) || decisionOf(source.mark) === 'keep')
    ) {
      retainFollowers(
        node,
        claims.filter((mark) => editingClaimOutlivesItsJoin(mark, order))
      );
    }
    if (!source || !survives(source.node)) continue;

    const anchor = mergedInto.has(source.node)
      ? standingOf(finalOf(source.node))
      : standsIn.has(source.node)
        ? standingOf(source.node)
        : null;

    if (anchor && resultOf(source.mark) === 'accept') {
      placed.add(node);
      placedAfter.set(anchor, [...(placedAfter.get(anchor) ?? []), node]);
      continue;
    }
    if (emptiedTargets.has(node)) continue;

    const accepted = claims.filter(
      (mark) =>
        resultOf(mark) === 'accept' &&
        links.sourceOf([getDefined(followsOf(mark))], order) !== null
    );

    if (decisionOf(source.mark) === 'keep') retainFollowers(node, accepted);
  }

  // A merge removes the break at the end of every line but the last, so only
  // the last merged line's ends stand on the merged line.
  const lastMerged = (node: Node): Node => {
    const last = mergedBlocks.get(node)?.at(-1);

    return last ? lastMerged(last) : node;
  };
  const joinedOf = (node: Node): AuthoredMember[] =>
    (mergedBlocks.get(node) ?? []).flatMap((block) => [
      ...readMembers(block).filter(
        (member) => member.kind === 'joined' && decisionOf(member) === 'keep'
      ),
      ...joinedOf(block),
    ]);
  const joinedCarriedTo = (node: Node): AuthoredMember[] => {
    const last = lastMerged(node);

    return [
      ...joinedOf(node),
      ...(last === node
        ? []
        : readMembers(last).filter(
            (member): member is SplitEnd =>
              isSplitEnd(member) && endStands(member)
          )),
    ];
  };
  const movedWith = (node: Node): Node[] => {
    if (!emptiedTargets.has(node)) {
      return [node, ...(mergedBlocks.get(node) ?? [])];
    }

    const line = standsFor.get(node);

    return [node, ...(line ? movedWith(line) : [])];
  };

  const ownJoinWaits = (previous: Node, previousIndex: number) => {
    const target = finalOf(previous);

    if (emptiedTargets.has(target) || placedAfter.has(standingOf(target))) {
      return true;
    }

    for (let at = previousIndex - 1; at >= 0; at -= 1) {
      const middle = getDefined(blocks[at]);

      if (middle.node === target) return false;

      const emptiedDepth = emptiedDepthOf(middle.ancestors);
      const emptiedHost =
        emptiedDepth >= 0 ? middle.ancestors[emptiedDepth] : undefined;

      if (
        (survives(middle.node) &&
          !mergedInto.has(middle.node) &&
          !placed.has(middle.node) &&
          !standsIn.has(middle.node)) ||
        (emptiedHost !== undefined && !structureOf(emptiedHost).unwrap)
      ) {
        return true;
      }
    }

    return true;
  };

  // A pending join waits on a decision that removes the block it would join.
  blocks.forEach(({ ancestors, node }, index) => {
    const joins = pending(node).filter(
      (mark) => mark.kind === 'join' && decisionOf(mark) === 'keep'
    );

    // A block the decision removes takes its pending join with it.
    if (joins.length === 0 || !survives(node)) return;

    const container = ancestors.at(-1);
    const keys = new Set(joins.map(linkOf));
    let before = index - 1;

    while (before >= 0 && precedesJoin(getDefined(blocks[before]), keys)) {
      before -= 1;
    }

    const candidate = blocks[before];
    const previous =
      candidate && (!container || candidate.ancestors.includes(container))
        ? candidate.node
        : null;

    if (!previous) return;
    if (mergedInto.has(previous)) {
      if (ownJoinWaits(previous, before)) {
        waitOnOwn(joins, onAnotherAuthorsCard);
      }
    } else if (!survives(previous) || emptiedTargets.has(previous)) {
      waitOnOwn(joins, onAnotherAuthorsCard);
    }
  });

  const cutSides = new Map<string, CutSides>();
  const holdsRejectedSplitCopies = (node: Node) => {
    const own = new Set(cutsOf(node).map(({ change }) => change));

    return readAuthoredMarks(node).some(
      (mark) =>
        mark.kind === 'format' &&
        mark.split !== undefined &&
        !own.has(mark.split) &&
        decisionOf(mark) === 'reject'
    );
  };
  let holdsRejectedCopies = false;
  const collectCuts = (nodes: readonly Node[], index: number) => {
    for (const child of nodes) {
      holdsRejectedCopies ||= holdsRejectedSplitCopies(child);
      for (const cut of cutsOf(child)) {
        const sides = cutSides.get(cut.cut) ?? { tag: cut };

        sides[cut.side] = index;
        sides[cut.side === 'end' ? 'endNode' : 'startNode'] = child;
        cutSides.set(cut.cut, sides);
      }
      if (child.children) collectCuts(child.children, index);
    }
  };

  blocks.forEach(({ node }, index) => collectCuts(node.children ?? [], index));
  const joinsCuts =
    [...cutSides.values()].some(({ tag }) => decisionOf(tag) === 'reject') ||
    holdsRejectedCopies;
  const lineChain = ({ ancestors, node }: TextBlock): readonly Node[] => [
    node,
    ...[...ancestors].reverse(),
    ...site,
  ];

  const leftOf = (cut: string): LeftFragment | undefined => {
    const { end, endNode } = cutSides.get(cut) ?? {};

    return end !== undefined && endNode
      ? { block: getDefined(blocks[end]), node: endNode, root }
      : cutIndex?.leftOf?.(cut);
  };

  const inBlockCutsOnly = (node: Node) => {
    const cuts = cutsOf(node);

    return (
      cuts.length > 0 &&
      cuts.every(({ change, cut }) => {
        const sides = cutSides.get(cut);

        if (change !== cuts[0]?.change || !sides) return false;
        if (sides.start !== undefined && sides.end !== undefined) {
          return sides.start === sides.end;
        }

        return sides.start === undefined
          ? !!cutIndex?.hasRight && !cutIndex.hasRight(cut)
          : !!cutIndex?.leftOf && !cutIndex.leftOf(cut);
      })
    );
  };
  const standsWhenCutDecides = ({ block, node }: LeftFragment) =>
    survives(node) || (ownMarkRemoves(node) && survives(block.node));
  const predecessorsOf = (
    { node }: LeftFragment,
    seen = new Set<Node>()
  ): LeftFragment[] => {
    if (seen.has(node)) return [];
    seen.add(node);

    return cutsOf(node).flatMap((tag) => {
      if (tag.side !== 'start' || resultOf(tag) === 'accept') return [];
      const before = leftOf(tag.cut);

      return before ? [before, ...predecessorsOf(before, seen)] : [];
    });
  };
  const leftStands = (left: LeftFragment) =>
    standsWhenCutDecides(left) ||
    predecessorsOf(left).some(standsWhenCutDecides);

  const finalBlockOf = (block: Node) => standingOf(finalOf(block));
  const meets = ({ end, start }: CutSides, left: LeftFragment) =>
    end !== undefined &&
    start !== undefined &&
    (end === start ||
      finalBlockOf(getDefined(blocks[start]).node) ===
        finalBlockOf(left.block.node));

  const copiesToStrip = (node: Node): ReadonlySet<string> | null => {
    if (!cutIndex || !holdsRejectedSplitCopies(node)) return null;
    const own = new Set(cutsOf(node).map(({ cut }) => cut));
    const lineage = new Set<string>();
    const walk = (fragment: Node) => {
      for (const { cut, side } of cutsOf(fragment)) {
        if (side !== 'start' || lineage.has(cut)) continue;
        lineage.add(cut);
        const left = leftOf(cut);

        if (left) walk(left.node);
      }
    };

    walk(node);
    const keys = new Set<string>();

    for (const mark of dependencies.marks(node)) {
      if (mark.kind !== 'format') continue;

      for (const copied of cutIndex.copiedFrom(copyKeyOf(mark))) {
        if (
          own.has(copied.cut.cut) ||
          !lineage.has(copied.cut.cut) ||
          resultOf(copied.cut) !== 'reject'
        ) {
          continue;
        }
        const left = leftOf(copied.cut.cut);

        if (
          left &&
          (left.root !== copied.right.root ||
            finalBlockOf(left.block.node) !==
              finalBlockOf(copied.right.block)) &&
          leftStands(left)
        ) {
          for (const key of copied.copied) keys.add(key);
        }
      }
    }

    return keys.size > 0 ? keys : null;
  };

  for (const sides of cutSides.values()) {
    const { end, start, startNode, tag } = sides;

    if (decisionOf(tag) !== 'reject') continue;
    const left = leftOf(tag.cut);

    if (!left || start === undefined || !startNode || meets(sides, left)) {
      continue;
    }
    const leftChain =
      end === undefined
        ? [left.block.node, ...[...left.block.ancestors].reverse()]
        : lineChain(left.block);
    const right = lineChain(getDefined(blocks[start]));
    const before = predecessorsOf(left);
    const place = { ...placeUnder(leftChain), root: left.root };

    cutVerdict(
      tag.cut,
      left.node,
      {
        change: tag.change,
        forced: null,
        left: halfOf(left.node, pending(left.node), place),
        place,
        right: halfOf(startNode, pending(startNode), placeUnder(right)),
      },
      {
        between: [
          ...(end === undefined
            ? []
            : blocks.slice(end + 1, start).map(({ node }) => node)),
          ...before.map(({ node }) => node),
        ],
        place: [
          ...leftChain,
          ...right,
          ...before.flatMap(({ block }) => [
            block.node,
            ...[...block.ancestors].reverse(),
          ]),
        ],
        unmet: leftStands(left) ? 'apart' : 'gone',
      }
    );
  }

  for (const { endNode, tag } of cutSides.values()) {
    if (!endNode || decisionOf(tag) !== 'keep') continue;
    const starts = cutsOf(endNode).filter(({ side }) => side === 'start');

    if (starts.every((start) => decisionOf(start) === 'keep')) {
      if (!survives(endNode)) {
        waitOnOwn(starts, ({ change }) => change === tag.change);
      }
    } else if (survives(endNode)) {
      wait(pending(endNode).filter(({ kind }) => kind === 'delete'));
    }
  }

  if (probe?.settled) return null;

  // A node resolved under a parent other than its stored one is content a
  // decision moved, judged at its new place. Only a merge, a rejected cut's
  // join or a landing moves content, so a run with none never indexes parents.
  const movesContent =
    mergedBlocks.size > 0 ||
    joinsCuts ||
    placedAfter.size > 0 ||
    standsFor.size > 0;
  let storedParents: WeakMap<Node, Node | null> | null = null;
  const storedParentOf = (node: Node) => {
    if (!storedParents) {
      const parents = new WeakMap<Node, Node | null>();
      const index = (nodes: readonly Node[], parent: Node | null) => {
        for (const child of nodes) {
          parents.set(child, parent);
          if (child.children) index(child.children, child);
        }
      };

      index(children, null);
      storedParents = parents;
    }

    return storedParents.get(node);
  };
  const movedFrom = (owner: Node | null, original: Node) =>
    movesContent && storedParentOf(original) !== owner;

  const moves: Array<Readonly<{ after: Node; node: Node }>> = [];
  const shown = new WeakSet<Node>();
  const unwrapped = new WeakSet<Node>();
  const hidden = new Set<Node>();
  const takenWhole = new Set<unknown>();
  const pieceSubtrees = new WeakMap<Node, WeakSet<Node>>();
  const inPiece = (piece: Node, node: Node) => {
    let nodes = pieceSubtrees.get(piece);

    if (!nodes) {
      nodes = subtreesOf([piece]);
      pieceSubtrees.set(piece, nodes);
    }

    return nodes.has(node);
  };

  // Phase two: rebuild the document with decided content removed.
  const resolveList = (
    input: readonly Node[],
    /** The stored element whose children `input` stands for; null at the top. */
    owner: Node | null,
    parentType: string | null,
    ancestors: readonly string[],
    path: readonly number[],
    landing = false,
    landingBlock: Node | null = null,
    placeChangedAbove = false,
    above: readonly Node[] = []
  ): Readonly<{ changed: boolean; dirty: number[]; list: Node[] }> => {
    const out: Node[] = [];
    const dirty: number[] = [];
    const place = { outerTypes: ancestors, parentType, root };
    const { joined, nodes } = joinsCuts
      ? joinRejectedCuts(input, {
          dependencies,
          join: ({ between, cut, left, original, right }) => {
            const halves = {
              change: cut.change,
              forced: null,
              left: halfOf(left, pending(left), place),
              place,
              right: halfOf(right, pending(right), place),
            };

            return cutVerdict(cut.cut, original, halves, {
              between,
              place: above,
            }) === 'together'
              ? leftSupplies(schema?.ownership ?? null, halves)
              : null;
          },
          apartFromRemoved: ({ cut, left, original, right }) => {
            const splitsOn = (node: Node) =>
              new Set(
                pending(node).flatMap((mark) =>
                  mark.kind === 'format' && mark.split !== undefined
                    ? [mark.split]
                    : mark.kind === 'split' &&
                        mark.cut !== undefined &&
                        mark.side === 'start' &&
                        mark.kept !== undefined
                      ? [mark.change]
                      : []
                )
              );
            const rightSplits = splitsOn(right);
            const seen = new Set<string>();
            const pendingRemovals = new Set<string>();
            let piecesStand = false;
            const walk = (fragment: Node) => {
              const fragmentSplits = splitsOn(fragment);

              for (const split of cutsOf(fragment)) {
                if (
                  split.side !== 'start' ||
                  split.change === cut.change ||
                  seen.has(split.cut) ||
                  !fragmentSplits.has(split.change) ||
                  rightSplits.has(split.change)
                ) {
                  continue;
                }
                seen.add(split.cut);
                const piece = leftOf(split.cut);

                if (!piece) continue;
                if (!survives(piece.node)) {
                  walk(piece.node);
                  continue;
                }
                piecesStand = true;
                for (const mark of [
                  ...pending(piece.node),
                  ...pending(piece.block.node),
                ]) {
                  if (mark.kind === 'delete' && decisionOf(mark) === 'keep') {
                    pendingRemovals.add(mark.change);
                  }
                }
              }
            };

            walk(leftOf(cut.cut)?.node ?? left);
            const settles: Settled =
              pendingRemovals.size > 0
                ? { waits: [...pendingRemovals] }
                : { verdict: piecesStand ? 'apart' : 'gone' };

            if (probe?.key === cut.cut) {
              probe.settled = settleProbe(
                probe.left === original ? settles : { verdict: 'apart' }
              );
            }
            for (const change of pendingRemovals) waits.add(change);

            return piecesStand;
          },
          copiesToStrip,
          rejected: (cut) => resultOf(cut) === 'reject',
          removedByItself: ownMarkRemoves,
          standsApart: (cut) => {
            const sides = cutSides.get(cut.cut);
            const left = leftOf(cut.cut);

            if (!left) return false;

            return sides && meets(sides, left)
              ? predecessorsOf(left).some(({ node }) => survives(node))
              : leftStands(left);
          },
          survives,
        })
      : { joined: new Map<Node, Node>(), nodes: input };
    let restructured = joined.size > 0;
    let changed = false;
    const landHere = (pieces: readonly Node[]) => {
      const landed = resolveList(
        pieces,
        owner,
        parentType,
        ancestors,
        path,
        true,
        null,
        placeChangedAbove,
        above
      );

      for (const at of landed.dirty) dirty.push(out.length + at);
      out.push(...landed.list);
    };
    const land = (anchor: Node) => {
      const pieces = placedAfter.get(anchor);

      if (!pieces) return;

      let after = getDefined(movedWith(anchor).at(-1));

      // Each piece records the blocks merged into it as it resolves.
      for (const node of pieces) {
        moves.push({ after, node });
        after = node;
      }
      landHere(pieces);
      restructured = true;
    };

    for (const [index, node] of nodes.entries()) {
      if (probe?.settled) break;
      const shell = (mergedBlocks.get(node) ?? []).reduce((left, block) => {
        const judged = rejoined.get(block);

        if (!judged) return left;

        // A second rejoined block meets the shell the first one made.
        const supplier =
          judged.node === left ? judged : halfOf(left, pending(left), place);

        return joinedShell(left, block, null, dependencies, (key) =>
          supplies(supplier, key)
        );
      }, node);
      const marks = pending(shell);
      const stored = readMembers(shell);
      const original = joined.get(node) ?? node;
      const landedIn = landing ? node : landingBlock;

      if ((placed.has(node) || standsIn.has(node)) && !landing) {
        restructured = true;
        continue;
      }
      if (emptiedTargets.has(node)) {
        const line = standsFor.get(node);

        hidden.add(original);
        if (line) {
          handover.pass(node, line);
          moves.push({ after: node, node: line });
          landHere([line]);
        }
        restructured = true;
        continue;
      }
      if (mergedInto.has(node)) {
        restructured = true;
        continue;
      }
      // An Editing unwrap of a line removes a wrapper that stands for the
      // content pending inside it, as a removal does.
      const unwrapsLine =
        isTextBlock(node) &&
        marks.some(
          (mark) =>
            mark.kind === 'unwrap' &&
            isEditingChange(mark.change) &&
            resultOf(mark) === 'accept'
        );
      const whole = takesWhole(node);
      const inner =
        !isText(node) && !whole && (ownMarkRemoves(node) || unwrapsLine)
          ? [
              ...(withdraws && gridPart(node) ? pending(node) : []),
              ...(node.children ?? []).flatMap(
                withdraws && gridPart(node) ? subtreeMarks : contentMarksIn
              ),
              ...(withdraws && gridPart(node)
                ? pendingMarksInOwnedRoots(node)
                : []),
            ]
          : [];

      wait(inner);
      if (ownMarkRemoves(node) && !survives(node)) {
        // Its pending cuts would have nothing to join, so they decide with it.
        if (whole) takenWhole.add(original);
        else if (inBlockCutsOnly(node)) {
          waitOnOwn(cutsOf(node), onAnotherAuthorsCard);
        } else wait(cutsOf(node));
        // Corrections derive values from elements, not from text runs.
        if (isText(node)) changed = true;
        else {
          restructured = true;
          hidden.add(original);
        }
        continue;
      }

      const taken = handover.takenBy(node);
      const own = propsOf(shell);
      const props = taken ? handover.apply(own, taken) : own;
      const formats = decideFormats(
        props,
        taken
          ? marks.filter(
              (mark) => mark.kind !== 'format' || !handover.keys.has(mark.key)
            )
          : marks,
        reading,
        isText(node)
          ? (candidate, key) =>
              schema?.canonicalizeTextProperties?.(
                candidate,
                parentType ? [parentType, ...ancestors] : [],
                root,
                key
              ) ?? candidate
          : undefined
      );

      for (const change of formats?.waits ?? []) waits.add(change);
      const landFormats = () => {
        for (const tag of formats?.landed ?? []) {
          if (!facts.landed(tag.id)) landings.set(tag.id, landedOf(tag));
        }
      };
      // The proposed view shows the values an element's command gave it;
      // admission's settle stage stores them once nothing they wait on is
      // pending.
      const shownAs =
        !stores && outcome === 'accept' && !isText(node)
          ? shownOf(shell)
          : null;
      const decidedProps = shownAs
        ? { ...(formats?.props ?? props), ...shownAs }
        : (formats?.props ?? props);
      const placeChanged =
        placeChangedAbove ||
        movedFrom(owner, original) ||
        typeOf(decidedProps) !== typeOf(props);
      const placedProps =
        schema && (placeChanged || formats?.changed || shownAs)
          ? heldProps(schema.ownership, decidedProps, {
              outerTypes: ancestors,
              parentType,
              root,
              text: isText(node),
            })
          : decidedProps;

      if (!isText(node)) poolOf(original, shell);

      const kept = withBuiltSpares(
        keptMembers(
          shell,
          marks,
          (mark) => {
            const result = resultOf(mark);

            return mark.kind === 'format'
              ? (formats?.kept.has(mark) ?? false)
              : (result === 'keep' && !mergesBeyondMark(node, mark)) ||
                  (mark.kind === 'join' &&
                    result === 'accept' &&
                    retainedJoins.has(node)) ||
                  (retainedFollowers.get(node)?.has(followerKeyOf(mark)) ??
                    false);
          },
          stores &&
            sparesIn(shell).length > 0 &&
            stillBuilds(
              shell,
              [
                ...(node.children ?? []),
                ...(mergedBlocks.get(node) ?? []).flatMap(
                  (block) => block.children ?? []
                ),
              ],
              sparesIn(shell).map(({ slot }) => slot),
              undefined,
              typeOf(placedProps)
            )
        ),
        landedSpares.get(original) ?? landedSpares.get(node)
      );
      const dropsValue = placedProps !== decidedProps;

      if (dropsValue) waitOnPlaceChanges([node, ...above]);
      // A block whose removal is decided stands only for the pending content
      // inside it, so it takes that content's deletions and goes with it.
      const outlived = [
        ...new Map(
          inner
            .filter(
              (mark) =>
                mark.kind === 'delete' &&
                decisionOf(mark) === 'keep' &&
                !kept.includes(mark)
            )
            .map((mark) => [incarnationOf(mark), mark])
        ).values(),
      ];
      const carried = joinedCarriedTo(node);
      const ownKept =
        lastMerged(node) === node
          ? kept
          : kept.filter((member) => !isSplitEnd(member));
      const formatted = {
        kept:
          outlived.length > 0 || carried.length > 0 || ownKept !== kept
            ? [...ownKept, ...outlived, ...carried]
            : kept,
        props: placedProps,
      };
      // Completion reads which children are inserted, never their spares, so
      // a change to spares alone leaves the completion of the level alone.
      const members = formatted.kept.filter(notSpare);
      const storedMembers = stored.filter(notSpare);
      const selfChanged =
        props !== own ||
        (formats?.changed ?? false) ||
        dropsValue ||
        members.length !== storedMembers.length ||
        members.some((member, at) => member !== storedMembers[at]);

      if (selfChanged) changed = true;
      shown.add(node);
      shown.add(original);
      if (isText(node)) {
        landFormats();
        out.push(
          track(
            withMarks({ ...formatted.props, text: node.text }, formatted.kept),
            original
          )
        );
        continue;
      }
      // A rejected type change restores the type the children are judged by.
      const type = typeOf(formatted.props);
      const merged = mergedBlocks.get(node) ?? [];

      // A landing block takes the blocks merged into its lines from outside
      // it, and a joined line takes its own ahead of the blocks that follow
      // it, so a block stored between them, such as a quote a follower was
      // wrapped in, shows after those blocks.
      if (landedIn || placedAfter.has(node)) {
        let after = node;

        for (const block of merged) {
          if (!landedIn || !inPiece(landedIn, block)) {
            moves.push({ after, node: block });
          }
          after = block;
        }
      }

      const lifts =
        structureOf(node).unwrap && !(unwrapsLine && outlived.length > 0);
      const {
        changed: childrenChanged,
        dirty: childDirty,
        list: resolved,
      } = resolveList(
        [
          ...(node.children ?? []),
          ...merged.flatMap((block) => block.children ?? []),
        ],
        original,
        lifts ? parentType : type,
        lifts || !parentType ? ancestors : [parentType, ...ancestors],
        [...path, index],
        false,
        landedIn,
        placeChanged || lifts,
        lifts ? above : [node, ...above]
      );
      const element = withMarks(
        { ...formatted.props, children: resolved },
        formatted.kept
      );

      if (lifts) {
        restructured = true;
        unwrapped.add(node);
        if (
          resolved.some(isText) &&
          contentOf(parentType)?.allowsText === false
        ) {
          unplaceable = true;
        }
        waitOnOwn(
          pending({ [AUTHORED_MARKS_KEY]: formatted.kept }),
          onAnotherAuthorsCard
        );
        // Unwrapping moves the join boundary of the block's first child and
        // of the block after it.
        waitOnOwn(
          [resolved[0], nodes[index + 1]].flatMap((item) =>
            pending(item).filter(
              (mark) => mark.kind === 'join' || mark.kind === 'split'
            )
          ),
          onAnotherCard
        );
        landFormats();
        for (const at of childDirty) dirty.push(out.length + at);
        out.push(...resolved);
        land(node);
        continue;
      }

      const emptied = resolved.length === 0 && (node.children ?? []).length > 0;

      if (
        emptied &&
        leftWithNoGridPart(gridHolder, node, node.children ?? [], (child) =>
          takenWhole.has(child)
        )
      ) {
        shown.delete(node);
        shown.delete(original);
        takenWhole.add(original);
        hidden.add(original);
        restructured = true;
        continue;
      }
      landFormats();
      if (emptied) {
        waitOnType(pending({ [AUTHORED_MARKS_KEY]: formatted.kept }));
        restructured = true;
      }
      out.push(track(element, original));
      if (
        childrenChanged ||
        selfChanged ||
        merged.length > 0 ||
        original !== node
      ) {
        touched.add(element);
      }
      if (touched.has(element) || childDirty.length > 0) {
        dirty.push(out.length - 1);
        dirtyChildren.set(element, childDirty);
      }
      land(node);
    }

    if (restructured) {
      diagnostics.push({
        code: 'authored-uncorrected',
        message: `A decision restructured the children of ${
          parentType ?? 'an element'
        }, and corrections that depend on them did not run.`,
        path,
        severity: 'warning',
        type: parentType,
      });
    }

    return { changed: changed || restructured, dirty, list: out };
  };

  // Whether a claim still pending after this decision could change what
  // completing `container` builds, as the write rule that stored its spares
  // reads it, so the container keeps them.
  const stillBuilds = (
    container: Node | null,
    inside: readonly Node[],
    slots: readonly ConstructionSlot[],
    resolvedLevel?: readonly Node[],
    containerType: string | null = container ? typeOf(container) : null
  ) => {
    const keeps = (mark: AuthoredMark) => decisionOf(mark) === 'keep';
    const joins = new Set<AuthoredMark>();
    const standing = (level: readonly Node[]): readonly Node[] =>
      level.flatMap((child) =>
        ownMarkRemoves(child) && !survives(child)
          ? []
          : structureOf(child).unwrap
            ? standing(child.children ?? [])
            : [child]
      );

    const surviving = standing(inside);
    const content = contentOf(containerType);
    const claims = buildClaimsOf(
      container,
      surviving,
      pending,
      keeps,
      (link, child) => {
        const join = links.sourceOf(
          [link],
          getDefined(followerOrders.get(child))
        )?.mark;

        if (!join || !keeps(join)) return null;
        joins.add(join);

        return join;
      },
      { min: content?.min, slots },
      undefined,
      (mark) => decidedMarkRemoves(mark, decisionOf(mark))
    );

    if (
      claims.length === 0 &&
      container &&
      content &&
      (surviving.length < content.min || content.prefix > 0) &&
      pending(container).some(
        (mark) =>
          (mark.kind === 'delete' || mark.kind === 'insert') && keeps(mark)
      )
    ) {
      return true;
    }

    if (!resolvedLevel || claims.length === 0) return claims.length > 0;

    const standingChanges = new Set<string>();
    const collect = (level: readonly Node[]) => {
      for (const node of level) {
        const marks = readAuthoredMarks(node);

        for (const mark of marks) standingChanges.add(mark.change);
        if (marks.some((mark) => mark.kind === 'unwrap')) {
          collect(node.children ?? []);
        }
      }
    };

    collect(resolvedLevel);

    return claims.some(
      (mark) => joins.has(mark) || standingChanges.has(mark.change)
    );
  };
  // The slots each element's completion built from its spares, and the root's.
  const builtIn = new WeakMap<Node, ReadonlySet<string>>();
  const rootBuilt = new Set<string>();
  // A decision that builds waits on every pending change whose outcome
  // changes what it builds. A built element's properties can read any
  // ancestor, so it waits on each ancestor's pending restructuring.
  const waitOnBuild = (level: readonly Node[], at: readonly Node[]) => {
    const [parent, ...ancestors] = at;

    waitOnType(pending(parent));
    for (const node of [...level, ...ancestors]) {
      waitOnOwn(pending(node).filter(isStructureChange), onAnotherAuthorsCard);
    }
  };
  // A decision that leaves more children than the container's maximum waits on
  // any pending change whose outcome can remove a child, merge adjacent text
  // runs, or change the container's own bound.
  const waitOnMax = (level: readonly Node[], at: readonly Node[]) => {
    for (const [index, node] of at.entries()) {
      wait(
        pending(node).filter(
          (mark) =>
            mark.kind === 'delete' ||
            mark.kind === 'insert' ||
            (index === 0 && isPlaceChange(mark))
        )
      );
    }

    for (const [index, node] of level.entries()) {
      const previous = level[index - 1];
      const next = level[index + 1];
      const adjacentText =
        isText(node) &&
        ((previous !== undefined && isText(previous)) ||
          (next !== undefined && isText(next)));

      for (const mark of pending(node)) {
        if (adjacentText || changesBuild(mark, 'child')) {
          wait([mark]);
        }

        const follows = followsOf(mark);

        if (follows !== undefined) {
          const original = (origins.get(node) ?? node) as Node;
          const order = followerOrders.get(original);

          if (order !== undefined) {
            const join = links.sourceOf([follows], order)?.mark;

            if (join) wait([join]);
          }
        }
      }
    }
  };
  const waitOnPrefix = (
    level: readonly Node[],
    completed: Completion<Node>,
    start: readonly Node[],
    completeHere: (nodes: readonly Node[]) => Completion<Node>,
    slots: number
  ) => {
    wait(
      slotDecidingInsertions(
        level,
        completed,
        completeHere,
        slots,
        (node) => start.includes((origins.get(node) ?? node) as Node),
        isInserted
      ).flatMap((node) =>
        pending(node).filter((mark) => mark.kind === 'insert')
      )
    );
  };
  // An element built inside a pending insertion or deletion is part of it, as
  // the recorder's fills are, so the decision that removes the content around
  // it removes it too.
  const underPendingContent = (
    completion: Completion<Node>,
    at: readonly Node[]
  ): Completion<Node> => {
    const marks = at.flatMap((node, index) => {
      const kept = pending(node).filter((mark) => decisionOf(mark) === 'keep');

      return [
        ...kept.filter(
          (mark) => mark.kind === 'insert' || mark.kind === 'delete'
        ),
        ...(index === 0 ? dissolveClaimsOf(kept) : []),
      ];
    });

    if (marks.length === 0 || completion.built.length === 0) return completion;

    const marked = new Map(
      completion.built.map(({ node }) => [
        node,
        dependencies.throughout(node as JsonNode, marks) as Node,
      ])
    );

    return {
      built: completion.built.map((item) => ({
        ...item,
        node: getDefined(marked.get(item.node)),
      })),
      children: completion.children.map((node) => marked.get(node) ?? node),
    };
  };
  // Completion builds each element whole, so every element inside one is
  // unstored too, and stays so when a later completion flattens its parent.
  const addUnstored = (node: Node) => {
    unstored.add(node);
    for (const child of node.children ?? []) {
      if (child.children) addUnstored(child);
    }
  };
  // A canonical copy of an unstored element, such as one given a property
  // its new placement defaults, takes its place in the set.
  const carryUnstored = ({ children: copies, sources }: Completion<Node>) => {
    if (!sources || unstored.size === 0) return;

    const carry = (source: Node, copy: Node) => {
      if (source === copy) return;
      if (unstored.delete(source)) unstored.add(copy);

      const from = (source.children ?? []).filter((node) => node.children);
      const to = (copy.children ?? []).filter((node) => node.children);

      if (from.length !== to.length) return;
      from.forEach((node, index) => carry(node, getDefined(to[index])));
    };

    copies.forEach((copy, index) => {
      const source = sources[index];

      if (source) carry(source, copy);
    });
  };
  const dropFlattened = (before: readonly Node[], after: readonly Node[]) => {
    if (unstored.size === 0) return;

    const kept = unstoredIn(unstored, after);

    for (const node of unstoredIn(unstored, before)) {
      if (!kept.has(node)) unstored.delete(node);
    }
  };
  // Each element at its final placement, children first. Only the given
  // children are a part of their list; each element below them holds all of
  // its own children.
  const completeLevel = (
    level: readonly Node[],
    at: readonly Node[],
    startLevel: readonly Node[],
    changed: boolean,
    dirty: readonly number[],
    listPart?: ListPart
  ): readonly Node[] => {
    let copy: Node[] | null = null;
    const withBuilt = (node: Node, completed: readonly Node[]) => {
      const keys = stores ? builtIn.get(node) : undefined;
      const rebuilt = { ...node, children: completed };

      return keys
        ? (withMembers(
            rebuilt,
            withBuiltSpares(readMembers(node), keys)
          ) as Node)
        : rebuilt;
    };

    for (const index of dirty) {
      const node = getDefined(level[index]);
      const original = origins.get(node) as Node | undefined;
      const completed = completeLevel(
        node.children ?? [],
        [node, ...at],
        original?.children ?? [],
        touched.has(node),
        dirtyChildren.get(node) ?? []
      );

      if (completed === node.children) continue;
      copy ??= [...level];
      copy[index] = track(withBuilt(node, completed), original);
    }

    const nodes = copy ?? level;

    if (!changed) return nodes;

    const start = startOccupants(startLevel, isInserted);
    const pool = poolOf(
      at[0] ? ((origins.get(at[0]) ?? at[0]) as Node) : undefined
    );
    // Only the completion this decision shows builds; a speculative one, such
    // as `waitOnPrefix`'s, leaves its spares for it and takes from the pool
    // as it stood before that completion's takes.
    const untaken: typeof pool = {
      spares: pool.spares,
      used: new Set(pool.used),
    };
    const content = contentOf(at[0] ? typeOf(at[0]) : null);
    const slots = content?.prefix ?? 0;
    const present = new Set(nodes.map((node) => origins.get(node) ?? node));
    const marksDecided = (
      node: Node,
      kind: string,
      decision: 'accept' | 'reject'
    ) =>
      pending(node).filter(
        (mark) => mark.kind === kind && decisionOf(mark) === decision
      );
    // A rejected split never happened, so its block contracts before any
    // removal.
    const contractedWith = (
      undone: ReadonlySet<Node>,
      removing: ReadonlyMap<Node, OrderStamp> = new Map()
    ) =>
      contractedStart(
        start,
        slots,
        (node) => {
          if (
            undone.has(node) ||
            marksDecided(node, 'split', 'reject').length > 0
          ) {
            return BEFORE_ALL;
          }
          if (!mergedInto.has(node)) return null;

          const joins = marksDecided(node, 'join', 'accept');

          return joins.length === 0 ? null : earliestOrderStamp(joins, facts);
        },
        (node) => {
          const marks = marksDecided(node, 'delete', 'accept');

          return (
            removing.get(node) ??
            (present.has(node) || marks.length === 0
              ? null
              : earliestOrderStamp(marks, facts))
          );
        }
      );
    // Read only when a candidate moves up from a later start slot.
    let contracted: ReadonlySet<Node> | undefined;
    const completeHere = (
      items: readonly Node[],
      commit = false,
      among = () => (contracted ??= contractedWith(new Set()))
    ) =>
      complete(
        items,
        at,
        startLevel,
        (slot, candidate) =>
          slotFate(
            start,
            slot,
            origins.get(candidate) ?? candidate,
            isInserted,
            (node) => among().has(node as Node)
          ),
        listPart,
        commit ? pool : untaken,
        commit
      );
    const completed = completeHere(nodes, true);

    carryUnstored(completed);
    dropFlattened(nodes, completed.sources ?? completed.children);
    if (completed.taken.length > 0) {
      const keys = new Set(completed.taken);

      if (at[0]) builtIn.set(at[0], keys);
      else for (const key of keys) rootBuilt.add(key);
    }

    const completion = underPendingContent(completed, at);

    if (completion.built.length > 0) {
      for (const item of completion.built) addUnstored(item.node);
      waitOnBuild(nodes, at);
    }
    if (slots > 0) {
      waitOnPrefix(nodes, completion, start, completeHere, slots);
      // A rejected split merges its block back, so a slot that an earlier
      // removal empties goes to the block after it instead. The decision
      // waits on a pending split in the prefix when the two orders build
      // differently.
      const isSplit = (node: Node) =>
        pending(node).some(
          (mark) => mark.kind === 'split' && decisionOf(mark) === 'keep'
        );

      wait(
        slotDecidingInsertions(
          nodes,
          completion,
          (items) =>
            completeHere(items, false, () =>
              contractedWith(
                new Set(
                  nodes
                    .filter((node) => !items.includes(node))
                    .map((node) => (origins.get(node) ?? node) as Node)
                )
              )
            ),
          slots,
          (node) => start.includes((origins.get(node) ?? node) as Node),
          isSplit
        ).flatMap((node) =>
          pending(node).filter((mark) => mark.kind === 'split')
        )
      );

      // A pending deletion of a block that holds a prefix slot, decided later,
      // keeps that slot for a fresh element even when Editing removed the
      // block from past the prefix before a join moved it in, so the decision
      // waits on the deletion when the two orders build differently.
      const deletions = (node: Node) =>
        pending(node).filter(
          (mark) => mark.kind === 'delete' && decisionOf(mark) === 'keep'
        );
      const struck = nodes
        .slice(0, slots)
        .filter((node) => deletions(node).length > 0);

      if (struck.length > 0) {
        const rest = nodes.filter((node) => !struck.includes(node));
        const removing = new Map(
          struck.map((node) => [
            (origins.get(node) ?? node) as Node,
            earliestOrderStamp(deletions(node), facts),
          ])
        );

        if (
          prefixHead(completeHere(rest), slots) !==
          prefixHead(
            completeHere(rest, false, () =>
              contractedWith(new Set(), removing)
            ),
            slots
          )
        ) {
          wait(struck.flatMap(deletions));
        }
      }
    }

    const merged = mergeTextsWithEqualProps(completion.children);

    if (!listPart && content?.max != null && merged.length > content.max) {
      waitOnMax(merged, at);
    }

    return merged;
  };

  const top = resolveList(
    children,
    null,
    site[0] ? typeOf(site[0]) : null,
    site.slice(1).flatMap((node) => typeOf(node) ?? []),
    [],
    false,
    null,
    false,
    site
  );

  if (probe) {
    probe.settled ??= settleProbe({
      verdict: survives(probe.left) ? 'apart' : 'gone',
    });

    return null;
  }
  // A line merged into a joined line shows only the content it keeps there.
  const placements = placementsOf(
    children,
    moves as readonly AuthoredPlacement[],
    (node) =>
      (shown.has(node) && !unwrapped.has(node)) ||
      (mergedInto.has(node) &&
        (node.children ?? []).some((child) => shown.has(child)))
  );
  const resolvedChildren = completeLevel(
    top.list,
    site,
    children,
    top.changed || top.list.length < (part?.min ?? 0),
    top.dirty,
    part
  );
  // Indexed from the final tree, so a node a later merge replaced is not
  // reported.
  let resolvedNodes: Map<object, Node> | null = null;
  const indexResolved = (index: Map<object, Node>, nodes: readonly Node[]) => {
    for (const node of nodes) {
      const original = origins.get(node);

      if (original && !index.has(original)) index.set(original, node);
      indexResolved(index, node.children ?? []);
    }

    return index;
  };
  const resolvedOf = (original: unknown) => {
    if (typeof original !== 'object' || original === null) return null;

    resolvedNodes ??= indexResolved(new Map(), resolvedChildren);

    return resolvedNodes.get(original) ?? null;
  };

  for (const node of removed ?? []) hidden.add(node);

  const spares = new Map<string, string | null>();

  if (stores && rootSpares.length > 0) {
    putRootSpares(
      rootSpares,
      stillBuilds(
        null,
        given,
        rootSpares.map(({ slot }) => slot),
        resolvedChildren
      ),
      rootBuilt,
      spares
    );
  }

  return {
    blockers: [...waits],
    children: resolvedChildren as readonly JsonNode[],
    decided: [...decided],
    diagnostics,
    hidden:
      hidden.size > 0
        ? hiddenBlocksOf(given, hidden, {
            lines: [
              ...[...mergedBlocks].map(([into, merged]) => ({
                first: into,
                head: standingOf(into),
                last: merged,
              })),
              ...[...standsFor].map(([target, line]) => ({
                first: target,
                head: standingOf(line),
                last: movedWith(target).slice(1),
              })),
            ],
            resolved: resolvedChildren,
            resolvedOf,
            shows: (node) => shown.has(node) && !unwrapped.has(node),
          })
        : [],
    landed: [...landings.values()],
    placements,
    resolvedOf: (original) => resolvedOf(original) as JsonNode | null,
    spares,
    takenWhole,
    unplaceable,
    unstored: shownAll(unstored, resolvedChildren),
  };
};

type Line = Readonly<{ first: Node; head: Node; last: readonly Node[] }>;

/**
 * Which shown block each block a decision hides whole collapses into. A
 * block stored between the pieces of a joined line collapses into that line,
 * unless a shown element holds the block and not the line's first piece, as
 * an emptied quote the line's pieces pass over does. Any other block
 * collapses into its nearest shown ancestor.
 */
const hiddenBlocksOf = (
  given: readonly JsonNode[],
  hidden: ReadonlySet<Node>,
  {
    lines,
    resolved,
    resolvedOf,
    shows,
  }: Readonly<{
    lines: readonly Line[];
    resolved: readonly Node[];
    resolvedOf: (original: unknown) => Node | null;
    shows: (node: Node) => boolean;
  }>
): AuthoredHiddenBlock[] => {
  type Spot = { at: number; end: number; parent: Node | null; path: number[] };
  const places = new Map<Node, Spot>();
  let count = 0;
  const walk = (
    nodes: readonly Node[],
    parent: Node | null,
    path: readonly number[]
  ) => {
    for (const [index, node] of nodes.entries()) {
      if (isText(node)) continue;

      const place = { at: count, end: 0, parent, path: [...path, index] };

      count += 1;
      places.set(node, place);
      walk(node.children ?? [], node, place.path);
      place.end = count - 1;
    }
  };

  walk(given, null, []);

  const spans = lines.flatMap(({ first, head, last }) => {
    const start = places.get(first);

    return start
      ? [
          {
            first,
            head,
            start: start.at,
            to: Math.max(...last.map((node) => places.get(node)?.at ?? -1)),
          },
        ]
      : [];
  });
  let outputPaths: Map<Node, readonly number[]> | null = null;
  const outputPathOf = (node: Node) => {
    if (!outputPaths) {
      const paths = new Map<Node, readonly number[]>();
      const index = (nodes: readonly Node[], path: readonly number[]) => {
        for (const [at, child] of nodes.entries()) {
          if (isText(child)) continue;
          paths.set(child, [...path, at]);
          index(child.children ?? [], [...path, at]);
        }
      };

      index(resolved, []);
      outputPaths = paths;
    }

    const output = resolvedOf(node);

    return (output && outputPaths.get(output)) ?? null;
  };

  return [...hidden].flatMap((node) => {
    const place = places.get(node);

    if (!place) return [];

    let container = place.parent;

    while (container && !shows(container)) {
      container = places.get(container)?.parent ?? null;
    }

    const box = container ? places.get(container) : undefined;
    let owner = container;
    let from = -1;

    for (const line of spans) {
      if (
        (line.first === node ||
          (line.start < place.at && place.at < line.to)) &&
        line.start > from &&
        (!box || (box.at < line.start && line.start <= box.end))
      ) {
        owner = line.head;
        from = line.start;
      }
    }

    return [{ at: place.path, owner: owner && outputPathOf(owner) }];
  });
};

const CONTENT_AND_ENCLOSURE_KINDS: ReadonlySet<AuthoredMark['kind']> = new Set([
  'delete',
  'insert',
  'unwrap',
  'wrap',
]);

const shapesMergedLine = (mark: AuthoredMark) => mark.kind !== 'format';

/**
 * Each key's format tags decided by `decideKey`, or null for a node with no
 * format tag. A key that waits keeps its value and tags; its waits block the
 * whole decision.
 */
const decideFormats = (
  props: JsonRecord,
  marks: readonly AuthoredMark[],
  reading: KeyReading,
  canonicalize?: (props: JsonRecord, key: string) => Readonly<JsonRecord>
) => {
  if (!marks.some((mark) => mark.kind === 'format')) return null;

  const readsCopies = new Set<string>();
  const kept = new Set<AuthoredMark>();
  const landed: FormatTag[] = [];
  const waits: string[] = [];
  const keys = new Set(
    marks.flatMap((mark) => (mark.kind === 'format' ? [mark.key] : []))
  );
  const next: JsonRecord = { ...props };
  let changed = false;

  for (const key of keys) {
    const tags = marks.filter(
      (mark): mark is FormatTag => mark.kind === 'format' && mark.key === key
    );
    const decision = decideKey(tags, reading, props[key] as LayerValue);

    if (decision.readsCopies) readsCopies.add(key);
    waits.push(...decision.waits);
    landed.push(...decision.landed);
    for (const tag of decision.kept) kept.add(tag);
    if (decision.value.kind !== 'set') {
      if (
        decision.waits.length > 0 ||
        Object.hasOwn(props, key) ||
        !canonicalize
      ) {
        continue;
      }
      const value = tipsWrittenValue(tags);
      if (value === undefined) continue;
      const candidate = { ...props, [key]: value };
      const fitted = canonicalize(candidate, key);
      if (
        !Object.keys(props).some((sibling) => !Object.hasOwn(fitted, sibling))
      ) {
        continue;
      }
      next[key] = value;
      changed = true;
      continue;
    }
    changed = true;
    if (decision.value.value === undefined) delete next[key];
    else next[key] = decision.value.value;
  }

  return { changed, kept, landed, props: next, readsCopies, waits };
};

const unstoredIn = (unstored: ReadonlySet<Node>, nodes: readonly Node[]) => {
  const shown = new Set<JsonNode>();
  const visit = (list: readonly Node[]) => {
    for (const node of list) {
      if (shown.size === unstored.size) return;
      if (unstored.has(node)) shown.add(node as JsonNode);
      if (node.children) visit(node.children);
    }
  };

  if (unstored.size > 0) visit(nodes);

  return shown;
};

/**
 * Throws only under the test environment, because production pairs a lost
 * unstored element with stored content by shape instead.
 */
export const failInTests = (message: string) => {
  const env = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;

  if (env?.NODE_ENV === 'test') throw new Error(message);
};

const shownAll = (unstored: ReadonlySet<Node>, nodes: readonly Node[]) => {
  const shown = unstoredIn(unstored, nodes);

  if (shown.size !== unstored.size) {
    failInTests(
      `The resolved children hold ${shown.size} of the ${unstored.size} elements completion built.`
    );
  }

  return shown;
};

const mergeTextsWithEqualProps = (nodes: readonly Node[]): Node[] => {
  const out: Node[] = [];

  for (const node of nodes) {
    const previous = out.at(-1);

    if (
      previous &&
      isText(previous) &&
      isText(node) &&
      jsonEqual(propsOf(previous), propsOf(node))
    ) {
      out[out.length - 1] = {
        ...previous,
        text: `${previous.text}${node.text}`,
      };
      continue;
    }
    out.push(node);
  }

  return out;
};

type ValueResolveOptions = Readonly<{
  deciding?: DecidingCards;
  stores?: boolean;
  withdraws?: boolean;
}>;

const spareOpsOf = (resolutions: readonly AuthoredResolution[]) => {
  const ops = new Map(resolutions.flatMap(({ spares }) => [...spares]));

  return ops.size === 0 ? NO_RECORD_OPS : new Map([[RESERVES, ops]]);
};

/** Resolves every root, after a cover pass over the roots' own spare blocks. */
export const resolveAuthoredValue = (
  value: JsonEditorValue,
  outcome: AuthoredOutcome,
  schema: AuthoredResolveSchema | null = null,
  options: ValueResolveOptions = {}
) =>
  readingCovered({
    cover: () =>
      schema &&
      coverStoredValues(
        schema.ownership,
        reserveNodesIn(getValueRecords(value))
      ),
    read: () => resolveValueIn(value, outcome, schema, options),
  });

const resolveValueIn = (
  value: JsonEditorValue,
  outcome: AuthoredOutcome,
  schema: AuthoredResolveSchema | null,
  options: ValueResolveOptions
) => {
  const facts = factsOf(value);
  const dependencies = createDependencies(facts);
  const resolveOptions = {
    ...options,
    dependencies,
    documentRoots: value.roots,
    facts,
    cutIndex: cutIndexIn(value, dependencies, schema),
  };
  const main = resolveAuthoredChildren(
    value.children,
    outcome,
    schema,
    'main',
    resolveOptions
  );
  const roots = Object.entries(value.roots ?? {}).map(
    ([root, children]) =>
      [
        root,
        resolveAuthoredChildren(
          children,
          outcome,
          schema,
          root,
          resolveOptions
        ),
      ] as const
  );
  const all = [main, ...roots.map(([, resolution]) => resolution)];
  const changedRoots = new Map<string, undefined>(
    roots.flatMap(([root, resolution]) =>
      resolution.children === readNamedRootChildren(value.roots, root)
        ? []
        : [[root, undefined]]
    )
  );

  if (main.children !== value.children) changedRoots.set('main', undefined);

  const dropped = new Set(
    schema && changedRoots.size > 0
      ? orphanedValueRoots(
          schema.ownership,
          value,
          {
            children: main.children,
            roots: Object.fromEntries(
              roots.map(([root, resolution]) => [root, resolution.children])
            ),
          },
          changedRoots
        )
      : []
  );
  const kept = roots.filter(([root]) => !dropped.has(root));
  const live = [main, ...kept.map(([, resolution]) => resolution)];
  const byRoot = new Map([['main', main], ...kept]);
  const records = getValueRecords(value);
  const reserveOps = composeRecordOps(
    reserveDropsOf(records, dropped),
    spareOpsOf(live)
  );
  const childrenIn = (root: string) => getDefined(byRoot.get(root)).children;
  const base = dropped.size > 0 ? withoutValueRoots(value, dropped) : value;

  return {
    blockers: [...new Set(all.flatMap((resolution) => resolution.blockers))],
    decided: [...new Set(all.flatMap((resolution) => resolution.decided))],
    diagnostics: live.flatMap((resolution) => resolution.diagnostics),
    hiddenIn: (root: string) => byRoot.get(root)?.hidden ?? null,
    landed: live.flatMap((resolution) => resolution.landed),
    resolvedIn: (root: string) => byRoot.get(root)?.resolvedOf ?? null,
    resolvedOf: (original: unknown) =>
      live.reduce<JsonNode | null>(
        (found, resolution) => found ?? resolution.resolvedOf(original),
        null
      ),
    takenWhole: new Set(
      all.flatMap((resolution) => [...resolution.takenWhole])
    ),
    unplaceable: live.some((resolution) => resolution.unplaceable),
    unstored: new Set(live.flatMap((resolution) => [...resolution.unstored])),
    value: deriveValue(
      base,
      {
        children: childrenIn('main'),
        ...(base.roots
          ? {
              roots: Object.fromEntries(
                kept.map(([root]) => [root, childrenIn(root)])
              ),
            }
          : {}),
      },
      composeRecordOps(
        composeRecordOps(
          putContexts(dependencies.minted()),
          putLanded(live.flatMap((resolution) => resolution.landed))
        ),
        reserveOps
      )
    ),
  };
};

export type AuthoredWindow = Readonly<{
  from: number;
  root: string;
  to: number;
}>;

export const windowPart = ({ from }: AuthoredWindow): ListPart => ({
  head: from === 0,
  min: 0,
});

export const resolveAuthoredWindows = (
  value: JsonEditorValue,
  windows: readonly AuthoredWindow[],
  outcome: AuthoredOutcome,
  schema: AuthoredResolveSchema | null,
  options: ValueResolveOptions
) =>
  readingCovered({
    cover: () =>
      schema &&
      coverStoredValues(
        schema.ownership,
        reserveNodesIn(getValueRecords(value))
      ),
    read: () => {
      const facts = factsOf(value);
      const dependencies = createDependencies(facts);
      const cuts = cutIndexIn(value, dependencies, schema);
      let crossed = false;
      const cutIndex: CutIndex = {
        copiedFrom: (key) => {
          crossed = true;

          return cuts.copiedFrom(key);
        },
        ...(cuts.leftOf
          ? {
              hasRight: (cut: string) => {
                crossed = true;

                return !!cuts.hasRight?.(cut);
              },
              leftOf: (cut: string) => {
                crossed = true;

                return cuts.leftOf?.(cut);
              },
            }
          : {}),
      };
      const resolved = windows.map((window) => {
        const before = valueRootNodes(value, window.root).slice(
          window.from,
          window.to
        );

        return {
          ...window,
          before,
          resolution: resolveAuthoredChildren(
            before,
            outcome,
            schema,
            window.root,
            {
              ...options,
              cutIndex,
              dependencies,
              documentRoots: value.roots,
              facts,
              part: windowPart(window),
            }
          ),
        };
      });

      if (
        crossed ||
        resolved.some(
          ({ before, resolution }) =>
            resolution.children.length !== before.length
        )
      ) {
        return null;
      }

      const all = resolved.map(({ resolution }) => resolution);
      const landed = all.flatMap((resolution) => resolution.landed);

      return {
        blockers: [
          ...new Set(all.flatMap((resolution) => resolution.blockers)),
        ],
        decided: [...new Set(all.flatMap((resolution) => resolution.decided))],
        records: composeRecordOps(
          composeRecordOps(
            putContexts(dependencies.minted()),
            putLanded(landed)
          ),
          spareOpsOf(all)
        ),
        resolvedIn: (root: string) =>
          resolved.find((window) => window.root === root)?.resolution
            .resolvedOf ?? null,
        resolvedOf: (original: unknown) =>
          all.reduce<JsonNode | null>(
            (found, resolution) => found ?? resolution.resolvedOf(original),
            null
          ),
        takenWhole: new Set(
          all.flatMap((resolution) => [...resolution.takenWhole])
        ),
        unplaceable: all.some((resolution) => resolution.unplaceable),
        unstored: new Set(
          all.flatMap((resolution) => [...resolution.unstored])
        ),
        windows: resolved.map(({ before, resolution, ...window }) => ({
          ...window,
          after: resolution.children,
          before,
        })),
      };
    },
  });

/**
 * `proposed` reads the document with every pending change accepted;
 * `accepted` reads it with every pending change rejected.
 */
export const projectAuthoredValue = (
  value: JsonEditorValue,
  projection: 'accepted' | 'proposed',
  schema: AuthoredResolveSchema | null = null
) =>
  resolveAuthoredValue(
    value,
    projection === 'proposed' ? 'accept' : 'reject',
    schema
  );

export const collectOrderedPrefixContractions = <N>(
  beforeNodes: readonly N[],
  prefixSlots: number,
  options: Readonly<{
    isJoinedAwayAt: (at: number) => boolean;
    isKeptJoin: (node: JsonNode) => boolean;
    isMarkedDeleteNow: (item: Readonly<{ node: JsonNode }>) => boolean;
    isOwnMark: (mark: AuthoredMark) => boolean;
    moved: ReadonlyArray<Readonly<{ node: JsonNode }> | null | undefined>;
  }>
): ReadonlySet<N> => {
  const ownMarkSeq = (node: JsonNode, kind: 'delete' | 'join'): number => {
    let best = Number.POSITIVE_INFINITY;

    for (const mark of readAuthoredMarks(node)) {
      if (mark.kind === kind && options.isOwnMark(mark)) {
        const candidate = mark.seq ?? Number.MAX_SAFE_INTEGER;

        if (candidate < best) best = candidate;
      }
    }

    return best;
  };
  const orderedEvents: Array<
    OrderedPrefixEvent<N> & { index: number; seq: number }
  > = [];

  for (let at = 0; at < beforeNodes.length; at += 1) {
    const item = options.moved[at];
    const node = beforeNodes[at];

    if (item && options.isKeptJoin(item.node)) {
      orderedEvents.push({
        index: at,
        kind: 'join',
        node,
        seq: ownMarkSeq(item.node, 'join'),
      });
    } else if (item === null && options.isJoinedAwayAt(at)) {
      orderedEvents.push({
        index: at,
        kind: 'join',
        node,
        seq: -1,
      });
    } else if (item && options.isMarkedDeleteNow(item)) {
      orderedEvents.push({
        index: at,
        kind: 'remove',
        node,
        seq: ownMarkSeq(item.node, 'delete'),
      });
    } else if (item === null) {
      orderedEvents.push({
        index: at,
        kind: 'remove',
        node,
        seq: -1,
      });
    }
  }
  orderedEvents.sort((a, b) =>
    a.seq !== b.seq ? a.seq - b.seq : a.index - b.index
  );

  return computeOrderedPrefixContractions(
    beforeNodes,
    prefixSlots,
    orderedEvents
  );
};
