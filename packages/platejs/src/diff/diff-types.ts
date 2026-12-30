import {
  type Editor,
  type EditorSchema,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Slice,
  sliceOf,
} from '../core';

export function isSafeObjectKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (!isSafeObjectKey(k)) continue;
    out[k] = cloneValue(v);
  }
  return out as T;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(bRec, k) || !sameValue(aRec[k], bRec[k])) return false;
  }
  return true;
}

function nodePlainText(node: NodeJSON): string {
  if (isTextNode(node)) return node.text;
  if (isElementNode(node)) {
    return node.children.map(nodePlainText).join('');
  }
  return '';
}

export function getPlainText(nodes: readonly NodeJSON[]): string {
  return nodes.map(nodePlainText).join('\n');
}

/** Single block-level addition, removal, or modification between two node lists. */
export interface DiffHunk {
  readonly afterIndex: number;
  readonly afterNode?: NodeJSON;
  readonly beforeIndex: number;
  readonly beforeNode?: NodeJSON;
  readonly kind: 'added' | 'modified' | 'removed';
}

/** Block index where left and right versions diverge from a shared base. */
export interface ThreeWayConflictHunk {
  readonly baseText: string;
  readonly index: number;
  readonly leftText: string;
  readonly rightText: string;
}

/** Offset range within a primary or named root referenced by a comparison. */
export type ComparisonSpan = Readonly<{
  from: number;
  root: string | null;
  to: number;
}>;

/** Minimal schema fingerprint and version identity attached to comparison snapshots. */
export type EditorSchemaIdentity = Readonly<{
  fingerprint?: string;
  version?: number;
  [key: string]: unknown;
}>;

/** Normalized document payload containing primary children and optional named roots. */
export type ComparisonDocument<
  V extends readonly NodeJSON[] = readonly NodeJSON[],
> = Readonly<{
  children: V;
  roots?: Readonly<Record<string, readonly NodeJSON[]>>;
}>;

/** Immutable document snapshot paired with its schema and envelope fingerprint. */
export type ComparisonSnapshot<
  V extends readonly NodeJSON[] = readonly NodeJSON[],
> = Readonly<{
  document: ComparisonDocument<V>;
  envelopeFingerprint: string | null;
  schema: EditorSchemaIdentity;
}>;

/** Informational or warning diagnostic emitted during document comparison. */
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

/** Mapping between before and after spans for matched or copied content. */
export type ComparisonCorrespondence = Readonly<{
  after: readonly ComparisonSpan[];
  before: readonly ComparisonSpan[];
  kind: 'copy' | 'primary';
}>;

type ComparisonEffectBase = Readonly<{
  after: readonly ComparisonSpan[];
  before: readonly ComparisonSpan[];
  id: string;
}>;

/** Atomic structural, text, format, property, or root change in a comparison. */
export type ComparisonEffect = ComparisonEffectBase &
  (
    | Readonly<{ kind: 'structure' }>
    | Readonly<{
        afterText: string;
        kind: 'insert';
      }>
    | Readonly<{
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

/** Grouped change unit pairing affected spans, correspondences, effects, and dependencies. */
export type ComparedChange = Readonly<{
  after: readonly ComparisonSpan[];
  before: readonly ComparisonSpan[];
  correspondence: readonly ComparisonCorrespondence[];
  effects: readonly ComparisonEffect[];
  id: string;
  requiredChangeIds: readonly string[];
}>;

/** Summary of root creations, deletions, and emptiness for a document comparison. */
export type ComparisonDocumentChange = Readonly<{
  createRoots: ReadonlySet<string>;
  deleteRoots: ReadonlySet<string>;
  empty: boolean;
}>;

/** Structured diff result comparing two document snapshots. */
export type Comparison<V extends readonly NodeJSON[] = readonly NodeJSON[]> =
  Readonly<{
    after: ComparisonSnapshot<V>;
    before: ComparisonSnapshot<V>;
    change: ComparisonDocumentChange;
    changes: readonly ComparedChange[];
    diagnostics: readonly ComparisonDiagnostic[];
    id: string;
  }>;

declare const preparedDiffBrand: unique symbol;

/** Validated, opaque diff payload ready to be applied to an editor. */
export type PreparedDiff<V extends readonly NodeJSON[] = readonly NodeJSON[]> =
  Readonly<{
    [preparedDiffBrand]: true;
    after: ComparisonSnapshot<V>['document'];
    before: ComparisonSnapshot<V>;
  }>;

/** Result union reporting either a ready prepared diff or a blocking reason. */
export type PrepareDiffResult<
  V extends readonly NodeJSON[] = readonly NodeJSON[],
> =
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

/** Result union returned after applying a prepared diff to an editor. */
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

/** Category explaining why two concurrent document edits conflicted during merge. */
export type MergeConflictReason =
  | 'delete-edit'
  | 'placement'
  | 'property'
  | 'root'
  | 'schema'
  | 'structure'
  | 'text-overlap';

/** Content slice and placement metadata representing one side of a merge conflict. */
export type MergeRegion<_V extends readonly NodeJSON[] = readonly NodeJSON[]> =
  Readonly<{
    content: Slice;
    placement: Readonly<{
      namespace: 'base' | 'current' | 'incoming';
      nextId: string | null;
      parentId: string | null;
      previousId: string | null;
    }>;
    span: ComparisonSpan;
  }>;

/** Conflicting property values across base, current, and incoming documents. */
export type MergeConflictProperty = Readonly<{
  base: unknown;
  current: unknown;
  incoming: unknown;
  key: string;
}>;

/** Detailed three-way merge conflict with base, current, and incoming regions. */
export type MergeConflict<V extends readonly NodeJSON[] = readonly NodeJSON[]> =
  Readonly<{
    base: ReadonlyArray<MergeRegion<V>>;
    choices: ReadonlyArray<'both' | 'current' | 'custom' | 'incoming'>;
    current: ReadonlyArray<MergeRegion<V>>;
    id: string;
    incoming: ReadonlyArray<MergeRegion<V>>;
    previewSpans: readonly ComparisonSpan[];
    properties?: readonly MergeConflictProperty[];
    reason: MergeConflictReason;
  }>;

/** User choice resolving a specific merge conflict with an existing or custom slice. */
export type MergeResolution<
  _V extends readonly NodeJSON[] = readonly NodeJSON[],
> = Readonly<{
  conflictId: string;
}> &
  (
    | Readonly<{ choice: 'both' | 'current' | 'incoming' }>
    | Readonly<{
        choice: 'custom';
        content: Slice;
      }>
  );

/** Result union returned by a three-way document merge operation. */
export type MergeResult<V extends readonly NodeJSON[] = readonly NodeJSON[]> =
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

/** Allowed resolution strategy for a conflict hunk. */
export type ConflictHunkChoice = 'both' | 'current' | 'custom' | 'incoming';

/** Display-ready conflict hunk enriching a merge conflict with plain text and block IDs. */
export type ConflictHunk<V extends readonly NodeJSON[] = readonly NodeJSON[]> =
  Readonly<{
    base: ReadonlyArray<MergeRegion<V>>;
    baseText: string;
    blockIds: readonly string[];
    choices: readonly ConflictHunkChoice[];
    current: ReadonlyArray<MergeRegion<V>>;
    currentText: string;
    id: string;
    incoming: ReadonlyArray<MergeRegion<V>>;
    incomingText: string;
    previewSpans: readonly ComparisonSpan[];
    properties?: readonly MergeConflictProperty[];
    reason: MergeConflictReason;
    root: string | null;
  }>;

/** Alias for a merge resolution targeting a conflict hunk. */
export type ConflictHunkResolution<
  V extends readonly NodeJSON[] = readonly NodeJSON[],
> = MergeResolution<V>;

/** Outcome union returned after rebasing a change-request branch onto current content. */
export type RebaseChangeRequestBranchResult<
  V extends readonly NodeJSON[] = readonly NodeJSON[],
> =
  | Readonly<{
      diff: PreparedDiff<V>;
      hunks: readonly [];
      status: 'rebased';
    }>
  | Readonly<{
      hunks: ReadonlyArray<ConflictHunk<V>>;
      preview: ComparisonSnapshot<V>['document'];
      status: 'conflicted';
    }>
  | Readonly<{
      reason: Extract<MergeResult<V>, { kind: 'blocked' }>['reason'];
      status: 'blocked';
    }>;

/** Schema input accepted by comparison, diff preparation, and merge operations. */
export type DiffSchemaInput =
  | EditorSchema
  | Readonly<Record<string, unknown>>
  | undefined;

/** Input options for computing a structured comparison between two documents. */
export type CompareInput<_V extends readonly NodeJSON[] = readonly NodeJSON[]> =
  Readonly<{
    after: unknown;
    before: unknown;
    identity?: 'authoritative' | 'reconcile';
    schema?: DiffSchemaInput;
    signal?: AbortSignal;
    unknownRecords?: 'preserve' | 'reject';
  }>;

/** Input options for preparing an applicable diff from a comparison. */
export type PrepareDiffInput<
  V extends readonly NodeJSON[] = readonly NodeJSON[],
> = Readonly<{
  comparison: Comparison<V>;
  editor?: Editor;
  groupIds?: readonly string[];
  schema?: DiffSchemaInput;
}>;

/** Input options for applying a prepared diff to an editor instance. */
export type ApplyDiffInput<
  V extends readonly NodeJSON[] = readonly NodeJSON[],
> = Readonly<{
  diff: PreparedDiff<V>;
  editor: Editor;
}>;

/** Input options for performing a three-way merge across base, current, and incoming docs. */
export type MergeInput<V extends readonly NodeJSON[] = readonly NodeJSON[]> =
  Readonly<{
    base: unknown;
    current: unknown;
    editor?: Editor;
    incoming: unknown;
    resolutions?: ReadonlyArray<MergeResolution<V>>;
    schema?: DiffSchemaInput;
    signal?: AbortSignal;
    workLimit?: number;
  }>;

export type PreparedDiffPayload = Readonly<{
  after: ComparisonDocument;
  before: ComparisonSnapshot;
  empty: boolean;
}>;

export type ChangeBlockMeta = Readonly<{
  afterCount: number;
  afterIndex: number;
  beforeCount: number;
  beforeIndex: number;
  isMove?: boolean;
  targetBeforeIndex?: number;
}>;

export const preparedDiffPayloads = new WeakMap<object, PreparedDiffPayload>();
export const changeBlockMeta = new WeakMap<ComparedChange, ChangeBlockMeta>();

export function toComparisonDocument<
  V extends readonly NodeJSON[] = readonly NodeJSON[],
>(input: unknown): ComparisonDocument<V> {
  if (Array.isArray(input)) {
    return Object.freeze({
      children: cloneValue(input) as unknown as V,
    });
  }
  if (input && typeof input === 'object') {
    const rec = input as Record<string, unknown>;
    if ('document' in rec && rec.document && typeof rec.document === 'object') {
      return toComparisonDocument<V>(rec.document);
    }
    const children = Array.isArray(rec.children)
      ? (cloneValue(rec.children) as unknown as V)
      : ([] as unknown as V);
    const roots =
      rec.roots && typeof rec.roots === 'object'
        ? (cloneValue(rec.roots) as Readonly<
            Record<string, readonly NodeJSON[]>
          >)
        : undefined;
    return Object.freeze({
      children,
      ...(roots ? { roots } : {}),
    });
  }
  return Object.freeze({ children: [] as unknown as V });
}

export function schemaIdentityOf(
  schema: DiffSchemaInput
): EditorSchemaIdentity {
  if (
    schema &&
    typeof schema === 'object' &&
    'identity' in schema &&
    typeof (schema as { identity?: unknown }).identity === 'function'
  ) {
    return (schema as { identity: () => EditorSchemaIdentity }).identity();
  }
  return Object.freeze({ version: 1 });
}

export function hashKey(raw: string): string {
  let h = 2_166_136_261;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16_777_619);
  }
  return (h >>> 0).toString(36);
}

export function createPreparedDiffHandle<V extends readonly NodeJSON[]>(
  before: ComparisonSnapshot<V>,
  after: ComparisonDocument<V>,
  empty: boolean
): PreparedDiff<V> {
  const handle = Object.freeze({
    after,
    before,
  }) as PreparedDiff<V>;
  preparedDiffPayloads.set(handle, {
    after,
    before,
    empty,
  });
  return handle;
}

export function makeRegion<V extends readonly NodeJSON[]>(
  nodes: readonly NodeJSON[],
  namespace: 'base' | 'current' | 'incoming',
  index: number,
  root: string | null = null
): MergeRegion<V> {
  return Object.freeze({
    content: sliceOf(nodes.map((n) => cloneValue(n))),
    placement: Object.freeze({
      namespace,
      nextId: null,
      parentId: null,
      previousId: null,
    }),
    span: Object.freeze({ from: index, root, to: index + nodes.length }),
  });
}

export function nodeIdOf(node: NodeJSON | undefined): string | null {
  if (!node || !isElementNode(node)) return null;
  const { id } = node as Record<string, unknown>;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function readRootNodes(
  roots: Readonly<Record<string, readonly NodeJSON[]>> | undefined,
  root: string
): readonly NodeJSON[] {
  return roots && Object.hasOwn(roots, root) ? (roots[root] ?? []) : [];
}
