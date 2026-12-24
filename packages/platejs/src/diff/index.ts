import { DiffMatchPatch, DiffOp } from 'diff-match-patch-ts';

import {
  cloneValue,
  type CompiledSchema,
  type ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  sameValue,
  blockCount,
  valueGet,
  nodesInsert,
  nodesReplaceChildren,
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
  isMove?: boolean;
  targetBeforeIndex?: number;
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
    if (k !== 'type' && k !== 'children' && k !== 'id' && v !== undefined) {
      props[k] = v;
    }
  }
  return Object.freeze(props);
}

interface TextRun {
  readonly marks: Readonly<Record<string, unknown>>;
  readonly text: string;
}

function mergeTextRuns(leaves: readonly TextLeafSpan[]): readonly TextRun[] {
  const runs: TextRun[] = [];
  for (const leaf of leaves) {
    const prev = runs.at(-1);
    if (prev && sameValue(prev.marks, leaf.marks)) {
      runs[runs.length - 1] = {
        marks: prev.marks,
        text: prev.text + leaf.text,
      };
    } else {
      runs.push({ marks: leaf.marks, text: leaf.text });
    }
  }
  return runs;
}

const COMPARISON_NUMBER = /(?:\p{Sc})?\p{N}+(?:[.,]\p{N}+)*%?/gu;
const COMPARISON_WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;
const MAX_TOKEN_CODE = 0xff_ff;
const TEXT_TOKEN = new RegExp(
  String.raw`${COMPARISON_NUMBER.source}|${COMPARISON_WORD.source}|\s+|.`,
  'gsu'
);

const sharedDmp = new DiffMatchPatch();
sharedDmp.Diff_Timeout = 0.2;

function semanticDiff(
  beforeText: string,
  afterText: string
): ReadonlyArray<readonly [DiffOp, string]> {
  const chunks = sharedDmp.diff_main(beforeText, afterText);
  sharedDmp.diff_cleanupSemantic(chunks);
  return chunks;
}

// Each distinct word, whitespace run, or other character becomes one UTF-16
// code unit so word boundaries stay intact and semantic cleanup folds
// one-token gaps between rewritten words.
function wordDiff(
  beforeText: string,
  afterText: string
): ReadonlyArray<readonly [DiffOp, string]> {
  const tokens: string[] = [];
  const codes = new Map<string, string>();
  const encode = (text: string): string | null => {
    let encoded = '';
    for (const [token] of text.matchAll(TEXT_TOKEN)) {
      let code = codes.get(token);
      if (code === undefined) {
        if (tokens.length > MAX_TOKEN_CODE) return null;
        code = String.fromCharCode(tokens.length);
        tokens.push(token);
        codes.set(token, code);
      }
      encoded += code;
    }
    return encoded;
  };
  const beforeCodes = encode(beforeText);
  const afterCodes = encode(afterText);
  if (beforeCodes === null || afterCodes === null) {
    return semanticDiff(beforeText, afterText);
  }
  return semanticDiff(beforeCodes, afterCodes).map(([operation, codesText]) => {
    let text = '';
    for (let at = 0; at < codesText.length; at += 1) {
      text += tokens[codesText.charCodeAt(at)] ?? '';
    }
    return [operation, text] as const;
  });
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
  end: number,
  root: string | null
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
          root,
          to: leaf.contentFrom + localEnd,
        })
      );
    }
  }
  return Object.freeze(spans);
}

function flatPointToTokenSpan(
  leaves: readonly TextLeafSpan[],
  offset: number,
  root: string | null,
  fallbackFrom: number
): ComparisonSpan {
  const totalLen = leaves.at(-1)?.flatEnd ?? 0;
  const bounded = Math.max(0, Math.min(offset, totalLen));
  const leaf =
    leaves.find(
      (candidate) =>
        candidate.flatStart <= bounded && bounded <= candidate.flatEnd
    ) ?? leaves.at(-1);
  const position = leaf
    ? leaf.contentFrom +
      Math.max(0, Math.min(bounded - leaf.flatStart, leaf.text.length))
    : fallbackFrom + 1;
  return Object.freeze({ from: position, root, to: position });
}

function buildModifiedBlockEffects(
  nextId: () => string,
  beforeNode: Descendant,
  beforeSpan: readonly ComparisonSpan[],
  afterNode: Descendant,
  afterSpan: readonly ComparisonSpan[],
  root: string | null,
  includeStructureFallback = true
): readonly ComparisonEffect[] {
  const effects: ComparisonEffect[] = [];

  const beforeProps = isElementNode(beforeNode)
    ? extractElementProps(beforeNode)
    : Object.freeze({});
  const afterProps = isElementNode(afterNode)
    ? extractElementProps(afterNode)
    : Object.freeze({});

  if (
    isElementNode(beforeNode) &&
    isElementNode(afterNode) &&
    beforeNode.type !== afterNode.type
  ) {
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

  const beforeFrom = beforeSpan[0]?.from ?? 0;
  const afterFrom = afterSpan[0]?.from ?? 0;
  const beforeLeaves = collectTextLeaves(beforeNode, beforeFrom);
  const afterLeaves = collectTextLeaves(afterNode, afterFrom);
  const beforeText = beforeLeaves.map((l) => l.text).join('');
  const afterText = afterLeaves.map((l) => l.text).join('');
  const beforeRuns = mergeTextRuns(beforeLeaves);
  const afterRuns = mergeTextRuns(afterLeaves);

  const elementPropsChanged =
    isElementNode(beforeNode) &&
    isElementNode(afterNode) &&
    !sameValue(beforeProps, afterProps);
  const textMarksChanged =
    beforeText === afterText
      ? !sameValue(
          beforeRuns.map((r) => ({ marks: r.marks, text: r.text })),
          afterRuns.map((r) => ({ marks: r.marks, text: r.text }))
        )
      : !sameValue(
          beforeRuns.map((r) => r.marks),
          afterRuns.map((r) => r.marks)
        );

  if (elementPropsChanged || textMarksChanged) {
    effects.push(
      Object.freeze({
        after: afterSpan,
        afterProperties: Object.freeze([
          afterProps,
          ...afterRuns.map((r) => r.marks),
        ]),
        before: beforeSpan,
        beforeProperties: Object.freeze([
          beforeProps,
          ...beforeRuns.map((r) => r.marks),
        ]),
        id: nextId(),
        kind: 'property' as const,
      })
    );
  }

  if (beforeText !== afterText) {
    const chunks = wordDiff(beforeText, afterText);
    const tinyPunctBridge = /^[^\p{L}\p{M}\p{N}\s]{1,2}$/u;
    let beforeOffset = 0;
    let afterOffset = 0;
    let i = 0;

    while (i < chunks.length) {
      const [op, chunkText] = chunks[i];
      if (op === DiffOp.Equal) {
        beforeOffset += chunkText.length;
        afterOffset += chunkText.length;
        i += 1;
        continue;
      }
      const beforeStart = beforeOffset;
      const afterStart = afterOffset;
      while (i < chunks.length) {
        const [innerOp, innerText] = chunks[i];
        if (innerOp === DiffOp.Equal) {
          if (
            i + 1 < chunks.length &&
            chunks[i + 1][0] !== DiffOp.Equal &&
            tinyPunctBridge.test(innerText)
          ) {
            beforeOffset += innerText.length;
            afterOffset += innerText.length;
            i += 1;
            continue;
          }
          break;
        }
        if (innerOp === DiffOp.Delete) beforeOffset += innerText.length;
        else afterOffset += innerText.length;
        i += 1;
      }
      const bSpans =
        beforeStart === beforeOffset
          ? Object.freeze([
              flatPointToTokenSpan(beforeLeaves, beforeStart, root, beforeFrom),
            ])
          : flatRangeToTokenSpans(
              beforeLeaves,
              beforeStart,
              beforeOffset,
              root
            );
      const aSpans =
        afterStart === afterOffset
          ? Object.freeze([
              flatPointToTokenSpan(afterLeaves, afterStart, root, afterFrom),
            ])
          : flatRangeToTokenSpans(afterLeaves, afterStart, afterOffset, root);
      effects.push(
        Object.freeze({
          after: aSpans,
          afterText: afterText.slice(afterStart, afterOffset),
          before: bSpans,
          beforeText: beforeText.slice(beforeStart, beforeOffset),
          id: nextId(),
          kind: 'text' as const,
        })
      );
    }
  }

  if (effects.length === 0 && includeStructureFallback) {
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

type ElementIdCoverage = 'all' | 'none' | 'partial';

function scanElementIds(
  nodes: readonly Descendant[],
  onElement: (id: string | null) => void
): void {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    onElement(nodeIdOf(node));
    scanElementIds(node.children, onElement);
  }
}

function readRootNodes(
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  root: string
): readonly Descendant[] {
  return roots && Object.hasOwn(roots, root) ? (roots[root] ?? []) : [];
}

function documentElementIdCoverage(doc: ComparisonDocument): ElementIdCoverage {
  let withId = 0;
  let withoutId = 0;
  const onElement = (id: string | null): void => {
    if (id !== null) withId += 1;
    else withoutId += 1;
  };
  scanElementIds(doc.children, onElement);
  if (doc.roots) {
    for (const root of Object.keys(doc.roots).sort()) {
      scanElementIds(readRootNodes(doc.roots, root), onElement);
    }
  }
  if (withId === 0) return 'none';
  return withoutId === 0 ? 'all' : 'partial';
}

function stripElementIdsFromNodes(
  nodes: readonly Descendant[]
): readonly Descendant[] {
  return Object.freeze(
    nodes.map((node) => {
      if (!isElementNode(node)) return node;
      const children = stripElementIdsFromNodes(node.children);
      const { id: _id, ...rest } = node as Record<string, unknown>;
      return Object.freeze({ ...rest, children }) as unknown as Descendant;
    })
  );
}

function stripDocumentElementIds<V extends readonly Descendant[]>(
  doc: ComparisonDocument<V>
): ComparisonDocument<V> {
  const { roots } = doc;
  return Object.freeze({
    children: stripElementIdsFromNodes(doc.children) as unknown as V,
    ...(roots
      ? {
          roots: Object.freeze(
            Object.fromEntries(
              Object.keys(roots)
                .sort()
                .map((root) => [
                  root,
                  stripElementIdsFromNodes(readRootNodes(roots, root)),
                ])
            )
          ),
        }
      : {}),
  });
}

function sameNodeIgnoringId(a: Descendant, b: Descendant): boolean {
  if (sameValue(a, b)) return true;
  return sameValue(stripEphemeralIds(a), stripEphemeralIds(b));
}

function normalizeWhitespace(text: string): string {
  return text.trim().replaceAll(/\s+/gu, ' ');
}

function matchesSplitOrJoin(
  whole: Descendant,
  parts: readonly Descendant[]
): boolean {
  if (parts.length < 2) return false;
  const wholeText = getPlainText([whole]);
  if (wholeText.trim().length === 0) return false;
  const partTexts = parts.map((p) => getPlainText([p]));
  if (partTexts.every((t) => t.trim().length === 0)) return false;
  if (partTexts.join('') === wholeText) return true;
  return (
    normalizeWhitespace(partTexts.join(' ')) === normalizeWhitespace(wholeText)
  );
}

function isNonEmptyBlock(node: Descendant): boolean {
  if (getPlainText([node]).trim().length > 0) return true;
  return (
    isElementNode(node) && Object.keys(extractElementProps(node)).length > 0
  );
}

const SIMILARITY_WORD = /[\p{L}\p{M}\p{N}]+/gu;

function normalizedBlockWords(node: Descendant): string[] {
  return (
    getPlainText([node])
      .normalize('NFC')
      .toLowerCase()
      .match(SIMILARITY_WORD) ?? []
  );
}

function blockTextSimilarity(a: Descendant, b: Descendant): number {
  const wordsA = normalizedBlockWords(a);
  const wordsB = normalizedBlockWords(b);
  if (wordsA.length === 0 || wordsB.length === 0) return 0;
  const countsB = new Map<string, number>();
  for (const w of wordsB) {
    countsB.set(w, (countsB.get(w) ?? 0) + 1);
  }
  let shared = 0;
  for (const w of wordsA) {
    const count = countsB.get(w) ?? 0;
    if (count > 0) {
      shared += 1;
      countsB.set(w, count - 1);
    }
  }
  return (2 * shared) / (wordsA.length + wordsB.length);
}

interface IndexedNode {
  readonly index: number;
  readonly node: Descendant;
}

interface BlockRegion {
  readonly added: IndexedNode[];
  readonly anchorAfter: number;
  readonly anchorBefore: number;
  readonly removed: IndexedNode[];
}

function computeBlockRegions(
  before: readonly Descendant[],
  after: readonly Descendant[],
  equal: (a: Descendant, b: Descendant) => boolean
): {
  readonly equalPairs: Array<readonly [number, number]>;
  readonly regions: BlockRegion[];
} {
  const m = before.length;
  const n = after.length;
  const equalPairs: Array<readonly [number, number]> = [];
  const regions: BlockRegion[] = [];

  let prefix = 0;
  while (prefix < m && prefix < n && equal(before[prefix], after[prefix])) {
    equalPairs.push([prefix, prefix]);
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    equal(before[m - 1 - suffix], after[n - 1 - suffix])
  ) {
    suffix += 1;
  }
  const bLen = m - prefix - suffix;
  const aLen = n - prefix - suffix;

  if (bLen === 0 && aLen > 0) {
    regions.push({
      added: Array.from({ length: aLen }, (_, j) => ({
        index: prefix + j,
        node: after[prefix + j],
      })),
      anchorAfter: prefix,
      anchorBefore: prefix,
      removed: [],
    });
  } else if (aLen === 0 && bLen > 0) {
    regions.push({
      added: [],
      anchorAfter: prefix,
      anchorBefore: prefix,
      removed: Array.from({ length: bLen }, (_, i) => ({
        index: prefix + i,
        node: before[prefix + i],
      })),
    });
  } else if (bLen > 0 && aLen > 0) {
    if (bLen * aLen <= 250_000) {
      const dp = new Int32Array((bLen + 1) * (aLen + 1));
      const stride = aLen + 1;
      for (let i = bLen - 1; i >= 0; i -= 1) {
        for (let j = aLen - 1; j >= 0; j -= 1) {
          if (equal(before[prefix + i], after[prefix + j])) {
            dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
          } else {
            const down = dp[(i + 1) * stride + j];
            const right = dp[i * stride + (j + 1)];
            dp[i * stride + j] = down >= right ? down : right;
          }
        }
      }
      let removed: IndexedNode[] = [];
      let added: IndexedNode[] = [];
      let regionBefore = prefix;
      let regionAfter = prefix;
      const flush = (): void => {
        if (removed.length > 0 || added.length > 0) {
          regions.push({
            added,
            anchorAfter: regionAfter,
            anchorBefore: regionBefore,
            removed,
          });
          removed = [];
          added = [];
        }
      };
      let i = 0;
      let j = 0;
      while (i < bLen || j < aLen) {
        if (
          i < bLen &&
          j < aLen &&
          equal(before[prefix + i], after[prefix + j])
        ) {
          flush();
          equalPairs.push([prefix + i, prefix + j]);
          i += 1;
          j += 1;
          regionBefore = prefix + i;
          regionAfter = prefix + j;
        } else if (
          j < aLen &&
          (i === bLen || dp[i * stride + (j + 1)] >= dp[(i + 1) * stride + j])
        ) {
          if (removed.length === 0 && added.length === 0) {
            regionBefore = prefix + i;
            regionAfter = prefix + j;
          }
          added.push({ index: prefix + j, node: after[prefix + j] });
          j += 1;
        } else {
          if (removed.length === 0 && added.length === 0) {
            regionBefore = prefix + i;
            regionAfter = prefix + j;
          }
          removed.push({ index: prefix + i, node: before[prefix + i] });
          i += 1;
        }
      }
      flush();
    } else {
      const max = Math.max(bLen, aLen);
      for (let k = 0; k < max; k += 1) {
        const b = k < bLen ? before[prefix + k] : undefined;
        const a = k < aLen ? after[prefix + k] : undefined;
        if (b !== undefined && a !== undefined && equal(b, a)) {
          equalPairs.push([prefix + k, prefix + k]);
        } else {
          regions.push({
            added: a !== undefined ? [{ index: prefix + k, node: a }] : [],
            anchorAfter: prefix + k,
            anchorBefore: prefix + k,
            removed: b !== undefined ? [{ index: prefix + k, node: b }] : [],
          });
        }
      }
    }
  }

  for (let s = suffix - 1; s >= 0; s -= 1) {
    equalPairs.push([m - 1 - s, n - 1 - s]);
  }
  return { equalPairs, regions };
}

function reconcileNodeChildren(
  beforeChildren: readonly Descendant[],
  afterChildren: readonly Descendant[],
  used: Set<string>,
  claimedMatched: Set<string>,
  mintMissing: boolean,
  draw: () => string
): readonly Descendant[] {
  const beforeElements: Array<{ index: number; node: ElementNode }> = [];
  beforeChildren.forEach((child, index) => {
    if (isElementNode(child)) beforeElements.push({ index, node: child });
  });
  const claimedBeforeChild = new Set<number>();

  return Object.freeze(
    afterChildren.map((child, childIdx) => {
      if (!isElementNode(child)) return child;
      let matchedBefore: ElementNode | undefined;
      for (const candidate of beforeElements) {
        if (claimedBeforeChild.has(candidate.index)) continue;
        if (sameNodeIgnoringId(candidate.node, child)) {
          claimedBeforeChild.add(candidate.index);
          matchedBefore = candidate.node;
          break;
        }
      }
      if (!matchedBefore) {
        const atSame = beforeElements.find(
          (c) =>
            !claimedBeforeChild.has(c.index) &&
            c.index === childIdx &&
            c.node.type === child.type
        );
        if (atSame) {
          claimedBeforeChild.add(atSame.index);
          matchedBefore = atSame.node;
        }
      }
      if (!matchedBefore) {
        const byType = beforeElements.find(
          (c) => !claimedBeforeChild.has(c.index) && c.node.type === child.type
        );
        if (byType) {
          claimedBeforeChild.add(byType.index);
          matchedBefore = byType.node;
        }
      }
      return reconcileElementNode(
        matchedBefore,
        child,
        used,
        claimedMatched,
        mintMissing,
        draw
      );
    })
  );
}

function reconcileElementNode(
  beforeNode: ElementNode | undefined,
  afterNode: ElementNode,
  used: Set<string>,
  claimedMatched: Set<string>,
  mintMissing: boolean,
  draw: () => string
): Descendant {
  const nextChildren = beforeNode
    ? reconcileNodeChildren(
        beforeNode.children,
        afterNode.children,
        used,
        claimedMatched,
        mintMissing,
        draw
      )
    : reconcileUnmatchedChildren(afterNode.children, used, mintMissing, draw);

  if (beforeNode) {
    const beforeId = nodeIdOf(beforeNode);
    if (beforeId === null) {
      const { id: _id, ...rest } = afterNode as Record<string, unknown>;
      return Object.freeze({
        ...rest,
        children: nextChildren,
      }) as unknown as Descendant;
    }
    if (!claimedMatched.has(beforeId)) {
      claimedMatched.add(beforeId);
      used.add(beforeId);
      return Object.freeze({
        ...afterNode,
        children: nextChildren,
        id: beforeId,
      });
    }
  }

  const existing = nodeIdOf(afterNode);
  if (existing !== null && !used.has(existing)) {
    used.add(existing);
    return Object.freeze({
      ...afterNode,
      children: nextChildren,
    });
  }
  if (!mintMissing && existing === null) {
    const { id: _id, ...rest } = afterNode as Record<string, unknown>;
    return Object.freeze({
      ...rest,
      children: nextChildren,
    }) as unknown as Descendant;
  }
  return Object.freeze({
    ...afterNode,
    children: nextChildren,
    id: draw(),
  });
}

function reconcileUnmatchedChildren(
  nodes: readonly Descendant[],
  used: Set<string>,
  mintMissing: boolean,
  draw: () => string
): readonly Descendant[] {
  return Object.freeze(
    nodes.map((node) => {
      if (!isElementNode(node)) return node;
      const children = reconcileUnmatchedChildren(
        node.children,
        used,
        mintMissing,
        draw
      );
      const existing = nodeIdOf(node);
      if (existing !== null && !used.has(existing)) {
        used.add(existing);
        return Object.freeze({
          ...node,
          children,
        });
      }
      if (!mintMissing && existing === null) {
        const { id: _id, ...rest } = node as Record<string, unknown>;
        return Object.freeze({ ...rest, children }) as unknown as Descendant;
      }
      return Object.freeze({
        ...node,
        children,
        id: draw(),
      });
    })
  );
}

function reconcileRootNodes(
  beforeNodes: readonly Descendant[],
  afterNodes: readonly Descendant[],
  matchedPairs: ReadonlyArray<readonly [number, number]>,
  used: Set<string>,
  claimedMatched: Set<string>,
  mintMissing: boolean,
  draw: () => string
): readonly Descendant[] {
  const beforeByAfter = new Map<number, number>();
  for (const [bIdx, aIdx] of matchedPairs) {
    if (!beforeByAfter.has(aIdx)) beforeByAfter.set(aIdx, bIdx);
  }
  return Object.freeze(
    afterNodes.map((node, aIdx) => {
      if (!isElementNode(node)) return node;
      const bIdx = beforeByAfter.get(aIdx);
      const beforeNode = bIdx !== undefined ? beforeNodes[bIdx] : undefined;
      return reconcileElementNode(
        beforeNode && isElementNode(beforeNode) ? beforeNode : undefined,
        node,
        used,
        claimedMatched,
        mintMissing,
        draw
      );
    })
  );
}

interface PendingRootChange {
  readonly afterCount: number;
  readonly afterIndex: number;
  readonly afterSpan: readonly ComparisonSpan[];
  readonly beforeCount: number;
  readonly beforeIndex: number;
  readonly beforeSpan: readonly ComparisonSpan[];
  readonly buildEffects: (
    nextId: () => string,
    nextMoveId: () => string
  ) => readonly ComparisonEffect[];
  readonly isMove?: boolean;
  readonly sortAfter: number;
  readonly sortBefore: number;
  readonly targetBeforeIndex?: number;
}

function analyzeRootDiff(
  root: string | null,
  beforeNodes: readonly Descendant[],
  afterNodes: readonly Descendant[],
  equal: (a: Descendant, b: Descendant) => boolean,
  authoritativeIds: boolean
): {
  readonly matchedPairs: Array<readonly [number, number]>;
  readonly pendingChanges: PendingRootChange[];
} {
  const beforeOffsets = computeBlockTokenOffsets(beforeNodes);
  const afterOffsets = computeBlockTokenOffsets(afterNodes);
  const spanForBefore = (index: number): ComparisonSpan =>
    Object.freeze({
      from: beforeOffsets[index],
      root,
      to: beforeOffsets[index + 1],
    });
  const spanForAfter = (index: number): ComparisonSpan =>
    Object.freeze({
      from: afterOffsets[index],
      root,
      to: afterOffsets[index + 1],
    });

  const { equalPairs, regions } = computeBlockRegions(
    beforeNodes,
    afterNodes,
    equal
  );
  const matchedPairs: Array<readonly [number, number]> = [...equalPairs];
  const pendingChanges: PendingRootChange[] = [];
  const unmatchedRemoved: Array<IndexedNode & { anchorAfter: number }> = [];
  const unmatchedAdded: Array<IndexedNode & { anchorBefore: number }> = [];

  const pushSplitOrJoin = (
    kind: 'join' | 'split',
    bList: readonly IndexedNode[],
    aList: readonly IndexedNode[]
  ): void => {
    const beforeSpan = Object.freeze(
      bList.map((item) => spanForBefore(item.index))
    );
    const afterSpan = Object.freeze(
      aList.map((item) => spanForAfter(item.index))
    );
    matchedPairs.push([bList[0].index, aList[0].index]);
    pendingChanges.push({
      afterCount: aList.length,
      afterIndex: aList[0].index,
      afterSpan,
      beforeCount: bList.length,
      beforeIndex: bList[0].index,
      beforeSpan,
      buildEffects: (nextId) => {
        const effects: ComparisonEffect[] = [
          Object.freeze({
            after: afterSpan,
            before: beforeSpan,
            id: nextId(),
            kind,
            parts: kind === 'split' ? aList.length : bList.length,
          }),
        ];
        const beforeElProps = bList.map((item) =>
          isElementNode(item.node)
            ? extractElementProps(item.node)
            : Object.freeze({})
        );
        const afterElProps = aList.map((item) =>
          isElementNode(item.node)
            ? extractElementProps(item.node)
            : Object.freeze({})
        );
        const beforeRuns = bList.flatMap((item) =>
          mergeTextRuns(collectTextLeaves(item.node, beforeOffsets[item.index]))
        );
        const afterRuns = aList.flatMap((item) =>
          mergeTextRuns(collectTextLeaves(item.node, afterOffsets[item.index]))
        );
        const baseElProps =
          kind === 'split' ? beforeElProps[0] : afterElProps[0];
        const elPropsChanged =
          kind === 'split'
            ? afterElProps.some((p) => !sameValue(p, baseElProps))
            : beforeElProps.some((p) => !sameValue(p, baseElProps));
        const hasNonEmptyMarks =
          beforeRuns.some((r) => Object.keys(r.marks).length > 0) ||
          afterRuns.some((r) => Object.keys(r.marks).length > 0);
        const marksChanged =
          hasNonEmptyMarks &&
          !sameValue(
            beforeRuns.map((r) => r.marks),
            afterRuns.map((r) => r.marks)
          );
        if (elPropsChanged || marksChanged) {
          effects.push(
            Object.freeze({
              after: afterSpan,
              afterProperties: Object.freeze([
                ...afterElProps,
                ...afterRuns.map((r) => r.marks),
              ]),
              before: beforeSpan,
              beforeProperties: Object.freeze([
                ...beforeElProps,
                ...beforeRuns.map((r) => r.marks),
              ]),
              id: nextId(),
              kind: 'property' as const,
            })
          );
        }
        return Object.freeze(effects);
      },
      sortAfter: aList[0].index,
      sortBefore: bList[0].index,
    });
  };

  const pushModified = (bItem: IndexedNode, aItem: IndexedNode): void => {
    const beforeSpan = Object.freeze([spanForBefore(bItem.index)]);
    const afterSpan = Object.freeze([spanForAfter(aItem.index)]);
    matchedPairs.push([bItem.index, aItem.index]);
    pendingChanges.push({
      afterCount: 1,
      afterIndex: aItem.index,
      afterSpan,
      beforeCount: 1,
      beforeIndex: bItem.index,
      beforeSpan,
      buildEffects: (nextId) =>
        buildModifiedBlockEffects(
          nextId,
          bItem.node,
          beforeSpan,
          aItem.node,
          afterSpan,
          root
        ),
      sortAfter: aItem.index,
      sortBefore: bItem.index,
    });
  };

  for (const region of regions) {
    const { added, anchorAfter, anchorBefore, removed } = region;
    if (
      removed.length === 1 &&
      added.length >= 2 &&
      matchesSplitOrJoin(
        removed[0].node,
        added.map((a) => a.node)
      )
    ) {
      pushSplitOrJoin('split', removed, added);
      continue;
    }
    if (
      removed.length >= 2 &&
      added.length === 1 &&
      matchesSplitOrJoin(
        added[0].node,
        removed.map((r) => r.node)
      )
    ) {
      pushSplitOrJoin('join', removed, added);
      continue;
    }
    if (removed.length === 1 && added.length === 1) {
      pushModified(removed[0], added[0]);
      continue;
    }
    if (removed.length > 0 && added.length > 0) {
      const usedR = new Set<number>();
      const usedA = new Set<number>();
      const regionCandidates: Array<{
        aPos: number;
        rPos: number;
        score: number;
      }> = [];
      for (let rPos = 0; rPos < removed.length; rPos += 1) {
        const rId = nodeIdOf(removed[rPos].node);
        for (let aPos = 0; aPos < added.length; aPos += 1) {
          const aId = nodeIdOf(added[aPos].node);
          if (rId !== null && rId === aId) {
            regionCandidates.push({ aPos, rPos, score: 2 });
            continue;
          }
          const sim = blockTextSimilarity(removed[rPos].node, added[aPos].node);
          if (sim >= 0.3) {
            regionCandidates.push({ aPos, rPos, score: sim });
          }
        }
      }
      regionCandidates.sort(
        (x, y) => y.score - x.score || x.rPos - y.rPos || x.aPos - y.aPos
      );
      const pairedInRegion: Array<{
        readonly aIndex: number;
        readonly rIndex: number;
      }> = [];
      for (const c of regionCandidates) {
        if (usedR.has(c.rPos) || usedA.has(c.aPos)) continue;
        usedR.add(c.rPos);
        usedA.add(c.aPos);
        pairedInRegion.push({
          aIndex: added[c.aPos].index,
          rIndex: removed[c.rPos].index,
        });
        pushModified(removed[c.rPos], added[c.aPos]);
      }
      const remLeft = removed.filter((_, idx) => !usedR.has(idx));
      const addLeft = added.filter((_, idx) => !usedA.has(idx));
      const pairs = Math.min(remLeft.length, addLeft.length);
      for (let p = 0; p < pairs; p += 1) {
        pairedInRegion.push({
          aIndex: addLeft[p].index,
          rIndex: remLeft[p].index,
        });
        pushModified(remLeft[p], addLeft[p]);
      }
      for (let p = pairs; p < remLeft.length; p += 1) {
        unmatchedRemoved.push({ ...remLeft[p], anchorAfter });
      }
      for (let p = pairs; p < addLeft.length; p += 1) {
        const addItem = addLeft[p];
        let itemAnchorBefore = anchorBefore;
        let bestAfter = -1;
        for (const pair of pairedInRegion) {
          if (pair.aIndex < addItem.index && pair.aIndex > bestAfter) {
            bestAfter = pair.aIndex;
            itemAnchorBefore = pair.rIndex + 1;
          }
        }
        unmatchedAdded.push({ ...addItem, anchorBefore: itemAnchorBefore });
      }
      continue;
    }
    for (const item of removed) {
      unmatchedRemoved.push({ ...item, anchorAfter });
    }
    for (const item of added) {
      unmatchedAdded.push({ ...item, anchorBefore });
    }
  }

  // Pair unmatched removed + added blocks as moves (by id, exact content, or similarity).
  const movedR = new Set<number>();
  const movedA = new Set<number>();
  if (unmatchedRemoved.length > 0 && unmatchedAdded.length > 0) {
    const moveCandidates: Array<{
      aPos: number;
      priority: number;
      rPos: number;
      score: number;
    }> = [];
    for (let rPos = 0; rPos < unmatchedRemoved.length; rPos += 1) {
      const rNode = unmatchedRemoved[rPos].node;
      const rId = nodeIdOf(rNode);
      const rNonEmpty = isNonEmptyBlock(rNode);
      for (let aPos = 0; aPos < unmatchedAdded.length; aPos += 1) {
        const aNode = unmatchedAdded[aPos].node;
        const aId = nodeIdOf(aNode);
        const sameType =
          isElementNode(rNode) && isElementNode(aNode)
            ? rNode.type === aNode.type
            : !isElementNode(rNode) && !isElementNode(aNode);
        if (rId !== null && rId === aId && (authoritativeIds || sameType)) {
          moveCandidates.push({ aPos, priority: 3, rPos, score: 1 });
          continue;
        }
        if (rNonEmpty && sameNodeIgnoringId(rNode, aNode)) {
          moveCandidates.push({ aPos, priority: 2, rPos, score: 1 });
          continue;
        }
        if (rNonEmpty && isNonEmptyBlock(aNode)) {
          const sim = blockTextSimilarity(rNode, aNode);
          if ((sameType && sim >= 0.58) || sim >= 0.8) {
            moveCandidates.push({ aPos, priority: 1, rPos, score: sim });
          }
        }
      }
    }
    moveCandidates.sort(
      (x, y) =>
        y.priority - x.priority ||
        y.score - x.score ||
        unmatchedRemoved[x.rPos].index - unmatchedRemoved[y.rPos].index ||
        unmatchedAdded[x.aPos].index - unmatchedAdded[y.aPos].index
    );
    for (const c of moveCandidates) {
      if (movedR.has(c.rPos) || movedA.has(c.aPos)) continue;
      movedR.add(c.rPos);
      movedA.add(c.aPos);
      const rItem = unmatchedRemoved[c.rPos];
      const aItem = unmatchedAdded[c.aPos];
      const beforeSpan = Object.freeze([spanForBefore(rItem.index)]);
      const afterSpan = Object.freeze([spanForAfter(aItem.index)]);
      const nodeId = nodeIdOf(rItem.node) ?? undefined;
      matchedPairs.push([rItem.index, aItem.index]);
      pendingChanges.push({
        afterCount: 1,
        afterIndex: aItem.index,
        afterSpan,
        beforeCount: 1,
        beforeIndex: rItem.index,
        beforeSpan,
        buildEffects: (nextId, nextMoveId) => {
          const moveEffect: ComparisonEffect = Object.freeze({
            after: afterSpan,
            before: beforeSpan,
            id: nextId(),
            kind: 'move' as const,
            moveId: nextMoveId(),
            ...(nodeId !== undefined ? { nodeId } : {}),
            sourcePath: Object.freeze([rItem.index]),
            sourceRoot: root,
            targetPath: Object.freeze([aItem.index]),
            targetRoot: root,
            unit: 'block' as const,
          });
          if (sameNodeIgnoringId(rItem.node, aItem.node)) {
            return Object.freeze([moveEffect]);
          }
          const inner = buildModifiedBlockEffects(
            nextId,
            rItem.node,
            beforeSpan,
            aItem.node,
            afterSpan,
            root,
            false
          );
          return Object.freeze([moveEffect, ...inner]);
        },
        isMove: true,
        sortAfter: aItem.index,
        sortBefore: rItem.index,
        targetBeforeIndex: aItem.anchorBefore,
      });
    }
  }

  for (let rPos = 0; rPos < unmatchedRemoved.length; rPos += 1) {
    if (movedR.has(rPos)) continue;
    const item = unmatchedRemoved[rPos];
    const beforeSpan = Object.freeze([spanForBefore(item.index)]);
    const afterSpan = Object.freeze([] as ComparisonSpan[]);
    pendingChanges.push({
      afterCount: 0,
      afterIndex: item.anchorAfter,
      afterSpan,
      beforeCount: 1,
      beforeIndex: item.index,
      beforeSpan,
      buildEffects: (nextId) =>
        Object.freeze([
          Object.freeze({
            after: afterSpan,
            before: beforeSpan,
            beforeText: getPlainText([item.node]),
            id: nextId(),
            kind: 'delete' as const,
          }),
        ]),
      sortAfter: item.anchorAfter,
      sortBefore: item.index,
    });
  }

  for (let aPos = 0; aPos < unmatchedAdded.length; aPos += 1) {
    if (movedA.has(aPos)) continue;
    const item = unmatchedAdded[aPos];
    const beforeSpan = Object.freeze([] as ComparisonSpan[]);
    const afterSpan = Object.freeze([spanForAfter(item.index)]);
    pendingChanges.push({
      afterCount: 1,
      afterIndex: item.index,
      afterSpan,
      beforeCount: 0,
      beforeIndex: item.anchorBefore,
      beforeSpan,
      buildEffects: (nextId) =>
        Object.freeze([
          Object.freeze({
            after: afterSpan,
            afterText: getPlainText([item.node]),
            before: beforeSpan,
            id: nextId(),
            kind: 'insert' as const,
          }),
        ]),
      sortAfter: item.index,
      sortBefore: item.anchorBefore,
    });
  }

  pendingChanges.sort(
    (a, b) => a.sortBefore - b.sortBefore || a.sortAfter - b.sortAfter
  );

  return { matchedPairs, pendingChanges };
}

/** Computes a structured comparison between before and after document inputs. */
export function compare<
  V extends readonly Descendant[] = readonly Descendant[],
>(input: CompareInput<V>): Promise<Comparison<V>> {
  if (input.signal?.aborted) {
    return Promise.reject(createAbortError('Comparison aborted'));
  }
  const beforeDoc = toComparisonDocument<V>(input.before);
  const rawAfterDoc = toComparisonDocument<V>(input.after);

  const assertDocument =
    input.schema &&
    typeof input.schema === 'object' &&
    'assertDocument' in input.schema &&
    typeof input.schema.assertDocument === 'function'
      ? (
          input.schema as {
            assertDocument: (
              doc: unknown,
              options?: Readonly<Record<string, unknown>>
            ) => unknown;
          }
        ).assertDocument
      : null;
  if (assertDocument) {
    try {
      const assertOptions = {
        unknownElements: 'reject' as const,
        unknownRecords: input.unknownRecords ?? 'preserve',
      };
      assertDocument(beforeDoc, assertOptions);
      assertDocument(rawAfterDoc, assertOptions);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  const beforeIdCoverage = documentElementIdCoverage(beforeDoc);
  const afterIdCoverage = documentElementIdCoverage(rawAfterDoc);
  const authoritativeIds =
    input.identity === 'authoritative' &&
    beforeIdCoverage === 'all' &&
    afterIdCoverage === 'all';
  const reconcilesIds = !authoritativeIds && beforeIdCoverage !== 'none';
  const equalNodes = authoritativeIds ? sameValue : sameNodeIgnoringId;

  const beforeRoots = beforeDoc.roots ?? {};
  const rawAfterRoots = rawAfterDoc.roots ?? {};
  const createRoots = new Set<string>(
    Object.keys(rawAfterRoots)
      .filter((k) => !Object.hasOwn(beforeRoots, k))
      .sort()
  );
  const deleteRoots = new Set<string>(
    Object.keys(beforeRoots)
      .filter((k) => !Object.hasOwn(rawAfterRoots, k))
      .sort()
  );
  const sharedRoots = Object.keys(beforeRoots)
    .filter((k) => Object.hasOwn(rawAfterRoots, k))
    .sort();

  const mainAnalysis = analyzeRootDiff(
    null,
    beforeDoc.children,
    rawAfterDoc.children,
    equalNodes,
    authoritativeIds
  );
  const sharedRootAnalyses = sharedRoots.map((root) => ({
    analysis: analyzeRootDiff(
      root,
      readRootNodes(beforeRoots, root),
      readRootNodes(rawAfterRoots, root),
      equalNodes,
      authoritativeIds
    ),
    root,
  }));

  let afterDoc: ComparisonDocument<V>;
  if (reconcilesIds) {
    const used = new Set<string>();
    scanElementIds(beforeDoc.children, (id) => {
      if (id !== null) used.add(id);
    });
    for (const root of Object.keys(beforeRoots).sort()) {
      scanElementIds(readRootNodes(beforeRoots, root), (id) => {
        if (id !== null) used.add(id);
      });
    }
    const claimedMatched = new Set<string>();
    const mintMissing = beforeIdCoverage === 'all';
    let fillSeq = 0;
    const draw = (): string => {
      while (used.has(`fill.${fillSeq}`)) fillSeq += 1;
      const id = `fill.${fillSeq}`;
      used.add(id);
      fillSeq += 1;
      return id;
    };
    const reconciledChildren = reconcileRootNodes(
      beforeDoc.children,
      rawAfterDoc.children,
      mainAnalysis.matchedPairs,
      used,
      claimedMatched,
      mintMissing,
      draw
    ) as unknown as V;
    const afterRootKeys = Object.keys(rawAfterRoots).sort();
    const sharedPairMap = new Map(
      sharedRootAnalyses.map(({ analysis, root }) => [
        root,
        analysis.matchedPairs,
      ])
    );
    const reconciledRoots =
      afterRootKeys.length > 0
        ? Object.freeze(
            Object.fromEntries(
              afterRootKeys.map((root) => {
                const pairs = sharedPairMap.get(root);
                return [
                  root,
                  pairs
                    ? reconcileRootNodes(
                        readRootNodes(beforeRoots, root),
                        readRootNodes(rawAfterRoots, root),
                        pairs,
                        used,
                        claimedMatched,
                        mintMissing,
                        draw
                      )
                    : reconcileUnmatchedChildren(
                        readRootNodes(rawAfterRoots, root),
                        used,
                        mintMissing,
                        draw
                      ),
                ];
              })
            )
          )
        : undefined;
    afterDoc = Object.freeze({
      children: reconciledChildren,
      ...(reconciledRoots ? { roots: reconciledRoots } : {}),
    });
  } else if (!authoritativeIds && afterIdCoverage !== 'none') {
    afterDoc = stripDocumentElementIds(rawAfterDoc);
  } else {
    afterDoc = rawAfterDoc;
  }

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

  const cmpId = `cmp:${hashKey(JSON.stringify([beforeDoc, afterDoc]))}`;
  const changes: ComparedChange[] = [];
  let moveSeq = 0;
  const nextMoveId = (): string => {
    const id = `${cmpId}:move:${moveSeq}`;
    moveSeq += 1;
    return id;
  };

  const materializePending = (items: readonly PendingRootChange[]): void => {
    for (const item of items) {
      const idx = changes.length;
      let effectSeq = 0;
      const nextEffectId = (): string => {
        const id =
          effectSeq === 0
            ? `${cmpId}:effect:${idx}`
            : `${cmpId}:effect:${idx}:${effectSeq}`;
        effectSeq += 1;
        return id;
      };
      const effects = item.buildEffects(nextEffectId, nextMoveId);
      const change = Object.freeze({
        after: item.afterSpan,
        before: item.beforeSpan,
        correspondence: Object.freeze([
          Object.freeze({
            after: item.afterSpan,
            before: item.beforeSpan,
            kind: 'primary' as const,
          }),
        ]),
        effects,
        id: `${cmpId}:change:${idx}`,
        requiredChangeIds: Object.freeze([]),
      });
      changeBlockMeta.set(change, {
        afterCount: item.afterCount,
        afterIndex: item.afterIndex,
        beforeCount: item.beforeCount,
        beforeIndex: item.beforeIndex,
        ...(item.isMove
          ? { isMove: true, targetBeforeIndex: item.targetBeforeIndex }
          : {}),
      });
      changes.push(change);
    }
  };

  materializePending(mainAnalysis.pendingChanges);
  for (const { analysis } of sharedRootAnalyses) {
    materializePending(analysis.pendingChanges);
  }

  const afterRoots = afterDoc.roots ?? {};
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

function spansToBlockRange(
  offsets: readonly number[],
  spans: readonly ComparisonSpan[]
): readonly [number, number] | null {
  if (spans.length === 0) return null;
  const first = tokenSpanToBlockRange(offsets, spans[0]);
  if (!first) return null;
  if (spans.length === 1) return first;
  const last = tokenSpanToBlockRange(offsets, spans.at(-1));
  return last ? [first[0], last[1]] : first;
}

function applySelectedRootChanges(
  beforeNodes: readonly Descendant[],
  afterNodes: readonly Descendant[],
  selectedChanges: readonly ComparedChange[]
): Descendant[] {
  if (selectedChanges.length === 0) {
    return beforeNodes.map((node) => cloneValue(node));
  }
  const beforeOffsets = computeBlockTokenOffsets(beforeNodes);
  const afterOffsets = computeBlockTokenOffsets(afterNodes);
  const resolveMeta = (change: ComparedChange): ChangeBlockMeta => {
    const known = changeBlockMeta.get(change);
    if (known) return known;
    const isMove = change.effects.some((effect) => effect.kind === 'move');
    const bRange = spansToBlockRange(beforeOffsets, change.before);
    const aRange = spansToBlockRange(afterOffsets, change.after);
    const beforeCount = bRange ? bRange[1] - bRange[0] : 0;
    const beforeIndex = bRange
      ? bRange[0]
      : Math.min(aRange ? aRange[0] : beforeNodes.length, beforeNodes.length);
    const afterCount = aRange ? aRange[1] - aRange[0] : 0;
    const afterIndex = aRange ? aRange[0] : afterNodes.length;
    const targetBeforeIndex = isMove
      ? Math.min(
          afterIndex > beforeIndex ? afterIndex + beforeCount : afterIndex,
          beforeNodes.length
        )
      : undefined;
    return {
      afterCount,
      afterIndex,
      beforeCount,
      beforeIndex,
      ...(isMove ? { isMove: true, targetBeforeIndex } : {}),
    };
  };

  const slots: Descendant[][] = beforeNodes.map((node) => [cloneValue(node)]);
  const gaps: Array<
    Array<{ readonly afterIndex: number; readonly nodes: Descendant[] }>
  > = Array.from({ length: beforeNodes.length + 1 }, () => []);

  for (const change of selectedChanges) {
    const meta = resolveMeta(change);
    const inserted =
      meta.afterCount > 0
        ? afterNodes
            .slice(meta.afterIndex, meta.afterIndex + meta.afterCount)
            .map((node) => cloneValue(node))
        : [];

    if (meta.isMove) {
      const srcStart = Math.max(0, Math.min(meta.beforeIndex, slots.length));
      const srcEnd = Math.min(srcStart + meta.beforeCount, slots.length);
      for (let i = srcStart; i < srcEnd; i += 1) {
        slots[i] = [];
      }
      const gapIdx = Math.max(
        0,
        Math.min(meta.targetBeforeIndex ?? meta.afterIndex, beforeNodes.length)
      );
      if (inserted.length > 0) {
        gaps[gapIdx].push({ afterIndex: meta.afterIndex, nodes: inserted });
      }
      continue;
    }

    if (meta.beforeCount === 0) {
      const gapIdx = Math.max(
        0,
        Math.min(meta.beforeIndex, beforeNodes.length)
      );
      if (inserted.length > 0) {
        gaps[gapIdx].push({ afterIndex: meta.afterIndex, nodes: inserted });
      }
      continue;
    }

    const start = Math.max(0, Math.min(meta.beforeIndex, slots.length));
    const end = Math.min(start + meta.beforeCount, slots.length);
    if (start < slots.length) {
      slots[start] = inserted;
      for (let i = start + 1; i < end; i += 1) {
        slots[i] = [];
      }
    } else if (inserted.length > 0) {
      gaps[beforeNodes.length].push({
        afterIndex: meta.afterIndex,
        nodes: inserted,
      });
    }
  }

  const result: Descendant[] = [];
  for (let i = 0; i <= beforeNodes.length; i += 1) {
    const gapItems = gaps[i];
    if (gapItems.length > 1) {
      gapItems.sort((a, b) => a.afterIndex - b.afterIndex);
    }
    for (const item of gapItems) {
      result.push(...item.nodes);
    }
    if (i < beforeNodes.length) {
      result.push(...slots[i]);
    }
  }
  return result;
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
    const beforeRoots = comparison.before.document.roots ?? {};
    const afterRoots = comparison.after.document.roots ?? {};
    const nextRoots: Record<string, readonly Descendant[]> = Object.create(
      null
    ) as Record<string, readonly Descendant[]>;
    for (const [k, v] of Object.entries(beforeRoots)) {
      if (!isSafeObjectKey(k)) continue;
      nextRoots[k] = v.map((n) => cloneValue(n));
    }

    const selectedMainChanges: ComparedChange[] = [];
    const selectedNamedRootChanges = new Map<string, ComparedChange[]>();
    for (const change of comparison.changes) {
      if (!selectedSet.has(change.id)) continue;
      const rootName = change.before[0]?.root ?? change.after[0]?.root ?? null;
      if (rootName === null) {
        selectedMainChanges.push(change);
        continue;
      }
      if (!isSafeObjectKey(rootName)) continue;
      let bucket = selectedNamedRootChanges.get(rootName);
      if (!bucket) {
        bucket = [];
        selectedNamedRootChanges.set(rootName, bucket);
      }
      bucket.push(change);
    }

    const nextChildren = applySelectedRootChanges(
      beforeChildren,
      afterChildren,
      selectedMainChanges
    );

    for (const [rootName, rootChanges] of selectedNamedRootChanges) {
      if (
        rootChanges.some((c) =>
          c.effects.some((effect) => effect.kind === 'root-delete')
        ) ||
        (!Object.hasOwn(afterRoots, rootName) &&
          rootChanges.some((c) => c.before.length > 0 && c.after.length === 0))
      ) {
        delete nextRoots[rootName];
        continue;
      }
      if (
        rootChanges.some((c) =>
          c.effects.some((effect) => effect.kind === 'root-create')
        )
      ) {
        if (Object.hasOwn(afterRoots, rootName)) {
          nextRoots[rootName] = afterRoots[rootName].map((n) => cloneValue(n));
        }
        continue;
      }
      nextRoots[rootName] = applySelectedRootChanges(
        readRootNodes(beforeRoots, rootName),
        readRootNodes(afterRoots, rootName),
        rootChanges
      );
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
  if (editor.state.readOnly) {
    return Promise.resolve(
      Object.freeze({ kind: 'blocked', reason: 'write-policy' })
    );
  }
  const liveValue = valueGet(editor);
  if (
    !sameValue(liveValue.children, payload.before.document.children) ||
    !sameValue(liveValue.roots ?? {}, payload.before.document.roots ?? {})
  ) {
    return Promise.resolve(
      Object.freeze({ kind: 'stale', reason: 'document' })
    );
  }
  const nextChildren = payload.after.children.map((n) => cloneValue(n));
  const curLen = blockCount(editor);
  const prevRoots = liveValue.roots ?? {};
  const nextRoots = payload.after.roots ?? {};
  const commit = editor.tx((tx) => {
    if (curLen > 0) {
      nodesReplaceChildren(tx, [], { at: [], count: curLen, index: 0 });
    }
    if (nextChildren.length > 0) nodesInsert(tx, nextChildren, { at: [0] });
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

    let propertyConflictList: MergeConflictProperty[] | undefined;
    if (
      bNode &&
      cNode &&
      iNode &&
      isElementNode(bNode) &&
      isElementNode(cNode) &&
      isElementNode(iNode) &&
      bNode.type === cNode.type &&
      bNode.type === iNode.type &&
      sameValue(bNode.children, cNode.children) &&
      sameValue(bNode.children, iNode.children)
    ) {
      const propKeys = new Set<string>();
      for (const node of [bNode, cNode, iNode]) {
        for (const k of Object.keys(node)) {
          if (k === 'children' || k === 'id' || k === 'type') continue;
          propKeys.add(k);
        }
      }
      const conflicts: MergeConflictProperty[] = [];
      const mergedProps: Record<string, unknown> = {
        ...clonePreservingId(cNode, bNode),
      };
      for (const key of [...propKeys].sort()) {
        const bVal = (bNode as Record<string, unknown>)[key];
        const cVal = (cNode as Record<string, unknown>)[key];
        const iVal = (iNode as Record<string, unknown>)[key];
        const cChanged = !sameValue(bVal, cVal);
        const iChanged = !sameValue(bVal, iVal);
        if (cChanged && iChanged && !sameValue(cVal, iVal)) {
          conflicts.push(
            Object.freeze({
              base: bVal,
              current: cVal,
              incoming: iVal,
              key,
            })
          );
        } else if (iChanged && !cChanged) {
          if (iVal === undefined) {
            delete mergedProps[key];
          } else {
            mergedProps[key] = cloneValue(iVal);
          }
        }
      }
      if (conflicts.length === 0) {
        pushMerged(mergedProps as unknown as Descendant);
        continue;
      }
      propertyConflictList = conflicts;
    }

    const reason: MergeConflictReason =
      !cNode || !iNode
        ? 'delete-edit'
        : propertyConflictList
          ? 'property'
          : 'text-overlap';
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
        ...(propertyConflictList
          ? { properties: Object.freeze(propertyConflictList) }
          : {}),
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
