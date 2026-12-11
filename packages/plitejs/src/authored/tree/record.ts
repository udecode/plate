import type {
  DraftStep,
  DraftStepOrigin,
  DraftStepSource,
} from '../../core/change/builder';
import {
  createInternalDocumentChange,
  type DocumentChange,
  getInternalDocumentChangeEntries,
  getInternalDocumentRootChange,
  valueRootIndex,
} from '../../core/change/document-change';
import {
  DocumentIndex,
  type IndexedNodeRange,
} from '../../core/change/document-index';
import { type JsonRecord, jsonEqual } from '../../core/change/json';
import {
  type Carry,
  type ChangeFacts,
  composeRoot,
  NO_ROOT_FACTS,
  recorded as recordedChangeFacts,
  type RootFacts,
  sortedRootFacts,
} from '../../core/change/record';
import {
  applyPropertyModifications,
  mapRootChangePositionBackward,
  RootChange,
  type RootChangeSection,
  type SectionData,
  semanticPropertyModifications,
} from '../../core/change/root-change';
import {
  closeToken,
  encodeNodes,
  type JsonEditorValue,
  type JsonNode,
  type JsonToken,
  openToken,
  PreparedTokenSlice,
  textToken,
  tokenLength,
} from '../../core/change/tokens';
import {
  canonicalJsonKey,
  normalizeSetValues,
  type PropertyModification,
} from '../../core/change/transform';
import type {
  CommandProjection,
  ProjectionBreak,
} from '../../core/command-document';
import { EditorRefusalError } from '../../core/refusal';
import type { ResolvedTokenEntry } from '../../core/resolved-token-cursor';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import type { GridRoles } from '../../core/survival';
import { isEditorJsonValue } from '../../core/value-codec';
import { countCoreWork } from '../../core/work';
import type { EditorJsonValue } from '../../interfaces/json';
import { getDefined } from '../../internal/get-defined';
import { readNamedRootChildren } from '../../internal/root-location';
import type { Dependencies } from '../facts/dependencies';
import { isEditingChange } from '../facts/editing';
import { factsOf, isJoinAside } from '../facts/facts';
import {
  incarnationOf,
  incarnationOfLink,
  linkOf,
  splitLinkOf,
} from '../facts/records';
import { countLedgerWork } from '../ledger/work';
import { unrepresentableFor, unrepresentable } from '../refusal';
import { carriedJudge, type MovedCopy } from './carried';
import { isCut } from './cuts';
import { refuseUnrecordableGridStep } from './grid';
import { gaveBy, ownOf } from './halves';
import { type FormatTag, recordFormats, type Standing } from './layers';
import {
  AUTHORED_MARKS_KEY,
  type AuthoredMark,
  type AuthoredMember,
  followsOf,
  isKeyedSplit,
  isSplitEnd,
  joinedOf,
  type MovedMember,
  movedMemberOf,
  readAuthoredMarks,
  readMembers,
  type SplitEnd,
  splitEndOf,
  withMembers,
} from './marks';
import { isTextBlock } from './resolve';

export type AuthoredRecordInput = Readonly<{
  before: JsonEditorValue;
  /** Id of the change a Suggesting transaction creates. */
  changeId: string;
  dependencies: Dependencies;
  createRoots: ReadonlySet<string>;
  /** A fresh id for each inline split cut, unique across collaborators. */
  createTagId: () => string;
  /**
   * The children an element keeps when a suggestion withdraws every child,
   * as completion builds them at `site`: the element and its ancestors,
   * nearest first.
   */
  fill: (
    site: ReadonlyArray<Readonly<JsonRecord>>,
    root: string
  ) => readonly JsonNode[];
  deleteRoots: ReadonlySet<string>;
  followed: ReadonlySet<string>;
  /**
   * Whether an empty text keeps property `key` at `value` under `parents`,
   * nearest first, as the canonical form decides.
   */
  emptyTextKeeps: (
    key: string,
    value: unknown,
    parents: ReadonlyArray<Readonly<JsonRecord>>,
    root: string
  ) => boolean;
  /** A forced change: "own" then means this change, not the writer. */
  forcedChangeId?: string | null;
  /** The forced change's incarnation, when it is not `<change>@<now>`. */
  inc?: string | null;
  /**
   * The projection of `before` a command frame's commands wrote the steps on,
   * which hides content they never saw.
   */
  projection?: CommandProjection;
  /** Whether an element with `props` is inline, so a split of it records a cut. */
  isInline: (props: Readonly<JsonRecord>) => boolean;
  gridRoles: GridRoles;
  /**
   * Whether the element a split of `source` continues into, written as
   * `continuation`, keeps property `key` with `value`; an `undefined` value
   * asks about the key alone.
   */
  keepsOnSplit: (
    split: SplitContinuation,
    root: string
  ) => (key: string, value: unknown) => boolean;
  /**
   * Whether the content of the element `type` names, or of the root when it
   * is null, has a prefix slot, where a split's tail can take a type the
   * slot forces.
   */
  slotted: (type: string | null, root: string) => boolean;
  declaredIn: (
    element: Props,
    ancestors: readonly Props[],
    root: string
  ) => ReadonlyMap<string, unknown>;
  splitKeepsIn: (
    source: Props,
    continuation: Props,
    place: SplitPlace,
    root: string
  ) => (key: string, value: unknown) => boolean;
  joinCompares: (key: string) => boolean;
  holds: (parent: Props | null, child: JsonNode, root: string) => boolean;
  /**
   * The most children the content of the element `type` names, or of the
   * root when it is null, admits, or null when it admits any number.
   */
  maxChildren: (type: string | null, root: string) => number | null;
  now: number;
  /** Element types that hold exactly one text, which marks must not split. */
  oneText?: (type: string) => boolean;
  ownedRoots?: (props: Readonly<JsonRecord>) => readonly OwnedRoot[];
  /**
   * The compiled schema when it tracks places: the recorder then judges each
   * value the write carried where the review document stores it.
   */
  schema?: CompiledEditorSchema | null;
  /**
   * The unique properties by key, whose writes land in place with no format
   * tag, because a value that names its element is no suggestion to reject.
   */
  unique?: ReadonlyMap<string, unknown>;
  /**
   * Non-unique policy properties whose writes land in place with no format tag.
   */
  direct?: ReadonlySet<string>;
  /**
   * The caret's position in the before document, and its root: a collapsed
   * caret, or the start of the selection a composition commit replaces.
   */
  selectionBefore?: Readonly<{ position: number; root: string }> | null;
  /**
   * A composition commit's stored place in the before document: its
   * position, its root and the path of the element that holds it.
   */
  composition?: Readonly<{
    element: readonly number[];
    position: number;
    root: string;
  }> | null;
  /**
   * Whether one of the types holds a unique key the other does not, so a
   * retype between them records as a replacement of the element.
   */
  crossesUnique: (from: string, to: string) => boolean;
  holdsUnique: (type: string, key: string) => boolean;
  standing: Standing;
  steps: readonly DraftStep[];
  commitWriteId: () => string;
  writer: string;
}>;

type RecordedTextStrike = Readonly<{
  author: string;
  blockPath: readonly number[];
  change: string;
  direction: 'backward' | 'forward';
  root: string;
}>;

type AuthoredRecordResult = Readonly<{
  anchorChange: (plainAfter: (root: string) => DocumentIndex) => DocumentChange;
  change: DocumentChange;
  facts?: ChangeFacts;
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  /**
   * Map a position in the plain draft after the last step into the recorded
   * document. A selection position is a `caret`, the default: at a removal
   * kept in place, it goes to the side the deletion moved away from.
   */
  mapPosition: (
    root: string,
    position: number,
    assoc: -1 | 1,
    caret?: boolean
  ) => number;
  exactPlain: boolean;
  textStrike?: RecordedTextStrike | null;
  writtenPlain: boolean;
}>;

type Props = Readonly<JsonRecord>;

type OwnedRoot = Readonly<{ exclusive: boolean; root: string }>;

/**
 * Maps a position between drafts. A removal the review draft keeps in place
 * maps to the side `assoc` names; a `caret` instead goes to the side the
 * deletion moved away from, as the selection after Backspace or Delete does.
 */
type PosMap = (position: number, assoc: -1 | 1, caret?: boolean) => number;

type SplitPlace = Readonly<{
  continuationAncestors: readonly Props[];
  continuationIndex: number;
  sourceAncestors: readonly Props[];
}>;

type SplitContinuation = Readonly<{
  continuation: Props;
  path: readonly number[];
  reviewDraft: readonly JsonNode[];
  source: Props;
}>;

type Context = Readonly<{
  contentFrom: number;
  contentTo: number;
  kind: 'element' | 'text';
  path: readonly number[];
  props: Props;
}>;

type Op =
  | Readonly<{
      at: number;
      kind: 'insert';
      moved?: true;
      tokens: readonly JsonToken[];
    }>
  | Readonly<{ at: number; kind: 'props'; props: Props }>
  | Readonly<{ from: number; kind: 'remove'; to: number }>;

// One section run of a plain step, in review coordinates: `before` and
// `removed` address the review draft, `after` the step's output with its
// inserted tokens as the plain step wrote them, and `plainFrom` and `plainAt`
// the plain draft before the step.
type Group =
  | Readonly<{
      after: number;
      before: number;
      data: null;
      kind: 'kept';
      length: number;
    }>
  | Readonly<{
      after: number;
      before: number;
      data: readonly PropertyModification[];
      kind: 'kept';
      length: 1;
      plainAt: number;
    }>
  | Readonly<{
      after: number;
      before: number;
      kind: 'replace';
      plainFrom: number;
      plainRemoved: number;
      removed: number;
      slice: PreparedTokenSlice;
    }>;

// How a step-output position maps into the recorded document: through a kept
// review position, through a plain position the step kept (via the fold's
// map), into tokens the recording inserted at one review position, or to one
// side of a removal the recording kept in place.
type Piece =
  | Readonly<{
      afterFrom: number;
      afterTo: number;
      beforeFrom: number;
      kind: 'kept';
    }>
  | Readonly<{
      afterFrom: number;
      afterTo: number;
      kind: 'shifted';
      plainFrom: number;
    }>
  | Readonly<{
      afterFrom: number;
      afterTo: number;
      at: number;
      kind: 'inserted';
      offsets: readonly number[];
    }>
  | Readonly<{
      after: number;
      beforeFrom: number;
      beforeTo: number;
      kind: 'removed';
      leftward: boolean;
    }>;

type KeyedJoin = Extract<AuthoredMark, { kind: 'join' | 'joined' }> & {
  key: string;
};
type Follower = Extract<
  AuthoredMark,
  { cut?: undefined; kind: 'insert' | 'split' }
>;
/** Each copied join's original link, to its copies' links in token order. */
type CopiedLinks = ReadonlyMap<
  string,
  ReadonlyArray<Readonly<{ at: number; link: string }>>
>;

const NO_COPIES: CopiedLinks = new Map();

const closeIndexOf = (tokens: readonly JsonToken[], at: number) => {
  let depth = 0;

  for (let index = at; index < tokens.length; index += 1) {
    const { kind } = getDefined(tokens[index]);

    if (kind === 'open') depth += 1;
    if (kind === 'close') depth -= 1;
    if (depth === 0) return index;
  }

  return tokens.length;
};

const outermostNodesOf = (tokens: readonly JsonToken[]) => {
  const opens: number[] = [];
  const nodes: Array<[number, number]> = [];

  tokens.forEach((token, index) => {
    if (token.kind === 'open') {
      opens.push(index);
    } else if (token.kind === 'close') {
      const open = opens.pop();

      if (open !== undefined && opens.length === 0) {
        nodes.push([open, index + 1]);
      }
    }
  });

  return nodes;
};

const spansAround = (from: number, to: number, gaps: readonly Span[]) => {
  const spans: Span[] = [];
  let start = from;

  for (const gap of gaps) {
    if (gap.from > start) spans.push({ from: start, to: gap.from });
    start = gap.to;
  }
  if (to > start) spans.push({ from: start, to });

  return spans;
};

const isKeyedJoin = (mark: AuthoredMark): mark is KeyedJoin =>
  (mark.kind === 'join' || mark.kind === 'joined') && mark.key !== undefined;

const isFollower = (mark: AuthoredMark): mark is Follower =>
  (mark.kind === 'insert' || mark.kind === 'split') && mark.cut === undefined;

const EMPTY_LINKS: ReadonlySet<string> = new Set();

const withoutLinkOutsideCopy = (
  mark: AuthoredMark,
  copied: ReadonlySet<string>
): AuthoredMark => {
  if (
    !isFollower(mark) ||
    mark.follows === undefined ||
    copied.has(mark.follows)
  ) {
    return mark;
  }

  const { follows: _, ...rest } = mark;

  return rest;
};

const isEditingMoveCopy = (op: Readonly<{ moved?: true }>, change: string) =>
  op.moved === true && isEditingChange(change);

const lastBlockIn = (tokens: readonly JsonToken[]) => {
  let depth = 0;
  let last = -1;

  for (const [at, token] of tokens.entries()) {
    if (token.kind === 'open') {
      if (depth === 0 && token.nodeKind === 'element') last = at;
      depth += 1;
    } else if (token.kind === 'close') {
      depth -= 1;
      if (depth < 0) return -1;
    }
  }

  return depth === 0 ? last : -1;
};

const propsOf = (node: unknown): Props => {
  if (typeof node !== 'object' || node === null) return {};
  const { children: _children, text: _text, ...props } = node as JsonRecord;

  return props;
};

const withoutHeld = (props: Props) => {
  const members = readMembers(props);

  return members.some((member) => member.kind === 'held')
    ? withMembers(
        props,
        members.filter((member) => member.kind !== 'held')
      )
    : props;
};

// A copy of content holding spares or shown values drops them: spares belong
// to the container copied from, and the write rule stores the copy's own, and
// the closing pass gives the copy the values its command shows.
const withoutSpares = (props: Props) => {
  const members = readMembers(props);

  return members.some(
    (member) => member.kind === 'reserve' || member.kind === 'as'
  )
    ? withMembers(
        props,
        members.filter(
          (member) => member.kind !== 'reserve' && member.kind !== 'as'
        )
      )
    : props;
};

// Structure that a write inside the element leaves in place under every
// outcome.
const BOUNDARY_KINDS: ReadonlySet<AuthoredMember['kind']> = new Set([
  'join',
  'joined',
  'split',
  'unwrap',
  'wrap',
]);

const reviewed = (token: JsonToken) =>
  token.kind === 'open' && readMembers(token.props).length > 0;

/**
 * The insertion the content belongs to: the last one, since `marks` lists a
 * node's insertions outer to inner. A block's `follows` insertion is listed
 * outside that order.
 */
const innermostInsert = (marks: readonly AuthoredMark[]) =>
  marks.findLast((mark) => mark.kind === 'insert');

const contentClaim = (insertion: AuthoredMark): AuthoredMark => ({
  at: insertion.at,
  author: insertion.author,
  change: insertion.change,
  ...(insertion.inc === undefined ? {} : { inc: insertion.inc }),
  kind: 'insert',
});

const othersDelete = (member: AuthoredMember) =>
  member.kind === 'delete' && !isEditingChange(member.change);

const struckWhole = (node: JsonNode): boolean => {
  const members = readMembers(node);

  return (
    members.length > 0 &&
    members.every(othersDelete) &&
    (node.children ?? []).every(struckWhole)
  );
};

const bareContextAt = (index: DocumentIndex, position: number) =>
  index
    .openContextAt(position)
    .filter(
      (entry) => entry.contentFrom <= position && position <= entry.contentTo
    )
    .map((entry) => withMembers(propsOf(index.node(entry.path)), []));

const identity: PosMap = (position) => position;

/**
 * The accepted position at the far side of an empty accepted leaf whose
 * stored letters the projection hid, with the stored edge of that leaf on the
 * side of `caret`, which sits at one end of those letters.
 */
const farEdge = (
  toProjected: (position: number) => number,
  toStored: (position: number, assoc: -1 | 1) => number,
  index: DocumentIndex,
  caret: number
) => {
  const at = toProjected(caret);
  const from = toStored(at, -1);
  const to = toStored(at, 1);

  if (from === to || (caret !== from && caret !== to)) return null;

  const [open] = index.slice(from - 1, from).tokens;
  const [close] = index.slice(to, to + 1).tokens;

  if (
    open?.kind !== 'open' ||
    open.nodeKind !== 'text' ||
    close?.kind !== 'close' ||
    toStored(at - 1, 1) !== from - 1 ||
    toStored(at + 1, -1) !== to + 1
  ) {
    return null;
  }

  return caret === from
    ? { position: at + 1, stored: from - 1 }
    : { position: at - 1, stored: to + 1 };
};

const inlineRunAt = (
  index: DocumentIndex,
  line: Readonly<{ contentFrom: number; contentTo: number }>,
  position: number,
  isInline: RecorderOptions['isInline']
) => {
  let from = line.contentFrom;
  let at = line.contentFrom;
  let depth = 0;
  let inBlock = false;

  for (const token of index.slice(line.contentFrom, line.contentTo).tokens) {
    const next = at + tokenLength(token);

    if (token.kind === 'open') {
      if (
        depth === 0 &&
        token.nodeKind === 'element' &&
        !isInline(token.props)
      ) {
        if (at >= position) return { from, to: at };
        inBlock = true;
      }
      depth += 1;
    } else if (token.kind === 'close') {
      depth -= 1;
      if (depth === 0 && inBlock) {
        from = next;
        inBlock = false;
      }
    }
    at = next;
  }

  return { from, to: line.contentTo };
};

function* framedSections(changes: readonly RootChange[]) {
  let earlier: RootChange | null = null;

  for (const change of changes) {
    const back = (position: number, assoc: -1 | 1) =>
      earlier
        ? getDefined(mapRootChangePositionBackward(earlier, position, assoc))
        : position;
    let position = 0;

    for (let pair = 0; pair < change.sections.length; pair += 2) {
      const length = change.sections[pair];

      yield { back, inserted: change.sections[pair + 1], length, position };
      position += length;
    }
    earlier = earlier ? earlier.compose(change) : change;
  }
}

const firstFrameRemovals = (
  changes: readonly RootChange[]
): readonly Span[] => {
  const removed: Array<{ from: number; to: number }> = [];

  for (const { back, inserted, length, position } of framedSections(changes)) {
    if (length > 0 && inserted >= 0) {
      removed.push({
        from: back(position, 1),
        to: back(position + length, -1),
      });
    }
  }
  removed.sort((left, right) => left.from - right.from);

  const merged: Array<{ from: number; to: number }> = [];

  for (const range of removed) {
    const last = merged.at(-1);

    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }

  return merged;
};

const emptiesRunThatShowed = (
  merged: readonly Span[],
  toProjected: (
    position: number,
    association: 'backward' | 'forward'
  ) => number,
  index: DocumentIndex,
  run: Readonly<{ from: number; to: number }>,
  isInline: RecorderOptions['isInline']
) => {
  let covering = 0;
  let at = run.from;
  let shows = false;

  for (const token of index.slice(run.from, run.to).tokens) {
    const next = at + tokenLength(token);

    if (
      token.kind === 'text' ||
      (token.kind === 'open' &&
        token.nodeKind === 'element' &&
        isInline(token.props))
    ) {
      const from = toProjected(at, 'forward');
      const to = toProjected(next, 'backward');

      if (from < to) {
        while (merged[covering + 1]?.from <= from) covering += 1;

        const range = merged[covering];

        if (!range || range.from > from || range.to < to) return false;
        shows = true;
      }
    }
    at = next;
  }

  return shows;
};

const bothUnclaimed = (
  before: Readonly<JsonRecord>,
  after: Readonly<JsonRecord>
) =>
  !Object.hasOwn(before, AUTHORED_MARKS_KEY) &&
  !Object.hasOwn(after, AUTHORED_MARKS_KEY);

const containersAt = (document: DocumentIndex, position: number) =>
  document
    .openContextAt(position)
    .map(({ kind, path }) =>
      kind === 'text' ? kind : String(document.node(path).type)
    )
    .join(' ');

const marksCannotHoldKeptRuns = (
  change: RootChange,
  before: DocumentIndex,
  after: DocumentIndex
) => {
  let position = 0;
  let afterPosition = 0;

  for (let index = 0; index < change.sections.length; index += 2) {
    const length = change.sections[index];
    const inserted = change.sections[index + 1];

    if (inserted >= 0) {
      afterPosition += inserted;
    } else if (
      containersAt(before, position) !== containersAt(after, afterPosition)
    ) {
      return true;
    } else {
      afterPosition += length;
    }
    position += length;
  }

  return false;
};

const changesAlone = (
  steps: readonly DraftStep[],
  step: DraftStep,
  root: string
) =>
  steps.every(
    (other) =>
      other.origin === 'canonical' ||
      other.fit?.paste === step.fit?.paste ||
      !getInternalDocumentRootChange(other.change, root)
  );

export const changesOnlyProperties = (step: RootChange) =>
  step.sections.every((value, index) => index % 2 === 0 || value < 0);

/**
 * The open tokens of the review texts that hold the letters of the plain text
 * opening at `open`. A letter maps by its end with backward association, so
 * the letter after a mid-text insertion lands in its own review text. The map
 * keeps the letters' order, so each review text costs one lookup and a binary
 * search for the first letter past it.
 */
const reviewOpensOf = (
  map: PosMap,
  review: DocumentIndex,
  open: number,
  length: number
) => {
  const endOf = (letter: number) => {
    countLedgerWork('lettersMapped');

    return map(open + 2 + letter, -1, false);
  };
  const opens: number[] = [];
  let letter = 0;

  while (letter < length) {
    const at = review.openContextAt(endOf(letter)).at(-1);

    if (at?.kind !== 'text') {
      letter += 1;
      continue;
    }
    if (opens.at(-1) !== at.from) opens.push(at.from);
    if (endOf(length - 1) <= at.contentTo) break;

    let low = letter + 1;
    let high = length - 1;

    while (low < high) {
      const middle = (low + high) >> 1;

      if (endOf(middle) > at.contentTo) high = middle;
      else low = middle + 1;
    }
    letter = low;
  }

  return opens;
};

/**
 * Rebase a step that changes only properties. It moves no content, so each
 * edited token maps on its own, in the review draft's order, wherever `plain`
 * shows it, and the step leaves every position where it was.
 */
const rebaseProperties = (
  step: RootChange,
  map: PosMap,
  plain: DocumentIndex,
  review: DocumentIndex
) => {
  const edits: Array<{
    at: number;
    data: readonly PropertyModification[];
    plainAt: number;
  }> = [];
  // A text's properties sit on its open token, and the review draft can save
  // its letters in several texts, such as a merged line's or one split by an
  // insertion of this change, so each of those takes the edit. Before any
  // step changes the root, the review draft is the plain draft itself.
  const reviewTokens = (token: number) => {
    const entry = plain === review ? null : plain.nodeStartingAt(token);
    const text = entry && plain.node(entry.path).text;

    if (!entry || typeof text !== 'string' || text === '') {
      const at = map(token, 1, false);

      return plain === review || review.nodeStartingAt(at)?.from === at
        ? [at]
        : [];
    }

    return reviewOpensOf(map, review, token, text.length);
  };
  let before = 0;

  for (let pair = 0; pair < step.sections.length / 2; pair += 1) {
    const length = getDefined(step.sections[pair * 2]);

    if (step.sections[pair * 2 + 1] === -2) {
      const data = step.data[pair] as readonly PropertyModification[];

      for (let offset = 0; offset < length; offset += 1) {
        for (const at of reviewTokens(before + offset)) {
          edits.push({ at, data, plainAt: before + offset });
        }
      }
    }
    before += length;
  }
  edits.sort((left, right) => left.at - right.at);

  const groups: Group[] = [];
  let at = 0;

  for (const [index, edit] of edits.entries()) {
    if (edit.at < at) {
      if (jsonEqual(edit.data, edits[index - 1]?.data)) continue;
      throw new Error('Two edits map to one review token.');
    }
    if (edit.at > at) {
      groups.push({
        after: at,
        before: at,
        data: null,
        kind: 'kept',
        length: edit.at - at,
      });
    }
    groups.push({
      after: edit.at,
      before: edit.at,
      data: edit.data,
      kind: 'kept',
      length: 1,
      plainAt: edit.plainAt,
    });
    at = edit.at + 1;
  }
  if (review.length > at) {
    groups.push({
      after: at,
      before: at,
      data: null,
      kind: 'kept',
      length: review.length - at,
    });
  }

  return { afterMap: map, groups };
};

const isCloseTextAndElement = (tokens: readonly JsonToken[]) => {
  const penult = tokens.at(-2);
  const last = tokens.at(-1);

  return (
    penult?.kind === 'close' &&
    penult.nodeKind === 'text' &&
    last?.kind === 'close' &&
    last.nodeKind === 'element'
  );
};

const splitTailPasteBeforeJoin = (
  step: RootChange,
  index: DocumentIndex,
  isLiveJoin: (mark: AuthoredMark) => boolean
): RootChange => {
  const pairs = step.data.length;

  if (pairs < 3) return step;

  let changed = false;
  const sections: number[] = [];
  const data: SectionData[] = [];
  const push = (length: number, added: number, entry: SectionData) => {
    if (length === 0 && added < 0) return;
    if (added === -1 && sections.length >= 2 && sections.at(-1) === -1) {
      sections[sections.length - 2] += length;
      return;
    }
    sections.push(length, added);
    data.push(entry);
  };

  let position = 0;

  for (let pair = 0; pair < pairs; pair += 1) {
    const len1 = step.sections[pair * 2];
    const add1 = step.sections[pair * 2 + 1];
    const data1 = step.data[pair];

    if (
      pair + 2 < pairs &&
      add1 >= 0 &&
      data1 instanceof PreparedTokenSlice &&
      data1.length > 0 &&
      step.sections[(pair + 1) * 2 + 1] === -1 &&
      step.sections[(pair + 2) * 2] === 0 &&
      step.sections[(pair + 2) * 2 + 1] > 0 &&
      step.data[pair + 2] instanceof PreparedTokenSlice
    ) {
      const len2 = step.sections[(pair + 1) * 2];
      const slice3 = step.data[pair + 2] as PreparedTokenSlice;
      const to1 = position + len1;
      const to2 = to1 + len2;
      const first3 = slice3.tokens[0];
      const next = index.nodeStartingAt(to2);

      if (
        len2 <= 2 &&
        to2 >= 2 &&
        position <= to2 - 2 &&
        first3?.kind === 'open' &&
        first3.nodeKind === 'element' &&
        isCloseTextAndElement(slice3.tokens) &&
        isCloseTextAndElement(index.slice(to2 - 2, to2).tokens) &&
        next?.kind === 'element' &&
        isTextBlock(index.node(next.path)) &&
        readAuthoredMarks(index.node(next.path)).some(isLiveJoin)
      ) {
        const combined = [
          ...data1.tokens,
          ...index.slice(to1, to2).tokens,
          ...slice3.tokens,
        ];

        if (isCloseTextAndElement(combined)) {
          const splitSlice = PreparedTokenSlice.fromTokens(
            combined.slice(0, -2)
          );

          push(to2 - 2 - position, splitSlice.length, splitSlice);
          push(2, -1, null);
          changed = true;
          position = to2;
          pair += 2;
          continue;
        }
      }
    }

    push(len1, add1, data1);
    position += len1;
  }

  return changed ? RootChange.fromSections(sections, data) : step;
};

/**
 * Rebase a plain step into review coordinates through `map`, from the plain
 * draft before the step to the review draft, and map the step's output
 * positions into review coordinates with the step's inserted tokens kept.
 */
const rebase = (step: RootChange, map: PosMap, reviewLength: number) => {
  const groups: Group[] = [];
  let plainBefore = 0;
  let plainAfter = 0;
  let reviewBefore = 0;
  let reviewAfter = 0;
  const outputs: Array<
    Readonly<{
      inserted: boolean;
      plainAfter: number;
      plainAfterTo: number;
      plainBefore: number;
      reviewAfter: number;
      reviewBefore: number;
      reviewTo: number;
    }>
  > = [];

  for (let pair = 0; pair < step.sections.length / 2; pair += 1) {
    const length = step.sections[pair * 2];
    const inserted = step.sections[pair * 2 + 1];
    // A replacement covers only what the plain step replaced: struck content
    // the review draft keeps at either edge stays out of it, so new text
    // follows a deletion and a removal leaves earlier struck content alone.
    const replacesNext = inserted < 0 && pair + 1 < step.sections.length / 2;
    // A removal ends before hidden content after it, and a section that
    // removes or changes content starts at its first token, wherever the
    // caret sits: a caret picks a stored edge only where new content goes in.
    const mappedEnd =
      inserted === 0 && length > 0
        ? map(plainBefore + length, -1, false)
        : map(
            plainBefore + length,
            replacesNext ? 1 : -1,
            replacesNext && step.sections[pair * 2 + 2] > 0 ? false : undefined
          );

    if (inserted === 0 && length > 0 && mappedEnd < reviewBefore) {
      throw unrepresentableFor('crosses');
    }

    const reviewEnd = Math.max(reviewBefore, mappedEnd);
    const removed = reviewEnd - reviewBefore;

    if (inserted < 0) {
      outputs.push({
        inserted: false,
        plainAfter,
        plainAfterTo: plainAfter + length,
        plainBefore,
        reviewAfter,
        reviewBefore,
        reviewTo: reviewEnd,
      });
      if (inserted === -2) {
        // Each edited token maps on its own, so struck content the review
        // draft keeps between two of them takes none of the edit.
        const data = step.data[pair] as readonly PropertyModification[];
        let at = reviewBefore;

        for (let offset = 0; offset < length; offset += 1) {
          const token = map(plainBefore + offset, 1);

          if (token > at) {
            groups.push({
              after: reviewAfter + at - reviewBefore,
              before: at,
              data: null,
              kind: 'kept',
              length: token - at,
            });
          }
          groups.push({
            after: reviewAfter + token - reviewBefore,
            before: token,
            data,
            kind: 'kept',
            length: 1,
            plainAt: plainBefore + offset,
          });
          at = token + 1;
        }
        if (reviewEnd > at) {
          groups.push({
            after: reviewAfter + at - reviewBefore,
            before: at,
            data: null,
            kind: 'kept',
            length: reviewEnd - at,
          });
        }
      } else if (removed > 0) {
        groups.push({
          after: reviewAfter,
          before: reviewBefore,
          data: null,
          kind: 'kept',
          length: removed,
        });
      }
      plainAfter += length;
      reviewAfter += removed;
    } else {
      const slice =
        (step.data[pair] as PreparedTokenSlice | null) ??
        PreparedTokenSlice.empty;

      outputs.push({
        inserted: true,
        plainAfter,
        plainAfterTo: plainAfter + slice.length,
        plainBefore,
        reviewAfter,
        reviewBefore,
        reviewTo: reviewEnd,
      });
      groups.push({
        after: reviewAfter,
        before: reviewBefore,
        kind: 'replace',
        plainFrom: plainBefore,
        plainRemoved: length,
        removed,
        slice,
      });
      plainAfter += slice.length;
      reviewAfter += slice.length;
    }
    plainBefore += length;
    reviewBefore = reviewEnd;
  }
  if (reviewBefore < reviewLength) {
    outputs.push({
      inserted: false,
      plainAfter,
      plainAfterTo: plainAfter,
      plainBefore,
      reviewAfter,
      reviewBefore,
      reviewTo: reviewLength,
    });
    groups.push({
      after: reviewAfter,
      before: reviewBefore,
      data: null,
      kind: 'kept',
      length: reviewLength - reviewBefore,
    });
    reviewAfter += reviewLength - reviewBefore;
  }

  type Output = (typeof outputs)[number];
  const covers = (output: Output | undefined, position: number) =>
    output !== undefined &&
    output.plainAfter <= position &&
    position <= output.plainAfterTo;
  const removes = (output: Output | undefined) =>
    output?.inserted === true && output.plainAfter === output.plainAfterTo;
  const afterMap: PosMap = (position, assoc, caret) => {
    let at = outputs.findIndex((output) => covers(output, position));
    const removal = removes(outputs[at]) ? at : at + 1;

    if (
      assoc > 0 &&
      removes(outputs[removal]) &&
      covers(outputs[removal + 1], position)
    ) {
      at = removal + 1;
    }

    const output = outputs[at];

    if (!output) return reviewAfter;
    if (output.inserted) {
      return output.reviewAfter + position - output.plainAfter;
    }

    const review = map(
      output.plainBefore + position - output.plainAfter,
      assoc,
      caret
    );
    // An earlier step can move a caret across a removal, into the review
    // stretch of another output, or into one this step replaces, where it
    // sits at the replacement.
    const holds = (other: Output) =>
      other.reviewBefore <= review && review <= other.reviewTo;
    const owner =
      (review < output.reviewBefore || review > output.reviewTo
        ? (outputs.find((other) => !other.inserted && holds(other)) ??
          outputs.find(holds))
        : undefined) ?? output;

    return owner.inserted
      ? owner.reviewAfter
      : owner.reviewAfter + review - owner.reviewBefore;
  };

  return { afterMap, groups };
};

/**
 * Each plain token goes to the review token the fold maps it to; review
 * content with no plain counterpart reads as inserted, and a plain token with
 * no single counterpart as replaced.
 */
const correspondence = (
  plain: DocumentIndex,
  review: DocumentIndex,
  map: PosMap
) => {
  const sections: number[] = [];
  const data: SectionData[] = [];
  let reviewAt = 0;
  let kept = 0;
  const replace = (removed: number, to: number) => {
    if (kept > 0) {
      sections.push(kept, -1);
      data.push(null);
      kept = 0;
    }

    const slice = review.slice(reviewAt, to);

    sections.push(removed, slice.length);
    data.push(slice);
    reviewAt = to;
  };

  for (let position = 0; position < plain.length; position += 1) {
    const from = map(position, 1, false);
    const to = map(position + 1, -1);

    if (to - from === 1 && from >= reviewAt) {
      if (from > reviewAt) replace(0, from);
      kept += 1;
      reviewAt = from + 1;
    } else {
      replace(1, Math.max(reviewAt, to));
    }
  }
  if (reviewAt < review.length) replace(0, review.length);
  if (kept > 0) {
    sections.push(kept, -1);
    data.push(null);
  }

  return RootChange.fromSections(sections, data);
};

const groupsChange = (groups: readonly Group[]) => {
  const sections: number[] = [];
  const data: SectionData[] = [];

  for (const group of groups) {
    if (group.kind === 'kept') {
      sections.push(group.length, group.data ? -2 : -1);
      data.push(group.data);
    } else {
      sections.push(group.removed, group.slice.length);
      data.push(group.slice);
    }
  }

  return RootChange.fromSections(sections, data);
};

// A section that keeps its tokens, `-1` as they were and `-2` with new
// properties, adds no leaf, so a canonical step that also writes a generated
// value onto a node still records the empty leaves it adds.
const keepsTokens = (added: number) => added === -1 || added === -2;

const insertsEmptyLeaves = (change: RootChange) => {
  let inserted = false;

  for (let pair = 0; pair < change.data.length; pair += 1) {
    const length = change.sections[pair * 2];
    const added = change.sections[pair * 2 + 1];

    if (keepsTokens(added)) continue;
    const data = change.data[pair];

    if (length !== 0 || !(data instanceof PreparedTokenSlice)) return false;
    if (data.tokens.length % 2 !== 0) return false;
    for (let at = 0; at < data.tokens.length; at += 2) {
      const open = data.tokens[at];
      const close = data.tokens[at + 1];

      if (
        open.kind !== 'open' ||
        open.nodeKind !== 'text' ||
        close.kind !== 'close' ||
        close.nodeKind !== 'text'
      ) {
        return false;
      }
    }
    inserted ||= data.length > 0;
  }

  return inserted;
};

/**
 * For a canonical step that only inserts empty text leaves, each inserted
 * leaf on a line the stored document holds childless, with its frame span
 * and the stored position it lands at. Enter at a line's end moves the
 * frame's empty leaf to the new line and the step refills the old one, while
 * the stored split keeps the stored leaf on the old line, so the first leaf
 * after each refilled line is checked too.
 */
const emptyLeavesOf = (
  change: RootChange,
  frame: DocumentIndex,
  stored: DocumentIndex,
  toStored: PosMap
) => {
  if (!insertsEmptyLeaves(change)) return [];

  const leaves: Array<
    Readonly<{
      from: number;
      slice: PreparedTokenSlice;
      stored: number;
      to: number;
    }>
  > = [];
  const lineOf = (position: number) =>
    getDefined(
      frame
        .openContextAt(position)
        .findLast((entry) => entry.kind === 'element')
    );
  const record = (position: number) => {
    const leaf = frame.textAt(position);

    if (!leaf || leaf.contentFrom !== leaf.contentTo) return;
    const target = stored.nodeStartingAt(
      toStored(lineOf(leaf.from).from, 1, false)
    );

    if (
      target?.kind === 'element' &&
      target.contentFrom === target.contentTo &&
      !leaves.some((entry) => entry.stored === target.contentFrom)
    ) {
      leaves.push({
        from: leaf.from,
        slice: frame.nodeSlice(leaf.path),
        stored: target.contentFrom,
        to: leaf.to,
      });
    }
  };

  let position = 0;

  for (let index = 0; index < change.sections.length; index += 2) {
    const length = change.sections[index];
    const added = change.sections[index + 1];

    if (keepsTokens(added)) {
      position += length;
      continue;
    }
    for (let at = position; at < position + added; at += 2) {
      record(at + 1);

      const next = frame.pointAt(lineOf(at).to, 1);

      if (next) record(frame.positionAt(next));
    }
    position += added;
  }

  return leaves;
};

const advanceBreaks = (
  breaks: readonly ProjectionBreak[],
  frame: RootChange,
  stored: RootChange
) =>
  breaks
    .map(({ after, at, before }) => ({
      after: getDefined(stored.mapPos(after, 1)),
      at: getDefined(frame.mapPos(at, 1)),
      before: getDefined(stored.mapPos(before, -1)),
    }))
    .filter(({ after, before }) => after !== before);

/**
 * The stretch of a root's frame, in its coordinates before the steps, that the
 * steps change. A step crosses only a break inside it.
 */
const changedStretch = (changes: readonly RootChange[]) => {
  let from = Infinity;
  let to = -Infinity;

  for (const { back, inserted, length, position } of framedSections(changes)) {
    if (inserted !== -1) {
      from = Math.min(from, back(position, -1));
      to = Math.max(to, back(position + length, 1));
    }
  }

  return from <= to ? { from, to } : null;
};

const isLine = (
  index: DocumentIndex,
  entry: ResolvedTokenEntry,
  isInline: RecorderOptions['isInline']
) => {
  if (entry.kind !== 'element') return false;
  const node = index.node(entry.path);

  return isTextBlock(node) && !isInline(node);
};

const lineAround = (
  index: DocumentIndex,
  at: number,
  assoc: -1 | 1,
  isInline: RecorderOptions['isInline']
) => {
  const point = index.pointAt(at, assoc);

  return (
    point &&
    index
      .openContextAt(index.positionAt(point))
      .findLast((entry) => isLine(index, entry, isInline))
  );
};

// The context also lists a node that only starts or ends at the position.
const enclosingAt = (index: DocumentIndex, position: number) =>
  index
    .openContextAt(position)
    .filter((entry) => entry.from < position && position < entry.to);

const lineHolding = (
  index: DocumentIndex,
  position: number,
  isInline: RecorderOptions['isInline']
) =>
  enclosingAt(index, position).findLast((entry) =>
    isLine(index, entry, isInline)
  );

const writtenAddedLine = (
  change: RootChange,
  frame: DocumentIndex,
  earlier: RootChange | null,
  added: (position: number) => Readonly<{ from: number; to: number }> | null,
  isInline: RecorderOptions['isInline']
) => {
  const stretch = changedStretch([change]);
  const line = stretch && lineHolding(frame, stretch.from, isInline);

  if (!line || stretch.from <= line.from || stretch.to >= line.to) {
    return change;
  }

  const back = (position: number, assoc: -1 | 1) =>
    earlier
      ? getDefined(mapRootChangePositionBackward(earlier, position, assoc))
      : position;
  const span = added(back(line.from + 1, 1));

  if (!span || span.from > back(line.from, -1) || back(line.to, 1) > span.to) {
    return change;
  }

  const after = change.apply(frame);

  return RootChange.create(frame, {
    from: line.from,
    insert: after.slice(line.from, line.to + after.length - frame.length),
    to: line.to,
  });
};

const lineClosedAt = (
  index: DocumentIndex,
  position: number,
  slice: PreparedTokenSlice,
  isInline: RecorderOptions['isInline']
) => {
  const open = enclosingAt(index, position);
  let depth = 0;

  for (const token of slice.tokens) {
    if (token.kind === 'open') depth += 1;
    if (token.kind !== 'close') continue;
    if (depth > 0) {
      depth -= 1;
      continue;
    }

    const closed = open.pop();

    if (closed && isLine(index, closed, isInline)) return closed;
  }

  return undefined;
};

type SubStep = Readonly<{
  change: RootChange;
  movedChildren?: PreparedTokenSlice;
  role: 'landing' | 'source' | null;
}>;

const joinsLines = (tokens: readonly JsonToken[]) => {
  const opensElement: boolean[] = [];
  let closesOuter = false;

  for (const token of tokens) {
    if (token.kind === 'open') opensElement.push(token.nodeKind === 'element');
    else if (token.kind === 'close') {
      if (opensElement.length > 0) opensElement.pop();
      else closesOuter ||= token.nodeKind === 'element';
    }
  }

  return closesOuter && opensElement.includes(true);
};

type StruckGridWrite = 'nothing' | 'other' | 'struck-parts';

const judgeStruckGridWrite = (
  step: RootChange,
  frame: DocumentIndex,
  stored: DocumentIndex,
  toStored: (position: number, assoc: -1 | 1) => number,
  holdsGridParts: (node: JsonNode) => boolean,
  changeId: string,
  moves: boolean
): StruckGridWrite => {
  const strikingChanges = (range: IndexedNodeRange) =>
    range.kind === 'element'
      ? readMembers(stored.node(range.path)).flatMap((member) =>
          member.kind === 'delete' && !isEditingChange(member.change)
            ? [member.change]
            : []
        )
      : [];
  const struckByOtherChange = (range: IndexedNodeRange) =>
    strikingChanges(range).some((change) => change !== changeId);
  const struckByThisChange = (range: IndexedNodeRange) =>
    strikingChanges(range).includes(changeId);
  const struckPart = (range: IndexedNodeRange) =>
    struckByOtherChange(range) && holdsGridParts(stored.node(range.path));
  const struckAround = (from: number, to: number) =>
    stored
      .openContextAt(from)
      .some((range) => range.from < from && to < range.to && struckPart(range));
  const removesOnlyStruckParts = (from: number, to: number) => {
    let at = from;

    while (at < to) {
      const removed = stored.nodeStartingAt(at);

      if (!removed || removed.to > to || !struckPart(removed)) return false;
      at = removed.to;
    }
    return at > from;
  };
  let position = 0;
  let takesStruckParts = false;
  let writesOther = false;

  for (let pair = 0; pair < step.data.length; pair += 1) {
    const length = step.sections[pair * 2];
    const inserted = step.sections[pair * 2 + 1];

    if (inserted < 0 || (length === 0 && inserted === 0)) {
      position += length;
      continue;
    }

    const start = toStored(position, 1);
    const end = toStored(position + length, -1);
    const from = Math.min(start, end);
    const to = Math.max(start, end);

    if (
      length === 0
        ? struckAround(from, to)
        : struckAround(from, from) || struckAround(to, to)
    ) {
      throw unrepresentableFor('grid');
    }
    if (
      length > 0 &&
      joinsLines(frame.slice(position, position + length).tokens)
    ) {
      const taken: IndexedNodeRange[] = [];

      for (const range of stored.nodeRangesTouching(from, to)) {
        if (range.from < from || range.to > to) continue;
        if (struckByThisChange(range)) taken.push(range);
        if (
          struckPart(range) &&
          !taken.some(
            (around) => around.from <= range.from && range.to <= around.to
          )
        ) {
          throw unrepresentableFor('grid');
        }
      }
    } else if (
      length > 0 &&
      !(moves && isEditingChange(changeId)) &&
      removesOnlyStruckParts(from, to)
    ) {
      if (moves) throw unrepresentableFor('grid');
      takesStruckParts = true;
      position += length;
      continue;
    }
    writesOther = true;
    position += length;
  }

  if (writesOther) return 'other';

  return takesStruckParts ? 'struck-parts' : 'nothing';
};

/**
 * Splits a frame step that crosses a break into sub-steps that each map in
 * stored order, or returns null when it crosses none. It keeps a text
 * insertion at a break whole, cuts a text removal or property change inside
 * one line at each break, and lowers a merge of two lines to removals around
 * a move of the right line's children to the left line's end. It throws on
 * any other crossing, on a merge whose right line holds a break after the
 * merge point, and on a step that breaks a line after a break inside that
 * line even when the step crosses no break.
 */
const lowerAcrossBreaks = (
  step: RootChange,
  breaks: readonly ProjectionBreak[],
  frame: DocumentIndex,
  isInline: RecorderOptions['isInline']
): SubStep[] | null => {
  if (breaks.length === 0) return null;

  const crossing = (from: number, to: number) => (edge: ProjectionBreak) =>
    from === to ? edge.at === from : from < edge.at && edge.at < to;
  const sections: Array<{
    from: number;
    to: number;
    added: number;
    data: SectionData;
  }> = [];
  let position = 0;
  let crosses = false;

  for (let pair = 0; pair < step.data.length; pair += 1) {
    const length = step.sections[pair * 2];
    const added = step.sections[pair * 2 + 1];
    const data = step.data[pair];

    if (added !== -1) {
      sections.push({ from: position, to: position + length, added, data });
      crosses ||= breaks.some(crossing(position, position + length));

      const line =
        data instanceof PreparedTokenSlice &&
        lineClosedAt(frame, position, data, isInline);

      // The new line would land after the lines a pending join puts between
      // its line's stored halves, not where the frame shows it.
      if (
        line &&
        breaks.some(({ at }) => line.contentFrom <= at && at < position)
      ) {
        throw unrepresentableFor('reordered');
      }
    }
    position += length;
  }
  if (!crosses) return null;

  const result: SubStep[] = [];
  let index = frame;
  let edges = breaks;
  const emit = (
    from: number,
    to: number,
    added: number,
    data: SectionData,
    role: SubStep['role'] = null,
    movedChildren?: PreparedTokenSlice
  ) => {
    const change = RootChange.fromSections(
      [from, -1, to - from, added, index.length - to, -1],
      [null, data, null]
    );

    result.push(
      movedChildren ? { change, movedChildren, role } : { change, role }
    );
    index = change.apply(index);
    edges = edges.map((edge) => ({
      ...edge,
      at: getDefined(change.mapPos(edge.at, 1)),
    }));
    return change;
  };
  const remove = (from: number, to: number, role: SubStep['role'] = null) => {
    const cuts = [
      from,
      ...edges.filter(({ at }) => from < at && at < to).map(({ at }) => at),
      to,
    ];

    for (let at = cuts.length - 2; at >= 0; at -= 1) {
      if (cuts[at] < cuts[at + 1]) {
        emit(cuts[at], cuts[at + 1], 0, PreparedTokenSlice.empty, role);
      }
    }
  };

  const lineAt = (at: number, assoc: -1 | 1) =>
    lineAround(index, at, assoc, isInline);

  const isBalancedWholeBlocks = (at: number, slice: PreparedTokenSlice) => {
    if (slice.length === 0 || !index.childBoundaryAt(at)) return false;

    let depth = 0;

    for (const token of slice.tokens) {
      if (token.kind === 'open') {
        if (
          depth === 0 &&
          (token.nodeKind !== 'element' || isInline(token.props))
        ) {
          return false;
        }
        depth += 1;
      } else if (token.kind === 'close') {
        depth -= 1;
        if (depth < 0) return false;
      } else if (depth === 0) {
        return false;
      }
    }

    return depth === 0;
  };

  for (const { from, to, added, data } of sections.reverse()) {
    const hits = edges.filter(crossing(from, to));
    const inserted =
      data instanceof PreparedTokenSlice ? data : PreparedTokenSlice.empty;

    if (
      hits.length === 0 ||
      (from === to &&
        (inserted.tokens.every((token) => token.kind === 'text') ||
          (hits.every((edge) => edge.before + 4 < edge.after) &&
            isBalancedWholeBlocks(from, inserted))))
    ) {
      emit(from, to, added, data);
      continue;
    }
    const removed = index.slice(from, to).tokens;
    const line = lineAt(from, 1);
    const onlyText = removed.every(
      (token) => token.kind === 'text' || token.nodeKind === 'text'
    );

    if (
      from < to &&
      (added === 0 || added === -2) &&
      onlyText &&
      line &&
      line.from === lineAt(to, -1)?.from
    ) {
      const cuts = [from, ...hits.map(({ at }) => at), to];

      for (let at = cuts.length - 2; at >= 0; at -= 1) {
        emit(cuts[at], cuts[at + 1], added, data);
      }
      continue;
    }
    const left = lineAt(from, -1);
    const right = lineAt(to, 1);

    if (
      added !== 0 ||
      !left ||
      !right ||
      left.from >= right.from ||
      from < left.contentFrom ||
      from > left.contentTo ||
      to < right.contentFrom ||
      to > right.contentTo
    ) {
      throw unrepresentableFor('crosses');
    }
    if (edges.some(({ at }) => to < at && at <= right.contentTo)) {
      throw unrepresentableFor('crosses');
    }

    remove(right.contentFrom, to);
    remove(left.to, right.from);
    const rightAt = lineAt(left.to, 1);

    if (!rightAt) throw unrepresentableFor('crosses');
    const children = index.slice(rightAt.contentFrom, rightAt.contentTo);
    const landing = emit(
      left.contentTo,
      left.contentTo,
      children.length,
      children,
      'landing',
      children
    );
    const sourceFrom = getDefined(landing.mapPos(rightAt.from, 1));
    const sourceTo = getDefined(landing.mapPos(rightAt.to, 1));

    remove(sourceFrom, sourceTo, 'source');
    remove(from, left.contentTo);
  }

  return result;
};

/**
 * Where a composition commit's claimed write lands in the review draft: at
 * the commit's stored place, in the props of the leaf the command wrote, when
 * the command wrote into the element that shows that place. Hidden struck
 * text gives the frame's write position several stored places, and only the
 * stored one keeps the word where the person saw it.
 */
const compositionLanding = (
  input: AuthoredRecordInput,
  fold: RootFold,
  root: string,
  change: RootChange,
  written: DocumentIndex | null
) => {
  const { composition, projection } = input;

  if (composition?.root !== root || !projection || !written) return null;
  const stretch = changedStretch([change]);

  if (!stretch) return null;
  const holderAt = (position: number | null) =>
    position === null
      ? undefined
      : getDefined(projection.indexes.get(root))
          .openContextAt(position)
          .findLast(
            (entry) =>
              entry.kind === 'element' &&
              entry.contentFrom <= position &&
              position <= entry.contentTo
          )?.path;
  // A struck line joined into the line before it still shows its end, as the
  // end of the line it joins, which then holds the line's places.
  const joinedInto = () => {
    const { to } = valueRootIndex(input.before, root).nodeRange(
      composition.element
    );
    const end = projection.map.toProjected(root, to - 1, 'forward');

    return end === projection.map.toProjected(root, to, 'forward')
      ? undefined
      : holderAt(end);
  };
  const element =
    projection.map.nodePath(root, composition.element) ?? joinedInto();
  const holder = holderAt(
    fold.frameChange
      ? getDefined(
          mapRootChangePositionBackward(fold.frameChange, stretch.from, -1)
        )
      : stretch.from
  );

  if (!element || !holder || !jsonEqual(holder, element)) return null;
  const point = written.pointAt(getDefined(change.mapPos(stretch.from, -1)), 1);
  const { [AUTHORED_MARKS_KEY]: _marks, ...leaf } = point
    ? propsOf(written.node(point.path))
    : {};

  return {
    at: stretch.from,
    leaf: point ? leaf : null,
    place: fold.composed
      ? getDefined(fold.composed.mapPos(composition.position, 1))
      : composition.position,
  };
};

type RootFold = {
  breaks: readonly ProjectionBreak[];
  composed: RootChange | null;
  facts: RootFacts;
  frameChange: RootChange | null;
  frameIndex: DocumentIndex | null;
  index: DocumentIndex;
  leftward: boolean;
  map: PosMap;
  created: boolean;
  touched: boolean;
};

const applyReusingStep = (
  step: DraftStep,
  root: string,
  index: DocumentIndex,
  change: RootChange
) => {
  const written = getInternalDocumentRootChange(step.change, root);

  return index === step.indexedBefore.get(root) &&
    written &&
    change.sameAs(written)
    ? getDefined(step.indexedAfter.get(root))
    : change.apply(index);
};

type NonFormatMarkKind = Exclude<AuthoredMark['kind'], 'format'>;
type MarkForKind<K extends NonFormatMarkKind> = Extract<
  AuthoredMark,
  { cut?: undefined; kind: K }
>;
type MarkOf = <K extends NonFormatMarkKind>(kind: K) => MarkForKind<K>;

class MixedMovesError extends Error {
  override name = 'MixedMovesError';
}

const recordSteps = (
  input: AuthoredRecordInput,
  reading: 'lookAlike' | 'written',
  allowStoredMoves: boolean
): AuthoredRecordResult => {
  const facts = factsOf(input.before);
  const changeId = input.forcedChangeId ?? input.changeId;
  const inc = input.inc ?? undefined;
  const own = incarnationOf({ at: input.now, change: changeId, inc });
  const isOwn = (mark: AuthoredMark) =>
    input.forcedChangeId
      ? incarnationOf(mark) === own
      : mark.author === input.writer;
  const ownInsertion = (node: JsonNode) => {
    const inserted = innermostInsert(input.dependencies.marks(node));

    return inserted !== undefined && isOwn(inserted);
  };
  const sameUpdateInsertion = (node: JsonNode) => {
    const inserted = innermostInsert(input.dependencies.marks(node));

    return inserted !== undefined && incarnationOf(inserted) === own;
  };
  const base = {
    at: input.now,
    author: input.writer,
    change: changeId,
    ...(inc === undefined ? {} : { inc }),
  };
  const markOf: MarkOf = <K extends NonFormatMarkKind>(kind: K) =>
    ({ ...base, kind }) as MarkForKind<K>;
  const folds = new Map<string, RootFold>();
  let exactPlain = !input.projection;
  let writtenPlain = true;
  const ownedRootsOf = (props: Props) => input.ownedRoots?.(props) ?? [];
  const doubled = new Map<string, Set<string>>();
  const keepsMergedSource = !isEditingChange(changeId);
  const doubledIn = (root: string) => {
    let roots = doubled.get(root);

    if (!roots) {
      roots = new Set();
      doubled.set(root, roots);
    }

    return roots;
  };
  const holdsWithdrawal = (props: Props): boolean =>
    ownedRootsOf(props).some(({ root }) => {
      if (!input.deleteRoots.has(root) && !input.followed.has(root)) {
        return false;
      }
      const index =
        folds.get(root)?.index ??
        (readNamedRootChildren(input.before.roots, root)
          ? valueRootIndex(input.before, root)
          : null);
      const holds = (nodes: readonly JsonNode[]): boolean =>
        nodes.some(
          (node) =>
            !ownInsertion(node) ||
            (node.children !== undefined &&
              (holdsWithdrawal(propsOf(node)) || holds(node.children)))
        );

      return index !== null && holds(index.value);
    });
  const canStoreMoves =
    allowStoredMoves &&
    isEditingChange(changeId) &&
    input.createRoots.size === 0 &&
    input.deleteRoots.size === 0 &&
    input.followed.size === 0 &&
    input.steps.every(
      (step) => step.origin === 'move' && step.facts.kind === 'recorded'
    );
  let storesMoves = canStoreMoves;
  let storedAnyMove = false;
  let factsLost = !canStoreMoves;
  const foldOf = (root: string) => {
    let fold = folds.get(root);

    if (!fold) {
      const created = input.createRoots.has(root);

      fold = {
        breaks: [],
        composed: null,
        facts: NO_ROOT_FACTS,
        frameChange: null,
        frameIndex: null,
        index: created
          ? DocumentIndex.fromValue([])
          : valueRootIndex(input.before, root),
        leftward: true,
        map: identity,
        created,
        touched: false,
      };
      folds.set(root, fold);
    }

    return fold;
  };
  const storedIndexes = new Map<string, DocumentIndex | null>();
  const carried =
    input.schema &&
    carriedJudge({
      before: (root) => {
        if (!storedIndexes.has(root)) {
          storedIndexes.set(
            root,
            input.createRoots.has(root)
              ? null
              : valueRootIndex(input.before, root)
          );
        }

        return storedIndexes.get(root) ?? null;
      },
      dependencies: input.dependencies,
      editing: isEditingChange(changeId),
      isOwn,
      projection: input.projection,
      schema: input.schema,
      standing: input.standing,
      writer: { ...base, commitWriteId: input.commitWriteId, isOwn },
    });
  const mintedMoveIds = new Set<string>();
  const composeFrame = (fold: RootFold, change: RootChange) =>
    fold.frameChange ? fold.frameChange.compose(change) : change;
  const foldIn = (
    fold: RootFold,
    change: RootChange | null,
    reusing?: Readonly<{ root: string; step: DraftStep }>,
    moveFacts?: RootFacts | null
  ) => {
    if (!change) return;
    if (!factsLost) {
      const nextFacts = moveFacts ?? NO_ROOT_FACTS;

      if (!fold.composed) fold.facts = nextFacts;
      else if (nextFacts !== NO_ROOT_FACTS || !changesOnlyProperties(change)) {
        fold.facts = composeRoot(fold.composed, fold.facts, change, nextFacts);
      }
    }
    fold.index = reusing
      ? applyReusingStep(reusing.step, reusing.root, fold.index, change)
      : change.apply(fold.index);
    fold.composed = fold.composed ? fold.composed.compose(change) : change;
  };

  // Editing drops a unique value a retype cannot keep, as a plain editor does,
  // so only Suggesting replaces an element whose retype crosses a unique target.
  const replaces = (from: Props, to: Props) =>
    (!isEditingChange(changeId) &&
      typeof from.type === 'string' &&
      typeof to.type === 'string' &&
      from.type !== to.type &&
      input.crossesUnique(from.type, to.type)) ||
    (input.followed.size > 0 &&
      ownedRootsOf(from).some(
        ({ root }) =>
          input.followed.has(root) &&
          !ownedRootsOf(to).some((kept) => kept.root === root)
      ));
  const loweredRoots = new Set<string>();

  const stepChanges = input.steps.map((step) => ({
    changes: [...getInternalDocumentChangeEntries(step.change)].flatMap(
      ([root, written]) => {
        if (input.followed.has(root)) return [];
        const plain = getDefined(step.indexedBefore.get(root));
        const fitAlone =
          reading === 'written' &&
          step.fit?.lookAlike !== undefined &&
          changesAlone(input.steps, step, root);
        const after = getDefined(step.indexedAfter.get(root));
        const aligned = fitAlone
          ? !isEditingChange(changeId) &&
            marksCannotHoldKeptRuns(written, plain, after)
            ? RootChange.betweenWhole(plain, after)
            : written
          : step.origin === 'slice'
            ? (step.fit?.lookAlike ?? written).alignOpens(plain, bothUnclaimed)
            : written;
        const starts = new Set<number>();

        const rootChange = replaceRetyped(
          aligned,
          plain,
          replaces,
          ownedRootsOf,
          () => doubledIn(root),
          (start) => {
            loweredRoots.add(root);
            starts.add(start);
          }
        );

        return [
          [
            root,
            rootChange,
            starts,
            fitAlone && rootChange === aligned,
          ] as const,
        ];
      }
    ),
    step,
  }));

  if (input.projection) {
    const { indexes, map } = input.projection;

    for (const root of map.roots) {
      const fold = foldOf(root);
      const toStored = (position: number, assoc: -1 | 1) =>
        getDefined(map.toStored(root, position, assoc));
      const toProjected = (
        position: number,
        association: 'backward' | 'forward' = 'forward'
      ) => getDefined(map.toProjected(root, position, association));
      const storedIndex = fold.index;
      const caretAt =
        input.selectionBefore?.root === root
          ? input.selectionBefore.position
          : null;
      // Where the projection hid every letter of a leaf, the accepted leaf is
      // empty and both its edges sit at the caret, so in Suggesting a write at
      // its far edge, such as Enter's split, takes the stored edge on the
      // caret's side.
      const far =
        caretAt === null
          ? null
          : farEdge(toProjected, toStored, storedIndex, caretAt);

      const rootChanges = stepChanges.flatMap(({ changes }) =>
        changes.flatMap(([changed, change]) =>
          changed === root ? [change] : []
        )
      );
      const stretch = changedStretch(rootChanges);

      const frame = getDefined(indexes.get(root));

      let removed: readonly Span[] | undefined;
      const removedInFrame = () =>
        (removed ??= firstFrameRemovals(rootChanges));
      let caretRunEmptied: boolean | undefined;
      const emptiesCaretRun = (at: number) => {
        if (caretRunEmptied === undefined) {
          const line = lineHolding(storedIndex, at, input.isInline);

          caretRunEmptied =
            line !== undefined &&
            emptiesRunThatShowed(
              removedInFrame(),
              toProjected,
              storedIndex,
              inlineRunAt(storedIndex, line, at, input.isInline),
              input.isInline
            );
        }

        return caretRunEmptied;
      };
      const emptiedUpToHiddenEdges = (
        at: number,
        position: number,
        before: number,
        other: number
      ) => {
        const from = toProjected(at);
        const [low, high] =
          from < position ? [from, position] : [position, from];

        if (
          low === high ||
          !removedInFrame().some(
            (range) => range.from <= low && high <= range.to
          )
        ) {
          return false;
        }

        const between = map.projectRange(
          root,
          Math.min(before, other),
          Math.max(before, other)
        );

        return between?.kind === 'placed' && between.from === between.to;
      };

      fold.frameIndex = frame;
      // A step that breaks a line is refused after a break earlier in that
      // line, and a merge moves the rest of the line it ends in, so the read
      // covers the lines that hold the stretch's ends.
      fold.breaks = stretch
        ? map.breaks(
            root,
            lineHolding(frame, stretch.from, input.isInline)?.contentFrom ??
              stretch.from,
            lineHolding(frame, stretch.to, input.isInline)?.contentTo ??
              stretch.to
          )
        : [];
      fold.map = (position, assoc, caret) => {
        if (far && caret !== false && position === far.position) {
          return far.stored;
        }

        const before = toStored(position, assoc);

        if (caret === false) return before;

        const other = toStored(position, assoc < 0 ? 1 : -1);

        // A caret inside content the projection put in place of stored content,
        // such as the line completion gives a container whose lines are all
        // struck, takes the opposite stored edge, from which its association
        // reads into the content it replaced, so the next letter lands there
        // again.
        if (map.added(root, position)) return other;

        // The projection hides content, so where it removed some, a position has
        // a stored edge on each side; a caret at one edge picks it, so the next
        // letter lands on the line the caret shows.
        const keepsCaretEdge =
          caretAt !== null &&
          before !== caretAt &&
          other === caretAt &&
          !(caret === true && emptiesCaretRun(caretAt));

        if (keepsCaretEdge) return caretAt;

        const cameFromPastOther =
          caret === true &&
          caretAt !== null &&
          before !== other &&
          (before < other ? caretAt > other : caretAt < other);

        return cameFromPastOther &&
          emptiedUpToHiddenEdges(caretAt, position, before, other)
          ? other
          : before;
      };
    }
  }

  let removesStruckParts = false;
  let writesOther = false;
  let recordedStrike: RecordedTextStrike | 'invalid' | null =
    !isEditingChange(changeId) &&
    input.createRoots.size === 0 &&
    input.deleteRoots.size === 0 &&
    input.followed.size === 0 &&
    input.selectionBefore !== null
      ? null
      : 'invalid';

  const hasMultiStepJoinAndRemove =
    stepChanges.some(({ step }) => step.origin === 'merge') &&
    stepChanges.some(
      ({ step }) => step.origin === 'remove-node' || step.origin === 'replace'
    );
  const slottedRootCache = new Map<string, boolean>();
  const rootHasPrefixSlots = (root: string): boolean => {
    const cached = slottedRootCache.get(root);

    if (cached !== undefined) return cached;

    let result = input.slotted(null, root);

    if (!result && input.schema) {
      for (const type of Object.keys(input.schema.elements)) {
        if (input.slotted(type, root)) {
          result = true;
          break;
        }
      }
    }
    slottedRootCache.set(root, result);

    return result;
  };

  for (let stepIndex = 0; stepIndex < stepChanges.length; stepIndex += 1) {
    const { changes, step } = stepChanges[stepIndex];

    for (const [root, rootChange, retypedStarts, recordsAlone] of changes) {
      const stepMarkOf: MarkOf =
        hasMultiStepJoinAndRemove && rootHasPrefixSlots(root)
          ? <K extends NonFormatMarkKind>(kind: K) =>
              (kind === 'delete' || kind === 'join'
                ? { ...base, kind, seq: stepIndex }
                : { ...base, kind }) as MarkForKind<K>
          : markOf;
      const fold = foldOf(root);

      // The review draft runs its own canonical pass, so canonical
      // construction only moves the plain draft away from it, except for an
      // empty leaf it adds to a line the stored document holds childless,
      // which is recorded so a caret inside that leaf has a stored place.
      if (step.origin === 'canonical') {
        const previous = fold.map;

        if (carried && step.drops) {
          recordedStrike = 'invalid';
          foldIn(
            fold,
            carried.drops(
              root,
              fold.index,
              getDefined(step.indexedBefore.get(root)),
              step.drops,
              (position, assoc) => previous(position, assoc, false)
            )
          );
        }
        const back: PosMap = (position, assoc, caret) =>
          previous(
            getDefined(
              mapRootChangePositionBackward(rootChange, position, assoc)
            ),
            assoc,
            caret
          );
        const frame = fold.frameIndex && rootChange.apply(fold.frameIndex);
        const leaves = frame
          ? emptyLeavesOf(rootChange, frame, fold.index, back)
          : [];
        const recorded = RootChange.create(
          fold.index,
          leaves.map(({ slice, stored }) => ({ from: stored, insert: slice }))
        );

        fold.frameIndex = frame;
        if (frame) fold.frameChange = composeFrame(fold, rootChange);
        fold.breaks = advanceBreaks(fold.breaks, rootChange, recorded);
        if (recorded.empty) {
          fold.map = back;
          continue;
        }
        recordedStrike = 'invalid';
        foldIn(fold, recorded);
        fold.map = (position, assoc, caret) => {
          const leaf = leaves.find(
            ({ from, to }) => from <= position && position <= to
          );

          return leaf
            ? getDefined(recorded.mapPos(leaf.stored, -1)) +
                position -
                leaf.from
            : getDefined(recorded.mapPos(back(position, assoc, caret), assoc));
        };
        continue;
      }

      // A property step maps token by token wherever the frame, or the plain
      // draft, shows each token, so it needs no lowering across breaks.
      const properties = changesOnlyProperties(rootChange);
      const { projection } = input;
      const written =
        fold.frameIndex && projection && !properties
          ? writtenAddedLine(
              rootChange,
              fold.frameIndex,
              fold.frameChange,
              (position) => projection.map.added(root, position),
              input.isInline
            )
          : rootChange;
      if (fold.created) writesOther = true;
      if (!fold.created && step.origin !== 'migration') {
        const toStored = fold.map;
        const frame =
          fold.frameIndex ?? getDefined(step.indexedBefore.get(root));
        const map = (position: number, assoc: -1 | 1) =>
          toStored(position, assoc, false);

        const moves = step.origin === 'move' || step.move?.role === 'source';
        const writes = properties
          ? 'other'
          : judgeStruckGridWrite(
              written,
              frame,
              fold.index,
              map,
              input.gridRoles.holdsParts,
              changeId,
              moves
            );

        removesStruckParts ||= writes === 'struck-parts';
        writesOther ||= writes === 'other';
        if (!isEditingChange(changeId)) {
          refuseUnrecordableGridStep({
            changeId,
            claims: input.dependencies.marks,
            frame,
            frameAfter: applyReusingStep(step, root, frame, written),
            gridRoles: input.gridRoles,
            moves,
            ownInsertion,
            sameUpdateInsertion,
            stored: fold.index,
            toStored: map,
            written,
          });
        }
      }
      const lowered =
        fold.frameIndex && !properties
          ? lowerAcrossBreaks(
              written,
              fold.breaks,
              fold.frameIndex,
              input.isInline
            )
          : null;
      const subSteps = lowered ?? [
        { change: written, role: step.move?.role ?? null },
      ];

      for (const sub of subSteps) {
        if (sub.movedChildren && keepsMergedSource) {
          for (const node of DocumentIndex.fromTokens(sub.movedChildren)
            .value) {
            exclusiveRootsIn(node, ownedRootsOf, doubledIn(root));
          }
        }
        const frameAfter =
          fold.frameIndex &&
          applyReusingStep(step, root, fold.frameIndex, sub.change);
        const landing = step.composition
          ? compositionLanding(input, fold, root, sub.change, frameAfter)
          : null;
        const mapped = fold.map;
        const plainToReview: PosMap = landing
          ? (position, assoc, caret) =>
              position === landing.at
                ? landing.place
                : mapped(position, assoc, caret)
          : mapped;
        const stepToRebase =
          !properties &&
          !fold.frameIndex &&
          !fold.created &&
          step.origin !== 'migration' &&
          step.origin !== 'move' &&
          sub.role === null
            ? splitTailPasteBeforeJoin(
                sub.change,
                fold.index,
                (mark) => mark.kind === 'join' && !isJoinAside(facts, mark)
              )
            : sub.change;
        const { afterMap, groups } = properties
          ? rebaseProperties(
              sub.change,
              plainToReview,
              fold.frameIndex ?? getDefined(step.indexedBefore.get(root)),
              fold.index
            )
          : rebase(stepToRebase, plainToReview, fold.index.length);
        let recorded: RootChange;
        let mapRecorded: PosMap = identity;
        let copies: readonly MovedCopy[] = [];
        let moveFacts: RootFacts | null = null;

        // A migration is not the writer's edit, and a created root is never
        // pending, so both apply as written.
        if (fold.created || step.origin === 'migration') {
          recorded = groupsChange(groups);
          recordedStrike = 'invalid';
          exactPlain = false;
        } else {
          const result = new RootRecorder(fold.index, {
            joinAside: (mark) => isJoinAside(facts, mark),
            dependencies: input.dependencies,
            plainToReview,
            changeId,
            composedLeaf: landing?.leaf ?? null,
            createTagId: input.createTagId,
            emptyTextKeeps: (key, value, parents) =>
              input.emptyTextKeeps(key, value, parents, root),
            findsEnclosures: !recordsAlone,
            framed: input.projection !== undefined,
            fill: (site) => input.fill(site, root),
            frameIndex: fold.frameIndex,
            holds: (parent, child) => input.holds(parent, child, root),
            holdsGridParts: input.gridRoles.holdsParts,
            holdsWithdrawal,
            isInline: input.isInline,
            isOwn,
            keepsOnSplit: (split) => input.keepsOnSplit(split, root),
            slotted: (type) => input.slotted(type, root),
            declaredIn: (element, ancestors) =>
              input.declaredIn(element, ancestors, root),
            splitKeepsIn: (source, continuation, place) =>
              input.splitKeepsIn(source, continuation, place, root),
            joinCompares: input.joinCompares,
            leftward: fold.leftward,
            markOf: stepMarkOf,
            moveRole: sub.role,
            oneText: input.oneText ?? (() => false),
            origin: step.origin,
            onMintMoveId: (id) => mintedMoveIds.add(id),
            pairMove: !step.internalMove,
            standing: input.standing,
            commitWriteId: input.commitWriteId,
            selectionBefore:
              !fold.touched && input.selectionBefore?.root === root
                ? input.selectionBefore.position
                : null,
            source: step.source,
            storesMoves,
            holdsUnique: input.holdsUnique,
            direct: input.direct,
            unique: input.unique,
          }).record(groups);

          recorded = result.change;
          mapRecorded = result.mapPosition;
          ({ copies } = result);
          moveFacts = result.facts;
          fold.leftward = result.leftward;
          writtenPlain &&= result.writtenPlain;
          exactPlain &&=
            result.exactPlain &&
            landing === null &&
            stepToRebase === sub.change &&
            !properties &&
            copies.length === 0 &&
            retypedStarts.size === 0;
          if (
            recordedStrike === null &&
            result.textStrike &&
            retypedStarts.size === 0 &&
            subSteps.length === 1 &&
            copies.length === 0 &&
            input.selectionBefore?.root === root
          ) {
            const strike = result.textStrike;
            const plainBefore =
              fold.frameIndex ?? getDefined(step.indexedBefore.get(root));
            const plainCaret = input.projection
              ? input.projection.map.toProjected(
                  root,
                  input.selectionBefore.position,
                  'backward'
                )
              : input.selectionBefore.position;
            const onlyTextEdges = (from: number, to: number) =>
              from === to ||
              plainBefore
                .slice(from, to)
                .tokens.every(
                  (token) => token.kind !== 'text' && token.nodeKind === 'text'
                );
            const direction =
              plainCaret === null
                ? null
                : plainCaret >= strike.plainTo &&
                    onlyTextEdges(strike.plainTo, plainCaret)
                  ? 'backward'
                  : plainCaret <= strike.plainFrom &&
                      onlyTextEdges(plainCaret, strike.plainFrom)
                    ? 'forward'
                    : null;

            recordedStrike = direction
              ? {
                  author: strike.author,
                  blockPath: strike.blockPath,
                  change: strike.change,
                  direction,
                  root,
                }
              : 'invalid';
          } else {
            recordedStrike = 'invalid';
          }
        }
        if (storesMoves) {
          if (moveFacts !== null) {
            storedAnyMove = true;
          } else if (storedAnyMove) {
            throw new MixedMovesError(
              'a move recorded as a copy follows a stored move'
            );
          } else {
            storesMoves = false;
            factsLost = true;
          }
        }
        fold.touched = true;
        if (frameAfter) {
          fold.frameIndex = frameAfter;
          fold.frameChange = composeFrame(fold, sub.change);
        }
        const composedBefore = fold.composed;

        foldIn(
          fold,
          recorded.empty ? null : recorded,
          { root, step },
          moveFacts
        );
        if (carried && copies.length > 0) {
          foldIn(
            fold,
            carried.copied(root, fold.index, composedBefore, copies)
          );
        }
        fold.breaks = advanceBreaks(fold.breaks, sub.change, recorded);
        fold.map = (position, assoc, caret) =>
          mapRecorded(afterMap(position, assoc, caret), assoc, caret);
      }
      if (retypedStarts.size > 0) {
        const mapped = fold.map;

        // The plain step kept a retyped node in place, so a point at its start
        // is the start of its new form, not a point beside the content the
        // replacement strikes.
        fold.map = (position, assoc, caret) =>
          mapped(
            position,
            assoc,
            caret !== true && assoc === 1 && retypedStarts.has(position)
              ? false
              : caret
          );
      }
    }
  }

  if (removesStruckParts && !writesOther) throw unrepresentableFor('grid');

  if (carried) {
    for (const [root, fold] of folds) {
      if (!fold.created && fold.composed && !fold.composed.empty) {
        const settled = carried.settle(root, fold.index, fold.composed);

        if (settled && !settled.empty) recordedStrike = 'invalid';
        foldIn(fold, settled);
      }
    }
  }

  for (const [root, roots] of doubled) {
    const owners = new Map<string, number>();
    const count = (nodes: readonly JsonNode[]) => {
      for (const node of nodes) {
        if (node.children === undefined) continue;
        for (const owned of ownedRootsOf(propsOf(node))) {
          if (!roots.has(owned.root)) continue;
          const seen = (owners.get(owned.root) ?? 0) + 1;

          if (seen > 1) {
            throw unrepresentable(
              'Suggesting cannot keep two forms of content that both own one content root.'
            );
          }
          owners.set(owned.root, seen);
        }
        count(node.children);
      }
    };

    count(getDefined(folds.get(root)).index.value);
  }

  if (!isEditingChange(changeId)) {
    const inline = (node: JsonNode | undefined) =>
      node?.children !== undefined && input.isInline(propsOf(node));

    for (const root of loweredRoots) {
      const fits = (type: string | null, nodes: readonly JsonNode[]) => {
        const max = input.maxChildren(type, root);
        const missingTexts =
          nodes.filter(
            (node, index) =>
              inline(node) && (index === 0 || inline(nodes[index - 1]))
          ).length + (inline(nodes.at(-1)) ? 1 : 0);

        if (max !== null && nodes.length + missingTexts > max) {
          throw unrepresentable(
            'Suggesting cannot keep an element beside the element that replaces it where their content admits no more children.'
          );
        }
        for (const node of nodes) {
          if (node.children !== undefined && typeof node.type === 'string') {
            fits(node.type, node.children);
          }
        }
      };

      fits(null, getDefined(folds.get(root)).index.value);
    }
  }

  if (mintedMoveIds.size > 0) {
    const hasDelete = new Set<string>();
    const hasInsert = new Set<string>();

    for (const [root, fold] of folds) {
      if (input.deleteRoots.has(root)) continue;
      for (const token of fold.index.slice(0).tokens) {
        if (token.kind !== 'open') continue;
        for (const member of readMembers(token.props)) {
          if (
            (member.kind === 'delete' || member.kind === 'insert') &&
            member.move !== undefined &&
            mintedMoveIds.has(member.move)
          ) {
            if (member.kind === 'delete') hasDelete.add(member.move);
            else hasInsert.add(member.move);
          }
        }
      }
    }

    const unpaired = new Set<string>();

    for (const id of mintedMoveIds) {
      if (!hasDelete.has(id) || !hasInsert.has(id)) unpaired.add(id);
    }

    if (unpaired.size > 0) {
      for (const [root, fold] of folds) {
        if (input.deleteRoots.has(root)) continue;
        const { offsets, tokens } = fold.index.slice(0);
        const sections: RootChangeSection[] = [];

        for (let i = 0; i < tokens.length; i += 1) {
          const token = tokens[i];

          if (token.kind !== 'open') continue;
          const members = readMembers(token.props);

          if (
            !members.some(
              (member) =>
                (member.kind === 'delete' || member.kind === 'insert') &&
                member.move !== undefined &&
                unpaired.has(member.move)
            )
          ) {
            continue;
          }
          const nextProps = withMembers(
            token.props,
            members.map((member) => {
              if (
                (member.kind === 'delete' || member.kind === 'insert') &&
                member.move !== undefined &&
                unpaired.has(member.move)
              ) {
                const { move: _move, ...rest } = member;

                return rest;
              }

              return member;
            })
          );
          const modifications = semanticPropertyModifications(
            token.props,
            nextProps,
            isMarksKey
          );

          if (modifications.length > 0) {
            sections.push({
              from: offsets[i],
              properties: deltaOf(modifications),
              to: offsets[i] + 1,
            });
          }
        }
        if (sections.length > 0) {
          foldIn(fold, RootChange.create(fold.index, sections));
          recordedStrike = 'invalid';
          exactPlain = false;
        }
      }
    }
  }

  const changes = new Map<string, RootChange>();
  const indexedAfter = new Map<string, DocumentIndex>();
  const told: Array<readonly [string, RootFacts]> = [];

  for (const [root, fold] of folds) {
    if (fold.composed && !fold.composed.empty) {
      changes.set(root, fold.composed);
      if (!factsLost && fold.facts.carries.length > 0) {
        told.push([root, fold.facts]);
      }
    }
    if (!input.deleteRoots.has(root)) indexedAfter.set(root, fold.index);
  }

  if (doubled.size > 0 || loweredRoots.size > 0) recordedStrike = 'invalid';

  return {
    anchorChange: (plainAfter) =>
      createInternalDocumentChange(
        new Map(
          [...folds]
            .filter(
              ([root]) =>
                !input.deleteRoots.has(root) && !input.followed.has(root)
            )
            .map(([root, fold]) => [
              root,
              correspondence(plainAfter(root), fold.index, fold.map),
            ])
        )
      ),
    change: createInternalDocumentChange(changes, {
      createRoots: input.createRoots,
      deleteRoots: input.deleteRoots,
    }),
    ...(told.length > 0 ? { facts: recordedChangeFacts(told) } : {}),
    indexedAfter,
    mapPosition: (root, position, assoc, caret = true) =>
      folds.get(root)?.map(position, assoc, caret) ?? position,
    exactPlain: exactPlain && told.length === 0,
    textStrike: recordedStrike === 'invalid' ? null : recordedStrike,
    writtenPlain,
  };
};

const recordWithFallback = (
  input: AuthoredRecordInput,
  reading: 'lookAlike' | 'written'
) => {
  try {
    return recordSteps(input, reading, true);
  } catch (error) {
    if (!(error instanceof MixedMovesError)) throw error;

    return recordSteps(input, reading, false);
  }
};

export const recordAuthoredSteps = (input: AuthoredRecordInput) => {
  try {
    return recordWithFallback(input, 'written');
  } catch (error) {
    if (!(error instanceof EditorRefusalError)) throw error;
    if (!input.steps.some((step) => step.fit?.lookAlike)) throw error;

    return recordWithFallback(input, 'lookAlike');
  }
};

// A reject can land any write under the tag, since each can stand by landing.
const restoredBy = (tag: FormatTag) => [
  tag.before,
  ...[tag.base, ...(tag.over ?? []).flat().map(({ write }) => write)].flatMap(
    (write) => (write?.kind === 'set' ? [write.value] : [])
  ),
];

const exclusiveRootsIn = (
  node: JsonNode,
  ownedRoots: (props: Props) => readonly OwnedRoot[],
  roots = new Set<string>()
) => {
  if (node.children === undefined) return roots;
  for (const { exclusive, root } of ownedRoots(propsOf(node))) {
    if (exclusive) roots.add(root);
  }
  for (const child of node.children) {
    exclusiveRootsIn(child, ownedRoots, roots);
  }

  return roots;
};

/**
 * A retype the review marks cannot hold as a format change, lowered to a
 * replacement of the node: one whose old and new properties `replaces`, such
 * as a retype that drops a followed root the node owned or one that crosses a
 * unique target. Each step lowers against the plain draft it wrote on, so a
 * later retype of the node replaces the replacement an earlier one inserted.
 */
const replaceRetyped = (
  change: RootChange,
  before: DocumentIndex,
  replaces: (from: Props, to: Props) => boolean,
  ownedRoots: (props: Props) => readonly OwnedRoot[],
  doubled: () => Set<string>,
  lowered: (start: number) => void
): RootChange => {
  let after: DocumentIndex | null = null;
  const replaced: RootChangeSection[] = [];
  let at = 0;
  let covered = 0;

  for (let pair = 0; pair < change.sections.length / 2; pair += 1) {
    const length = change.sections[pair * 2];

    if (change.sections[pair * 2 + 1] !== -2) {
      at += length;
      continue;
    }
    const modifications = change.data[pair] as readonly PropertyModification[];

    for (let offset = 0; offset < length; offset += 1) {
      const from = before.nodeStartingAt(at + offset);

      if (!from) continue;
      const node = before.node(from.path);
      const props = propsOf(node);

      if (!replaces(props, applyPropertyModifications(props, modifications))) {
        continue;
      }
      if (!after) {
        countCoreWork('retypeLoweringApplies');
        after = change.apply(before);
      }
      const mapped = change.mapPos(at + offset, 1);
      const to = mapped === null ? null : after.nodeStartingAt(mapped);

      if (!to) continue;
      const range = after.nodeRange(to.path);

      if (range.from < covered) continue;
      const struck = exclusiveRootsIn(node, ownedRoots);

      for (const root of exclusiveRootsIn(after.node(to.path), ownedRoots)) {
        if (struck.has(root)) doubled().add(root);
      }
      countCoreWork('retypeLowerings');
      lowered(range.from);
      replaced.push({
        from: range.from,
        insert: after.slice(range.from, range.to),
        to: range.to,
      });
      covered = range.to;
    }
    at += length;
  }

  return after === null || replaced.length === 0
    ? change
    : change.compose(RootChange.create(after, replaced));
};

type RecorderOptions = Readonly<{
  joinAside: (mark: AuthoredMark) => boolean;
  dependencies: Dependencies;
  plainToReview: PosMap;
  changeId: string;
  /** The props, without marks, a composition commit's word records with. */
  composedLeaf: Props | null;
  createTagId: () => string;
  emptyTextKeeps: (
    key: string,
    value: unknown,
    parents: readonly Props[]
  ) => boolean;
  findsEnclosures: boolean;
  fill: (site: readonly Props[]) => readonly JsonNode[];
  frameIndex: DocumentIndex | null;
  framed: boolean;
  holds: (parent: Props | null, child: JsonNode) => boolean;
  holdsGridParts: (node: JsonNode) => boolean;
  holdsUnique: (type: string, key: string) => boolean;
  direct?: ReadonlySet<string>;
  holdsWithdrawal: (props: Props) => boolean;
  isInline: (props: Props) => boolean;
  isOwn: (mark: AuthoredMark) => boolean;
  keepsOnSplit: (
    split: SplitContinuation
  ) => (key: string, value: unknown) => boolean;
  slotted: (type: string | null) => boolean;
  declaredIn: (
    element: Props,
    ancestors: readonly Props[]
  ) => ReadonlyMap<string, unknown>;
  splitKeepsIn: (
    source: Props,
    continuation: Props,
    place: SplitPlace
  ) => (key: string, value: unknown) => boolean;
  joinCompares: (key: string) => boolean;
  leftward: boolean;
  markOf: MarkOf;
  moveRole: 'landing' | 'source' | null;
  oneText: (type: string) => boolean;
  origin: DraftStepOrigin;
  onMintMoveId?: (id: string) => void;
  pairMove: boolean;
  selectionBefore: number | null;
  source: DraftStepSource;
  standing: Standing;
  storesMoves: boolean;
  commitWriteId: () => string;
  unique?: ReadonlyMap<string, unknown>;
}>;

type StrikeMode = 'delete' | 'move';

type Span = Readonly<{ from: number; to: number }>;

type MarksOf = (props: unknown) => readonly AuthoredMark[];

const holdsLiveText = (
  index: DocumentIndex,
  marks: MarksOf,
  line: Pick<Context, 'contentFrom' | 'contentTo'>,
  removed: readonly Span[]
) => {
  const gone = (from: number, to: number) =>
    removed.some((span) => span.from <= from && to <= span.to);
  const { offsets, tokens } = index.slice(line.contentFrom, line.contentTo);
  let liveLeaf = false;

  return tokens.some((token, at) => {
    const position = line.contentFrom + offsets[at];

    if (token.kind === 'text') {
      return liveLeaf && !gone(position, position + token.text.length);
    }
    if (token.kind !== 'open') return false;

    const live = !marks(token.props).some((mark) => mark.kind === 'delete');

    if (token.nodeKind === 'text') {
      liveLeaf = live;
      return false;
    }

    return live && !gone(position, position + 1);
  });
};

const emptiesStruckLine = (
  index: DocumentIndex,
  marks: MarksOf,
  line: Pick<Context, 'contentFrom' | 'contentTo' | 'path' | 'props'>,
  from: number,
  to: number
) =>
  to <= line.contentTo &&
  marks(line.props).some((mark) => mark.kind === 'delete') &&
  isTextBlock(index.node(line.path)) &&
  holdsLiveText(index, marks, line, [{ from, to: from }]) &&
  !holdsLiveText(index, marks, line, [{ from, to }]);

export const emptiedStruckLine = (
  index: DocumentIndex,
  marks: MarksOf,
  from: number,
  to: number
): Span | null => {
  const entry = index
    .openContextAt(from)
    .findLast(
      (each) =>
        each.kind === 'element' &&
        each.contentFrom <= from &&
        from <= each.contentTo
    );

  return entry &&
    emptiesStruckLine(
      index,
      marks,
      { ...entry, props: propsOf(index.node(entry.path)) },
      from,
      to
    )
    ? { from: entry.contentFrom, to: entry.contentTo }
    : null;
};

class RootRecorder {
  private readonly copies: Array<
    Readonly<{
      at: number;
      from: number;
      offset: number;
      stored?: true;
      to: number;
    }>
  > = [];
  private readonly ops: Op[] = [];
  private readonly propsWrittenAtStart = new Map<number, Props>();
  private readonly pieces: Piece[] = [];
  private readonly freshened = new WeakSet<Op>();
  private readonly splitHalves = new WeakSet<JsonToken>();
  private readonly movedFrom: Span[] = [];
  private joinIndex: Readonly<{
    followed: ReadonlySet<string>;
    holders: ReadonlyMap<string, number>;
  }> | null = null;
  private readonly framedRemovals: Array<
    Span & Readonly<{ contexts: readonly Context[] }>
  > = [];
  private readonly keptLines: Array<
    Readonly<{
      at: number;
      contentFrom: number;
      contentTo: number;
      from: number;
      inside: number;
    }>
  > = [];
  private readonly index: DocumentIndex;
  private readonly options: RecorderOptions;
  private activeTextStrike: Readonly<{
    plainFrom: number;
    plainTo: number;
  }> | null = null;
  private textStrike: Readonly<{
    author: string;
    blockPath: readonly number[];
    change: string;
    plainFrom: number;
    plainTo: number;
  }> | null = null;
  private withdrawsWrap = false;

  constructor(index: DocumentIndex, options: RecorderOptions) {
    this.index = index;
    this.options = options;
  }

  private marks(props: unknown) {
    return this.options.dependencies.marks(props);
  }

  private get isEditing() {
    return isEditingChange(this.options.changeId);
  }

  private storesMovedElement(tokens: readonly JsonToken[]) {
    const first = tokens[0];

    return (
      first?.kind === 'open' &&
      first.nodeKind === 'element' &&
      !this.options.isInline(first.props) &&
      closeIndexOf(tokens, 0) === tokens.length - 1 &&
      !tokens.some(
        (token) =>
          token.kind === 'open' &&
          this.marks(token.props).some(
            (mark) => mark.kind === 'join' || mark.kind === 'joined'
          )
      )
    );
  }

  private noteFramedRemoval(
    from: number,
    to: number,
    contexts: readonly Context[]
  ) {
    if (this.options.framed && from < to) {
      this.framedRemovals.push({ contexts, from, to });
    }
  }

  private withEditingMovedMembers(props: Props): Props {
    if (!this.isEditing) return props;

    const editingBase = this.options.markOf('insert');
    const marks = this.marks(props);
    const existing = readMembers(props);
    const existingKeys = new Set(
      existing.flatMap((member) =>
        member.kind === 'moved' ? [`${member.author}:${member.of}`] : []
      )
    );
    const added: MovedMember[] = [];

    for (const mark of marks) {
      if (mark.kind !== 'insert') continue;
      if (mark.author === editingBase.author || isEditingChange(mark.change)) {
        continue;
      }
      const of = incarnationOf(mark);
      const key = `${editingBase.author}:${of}`;

      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      added.push(
        movedMemberOf({
          at: editingBase.at,
          author: editingBase.author,
          change: editingBase.change,
          of,
        })
      );
    }

    return added.length > 0
      ? withMembers(props, [...existing, ...added])
      : props;
  }

  private storedMove(
    from: number,
    to: number,
    at: number,
    tokens: readonly JsonToken[]
  ) {
    this.copies.push({ at, from, offset: 0, stored: true, to });

    return tokens.map((token) => {
      if (token.kind !== 'open') return token;

      const props = withoutSpares(token.props);
      const marks = this.marks(props);
      const stripped = marks.map((each) =>
        withoutLinkOutsideCopy(each, EMPTY_LINKS)
      );
      const changed = stripped.some((mark, index) => mark !== marks[index]);
      const baseProps = changed ? this.withMarks(props, stripped) : props;

      return openToken(token.nodeKind, this.withEditingMovedMembers(baseProps));
    });
  }

  private readonly isLiveJoin = (mark: AuthoredMark) =>
    mark.kind === 'join' && !this.options.joinAside(mark);

  private droppedOnSplit(
    continued: Context,
    continuation: Props,
    marks: readonly AuthoredMark[]
  ) {
    const formats = marks.filter(
      (mark): mark is FormatTag => mark.kind === 'format'
    );

    if (formats.length === 0) return null;
    const keeps = this.options.keepsOnSplit({
      continuation,
      path: continued.path,
      reviewDraft: this.index.value,
      source: continued.props,
    });

    return new Set(
      formats.flatMap((mark) =>
        jsonEqual(continuation[mark.key], continued.props[mark.key]) &&
        [continued.props[mark.key], ...restoredBy(mark)].every((value) =>
          keeps(mark.key, value)
        )
          ? []
          : [mark.key]
      )
    );
  }

  private withMarks(
    props: Props,
    marks: readonly AuthoredMark[],
    fresh = false
  ): Props {
    return this.options.dependencies.props(props, marks, fresh);
  }

  // A copy that lands somewhere is a new node and carries no cuts, so each cut
  // keeps one fragment per side: a struck source keeps them, and `relinkCuts`
  // moves them off a removed one.
  private withoutCuts(props: Props) {
    return this.marks(props).filter((mark) => !isCut(mark));
  }

  private hasMarkKind(props: Props, kind: AuthoredMark['kind']) {
    return this.marks(props).some((mark) => mark.kind === kind);
  }

  /** Whether two leaves read the same to review, however each stores it. */
  private sameReview(left: Props, right: Props) {
    const read = (props: Props) => ({
      held: readMembers(props).filter((member) => member.kind === 'held'),
      marks: normalizeSetValues(this.marks(props)),
      props: withMembers(props, []),
    });

    return jsonEqual(read(left), read(right));
  }

  record(groups: readonly Group[]) {
    let exactPlain = !this.options.frameIndex;
    const settledPlain = new Set<Group>();
    const plain = new Map<Group, ReadonlyArray<readonly [number, number]>>();

    for (const group of groups) {
      if (group.kind !== 'replace') continue;
      if (this.settlesPlain(group)) {
        settledPlain.add(group);
        plain.set(
          group,
          group.removed > 0
            ? [[group.before, group.before + group.removed]]
            : []
        );
        continue;
      }
      const removals = this.removalKeepingStruck(group);

      if (removals) plain.set(group, removals);
    }

    if (
      !isEditingChange(this.options.changeId) &&
      this.options.origin !== 'move' &&
      this.options.moveRole === null
    ) {
      const replaces = groups.filter((group) => group.kind === 'replace');
      const hasProps = groups.some(
        (group) => group.kind === 'kept' && group.data !== null
      );
      const only = replaces.length === 1 && !hasProps ? replaces[0] : null;

      if (only && only.slice.length === 0 && only.removed > 0) {
        this.activeTextStrike = {
          plainFrom: only.plainFrom,
          plainTo: only.plainFrom + only.plainRemoved,
        };
      }
    }

    if (this.options.origin === 'move' && this.recordNodeMove(groups)) {
      exactPlain = false;
    } else {
      for (const group of groups) {
        if (group.kind === 'replace') {
          const start = this.ops.length;
          const removals = plain.get(group);

          if (!settledPlain.has(group)) exactPlain = false;
          if (removals) this.writePlain(group, removals);
          else this.recordGroup(group);
          if (this.followJoin(group, start)) exactPlain = false;
          continue;
        }
        if (group.data) {
          exactPlain = false;
          this.recordProperties(group.before, group.data, group.plainAt);
        }
        this.pieces.push({
          afterFrom: group.after,
          afterTo: group.after + group.length,
          beforeFrom: group.before,
          kind: 'kept',
        });
      }
    }

    const opsBeforeWrappers = this.ops.length;
    const opsBeforePost = exactPlain ? this.ops.slice() : null;

    this.strikeEmptiedWrappers();
    if (this.ops.length > opsBeforeWrappers) this.textStrike = null;
    this.freshCopyKeys();
    this.reconcileSplitEnds();
    if (
      opsBeforePost &&
      (this.ops.length !== opsBeforePost.length ||
        this.ops.some((op, index) => op !== opsBeforePost[index]))
    ) {
      exactPlain = false;
    }
    const recorded = RootChange.create(this.index, this.sections());
    const carries: Carry[] = [];
    const copies = this.copies.map(
      ({ at, from, offset, stored, to }): MovedCopy => {
        const mapped = getDefined(recorded.mapPos(at, -1)) + offset;

        if (stored) carries.push([mapped, from, to - from]);

        return { at: mapped, from, to };
      }
    );

    return {
      change: recorded,
      copies,
      exactPlain,
      facts:
        carries.length > 0
          ? sortedRootFacts({ carries, heirs: [], merges: [] })
          : null,
      leftward:
        this.pieces.findLast((piece) => piece.kind === 'removed')?.leftward ??
        this.options.leftward,
      mapPosition: (position: number, assoc: -1 | 1, caret?: boolean) =>
        this.mapPosition(
          recorded,
          position,
          assoc,
          caret === true,
          caret === false
        ),
      textStrike: this.textStrike,
      writtenPlain: groups.every((group) =>
        group.kind === 'replace' ? plain.has(group) : !group.data
      ),
    };
  }

  /**
   * A removal of whole siblings whose every sibling either goes in every
   * outcome or is struck by other changes, which still decide it. A table or
   * row goes with every pending change inside it. A pending join goes only
   * with the whole root, so no follower outside the removal loses its join.
   */
  private removalKeepingStruck({
    before,
    plainFrom,
    plainRemoved,
    removed,
    slice,
  }: Extract<Group, { kind: 'replace' }>) {
    const { changeId, frameIndex, holdsGridParts, moveRole, origin } =
      this.options;
    const to = before + removed;
    const parentOf = (index: DocumentIndex, from: number, end: number) => {
      const first = index.childBoundaryAt(from);
      const last = index.childBoundaryAt(end);

      return first && last && jsonEqual(first.parentPath, last.parentPath)
        ? { first: first.index, last: last.index, path: first.parentPath }
        : null;
    };
    const siblings = parentOf(this.index, before, to);

    if (
      !isEditingChange(changeId) ||
      moveRole !== null ||
      origin === 'move' ||
      origin === 'wrap' ||
      origin === 'unwrap' ||
      removed === 0 ||
      !siblings ||
      (frameIndex &&
        parentOf(frameIndex, plainFrom, plainFrom + plainRemoved)?.path
          .length !== siblings.path.length) ||
      slice.tokens.some(reviewed)
    ) {
      return null;
    }

    const whole = before === 0 && to === this.index.length;
    const goes = (node: JsonNode): boolean =>
      holdsGridParts(node)
        ? !readMembers(node).some(othersDelete)
        : readMembers(node).every(
            (member) =>
              member.kind === 'insert' ||
              member.kind === 'in' ||
              member.kind === 'as' ||
              (whole && member.kind === 'join')
          ) && (node.children ?? []).every(goes);
    const onlyGridPartsGo = siblings.path.length > 0;
    const removals: Array<readonly [number, number]> = [];

    for (let rank = siblings.first; rank < siblings.last; rank += 1) {
      const path = [...siblings.path, rank];
      const node = this.index.node(path);
      const { from, to: end } = this.index.nodeRange(path);

      if (holdsGridParts(node)) {
        if (readMembers(node).some(othersDelete)) continue;
      } else if (onlyGridPartsGo) {
        return null;
      } else if (struckWhole(node)) {
        continue;
      } else if (!goes(node)) {
        return null;
      }

      const previous = removals.at(-1);

      if (previous?.[1] === from) {
        removals[removals.length - 1] = [previous[0], end];
      } else removals.push([from, end]);
    }

    return removals;
  }

  /**
   * Whether accepting the claims an Editing write would record for this group
   * gives the plain group under every outcome of the pending changes.
   */
  private settlesPlain({
    before,
    plainFrom,
    plainRemoved,
    removed,
    slice,
  }: Extract<Group, { kind: 'replace' }>) {
    const { changeId, frameIndex, moveRole, origin } = this.options;

    if (
      !isEditingChange(changeId) ||
      moveRole !== null ||
      origin === 'move' ||
      origin === 'wrap' ||
      origin === 'unwrap' ||
      removed !== plainRemoved ||
      // Only a claim says that a written block goes with a pending join.
      (removed === 0 && this.followedAt(before, plainFrom) !== null)
    ) {
      return false;
    }

    const to = before + removed;

    // A frame shows lines the review draft lacks, such as the empty line of a
    // quote whose only line is struck, where the plain group has nowhere to
    // land.
    if (
      frameIndex &&
      !(
        jsonEqual(
          bareContextAt(this.index, before),
          bareContextAt(frameIndex, plainFrom)
        ) &&
        jsonEqual(
          bareContextAt(this.index, to),
          bareContextAt(frameIndex, plainFrom + plainRemoved)
        )
      )
    ) {
      return false;
    }

    if (
      slice.tokens.some(reviewed) ||
      this.index.slice(before, to).tokens.some(reviewed)
    ) {
      return false;
    }

    // The slice splits as many elements around it as it closes before it
    // opens one.
    let depth = 0;
    let closes = 0;

    for (const token of slice.tokens) {
      if (token.kind === 'text' || token.nodeKind !== 'element') continue;
      if (token.kind === 'open') depth += 1;
      else if (depth > 0) depth -= 1;
      else closes += 1;
    }

    const atBefore = this.contextAt(before);
    const elements = atBefore.filter((context) => context.kind === 'element');
    const split = new Set(closes > 0 ? elements.slice(-closes) : []);
    const contexts =
      to === before ? atBefore : [...atBefore, ...this.contextAt(to)];

    return contexts.every((context) => {
      const members = readMembers(context.props);

      if (context.kind === 'text') return members.length === 0;
      // An element the group joins or splits decides with everything in it,
      // as a join waits on a line that holds only another author's text.
      if (
        split.has(context) ||
        context.contentFrom > before ||
        context.contentTo < to
      ) {
        return (
          members.length === 0 &&
          !this.index
            .slice(context.contentFrom, context.contentTo)
            .tokens.some(reviewed)
        );
      }

      return members.every((member) => BOUNDARY_KINDS.has(member.kind));
    });
  }

  private writePlain(
    { after, before, removed, slice }: Extract<Group, { kind: 'replace' }>,
    removals: ReadonlyArray<readonly [number, number]>
  ) {
    const to = before + removed;
    const last = removals.at(-1);
    // Written where the removal that ends at `to` starts, the slice and that
    // removal are one replacement.
    const at = last?.[1] === to ? last[0] : to;

    for (const [from, end] of removals) {
      this.ops.push({ from, kind: 'remove', to: end });
    }
    if (slice.length > 0) {
      this.ops.push({ at, kind: 'insert', tokens: slice.tokens });
      this.pieces.push({
        afterFrom: after,
        afterTo: after + slice.length,
        at,
        kind: 'inserted',
        offsets: Array.from(
          { length: slice.length + 1 },
          (_, offset) => offset
        ),
      });
    }
    if (removed > 0) this.pushRemoved(after, before, to);
  }

  private recordGroup(group: Extract<Group, { kind: 'replace' }>) {
    const { after, before, removed, slice } = group;
    const edge = this.enclosureEdgeOf(group);

    if (edge) {
      this.recordEnclosureEdge(group, edge);
      return;
    }

    const enclosure = this.enclosureOf(group);

    if (enclosure) {
      this.recordEnclosure(group, enclosure);
      return;
    }
    if (
      slice.length === 0 &&
      group.plainRemoved === 2 &&
      this.recordBoundaryRemoval(group)
    ) {
      return;
    }
    if (
      this.options.origin === 'split' &&
      removed === 0 &&
      slice.length === 2 &&
      this.recordContainerSplit(group)
    ) {
      return;
    }

    this.recordReplacement(before, before + removed, slice, after);
  }

  private enclosureEdgeOf(group: Extract<Group, { kind: 'replace' }>) {
    const { origin } = this.options;
    const { before, removed, slice } = group;

    if (origin !== 'wrap' && origin !== 'unwrap') return null;

    const wraps = origin === 'wrap';
    const tokens = wraps
      ? group.plainRemoved === 0
        ? slice.tokens
        : []
      : slice.length === 0
        ? this.index.slice(before, before + removed).tokens
        : [];
    const all = (kind: 'close' | 'open') =>
      tokens.length > 0 &&
      tokens.every(
        (token) => token.kind === kind && token.nodeKind === 'element'
      );

    if (all('open')) return { lead: true, wraps };
    if (all('close')) return { lead: false, wraps };

    return null;
  }

  private recordEnclosureEdge(
    group: Extract<Group, { kind: 'replace' }>,
    { lead, wraps }: Readonly<{ lead: boolean; wraps: boolean }>
  ) {
    const { after, before, removed, slice } = group;

    // Hidden content the review keeps at the edge stays inside the wrap.
    if (wraps) {
      const at = lead ? before : before + removed;

      this.recordReplacement(
        at,
        at,
        slice,
        after,
        lead ? {} : { closesWrap: true }
      );
      return;
    }
    if (lead) {
      const { isOwn } = this.options;

      this.withdrawsWrap = this.index
        .slice(before, before + removed)
        .tokens.every((token) => {
          const marks = token.kind === 'open' ? this.marks(token.props) : [];

          return (
            marks.length > 0 &&
            marks.every((mark) => mark.kind === 'wrap' && isOwn(mark))
          );
        });
    }
    // Unwrapping the writer's own pending wrap withdraws it, so the review
    // document never holds an enclosure that every decision dissolves.
    if (this.withdrawsWrap) {
      this.ops.push({ from: before, kind: 'remove', to: before + removed });
      this.pushRemoved(after, before, before + removed);
      return;
    }

    this.recordReplacement(
      before,
      before + removed,
      PreparedTokenSlice.empty,
      after
    );
  }

  private enclosureOf(group: Extract<Group, { kind: 'replace' }>) {
    const { removed, slice } = group;

    if (!this.options.findsEnclosures || removed === 0 || slice.length === 0) {
      return null;
    }

    return enclosureOf(
      this.index.slice(group.before, group.before + removed),
      slice
    );
  }

  private recordEnclosure(
    group: Extract<Group, { kind: 'replace' }>,
    { depth, wraps }: Readonly<{ depth: number; wraps: boolean }>
  ) {
    const { after, before, removed, slice } = group;

    if (wraps) {
      const lead = slice.slice(0, depth);
      const trail = slice.slice(slice.length - depth);
      const inner = slice.length - 2 * depth;

      this.recordReplacement(before, before, lead, after);
      this.pieces.push({
        afterFrom: after + depth,
        afterTo: after + depth + inner,
        kind: 'shifted',
        plainFrom: group.plainFrom,
      });
      this.recordReplacement(
        before + removed,
        before + removed,
        trail,
        after + depth + inner,
        { closesWrap: true }
      );
      return;
    }

    const { isOwn } = this.options;
    const withdrawsWrap = this.index
      .slice(before, before + depth)
      .tokens.every((token) => {
        const marks = token.kind === 'open' ? this.marks(token.props) : [];

        return (
          marks.length > 0 &&
          marks.every((mark) => mark.kind === 'wrap' && isOwn(mark))
        );
      });

    // Unwrapping the writer's own pending wrap withdraws it, so the review
    // document never holds an enclosure that every decision dissolves.
    if (withdrawsWrap) {
      const close = before + removed - depth;

      this.ops.push({ from: before, kind: 'remove', to: before + depth });
      this.pushRemoved(after, before, before + depth);
      this.pieces.push({
        afterFrom: after,
        afterTo: after + slice.length,
        kind: 'shifted',
        plainFrom: group.plainFrom + depth,
      });
      this.ops.push({ from: close, kind: 'remove', to: before + removed });
      this.pushRemoved(after + slice.length, close, before + removed);
      return;
    }

    this.recordReplacement(
      before,
      before + depth,
      PreparedTokenSlice.empty,
      after
    );
    this.pieces.push({
      afterFrom: after,
      afterTo: after + slice.length,
      kind: 'shifted',
      plainFrom: group.plainFrom + depth,
    });
    this.recordReplacement(
      before + removed - depth,
      before + removed,
      PreparedTokenSlice.empty,
      after + slice.length
    );
  }

  /**
   * A step that removes one boundary: a leaf merge, which keeps the review
   * leaves apart when their properties differ and is dropped when the review
   * draft holds other content between them; or, in Suggesting, a container
   * merge or a merge into a struck line, which records as a move of the right
   * block's children.
   */
  private recordBoundaryRemoval(group: Extract<Group, { kind: 'replace' }>) {
    const { after, before, removed } = group;
    const [first] = this.index.slice(before, before + 1).tokens;
    const [last] = this.index.slice(
      before + removed - 1,
      before + removed
    ).tokens;

    if (first?.kind !== 'close' || last?.kind !== 'open') return false;
    if (first.nodeKind === 'text' && last.nodeKind === 'text') {
      if (removed === 2) {
        const left = this.index
          .openContextAt(before)
          .find((entry) => entry.kind === 'text' && entry.contentTo === before);
        const leftProps = left ? propsOf(this.index.node(left.path)) : {};
        const rightProps = this.propsStartingAt(before + 1);
        const merged =
          this.formattedProps(
            rightProps,
            withMembers(leftProps, readMembers(rightProps))
          ) ?? rightProps;

        if (this.sameReview(merged, leftProps)) {
          this.ops.push({ from: before, kind: 'remove', to: before + 2 });
          return true;
        }
        if (merged !== rightProps) {
          this.ops.push({ at: before + 1, kind: 'props', props: merged });
        }
      } else if (this.options.origin !== 'merge') {
        return false;
      }
      this.pushRemoved(after, before, before + removed);
      return true;
    }
    if (first.nodeKind !== 'element') return false;

    const right = this.index.nodeStartingAt(before + removed - 1);

    if (
      !right ||
      (isTextBlock(this.index.node(right.path)) &&
        !this.mergesIntoStruckLine(group))
    ) {
      return false;
    }

    const children = this.index.slice(right.contentFrom, right.contentTo);

    this.ops.push({
      at: before,
      kind: 'insert',
      moved: true,
      tokens: this.recordCopy(right.contentFrom, right.contentTo, before),
    });
    this.strike(right.from, right.to, this.contextAt(right.from), 'move');
    this.pieces.push({
      afterFrom: after,
      afterTo: after + children.length,
      at: before,
      kind: 'inserted',
      offsets: Array.from({ length: children.length + 1 }, (_, i) => i),
    });
    this.pushRemoved(after, before, right.contentFrom);
    return true;
  }

  /**
   * Whether a block merge starts inside a line a pending deletion strikes,
   * where the write removed text at the line's end that the review draft keeps
   * struck. The merged line then stands where the struck one does, after the
   * line break before it, as Editing's merge leaves it. A join mark cannot say
   * so: a decision lands it on the nearest block it keeps, and accepting the
   * deletion takes the struck line away. A merge that removes only the
   * boundary, such as Backspace at the start of the right block, joins the
   * line before it.
   */
  private mergesIntoStruckLine(group: Extract<Group, { kind: 'replace' }>) {
    const { before, plainFrom } = group;
    const left = this.index
      .openContextAt(before)
      .find((entry) => entry.kind === 'element' && entry.contentTo === before);

    if (
      !left ||
      !this.hasMarkKind(propsOf(this.index.node(left.path)), 'delete')
    ) {
      return false;
    }

    const textEnd = this.options.plainToReview(plainFrom - 1, -1);

    return this.index
      .slice(textEnd, before)
      .tokens.some((token) => token.kind === 'text');
  }

  private recordContainerSplit(group: Extract<Group, { kind: 'replace' }>) {
    const { after, before, slice } = group;
    const [close, open] = slice.tokens;

    if (
      close?.kind !== 'close' ||
      close.nodeKind !== 'element' ||
      open?.kind !== 'open' ||
      open.nodeKind !== 'element'
    ) {
      return false;
    }

    const container = this.contextAt(before).at(-1);

    // A split that opens another type splits a block the schema completes
    // the container with, not the container.
    if (
      container?.kind !== 'element' ||
      open.props.type !== container.props.type
    ) {
      return false;
    }

    const entry = this.index.nodeRange(container.path);

    if (isTextBlock(this.index.node(container.path))) return false;
    const splitsUnmarkedContainerInPlace =
      this.isEditing && readMembers(container.props).length === 0;

    if (splitsUnmarkedContainerInPlace) {
      this.ops.push({ at: before, kind: 'insert', tokens: [close, open] });
      this.pieces.push({
        afterFrom: after,
        afterTo: after + 2,
        at: before,
        kind: 'inserted',
        offsets: [0, 1, 2],
      });
      return true;
    }

    const children = this.index.slice(before, container.contentTo);

    this.strike(before, container.contentTo, this.contextAt(before), 'move');
    this.ops.push({
      at: entry.to,
      kind: 'insert',
      moved: true,
      tokens: [
        openToken(
          'element',
          this.withMarks(open.props, [
            ...this.marks(open.props),
            this.options.markOf('insert'),
          ])
        ),
        ...this.recordCopy(before, container.contentTo, entry.to, 1),
        closeToken('element'),
      ],
    });
    this.pieces.push({
      afterFrom: after + 1,
      afterTo: after + 3 + children.length,
      at: entry.to,
      kind: 'inserted',
      offsets: Array.from({ length: children.length + 3 }, (_, i) => i),
    });
    // The split point itself, which the kept piece before it skips for a
    // rightward position.
    this.pieces.push({
      afterFrom: after,
      afterTo: after,
      beforeFrom: before,
      kind: 'kept',
    });
    return true;
  }

  private recordNodeMove(groups: readonly Group[]) {
    const replacements = groups.filter(
      (group): group is Extract<Group, { kind: 'replace' }> =>
        group.kind === 'replace'
    );
    const source = replacements.find(
      (group) => group.removed > 0 && group.slice.length === 0
    );
    const landing = replacements.find(
      (group) => group.removed === 0 && group.slice.length > 0
    );

    if (replacements.length !== 2 || !source || !landing) return false;

    const { plainToReview } = this.options;
    const [copyFrom, copyTo] = this.withoutStruckEdges(
      source.before,
      source.before + source.removed
    );
    const movedTokens = this.options.storesMoves
      ? this.index.slice(copyFrom, copyTo).tokens
      : null;

    this.movedFrom.push({ from: copyFrom, to: copyTo });
    const stores = movedTokens !== null && this.storesMovedElement(movedTokens);
    const left = stores
      ? []
      : this.struckBlocksTheLandingRefuses(copyFrom, copyTo, landing.before);
    const ownInsertIncarnation = incarnationOf(this.options.markOf('insert'));
    const copiedOpenTokens = spansAround(copyFrom, copyTo, left).flatMap(
      (part) =>
        this.index
          .slice(part.from, part.to)
          .tokens.filter((token) => token.kind === 'open')
    );
    const hasOwnBlockingMoveMark = copiedOpenTokens.some((token) =>
      this.marks(token.props).some(
        (mark) =>
          (mark.kind === 'delete' && mark.change === this.options.changeId) ||
          (mark.kind === 'insert' &&
            incarnationOf(mark) === ownInsertIncarnation)
      )
    );
    const moveId =
      stores ||
      !this.options.pairMove ||
      isEditingChange(this.options.changeId) ||
      copiedOpenTokens.length === 0 ||
      hasOwnBlockingMoveMark
        ? undefined
        : this.options.createTagId();

    if (moveId !== undefined) this.options.onMintMoveId?.(moveId);
    const inCopy = (position: number) =>
      left.reduce(
        (at, span) => (span.to <= position ? at - (span.to - span.from) : at),
        position - copyFrom
      );

    for (const group of groups) {
      if (group.kind === 'kept') {
        this.pieces.push({
          afterFrom: group.after,
          afterTo: group.after + group.length,
          beforeFrom: group.before,
          kind: 'kept',
        });
      } else if (group === source) {
        if (stores) {
          this.ops.push({ from: copyFrom, kind: 'remove', to: copyTo });
          this.noteFramedRemoval(copyFrom, copyTo, this.contextAt(copyFrom));
        } else {
          for (const part of spansAround(copyFrom, copyTo, left)) {
            this.strike(
              part.from,
              part.to,
              this.contextAt(part.from),
              'move',
              undefined,
              moveId
            );
          }
        }
        this.pushRemoved(source.after, copyFrom, copyTo);
      } else {
        this.ops.push({
          at: landing.before,
          kind: 'insert',
          moved: true,
          tokens: stores
            ? this.storedMove(copyFrom, copyTo, landing.before, movedTokens)
            : this.recordCopy(
                copyFrom,
                copyTo,
                landing.before,
                0,
                left,
                moveId
              ),
        });
        this.followJoin(landing, this.ops.length - 1);
        this.pieces.push({
          afterFrom: landing.after,
          afterTo: landing.after + landing.slice.length,
          at: landing.before,
          kind: 'inserted',
          offsets: Array.from(
            { length: landing.slice.length + 1 },
            (_, offset) =>
              offset === 0
                ? 0
                : inCopy(plainToReview(source.plainFrom + offset, -1, false))
          ),
        });
      }
    }

    return true;
  }

  /**
   * The pending join a block written at `at`, which is `frameAt` in the
   * frame, goes with: the one the block before it carries or goes with, when
   * the frame's block before it ends there too or, outside a frame, when the
   * block after it goes with a join of that suggestion too; or else the one
   * the line after it carries, past only the ends of elements, which would
   * otherwise merge into it. `previous` is the block an insert wrote just
   * before this one, which then stands before it.
   */
  private followedAt(
    at: number,
    frameAt: number,
    previous?: Props
  ): string | null {
    const boundary = this.index.childBoundaryAt(at);

    if (!boundary) return null;

    let { index, parentPath } = boundary;
    const before =
      previous ??
      (index > 0
        ? propsOf(getDefined(this.childAt(parentPath, index - 1)))
        : undefined);
    const carried = before && this.followedBy(before);
    const after = this.childAt(parentPath, index);

    if (
      carried &&
      (this.options.frameIndex
        ? previous !== undefined ||
          (frameAt > 0 &&
            this.options.plainToReview(frameAt - 1, -1, false) === at - 1) ||
          (after !== undefined &&
            this.marks(propsOf(after)).some((mark) => {
              const link = followsOf(mark);

              return (
                link !== undefined &&
                incarnationOfLink(link) === incarnationOfLink(carried)
              );
            }))
        : after !== undefined &&
          this.marks(propsOf(after)).some((mark) => {
            const link = followsOf(mark);

            return (
              link !== undefined &&
              incarnationOfLink(link) === incarnationOfLink(carried)
            );
          }))
    ) {
      return carried;
    }
    while (index === this.childCountAt(parentPath) && parentPath.length > 0) {
      index = getDefined(parentPath.at(-1)) + 1;
      parentPath = parentPath.slice(0, -1);
    }

    const next = this.childAt(parentPath, index);
    const join =
      next && isTextBlock(next)
        ? this.marks(propsOf(next)).find(this.isLiveJoin)
        : undefined;

    return join ? linkOf(join) : null;
  }

  private childCountAt(path: readonly number[]) {
    return path.length === 0
      ? this.index.size
      : (this.index.node(path).children?.length ?? 0);
  }

  private childAt(path: readonly number[], index: number) {
    return path.length === 0
      ? this.index.child(index)
      : this.index.node(path).children?.[index];
  }

  /**
   * Has the blocks a group inserts go with the pending join they are written
   * after or before, so the join lands where the frame shows them. Each block
   * is linked as if it were inserted alone, after the blocks before it, whose
   * copied joins already hold fresh keys. A block and its children cannot be
   * inserted apart, so a link to a join the insert copies inside the block
   * moves to the first such copy, which the original's removal cannot strand.
   */
  private followJoin(
    group: Extract<Group, { kind: 'replace' }>,
    start: number
  ): boolean {
    if (group.removed > 0) return false;

    const mark = this.options.markOf('insert');
    const own = incarnationOf(mark);
    let previous: Props | undefined;
    let mutated = false;

    for (let index = start; index < this.ops.length; index += 1) {
      const op = getDefined(this.ops[index]);

      if (op.kind !== 'insert' || op.at !== group.before) continue;

      let depth = 0;
      const copied = isEditingMoveCopy(op, mark.change)
        ? { links: NO_COPIES, tokens: op.tokens }
        : this.withCopyMarks(op.tokens);
      if (copied.tokens !== op.tokens) mutated = true;
      const tokens = copied.tokens.map((token, at) => {
        if (token.kind === 'text') return token;
        if (token.kind === 'close') {
          depth -= 1;
          return token;
        }
        depth += 1;
        if (depth !== 1 || token.nodeKind !== 'element') return token;

        const linkedTo = (link: string | null) => {
          if (link === null) return token.props;
          const marks = this.marks(token.props);

          return this.withMarks(
            token.props,
            isEditingMoveCopy(op, mark.change) &&
              !marks.some(
                (each) => each.kind === 'insert' && incarnationOf(each) === own
              )
              ? [...marks, { ...mark, follows: link }]
              : marks.map((each) =>
                  each.kind === 'insert' && incarnationOf(each) === own
                    ? { ...each, follows: link }
                    : each
                )
          );
        };
        const alone = this.followedAt(group.before, group.plainFrom, previous);
        const end = closeIndexOf(copied.tokens, at);
        const moved =
          alone === null
            ? undefined
            : copied.links
                .get(alone)
                ?.find((copy) => copy.at > at && copy.at < end)?.link;
        const props = linkedTo(moved ?? alone);

        // The next block links as if this one kept its own link.
        previous = moved === undefined ? props : linkedTo(alone);

        if (props === token.props) return token;
        mutated = true;

        return openToken('element', props);
      });
      const linked = { ...op, tokens };

      this.ops[index] = linked;
      this.freshened.add(linked);
    }

    return mutated;
  }

  private struckThroughout(
    tokens: readonly JsonToken[],
    [open, end]: readonly [number, number]
  ) {
    const first = tokens[open];
    let live = false;

    if (first.kind !== 'open' || !this.hasMarkKind(first.props, 'delete')) {
      return false;
    }
    for (let index = open; index < end; index += 1) {
      const token = tokens[index];

      if (token.kind === 'open' && token.nodeKind === 'text') {
        live = !this.hasMarkKind(token.props, 'delete');
      } else if (token.kind === 'text' && live) {
        return false;
      }
    }

    return true;
  }

  private withoutStruckEdges(from: number, to: number): [number, number] {
    const { offsets, tokens } = this.index.slice(from, to);
    const nodes = outermostNodesOf(tokens);
    let start = 0;
    let end = tokens.length;
    let first = 0;
    let last = nodes.length;

    while (
      first < last &&
      nodes[first][0] === start &&
      this.struckThroughout(tokens, nodes[first])
    ) {
      start = nodes[first][1];
      first += 1;
    }
    while (
      last > first &&
      nodes[last - 1][1] === end &&
      this.struckThroughout(tokens, nodes[last - 1])
    ) {
      end = nodes[last - 1][0];
      last -= 1;
    }

    const at = (index: number) =>
      index < tokens.length ? from + offsets[index] : to;

    return start < end ? [at(start), at(end)] : [from, to];
  }

  private struckBlocksTheLandingRefuses(
    from: number,
    to: number,
    at: number
  ): Span[] {
    const { offsets, tokens } = this.index.slice(from, to);
    const parent =
      this.contextAt(at).findLast((entry) => entry.kind === 'element')?.props ??
      null;
    const position = (index: number) =>
      index < tokens.length ? from + offsets[index] : to;

    return outermostNodesOf(tokens).flatMap((node) => {
      const entry = this.index.nodeStartingAt(position(node[0]));

      return entry &&
        this.struckThroughout(tokens, node) &&
        !this.options.holds(parent, this.index.node(entry.path))
        ? [{ from: position(node[0]), to: position(node[1]) }]
        : [];
    });
  }

  private recordCopy(
    from: number,
    to: number,
    at: number,
    offset = 0,
    left: readonly Span[] = [],
    moveId?: string
  ) {
    const baseMark = this.options.markOf('insert');
    const mark: AuthoredMark =
      moveId !== undefined && baseMark.kind === 'insert'
        ? { ...baseMark, move: moveId }
        : baseMark;
    const parts = spansAround(from, to, left);
    const tokens = parts.flatMap(
      (part) => this.index.slice(part.from, part.to).tokens
    );
    const copied = new Set(
      tokens.flatMap((token) =>
        token.kind === 'open'
          ? this.marks(token.props).flatMap((each) =>
              each.kind === 'join' || each.kind === 'joined'
                ? [linkOf(each)]
                : []
            )
          : []
      )
    );
    let into = offset;

    for (const part of parts) {
      this.copies.push({ at, from: part.from, offset: into, to: part.to });
      into += part.to - part.from;
    }

    const editingCopyKeepsLinks = isEditingChange(mark.change);

    return tokens.map((token) =>
      token.kind === 'open'
        ? openToken(
            token.nodeKind,
            this.withEditingMovedMembers(
              this.withMarks(withoutSpares(token.props), [
                ...this.withoutCuts(token.props).map((each) =>
                  editingCopyKeepsLinks
                    ? each
                    : withoutLinkOutsideCopy(each, copied)
                ),
                mark,
              ])
            )
          )
        : token
    );
  }

  private pushRemoved(after: number, from: number, to: number) {
    this.pieces.push({
      after,
      beforeFrom: from,
      beforeTo: to,
      kind: 'removed',
      // Only a caret at the removal's start, as Delete leaves it, steps
      // rightward; a caret at its end may sit past the closing tokens. A
      // later step of the same command, such as the text merge after a block
      // join, keeps the direction the first one took.
      leftward:
        this.options.selectionBefore === null
          ? this.options.leftward
          : this.options.selectionBefore > from,
    });
  }

  private contextAt(position: number): Context[] {
    return this.index
      .openContextAt(position)
      .filter(
        (entry) => entry.contentFrom <= position && position <= entry.contentTo
      )
      .map((entry) => ({
        contentFrom: entry.contentFrom,
        contentTo: entry.contentTo,
        kind: entry.kind,
        path: entry.path,
        props: propsOf(this.index.node(entry.path)),
      }));
  }

  private frameJoins() {
    if (this.joinIndex) return this.joinIndex;

    const followed = new Set<string>();
    const holders = new Map<string, number>();
    const visit = (node: JsonNode) => {
      if (typeof node.text === 'string') return;
      for (const mark of readAuthoredMarks(node)) {
        const link = followsOf(mark);

        if (link !== undefined) followed.add(link);
        if (isKeyedJoin(mark)) {
          holders.set(mark.key, (holders.get(mark.key) ?? 0) + 1);
        }
      }
      if (!isTextBlock(node)) node.children?.forEach(visit);
    };

    this.index.nodes.forEach(visit);
    this.joinIndex = { followed, holders };

    return this.joinIndex;
  }

  private propsStartingAt(position: number): Props {
    const entry = this.index.nodeStartingAt(position);

    return entry ? propsOf(this.index.node(entry.path)) : {};
  }

  private recordProperties(
    at: number,
    modifications: readonly PropertyModification[],
    frameAt: number | null = null
  ) {
    const previous = this.propsStartingAt(at);
    let next = applyPropertyModifications(
      previous,
      modifications.filter(
        (modification) => modification.key !== AUTHORED_MARKS_KEY
      )
    );
    const entry = this.index.nodeStartingAt(at);

    // The canonical form drops some keys from an empty text, and a change to
    // one there would record a suggestion that applies nothing.
    if (entry && this.index.node(entry.path).text === '') {
      const parents = entry.path
        .slice(1)
        .map((_, depth) =>
          propsOf(this.index.node(entry.path.slice(0, depth + 1)))
        )
        .reverse();

      const dropped = Object.keys({ ...previous, ...next }).filter(
        (key) =>
          !jsonEqual(previous[key], next[key]) &&
          !this.options.emptyTextKeeps(key, next[key] ?? previous[key], parents)
      );

      next = Object.fromEntries([
        ...Object.entries(next).filter(([key]) => !dropped.includes(key)),
        ...dropped
          .filter((key) => Object.hasOwn(previous, key))
          .map((key) => [key, previous[key]]),
      ]);
    }

    const props = this.formattedProps(previous, next);

    this.propsWrittenAtStart.set(at, next);
    if (props) this.ops.push({ at, kind: 'props', props });
    const frameText =
      frameAt === null
        ? undefined
        : this.options.frameIndex?.nodeStartingAt(frameAt);

    if (frameText?.kind === 'text' && entry?.kind === 'text') {
      this.spreadProperties(
        entry,
        previous,
        modifications,
        this.options.plainToReview(frameText.to, -1)
      );
    }
  }

  /**
   * The frame's document merges a text piece with the later pieces that only
   * crossed-out content separates from it when their properties match, so a
   * property change on the merged text reaches each of them.
   */
  private spreadProperties(
    entry: IndexedNodeRange,
    previous: Props,
    modifications: readonly PropertyModification[],
    end: number
  ) {
    const ordinary = (props: Props) => withMembers(props, []);
    const parent = entry.path.slice(0, -1);

    for (
      let next = this.index.nodeStartingAt(entry.to);
      next?.kind === 'text' &&
      next.from < end &&
      next.path.length === entry.path.length &&
      jsonEqual(next.path.slice(0, -1), parent);
      next = this.index.nodeStartingAt(next.to)
    ) {
      const props = propsOf(this.index.node(next.path));

      if (this.hasMarkKind(props, 'delete')) {
        continue;
      }
      if (!jsonEqual(ordinary(props), ordinary(previous))) return;
      this.recordProperties(next.from, modifications);
    }
  }

  /**
   * The properties a node takes when an edit changes keys other than the
   * review marks from `previous` to `next`, or `null` to keep `previous`.
   */
  private formattedProps(previous: Props, next: Props): Props | null {
    const keys = [
      ...new Set([...Object.keys(previous), ...Object.keys(next)]),
    ].filter(
      (key) =>
        key !== AUTHORED_MARKS_KEY && !jsonEqual(previous[key], next[key])
    );

    if (keys.length === 0) return null;

    const { direct, unique } = this.options;
    const isDirectKey = (key: string) =>
      Boolean(unique?.has(key) || direct?.has(key));
    const formatted =
      unique || direct ? keys.filter((key) => !isDirectKey(key)) : keys;
    const marks = this.marks(previous);

    if (
      formatted.length === 0 ||
      marks.some((mark) => mark.kind === 'delete')
    ) {
      if (formatted.length === keys.length) return null;

      const inPlace = { ...previous };
      const retyped = previous.type !== next.type;
      const typeHolds = (props: Props, key: string) =>
        typeof props.type === 'string' &&
        this.options.holdsUnique(props.type, key);

      for (const key of keys) {
        if (!isDirectKey(key)) continue;
        const directOnly = Boolean(direct?.has(key) && !unique?.has(key));
        if (Object.hasOwn(next, key)) {
          if (directOnly || !retyped || typeHolds(previous, key)) {
            inPlace[key] = next[key];
          }
        } else if (directOnly || !retyped || typeHolds(next, key)) {
          delete inPlace[key];
        }
      }

      return this.withMarks(inPlace, marks);
    }

    const { isOwn, markOf, source, standing, commitWriteId } = this.options;
    const { at, author, change, inc } = markOf('insert');
    const innermost = innermostInsert(marks);
    const tags = recordFormats({
      keys: formatted,
      next,
      ownInsertion: innermost !== undefined && isOwn(innermost),
      previous,
      source,
      standing,
      tags: marks.filter((mark): mark is FormatTag => mark.kind === 'format'),
      writer: {
        at,
        author,
        change,
        ...(inc === undefined ? {} : { inc }),
        isOwn,
        commitWriteId,
      },
    });

    return this.withMarks(next, [
      ...marks.filter((mark) => mark.kind !== 'format'),
      ...tags,
    ]);
  }

  private recordReplacement(
    from: number,
    to: number,
    inserted: PreparedTokenSlice,
    after: number,
    { closesWrap = false }: Readonly<{ closesWrap?: boolean }> = {}
  ) {
    const startContext = this.contextAt(from);
    const landing = this.options.moveRole === 'landing';

    const deleteIncarnations = (
      tokens: readonly JsonToken[],
      nodeKind?: 'element' | 'text'
    ) =>
      new Set(
        tokens.flatMap((token) =>
          token.kind === 'open' &&
          (nodeKind === undefined || token.nodeKind === nodeKind)
            ? this.marks(token.props)
                .filter((mark) => mark.kind === 'delete')
                .map(incarnationOf)
            : []
        )
      );
    const insertedElementDeletes = deleteIncarnations(
      inserted.tokens,
      'element'
    );
    const insertedTextDeletes =
      insertedElementDeletes.size > 0
        ? deleteIncarnations(inserted.tokens, 'text')
        : null;
    const removedTextDeletes =
      insertedElementDeletes.size > 0 && from < to
        ? deleteIncarnations(this.index.slice(from, to).tokens, 'text')
        : null;
    // A whole-block replacement that copies a struck block's shell while
    // replacing its struck text with live text does not move that deletion;
    // keep the original struck block intact and drop the copied shell deletion.
    const shellOnlyDeletes =
      removedTextDeletes && insertedTextDeletes
        ? new Set(
            [...insertedElementDeletes].filter(
              (inc) =>
                removedTextDeletes.has(inc) && !insertedTextDeletes.has(inc)
            )
          )
        : new Set<string>();
    // Pending deletions the write puts back, as a replace that moves struck
    // content does, so its source is struck over them and every decision
    // keeps one copy.
    const reinserted = new Set(
      [...deleteIncarnations(inserted.tokens)].filter(
        (inc) => !shellOnlyDeletes.has(inc)
      )
    );
    const effectiveInserted =
      shellOnlyDeletes.size === 0
        ? inserted
        : PreparedTokenSlice.fromTokens(
            inserted.tokens.map((token) => {
              if (token.kind !== 'open' || token.nodeKind !== 'element') {
                return token;
              }
              const marks = this.marks(token.props);
              const kept = marks.filter(
                (mark) =>
                  !(
                    mark.kind === 'delete' &&
                    shellOnlyDeletes.has(incarnationOf(mark))
                  )
              );

              return kept.length === marks.length
                ? token
                : openToken(token.nodeKind, this.withMarks(token.props, kept));
            })
          );
    const struck = this.strike(
      from,
      to,
      startContext,
      this.options.moveRole === 'source' ? 'move' : 'delete',
      reinserted
    );
    this.activeTextStrike = null;

    if (effectiveInserted.length === 0) {
      const opsBeforeKeep = this.ops.length;

      this.keepEmptiedLine(from, to, startContext);
      if (this.ops.length > opsBeforeKeep) this.textStrike = null;
    }
    this.recordInsertion({
      after,
      at: to,
      closesWrap,
      contexts: struck.contexts,
      inserted: effectiveInserted,
      landing,
      openLeaf: struck.openLeaf,
      reopen: struck.reopen,
      removedFrom: from,
      startContexts: startContext,
    });
  }

  /**
   * A line another author's pending deletion strikes stands in the frame only
   * through its live content. When a removal inside it takes the last of that
   * content, the edit still holds the emptied line, so an empty line with its
   * properties follows it and takes the positions in and after the line. A
   * suggested one stood only while the line's
   * deletions and the removed content's insertions did, so it rests on both.
   */
  private keepEmptiedLine(
    from: number,
    to: number,
    contexts: readonly Context[]
  ) {
    const line = contexts.findLast((context) => context.kind === 'element');

    if (
      !line ||
      !emptiesStruckLine(
        this.index,
        (props) => this.marks(props),
        line,
        from,
        to
      )
    ) {
      return;
    }

    const { isOwn, markOf } = this.options;
    const lineMarks = this.marks(line.props);
    const resting = [
      ...lineMarks.flatMap((mark) =>
        mark.kind === 'delete'
          ? [asInsertion(mark)]
          : mark.kind === 'insert'
            ? [mark]
            : []
      ),
      ...this.removedLiveContent(line, from, to).flatMap((props) =>
        this.marks(props).filter((mark) => mark.kind === 'insert')
      ),
    ].filter((mark) => !isOwn(mark));
    const node = this.options.dependencies.throughout(
      {
        ...this.withMarks(
          line.props,
          lineMarks.filter((mark) => mark.kind === 'format'),
          true
        ),
        children: [
          { ...this.withMarks(leafOf(contexts) ?? {}, [], true), text: '' },
        ],
      },
      [...resting, markOf('insert')]
    );
    const at = line.contentTo + 1;
    const { tokens } = encodeNodes([node]).slice;

    this.ops.push({ at, kind: 'insert', tokens });
    this.keptLines.push({
      at,
      contentFrom: line.contentFrom,
      contentTo: line.contentTo,
      from,
      inside:
        tokens.findIndex(
          (token) => token.kind === 'open' && token.nodeKind === 'text'
        ) + 1,
    });
  }

  /**
   * A wrapper a pending unwrap dissolves never stands in the frame. When the
   * frame's removals take the last of its live content and the step lands no
   * live node inside it, the frame holds nothing in its place, so the wrapper
   * takes the writer's strike too and goes once nothing inside it survives.
   */
  private strikeEmptiedWrappers() {
    const wrappers = new Map<number, Context>();

    for (const { contexts } of this.framedRemovals) {
      for (const context of contexts) {
        // A pending deletion of the wrapper from another change waits on that
        // change's decision, so it never stands in for the writer's strike.
        if (
          context.kind === 'element' &&
          this.hasMarkKind(context.props, 'unwrap') &&
          !this.marks(context.props).some(
            (mark) =>
              mark.kind === 'delete' && mark.change === this.options.changeId
          )
        ) {
          wrappers.set(context.contentFrom, context);
        }
      }
    }
    if (wrappers.size === 0) return;

    const removed: Span[] = [...this.framedRemovals];
    const liveLandings = this.ops.flatMap((op) =>
      op.kind === 'insert' &&
      op.tokens.some(
        (token) =>
          token.kind === 'open' && !this.hasMarkKind(token.props, 'delete')
      )
        ? [op.at]
        : []
    );

    for (const wrapper of [...wrappers.values()].sort(
      (left, right) => right.path.length - left.path.length
    )) {
      if (
        liveLandings.some(
          (at) => at >= wrapper.contentFrom && at <= wrapper.contentTo
        ) ||
        this.holdsLiveContent(wrapper, removed)
      ) {
        continue;
      }
      this.ops.push({
        at: wrapper.contentFrom - 1,
        kind: 'props',
        props: this.withMarks(wrapper.props, [
          ...this.marks(wrapper.props),
          this.options.markOf('delete'),
        ]),
      });
      removed.push({
        from: wrapper.contentFrom - 1,
        to: wrapper.contentTo + 1,
      });
    }
  }

  private holdsLiveContent(
    element: Pick<Context, 'contentFrom' | 'contentTo' | 'path'>,
    removed: readonly Span[]
  ): boolean {
    const gone = (from: number, to: number) =>
      removed.some((span) => span.from <= from && to <= span.to);

    if (!isTextBlock(this.index.node(element.path))) {
      for (let from = element.contentFrom; from < element.contentTo;) {
        const child = getDefined(this.index.nodeStartingAt(from));

        from = child.to;
        if (gone(child.from, child.to)) continue;

        const live = !this.hasMarkKind(
          propsOf(this.index.node(child.path)),
          'delete'
        );
        const keepsAnEdge =
          !gone(child.from, child.from + 1) || !gone(child.to - 1, child.to);

        if (live && keepsAnEdge) return true;
        if (this.holdsLiveContent(child, removed)) return true;
      }

      return false;
    }

    return holdsLiveText(
      this.index,
      (props) => this.marks(props),
      element,
      removed
    );
  }

  private removedLiveContent(line: Context, from: number, to: number) {
    const { offsets, tokens } = this.index.slice(
      line.contentFrom,
      line.contentTo
    );
    const removed: Props[] = [];
    let leaf: Props | null = null;

    tokens.forEach((token, index) => {
      const at = line.contentFrom + offsets[index];

      if (token.kind === 'open') {
        const live = !this.hasMarkKind(token.props, 'delete');

        if (token.nodeKind === 'text') leaf = live ? token.props : null;
        else if (live && at >= from && at < to) removed.push(token.props);
      } else if (
        token.kind === 'text' &&
        leaf &&
        at < to &&
        at + token.text.length > from &&
        !removed.includes(leaf)
      ) {
        removed.push(leaf);
      }
    });

    return removed;
  }

  /**
   * Keep removed content in place under a delete mark. Each node decides by
   * its own marks: one's own pending insertion is removed for real, and
   * struck content stays as is. A move strikes everything it removes, over
   * other deletions and one's own insertion, which a move never withdraws.
   */
  private strike(
    from: number,
    to: number,
    startContext: readonly Context[],
    mode: StrikeMode,
    reinserted: ReadonlySet<string> = new Set(),
    moveId?: string
  ) {
    const stack: Context[] = [...startContext];
    const opened = new Set<number>();
    const removedTokens = this.index.slice(from, to);
    const local = removedTokens.tokens;
    const localOffsets = removedTokens.offsets;
    const closeOf = matchTokens(local);
    const { changeId, isOwn, markOf } = this.options;
    const struck = (marks: readonly AuthoredMark[]) =>
      marks.some(
        (mark) =>
          mark.kind === 'delete' &&
          (mode === 'delete' || mark.change === changeId) &&
          !reinserted.has(incarnationOf(mark))
      );
    // Another author's insertion inside one's own, as a move's copy of one's
    // own text, stays for that insertion's decision.
    const withdrawn = (marks: readonly AuthoredMark[]) => {
      const innermost = innermostInsert(marks);

      return mode === 'delete' && innermost !== undefined && isOwn(innermost);
    };
    // A node is removed outright only when everything inside it is withdrawn too,
    // so another author's pending content inside it stays to be decided.
    const withdrawnThroughout = (open: number, close: number) => {
      for (let inner = open; inner < close; inner += 1) {
        const token = local[inner];

        if (token.kind !== 'open') continue;

        const marks = this.marks(
          this.propsStartingAt(from + localOffsets[inner])
        );
        // An empty unmarked text, such as an inline element's spacer, holds
        // nothing to keep.
        const spacer =
          inner > open &&
          token.nodeKind === 'text' &&
          local[inner + 1]?.kind === 'close' &&
          marks.length === 0;

        const ownBoundary =
          mode === 'delete' &&
          token.nodeKind === 'element' &&
          marks.length > 0 &&
          marks.every(
            (mark) =>
              (mark.kind === 'split' || mark.kind === 'wrap') && isOwn(mark)
          );

        if (!spacer && !ownBoundary && !withdrawn(marks)) return false;
        if (
          token.nodeKind === 'element' &&
          this.options.holdsWithdrawal(
            this.propsStartingAt(from + localOffsets[inner])
          )
        ) {
          return false;
        }
      }

      return true;
    };
    const deleteMark = (): AuthoredMark => {
      const base = markOf('delete');

      return moveId !== undefined && base.kind === 'delete'
        ? { ...base, move: moveId }
        : base;
    };
    const strikeMark = (leaf: Context, position: number) =>
      mode === 'move'
        ? deleteMark()
        : (this.ownDeleteNear(leaf, position, to) ?? deleteMark());
    let openLeaf: Props | null = leafOf(startContext);
    let reopen: Props | null = null;
    let firstSplitLeaf: Context | null = null;
    const removedOpenByClose = new Map<number, number>();
    const wholeElementByClose = new Map<
      number,
      Readonly<{ open: number; props: Props; strikeOpIndex: number | null }>
    >();
    const keptElementChildren = new Map<
      Context,
      { removed: boolean; survived: boolean }
    >();
    // A container a suggestion deletes whole owns what is inside it, so
    // accepting it removes content whose own deletion is rejected. An Editing
    // write is accepted at once, so it leaves another author's pending
    // deletion to be decided.
    const deletedWhole = new Set<Context>();
    const ownsStruck = !isEditingChange(changeId);
    // A struck element whose every child is withdrawn keeps its default
    // child, so every element holds a child.
    const emptiedKeptElementAt = new Map<
      number,
      Readonly<{
        at: number;
        marks: readonly AuthoredMark[];
        site: readonly Props[];
      }>
    >();
    // Open tokens of wrappers a pending unwrap dissolves, which a frame's
    // command never saw.
    const unwrappedOpens = new Set<number>();
    const closedAt = new Map<number, Context>();
    const survivingIndexBefore = (index: number) => {
      let back = index - 1;

      for (;;) {
        const open = removedOpenByClose.get(back);

        if (open !== undefined) back = open - 1;
        else if (unwrappedOpens.has(back)) back -= 1;
        else return back;
      }
    };
    const boundaryMark = (previous: JsonToken | undefined): AuthoredMark => {
      if (
        this.options.origin === 'unwrap' ||
        previous?.kind !== 'close' ||
        previous.nodeKind !== 'element'
      ) {
        return markOf('unwrap');
      }

      const { at, author, change, inc, seq } = markOf('join');

      return {
        at,
        author,
        change,
        ...(inc === undefined ? {} : { inc }),
        key: this.options.createTagId(),
        kind: 'join',
        ...(seq === undefined ? {} : { seq }),
      };
    };

    const strikeTracking = mode === 'delete' ? this.activeTextStrike : null;
    const strikeParent = strikeTracking
      ? startContext.findLast((context) => context.kind === 'element')
      : undefined;
    const textStrikeState: { mark: AuthoredMark | null; pure: boolean } = {
      mark: null,
      pure: Boolean(
        strikeTracking && strikeParent && to <= strikeParent.contentTo
      ),
    };
    const noteTextStrike = (mark: AuthoredMark) => {
      if (!textStrikeState.pure) return;
      if (
        textStrikeState.mark &&
        (textStrikeState.mark.author !== mark.author ||
          textStrikeState.mark.change !== mark.change)
      ) {
        textStrikeState.pure = false;
      } else {
        textStrikeState.mark = mark;
      }
    };

    for (let index = 0; index < local.length; index += 1) {
      const token = local[index];
      const position = from + localOffsets[index];

      if (token.kind === 'text') {
        const leaf = stack.at(-1);

        if (!leaf || leaf.kind !== 'text') {
          throw new Error('Text tokens must sit inside a text node.');
        }

        const marks = this.marks(leaf.props);

        if (struck(marks)) continue;
        if (withdrawn(marks)) {
          textStrikeState.pure = false;
          this.ops.push({
            from: position,
            kind: 'remove',
            to: position + token.text.length,
          });
          continue;
        }
        if (!opened.has(leaf.contentFrom) && firstSplitLeaf !== leaf) {
          // Split the leaf so only the removed characters are struck.
          const mark = strikeMark(leaf, position);

          noteTextStrike(mark);
          const struckProps = this.withMarks(leaf.props, [...marks, mark]);

          this.ops.push({
            at: position,
            kind: 'insert',
            tokens: [closeToken('text'), openToken('text', struckProps)],
          });
          firstSplitLeaf = leaf;
          openLeaf = struckProps;
          if (leaf.contentTo > to) reopen = leaf.props;
        }
        continue;
      }

      if (token.kind === 'open') {
        const close = closeOf.get(index);
        const props = this.propsStartingAt(position);
        const entry = this.index.nodeStartingAt(position);
        const context: Context = {
          contentFrom: position + 1,
          contentTo: entry ? entry.contentTo : position + 1,
          kind: token.nodeKind,
          path: entry?.path ?? [],
          props,
        };
        const marks = this.marks(props);
        const removedOutright =
          close !== undefined && withdrawnThroughout(index, close);
        const parent = stack.at(-1);
        const parentChildren = parent && keptElementChildren.get(parent);

        if (token.nodeKind !== 'text' || removedOutright) {
          textStrikeState.pure = false;
        }
        if (parentChildren && !removedOutright) parentChildren.survived = true;
        else if (parentChildren) parentChildren.removed = true;
        if (close !== undefined) {
          if (removedOutright) {
            this.ops.push({
              from: position,
              kind: 'remove',
              to: from + localOffsets[close] + 1,
            });
            removedOpenByClose.set(close, index);
            index = close;
            continue;
          }
          const insideDeletedWhole =
            ownsStruck &&
            mode === 'delete' &&
            stack.some((above) => deletedWhole.has(above)) &&
            !marks.some(
              (mark) => mark.kind === 'delete' && mark.change === changeId
            );
          const strikeOpIndex =
            struck(marks) && !insideDeletedWhole ? null : this.ops.length;

          if (token.nodeKind === 'element') {
            wholeElementByClose.set(close, {
              open: index,
              props,
              strikeOpIndex,
            });
          }
          if (strikeOpIndex !== null) {
            const mark = deleteMark();

            if (token.nodeKind === 'text') noteTextStrike(mark);
            this.ops.push({
              at: position,
              kind: 'props',
              props: this.withMarks(props, [...marks, mark]),
            });
          }
          if (token.nodeKind === 'text') {
            index = close;
          } else {
            stack.push(context);
            if (strikeOpIndex !== null) deletedWhole.add(context);
            keptElementChildren.set(context, {
              removed: false,
              survived: false,
            });
          }
          continue;
        }

        stack.push(context);
        opened.add(context.contentFrom);

        if (token.nodeKind === 'text') {
          openLeaf = props;
          if (withdrawn(marks)) {
            textStrikeState.pure = false;
            continue;
          }
          if (struck(marks)) continue;

          const mark = strikeMark(context, context.contentFrom);

          noteTextStrike(mark);
          const struckProps = this.withMarks(props, [...marks, mark]);

          this.ops.push({ at: position, kind: 'props', props: struckProps });
          openLeaf = struckProps;
          // Letters left after the range keep the leaf's own marks. Text
          // written after a leaf the range takes whole lands in the leaf the
          // range starts in, as the frame wrote it, never in the leaf taken.
          reopen = context.contentTo > to ? props : leafOf(startContext);
          continue;
        }

        // The block after such a wrapper meets the boundary before it.
        if (
          this.options.framed &&
          marks.some((mark) => mark.kind === 'unwrap')
        ) {
          unwrappedOpens.add(index);
          openLeaf = null;
          continue;
        }

        const previousIndex = survivingIndexBefore(index);
        const previous = local[previousIndex];
        const mergeTarget = wholeElementByClose.get(previousIndex);
        // Withdrawing merges into the element before, which must be the one
        // the write merges into or one this change strikes, whose strike
        // becomes the boundary instead. Another change's struck element in
        // between takes a join, which lands past it.
        const withdrawsOwnBoundary =
          mode === 'delete' &&
          previous?.kind === 'close' &&
          (!mergeTarget ||
            mergeTarget.strikeOpIndex !== null ||
            this.marks(mergeTarget.props).some(
              (mark) => mark.kind === 'delete' && mark.change === changeId
            )) &&
          marks.some(
            (mark) =>
              (mark.kind === 'split' || mark.kind === 'wrap') && isOwn(mark)
          );

        if (withdrawsOwnBoundary) {
          const previousAt = from + localOffsets[previousIndex];

          this.ops.push({
            from: previousAt,
            kind: 'remove',
            to: previousAt + 1,
          });
          this.ops.push({ from: position, kind: 'remove', to: position + 1 });
          emptiedKeptElementAt.delete(previousIndex);
          this.dropEndsOf(closedAt.get(previousIndex), marks);
          if (mergeTarget) {
            const targetMarks = this.marks(mergeTarget.props);
            const withoutOwnDelete = targetMarks.filter(
              (mark) => !(mark.kind === 'delete' && mark.change === changeId)
            );
            const boundaryInsteadOfStrike: Op = {
              at: from + localOffsets[mergeTarget.open],
              kind: 'props',
              props: this.withMarks(mergeTarget.props, [
                ...withoutOwnDelete,
                boundaryMark(local[survivingIndexBefore(mergeTarget.open)]),
              ]),
            };

            if (mergeTarget.strikeOpIndex !== null) {
              this.ops[mergeTarget.strikeOpIndex] = boundaryInsteadOfStrike;
            } else if (withoutOwnDelete.length < targetMarks.length) {
              this.ops.push(boundaryInsteadOfStrike);
            }
          }
          continue;
        }

        const boundary = boundaryMark(previous);

        if (
          boundary.kind === 'join' &&
          !isEditingChange(changeId) &&
          !isTextBlock(this.index.node(context.path))
        ) {
          throw unrepresentable('Suggesting cannot join a container block.');
        }
        const joins =
          boundary.kind === 'join' ? marks.filter(this.isLiveJoin) : [];

        // A boundary a live pending join already removes is gone from the
        // frame's document, so the fold joins it again only when an Editing
        // write merges across it and turns that join into a `joined` claim.
        if (joins.length === 0 || this.editingMergesAcross(changeId, joins)) {
          this.ops.push({
            at: position,
            kind: 'props',
            props: this.withMarks(props, [
              ...marks.map((mark) =>
                joins.includes(mark) ? joinedOf(mark) : mark
              ),
              boundary,
            ]),
          });
        }
        openLeaf = null;
        continue;
      }

      const closed = stack.pop();
      const children = closed && keptElementChildren.get(closed);

      if (closed) closedAt.set(index, closed);

      if (closed && children?.removed && !children.survived) {
        const whole = wholeElementByClose.get(index);

        emptiedKeptElementAt.set(index, {
          at: position,
          marks: [
            ...this.marks(closed.props).filter(
              (mark) => mark.kind === 'insert' || mark.kind === 'delete'
            ),
            ...(whole && whole.strikeOpIndex !== null ? [deleteMark()] : []),
          ],
          site: [
            closed.props,
            ...stack.map((context) => context.props).reverse(),
          ],
        });
      }
      if (token.nodeKind === 'text') {
        openLeaf = null;
        reopen = null;
        if (closed && firstSplitLeaf === closed) firstSplitLeaf = null;
      }
    }
    // The resolver keeps an element while anything inside it survives, so the
    // fill carries the element's insertions and deletions, which decide it
    // with the element.
    for (const { at, marks, site } of emptiedKeptElementAt.values()) {
      const children = this.options.fill(site);

      if (children.length === 0) continue;
      this.ops.push({
        at,
        kind: 'insert',
        tokens: encodeNodes(
          children.map((child) =>
            this.options.dependencies.throughout(child, marks)
          )
        ).slice.tokens,
      });
    }

    if (
      textStrikeState.pure &&
      strikeTracking &&
      strikeParent &&
      textStrikeState.mark &&
      emptiedKeptElementAt.size === 0
    ) {
      this.textStrike = {
        author: textStrikeState.mark.author,
        blockPath: strikeParent.path,
        change: textStrikeState.mark.change,
        plainFrom: strikeTracking.plainFrom,
        plainTo: strikeTracking.plainTo,
      };
    }

    this.noteFramedRemoval(from, to, [...startContext, ...stack]);

    return {
      contexts: stack,
      openLeaf,
      reopen: reopen && openLeaf ? reopen : null,
    };
  }

  /**
   * Insert a step's new tokens after any struck run, marking inserted content
   * and restoring the leaf the document continues in. A move's landing keeps
   * the moved content's marks and adds the mover's insertion to each node.
   */
  private recordInsertion(
    input: Readonly<{
      after: number;
      at: number;
      closesWrap?: boolean;
      contexts: readonly Context[];
      inserted: PreparedTokenSlice;
      landing: boolean;
      openLeaf: Props | null;
      removedFrom: number;
      reopen?: Props | null;
      startContexts?: readonly Context[];
    }>
  ) {
    const { at, inserted, landing } = input;
    const output: JsonToken[] = [];
    const outputTextOffsets: number[] = [];
    const local = inserted.tokens;
    const closeOf = matchTokens(local);
    const stack: Context[] = [...input.contexts];
    const baseLeaf = input.reopen ?? leafOf(input.contexts);
    let outLeaf: Props | null = input.openLeaf;
    let outLength = 0;
    const emit = (token: JsonToken) => {
      output.push(token);
      outLength += token.kind === 'text' ? token.text.length : 1;
    };
    const closeLeaf = () => {
      if (outLeaf === null) return;
      emit(closeToken('text'));
      outLeaf = null;
    };
    const ensureLeaf = (props: Props) => {
      if (outLeaf !== null && jsonEqual(outLeaf, props)) return;
      closeLeaf();
      emit(openToken('text', props));
      outLeaf = props;
    };
    const claimOf = (marks: readonly AuthoredMark[]) => {
      const inserts = marks.filter((mark) => mark.kind === 'insert');
      const pending = inserts.filter((mark) => !isEditingChange(mark.change));
      const ownEditing = pending.length
        ? inserts.find(
            (mark) =>
              isEditingChange(mark.change) &&
              mark.change === this.options.changeId
          )
        : undefined;

      return ownEditing
        ? { insertion: ownEditing, outer: pending }
        : { insertion: innermostInsert(pending), outer: pending.slice(0, -1) };
    };
    const ownElement = () => {
      for (const context of [...stack].reverse()) {
        if (context.kind !== 'element') continue;

        // A block an Editing edit placed after a pending join carries an
        // Editing insertion that only says which join it goes with, so
        // nothing inside it is pending.
        const { insertion, outer } = claimOf(this.marks(context.props));

        if (!insertion) continue;
        // An element another author inserted inside one's own is theirs, so
        // what is written in it is a new suggestion, not one's outer insertion.
        if (!this.options.isOwn(insertion)) return null;

        const { type } = context.props;
        const mark = contentClaim(insertion);

        return {
          mark,
          marks: [...outer, mark],
          oneText: typeof type === 'string' && this.options.oneText(type),
        };
      }

      return null;
    };
    const inOneText = () => {
      const type = stack.findLast((context) => context.kind === 'element')
        ?.props.type;

      return typeof type === 'string' && this.options.oneText(type);
    };
    const joinedOneTextInserts = () =>
      inOneText() && baseLeaf
        ? this.oneTextMarksButOwnInserts(this.marks(baseLeaf))
        : null;
    const insertedMarks = () => {
      const own = ownElement();

      if (own) {
        return own.oneText && baseLeaf
          ? this.marks(baseLeaf).filter((mark) => mark.kind !== 'delete')
          : own.marks;
      }

      return [
        ...(joinedOneTextInserts() ?? this.containedInsertMarks(stack, at)),
        this.continuedOwnInsert(stack, at) ?? this.options.markOf('insert'),
      ];
    };
    const withInserted = (props: Props, added: readonly AuthoredMark[]) =>
      this.withMarks(withoutSpares(props), [...this.marks(props), ...added]);
    const insertedLeaves = new Set<Context>();
    const landed = (props: Props, follows?: string) => {
      const keepDeletedMarks = this.isEditing;
      const marks = this.withoutCuts(props).filter(
        (mark) => keepDeletedMarks || mark.kind !== 'delete'
      );
      const insert = this.options.markOf('insert');

      return this.withMarks(withoutSpares(props), [
        ...marks,
        follows === undefined ? insert : { ...insert, follows },
      ]);
    };
    let trailingLeafProps: Props | null = input.reopen ?? leafOf(stack);
    let closedElement = false;
    // The slice was written for the elements open where the replacement
    // starts, but a Suggesting insertion lands after the struck range, inside
    // the elements open where it ends. The slice's closes of elements the
    // struck range already closed are dropped, and inline elements only the
    // end has close before the slice writes into them. That holds only while each
    // piece of content lands in the element it was written for, or inline in
    // an element of the same type that the struck range joins to it, which
    // keeps content before the struck range.
    const elementsOf = (contexts: readonly Context[]) =>
      contexts.filter((context) => context.kind === 'element');
    const keyOf = (context: Context | undefined) => context?.path.join(',');
    const written = elementsOf(input.startContexts ?? input.contexts);
    const lands = elementsOf(input.contexts);
    const landKeys = new Set(lands.map(keyOf));
    const shared = new Set(
      written.map(keyOf).filter((key) => landKeys.has(key))
    );
    let closedByStrike = written.length - lands.length;
    let realigned = false;
    let misplaced = false;
    let reopened = false;
    const misplacedReplacement = () =>
      unrepresentable(
        'Suggesting cannot place this replacement after the content it replaces.'
      );
    const closeLanding = () => {
      for (; closedByStrike < 0; closedByStrike += 1) {
        const inner = lands.at(-1);

        if (misplaced || !inner || !this.options.isInline(inner.props)) {
          throw misplacedReplacement();
        }
        closeLeaf();
        if (stack.at(-1)?.kind === 'text') stack.pop();
        emit(closeToken('element'));
        const closed = stack.pop();

        if (closed) splitFrom.push(closed);
        lands.pop();
        closedElement = true;
        realigned = true;
      }
    };
    const place = (inline: boolean) => {
      if (reopened) return;
      closeLanding();

      const into = written.at(-1);
      const onto = lands.at(-1);
      const joined =
        inline &&
        into !== undefined &&
        onto !== undefined &&
        !shared.has(keyOf(into)) &&
        !shared.has(keyOf(onto)) &&
        into.props.type === onto.props.type &&
        input.removedFrom > into.contentFrom + 1;

      if (keyOf(into) !== keyOf(onto) && !joined) misplaced = true;
      if (misplaced && realigned) throw misplacedReplacement();
    };
    // A split closes elements innermost first and its continuations reopen
    // them outermost first, so each continuation pops the element it continues.
    const splitFrom: Context[] = [];
    // Where each continuation's open token sits in `output`.
    const halfAt = new Map<Context, number>();
    const endsOf = (line: Context) => {
      const index = halfAt.get(line);
      const token = index === undefined ? undefined : output[index];

      return readMembers(token?.kind === 'open' ? token.props : line.props);
    };
    const keepEnds = (line: Context, ends: readonly SplitEnd[]) => {
      const index = halfAt.get(line);
      const token = index === undefined ? undefined : output[index];
      const kept = (props: Props) =>
        withMembers(props, [
          ...readMembers(props).filter((member) => !isSplitEnd(member)),
          ...ends,
        ]);

      if (index !== undefined && token?.kind === 'open') {
        const half = openToken(token.nodeKind, kept(token.props));

        this.splitHalves.add(half);
        output[index] = half;
      } else if (line.path.length > 0) {
        this.ops.push({
          at: line.contentFrom - 1,
          kind: 'props',
          props: kept(line.props),
        });
      }
    };

    // Text that lands directly in an element holding blocks, or in the root,
    // goes into the block the schema completes it with, recorded as the
    // writer's insertion. A split in such an element, as Enter writes it,
    // splits that block, and the block after the split is a fill too.
    let filled = 0;
    const fills = new Set<Context>();
    const fillAt = (leaf = false, root = false) => {
      const top = stack.at(-1);

      if (
        !this.options.framed ||
        (top ? top.kind !== 'element' : !root) ||
        outLeaf !== null
      ) {
        return;
      }

      const [first] = this.options.fill(
        stack.map((context) => context.props).reverse()
      );

      if (!first || typeof first.text === 'string' || !first.children) return;

      const { children, ...props } = first;
      const withInsertMark = (marked: Props) =>
        this.withMarks(marked, [
          ...this.marks(marked),
          this.options.markOf('insert'),
        ]);
      const fillProps = withInsertMark(props);
      const fill: Context = {
        contentFrom: at,
        contentTo: at,
        kind: 'element',
        path: [],
        props: fillProps,
      };

      emit(openToken('element', fillProps));
      stack.push(fill);
      fills.add(fill);
      filled += 1;

      const [text] = children as JsonNode[];

      if (leaf && text && typeof text.text === 'string') {
        const { text: _text, ...leafProps } = text;

        ensureLeaf(withInsertMark(leafProps));
        stack.push({ ...fill, kind: 'text', props: outLeaf ?? leafProps });
      }
    };
    const [first] = local;
    const splitsFill = first?.kind === 'close' && !input.closesWrap;

    if (splitsFill) fillAt(first.nodeKind === 'text', true);

    const unfill = () => {
      if (filled === 0) return;
      closeLeaf();
      for (; filled > 0; filled -= 1) {
        emit(closeToken('element'));
        stack.pop();
      }
    };

    for (let index = 0; index < local.length; index += 1) {
      const token = local[index];

      if (token.kind !== 'text' && !splitsFill) unfill();
      if (token.kind === 'text') {
        place(true);
        fillAt(false, true);
        const leaf = stack.at(-1);
        const leafProps =
          leaf && leaf.kind === 'text' ? leaf.props : ({} as Props);
        const desired = landing
          ? landed(leafProps)
          : leaf && insertedLeaves.has(leaf)
            ? leaf.props
            : this.suggestedTextProps(
                this.options.composedLeaf && leaf?.kind === 'text'
                  ? {
                      ...leaf,
                      props: this.withMarks(
                        this.options.composedLeaf,
                        this.marks(leaf.props)
                      ),
                    }
                  : leaf,
                at,
                ownElement(),
                inOneText()
              );

        ensureLeaf(desired);
        for (let offset = 0; offset < token.text.length; offset += 1) {
          outputTextOffsets.push(outLength + offset);
        }
        emit(textToken(token.text));
        continue;
      }

      const close = token.kind === 'open' ? closeOf.get(index) : undefined;

      if (token.kind === 'open' && close !== undefined) {
        place(token.nodeKind === 'text' || this.options.isInline(token.props));
        closeLeaf();
        const subtree = local.slice(index, close + 1);
        const added = landing ? null : insertedMarks();
        const source =
          closedElement &&
          token.nodeKind === 'element' &&
          !this.options.isInline(token.props)
            ? splitFrom.at(-1)
            : undefined;
        const follows =
          source?.kind === 'element' && !this.options.isInline(source.props)
            ? this.followedBy(source.props)
            : undefined;
        let rootAdded = added;

        if (added && follows !== undefined) {
          const own = incarnationOf(this.options.markOf('insert'));
          const ownIndex = added.findLastIndex(
            (mark) => mark.kind === 'insert' && incarnationOf(mark) === own
          );
          const markAt =
            ownIndex !== -1
              ? ownIndex
              : added.findLastIndex((mark) => mark.kind === 'insert');

          if (markAt !== -1) {
            rootAdded = added.map((mark, pos) =>
              pos === markAt && mark.kind === 'insert'
                ? { ...mark, follows }
                : mark
            );
          }
        }

        for (const [offset, item] of subtree.entries()) {
          if (item.kind === 'text') {
            for (let char = 0; char < item.text.length; char += 1) {
              outputTextOffsets.push(outLength + char);
            }
          } else {
            outputTextOffsets.push(outLength);
          }
          const isRoot = offset === 0;

          emit(
            item.kind !== 'open'
              ? item
              : openToken(
                  item.nodeKind,
                  added === null
                    ? landed(item.props, isRoot ? follows : undefined)
                    : withInserted(
                        item.props,
                        isRoot ? (rootAdded ?? added) : added
                      )
                )
          );
        }
        index = close;
        continue;
      }

      if (token.kind === 'open') {
        // A continuation: an element opened before any close encloses what
        // follows it, as a wrap writes it, and after a close splits its
        // block. A text continues the leaf the document goes on in, which is
        // opened once its properties are known.
        closeLanding();
        reopened = true;
        closeLeaf();
        outputTextOffsets.push(outLength);
        const insertedLeaf =
          token.nodeKind === 'text' &&
          !landing &&
          this.options.origin === 'slice';
        const continuing: Context = {
          contentFrom: at,
          contentTo: at,
          kind: token.nodeKind,
          path: [],
          props: insertedLeaf
            ? withInserted(token.props, insertedMarks())
            : token.props,
        };

        stack.push(continuing);
        if (insertedLeaf) insertedLeaves.add(continuing);
        if (token.nodeKind === 'text') {
          trailingLeafProps = this.continuedLeafProps(baseLeaf, token.props);
          continue;
        }
        // A continuation keeps the pending insertion or deletion of the
        // element it continues, whose existence it shares, and the pending
        // writes of each property it keeps.
        const continued = closedElement ? splitFrom.pop() : undefined;
        const marks = continued ? this.marks(continued.props) : [];
        const dropped = continued
          ? this.droppedOnSplit(continued, token.props, marks)
          : null;
        const inherited = marks.filter(
          (mark) =>
            mark.kind === 'insert' ||
            mark.kind === 'delete' ||
            (mark.kind === 'format' && !dropped?.has(mark.key))
        );
        const own = ownElement();
        // Text that survives rejecting one's own insertion needs the split's
        // own claim to come back together.
        const suggested =
          !own ||
          (continued !== undefined &&
            continued.path.length > 0 &&
            !this.rejectingEmpties(this.index.node(continued.path), own.mark));
        const claim =
          this.continuedOwnInsert(input.contexts, at) ??
          this.options.markOf('split');
        const rightCuts = this.splitInline(
          continued,
          token.props,
          suggested,
          claim
        );
        const splitTags =
          continued &&
          rightCuts?.some((mark) => isCut(mark) && mark.side === 'start')
            ? this.splitHistoryTags(
                continued,
                token.props,
                marks,
                dropped,
                claim
              )
            : [];
        const splitKeys = new Set(splitTags.map((tag) => tag.key));

        if (continued && fills.has(continued)) {
          fills.add(getDefined(stack.at(-1)));
          filled += 1;
        }

        // A slot can force the tail's type, so the split writes the tail's
        // type over the type it split from, even an equal one, and rejecting
        // it reads the type back.
        const writesType =
          continued !== undefined &&
          closedElement &&
          suggested &&
          !rightCuts &&
          this.options.slotted(this.containerType(continued.path));
        const isTypeTag = (mark: AuthoredMark) =>
          mark.kind === 'format' && mark.key === 'type';
        const carried = writesType
          ? [
              ...inherited.filter((mark) => !isTypeTag(mark)),
              ...this.splitTypeTags(
                continued,
                token.props,
                inherited.filter((mark): mark is FormatTag => isTypeTag(mark)),
                claim
              ),
            ]
          : inherited;

        const split =
          suggested && !rightCuts && closedElement
            ? this.splitOf(
                continued,
                claim,
                token.props,
                dropped,
                stack
                  .slice(0, -1)
                  .filter((context) => context.kind === 'element')
              )
            : null;
        // The end of the line this split cuts now ends its right half, and a
        // keyed split leaves its own end on that line.
        const source =
          continued && closedElement && !this.options.isInline(continued.props)
            ? continued
            : undefined;
        const ends = source ? endsOf(source).filter(isSplitEnd) : [];
        const marked = this.withMarks(token.props, [
          ...this.marks(token.props),
          ...carried.filter(
            (mark) => mark.kind !== 'format' || !splitKeys.has(mark.key)
          ),
          ...splitTags,
          ...(rightCuts ?? []),
          ...(suggested && !rightCuts
            ? [split ?? this.options.markOf('wrap')]
            : []),
        ]);
        const half = openToken(
          'element',
          ends.length > 0
            ? withMembers(marked, [...readMembers(marked), ...ends])
            : marked
        );

        const end =
          split?.key === undefined
            ? null
            : splitEndOf({ ...split, key: split.key });

        if (source && (ends.length > 0 || end)) {
          keepEnds(source, end ? [end] : []);
        }
        halfAt.set(continuing, output.length);
        this.splitHalves.add(half);
        emit(half);
        continue;
      }

      // A structural close of a container open at the insertion point.
      if (token.nodeKind === 'text') {
        outputTextOffsets.push(outLength);
        closeLeaf();
        stack.pop();
        trailingLeafProps = null;
        continue;
      }
      closeLanding();
      written.pop();
      if (closedByStrike > 0) {
        if (misplaced) throw misplacedReplacement();
        closedByStrike -= 1;
        realigned = true;
        closeLeaf();
        outputTextOffsets.push(outLength);
        continue;
      }
      lands.pop();
      closeLeaf();
      outputTextOffsets.push(outLength);
      emit(token);
      const closed = stack.pop();

      if (closed) splitFrom.push(closed);
      if (closed && fills.has(closed)) filled -= 1;
      closedElement = true;
    }

    // An insertion that ends by opening the next leaf, as Enter does, leaves
    // the caret inside that leaf, so the leaf opens before the insertion ends.
    if (trailingLeafProps !== null && local.at(-1)?.kind === 'open') {
      ensureLeaf(trailingLeafProps);
    }
    outputTextOffsets.push(outLength);
    if (filled > 0) {
      trailingLeafProps = null;
      unfill();
    }
    if (trailingLeafProps === null) closeLeaf();
    else ensureLeaf(trailingLeafProps);

    if (output.length > 0) {
      this.ops.push({ at, kind: 'insert', tokens: output });
    }
    if (inserted.length > 0) {
      this.pieces.push({
        afterFrom: input.after,
        afterTo: input.after + inserted.length,
        at,
        kind: 'inserted',
        offsets: outputTextOffsets,
      });
    }
    if (at > input.removedFrom) {
      this.pushRemoved(input.after, input.removedFrom, at);
    }
  }

  /**
   * A split of an inline element: the left fragment's `end` cuts move to the
   * new right fragment, and a suggested split adds a cut, its `end` on the
   * left fragment and its `start` on the right. Returns the right fragment's
   * cut tags, or `null` when it gets none.
   */
  private splitInline(
    continued: Context | undefined,
    rightProps: Props,
    suggested: boolean,
    claim: AuthoredMark
  ): AuthoredMark[] | null {
    if (
      !continued ||
      continued.path.length === 0 ||
      !this.options.isInline(continued.props)
    ) {
      return null;
    }

    const marks = this.marks(continued.props);
    const moved = marks.filter((mark) => isCut(mark) && mark.side === 'end');

    if (!suggested && moved.length === 0) return null;

    const keptUnique: Record<string, EditorJsonValue> = {};

    if (suggested && this.options.unique) {
      for (const key of this.options.unique.keys()) {
        if (
          Object.hasOwn(continued.props, key) &&
          !Object.hasOwn(rightProps, key)
        ) {
          const val = continued.props[key];

          if (isEditorJsonValue(val)) {
            keptUnique[key] = val;
          }
        }
      }
    }
    const kept = Object.keys(keptUnique).length > 0 ? keptUnique : undefined;
    const { at, author, change, inc } = claim;
    const cut = suggested
      ? {
          at,
          author,
          change,
          ...(inc === undefined ? {} : { inc }),
          cut: this.options.createTagId(),
          kind: 'split' as const,
        }
      : null;
    this.ops.push({
      at: continued.contentFrom - 1,
      kind: 'props',
      props: this.withMarks(continued.props, [
        ...marks.filter((mark) => !moved.includes(mark)),
        ...(cut ? [{ ...cut, side: 'end' as const }] : []),
      ]),
    });

    return [
      ...moved,
      ...(cut
        ? [{ ...cut, ...(kept ? { kept } : {}), side: 'start' as const }]
        : []),
    ];
  }

  private splitHistoryTags(
    source: Context,
    output: Props,
    marks: readonly AuthoredMark[],
    dropped: ReadonlySet<string> | null,
    claim: AuthoredMark
  ): readonly FormatTag[] {
    const keys = new Set(
      [
        ...Object.keys(source.props).filter(
          (key) => key !== AUTHORED_MARKS_KEY && !Object.hasOwn(output, key)
        ),
        ...(dropped ?? []),
      ].filter((key) => !this.options.unique?.has(key))
    );

    if (keys.size === 0) return [];
    const { source: origin, standing, commitWriteId } = this.options;
    const { at, author, change, inc } = claim;
    const copies = marks.filter(
      (mark): mark is FormatTag => mark.kind === 'format' && keys.has(mark.key)
    );

    return recordFormats({
      keys,
      next: output,
      ownInsertion: false,
      previous: source.props,
      source: origin,
      standing,
      tags: copies,
      writer: {
        at,
        author,
        change,
        ...(inc === undefined ? {} : { inc }),
        // The split's tag sits over every copy, its own change's included.
        isOwn: () => false,
        commitWriteId,
      },
    }).map((tag) => (copies.includes(tag) ? tag : { ...tag, split: change }));
  }

  /**
   * The leaf a split or an insertion continues the document in: the review
   * leaf's marks with the other properties the edit changed, which Suggesting
   * records as that text's format change.
   */
  private continuedLeafProps(base: Props | null, next: Props): Props {
    if (!base) return next;

    return (
      this.formattedProps(base, this.withMarks(next, this.marks(base))) ?? base
    );
  }

  private suggestedTextProps(
    leaf: Context | undefined,
    at: number,
    ownElement: Readonly<{
      mark: AuthoredMark;
      marks: readonly AuthoredMark[];
      oneText: boolean;
    }> | null,
    inOneText: boolean
  ): Props {
    if (!leaf || leaf.kind !== 'text') {
      return this.withMarks(
        {},
        ownElement ? ownElement.marks : [this.options.markOf('insert')]
      );
    }

    const marks = this.marks(leaf.props);
    const innermost = innermostInsert(marks);
    // Text whose innermost insertion is another author's is theirs, so typing
    // in it nests a new insertion inside theirs that a delete withdraws, even
    // in one's own pending element, unless that element is one-text.
    const foreign = innermost !== undefined && !this.options.isOwn(innermost);
    const struck = marks.some((mark) => mark.kind === 'delete');

    if (innermost && !foreign && !struck) return withoutHeld(leaf.props);
    if (ownElement && (ownElement.oneText || !foreign)) {
      // Text in one's own pending element carries that element's insert mark,
      // so a late edit is reviewable; a one-text element cannot split.
      const live = marks.filter(
        (mark) => mark.kind !== 'delete' && mark.kind !== 'format'
      );

      return this.withMarks(
        leaf.props,
        ownElement.oneText
          ? marks.filter((mark) => mark.kind !== 'delete')
          : [...live, ...ownElement.marks],
        true
      );
    }

    const kept = inOneText
      ? this.oneTextMarksButOwnInserts(marks)
      : leaf.contentFrom < at && at < leaf.contentTo
        ? marks.filter((mark) => mark.kind === 'insert')
        : this.sharedNeighborInserts(leaf, at);

    return this.withMarks(
      leaf.props,
      [
        ...kept,
        this.continuedOwnInsert([leaf], at) ?? this.options.markOf('insert'),
      ],
      true
    );
  }

  /**
   * Insert marks an edge insertion keeps: only those on both sides of it, in
   * the left side's order.
   */
  private sharedNeighborInserts(leaf: Context, at: number) {
    const leftEdge = at === leaf.contentFrom;
    const neighbor = this.neighborLeaf(leaf, leftEdge ? -1 : 1);

    if (!neighbor) return [];

    const inserts = (props: Props) =>
      this.marks(props).filter((mark) => mark.kind === 'insert');
    const [left, right] = leftEdge
      ? [inserts(neighbor), inserts(leaf.props)]
      : [inserts(leaf.props), inserts(neighbor)];
    const keys = new Set(right.map(incarnationOf));

    return left.filter((mark) => keys.has(incarnationOf(mark)));
  }

  private editingMergesAcross(change: string, joins: readonly AuthoredMark[]) {
    return (
      isEditingChange(change) &&
      joins.every(
        (join) =>
          !isEditingChange(join.change) &&
          !this.frameJoins().followed.has(linkOf(join)) &&
          join.kind === 'join' &&
          join.key !== undefined &&
          this.frameJoins().holders.get(join.key) === 1
      )
    );
  }

  /** The pending join a block with these marks carries or goes with. */
  private followedBy(props: Props) {
    const marks = this.marks(props);
    const join = marks.find(this.isLiveJoin);

    return join ? linkOf(join) : marks.map(followsOf).find(Boolean);
  }

  private splitOf(
    source: Context | undefined,
    claim: AuthoredMark,
    tail: Props,
    dropped: ReadonlySet<string> | null,
    openElements: readonly Context[]
  ): Extract<AuthoredMark, Readonly<{ cut?: undefined; kind: 'split' }>> {
    const { at, author, change, inc } = claim;
    const follows = source ? this.followedBy(source.props) : undefined;
    const place =
      source && source.path.length > 0 && !isEditingChange(change)
        ? this.splitPlace(source.path, openElements)
        : null;

    return {
      at,
      author,
      change,
      ...(inc === undefined ? {} : { inc }),
      ...(follows === undefined ? {} : { follows }),
      ...(source && place
        ? { gave: this.gaveOf(source.props, tail, dropped, place) }
        : {}),
      ...(source &&
      !isEditingChange(change) &&
      !this.options.isInline(source.props)
        ? { key: this.options.createTagId() }
        : {}),
      kind: 'split',
    };
  }

  private splitPlace(
    path: readonly number[],
    openElements: readonly Context[]
  ): SplitPlace {
    const parent = openElements.at(-1);

    return {
      continuationAncestors: openElements
        .map((context) =>
          context.path.length === 0
            ? context.props
            : (this.propsWrittenAtStart.get(context.contentFrom - 1) ??
              context.props)
        )
        .reverse(),
      continuationIndex:
        parent?.path.length === 0
          ? 0
          : getDefined(path[parent?.path.length ?? 0]) + 1,
      sourceAncestors: path
        .slice(1)
        .map((_, depth) => propsOf(this.index.node(path.slice(0, depth + 1))))
        .reverse(),
    };
  }

  private gaveOf(
    source: Props,
    tail: Props,
    dropped: ReadonlySet<string> | null,
    place: SplitPlace
  ) {
    const keeps = this.options.splitKeepsIn(source, tail, place);
    const split = this.marks(source).find(
      (mark) => mark.kind === 'split' && mark.cut === undefined
    );

    return gaveBy(
      source,
      split?.gave && { gave: split.gave, incarnation: incarnationOf(split) },
      tail,
      this.options.joinCompares,
      (key) => keeps(key, ownOf(source, key)),
      dropped ?? new Set(),
      this.declaredAtEitherPlace(source, tail, place)
    );
  }

  private declaredAtEitherPlace(
    source: Props,
    tail: Props,
    place: SplitPlace
  ): ReadonlyMap<string, unknown> {
    return new Map([
      ...[...this.options.declaredIn(source, place.sourceAncestors).keys()].map(
        (key) => [key, undefined] as const
      ),
      ...this.options.declaredIn(tail, place.continuationAncestors),
    ]);
  }

  private containerType(path: readonly number[]) {
    if (path.length < 2) return null;
    const { type } = this.index.node(path.slice(0, -1));

    return typeof type === 'string' ? type : null;
  }

  /** The type tags of a split's tail, with the split's write over `tags`. */
  private splitTypeTags(
    source: Context,
    tail: Props,
    tags: readonly FormatTag[],
    claim: AuthoredMark
  ) {
    const { isOwn, source: origin, standing, commitWriteId } = this.options;
    const { at, author, change, inc } = claim;

    return recordFormats({
      keys: ['type'],
      next: tail,
      ownInsertion: false,
      previous: source.props,
      source: origin,
      standing,
      tags,
      writer: {
        at,
        author,
        change,
        ...(inc === undefined ? {} : { inc }),
        isOwn,
        commitWriteId,
      },
    });
  }

  private rejectingEmpties(node: unknown, own: AuthoredMark): boolean {
    const { children, text } = node as {
      children?: readonly unknown[];
      text?: unknown;
    };

    if (typeof text === 'string') {
      return (
        text === '' ||
        this.marks(propsOf(node)).some(
          (mark) =>
            mark.kind === 'insert' && incarnationOf(mark) === incarnationOf(own)
        )
      );
    }

    return (children ?? []).every((child) => this.rejectingEmpties(child, own));
  }

  private oneTextMarksButOwnInserts(marks: readonly AuthoredMark[]) {
    return marks.filter(
      (mark) =>
        mark.kind === 'format' ||
        (mark.kind === 'insert' && !this.options.isOwn(mark))
    );
  }

  private continuedOwnInsert(stack: readonly Context[], at: number) {
    const leaf = stack.at(-1);
    const candidates: Props[] = [];

    if (leaf?.kind === 'text') {
      candidates.push(leaf.props);
      if (at === leaf.contentFrom || at === leaf.contentTo) {
        const neighbor = this.neighborLeaf(
          leaf,
          at === leaf.contentFrom ? -1 : 1
        );

        if (neighbor) candidates.push(neighbor);
      }
    } else {
      const ownSplitOfEmptyBlock =
        leaf && at === leaf.contentFrom && at === leaf.contentTo
          ? this.marks(leaf.props).find(
              (mark) =>
                mark.kind === 'split' &&
                !isCut(mark) &&
                this.options.isOwn(mark)
            )
          : undefined;

      if (ownSplitOfEmptyBlock) {
        const { at: time, author, change, inc } = ownSplitOfEmptyBlock;

        return {
          at: time,
          author,
          change,
          ...(inc === undefined ? {} : { inc }),
          kind: 'insert',
        } satisfies AuthoredMark;
      }
      for (const direction of [-1, 1] as const) {
        const point = this.index.pointAt(at, direction);

        if (
          point &&
          (!leaf ||
            leaf.path.every((index, depth) => point.path[depth] === index))
        ) {
          candidates.push(...this.textsBeside(point.path, direction));
        }
      }
    }

    for (const props of candidates) {
      const marks = this.marks(props);

      if (marks.some((mark) => mark.kind === 'delete')) continue;

      const innermost = innermostInsert(marks);

      if (innermost && this.options.isOwn(innermost)) return innermost;
    }

    return null;
  }

  private containedInsertMarks(stack: readonly Context[], at: number) {
    const leaf = stack.at(-1);

    if (!leaf || leaf.kind !== 'text') return [];
    if (!(leaf.contentFrom < at && at < leaf.contentTo)) return [];

    return this.marks(leaf.props).filter(
      (mark) => mark.kind === 'insert' && !this.options.isOwn(mark)
    );
  }

  /**
   * One's own pending deletion right beside a struck run takes it in, so
   * repeated Backspace or Delete grows one deletion instead of many.
   */
  private ownDeleteNear(leaf: Context, from: number, to: number) {
    const neighbors = [
      from === leaf.contentFrom ? this.neighborLeaf(leaf, -1) : null,
      to >= leaf.contentTo ? this.neighborLeaf(leaf, 1) : null,
    ];

    for (const props of neighbors) {
      const own = props
        ? this.marks(props).find(
            (mark) => mark.kind === 'delete' && this.options.isOwn(mark)
          )
        : undefined;

      if (own) return own;
    }

    return null;
  }

  /** A split at a text's end leaves an empty leaf for a write to look past. */
  private textsBeside(path: readonly number[], direction: -1 | 1) {
    const parentPath = path.slice(0, -1);
    const siblings = (
      parentPath.length === 0
        ? this.index.value
        : (this.index.node(parentPath) as JsonRecord).children
    ) as readonly JsonRecord[];
    const texts: Props[] = [];

    for (
      let index = path.at(-1) ?? 0;
      typeof siblings[index]?.text === 'string';
      index += direction
    ) {
      texts.push(propsOf(siblings[index]));
      if (siblings[index].text !== '') break;
    }

    return texts;
  }

  private neighborLeaf(leaf: Context, direction: -1 | 1): Props | null {
    const parentPath = leaf.path.slice(0, -1);
    const index = leaf.path.at(-1) ?? 0;
    const siblings =
      parentPath.length === 0
        ? this.index.value
        : ((this.index.node(parentPath) as JsonRecord)
            .children as readonly unknown[]);
    const sibling = siblings?.[index + direction] as JsonRecord | undefined;

    return sibling && typeof sibling.text === 'string'
      ? propsOf(sibling)
      : null;
  }

  private dropEndsOf(
    line: Context | undefined,
    withdrawn: readonly AuthoredMark[]
  ) {
    const links = new Set(
      withdrawn.flatMap((mark) => (isKeyedSplit(mark) ? [linkOf(mark)] : []))
    );
    const members = line ? readMembers(line.props) : [];
    const kept = members.filter(
      (member) => !isSplitEnd(member) || !links.has(linkOf(member))
    );

    if (line && line.path.length > 0 && kept.length < members.length) {
      this.ops.push({
        at: line.contentFrom - 1,
        kind: 'props',
        props: withMembers(line.props, kept),
      });
    }
  }

  private reconcileSplitEnds() {
    const within = (spans: readonly Span[], { from, to }: IndexedNodeRange) =>
      spans.some((span) => span.from <= from && to <= span.to);
    const removals = this.ops.flatMap((op) =>
      op.kind === 'remove' ? [op] : []
    );
    const takenAway = (entry: IndexedNodeRange) =>
      within(this.movedFrom, entry) || within(removals, entry);
    const leavesPosition = (holder: IndexedNodeRange) =>
      within(removals, holder) ||
      (within(this.movedFrom, holder) &&
        isEditingChange(this.options.changeId));
    const updateLineProps = (
      at: number,
      transform: (props: Props) => Props | null
    ) => {
      const existing = this.ops.findLastIndex(
        (op) => op.kind === 'props' && op.at === at
      );
      const current =
        existing !== -1 && this.ops[existing]?.kind === 'props'
          ? this.ops[existing].props
          : this.propsStartingAt(at);
      const next = transform(current);

      if (!next) return;
      if (existing !== -1) {
        this.ops[existing] = { at, kind: 'props', props: next };
      } else {
        this.ops.push({ at, kind: 'props', props: next });
      }
    };
    const survivingBefore = (entry: IndexedNodeRange) => {
      let cursor = entry.from;

      while (cursor > 0) {
        const previous = this.index
          .nodeRangesTouching(cursor - 1, cursor)
          .find(
            (candidate) =>
              candidate.kind === 'element' &&
              candidate.to === cursor &&
              candidate.path.length === entry.path.length
          );

        if (!previous) return undefined;
        if (!takenAway(previous)) return previous;
        cursor = previous.from;
      }

      return undefined;
    };
    const holders = new Map<number, IndexedNodeRange>();
    const withdrawnLinks = new Set<string>();
    const note = (entry: IndexedNodeRange) => {
      if (
        entry.kind === 'element' &&
        readMembers(this.propsStartingAt(entry.from)).some(isSplitEnd)
      ) {
        holders.set(entry.from, entry);
      }
    };

    for (const op of this.ops) {
      if (op.kind === 'insert' && op.at > 0) {
        for (const entry of this.index.nodeRangesTouching(op.at - 1, op.at)) {
          if (entry.to === op.at) note(entry);
        }
      }
    }
    for (const span of this.movedFrom) {
      for (const entry of this.index.nodeRangesTouching(span.from, span.to)) {
        if (within([span], entry)) note(entry);
      }
    }
    const stripWithdrawnEnds = (at: number, links: Set<string>) => {
      updateLineProps(at, (props) => {
        const members = readMembers(props);
        const kept = members.filter((member) => {
          if (!isSplitEnd(member)) return true;
          const link = splitLinkOf(member);

          if (!links.has(link)) return true;
          links.delete(link);

          return false;
        });

        return kept.length < members.length ? withMembers(props, kept) : null;
      });
    };

    for (const span of removals) {
      for (const entry of this.index.nodeRangesTouching(span.from, span.to)) {
        if (!within([span], entry) || entry.kind !== 'element') continue;
        note(entry);
        if (within(this.movedFrom, entry)) continue;
        const localLinks = new Set<string>();

        for (const mark of readAuthoredMarks(
          this.propsStartingAt(entry.from)
        )) {
          if (isKeyedSplit(mark)) localLinks.add(splitLinkOf(mark));
        }
        if (localLinks.size === 0) continue;

        const before = survivingBefore(entry);

        if (before) stripWithdrawnEnds(before.from, localLinks);
        for (const link of localLinks) withdrawnLinks.add(link);
      }
    }
    if (withdrawnLinks.size > 0) {
      this.index.elementsOpeningIn(0, this.index.length, (_node, from) => {
        if (withdrawnLinks.size === 0) return;

        const entry = this.index.nodeStartingAt(from);

        if (!entry || takenAway(entry)) return;
        stripWithdrawnEnds(from, withdrawnLinks);
      });
    }
    for (const holder of holders.values()) {
      const half = this.index.nodeStartingAt(holder.to);

      if (
        !half ||
        half.kind !== 'element' ||
        half.path.length !== holder.path.length ||
        takenAway(half)
      ) {
        continue;
      }

      const cut = new Set(
        readAuthoredMarks(this.propsStartingAt(half.from)).flatMap((mark) =>
          isKeyedSplit(mark) ? [splitLinkOf(mark)] : []
        )
      );
      const ends = readMembers(this.propsStartingAt(holder.from)).filter(
        (member): member is SplitEnd =>
          isSplitEnd(member) && cut.has(splitLinkOf(member))
      );

      if (ends.length === 0) continue;

      const into = this.ops.findLastIndex(
        (op) =>
          op.kind === 'insert' &&
          op.at === half.from &&
          lastBlockIn(op.tokens) !== -1
      );
      const before =
        into === -1 && holder.from > 0 && leavesPosition(holder)
          ? survivingBefore(holder)
          : undefined;

      if (into === -1 && !before) continue;
      this.takeEndsOff(holder, ends, within(removals, holder));
      if (before) {
        updateLineProps(before.from, (props) =>
          withMembers(props, [...readMembers(props), ...ends])
        );
        continue;
      }

      const op = getDefined(this.ops[into]);

      if (op.kind !== 'insert') continue;

      const last = lastBlockIn(op.tokens);

      this.ops[into] = {
        ...op,
        tokens: op.tokens.map((token, at) =>
          at === last && token.kind === 'open'
            ? openToken(
                token.nodeKind,
                withMembers(token.props, [...readMembers(token.props), ...ends])
              )
            : token
        ),
      };
    }
  }

  private takeEndsOff(
    holder: IndexedNodeRange,
    ends: readonly SplitEnd[],
    removed: boolean
  ) {
    const gone = new Set(ends.map((end) => canonicalJsonKey(end)));
    const without = (props: Props) => {
      const members = readMembers(props);
      const kept = members.filter(
        (member) => !gone.has(canonicalJsonKey(member))
      );

      return kept.length < members.length ? withMembers(props, kept) : null;
    };
    const props = removed ? null : without(this.propsStartingAt(holder.from));

    if (props) this.ops.push({ at: holder.from, kind: 'props', props });
    this.ops.forEach((op, index) => {
      if (op.kind !== 'insert') return;

      let changed = false;
      const tokens = op.tokens.map((token) => {
        const stripped = token.kind === 'open' && without(token.props);

        if (!stripped) return token;
        changed = true;

        return openToken(token.nodeKind, stripped);
      });

      if (changed) this.ops[index] = { ...op, tokens };
    });
  }

  private composedProps() {
    const propsAt = new Map<number, Props>();

    for (const op of this.ops) {
      if (op.kind !== 'props') continue;

      const original = this.propsStartingAt(op.at);

      propsAt.set(
        op.at,
        applyPropertyModifications(
          propsAt.get(op.at) ?? original,
          semanticPropertyModifications(original, op.props, isMarksKey)
        )
      );
    }

    return propsAt;
  }

  private freshCopyKeys() {
    const { change } = this.options.markOf('insert');

    this.ops.forEach((op, index) => {
      if (
        op.kind !== 'insert' ||
        this.freshened.has(op) ||
        isEditingMoveCopy(op, change)
      ) {
        return;
      }

      const { tokens } = this.withCopyMarks(op.tokens);

      if (tokens !== op.tokens) this.ops[index] = { ...op, tokens };
    });
  }

  /**
   * Gives each keyed join and `joined` claim in a copy a fresh key, and points
   * each follower in it at the nearest copied join of its link before it, or
   * else the first one after it. A half a split writes keeps its links, and a
   * join set aside becomes a plain break. Also returns where each join's
   * copies sit.
   */
  private withCopyMarks(given: readonly JsonToken[]): {
    links: CopiedLinks;
    tokens: readonly JsonToken[];
  } {
    // A copy is a new line, so it ends no split the line it copies cut.
    const endsAt = (token: JsonToken) =>
      token.kind === 'open' &&
      !this.splitHalves.has(token) &&
      readMembers(token.props).some(isSplitEnd);
    const tokens = given.some(endsAt)
      ? given.map((token) =>
          token.kind === 'open' && endsAt(token)
            ? openToken(
                token.nodeKind,
                withMembers(
                  token.props,
                  readMembers(token.props).filter(
                    (member) => !isSplitEnd(member)
                  )
                )
              )
            : token
        )
      : given;
    const joins = new Map<number, Map<AuthoredMark, KeyedJoin>>();
    const links = new Map<string, Array<{ at: number; link: string }>>();
    let dropsAside = false;

    for (const [at, token] of tokens.entries()) {
      if (token.kind !== 'open') continue;

      for (const mark of this.marks(token.props)) {
        if (!isKeyedJoin(mark)) continue;
        if (this.options.joinAside(mark)) {
          dropsAside = true;
          continue;
        }

        const copy = { ...mark, key: this.options.createTagId() };
        const copied = joins.get(at) ?? new Map<AuthoredMark, KeyedJoin>();
        const original = linkOf(mark);

        copied.set(mark, copy);
        joins.set(at, copied);
        links.set(original, [
          ...(links.get(original) ?? []),
          { at, link: linkOf(copy) },
        ]);
      }
    }
    if (joins.size === 0 && !dropsAside) return { links, tokens };

    const copied = tokens.map((token, at) => {
      if (token.kind !== 'open') return token;

      const marks = this.marks(token.props);
      const half = this.splitHalves.has(token);

      if (
        !marks.some(
          (mark) =>
            this.options.joinAside(mark) ||
            joins.get(at)?.has(mark) ||
            (!half &&
              isFollower(mark) &&
              mark.follows !== undefined &&
              links.has(mark.follows))
        )
      ) {
        return token;
      }

      return openToken(
        token.nodeKind,
        this.withMarks(
          token.props,
          marks.flatMap((mark): AuthoredMark[] => {
            if (this.options.joinAside(mark)) return [];

            const join = joins.get(at)?.get(mark);

            if (join) return [join];
            if (!half && isFollower(mark) && mark.follows !== undefined) {
              const candidates = links.get(mark.follows);
              const follows = (
                candidates?.findLast((copy) => copy.at < at) ?? candidates?.[0]
              )?.link;

              if (follows) return [{ ...mark, follows }];
            }

            return [mark];
          })
        )
      );
    });

    return { links, tokens: copied };
  }

  private sections(): RootChangeSection[] {
    const propsAt = this.composedProps();

    const ordered = [...this.ops].sort(
      (left, right) =>
        startOf(left) - startOf(right) || rank(left) - rank(right)
    );
    const sections: RootChangeSection[] = [];

    for (const op of ordered) {
      const previous = sections.at(-1);

      if (op.kind === 'insert') {
        if (
          previous &&
          previous.insert &&
          (previous.to ?? previous.from) === op.at
        ) {
          sections[sections.length - 1] = {
            ...previous,
            insert: previous.insert.concat(
              PreparedTokenSlice.fromTokens(op.tokens)
            ),
          };
          continue;
        }
        sections.push({
          from: op.at,
          insert: PreparedTokenSlice.fromTokens(op.tokens),
          to: op.at,
        });
        continue;
      }
      if (op.kind === 'remove') {
        if (
          previous &&
          previous.insert &&
          previous.from === op.from &&
          previous.to === op.from
        ) {
          sections[sections.length - 1] = { ...previous, to: op.to };
          continue;
        }
        if (
          previous &&
          !previous.properties &&
          (previous.to ?? previous.from) === op.from &&
          previous.to !== previous.from
        ) {
          sections[sections.length - 1] = { ...previous, to: op.to };
          continue;
        }
        sections.push({ from: op.from, to: op.to });
        continue;
      }

      const props = propsAt.get(op.at);

      if (!props) continue;
      propsAt.delete(op.at);

      const modifications = semanticPropertyModifications(
        this.propsStartingAt(op.at),
        props,
        isMarksKey
      );

      if (modifications.length === 0) continue;
      sections.push({
        from: op.at,
        properties: deltaOf(modifications),
        to: op.at + 1,
      });
    }

    return sections;
  }

  private insertionStartingAt(position: number) {
    return this.pieces.find(
      (piece): piece is Extract<Piece, { kind: 'inserted' }> =>
        piece.kind === 'inserted' &&
        piece.afterFrom === position &&
        piece.afterTo > position
    );
  }

  private mapPosition(
    recorded: RootChange,
    position: number,
    assoc: -1 | 1,
    caret: boolean,
    atContent: boolean
  ) {
    let removed: Extract<Piece, { kind: 'removed' }> | null = null;
    let endKept: Extract<Piece, { kind: 'kept' }> | null = null;
    const startsInserted =
      atContent &&
      assoc === 1 &&
      this.pieces.some(
        (piece) =>
          piece.kind === 'inserted' &&
          piece.afterFrom === position &&
          piece.afterTo > position
      );

    for (const piece of this.pieces) {
      if (
        !startsInserted &&
        piece.kind === 'removed' &&
        (piece.after === position ||
          (caret && this.besideRemoval(piece, position)))
      ) {
        removed = piece;
      }
    }
    const replacing =
      removed && !caret && assoc === 1
        ? this.insertionStartingAt(position)
        : undefined;

    if (replacing) {
      return (
        (recorded.mapPos(replacing.at, -1) ?? position) +
        (replacing.offsets[0] ?? 0)
      );
    }
    const inKeptLine = (at: number) => {
      const kept = this.keptLines.find(
        (line) => line.contentFrom <= at && at <= line.contentTo
      );

      if (!kept) return null;

      return (
        (recorded.mapPos(kept.at, -1) ?? position) +
        (caret || at === kept.from
          ? kept.inside
          : at < kept.from
            ? kept.inside - 1
            : kept.inside + 1)
      );
    };
    const throughKept = (piece: Extract<Piece, { kind: 'kept' }>) => {
      const at = piece.beforeFrom + position - piece.afterFrom;
      const kept = inKeptLine(at);

      if (kept !== null) return kept;

      return (
        recorded.mapPos(
          at,
          this.keptLines.some((line) => line.at === at) ? 1 : assoc
        ) ?? position
      );
    };

    for (const piece of this.pieces) {
      if (piece.kind === 'removed') continue;
      if (position < piece.afterFrom || position > piece.afterTo) continue;
      if (piece.kind === 'shifted') {
        if (removed) break;
        return (
          recorded.mapPos(
            this.options.plainToReview(
              piece.plainFrom + position - piece.afterFrom,
              assoc,
              caret
            ),
            assoc
          ) ?? position
        );
      }
      if (piece.kind === 'kept') {
        if (removed) break;
        if (
          position === piece.afterTo &&
          assoc === 1 &&
          piece.afterTo > piece.afterFrom
        ) {
          endKept = piece;
          continue;
        }
        return throughKept(piece);
      }

      const start = recorded.mapPos(piece.at, -1) ?? position;
      const offset = piece.offsets[position - piece.afterFrom];

      return start + (offset ?? 0);
    }

    if (removed) {
      const kept = inKeptLine(removed.beforeFrom);

      if (kept !== null) return kept;

      const right = caret ? !removed.leftward : assoc === 1;
      const edge = right ? removed.beforeTo : removed.beforeFrom;

      if (!caret) return recorded.mapPos(edge, right ? 1 : -1) ?? position;

      return recorded.mapPos(...this.caretLanding(removed, right)) ?? position;
    }
    if (endKept) return throughKept(endKept);

    return position;
  }

  private caretLanding(
    removed: Extract<Piece, { kind: 'removed' }>,
    right: boolean
  ): readonly [number, -1 | 1] {
    const past = this.intoLeaf(
      right ? removed.beforeTo : removed.beforeFrom,
      right
    );
    const near = this.intoLeaf(
      right ? removed.beforeFrom : removed.beforeTo,
      !right
    );

    return !this.inLeaf(past) && this.inLeaf(near)
      ? [near, right ? -1 : 1]
      : [past, right ? 1 : -1];
  }

  private inLeaf(position: number) {
    const [before, after] = [position - 1, position].map((at) =>
      at >= 0 && at < this.index.length
        ? this.index.slice(at, at + 1).tokens[0]
        : undefined
    );

    return (
      before?.kind === 'text' ||
      (before?.kind === 'open' && before.nodeKind === 'text') ||
      after?.kind === 'text' ||
      (after?.kind === 'close' && after.nodeKind === 'text')
    );
  }

  /**
   * Whether a caret sits at a removal with only text-leaf boundaries between,
   * which an edit leaves when it puts the caret in the next or previous leaf.
   */
  private besideRemoval(
    removed: Extract<Piece, { kind: 'removed' }>,
    position: number
  ) {
    for (const piece of this.pieces) {
      if (piece.kind !== 'kept') continue;
      if (position < piece.afterFrom || position > piece.afterTo) continue;

      const at = piece.beforeFrom + position - piece.afterFrom;

      if (piece.afterTo === removed.after) {
        return this.onlyLeafBoundaries(at, removed.beforeFrom);
      }
      if (piece.afterFrom === removed.after) {
        return this.onlyLeafBoundaries(removed.beforeTo, at);
      }
    }

    return false;
  }

  private onlyLeafBoundaries(from: number, to: number) {
    if (from > to) return false;

    for (let at = from; at < to; at += 1) {
      for (const token of this.index.slice(at, at + 1).tokens) {
        if (token.kind === 'text' || token.nodeKind !== 'text') return false;
      }
    }

    return true;
  }

  private intoLeaf(position: number, right: boolean) {
    const boundary = (from: number, kind: 'close' | 'open') => {
      const token = this.index.slice(from, from + 1).tokens[0];

      return token?.kind === kind && token.nodeKind === 'text';
    };
    let at = position;

    if (right) {
      while (at < this.index.length && boundary(at, 'open')) at += 1;
    } else {
      while (at > 0 && boundary(at - 1, 'close')) at -= 1;
    }

    return at;
  }
}

const isMarksKey = (key: string) => key === AUTHORED_MARKS_KEY;

const sameToken = (left: JsonToken, right: JsonToken) => {
  if (left.kind === 'text') {
    return right.kind === 'text' && left.text === right.text;
  }
  if (right.kind !== left.kind || right.nodeKind !== left.nodeKind) {
    return false;
  }

  return left.kind === 'open' && right.kind === 'open'
    ? jsonEqual(left.props, right.props)
    : true;
};

const hasEnclosingEdges = (tokens: readonly JsonToken[], depth: number) => {
  const closeOf = matchTokens(tokens);

  for (let level = 0; level < depth; level += 1) {
    const open = tokens[level];

    if (
      open?.kind !== 'open' ||
      open.nodeKind !== 'element' ||
      closeOf.get(level) !== tokens.length - 1 - level
    ) {
      return false;
    }
  }

  return true;
};

const enclosureOf = (
  removed: PreparedTokenSlice,
  inserted: PreparedTokenSlice
) => {
  const wraps = removed.tokens.length < inserted.tokens.length;
  const inner = wraps ? removed.tokens : inserted.tokens;
  const outer = wraps ? inserted.tokens : removed.tokens;
  const depth = (outer.length - inner.length) / 2;

  if (inner.length === 0 || depth < 1 || !Number.isInteger(depth)) {
    return null;
  }
  if (
    !hasEnclosingEdges(outer, depth) ||
    !inner.every((token, index) => sameToken(token, outer[depth + index]))
  ) {
    return null;
  }

  return { depth, wraps };
};

const asInsertion = ({
  at,
  author,
  change,
  inc,
}: AuthoredMark): AuthoredMark => ({
  at,
  author,
  change,
  ...(inc === undefined ? {} : { inc }),
  kind: 'insert',
});

const leafOf = (contexts: readonly Context[]): Props | null => {
  const leaf = contexts.at(-1);

  return leaf?.kind === 'text' ? leaf.props : null;
};

const matchTokens = (tokens: readonly JsonToken[]) => {
  const closeOf = new Map<number, number>();
  const open: number[] = [];

  tokens.forEach((token, index) => {
    if (token.kind === 'open') open.push(index);
    else if (token.kind === 'close') {
      const opened = open.pop();

      if (opened !== undefined) closeOf.set(opened, index);
    }
  });

  return closeOf;
};

const startOf = (op: Op) => (op.kind === 'remove' ? op.from : op.at);

const rank = (op: Op) =>
  op.kind === 'insert' ? 0 : op.kind === 'remove' ? 1 : 2;

const deltaOf = (modifications: readonly PropertyModification[]) => {
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  const add: Record<string, unknown[]> = {};
  const remove: Record<string, unknown[]> = {};

  for (const modification of modifications) {
    if (modification.type === 'set') set[modification.key] = modification.value;
    else if (modification.type === 'unset') unset.push(modification.key);
    else if (modification.type === 'add') {
      add[modification.key] = [...modification.values];
    } else remove[modification.key] = [...modification.values];
  }

  return {
    ...(Object.keys(add).length > 0 ? { add } : {}),
    ...(Object.keys(remove).length > 0 ? { remove } : {}),
    ...(Object.keys(set).length > 0 ? { set: set as JsonRecord } : {}),
    ...(unset.length > 0 ? { unset } : {}),
  };
};
