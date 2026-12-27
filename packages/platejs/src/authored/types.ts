import type { Descendant, NodeKey, Path, Point, Range } from '../core';

/** Captured document content slice stored inside an authored change part. */
export type AuthoredContentSlice = Readonly<{
  content: readonly Descendant[];
  openEnd?: number;
  openStart?: number;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

/** High-level category describing the kind of authored change. */
export type AuthoredChangeKind =
  | 'delete'
  | 'format'
  | 'insert'
  | 'mixed'
  | 'move'
  | 'structure';

/** Inline review mark recording an authored edit on a node or leaf. */
export type AuthoredMark = Readonly<{
  at?: number;
  author: string;
  authorId?: string;
  change?: string;
  createdAt?: number;
  groupId?: string;
  id?: string;
  key?: string;
  kind: 'delete' | 'format' | 'insert' | 'join' | 'split' | 'unwrap' | 'update';
  move?: string;
}>;

/** Summary record of a single tracked authored change in the document. */
export type AuthoredChange = Readonly<{
  authorId: string;
  createdAt: number;
  data?: Readonly<Record<string, unknown>>;
  groupId?: string;
  id: string;
  incarnations: readonly string[];
  kind: AuthoredChangeKind;
  path?: Path;
  ranges: readonly Range[];
  revision: number;
  text?: string;
}>;

/** Atomic content, boundary, enclosure, move, or property part of an authored change. */
export type AuthoredChangePart =
  | Readonly<{
      action: 'delete' | 'insert' | 'replace';
      after: AuthoredContentSlice | null;
      before: AuthoredContentSlice | null;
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
      fromIndex?: number;
      kind: 'grid';
      path: Path;
      toIndex?: number;
      type: string;
      unit: 'cell' | 'column' | 'grid' | 'row';
    }>
  | Readonly<{
      content: AuthoredContentSlice | null;
      fromPath: Path;
      fromRange: Range;
      fromRoot: string;
      kind: 'move';
      moveId: string;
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

/** Detailed inspection payload combining an authored change with its decomposed parts. */
export type AuthoredChangeDetails = Readonly<{
  change: AuthoredChange;
  movedInEditing?: readonly string[];
  parts: readonly AuthoredChangePart[];
}>;

/** Aggregated part descriptor used when inspecting a group of authored changes. */
export type AuthoredGroupPart =
  | Exclude<AuthoredChangePart, Readonly<{ kind: 'properties' }>>
  | Readonly<{
      after: Readonly<Record<string, unknown>>;
      before: Readonly<Record<string, unknown>>;
      kind: 'properties';
    }>;

/** Detailed inspection payload for a grouped set of authored changes. */
export type AuthoredGroupDetails = Readonly<{
  changes: readonly AuthoredChange[];
  movedInEditing?: readonly string[];
  parts: readonly AuthoredGroupPart[];
}>;

/** Metadata summarizing a logical group of related authored changes. */
export type AuthoredChangeGroup = Readonly<{
  authorId: string;
  changeCount: number;
  createdAt: number;
  id: string;
  revision: number;
}>;

/** Member reference linking an authored change ID to its incarnations. */
export type AuthoredChangeMember = Readonly<{
  id: string;
  incarnations: readonly string[];
}>;

/** Document location specifier accepted by authored queries and decisions. */
export type AuthoredLocation = Path | Point | Range | NodeKey | string;

/** Filter options for querying authored change groups. */
export type AuthoredGroupQuery = Readonly<{
  anchored?: boolean;
  at?: AuthoredLocation;
  authorId?: string;
  groupId?: string;
  includeResolved?: boolean;
}>;

/** Filter and pagination options for querying authored changes. */
export type AuthoredQuery = Readonly<{
  at?: AuthoredLocation;
  authorId?: string;
  cursor?: string;
  group?: string;
  kind?: AuthoredChangeKind;
  limit?: number;
}>;

/** Paginated slice of authored changes with a continuation cursor. */
export type AuthoredPage = Readonly<{
  cursor: string | null;
  items: readonly AuthoredChange[];
}>;

/** Incremental diff describing authored changes added, updated, or removed. */
export type AuthoredChangesDelta = Readonly<{
  blocks: ReadonlyArray<NodeKey | string>;
  changed: readonly string[];
  groups: readonly string[];
  removed: readonly string[];
}>;

/** Category describing why two authored changes conflict. */
export type AuthoredConflictKind =
  | 'content-overlap'
  | 'format-overlap'
  | 'move-overlap'
  | 'structure-overlap';

/** Conflict record identifying two overlapping authored changes and their authors. */
export type AuthoredConflict = Readonly<{
  authorIds: readonly [string, string];
  changeIds: readonly [string, string];
  id: string;
  kind: AuthoredConflictKind;
  propertyKey?: string;
}>;

/** Record of an authored change dropped while resolving a conflict. */
export type AuthoredDroppedChange = Readonly<{
  by: string;
  id: string;
  kind: AuthoredConflictKind;
}>;

/** Suggested resolution strategy for unblocking conflicting authored changes. */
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

/** Policy controlling how conflicting authored decisions are handled. */
export type AuthoredConflictPolicy = 'block' | 'either-or';

/** Command payload specifying which authored changes to accept or reject. */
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
      at: AuthoredLocation;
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

/** Result union returned after attempting to apply an authored decision. */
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

/** Target change or step identifier to rewind authored state to. */
export type AuthoredRewindTarget =
  | Readonly<{ changeId: string }>
  | Readonly<{ stepId: string }>;

/** Selector identifying blocks to inspect for an authored view query. */
export type AuthoredViewBlockTarget =
  | Readonly<{ changeId: string }>
  | Readonly<{ groupId: string }>
  | Readonly<{ range: Range }>;

/** Block descriptor returned with its affected ranges in an authored view. */
export type AuthoredViewBlock = Readonly<{
  id?: string;
  key: string;
  path: Path;
  ranges: readonly Range[];
}>;

/** Resolution state of an authored change during review. */
export type AuthoredOutcome = 'accepted' | 'contested' | 'pending' | 'rejected';

/** Inline review projection state attached to an authored node. */
export type AuthoredReview = Readonly<{
  accepted: Readonly<Record<string, unknown>>;
  hidden: boolean;
  marks: readonly AuthoredMark[];
}>;

/** Structured refusal explaining why an authored operation could not proceed. */
export type AuthoredRefusal = Readonly<{
  code: 'generated-values' | 'unrepresentable' | 'veto';
  message: string;
  reasons: readonly string[];
}>;

/** Outcome returned after importing a document comparison as authored changes. */
export type AuthoredComparisonImportResult =
  | Readonly<{
      conflicts?: readonly AuthoredConflict[];
      ids?: readonly string[];
      importedCount?: number;
      status: 'applied';
    }>
  | Readonly<{
      conflicts?: readonly AuthoredConflict[];
      ids?: readonly string[];
      importedCount?: number;
      status: 'noop' | 'unchanged';
    }>
  | Readonly<{
      conflicts?: readonly AuthoredConflict[];
      ids?: readonly string[];
      importedCount?: number;
      reason: string;
      status:
        | 'blocked'
        | 'empty'
        | 'invalid'
        | 'refused'
        | 'stale'
        | 'too-large'
        | 'unavailable'
        | 'unsupported';
    }>;

/** Refusal payload returned when an authored document projection fails validation. */
export interface AuthoredProjectionRefusal {
  readonly code?: string;
  readonly diagnostics: ReadonlyArray<
    Readonly<{
      readonly code?: string;
      readonly message: string;
      readonly severity?: 'error' | 'info' | 'warning';
    }>
  >;
  readonly message?: string;
  readonly ok: false;
  readonly pending?: number;
  readonly reason?: string;
}

/** View specification selecting either editing intent or a suggestion preview mode. */
export type AuthoredView =
  | Readonly<{ intent: 'edit' | 'propose'; preview?: never }>
  | Readonly<{ intent?: never; preview: 'accepted' | 'proposed' }>;

/** Target projection view mode for authored document resolution. */
export type AuthoredFormatProjection = 'accepted' | 'proposed';

/** Diagnostic message emitted during authored document projection. */
export interface AuthoredProjectionDiagnostic {
  readonly code?: string;
  readonly message: string;
  readonly severity?: 'error' | 'info' | 'warning';
}

/** Successful result returned after projecting an authored document. */
export interface AuthoredDocumentProjection {
  readonly diagnostics: readonly AuthoredProjectionDiagnostic[];
  readonly document: import('../core').DocumentValue & {
    readonly children: ReadonlyArray<import('../core').ElementNode>;
    readonly roots?: Readonly<
      Record<string, ReadonlyArray<import('../core').ElementNode>>
    >;
  };
  readonly ok: true;
  readonly pending: number;
}
