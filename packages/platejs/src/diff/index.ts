import {
  cloneValue,
  type CompiledSchema,
  type ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  sameValue,
} from '../core';

/** Single block-level addition, removal, or modification between two node lists. */
export interface DiffHunk {
  readonly afterIndex: number;
  readonly afterNode?: Descendant;
  readonly beforeIndex: number;
  readonly beforeNode?: Descendant;
  readonly kind: 'added' | 'modified' | 'removed';
}

/** Block index where left and right versions diverge from a shared base. */
export interface ThreeWayConflictHunk {
  readonly baseText: string;
  readonly index: number;
  readonly leftText: string;
  readonly rightText: string;
}

/** Computes block-level diff hunks between two document node lists. */
export function diffDocumentBlocks(
  before: readonly Descendant[],
  after: readonly Descendant[]
): DiffHunk[] {
  const m = before.length;
  const n = after.length;
  // Use LCS DP when bounded, falling back to prefix/suffix trim + index diff for huge docs.
  let prefix = 0;
  while (prefix < m && prefix < n && sameValue(before[prefix], after[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    sameValue(before[m - 1 - suffix], after[n - 1 - suffix])
  ) {
    suffix += 1;
  }
  const bLen = m - prefix - suffix;
  const aLen = n - prefix - suffix;
  if (bLen === 0 && aLen === 0) return [];

  const hunks: DiffHunk[] = [];
  if (bLen === 0) {
    for (let j = 0; j < aLen; j += 1) {
      hunks.push({
        afterIndex: prefix + j,
        afterNode: after[prefix + j],
        beforeIndex: prefix,
        kind: 'added',
      });
    }
    return hunks;
  }
  if (aLen === 0) {
    for (let i = 0; i < bLen; i += 1) {
      hunks.push({
        afterIndex: prefix,
        beforeIndex: prefix + i,
        beforeNode: before[prefix + i],
        kind: 'removed',
      });
    }
    return hunks;
  }

  if (bLen * aLen <= 250_000) {
    const dp = new Int32Array((bLen + 1) * (aLen + 1));
    const stride = aLen + 1;
    for (let i = bLen - 1; i >= 0; i -= 1) {
      for (let j = aLen - 1; j >= 0; j -= 1) {
        if (sameValue(before[prefix + i], after[prefix + j])) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    const flushRegion = (
      removedRun: DiffHunk[],
      addedRun: DiffHunk[]
    ): void => {
      const pairs = Math.min(removedRun.length, addedRun.length);
      for (let p = 0; p < pairs; p += 1) {
        hunks.push({
          afterIndex: addedRun[p].afterIndex,
          afterNode: addedRun[p].afterNode,
          beforeIndex: removedRun[p].beforeIndex,
          beforeNode: removedRun[p].beforeNode,
          kind: 'modified',
        });
      }
      for (let p = pairs; p < removedRun.length; p += 1) {
        hunks.push(removedRun[p]);
      }
      for (let p = pairs; p < addedRun.length; p += 1) {
        hunks.push(addedRun[p]);
      }
      removedRun.length = 0;
      addedRun.length = 0;
    };
    const removedRun: DiffHunk[] = [];
    const addedRun: DiffHunk[] = [];
    let i = 0;
    let j = 0;
    while (i < bLen || j < aLen) {
      if (
        i < bLen &&
        j < aLen &&
        sameValue(before[prefix + i], after[prefix + j])
      ) {
        flushRegion(removedRun, addedRun);
        i += 1;
        j += 1;
      } else if (
        j < aLen &&
        (i === bLen || dp[i * stride + (j + 1)] >= dp[(i + 1) * stride + j])
      ) {
        addedRun.push({
          afterIndex: prefix + j,
          afterNode: after[prefix + j],
          beforeIndex: prefix + i,
          kind: 'added',
        });
        j += 1;
      } else {
        removedRun.push({
          afterIndex: prefix + j,
          beforeIndex: prefix + i,
          beforeNode: before[prefix + i],
          kind: 'removed',
        });
        i += 1;
      }
    }
    flushRegion(removedRun, addedRun);
    return hunks;
  }

  const max = Math.max(bLen, aLen);
  for (let k = 0; k < max; k += 1) {
    const b = k < bLen ? before[prefix + k] : undefined;
    const a = k < aLen ? after[prefix + k] : undefined;
    if (b === undefined && a !== undefined) {
      hunks.push({
        afterIndex: prefix + k,
        afterNode: a,
        beforeIndex: prefix + k,
        kind: 'added',
      });
    } else if (a === undefined && b !== undefined) {
      hunks.push({
        afterIndex: prefix + k,
        beforeIndex: prefix + k,
        beforeNode: b,
        kind: 'removed',
      });
    } else if (b !== undefined && a !== undefined && !sameValue(b, a)) {
      hunks.push({
        afterIndex: prefix + k,
        afterNode: a,
        beforeIndex: prefix + k,
        beforeNode: b,
        kind: 'modified',
      });
    }
  }
  return hunks;
}

/** Detects block-level three-way conflicts across base, left, and right node lists. */
export function detectThreeWayConflicts(
  base: readonly Descendant[],
  left: readonly Descendant[],
  right: readonly Descendant[]
): ThreeWayConflictHunk[] {
  const conflicts: ThreeWayConflictHunk[] = [];
  const max = Math.max(base.length, left.length, right.length);
  for (let i = 0; i < max; i += 1) {
    const bNode = base[i];
    const lNode = left[i];
    const rNode = right[i];
    const leftChanged = !sameValue(bNode, lNode);
    const rightChanged = !sameValue(bNode, rNode);
    if (leftChanged && rightChanged && !sameValue(lNode, rNode)) {
      conflicts.push({
        baseText: bNode ? getPlainText([bNode]) : '',
        index: i,
        leftText: lNode ? getPlainText([lNode]) : '',
        rightText: rNode ? getPlainText([rNode]) : '',
      });
    }
  }
  return conflicts;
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
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  children: V;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

/** Immutable document snapshot paired with its schema and envelope fingerprint. */
export type ComparisonSnapshot<
  V extends readonly Descendant[] = readonly Descendant[],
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
export type Comparison<
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  after: ComparisonSnapshot<V>;
  before: ComparisonSnapshot<V>;
  change: ComparisonDocumentChange;
  changes: readonly ComparedChange[];
  diagnostics: readonly ComparisonDiagnostic[];
  id: string;
}>;

declare const preparedDiffBrand: unique symbol;

/** Validated, opaque diff payload ready to be applied to an editor. */
export type PreparedDiff<
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  [preparedDiffBrand]: true;
  after: ComparisonSnapshot<V>['document'];
  before: ComparisonSnapshot<V>;
}>;

/** Result union reporting either a ready prepared diff or a blocking reason. */
export type PrepareDiffResult<
  V extends readonly Descendant[] = readonly Descendant[],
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
export type MergeRegion<
  _V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  content: ContentSlice;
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
export type MergeConflict<
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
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
  _V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  conflictId: string;
}> &
  (
    | Readonly<{ choice: 'both' | 'current' | 'incoming' }>
    | Readonly<{
        choice: 'custom';
        content: ContentSlice;
      }>
  );

/** Result union returned by a three-way document merge operation. */
export type MergeResult<
  V extends readonly Descendant[] = readonly Descendant[],
> =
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
export type ConflictHunk<
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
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
  V extends readonly Descendant[] = readonly Descendant[],
> = MergeResolution<V>;

/** Outcome union returned after rebasing a change-request branch onto current content. */
export type RebaseChangeRequestBranchResult<
  V extends readonly Descendant[] = readonly Descendant[],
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
  | CompiledSchema
  | Readonly<Record<string, unknown>>
  | undefined;

/** Input options for computing a structured comparison between two documents. */
export type CompareInput<
  _V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  after: unknown;
  before: unknown;
  identity?: 'authoritative' | 'reconcile';
  schema?: DiffSchemaInput;
  signal?: AbortSignal;
  unknownRecords?: 'preserve' | 'reject';
}>;

/** Input options for preparing an applicable diff from a comparison. */
export type PrepareDiffInput<
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  comparison: Comparison<V>;
  editor?: Editor;
  groupIds?: readonly string[];
  schema?: DiffSchemaInput;
}>;

/** Input options for applying a prepared diff to an editor instance. */
export type ApplyDiffInput<
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  diff: PreparedDiff<V>;
  editor: Editor;
}>;

/** Input options for performing a three-way merge across base, current, and incoming docs. */
export type MergeInput<
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  base: unknown;
  current: unknown;
  editor?: Editor;
  incoming: unknown;
  resolutions?: ReadonlyArray<MergeResolution<V>>;
  schema?: DiffSchemaInput;
  signal?: AbortSignal;
  workLimit?: number;
}>;

type PreparedDiffPayload = Readonly<{
  after: ComparisonDocument;
  before: ComparisonSnapshot;
  empty: boolean;
}>;

type ChangeBlockMeta = Readonly<{
  afterCount: number;
  afterIndex: number;
  beforeCount: number;
  beforeIndex: number;
}>;

const preparedDiffPayloads = new WeakMap<object, PreparedDiffPayload>();
const changeBlockMeta = new WeakMap<ComparedChange, ChangeBlockMeta>();

function tokenSizeOf(node: Descendant): number {
  if (isTextNode(node)) return node.text.length + 2;
  let total = 2;
  for (const child of node.children) {
    total += tokenSizeOf(child);
  }
  return total;
}

function computeBlockTokenOffsets(nodes: readonly Descendant[]): number[] {
  const offsets: number[] = new Array(nodes.length + 1);
  let pos = 0;
  offsets[0] = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    pos += tokenSizeOf(nodes[i]);
    offsets[i + 1] = pos;
  }
  return offsets;
}

interface TextLeafSpan {
  readonly contentFrom: number;
  readonly contentTo: number;
  readonly flatEnd: number;
  readonly flatStart: number;
  readonly marks: Readonly<Record<string, unknown>>;
  readonly text: string;
}

function extractLeafMarks(node: Descendant): Readonly<Record<string, unknown>> {
  const marks: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k !== 'text' && v !== undefined) {
      marks[k] = v;
    }
  }
  return Object.freeze(marks);
}

function extractElementProps(
  node: Descendant
): Readonly<Record<string, unknown>> {
  const props: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k !== 'type' && k !== 'children' && v !== undefined) {
      props[k] = v;
    }
  }
  return Object.freeze(props);
}

function collectTextLeaves(
  node: Descendant,
  startOffset: number
): readonly TextLeafSpan[] {
  const leaves: TextLeafSpan[] = [];
  let pos = startOffset;
  let flat = 0;
  const visit = (n: Descendant): void => {
    pos += 1;
    if (isTextNode(n)) {
      const contentFrom = pos;
      pos += n.text.length;
      const contentTo = pos;
      const flatStart = flat;
      flat += n.text.length;
      leaves.push({
        contentFrom,
        contentTo,
        flatEnd: flat,
        flatStart,
        marks: extractLeafMarks(n),
        text: n.text,
      });
    } else {
      for (const child of n.children) {
        visit(child);
      }
    }
    pos += 1;
  };
  visit(node);
  return leaves;
}

function flatRangeToTokenSpans(
  leaves: readonly TextLeafSpan[],
  start: number,
  end: number
): readonly ComparisonSpan[] {
  if (start >= end) return Object.freeze([]);
  const spans: ComparisonSpan[] = [];
  for (const leaf of leaves) {
    if (leaf.flatEnd <= start || leaf.flatStart >= end) continue;
    const localStart = Math.max(start, leaf.flatStart) - leaf.flatStart;
    const localEnd = Math.min(end, leaf.flatEnd) - leaf.flatStart;
    if (localStart < localEnd) {
      spans.push(
        Object.freeze({
          from: leaf.contentFrom + localStart,
          root: null,
          to: leaf.contentFrom + localEnd,
        })
      );
    }
  }
  return Object.freeze(spans);
}

function marksAtFlatOffset(
  leaves: readonly TextLeafSpan[],
  offset: number
): Readonly<Record<string, unknown>> {
  for (const leaf of leaves) {
    if (offset >= leaf.flatStart && offset < leaf.flatEnd) {
      return leaf.marks;
    }
  }
  return Object.freeze({});
}

function buildModifiedBlockEffects(
  cmpId: string,
  idx: number,
  beforeNode: Descendant,
  beforeSpan: readonly ComparisonSpan[],
  afterNode: Descendant,
  afterSpan: readonly ComparisonSpan[]
): readonly ComparisonEffect[] {
  const effects: ComparisonEffect[] = [];
  let effectSeq = 0;
  const nextId = (): string => {
    const id =
      effectSeq === 0
        ? `${cmpId}:effect:${idx}`
        : `${cmpId}:effect:${idx}:${effectSeq}`;
    effectSeq += 1;
    return id;
  };

  if (isElementNode(beforeNode) && isElementNode(afterNode)) {
    if (beforeNode.type !== afterNode.type) {
      effects.push(
        Object.freeze({
          after: afterSpan,
          afterType: afterNode.type,
          before: beforeSpan,
          beforeType: beforeNode.type,
          id: nextId(),
          kind: 'node-type' as const,
        })
      );
    }
    const beforeProps = extractElementProps(beforeNode);
    const afterProps = extractElementProps(afterNode);
    if (!sameValue(beforeProps, afterProps)) {
      effects.push(
        Object.freeze({
          after: afterSpan,
          afterProperties: Object.freeze([afterProps]),
          before: beforeSpan,
          beforeProperties: Object.freeze([beforeProps]),
          id: nextId(),
          kind: 'property' as const,
        })
      );
    }
  }

  const beforeFrom = beforeSpan[0]?.from ?? 0;
  const afterFrom = afterSpan[0]?.from ?? 0;
  const beforeLeaves = collectTextLeaves(beforeNode, beforeFrom);
  const afterLeaves = collectTextLeaves(afterNode, afterFrom);
  const beforeText = beforeLeaves.map((l) => l.text).join('');
  const afterText = afterLeaves.map((l) => l.text).join('');

  if (beforeText !== afterText) {
    let prefix = 0;
    while (
      prefix < beforeText.length &&
      prefix < afterText.length &&
      beforeText[prefix] === afterText[prefix]
    ) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < beforeText.length - prefix &&
      suffix < afterText.length - prefix &&
      beforeText[beforeText.length - 1 - suffix] ===
        afterText[afterText.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    const bEnd = beforeText.length - suffix;
    const aEnd = afterText.length - suffix;
    const bSlice = beforeText.slice(prefix, bEnd);
    const aSlice = afterText.slice(prefix, aEnd);
    const bSpans = flatRangeToTokenSpans(beforeLeaves, prefix, bEnd);
    const aSpans = flatRangeToTokenSpans(afterLeaves, prefix, aEnd);

    if (bSlice.length === 0 && aSlice.length > 0) {
      effects.push(
        Object.freeze({
          after: aSpans.length > 0 ? aSpans : afterSpan,
          afterText: aSlice,
          before: Object.freeze([]),
          id: nextId(),
          kind: 'insert' as const,
        })
      );
    } else if (aSlice.length === 0 && bSlice.length > 0) {
      effects.push(
        Object.freeze({
          after: Object.freeze([]),
          before: bSpans.length > 0 ? bSpans : beforeSpan,
          beforeText: bSlice,
          id: nextId(),
          kind: 'delete' as const,
        })
      );
    } else {
      effects.push(
        Object.freeze({
          after: aSpans.length > 0 ? aSpans : afterSpan,
          afterText: aSlice,
          before: bSpans.length > 0 ? bSpans : beforeSpan,
          beforeText: bSlice,
          id: nextId(),
          kind: 'text' as const,
        })
      );
    }
  } else if (beforeText.length > 0) {
    const boundarySet = new Set<number>([0, beforeText.length]);
    for (const leaf of beforeLeaves) {
      boundarySet.add(leaf.flatStart);
      boundarySet.add(leaf.flatEnd);
    }
    for (const leaf of afterLeaves) {
      boundarySet.add(leaf.flatStart);
      boundarySet.add(leaf.flatEnd);
    }
    const boundaries = [...boundarySet].sort((a, b) => a - b);
    let runStart: number | null = null;
    let runBeforeMarks: Readonly<Record<string, unknown>> | null = null;
    let runAfterMarks: Readonly<Record<string, unknown>> | null = null;
    const flushMarkRun = (runEnd: number) => {
      if (runStart === null || runStart >= runEnd) return;
      const bSpans = flatRangeToTokenSpans(beforeLeaves, runStart, runEnd);
      const aSpans = flatRangeToTokenSpans(afterLeaves, runStart, runEnd);
      effects.push(
        Object.freeze({
          after: aSpans.length > 0 ? aSpans : afterSpan,
          afterProperties: Object.freeze([runAfterMarks ?? Object.freeze({})]),
          before: bSpans.length > 0 ? bSpans : beforeSpan,
          beforeProperties: Object.freeze([
            runBeforeMarks ?? Object.freeze({}),
          ]),
          id: nextId(),
          kind: 'property' as const,
        })
      );
      runStart = null;
      runBeforeMarks = null;
      runAfterMarks = null;
    };
    for (let i = 0; i < boundaries.length - 1; i += 1) {
      const segStart = boundaries[i];
      const segEnd = boundaries[i + 1];
      if (segStart >= segEnd) continue;
      const bMarks = marksAtFlatOffset(beforeLeaves, segStart);
      const aMarks = marksAtFlatOffset(afterLeaves, segStart);
      if (sameValue(bMarks, aMarks)) {
        flushMarkRun(segStart);
      } else if (
        runStart !== null &&
        sameValue(runBeforeMarks, bMarks) &&
        sameValue(runAfterMarks, aMarks)
      ) {
        // Extend current run with identical mark delta.
      } else {
        flushMarkRun(segStart);
        runStart = segStart;
        runBeforeMarks = bMarks;
        runAfterMarks = aMarks;
      }
    }
    flushMarkRun(beforeText.length);
  }

  if (effects.length === 0) {
    effects.push(
      Object.freeze({
        after: afterSpan,
        before: beforeSpan,
        id: nextId(),
        kind: 'structure' as const,
      })
    );
  }

  return Object.freeze(effects);
}

function tokenSpanToBlockRange(
  offsets: readonly number[],
  span: ComparisonSpan | undefined
): readonly [number, number] | null {
  if (!span) return null;
  let start = -1;
  let end = -1;
  for (let i = 0; i < offsets.length - 1; i += 1) {
    const bFrom = offsets[i];
    const bTo = offsets[i + 1];
    if (span.from < bTo && bFrom < span.to) {
      if (start < 0) start = i;
      end = i + 1;
    }
  }
  return start >= 0 ? [start, end] : null;
}

function toComparisonDocument<
  V extends readonly Descendant[] = readonly Descendant[],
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
            Record<string, readonly Descendant[]>
          >)
        : undefined;
    return Object.freeze({
      children,
      ...(roots ? { roots } : {}),
    });
  }
  return Object.freeze({ children: [] as unknown as V });
}

function schemaIdentityOf(schema: DiffSchemaInput): EditorSchemaIdentity {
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

function hashKey(raw: string): string {
  let h = 2_166_136_261;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16_777_619);
  }
  return (h >>> 0).toString(36);
}

function createPreparedDiffHandle<V extends readonly Descendant[]>(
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

function makeRegion<V extends readonly Descendant[]>(
  nodes: readonly Descendant[],
  namespace: 'base' | 'current' | 'incoming',
  index: number,
  root: string | null = null
): MergeRegion<V> {
  return Object.freeze({
    content: Object.freeze({
      content: nodes.map((n) => cloneValue(n)),
      openEnd: 0,
      openStart: 0,
    }),
    placement: Object.freeze({
      namespace,
      nextId: null,
      parentId: null,
      previousId: null,
    }),
    span: Object.freeze({ from: index, root, to: index + nodes.length }),
  });
}

function nodeIdOf(node: Descendant | undefined): string | null {
  if (!node || !isElementNode(node)) return null;
  const { id } = node as Record<string, unknown>;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/** Computes a structured comparison between before and after document inputs. */
export function compare<
  V extends readonly Descendant[] = readonly Descendant[],
>(input: CompareInput<V>): Promise<Comparison<V>> {
  if (input.signal?.aborted) {
    return Promise.reject(createAbortError('Comparison aborted'));
  }
  const beforeDoc = toComparisonDocument<V>(input.before);
  const afterDoc = toComparisonDocument<V>(input.after);
  const schemaId = schemaIdentityOf(input.schema);
  const beforeSnap: ComparisonSnapshot<V> = Object.freeze({
    document: beforeDoc,
    envelopeFingerprint: null,
    schema: schemaId,
  });
  const afterSnap: ComparisonSnapshot<V> = Object.freeze({
    document: afterDoc,
    envelopeFingerprint: null,
    schema: schemaId,
  });

  const beforeRoots = beforeDoc.roots ?? {};
  const afterRoots = afterDoc.roots ?? {};
  const createRoots = new Set<string>(
    Object.keys(afterRoots).filter((k) => !Object.hasOwn(beforeRoots, k))
  );
  const deleteRoots = new Set<string>(
    Object.keys(beforeRoots).filter((k) => !Object.hasOwn(afterRoots, k))
  );

  const beforeOffsets = computeBlockTokenOffsets(beforeDoc.children);
  const afterOffsets = computeBlockTokenOffsets(afterDoc.children);
  const hunks = diffDocumentBlocks(beforeDoc.children, afterDoc.children);
  const cmpId = `cmp:${hashKey(JSON.stringify([beforeDoc, afterDoc]))}`;
  const changes: ComparedChange[] = hunks.map((h, idx) => {
    const beforeSpan: readonly ComparisonSpan[] =
      h.beforeNode !== undefined
        ? Object.freeze([
            Object.freeze({
              from: beforeOffsets[h.beforeIndex],
              root: null,
              to: beforeOffsets[h.beforeIndex + 1],
            }),
          ])
        : Object.freeze([]);
    const afterSpan: readonly ComparisonSpan[] =
      h.afterNode !== undefined
        ? Object.freeze([
            Object.freeze({
              from: afterOffsets[h.afterIndex],
              root: null,
              to: afterOffsets[h.afterIndex + 1],
            }),
          ])
        : Object.freeze([]);

    const effects: readonly ComparisonEffect[] =
      h.kind === 'added'
        ? Object.freeze([
            Object.freeze({
              after: afterSpan,
              afterText: h.afterNode ? getPlainText([h.afterNode]) : '',
              before: beforeSpan,
              id: `${cmpId}:effect:${idx}`,
              kind: 'insert' as const,
            }),
          ])
        : h.kind === 'removed'
          ? Object.freeze([
              Object.freeze({
                after: afterSpan,
                before: beforeSpan,
                beforeText: h.beforeNode ? getPlainText([h.beforeNode]) : '',
                id: `${cmpId}:effect:${idx}`,
                kind: 'delete' as const,
              }),
            ])
          : h.beforeNode !== undefined && h.afterNode !== undefined
            ? buildModifiedBlockEffects(
                cmpId,
                idx,
                h.beforeNode,
                beforeSpan,
                h.afterNode,
                afterSpan
              )
            : Object.freeze([
                Object.freeze({
                  after: afterSpan,
                  afterText: h.afterNode ? getPlainText([h.afterNode]) : '',
                  before: beforeSpan,
                  beforeText: h.beforeNode ? getPlainText([h.beforeNode]) : '',
                  id: `${cmpId}:effect:${idx}`,
                  kind: 'text' as const,
                }),
              ]);

    const change = Object.freeze({
      after: afterSpan,
      before: beforeSpan,
      correspondence: Object.freeze([
        Object.freeze({
          after: afterSpan,
          before: beforeSpan,
          kind: 'primary' as const,
        }),
      ]),
      effects,
      id: `${cmpId}:change:${idx}`,
      requiredChangeIds: Object.freeze([]),
    });
    changeBlockMeta.set(change, {
      afterCount: h.afterNode !== undefined ? 1 : 0,
      afterIndex: h.afterIndex,
      beforeCount: h.beforeNode !== undefined ? 1 : 0,
      beforeIndex: h.beforeIndex,
    });
    return change;
  });

  for (const root of createRoots) {
    const idx = changes.length;
    const afterRootNodes = Object.hasOwn(afterRoots, root)
      ? (afterRoots[root] ?? [])
      : [];
    const afterLen = afterRootNodes.reduce(
      (sum, node) => sum + tokenSizeOf(node),
      0
    );
    const afterSpan = Object.freeze([
      Object.freeze({ from: 0, root, to: afterLen }),
    ]);
    changes.push(
      Object.freeze({
        after: afterSpan,
        before: Object.freeze([]),
        correspondence: Object.freeze([]),
        effects: Object.freeze([
          Object.freeze({
            after: afterSpan,
            before: Object.freeze([]),
            id: `${cmpId}:effect:${idx}`,
            kind: 'root-create' as const,
            root,
          }),
        ]),
        id: `${cmpId}:change:${idx}`,
        requiredChangeIds: Object.freeze([]),
      })
    );
  }
  for (const root of deleteRoots) {
    const idx = changes.length;
    const beforeRootNodes = Object.hasOwn(beforeRoots, root)
      ? (beforeRoots[root] ?? [])
      : [];
    const beforeLen = beforeRootNodes.reduce(
      (sum, node) => sum + tokenSizeOf(node),
      0
    );
    const beforeSpan = Object.freeze([
      Object.freeze({ from: 0, root, to: beforeLen }),
    ]);
    changes.push(
      Object.freeze({
        after: Object.freeze([]),
        before: beforeSpan,
        correspondence: Object.freeze([]),
        effects: Object.freeze([
          Object.freeze({
            after: Object.freeze([]),
            before: beforeSpan,
            id: `${cmpId}:effect:${idx}`,
            kind: 'root-delete' as const,
            root,
          }),
        ]),
        id: `${cmpId}:change:${idx}`,
        requiredChangeIds: Object.freeze([]),
      })
    );
  }

  return Promise.resolve(
    Object.freeze({
      after: afterSnap,
      before: beforeSnap,
      change: Object.freeze({
        createRoots,
        deleteRoots,
        empty: changes.length === 0,
      }),
      changes: Object.freeze(changes),
      diagnostics: Object.freeze([]),
      id: cmpId,
    })
  );
}

/** Validates selected comparison changes and builds an applicable prepared diff. */
export function prepareDiff<
  V extends readonly Descendant[] = readonly Descendant[],
>(input: PrepareDiffInput<V>): PrepareDiffResult<V> {
  const { comparison, groupIds } = input;
  if (!comparison || typeof comparison !== 'object') {
    return Object.freeze({ kind: 'blocked', reason: 'comparison' });
  }
  const allIds = new Set(comparison.changes.map((c) => c.id));
  const selectedIds = groupIds ?? [...allIds];
  if (
    new Set(selectedIds).size !== selectedIds.length ||
    selectedIds.some((id) => !allIds.has(id))
  ) {
    return Object.freeze({ kind: 'blocked', reason: 'selection' });
  }
  const isEmpty = selectedIds.length === 0 || comparison.change.empty;
  let targetDoc: ComparisonDocument<V>;
  if (isEmpty) {
    targetDoc = comparison.before.document;
  } else if (selectedIds.length === comparison.changes.length) {
    targetDoc = comparison.after.document;
  } else {
    const selectedSet = new Set(selectedIds);
    const beforeChildren = comparison.before.document.children;
    const afterChildren = comparison.after.document.children;
    const nextChildren: Descendant[] = beforeChildren.map((n) => cloneValue(n));
    const beforeRoots = comparison.before.document.roots ?? {};
    const afterRoots = comparison.after.document.roots ?? {};
    const nextRoots: Record<string, readonly Descendant[]> = {};
    for (const [k, v] of Object.entries(beforeRoots)) {
      nextRoots[k] = v.map((n) => cloneValue(n));
    }

    // Apply selected main-root block edits in reverse before-index order so indices remain valid.
    const beforeOffsets = computeBlockTokenOffsets(beforeChildren);
    const afterOffsets = computeBlockTokenOffsets(afterChildren);
    const resolveMainChangeMeta = (change: ComparedChange): ChangeBlockMeta => {
      const known = changeBlockMeta.get(change);
      if (known) return known;
      const bRange = tokenSpanToBlockRange(beforeOffsets, change.before[0]);
      const aRange = tokenSpanToBlockRange(afterOffsets, change.after[0]);
      return {
        afterCount: aRange ? aRange[1] - aRange[0] : 0,
        afterIndex: aRange ? aRange[0] : afterChildren.length,
        beforeCount: bRange ? bRange[1] - bRange[0] : 0,
        beforeIndex: bRange
          ? bRange[0]
          : Math.min(
              aRange ? aRange[0] : nextChildren.length,
              nextChildren.length
            ),
      };
    };
    const mainChanges = comparison.changes
      .filter((c) => selectedSet.has(c.id))
      .filter((c) => (c.before[0]?.root ?? c.after[0]?.root ?? null) === null)
      .map((change) => ({ change, meta: resolveMainChangeMeta(change) }))
      .sort(
        (a, b) =>
          b.meta.beforeIndex - a.meta.beforeIndex ||
          b.meta.afterIndex - a.meta.afterIndex
      );
    for (const { meta } of mainChanges) {
      const delStart = Math.min(meta.beforeIndex, nextChildren.length);
      const delCount = meta.beforeCount;
      const inserted =
        meta.afterCount > 0
          ? afterChildren
              .slice(meta.afterIndex, meta.afterIndex + meta.afterCount)
              .map((n) => cloneValue(n))
          : [];
      nextChildren.splice(delStart, delCount, ...inserted);
    }

    // Apply selected named-root changes.
    for (const change of comparison.changes) {
      if (!selectedSet.has(change.id)) continue;
      const rootName = change.before[0]?.root ?? change.after[0]?.root ?? null;
      if (!rootName) continue;
      if (change.after.length > 0 && Object.hasOwn(afterRoots, rootName)) {
        nextRoots[rootName] = afterRoots[rootName].map((n) => cloneValue(n));
      } else if (change.before.length > 0 && change.after.length === 0) {
        delete nextRoots[rootName];
      }
    }

    targetDoc = Object.freeze({
      ...comparison.before.document,
      children: Object.freeze(nextChildren) as unknown as V,
      ...(Object.keys(nextRoots).length > 0
        ? { roots: Object.freeze(nextRoots) }
        : {}),
    });
  }
  const diff = createPreparedDiffHandle<V>(
    comparison.before,
    targetDoc,
    isEmpty
  );
  return Object.freeze({ diff, kind: 'ready' });
}

/** Applies a prepared diff to an editor while checking freshness and write policy. */
export function applyDiff<
  V extends readonly Descendant[] = readonly Descendant[],
>(input: ApplyDiffInput<V>): Promise<ApplyDiffResult> {
  const payload = preparedDiffPayloads.get(input.diff);
  if (!payload) {
    return Promise.resolve(
      Object.freeze({ kind: 'blocked', reason: 'invalid-diff' })
    );
  }
  if (payload.empty) {
    return Promise.resolve(Object.freeze({ kind: 'unchanged' }));
  }
  const { editor } = input;
  if (editor.read.view.isReadOnly()) {
    return Promise.resolve(
      Object.freeze({ kind: 'blocked', reason: 'write-policy' })
    );
  }
  const liveValue = editor.read.value();
  if (!sameValue(liveValue.children, payload.before.document.children)) {
    return Promise.resolve(
      Object.freeze({ kind: 'stale', reason: 'document' })
    );
  }
  const nextChildren = payload.after.children.map((n) => cloneValue(n));
  const curLen = editor.read.blockCount();
  const prevRoots = liveValue.roots ?? {};
  const nextRoots = payload.after.roots ?? {};
  const commit = editor.tx((tx) => {
    if (curLen > 0) tx.removeNodes([], 0, curLen);
    if (nextChildren.length > 0) tx.insertNodes([], 0, nextChildren);
    for (const rootName of Object.keys(prevRoots)) {
      if (!Object.hasOwn(nextRoots, rootName)) {
        tx.deleteRoot(rootName);
      }
    }
    for (const [rootName, nodes] of Object.entries(nextRoots)) {
      const prevRoot = Object.hasOwn(prevRoots, rootName)
        ? prevRoots[rootName]
        : undefined;
      if (!sameValue(prevRoot, nodes)) {
        tx.createRoot(
          rootName,
          nodes.map((n) => cloneValue(n))
        );
      }
    }
  });
  if (!commit) {
    return Promise.resolve(
      Object.freeze({ kind: 'blocked', reason: 'write-policy' })
    );
  }
  return Promise.resolve(Object.freeze({ kind: 'applied' }));
}

function stripEphemeralIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripEphemeralIds);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'id') continue;
      out[k] = stripEphemeralIds(v);
    }
    return out;
  }
  return value;
}

function sameNodeContent(
  a: Descendant | undefined,
  b: Descendant | undefined
): boolean {
  if (sameValue(a, b)) return true;
  if (!a || !b) return false;
  const aHasId = isElementNode(a) && typeof a.id === 'string';
  const bHasId = isElementNode(b) && typeof b.id === 'string';
  if (aHasId !== bHasId) {
    return sameValue(stripEphemeralIds(a), stripEphemeralIds(b));
  }
  return false;
}

function clonePreservingId(
  node: Descendant,
  fallback?: Descendant,
  secondaryFallback?: Descendant
): Descendant {
  const cloned = cloneValue(node);
  if (isElementNode(cloned) && typeof cloned.id !== 'string') {
    const preservedId =
      (fallback && isElementNode(fallback) && typeof fallback.id === 'string'
        ? fallback.id
        : undefined) ??
      (secondaryFallback &&
      isElementNode(secondaryFallback) &&
      typeof secondaryFallback.id === 'string'
        ? secondaryFallback.id
        : undefined);
    if (preservedId !== undefined) {
      return { ...cloned, id: preservedId };
    }
  }
  return cloned;
}

function tokenizeForMerge(text: string): string[] {
  if (text.length === 0) return [];
  return text.match(/\S+|\s+/gu) ?? [text];
}

interface TextHunk {
  readonly end: number;
  readonly insert: readonly string[];
  readonly start: number;
}

function computeTokenHunks(
  base: readonly string[],
  target: readonly string[]
): readonly TextHunk[] {
  const n = base.length;
  const m = target.length;
  // Bail out on huge blocks to keep DP bounded.
  if (n * m > 250_000) return [];
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    Array.from({ length: m + 1 }, () => 0)
  );
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] =
        base[i] === target[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const hunks: TextHunk[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === target[j]) {
      i += 1;
      j += 1;
      continue;
    }
    const startI = i;
    const startJ = j;
    while (i < n || j < m) {
      if (i < n && j < m && base[i] === target[j]) break;
      if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) {
        i += 1;
      } else {
        j += 1;
      }
    }
    hunks.push({
      end: i,
      insert: target.slice(startJ, j),
      start: startI,
    });
  }
  return hunks;
}

function isPlainTextElement(
  node: Descendant | undefined
): node is ElementNode & {
  readonly children: readonly [{ readonly text: string }];
} {
  if (!node || !isElementNode(node) || node.children.length !== 1) return false;
  const leaf = node.children[0];
  return isTextNode(leaf) && Object.keys(leaf).length === 1;
}

function elementPropsWithoutId(node: ElementNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'children' || k === 'id') continue;
    out[k] = v;
  }
  return out;
}

function tryThreeWayMergeTextBlock(
  bNode: Descendant | undefined,
  cNode: Descendant | undefined,
  iNode: Descendant | undefined
): Descendant | null {
  if (
    !isPlainTextElement(bNode) ||
    !isPlainTextElement(cNode) ||
    !isPlainTextElement(iNode)
  ) {
    return null;
  }
  if (
    !sameValue(elementPropsWithoutId(bNode), elementPropsWithoutId(cNode)) ||
    !sameValue(elementPropsWithoutId(bNode), elementPropsWithoutId(iNode))
  ) {
    return null;
  }
  const baseTokens = tokenizeForMerge(bNode.children[0].text);
  const currentTokens = tokenizeForMerge(cNode.children[0].text);
  const incomingTokens = tokenizeForMerge(iNode.children[0].text);
  if (
    baseTokens.length * currentTokens.length > 250_000 ||
    baseTokens.length * incomingTokens.length > 250_000
  ) {
    return null;
  }
  const cHunks = computeTokenHunks(baseTokens, currentTokens);
  const iHunks = computeTokenHunks(baseTokens, incomingTokens);
  const merged: TextHunk[] = [];
  let ci = 0;
  let ii = 0;
  while (ci < cHunks.length || ii < iHunks.length) {
    const ch = cHunks[ci];
    const ih = iHunks[ii];
    if (!ih) {
      merged.push(ch);
      ci += 1;
      continue;
    }
    if (!ch) {
      merged.push(ih);
      ii += 1;
      continue;
    }
    if (
      ch.start === ih.start &&
      ch.end === ih.end &&
      sameValue(ch.insert, ih.insert)
    ) {
      merged.push(ch);
      ci += 1;
      ii += 1;
      continue;
    }
    if (
      ch.end < ih.start ||
      (ch.end === ih.start && (ch.start < ch.end || ih.start < ih.end))
    ) {
      merged.push(ch);
      ci += 1;
      continue;
    }
    if (
      ih.end < ch.start ||
      (ih.end === ch.start && (ih.start < ih.end || ch.start < ch.end))
    ) {
      merged.push(ih);
      ii += 1;
      continue;
    }
    return null;
  }

  const outTokens: string[] = [];
  let cursor = 0;
  for (const hunk of merged) {
    if (hunk.start < cursor) return null;
    for (let k = cursor; k < hunk.start; k += 1) {
      outTokens.push(baseTokens[k]);
    }
    outTokens.push(...hunk.insert);
    cursor = hunk.end;
  }
  for (let k = cursor; k < baseTokens.length; k += 1) {
    outTokens.push(baseTokens[k]);
  }
  return clonePreservingId(
    { ...cNode, children: [{ text: outTokens.join('') }] },
    cNode,
    bNode
  );
}

/** Performs a three-way merge of current and incoming documents against a shared base. */
export function merge<V extends readonly Descendant[] = readonly Descendant[]>(
  input: MergeInput<V>
): Promise<MergeResult<V>> {
  if (input.signal?.aborted) {
    return Promise.reject(createAbortError('Merge aborted'));
  }
  const baseDoc = toComparisonDocument<V>(input.base);
  const currentDoc = toComparisonDocument<V>(input.current);
  const incomingDoc = toComparisonDocument<V>(input.incoming);
  const schemaId = schemaIdentityOf(input.schema);

  const resolutionMap = new Map<string, MergeResolution<V>>();
  for (const res of input.resolutions ?? []) {
    resolutionMap.set(res.conflictId, res);
  }

  const base = baseDoc.children;
  const current = currentDoc.children;
  const incoming = incomingDoc.children;
  const max = Math.max(base.length, current.length, incoming.length);
  const unresolved: Array<MergeConflict<V>> = [];
  const mergedChildren: Descendant[] = [];
  let mergedTokenOffset = 0;
  const pushMerged = (node: Descendant): void => {
    mergedChildren.push(node);
    mergedTokenOffset += tokenSizeOf(node);
  };

  for (let i = 0; i < max; i += 1) {
    const bNode = base[i];
    const cNode = current[i];
    const iNode = incoming[i];
    const currentChanged = !sameNodeContent(bNode, cNode);
    const incomingChanged = !sameNodeContent(bNode, iNode);

    if (!currentChanged && !incomingChanged) {
      if (cNode) pushMerged(clonePreservingId(cNode, bNode));
      else if (bNode) pushMerged(cloneValue(bNode));
      continue;
    }
    if (currentChanged && !incomingChanged) {
      if (cNode) pushMerged(clonePreservingId(cNode, bNode));
      continue;
    }
    if (!currentChanged && incomingChanged) {
      if (iNode) pushMerged(clonePreservingId(iNode, cNode, bNode));
      continue;
    }
    if (sameNodeContent(cNode, iNode)) {
      if (cNode) pushMerged(clonePreservingId(cNode, bNode));
      continue;
    }

    const autoMerged = tryThreeWayMergeTextBlock(bNode, cNode, iNode);
    if (autoMerged) {
      pushMerged(autoMerged);
      continue;
    }

    const reason: MergeConflictReason =
      !cNode || !iNode ? 'delete-edit' : 'text-overlap';
    const conflictId = `merge-conflict:${hashKey(
      JSON.stringify([i, reason, bNode ?? null, cNode ?? null, iNode ?? null])
    )}`;
    const resolution = resolutionMap.get(conflictId);
    if (resolution) {
      if (resolution.choice === 'current') {
        if (cNode) pushMerged(clonePreservingId(cNode, bNode));
      } else if (resolution.choice === 'incoming') {
        if (iNode) pushMerged(clonePreservingId(iNode, cNode, bNode));
      } else if (resolution.choice === 'both') {
        if (cNode) pushMerged(clonePreservingId(cNode, bNode));
        if (iNode) pushMerged(cloneValue(iNode));
      } else if (resolution.choice === 'custom') {
        const customNodes = resolution.content.content;
        for (let idx = 0; idx < customNodes.length; idx += 1) {
          pushMerged(
            idx === 0 && customNodes.length === 1
              ? clonePreservingId(customNodes[idx], cNode, bNode)
              : cloneValue(customNodes[idx])
          );
        }
      }
      continue;
    }

    const previewStart = mergedTokenOffset;
    if (cNode) pushMerged(cloneValue(cNode));
    else if (iNode) pushMerged(cloneValue(iNode));
    const previewEnd = mergedTokenOffset;

    unresolved.push(
      Object.freeze({
        base: bNode
          ? Object.freeze([makeRegion<V>([bNode], 'base', i)])
          : Object.freeze([]),
        choices: Object.freeze([
          'current',
          'incoming',
          'both',
          'custom',
        ] as const),
        current: cNode
          ? Object.freeze([makeRegion<V>([cNode], 'current', i)])
          : Object.freeze([]),
        id: conflictId,
        incoming: iNode
          ? Object.freeze([makeRegion<V>([iNode], 'incoming', i)])
          : Object.freeze([]),
        previewSpans: Object.freeze([
          Object.freeze({ from: previewStart, root: null, to: previewEnd }),
        ]),
        reason,
      })
    );
  }

  const finalDoc: ComparisonDocument<V> = Object.freeze({
    children: mergedChildren as unknown as V,
    ...(currentDoc.roots ? { roots: currentDoc.roots } : {}),
  });

  if (unresolved.length > 0) {
    const conflicts = unresolved as [
      MergeConflict<V>,
      ...Array<MergeConflict<V>>,
    ];
    return Promise.resolve(
      Object.freeze({
        conflicts: Object.freeze(conflicts),
        kind: 'conflicts' as const,
        preview: finalDoc,
      })
    );
  }

  const beforeSnap: ComparisonSnapshot<V> = Object.freeze({
    document: currentDoc,
    envelopeFingerprint: null,
    schema: schemaId,
  });
  const empty = sameValue(currentDoc.children, finalDoc.children);
  const diff = createPreparedDiffHandle<V>(beforeSnap, finalDoc, empty);
  return Promise.resolve(Object.freeze({ diff, kind: 'ready' as const }));
}

/** Extracts newline-joined plain text from a list of merge regions. */
export function mergeRegionText<
  V extends readonly Descendant[] = readonly Descendant[],
>(regions: ReadonlyArray<MergeRegion<V>>): string {
  const parts: string[] = [];
  for (const region of regions) {
    const text = getPlainText(region.content.content);
    if (text.length > 0) parts.push(text);
  }
  return parts.join('\n');
}

/** Converts a merge conflict into a display-ready conflict hunk with text excerpts. */
export function conflictHunkOf<
  V extends readonly Descendant[] = readonly Descendant[],
>(conflict: MergeConflict<V>): ConflictHunk<V> {
  const ids = new Set<string>();
  for (const group of [conflict.base, conflict.current, conflict.incoming]) {
    for (const region of group) {
      for (const node of region.content.content) {
        const id = nodeIdOf(node);
        if (id) ids.add(id);
      }
      if (region.placement.parentId !== null) {
        ids.add(region.placement.parentId);
      }
    }
  }
  const root =
    conflict.previewSpans[0]?.root ??
    conflict.base[0]?.span.root ??
    conflict.current[0]?.span.root ??
    conflict.incoming[0]?.span.root ??
    null;

  return Object.freeze({
    base: conflict.base,
    baseText: mergeRegionText(conflict.base),
    blockIds: Object.freeze([...ids]),
    choices: conflict.choices,
    current: conflict.current,
    currentText: mergeRegionText(conflict.current),
    id: conflict.id,
    incoming: conflict.incoming,
    incomingText: mergeRegionText(conflict.incoming),
    previewSpans: conflict.previewSpans,
    ...(conflict.properties ? { properties: conflict.properties } : {}),
    reason: conflict.reason,
    root,
  });
}

/** Extracts all conflict hunks from a merge result, or an empty list when clean. */
export function conflictHunksOf<
  V extends readonly Descendant[] = readonly Descendant[],
>(result: MergeResult<V>): ReadonlyArray<ConflictHunk<V>> {
  if (result.kind !== 'conflicts') return Object.freeze([]);
  return Object.freeze(result.conflicts.map(conflictHunkOf));
}

/** Rebases a change-request branch against the latest document via three-way merge. */
export async function rebaseChangeRequestBranch<
  V extends readonly Descendant[] = readonly Descendant[],
>(
  input: Readonly<{
    base: unknown;
    branch: unknown;
    current: unknown;
    resolutions?: ReadonlyArray<ConflictHunkResolution<V>>;
    schema?: DiffSchemaInput;
    signal?: AbortSignal;
    workLimit?: number;
  }>
): Promise<RebaseChangeRequestBranchResult<V>> {
  const merged = await merge<V>({
    base: input.base,
    current: input.current,
    incoming: input.branch,
    resolutions: input.resolutions,
    schema: input.schema,
    signal: input.signal,
    workLimit: input.workLimit,
  });
  if (merged.kind === 'ready') {
    return Object.freeze({
      diff: merged.diff,
      hunks: Object.freeze([] as const),
      status: 'rebased',
    });
  }
  if (merged.kind === 'blocked') {
    return Object.freeze({
      reason: merged.reason,
      status: 'blocked',
    });
  }
  return Object.freeze({
    hunks: conflictHunksOf(merged),
    preview: merged.preview,
    status: 'conflicted',
  });
}
