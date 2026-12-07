import type {
  ContentSlice,
  DocumentChange,
  EditorDocumentValue,
  EditorSchemaIdentity,
  Value,
} from '../..';

/** A comparison-local interval in the canonical document token coordinate. */
export type ComparisonSpan = Readonly<{
  from: number;
  /** `null` addresses the primary document. */
  root: string | null;
  to: number;
}>;

/** Detached document snapshot captured at one side of a comparison. */
export type ComparisonSnapshot<V extends Value = Value> = Readonly<{
  document: Pick<EditorDocumentValue<V>, 'children' | 'roots'>;
  /** Exact non-content input envelope used only for stale-import detection. */
  envelopeFingerprint: string | null;
  schema: EditorSchemaIdentity;
}>;

/** Warning or informational notice produced while comparing two documents. */
export type ComparisonDiagnostic = Readonly<{
  code:
    | 'ambiguous'
    | 'coarse-replacement'
    | 'unsupported-structure'
    | 'work-limit';
  message: string;
  severity: 'info' | 'warning';
  spans?: readonly ComparisonSpan[];
}>;

/** One primary or explanatory relationship between endpoint content spans. */
export type ComparisonCorrespondence = Readonly<{
  after: readonly ComparisonSpan[];
  before: readonly ComparisonSpan[];
  /** Copies explain origin without inheriting source identity or provenance. */
  kind: 'copy' | 'primary';
}>;

type ComparisonEffectBase = Readonly<{
  after: readonly ComparisonSpan[];
  before: readonly ComparisonSpan[];
  id: string;
}>;

/** Typed semantic edit recorded inside a compared change group. */
export type ComparisonEffect = ComparisonEffectBase &
  (
    | Readonly<{ kind: 'structure' }>
    | Readonly<{
        /** The inserted content's text, with a line break between blocks. */
        afterText: string;
        kind: 'insert';
      }>
    | Readonly<{
        /** The deleted content's text, with a line break between blocks. */
        beforeText: string;
        kind: 'delete';
      }>
    | Readonly<{
        afterText: string;
        beforeText: string;
        kind: 'text';
      }>
    | Readonly<{
        afterProperties: ReadonlyArray<Readonly<Record<string, unknown>>>;
        beforeProperties: ReadonlyArray<Readonly<Record<string, unknown>>>;
        kind: 'property';
      }>
    | Readonly<{
        kind: 'move';
        moveId: string;
        nodeId?: string;
        sourcePath: readonly number[];
        sourceRoot: string | null;
        targetPath: readonly number[];
        targetRoot: string | null;
        unit: 'block' | 'inline' | 'row';
      }>
    | Readonly<{
        fromIndex: number;
        kind: 'move';
        moveId: string;
        sourceRoot: string | null;
        tablePath: readonly number[];
        targetRoot: string | null;
        toIndex: number;
        unit: 'column';
      }>
    | Readonly<{
        afterText: string;
        beforeText: string;
        kind: 'move';
        moveId: string;
        unit: 'text';
      }>
    | Readonly<{
        kind: 'split';
        parts: number;
      }>
    | Readonly<{
        kind: 'join';
        parts: number;
      }>
    | Readonly<{
        afterType: string | null;
        beforeType: string | null;
        kind: 'node-type';
      }>
    | Readonly<{
        action: 'add' | 'remove';
        kind: 'wrapper';
        type: string | null;
      }>
    | Readonly<{
        kind: 'root-create' | 'root-delete';
        root: string;
      }>
  );

/**
 * One edit. A run is the changed content between two blocks that both
 * documents keep in place. Importing a set of groups writes each run whose
 * groups are all selected, between the same two blocks as in the document the
 * run comes from. Groups with edits in one run require each other, and groups
 * that move a word found once in each document from one run to another are
 * one group.
 */
export type ComparedChange = Readonly<{
  after: readonly ComparisonSpan[];
  before: readonly ComparisonSpan[];
  correspondence: readonly ComparisonCorrespondence[];
  effects: readonly ComparisonEffect[];
  id: string;
  /**
   * Groups that must be selected with this one. The list is not closed: select
   * what each listed group requires too, transitively. Groups with edits in
   * one run require each other this way, and a container's group requires the
   * edits inside it that it repeats, such as bold applied across a quote, each
   * of which still selects alone.
   */
  requiredChangeIds: readonly string[];
}>;

/** Immutable structural comparison between two schema-valid documents. */
export type Comparison<V extends Value = Value> = Readonly<{
  after: ComparisonSnapshot<V>;
  before: ComparisonSnapshot<V>;
  change: DocumentChange;
  changes: readonly ComparedChange[];
  diagnostics: readonly ComparisonDiagnostic[];
  id: string;
}>;

declare const preparedDiffBrand: unique symbol;

/**
 * Opaque checked diff handle produced by `prepareDiff` for `applyDiff`.
 *
 * The executable `DocumentChange` stays in private storage so spread or
 * hand-built objects fail authentication with `{ kind: 'blocked', reason: 'invalid-diff' }`.
 */
export type PreparedDiff<V extends Value = Value> = Readonly<{
  [preparedDiffBrand]: true;
  after: ComparisonSnapshot<V>['document'];
  before: ComparisonSnapshot<V>;
}>;

/** Outcome of compiling a validated comparison or selected group subset for direct apply. */
export type PrepareDiffResult<V extends Value = Value> =
  | Readonly<{ diff: PreparedDiff<V>; kind: 'ready' }>
  | Readonly<{
      kind: 'blocked';
      reason:
        | 'ambiguous-selection'
        | 'comparison'
        | 'identity'
        | 'schema'
        | 'selection';
    }>;

/** Outcome of applying a checked `PreparedDiff` directly to a live editor. */
export type ApplyDiffResult =
  | Readonly<{ kind: 'applied' }>
  | Readonly<{ kind: 'unchanged' }>
  | Readonly<{
      kind: 'stale';
      reason: 'document' | 'envelope' | 'room-head' | 'schema';
    }>
  | Readonly<{
      kind: 'blocked';
      reason:
        | 'invalid-diff'
        | 'rewritten'
        | 'room-unavailable'
        | 'write-policy';
    }>;

/** Reason why two diverged document branches conflict in `merge()`. */
export type MergeConflictReason =
  | 'delete-edit'
  | 'placement'
  | 'property'
  | 'root'
  | 'schema'
  | 'structure'
  | 'text-overlap';

/** One branch's bounded content and placement inside a `MergeConflict`. */
export type MergeRegion<V extends Value = Value> = Readonly<{
  /** Closed slice (`openStart === 0 && openEnd === 0`) for bounded regions. */
  content: ContentSlice<V>;
  placement: Readonly<{
    namespace: 'base' | 'current' | 'incoming';
    nextId: string | null;
    parentId: string | null;
    previousId: string | null;
  }>;
  span: ComparisonSpan;
}>;

/** One conflicting scalar element property reported on a `property` conflict. */
export type MergeConflictProperty = Readonly<{
  base: unknown;
  current: unknown;
  incoming: unknown;
  key: string;
}>;

/** Localized three-way conflict surfaced by `merge()`. */
export type MergeConflict<V extends Value = Value> = Readonly<{
  base: ReadonlyArray<MergeRegion<V>>;
  choices: ReadonlyArray<'both' | 'current' | 'custom' | 'incoming'>;
  current: ReadonlyArray<MergeRegion<V>>;
  /** Deterministic hash of canonical base address plus exact alternatives. */
  id: string;
  incoming: ReadonlyArray<MergeRegion<V>>;
  /** Present on `property` conflicts so merged child text stays intact. */
  properties?: readonly MergeConflictProperty[];
  /** Spans inside `MergeResult.preview` for direct UI highlighting. */
  previewSpans: readonly ComparisonSpan[];
  reason: MergeConflictReason;
}>;

/** Explicit resolution passed back to stateless `merge({ ..., resolutions })`. */
export type MergeResolution<V extends Value = Value> = Readonly<{
  conflictId: string;
}> &
  (
    | Readonly<{ choice: 'both' | 'current' | 'incoming' }>
    | Readonly<{
        choice: 'custom';
        /** Closed slice (`openStart === 0 && openEnd === 0`). */
        content: ContentSlice<V>;
      }>
  );

/** Outcome of pure stateless three-way `merge()`. */
export type MergeResult<V extends Value = Value> =
  | Readonly<{ diff: PreparedDiff<V>; kind: 'ready' }>
  | Readonly<{
      conflicts: readonly [MergeConflict<V>, ...Array<MergeConflict<V>>];
      kind: 'conflicts';
      preview: ComparisonSnapshot<V>['document'];
    }>
  | Readonly<{
      kind: 'blocked';
      reason:
        | 'identity'
        | 'resolution'
        | 'schema'
        | 'unsupported'
        | 'work-limit';
    }>;
