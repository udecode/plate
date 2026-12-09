import type { DocumentChange } from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import type { AnyEditor, EditorDocumentValue, RootKey } from './editor';
import type { Element, ReadElement } from './element';
import type {
  EditorIndexReader,
  IndexReadRecordsApi,
  IndexSchemaView,
} from './index-engine';
import type { EditorJsonValue } from './json';
import type { Path } from './path';
import type {
  RecordPutInputOfSpec,
  RecordSetHandle,
  RecordValueOfSpec,
} from './schema';

/** Machine-readable reason a lens view declined a write or navigation. */
export type EditorLensErrorCode =
  | 'confinement-violation'
  | 'create-denied'
  | 'delete-denied'
  | 'gap-spanning-write'
  | 'hidden-target'
  | 'non-interference'
  | 'reentrant-lens'
  | 'subtree-missing'
  | 'write-denied';

/** Structured error thrown when a write violates a view lens's policy or non-interference invariant. */
export class EditorLensError extends Error {
  override readonly name = 'EditorLensError';
  readonly code: EditorLensErrorCode;

  constructor(code: EditorLensErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Pure read context exposed to lens visibility, admission, and preparation callbacks. */
export type LensReadContext<TPrepared = unknown> = Readonly<{
  /** Evaluate a reactive index (`defineIndex`) within this lens's upstream frame. */
  index: EditorIndexReader;
  /** Per-stage prepared snapshot state returned by `prepare`, or `undefined`. */
  prepared: TPrepared;
  /** Read records within this lens's upstream frame. */
  records: IndexReadRecordsApi;
  /** Active root key being evaluated (`'main'` or named root). */
  root: RootKey;
  /** Pure schema inspection view. */
  schema: IndexSchemaView;
}>;

/** Context passed to per-block `where`, `writable`, and `canRemove` callbacks. */
export type LensBlockContext<TPrepared = unknown> = LensReadContext<TPrepared> &
  Readonly<{
    /** Zero-based index of `block` within `siblings` (in the upstream lens's frame). */
    childIndex: number;
    /** Sibling blocks in the same parent array. */
    siblings: readonly ReadElement[];
  }>;

/** Context passed to recursive `elements.where` callbacks. */
export type LensElementContext<TPrepared = unknown> =
  LensReadContext<TPrepared> &
    Readonly<{
      /** Element path in this stage's upstream document coordinates relative to `root`. */
      path: Path;
    }>;

/** Context passed to `blocks.admitWrite` on canonical block transitions. */
export type LensBlockWriteContext<TPrepared = unknown> = Readonly<{
  /** Canonical block before the write (`undefined` on insert). */
  before: ReadElement | undefined;
  ctx: LensReadContext<TPrepared>;
  kind: 'insert' | 'remove' | 'update';
  /** Proposed next canonical block (`undefined` on remove). */
  next: Element | undefined;
  root: RootKey;
}>;

/** Inclusive sibling-index range `[startIndex..endIndex]` returned by a section hoist resolver. */
export type EditorLensHoistRange = Readonly<{
  /** Inclusive end index in the anchor's parent sibling array (`>= anchorIndex`). */
  endIndex: number;
  /** Inclusive start index in the anchor's parent sibling array (`<= anchorIndex`). */
  startIndex: number;
}>;

/**
 * Non-destructive hoist-root configuration focusing either a container's children
 * (`mode: 'container'`) or a flat sibling section around an anchor (`mode: 'section'`).
 */
export type EditorLensHoistSpec<TPrepared = unknown> =
  | Readonly<{
      /** Stored element `id` of the container block to hoist. */
      id: string;
      mode: 'container';
    }>
  | Readonly<{
      /** Stored element `id` of the hoisted section anchor (at root or inside any container). */
      id: string;
      mode: 'section';
      /** Protect the hoisted anchor block from removal inside this lens view (default `true`). */
      protectAnchor?: boolean;
      /**
       * Compute the inclusive sibling range `[startIndex..endIndex]` around `anchorIndex`
       * in `siblings`. Return `null` to mark the hoist invalid.
       */
      range: (
        siblings: readonly ReadElement[],
        anchorIndex: number,
        ctx: LensReadContext<TPrepared> & Readonly<{ parentPath: Path }>
      ) => EditorLensHoistRange | null;
    }>
  | Readonly<{
      /** Stored element `id` of the hoisted target block (at root or inside any container). */
      id: string;
      /**
       * Try `range` first when provided (using `'section'` mode when it returns a range),
       * otherwise fall back to `'container'` mode if the target is a container block.
       */
      mode?: 'auto';
      /** Protect the hoisted anchor block from removal in `'section'` mode (default `true`). */
      protectAnchor?: boolean;
      /** Optional section range resolver tried before container fallback. */
      range?: (
        siblings: readonly ReadElement[],
        anchorIndex: number,
        ctx: LensReadContext<TPrepared> & Readonly<{ parentPath: Path }>
      ) => EditorLensHoistRange | null;
    }>;
type EditorLensBlocksCommonSpec<TPrepared = unknown> = Readonly<{
  /** Final canonical write admission predicate for block inserts, updates, and removals. */
  admitWrite?: (context: LensBlockWriteContext<TPrepared>) => boolean;
  /** Allow inserting a new block (default `true` unless `readOnly`). */
  canInsert?: (block: Element, ctx: LensReadContext<TPrepared>) => boolean;
  /** Allow removing an existing visible block (default `true` unless `readOnly`). */
  canRemove?: (block: ReadElement, ctx: LensBlockContext<TPrepared>) => boolean;
  /**
   * Non-destructively hoist either a container element's children (string `id` shorthand
   * or `{ id, mode: 'container' }`) or a flat sibling section (`{ id, mode: 'section' | 'auto', range }`)
   * as the view's top-level blocks.
   */
  hoist?: string | EditorLensHoistSpec<TPrepared>;
  /** Stamp or normalize a newly inserted, split, or pasted block before canonical commit. */
  prepareInsert?: (block: Element, ctx: LensReadContext<TPrepared>) => Element;
  /** Lock all block/text writes in this lens while permitting configured record writes. */
  readOnly?: boolean;
  /** Per-block writability predicate for existing visible blocks (default `true` unless `readOnly`). */
  writable?: (block: ReadElement, ctx: LensBlockContext<TPrepared>) => boolean;
}>;

/** Structural and block-level projection and write policy for an `EditorLens`. */
export type EditorLensBlocksSpec<TPrepared = unknown> =
  EditorLensBlocksCommonSpec<TPrepared> &
    (
      | Readonly<{
          select?: never;
          /** Per-block visibility predicate. Mutually exclusive with `select`. */
          where?: (
            block: ReadElement,
            ctx: LensBlockContext<TPrepared>
          ) => boolean;
        }>
      | Readonly<{
          /**
           * Single-pass O(N) selector returning strictly increasing child indices.
           * Mutually exclusive with `where`. Ideal for heading-section redaction.
           */
          select: (
            children: readonly ReadElement[],
            ctx: LensReadContext<TPrepared>
          ) => readonly number[];
          where?: never;
        }>
    );

/** Recursive nested-element and inline visibility policy for an `EditorLens`. */
export type EditorLensElementsSpec<TPrepared = unknown> = Readonly<{
  /**
   * Recursive visibility predicate evaluated on top-level blocks, nested blocks,
   * and inline elements in this stage's upstream document coordinates.
   * Surviving containers that lose a hidden descendant become opaque read-only atoms.
   */
  where: (element: ReadElement, ctx: LensElementContext<TPrepared>) => boolean;
}>;

/** Root visibility and lifecycle policy for an `EditorLens`. */
export type EditorLensRootsSpec<TPrepared = unknown> = Readonly<{
  /** Visible roots (`'main'` for primary root, plus allowed named roots). */
  allow:
    | readonly RootKey[]
    | ((root: RootKey, ctx: LensReadContext<TPrepared>) => boolean);
  /** Allow creating new named roots (default `false` when `roots` is specified). */
  allowCreate?: boolean;
  /** Allow deleting visible named roots (default `false` when `roots` is specified). */
  allowDelete?: boolean;
}>;

/** Resolved record value shape for a `RecordSetHandle` or untyped set name. */
export type LensRecordValue<THandle extends RecordSetHandle | string> =
  THandle extends RecordSetHandle
    ? RecordValueOfSpec<THandle['spec']>
    : Readonly<Record<string, EditorJsonValue>>;

/** Resolved record `put` input shape for a `RecordSetHandle` or untyped set name. */
export type LensRecordPutInput<THandle extends RecordSetHandle | string> =
  THandle extends RecordSetHandle
    ? RecordPutInputOfSpec<THandle['spec']>
    : Readonly<Record<string, EditorJsonValue>>;

/** Field key union for a `RecordSetHandle` or untyped set name. */
export type LensRecordFieldKey<THandle extends RecordSetHandle | string> =
  THandle extends RecordSetHandle
    ? Extract<keyof RecordValueOfSpec<THandle['spec']>, string>
    : string;

/** Per-field access mode inside `defineRecordLens`: `'read'` (visible only) or `'write'` (visible + writable). */
export type LensRecordFieldAccess = 'read' | 'write';

/** Context passed to `admitWrite` inside `defineRecordLens`. */
export type LensRecordWriteContext<
  THandle extends RecordSetHandle | string = string,
> = Readonly<{
  /** Projected record before the write (`undefined` on create). */
  before: Partial<LensRecordValue<THandle>> | undefined;
  /** Field keys modified by this operation. */
  changedFields: ReadonlyArray<LensRecordFieldKey<THandle>>;
  ctx: LensReadContext;
  id: string;
  kind: 'create' | 'drop' | 'patch';
  /** Proposed next projected or prepared fields (`undefined` on drop). */
  next: Partial<LensRecordValue<THandle>> | undefined;
  set: string;
}>;

/** Per-record-set typed projection and write policy created by `defineRecordLens`. */
export type EditorRecordSetLensSpec<
  THandle extends RecordSetHandle | string = string,
> = Readonly<{
  /** Final write admission predicate for create, patch, and drop. */
  admitWrite?: (context: LensRecordWriteContext<THandle>) => boolean;
  /** Allow creating new records (default `true` unless `readOnly`). */
  allowCreate?: boolean;
  /**
   * Allow dropping visible records. Defaults to `false` when `fields` or
   * `scopeTags` hides any fields on this set, otherwise `true` unless `readOnly`.
   */
  allowDelete?: boolean;
  /**
   * Unified visible/writable field map. Keys present are visible; `'write'`
   * permits mutation while `'read'` keeps the field read-only. Omit to expose
   * all fields permitted by `scopeTags`.
   */
  fields?: Readonly<
    Partial<Record<LensRecordFieldKey<THandle>, LensRecordFieldAccess>>
  >;
  /** Stamp or normalize a newly created record before canonical validation. */
  prepareCreate?: (
    record: Partial<LensRecordValue<THandle>>,
    id: string,
    ctx: LensReadContext
  ) => LensRecordPutInput<THandle>;
  /** Lock writes to this record set. */
  readOnly?: boolean;
  /** Per-set ACL scope tags intersecting with schema `scopeTags` and field `acl.scopeTags`. */
  scopeTags?: readonly string[];
  /** Row visibility predicate evaluated against upstream-visible record fields. */
  where?: (
    record: Partial<LensRecordValue<THandle>>,
    id: string,
    ctx: LensReadContext
  ) => boolean;
}>;

/** Opaque frozen record-set rule returned by `defineRecordLens`. */
export interface EditorRecordSetLens {
  readonly name: string;
  readonly '~recordLens.handle': true;
}

/** Record-store policy inside `defineLens`. */
export type EditorLensRecordsSpec = Readonly<{
  /**
   * Policy for record sets not listed in `sets`.
   * Defaults to `'deny'` whenever `records` is provided.
   */
  defaultAccess?: 'deny' | 'passthrough' | 'read-only';
  /** Per-set typed lens rules created via `defineRecordLens`. */
  sets?: readonly EditorRecordSetLens[];
}>;

/** Half-open canonical UTF-16 text-stream span `[start, end)` masked with `replacement`. */
export type EditorLensTextMask = Readonly<{
  end: number;
  replacement: string;
  start: number;
}>;

/** Sub-block text-span masking policy for an `EditorLens`. */
export type EditorLensTextSpec<TPrepared = unknown> = Readonly<{
  /**
   * Return non-overlapping canonical UTF-16 text-stream spans `[start, end)` to
   * replace with `replacement` inside every visible text-bearing element. Must
   * be pure and deterministic.
   */
  mask: (
    text: string,
    element: ReadElement,
    ctx: LensReadContext<TPrepared>
  ) => readonly EditorLensTextMask[];
}>;

/** Complete declarative specification passed to `defineLens`. */
export type EditorLensSpec<TPrepared = undefined> = Readonly<{
  blocks?: EditorLensBlocksSpec<TPrepared>;
  /** Recursive nested-element and inline visibility policy. */
  elements?: EditorLensElementsSpec<TPrepared>;
  /** Diagnostic name for the lens. */
  name?: string;
  /**
   * Precompute read-only document state once per upstream stage snapshot before
   * evaluating `roots`, `blocks`, `elements`, `records`, and `text`.
   */
  prepare?: (
    doc: EditorDocumentValue,
    ctx: LensReadContext<undefined>
  ) => TPrepared;
  /** Lock all writes (blocks, roots, records, and state fields) through this lens. */
  readOnly?: boolean;
  records?: EditorLensRecordsSpec;
  roots?: EditorLensRootsSpec<TPrepared>;
  /**
   * Viewer ACL scope tags checked against `SchemaRecordSet.scopeTags` and
   * `SchemaRecordField.acl.scopeTags` (any-match per tagged set/field; `[]`
   * denies all tagged sets/fields; omitted applies no tag filter).
   */
  scopeTags?: readonly string[];
  /**
   * Policy for editor `stateFields` (`meta` and `shared-state`).
   * Defaults to `'deny'` when `records` or `scopeTags` is configured, else `'passthrough'`.
   */
  stateFields?: 'deny' | 'passthrough' | 'read-only';
  /** Sub-block text-span masking policy applied recursively to visible text-bearing elements. */
  text?: EditorLensTextSpec<TPrepared>;
}>;

/** Options for `projectDocumentChange`. */
export type ProjectDocumentChangeOptions = Readonly<{
  /** Canonical document before `change` was applied. */
  base: EditorDocumentValue | JsonEditorValue;
  /** Canonical change to project into lens coordinates. */
  change: DocumentChange;
  /** Editor providing compiled schema and plugin context (not mutated). */
  editor: AnyEditor;
  /** Lens defining the projection boundary. */
  lens: EditorLens;
}>;

/** Options for `liftLensChange`. */
export type LiftLensChangeOptions = Readonly<{
  /**
   * Optional authored proposal mode: when `intent: 'propose'`, lifts plain
   * projected edits into canonical authored proposals attributed to `authorId`
   * on an isolated scratch editor without mutating `editor`.
   */
  authored?: Readonly<{
    authorId: string;
    intent: 'edit' | 'propose';
    writePolicy?: 'propose-only';
    writerScope?: string;
  }>;
  /** Canonical document at the base state matching the projected change. */
  base: EditorDocumentValue | JsonEditorValue;
  /** Projected-space change to lift into canonical coordinates. */
  change: DocumentChange;
  /** Editor providing compiled schema and plugin context (not mutated). */
  editor: AnyEditor;
  /** Optional predicate flagging reserved or deleted canonical element IDs. */
  isReservedId?: (id: string) => boolean;
  /** Lens defining the projection and write policy. */
  lens: EditorLens;
  /** Optional writer-scoped ID allocator used when reminting colliding hidden IDs. */
  mintId?: () => string;
}>;

/** Opaque frozen bidirectional view lens created by `defineLens` or `composeLenses`. */
export interface EditorLens {
  readonly name: string | undefined;
  readonly '~lens.handle': true;
}
