import type { SparseNodes } from '../../core/change/document-index';
import { normalizeSetValues } from '../../core/change/transform';
import type { ConstructionSlot } from '../../core/content-completion';
import { property, schema, target } from '../../core/schema-definition';
import { isEditorJsonValue } from '../../core/value-codec';
import type { Element } from '../../interfaces/element';
import type { EditorJsonValue } from '../../interfaces/json';
import type { Path } from '../../interfaces/path';
import { isEditingChange } from '../facts/editing';
import type { FormatTag, FormatWrite } from './layers';

export const AUTHORED_MARKS_KEY = 'authored';
export const GRID_SPLIT_ACTION = 'split' as const;

export const isAuthoredSetValued = (_node: unknown, key: string) =>
  key === AUTHORED_MARKS_KEY;

type ContentMarkKind = 'delete' | 'insert';
type BoundaryMarkKind = 'join' | 'split';
type EnclosureMarkKind = 'unwrap' | 'wrap';

export type AuthoredMarkKind =
  | BoundaryMarkKind
  | ContentMarkKind
  | EnclosureMarkKind
  | 'format'
  | 'joined';

export type MarkBase = Readonly<{
  author: string;
  at: number;
  change: string;
  /**
   * The incarnation this claim belongs to. A claim without one belongs to
   * `<change>@<at>`; a change id proposed again after its decision gets one.
   */
  inc?: string;
  /**
   * Optional within-transaction ordinal stamped when a multi-step transaction
   * records structural join/delete marks whose relative order governs prefix
   * slot contractions.
   */
  seq?: number;
}>;

/** The context a node rests on: the pending insertions it sits inside. */
export type RestsOn = Readonly<{ ctx: string; kind: 'in' }>;

export type HeldDeletion = MarkBase & Readonly<{ kind: 'held' }>;

/**
 * A spare block: the subtree completion builds at `slot` of a `type`
 * container, values included, stored when `change` was written so a read or a
 * decision that needs it builds no value of its own. It never claims, holds or
 * waits on anything. `built` marks the spare a decision built the slot from.
 */
export type ReserveMember = MarkBase &
  Readonly<{
    built?: true;
    kind: 'reserve';
    node: Element;
    slot: ConstructionSlot;
    type: string;
  }>;

/**
 * The values an inserted element shows under the proposed view in place of
 * its stored ones: values its command gave it that another stored element
 * holds, as its stored value or as its own `as` value, so the element stores
 * fresh ones. A decision writes each onto the element once no other holder of
 * it is pending. It claims nothing and belongs to no change.
 */
export type AsMember = Readonly<{
  kind: 'as';
  values: Readonly<Record<string, EditorJsonValue>>;
}>;

/**
 * The end of the line a pending block split cut, which keeps its place there
 * however the split's right half moves: `key` is the key of that right half's
 * split. It moves to the line a merge takes its line into and to the right
 * half a later split of its line opens, and goes once its split is decided.
 * It claims nothing.
 */
export type SplitEnd = MarkBase & Readonly<{ key: string; kind: 'end' }>;

/**
 * Records that an Editing write moved a node carrying another author's pending
 * insertion (`of` = incarnation key of that insertion). It claims nothing;
 * rejecting the referenced insertion leaves the moved content in place and
 * sweeps this member, and review cards report the Editing mover(s).
 */
export type MovedMember = MarkBase & Readonly<{ kind: 'moved'; of: string }>;

export type AuthoredMember =
  | AsMember
  | AuthoredMark
  | HeldDeletion
  | MovedMember
  | ReserveMember
  | RestsOn
  | SplitEnd;

/**
 * One half of a pending split of an inline element: `end` on the left half,
 * `start` on the right, which keeps the properties the split dropped. See
 * `cuts.ts`.
 */
export type CutTag = MarkBase &
  Readonly<{
    cut: string;
    kept?: Readonly<Record<string, EditorJsonValue>>;
    kind: 'split';
    side: 'end' | 'start';
  }>;

export type AuthoredMark =
  | (MarkBase &
      Readonly<{
        cut?: undefined;
        follows?: undefined;
        /**
         * The join's identity within its incarnation, minted once when the
         * recorder writes the join. A `joined` claim keeps it. Absent only on a
         * join stored before keys.
         */
        key?: string;
        kind: 'join' | 'joined';
      }> &
      NoGave)
  | (MarkBase &
      NoGave &
      Readonly<{
        cut?: undefined;
        follows?: undefined;
        key?: undefined;
        kind: Exclude<
          AuthoredMarkKind,
          'delete' | 'format' | 'insert' | 'join' | 'joined' | 'split'
        >;
      }>)
  | (MarkBase &
      NoGave &
      Readonly<{
        cut?: undefined;
        follows?: undefined;
        key?: undefined;
        kind: 'delete';
        /**
         * Move pair identifier linking this struck source to its matching
         * `insert` destination within the same incarnation.
         */
        move?: string;
      }>)
  | (MarkBase &
      Follows &
      NoGave &
      Readonly<{
        key?: undefined;
        kind: 'insert';
        /**
         * Move pair identifier linking this inserted destination to its
         * matching `delete` source within the same incarnation.
         */
        move?: string;
      }>)
  | (MarkBase &
      Follows &
      Readonly<{
        /**
         * On a suggested block split, the split's identity within its
         * incarnation, minted once when the recorder writes it, which the
         * `end` member it leaves on the line it cut names. Absent on a split
         * an Editing change records and on one stored before keys, which
         * rejoin the nearest line before them that the decision keeps.
         */
        key?: string;
        /**
         * On a block split, what the split gave its new line: for each key a
         * join compares, and `type`, whose value the split did not copy from
         * the line it split, the value the new line holds, the default its
         * place fills in, or its removal. A split saved before splits recorded
         * this has none, and so does a split an Editing change records or one
         * whose line the recorder cannot pair with a line the document held
         * before the step. A key the split copied gets an entry too when the
         * line it split holds that key exactly as that line's own pending split
         * gave it. The entry's `from` names that split's incarnation, because
         * that split's verdict decides whether the copy stands for the line
         * before.
         */
        gave?: SplitGave;
        kind: 'split';
      }>)
  | (CutTag & NoGave)
  | (FormatTag & NoGave);

type Follows = Readonly<{
  cut?: undefined;
  /**
   * The link of the pending join this block goes with, `linkOf` of that join:
   * for a split, the one the source line carried, or followed, when the split
   * cut it; for an inserted block, the one the block before it carries or
   * goes with, or else the one whose target and line it was written between.
   * Where that join takes its line, such as into a quote, the block lands
   * right after it, in document order among the join's other followers, and
   * the join never merges into it. A keyed link that names a `joined` claim or
   * no block does nothing, and so does a keyless one whose nearest keyless
   * holder is a `joined` claim.
   */
  follows?: string;
}>;

type NoGave = Readonly<{ gave?: undefined }>;

/** A format write an authored split carried onto the split-off block, optionally naming its source. */
export type GaveWrite = FormatWrite & Readonly<{ from?: string }>;

/** Format writes keyed by property name that an authored split carried onto the split-off block. */
export type SplitGave = Readonly<Record<string, GaveWrite>>;

/** @internal */
export const isContextInsertion = (mark: AuthoredMark) =>
  mark.kind === 'insert' &&
  mark.follows === undefined &&
  mark.move === undefined &&
  mark.seq === undefined;

export const isStructureChange = (mark: AuthoredMark) =>
  mark.kind === 'join' ||
  mark.kind === 'split' ||
  mark.kind === 'unwrap' ||
  mark.kind === 'wrap';

export const isUnwrap = (mark: AuthoredMark) => mark.kind === 'unwrap';

export const dissolveClaimsOf = (marks: readonly AuthoredMark[]) =>
  marks.flatMap((mark): AuthoredMark[] =>
    mark.kind === 'wrap'
      ? [{ ...mark, kind: 'insert' as const }]
      : mark.kind === 'unwrap'
        ? [{ ...mark, kind: 'delete' as const }]
        : []
  );

export const moveOf = (mark: AuthoredMark): string | undefined =>
  mark.kind === 'delete' || mark.kind === 'insert' ? mark.move : undefined;

export const followsOf = (mark: AuthoredMark) =>
  (mark.kind === 'split' && mark.cut === undefined) || mark.kind === 'insert'
    ? mark.follows
    : undefined;

/**
 * An Editing claim that follows a join only moves its block, which its
 * accepted write already keeps.
 */
export const onlyPlacesItsBlock = (mark: AuthoredMark) =>
  isEditingChange(mark.change) && followsOf(mark) !== undefined;

export const pinsHeldValues = (mark: AuthoredMark) =>
  mark.kind !== 'format' &&
  mark.kind !== 'join' &&
  mark.kind !== 'joined' &&
  !onlyPlacesItsBlock(mark);

export const joinMarksOf = (marks: readonly AuthoredMark[]) =>
  marks.filter((mark) => mark.kind === 'join');

export const isEnclosureChange = (mark: AuthoredMark) =>
  isUnwrap(mark) || mark.kind === 'wrap';

export const isPlaceChange = (mark: AuthoredMark) =>
  isStructureChange(mark) || (mark.kind === 'format' && mark.key === 'type');

/**
 * Whether a mark on content between the halves of a cut can decide whether
 * they meet.
 */
export const isBetweenChange = (mark: AuthoredMark) =>
  mark.kind === 'insert' ||
  mark.kind === 'delete' ||
  mark.kind === 'split' ||
  mark.kind === 'join';

const TEXT_KINDS: ReadonlySet<AuthoredMarkKind> = new Set([
  'delete',
  'format',
  'insert',
]);
const ELEMENT_KINDS: ReadonlySet<AuthoredMarkKind> = new Set([
  'delete',
  'format',
  'insert',
  'join',
  'joined',
  'split',
  'unwrap',
  'wrap',
]);
const STORED_EDITING_KINDS: ReadonlySet<AuthoredMember['kind']> = new Set([
  'join',
  'split',
]);

export class AuthoredMarkError extends Error {
  override name = 'AuthoredMarkError';
  readonly path: Path;

  constructor(message: string, path: Path, options?: ErrorOptions) {
    super(message, options);
    this.path = path;
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const FORMAT_FIELDS: ReadonlySet<string> = new Set([
  'at',
  'author',
  'base',
  'before',
  'change',
  'id',
  'inc',
  'key',
  'kind',
  'over',
  'split',
  'write',
]);

const CUT_FIELDS: ReadonlySet<string> = new Set([
  'at',
  'author',
  'change',
  'cut',
  'inc',
  'kept',
  'kind',
  'side',
]);

export const heldOf = ({
  at,
  author,
  change,
  inc,
  seq,
}: MarkBase): HeldDeletion => ({
  at,
  author,
  change,
  ...(inc === undefined ? {} : { inc }),
  kind: 'held',
  ...(seq === undefined ? {} : { seq }),
});

export const deletionOf = ({
  at,
  author,
  change,
  inc,
  seq,
}: HeldDeletion): AuthoredMark => ({
  at,
  author,
  change,
  ...(inc === undefined ? {} : { inc }),
  kind: 'delete',
  ...(seq === undefined ? {} : { seq }),
});

export const joinedOf = ({
  at,
  author,
  change,
  inc,
  key,
  seq,
}: MarkBase & Readonly<{ key?: string }>): AuthoredMark => ({
  at,
  author,
  change,
  ...(inc === undefined ? {} : { inc }),
  ...(key === undefined ? {} : { key }),
  kind: 'joined',
  ...(seq === undefined ? {} : { seq }),
});

const isRestsOn = (value: unknown): value is RestsOn =>
  isRecord(value) && value.kind === 'in';

export const isClaim = (member: AuthoredMember): member is AuthoredMark =>
  member.kind !== 'in' &&
  member.kind !== 'held' &&
  member.kind !== 'moved' &&
  member.kind !== 'reserve' &&
  member.kind !== 'as' &&
  member.kind !== 'end';

export const movedMemberOf = ({
  at,
  author,
  change,
  inc,
  of,
}: MarkBase & Readonly<{ of: string }>): MovedMember => ({
  at,
  author,
  change,
  ...(inc === undefined ? {} : { inc }),
  kind: 'moved',
  of,
});

export const isMovedMember = (member: AuthoredMember): member is MovedMember =>
  member.kind === 'moved';

export const splitEndOf = ({
  at,
  author,
  change,
  inc,
  key,
}: MarkBase & Readonly<{ key: string }>): SplitEnd => ({
  at,
  author,
  change,
  ...(inc === undefined ? {} : { inc }),
  key,
  kind: 'end',
});

export const isSplitEnd = (member: AuthoredMember): member is SplitEnd =>
  member.kind === 'end';

export const isKeyedSplit = (
  mark: AuthoredMember
): mark is Extract<AuthoredMark, Readonly<{ cut?: undefined; kind: 'split' }>> &
  Readonly<{ key: string }> =>
  mark.kind === 'split' && mark.cut === undefined && mark.key !== undefined;

/** The split an `end` member names, as its verdict reads it. */
export const splitNamedBy = ({
  at,
  author,
  change,
  inc,
  key,
}: SplitEnd): AuthoredMark => ({
  at,
  author,
  change,
  ...(inc === undefined ? {} : { inc }),
  key,
  kind: 'split',
});

const isAsMember = (value: Readonly<Record<string, unknown>>) =>
  isRecord(value.values) &&
  Object.keys(value.values).length > 0 &&
  Object.keys(value.values).every(
    (key) => key !== AUTHORED_MARKS_KEY && key !== 'children' && key !== 'text'
  ) &&
  isEditorJsonValue(value.values) &&
  Object.keys(value).length === 2;

export const isReserveSlot = (value: unknown): value is ConstructionSlot => {
  if (!isRecord(value)) return false;

  const [key, ...rest] = Object.keys(value);
  const ordinal = key === undefined ? undefined : value[key];

  return (
    rest.length === 0 &&
    (key === 'prefix' || key === 'min') &&
    Number.isSafeInteger(ordinal) &&
    (ordinal as number) >= 0
  );
};

const holdsNoMembers = (node: unknown): boolean =>
  !isRecord(node) ||
  (!Object.hasOwn(node, AUTHORED_MARKS_KEY) &&
    (!Array.isArray(node.children) || node.children.every(holdsNoMembers)));

/** A spare's node: an element of JSON values whose subtree holds no review members. */
export const isReserveNode = (value: unknown): value is Element =>
  isRecord(value) &&
  typeof value.text !== 'string' &&
  Array.isArray(value.children) &&
  isEditorJsonValue(value) &&
  holdsNoMembers(value);

const RESERVE_FIELDS: ReadonlySet<string> = new Set([
  'at',
  'author',
  'built',
  'change',
  'inc',
  'kind',
  'node',
  'slot',
  'type',
]);

const isReserveMember = (value: Readonly<Record<string, unknown>>) =>
  (value.built === undefined || value.built === true) &&
  isReserveNode(value.node) &&
  isReserveSlot(value.slot) &&
  typeof value.type === 'string' &&
  value.type.length > 0 &&
  Object.keys(value).every((field) => RESERVE_FIELDS.has(field));

const FORBIDDEN_KEPT_KEYS: ReadonlySet<string> = new Set([
  AUTHORED_MARKS_KEY,
  'children',
  'text',
  'type',
]);

const isCutKept = (
  value: unknown
): value is Readonly<Record<string, EditorJsonValue>> =>
  isRecord(value) &&
  Object.entries(value).every(
    ([key, entry]) =>
      key.length > 0 &&
      !FORBIDDEN_KEPT_KEYS.has(key) &&
      isEditorJsonValue(entry)
  );

const isCutTag = (value: Readonly<Record<string, unknown>>) =>
  typeof value.cut === 'string' &&
  value.cut.length > 0 &&
  (value.side === 'end' || value.side === 'start') &&
  (value.kept === undefined ||
    (value.side === 'start' && isCutKept(value.kept))) &&
  Object.keys(value).every((field) => CUT_FIELDS.has(field));

const LINK_FIELDS: ReadonlySet<string> = new Set(['id', 'write']);

const isFormatWrite = (write: unknown) =>
  isRecord(write) &&
  ((write.kind === 'remove' && Object.keys(write).length === 1) ||
    (write.kind === 'set' &&
      Object.keys(write).length === 2 &&
      Object.hasOwn(write, 'value') &&
      isEditorJsonValue(write.value)));

const isFormatLink = (value: unknown) =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.id.length > 0 &&
  isFormatWrite(value.write) &&
  Object.keys(value).every((field) => LINK_FIELDS.has(field));

const isFormatTag = (value: Readonly<Record<string, unknown>>) => {
  const { base, id, key, over, split, write } = value;

  return (
    typeof id === 'string' &&
    id.length > 0 &&
    typeof key === 'string' &&
    key.length > 0 &&
    key !== AUTHORED_MARKS_KEY &&
    isFormatWrite(write) &&
    (split === undefined || (typeof split === 'string' && split.length > 0)) &&
    (over === undefined
      ? base === undefined
      : Array.isArray(over) &&
        over.length > 0 &&
        over.every(
          (step) =>
            Array.isArray(step) && step.length > 0 && step.every(isFormatLink)
        ) &&
        isFormatWrite(base)) &&
    Object.keys(value).every((field) => FORMAT_FIELDS.has(field))
  );
};

const isLinkText = (follows: string, lengths: readonly number[] = [2, 3]) => {
  let link: unknown;

  try {
    link = JSON.parse(follows);
  } catch {
    return false;
  }

  if (!Array.isArray(link) || !lengths.includes(link.length)) {
    return false;
  }

  const [change, at, key] = link as unknown[];

  return (
    typeof change === 'string' &&
    change.length > 0 &&
    ((typeof at === 'number' && Number.isFinite(at)) ||
      (typeof at === 'string' && at.length > 0)) &&
    (link.length === 2 || (typeof key === 'string' && key.length > 0)) &&
    JSON.stringify(link) === follows
  );
};

const isGaveWrite = (write: unknown) => {
  if (!isRecord(write) || write.from === undefined) return isFormatWrite(write);

  const { from, ...rest } = write;

  return (
    typeof from === 'string' && isLinkText(from, [2]) && isFormatWrite(rest)
  );
};

/** @internal */
export const parseMember = (value: unknown): AuthoredMember | null => {
  if (!isRecord(value)) return null;
  if (value.kind === 'as') {
    return isAsMember(value) ? (value as AsMember) : null;
  }
  if (isRestsOn(value)) {
    return typeof value.ctx === 'string' &&
      value.ctx.length > 0 &&
      Object.keys(value).length === 2
      ? value
      : null;
  }

  const { at, author, change, inc, kind, seq } = value;

  if (
    typeof change !== 'string' ||
    change.length === 0 ||
    typeof author !== 'string' ||
    author.length === 0 ||
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    (inc !== undefined && (typeof inc !== 'string' || inc.length === 0)) ||
    (seq !== undefined &&
      (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0)) ||
    typeof kind !== 'string' ||
    (kind !== 'held' &&
      kind !== 'moved' &&
      kind !== 'reserve' &&
      kind !== 'end' &&
      !ELEMENT_KINDS.has(kind as AuthoredMarkKind))
  ) {
    return null;
  }
  if (kind === 'end') {
    return typeof value.key === 'string' &&
      value.key.length > 0 &&
      Object.keys(value).length === 5 + (inc === undefined ? 0 : 1)
      ? (value as SplitEnd)
      : null;
  }
  if (kind === 'moved') {
    return typeof value.of === 'string' &&
      value.of.length > 0 &&
      isEditingChange(change) &&
      Object.keys(value).length === 5 + (inc === undefined ? 0 : 1)
      ? (value as MovedMember)
      : null;
  }
  if (kind === 'reserve') {
    return isReserveMember(value) ? (value as ReserveMember) : null;
  }
  if (kind === 'format') {
    return isFormatTag(value) ? (value as AuthoredMark) : null;
  }
  if (kind === 'split' && value.cut !== undefined) {
    return isCutTag(value) ? (value as AuthoredMark) : null;
  }

  const follows =
    kind === 'split' || kind === 'insert' ? value.follows : undefined;
  const key =
    kind === 'join' || kind === 'joined' || kind === 'split'
      ? value.key
      : undefined;
  const move = kind === 'delete' || kind === 'insert' ? value.move : undefined;
  const gave = kind === 'split' ? value.gave : undefined;

  if (
    (follows !== undefined &&
      (typeof follows !== 'string' || follows.length === 0)) ||
    (key !== undefined && (typeof key !== 'string' || key.length === 0)) ||
    (move !== undefined && (typeof move !== 'string' || move.length === 0)) ||
    (gave !== undefined &&
      !(
        isRecord(gave) &&
        Object.entries(gave).every(
          ([field, write]) =>
            field !== AUTHORED_MARKS_KEY &&
            field !== 'children' &&
            field !== 'text' &&
            isGaveWrite(write)
        )
      ))
  ) {
    return null;
  }

  return Object.keys(value).length ===
    4 +
      (inc === undefined ? 0 : 1) +
      (seq === undefined ? 0 : 1) +
      (follows === undefined ? 0 : 1) +
      (gave === undefined ? 0 : 1) +
      (key === undefined ? 0 : 1) +
      (move === undefined ? 0 : 1)
    ? (value as AuthoredMark | HeldDeletion)
    : null;
};

export const readMembers = (node: unknown): readonly AuthoredMember[] => {
  if (!isRecord(node)) return [];

  const members = node[AUTHORED_MARKS_KEY];

  return Array.isArray(members) ? (members as readonly AuthoredMember[]) : [];
};

export const withMembers = <T extends Readonly<Record<string, unknown>>>(
  node: T,
  members: readonly AuthoredMember[]
) => {
  const { [AUTHORED_MARKS_KEY]: _members, ...rest } = node;

  return members.length > 0
    ? { ...rest, [AUTHORED_MARKS_KEY]: normalizeSetValues(members) }
    : rest;
};

export const withAuthoredMarks = <T extends Readonly<Record<string, unknown>>>(
  node: T,
  marks: readonly AuthoredMark[]
) => {
  const members = readMembers(node);

  return withMembers(
    node,
    members.every(isClaim)
      ? marks
      : [...marks, ...members.filter((member) => !isClaim(member))]
  );
};

const NO_CONTEXTS: readonly RestsOn[] = Object.freeze([]);

export const readAuthoredMarks = (node: unknown): readonly AuthoredMark[] => {
  const members = readMembers(node);

  return members.every(isClaim) ? members : members.filter(isClaim);
};

export const readRestsOn = (node: unknown): readonly RestsOn[] => {
  const members = readMembers(node);

  return members.some(isRestsOn) ? members.filter(isRestsOn) : NO_CONTEXTS;
};

export const withRestsOn = <T extends Readonly<Record<string, unknown>>>(
  node: T,
  ctx: string | null
) =>
  withMembers(node, [
    ...readMembers(node).filter((member) => !isRestsOn(member)),
    ...(ctx === null ? [] : [{ ctx, kind: 'in' } as const]),
  ]);

type MarkOwners = Map<string, string>;

const visitMarks = (
  nodes: SparseNodes<unknown>,
  parent: Path,
  owners: MarkOwners,
  checked: WeakSet<object>,
  restsOn: (ctx: string, path: Path) => void
) => {
  nodes.forEach((node, index) => {
    if (!isRecord(node) || checked.has(node)) return;

    const at = [...parent, index];

    const raw = node[AUTHORED_MARKS_KEY];
    const isText = typeof node.text === 'string';

    if (raw !== undefined) {
      if (!Array.isArray(raw)) {
        throw new AuthoredMarkError('Review marks must be a list.', at);
      }
      for (const value of raw) {
        const member = parseMember(value);

        if (!member) {
          throw new AuthoredMarkError('A review mark is malformed.', at);
        }
        if (member.kind === 'in') {
          restsOn(member.ctx, at);
          continue;
        }
        if (member.kind === 'as') {
          if (isText) {
            throw new AuthoredMarkError('Only an element shows as values.', at);
          }
          continue;
        }
        if (
          (member.kind === 'insert' ||
            (member.kind === 'split' && member.cut === undefined)) &&
          member.follows !== undefined &&
          !isLinkText(member.follows)
        ) {
          throw new AuthoredMarkError(
            'A link a block follows must be the JSON text of [change, time or incarnation] or [change, time or incarnation, key].',
            at
          );
        }

        const follows =
          member.kind === 'insert' && member.follows !== undefined;
        const stacked = member.kind === 'format' && member.over !== undefined;

        if (
          isEditingChange(member.change) &&
          member.kind !== 'moved' &&
          !STORED_EDITING_KINDS.has(member.kind) &&
          !follows &&
          !stacked
        ) {
          throw new AuthoredMarkError(
            `An Editing mark of kind "${member.kind}" never stays stored; only a join, a split, an insertion that follows a join or a format written over other tags does.`,
            at
          );
        }
        if (member.kind === 'moved' && !isEditingChange(member.change)) {
          throw new AuthoredMarkError(
            'Only an Editing write may store a moved member.',
            at
          );
        }
        if (follows && isText) {
          throw new AuthoredMarkError('Only a block follows a join.', at);
        }
        if (member.kind === 'moved') {
          // Valid on both elements and text leaves.
        } else if (member.kind === 'reserve' || member.kind === 'end') {
          if (isText) {
            throw new AuthoredMarkError(
              member.kind === 'end'
                ? 'Only an element holds the end of a split.'
                : 'A spare block cannot mark text.',
              at
            );
          }
        } else if (
          !(isText ? TEXT_KINDS : ELEMENT_KINDS).has(
            member.kind === 'held' ? 'delete' : member.kind
          )
        ) {
          throw new AuthoredMarkError(
            `A ${member.kind} mark cannot mark ${isText ? 'text' : 'an element'}.`,
            at
          );
        }

        const owner = owners.get(member.change);

        if (owner === undefined) {
          owners.set(member.change, member.author);
        } else if (owner !== member.author) {
          throw new AuthoredMarkError(
            `Change ${member.change} has marks with different authors.`,
            at
          );
        }
      }
    }
    if (Array.isArray(node.children)) {
      visitMarks(node.children, at, owners, checked, restsOn);
    }
    checked.add(node);
  });
};

/**
 * One change has one author, so the leaves it marks can merge. Unchanged
 * nodes keep their identity, so each call visits only nodes it has not seen,
 * and change owners carry across calls, even after the document stops holding
 * the change. `restsOn` sees each context a newly visited node rests on.
 */
export const createAuthoredMarksValidator = () => {
  const owners: MarkOwners = new Map();
  const checked = new WeakSet<object>();

  return {
    authorOf: (change: string) => owners.get(change) ?? null,
    validate: (
      children: SparseNodes<unknown>,
      restsOn: (ctx: string, path: Path) => void
    ) => visitMarks(children, [], owners, checked, restsOn),
  };
};

const markValue = property.set(property.json());

export const authoredMarksSchema = Object.freeze({
  properties: [
    schema.textProperty(AUTHORED_MARKS_KEY, markValue, {
      copy: 'drop',
      inclusive: false,
      role: 'metadata',
    }),
    schema.elementProperty(AUTHORED_MARKS_KEY, markValue, {
      copy: 'drop',
      role: 'metadata',
      split: 'drop',
      // Every element in any root: the primary root or a named one.
      target: target.or(target.root(), target.not(target.root())),
    }),
  ],
});
