import type {
  AnyEditor,
  ContentSlice,
  EditorViewOptions,
  NodeKey,
} from '../interfaces/editor';
import type { EditorJsonObject, EditorJsonValue } from '../interfaces/json';
import type { Location } from '../interfaces/location';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import type { AuthoredMark } from './tree/marks';

export type AuthoredChangeKind =
  | 'delete'
  | 'format'
  | 'insert'
  | 'mixed'
  | 'move'
  | 'structure';

/** One pending change, read from the review marks it left in the document. */
export type AuthoredChange = Readonly<{
  authorId: string;
  createdAt: number;
  /** Optional structured metadata attached to this change incarnation. */
  data?: EditorJsonObject;
  id: string;
  /** Opaque incarnation tokens currently pending for this change id. */
  incarnations: readonly string[];
  kind: AuthoredChangeKind;
  /**
   * Where the change's marks sit in the stored document, read on any view:
   * a preview shows the document another way, so they can name other
   * content there.
   */
  ranges: readonly Range[];
  /**
   * Differs whenever the change's marks differ, and with them what each kind
   * covers. An insertion, deletion or format change covers the content it
   * marks. A join, split, wrap or unwrap covers its element's own fields and
   * the order and shapes of the elements inside it, never their text, so
   * typing inside it keeps the revision. A join or a block split also covers
   * its index at each level inside its top-level block, so a block landing
   * among or leaving from the blocks before it, or before one of its
   * ancestors there, changes the revision. The index counts blocks, so
   * reordering, replacing or retyping the blocks before it keeps the
   * revision, although the block a decision merges its line into can change.
   * No other revision covers where the change sits, so an edit before it
   * keeps it. Each top-level block the change marks adds its own part, so
   * swapping two of those blocks keeps the revision too.
   */
  revision: number;
}>;

/** One semantic part of a change, derived only when its details are read. */
export type AuthoredChangePart =
  | Readonly<{
      action: 'delete' | 'insert' | 'replace';
      after: ContentSlice | null;
      before: ContentSlice | null;
      kind: 'content';
      range: Range;
    }>
  | Readonly<{ action: 'join' | 'split'; at: Point; kind: 'boundary' }>
  | Readonly<{
      action: 'unwrap' | 'wrap';
      kind: 'enclosure';
      path: Path;
      type: string;
    }>
  | Readonly<{
      action: 'delete' | 'insert' | 'merge' | 'move' | 'split';
      count: number;
      /** Starting row or column index before a `move`. */
      fromIndex?: number;
      kind: 'grid';
      /** Path to the owning grid element in the stored document (root comes from `change.ranges[0]`). */
      path: Path;
      /** Ending row or column index after a `move`. */
      toIndex?: number;
      /** Schema element type of the grid. */
      type: string;
      unit: 'cell' | 'column' | 'grid' | 'row';
    }>
  | Readonly<{
      content: ContentSlice | null;
      fromPath: Path;
      fromRange: Range;
      fromRoot: string;
      kind: 'move';
      moveId: string;
      /** Original element id of the moved node when present. */
      sourceId?: string;
      toPath: Path;
      toRange: Range;
      toRoot: string;
      unit: 'block' | 'inline' | 'text';
    }>
  | Readonly<{
      after: Readonly<Record<string, unknown>>;
      before: Readonly<Record<string, unknown>>;
      kind: 'properties';
      nodeKind: 'element' | 'text';
      path: Path;
    }>;

/** A change's parts, with ranges, points and paths in the stored document. */
export type AuthoredChangeDetails = Readonly<{
  change: AuthoredChange;
  /** Authors who moved this suggestion's content in Editing mode (standing move). */
  movedInEditing?: readonly string[];
  parts: readonly AuthoredChangePart[];
}>;

/**
 * One line of a card: a change's part, except that a property change reads
 * once per card, without the text or element it formats.
 */
export type AuthoredGroupPart =
  | Exclude<AuthoredChangePart, Readonly<{ kind: 'properties' }>>
  | Readonly<{
      after: Readonly<Record<string, unknown>>;
      before: Readonly<Record<string, unknown>>;
      kind: 'properties';
    }>;

/**
 * What a card shows, read across its changes in document order: a deletion
 * and a touching insertion from the next change read as one replacement, and
 * equal property changes read once.
 */
export type AuthoredGroupDetails = Readonly<{
  /** The changes read, in document order. */
  changes: readonly AuthoredChange[];
  /** Authors who moved content of this card in Editing mode (standing move). */
  movedInEditing?: readonly string[];
  parts: readonly AuthoredGroupPart[];
}>;

/**
 * Adjacent pending changes by one author that one card shows, such as a
 * deletion and the insertion that replaces it. Its id is its oldest change by
 * `createdAt`, then id, so every peer and reload names it alike; the id
 * moves when the card splits or merges, or when that change leaves it.
 * `revision` changes when a change joins or leaves the card or a member's
 * revision changes.
 */
export type AuthoredChangeGroup = Readonly<{
  authorId: string;
  changeCount: number;
  createdAt: number;
  id: string;
  revision: number;
}>;

/** One member change of a suggestion card and its live opaque incarnation tokens. */
export type AuthoredChangeMember = Readonly<{
  id: string;
  incarnations: readonly string[];
}>;

/**
 * Filter for reading pending suggestion cards in document order.
 *
 * When `at` is omitted, reads every pending card across the document.
 * On a preview view, `at` must be a node key or path (a point or range
 * throws `AuthoredPlaceError`).
 */
export type AuthoredGroupQuery = Readonly<{
  /**
   * When `true` with `at`, returns only cards whose first shown top-level
   * block in the active view matches `at` instead of every card touching `at`.
   */
  anchored?: boolean;
  /**
   * Only cards touching this place of the document the view shows, following
   * the same rules as `AuthoredQuery.at`.
   */
  at?: Location | NodeKey;
  /** Only cards authored by this author id. */
  authorId?: string;
}>;

export type AuthoredQuery = Readonly<{
  /**
   * Only changes touching this place of the document the view shows. With
   * no preview that is the stored document. On a preview it is a node's key
   * or path of the shown document, such as a block or one of its texts,
   * which reads the changes on the stored content the node shows, with what
   * the preview hides inside it and the changes on each element around it
   * that the preview takes away. Content the preview hides between two texts
   * of a block reads on the block, never on either text. A key the preview
   * lacks reads nothing, and a point or a range throws `AuthoredPlaceError`.
   */
  at?: Location | NodeKey;
  authorId?: string;
  cursor?: string;
  /** Only the changes of the card holding this change. */
  group?: string;
  /** Only changes whose exact classified kind matches. */
  kind?: AuthoredChangeKind;
  limit?: number;
}>;

export type AuthoredPage = Readonly<{
  cursor: string | null;
  items: readonly AuthoredChange[];
}>;

/**
 * What one commit changed in the review, shared by every listener of a view.
 */
export type AuthoredChangesDelta = Readonly<{
  /**
   * Top-level blocks of the view whose read of changes or cards may differ:
   * each one a change reached or left, including one the commit did not
   * write and one a change was moved wholly out of, and each one holding a
   * change whose card id changed or whose card anchor moved. Under a preview
   * they are the blocks it shows.
   */
  blocks: readonly NodeKey[];
  /** Pending changes that began or whose revision changed. */
  changed: readonly string[];
  /** Cards whose summary changed, that began or that ended, by id. */
  groups: readonly string[];
  /** Changes no longer pending. */
  removed: readonly string[];
}>;

/**
 * The changes, cards, or place to decide. A card decides every change it holds
 * now, and reads as stale once its id or revision moved. A place (`at`) decides
 * every pending change touching that location or node key (optionally filtered
 * by `authorId`), returning `blocked` when a dependent change outside the place
 * must be decided together.
 *
 * Pass `cascade: true` on `at`, `changes`, or `groups` to also decide required
 * same-author dependencies atomically in the same update. Cascading activates
 * only when every contributing decision in the call sets `cascade: true` and
 * all initially matched changes share one author and one action. Foreign-author
 * dependencies or opposite-verdict requirements still fail closed as `blocked`
 * without mutating the document.
 */
export type AuthoredConflictKind =
  | 'content-overlap'
  | 'format-overlap'
  | 'move-overlap'
  | 'structure-overlap';

/** One cross-author either-or conflict pair in canonical document order (`changeIds[0]` precedes `changeIds[1]`). */
export type AuthoredConflict = Readonly<{
  authorIds: readonly [string, string];
  changeIds: readonly [string, string];
  id: string;
  kind: AuthoredConflictKind;
  propertyKey?: string;
}>;

/** A competing cross-author change automatically rejected when its partner was accepted. */
export type AuthoredDroppedChange = Readonly<{
  by: string;
  id: string;
  kind: AuthoredConflictKind;
}>;

/** Verified resolution option surfaced on a `blocked` decision result. */
export type AuthoredBlockResolutionOption =
  | Readonly<{
      decisions: ReadonlyArray<
        Readonly<{
          action: 'accept' | 'reject';
          ids: readonly string[];
        }>
      >;
      kind: 'together';
    }>
  | Readonly<{
      droppedIds: readonly string[];
      kind: 'pick-one';
      winnerId: string;
    }>;

/**
 * Policy for cross-author either-or conflicts during `decide`:
 * - `'either-or'` (default): accepting one side rejects its competing partner(s)
 *   atomically in the same commit & undo step (document order wins on bulk `all`/`at`).
 * - `'block'`: refuse to auto-reject competing cross-author changes and return
 *   `blocked` with verified `pick-one` options.
 */
export type AuthoredConflictPolicy = 'block' | 'either-or';

/** Target and action specification for accepting or rejecting pending authored changes. */
export type AuthoredDecision =
  | Readonly<{
      action: 'accept' | 'reject';
      all: true;
      at?: never;
      authorId?: string;
      cascade?: never;
      changes?: never;
      groups?: never;
      onConflict?: AuthoredConflictPolicy;
    }>
  | Readonly<{
      action: 'accept' | 'reject';
      all?: never;
      at: Location | NodeKey;
      authorId?: string;
      cascade?: boolean;
      changes?: never;
      groups?: never;
      onConflict?: AuthoredConflictPolicy;
    }>
  | Readonly<{
      action: 'accept' | 'reject';
      all?: never;
      at?: never;
      authorId?: never;
      cascade?: boolean;
      changes: readonly AuthoredChange[];
      groups?: never;
      onConflict?: AuthoredConflictPolicy;
    }>
  | Readonly<{
      action: 'accept' | 'reject';
      all?: never;
      at?: never;
      authorId?: never;
      cascade?: boolean;
      changes?: never;
      groups: readonly AuthoredChangeGroup[];
      onConflict?: AuthoredConflictPolicy;
    }>;

/**
 * `applied` reports decided change IDs (plus any cross-author partners dropped
 * under either-or conflict resolution); `stale` names changes whose marks
 * changed or left since they were read; `blocked` names the changes waited on
 * and optional verified resolution actions; `invalid` means the schema refuses
 * the decided document.
 */
export type AuthoredResult =
  | Readonly<{
      dropped?: readonly AuthoredDroppedChange[];
      ids: readonly string[];
      status: 'applied';
    }>
  | Readonly<{
      ids: readonly string[];
      status: 'invalid' | 'stale' | 'unchanged';
    }>
  | Readonly<{
      ids: readonly string[];
      options?: readonly AuthoredBlockResolutionOption[];
      status: 'blocked';
      with: readonly string[];
    }>;

/**
 * Target for rewinding a single recorded review decision back to pending via
 * causal selective history undo. Omit to rewind the newest recorded decision
 * step; pass `{ stepId }` for an exact commit step, or `{ changeId }` for the
 * newest decision step that settled that change ID.
 */
export type AuthoredRewindTarget =
  | Readonly<{ changeId: string }>
  | Readonly<{ stepId: string }>;

export type AuthoredView = NonNullable<EditorViewOptions['authored']>;

/**
 * Target for `editor.read.authored.viewBlocks(target)`: a single pending
 * change id, a pending suggestion card/group id, or a stored document range.
 */
export type AuthoredViewBlockTarget =
  | Readonly<{ changeId: string }>
  | Readonly<{ groupId: string }>
  | Readonly<{ range: Range }>;

/**
 * One verified top-level block of the active view that shows a pending change,
 * card, or stored range (composed through active preview and `EditorLens`).
 * `ranges` holds the surviving view-space ranges inside this block, or `[]`
 * when the block owns hidden content only.
 */
export type AuthoredViewBlock = Readonly<{
  id?: string;
  key: NodeKey;
  path: Path;
  ranges: readonly Range[];
}>;

/** How a change id stands in the review, as `read.authored.outcome` returns it. */
export type AuthoredOutcome = 'accepted' | 'contested' | 'pending' | 'rejected';

export type AuthoredReview = Readonly<{
  /**
   * The accepted value of each property a pending suggestion formats, with
   * `undefined` where the accepted document has no such property.
   */
  accepted: Readonly<Record<string, EditorJsonValue | undefined>>;
  /**
   * Text an accepted deletion removed on another peer before this one typed
   * beside it; the editor removes it right after the commit that brought it.
   */
  hidden: boolean;
  /**
   * Its pending changes: its own and the insertions it sits inside, without
   * what a decision settled.
   */
  marks: readonly AuthoredMark[];
}>;

export type AuthoredOptions = Readonly<{
  /**
   * Author of a recorded write or a withdrawal when the view it runs through
   * names no `authorId`. A function runs once per write with that view, or
   * the editor when the write runs on it. Suggesting requires one.
   */
  authorId: string | ((editor: AnyEditor) => string | null | undefined);
}>;

export type {
  AuthoredDocumentProjection,
  AuthoredProjectionDiagnostic,
  AuthoredProjectionRefusal,
} from '../core/authored-document-capability';
