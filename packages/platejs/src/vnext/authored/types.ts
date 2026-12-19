import type { Descendant, NodeKey, Path, Point, Range } from '../core';

export type AuthoredContentSlice = Readonly<{
  content: readonly Descendant[];
  openEnd?: number;
  openStart?: number;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

export type AuthoredChangeKind =
  | 'delete'
  | 'format'
  | 'insert'
  | 'mixed'
  | 'move'
  | 'structure';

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

export type AuthoredChangeDetails = Readonly<{
  change: AuthoredChange;
  movedInEditing?: readonly string[];
  parts: readonly AuthoredChangePart[];
}>;

export type AuthoredGroupPart =
  | Exclude<AuthoredChangePart, Readonly<{ kind: 'properties' }>>
  | Readonly<{
      after: Readonly<Record<string, unknown>>;
      before: Readonly<Record<string, unknown>>;
      kind: 'properties';
    }>;

export type AuthoredGroupDetails = Readonly<{
  changes: readonly AuthoredChange[];
  movedInEditing?: readonly string[];
  parts: readonly AuthoredGroupPart[];
}>;

export type AuthoredChangeGroup = Readonly<{
  authorId: string;
  changeCount: number;
  createdAt: number;
  id: string;
  revision: number;
}>;

export type AuthoredChangeMember = Readonly<{
  id: string;
  incarnations: readonly string[];
}>;

export type AuthoredLocation = Path | Point | Range | NodeKey | string;

export type AuthoredGroupQuery = Readonly<{
  anchored?: boolean;
  at?: AuthoredLocation;
  authorId?: string;
  groupId?: string;
  includeResolved?: boolean;
}>;

export type AuthoredQuery = Readonly<{
  at?: AuthoredLocation;
  authorId?: string;
  cursor?: string;
  group?: string;
  kind?: AuthoredChangeKind;
  limit?: number;
}>;

export type AuthoredPage = Readonly<{
  cursor: string | null;
  items: readonly AuthoredChange[];
}>;

export type AuthoredChangesDelta = Readonly<{
  blocks: ReadonlyArray<NodeKey | string>;
  changed: readonly string[];
  groups: readonly string[];
  removed: readonly string[];
}>;

export type AuthoredConflictKind =
  | 'content-overlap'
  | 'format-overlap'
  | 'move-overlap'
  | 'structure-overlap';

export type AuthoredConflict = Readonly<{
  authorIds: readonly [string, string];
  changeIds: readonly [string, string];
  id: string;
  kind: AuthoredConflictKind;
  propertyKey?: string;
}>;

export type AuthoredDroppedChange = Readonly<{
  by: string;
  id: string;
  kind: AuthoredConflictKind;
}>;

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

export type AuthoredConflictPolicy = 'block' | 'either-or';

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

export type AuthoredRewindTarget =
  | Readonly<{ changeId: string }>
  | Readonly<{ stepId: string }>;

export type AuthoredViewBlockTarget =
  | Readonly<{ changeId: string }>
  | Readonly<{ groupId: string }>
  | Readonly<{ range: Range }>;

export type AuthoredViewBlock = Readonly<{
  id?: string;
  key: string;
  path: Path;
  ranges: readonly Range[];
}>;

export type AuthoredOutcome = 'accepted' | 'contested' | 'pending' | 'rejected';

export type AuthoredReview = Readonly<{
  accepted: Readonly<Record<string, unknown>>;
  hidden: boolean;
  marks: readonly AuthoredMark[];
}>;

export type AuthoredRefusal = Readonly<{
  code: 'generated-values' | 'unrepresentable' | 'veto';
  message: string;
  reasons: readonly string[];
}>;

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

export type AuthoredView =
  | Readonly<{ intent: 'edit' | 'propose'; preview?: never }>
  | Readonly<{ intent?: never; preview: 'accepted' | 'proposed' }>;
