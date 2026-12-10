import type { JsonEditorValue } from '../../core/change/tokens';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { getInternalEditorLens } from '../../core/lens';
import type { LensProjectionSnapshot } from '../../core/lens-runtime';
import { MAIN_ROOT_KEY } from '../../core/public-root';
import { defineUpdateAnnotation } from '../../core/transaction-values';
import type {
  Editor,
  EditorDocumentValue,
  NamedRootKey,
  PluginInput,
  RootKey,
} from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import type { EditorJsonValue } from '../../interfaces/json';
import type { EditorLens, EditorLensErrorCode } from '../../interfaces/lens';
import { type Descendant, NodeApi } from '../../interfaces/node';
import type { Path } from '../../interfaces/path';
import { type Point, PointApi } from '../../interfaces/point';
import { type Range, RangeApi } from '../../interfaces/range';
import type {
  MultiRangeSelection,
  TextSelection,
} from '../../interfaces/selection';
import { TextApi } from '../../interfaces/text';
import { readNamedRootChildren } from '../../internal/root-location';
import type { SumTreeSummaryMonoid } from '../../layout/sum-tree';
import { WorkspaceError } from '../errors';
import type { WorkspaceUndoManager } from '../history/undo-types';
import type { DocHandle, DocHandleStatus, DocId, DocUrl } from '../types';
import { isDocUrl, parseDocId, parseDocUrl } from '../url';

/** Default commit origin stamped on `WorkspaceBranch` merges initiated by a `MultiBuffer`. */
export const WORKSPACE_MULTIBUFFER_ORIGIN = 'workspace-multibuffer';

export const DEFAULT_MAX_AUTO_OPEN = 64;

/** Durable range selector for one excerpt inside a `MultiBuffer`. */
export type ExcerptRange =
  | Readonly<{ kind: 'full' }>
  | Readonly<{
      contextAfter?: number;
      contextBefore?: number;
      endBlockId?: string;
      kind: 'blocks';
      startBlockId: string;
    }>;

/** Lifecycle status of an excerpt inside a `MultiBuffer`. */
export type ExcerptStatus = DocHandleStatus | 'empty' | 'missing-range';

/** Specification for inserting or replacing one excerpt in a `MultiBuffer`. */
export type ExcerptInput = Readonly<{
  authored?: Readonly<{
    authorId: string;
    intent: 'propose';
  }>;
  doc: DocId | DocUrl;
  id?: string;
  lens?: EditorLens;
  meta?: Readonly<Record<string, EditorJsonValue>>;
  range?: ExcerptRange;
  readOnly?: boolean;
  root?: NamedRootKey;
}>;

/** Resolved excerpt descriptor in composite document order. */
export type MultiBufferExcerpt = Readonly<{
  blockCount: number;
  docId: DocId;
  endBlockIndex: number;
  excerptIndex: number;
  id: string;
  meta: Readonly<Record<string, EditorJsonValue>>;
  range: ExcerptRange;
  readOnly: boolean;
  root: RootKey;
  startBlockIndex: number;
  status: ExcerptStatus;
  writable: boolean;
}>;

/** Resolved block location mapping composite index to canonical source coordinates. */
export type MultiBufferLocation = Readonly<{
  compositeBlockId: string;
  compositeBlockIndex: number;
  docId: DocId;
  excerpt: MultiBufferExcerpt;
  localBlockIndex: number;
  root: RootKey;
  sourceBlockId: string | null;
  sourcePath: Path;
}>;

/** Resolved point location mapping a composite `Point` to its canonical source `Point`. */
export type MultiBufferPointLocation = MultiBufferLocation &
  Readonly<{
    sourcePoint: Point;
  }>;

/** Machine-readable reason a `MultiBuffer` edit was declined without mutating source docs. */
export type MultiBufferRefusalReason =
  | 'branch-blocked'
  | 'branch-conflict'
  | 'cross-excerpt-boundary'
  | 'disposed'
  | 'empty-buffer'
  | 'excerpt-unavailable'
  | 'invalid-range'
  | 'lens-denied'
  | 'overlapping-edit'
  | 'read-only';

/** Structured refusal payload emitted when a `MultiBuffer` declines an edit. */
export type MultiBufferEditRefusal = Readonly<{
  docId?: DocId;
  excerptId?: string;
  lensCode?: EditorLensErrorCode;
  message: string;
  reason: MultiBufferRefusalReason;
  status: 'refused';
}>;

/**
 * Outcome returned by programmatic `MultiBuffer` edits.
 * `status: 'committed'` reports atomic local `WorkspaceBranch` publication;
 * remote sync admission settles asynchronously through `Workspace` transport.
 */
export type MultiBufferEditResult =
  | Readonly<{
      docIds: readonly DocId[];
      excerptIds: readonly string[];
      status: 'committed';
      txid: string;
    }>
  | Readonly<{ status: 'unchanged' }>
  | MultiBufferEditRefusal;

/** Single composite-range text replacement inside `MultiBuffer.replaceRanges`. */
export type MultiBufferRangeEdit = Readonly<{
  range: Range;
  text: string;
}>;

/** Attribution and transaction options for `MultiBuffer` commits. */
export type MultiBufferEditOptions = Readonly<{
  author?: string;
  origin?: string;
  txid?: string;
}>;

/** Immutable O(1) snapshot returned by `MultiBuffer.snapshot()` for `useSyncExternalStore`. */
export type MultiBufferSnapshot = Readonly<{
  blockCount: number;
  excerptCount: number;
  readyCount: number;
  revision: number;
  selection: MultiRangeSelection | TextSelection | null;
  writableCount: number;
}>;

/** Context supplied to `CreateMultiBufferOptions.createEditor`. */
export type MultiBufferCreateEditorContext = Readonly<{
  /** Mandatory `MultiBuffer` admission plugin; spread into `createEditor({ plugins: [...plugins, ...] })`. */
  plugins: readonly PluginInput[];
}>;

/** Options passed to `createMultiBuffer`. */
export type CreateMultiBufferOptions<
  TSourceEditor extends EditorRuntimeCarrier = Editor,
  TCompositeEditor extends Editor = Editor,
> = Readonly<{
  author?: string;
  autoOpen?: boolean;
  createEditor?: (context: MultiBufferCreateEditorContext) => TCompositeEditor;
  excerpts?: readonly ExcerptInput[];
  maxAutoOpen?: number;
  onEditRefused?: (refusal: MultiBufferEditRefusal) => void;
  origin?: string;
  readOnly?: boolean;
  undoManager?: WorkspaceUndoManager;
  readonly '~source'?: (editor: TSourceEditor) => void;
}>;

/** Patch accepted by `MultiBuffer.updateExcerpt()`. */
export type MultiBufferExcerptPatch = Readonly<{
  authored?: ExcerptInput['authored'] | null;
  lens?: EditorLens | null;
  meta?: Readonly<Record<string, EditorJsonValue>>;
  range?: ExcerptRange;
  readOnly?: boolean;
}>;

/** Composite multi-document editor controller backed by a persistent `SumTree` and `#6` `WorkspaceBranch`. */
export type MultiBuffer<TCompositeEditor extends Editor = Editor> = Readonly<{
  destroy: () => void;
  readonly editor: TCompositeEditor;
  excerpt: (id: string) => MultiBufferExcerpt | null;
  excerpts: () => readonly MultiBufferExcerpt[];
  expandExcerpt: (
    id: string,
    delta: Readonly<{ after?: number; before?: number }>
  ) => MultiBufferExcerpt | null;
  insertExcerpts: (
    inputs: readonly ExcerptInput[],
    atIndex?: number
  ) => readonly string[];
  locateBlock: (compositeBlockIndex: number) => MultiBufferLocation | null;
  locatePoint: (point: Point) => MultiBufferPointLocation | null;
  removeExcerpts: (ids: readonly string[]) => number;
  replaceRanges: (
    edits: readonly MultiBufferRangeEdit[],
    options?: MultiBufferEditOptions
  ) => MultiBufferEditResult;
  setExcerpts: (inputs: readonly ExcerptInput[]) => readonly string[];
  setSelection: (
    selection: MultiRangeSelection | TextSelection | Range | null
  ) => MultiRangeSelection | TextSelection | null;
  snapshot: () => MultiBufferSnapshot;
  subscribe: (listener: () => void) => () => void;
  toCompositeBlockIndex: (
    excerptId: string,
    target: number | string
  ) => number | null;
  toCompositePoint: (excerptId: string, sourcePoint: Point) => Point | null;
  updateExcerpt: (
    id: string,
    patch: MultiBufferExcerptPatch
  ) => MultiBufferExcerpt | null;
}>;

export type ExcerptTreeSummary = Readonly<{
  blockCount: number;
  excerptCount: number;
  readyCount: number;
  writableCount: number;
}>;

const EMPTY_SUMMARY: ExcerptTreeSummary = Object.freeze({
  blockCount: 0,
  excerptCount: 0,
  readyCount: 0,
  writableCount: 0,
});

export type InternalExcerptRecord = {
  authored?: Readonly<{ authorId: string; intent: 'propose' }>;
  compositeBlocks: readonly Element[];
  compositeToSource: Map<string, string>;
  coreTrackedBlockIds: readonly string[];
  docId: DocId;
  effectiveLens: EditorLens | null;
  id: string;
  lens?: EditorLens;
  lensSnapshot: LensProjectionSnapshot | null;
  locator: string;
  meta: Readonly<Record<string, EditorJsonValue>>;
  range: ExcerptRange;
  readOnly: boolean;
  root: RootKey;
  sourceBlockIds: ReadonlyArray<string | null>;
  sourcePaths: readonly Path[];
  sourceToComposite: Map<string, string>;
  status: ExcerptStatus;
  trackedBlockIds: readonly string[];
  writable: boolean;
};

export type DocPinEntry<TEditor extends EditorRuntimeCarrier> = {
  abortController: AbortController;
  generation: number;
  handle: DocHandle<TEditor>;
  refCount: number;
  releasePin: () => void;
  stopHandleSub: () => void;
};

export const AROUND_RECONCILE_ANNOTATION = defineUpdateAnnotation<boolean>({
  key: 'workspace.multibuffer.aroundReconcile',
});

export const COMMAND_OWNER_ANNOTATION = defineUpdateAnnotation<string>({
  key: 'workspace.multibuffer.commandOwner',
});

export const getNodeAtChildren = (
  children: readonly Descendant[],
  path: Path
): Descendant | undefined => {
  const found = NodeApi.get(
    { children: children as Descendant[], type: '__root__' },
    path
  );

  return found && (ElementApi.isElement(found) || TextApi.isText(found))
    ? found
    : undefined;
};

const isHighSurrogate = (code: number): boolean =>
  code >= 0xd8_00 && code <= 0xdb_ff;

const isLowSurrogate = (code: number): boolean =>
  code >= 0xdc_00 && code <= 0xdf_ff;

export const stepUtf16Backward = (text: string, offset: number): number => {
  if (offset <= 0) return 0;
  if (
    offset >= 2 &&
    isLowSurrogate(text.charCodeAt(offset - 1)) &&
    isHighSurrogate(text.charCodeAt(offset - 2))
  ) {
    return offset - 2;
  }

  return offset - 1;
};

export const stepUtf16Forward = (text: string, offset: number): number => {
  if (offset >= text.length) return text.length;
  if (
    offset + 1 < text.length &&
    isHighSurrogate(text.charCodeAt(offset)) &&
    isLowSurrogate(text.charCodeAt(offset + 1))
  ) {
    return offset + 2;
  }

  return offset + 1;
};

export const storedLogicalOffsetToChildPoint = (
  children: readonly Descendant[],
  logicalOffset: number
): Readonly<{ childIndex: number; leafOffset: number }> | null => {
  if (logicalOffset < 0) return null;
  let cursor = 0;
  let lastActiveLeaf: Readonly<{
    childIndex: number;
    leafOffset: number;
  }> | null = null;

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (ElementApi.isElement(child)) {
      cursor += 1;
      continue;
    }
    if (isPendingDeleteLeaf(child)) continue;

    const len = child.text.length;

    if (logicalOffset <= cursor + len) {
      return { childIndex: i, leafOffset: logicalOffset - cursor };
    }
    lastActiveLeaf = { childIndex: i, leafOffset: len };
    cursor += len;
  }

  if (logicalOffset === cursor && lastActiveLeaf) return lastActiveLeaf;

  return null;
};

export const storedChildPointToLogicalOffset = (
  children: readonly Descendant[],
  childIndex: number,
  leafOffset: number
): number | null => {
  if (childIndex < 0 || childIndex >= children.length || leafOffset < 0) {
    return null;
  }
  const target = children[childIndex];

  if (ElementApi.isElement(target) || isPendingDeleteLeaf(target)) {
    return null;
  }
  if (leafOffset > target.text.length) return null;

  let cursor = 0;

  for (let i = 0; i < childIndex; i += 1) {
    const child = children[i];

    if (ElementApi.isElement(child)) {
      cursor += 1;
    } else if (!isPendingDeleteLeaf(child)) {
      cursor += child.text.length;
    }
  }

  return cursor + leafOffset;
};

export const collectTextPointsInElement = (
  node: Element,
  basePath: Path,
  out: Array<Readonly<{ length: number; path: Path }>>
): void => {
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    const childPath = [...basePath, i];

    if (ElementApi.isElement(child)) {
      collectTextPointsInElement(child, childPath, out);
    } else {
      out.push({ length: child.text.length, path: childPath });
    }
  }
};

export type CanonicalAnchorRange = Readonly<{
  docId: DocId;
  excerptId: string;
  localRange: Range;
  root: RootKey;
  sourceRange: Range;
  text: string;
}>;

export const EXCERPT_TREE_MONOID: SumTreeSummaryMonoid<
  InternalExcerptRecord,
  ExcerptTreeSummary
> = Object.freeze({
  combine: (left, right) =>
    Object.freeze({
      blockCount: left.blockCount + right.blockCount,
      excerptCount: left.excerptCount + right.excerptCount,
      readyCount: left.readyCount + right.readyCount,
      writableCount: left.writableCount + right.writableCount,
    }),
  empty: EMPTY_SUMMARY,
  summarize: (item) =>
    Object.freeze({
      blockCount: item.compositeBlocks.length,
      excerptCount: 1,
      readyCount: item.status === 'ready' ? 1 : 0,
      writableCount: item.writable ? 1 : 0,
    }),
});

export const EMPTY_META: Readonly<Record<string, EditorJsonValue>> =
  Object.freeze({});

export const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const validateExcerptRange = (range: ExcerptRange): ExcerptRange => {
  if (range.kind === 'full') return Object.freeze({ kind: 'full' });

  if (
    typeof range.startBlockId !== 'string' ||
    range.startBlockId.length === 0
  ) {
    throw new TypeError(
      'ExcerptRange(kind: "blocks") requires a non-empty startBlockId.'
    );
  }
  if (
    range.endBlockId !== undefined &&
    (typeof range.endBlockId !== 'string' || range.endBlockId.length === 0)
  ) {
    throw new TypeError(
      'ExcerptRange(kind: "blocks") endBlockId must be a non-empty string when provided.'
    );
  }
  if (
    range.contextBefore !== undefined &&
    !isNonNegativeInt(range.contextBefore)
  ) {
    throw new RangeError(
      `Expected non-negative integer contextBefore, received ${String(range.contextBefore)}.`
    );
  }
  if (
    range.contextAfter !== undefined &&
    !isNonNegativeInt(range.contextAfter)
  ) {
    throw new RangeError(
      `Expected non-negative integer contextAfter, received ${String(range.contextAfter)}.`
    );
  }

  return Object.freeze({
    ...(range.contextAfter !== undefined
      ? { contextAfter: range.contextAfter }
      : {}),
    ...(range.contextBefore !== undefined
      ? { contextBefore: range.contextBefore }
      : {}),
    ...(range.endBlockId !== undefined ? { endBlockId: range.endBlockId } : {}),
    kind: 'blocks' as const,
    startBlockId: range.startBlockId,
  });
};

export const resolveInputDoc = (
  input: ExcerptInput
): Readonly<{
  docId: DocId;
  range: ExcerptRange;
  root: RootKey;
}> => {
  if (isDocUrl(input.doc)) {
    const parsed = parseDocUrl(input.doc);

    if (!parsed) {
      throw new WorkspaceError(
        'invalid-doc-id',
        `Invalid MultiBuffer excerpt doc URL "${String(input.doc)}".`
      );
    }

    const root: RootKey = input.root ?? parsed.root ?? MAIN_ROOT_KEY;
    const range = input.range
      ? validateExcerptRange(input.range)
      : parsed.blockId
        ? validateExcerptRange({
            kind: 'blocks',
            startBlockId: parsed.blockId,
          })
        : Object.freeze({ kind: 'full' as const });

    return { docId: parsed.id, range, root };
  }

  const docId = parseDocId(input.doc);

  if (!docId) {
    throw new WorkspaceError(
      'invalid-doc-id',
      `Invalid MultiBuffer excerpt doc ID "${String(input.doc)}".`
    );
  }

  const range = input.range
    ? validateExcerptRange(input.range)
    : Object.freeze({ kind: 'full' as const });

  return {
    docId,
    range,
    root: input.root ?? MAIN_ROOT_KEY,
  };
};

const isPendingDeleteLeaf = (leaf: Descendant): boolean => {
  if (ElementApi.isElement(leaf)) return false;
  const { authored } = leaf as unknown as Readonly<Record<string, unknown>>;

  if (Array.isArray(authored)) {
    return authored.some(
      (mark) =>
        typeof mark === 'object' &&
        mark !== null &&
        (mark as Readonly<{ kind?: unknown }>).kind === 'delete'
    );
  }

  return (
    typeof authored === 'object' &&
    authored !== null &&
    (authored as Readonly<{ kind?: unknown }>).kind === 'delete'
  );
};

const mergeAdjacentPlainTextLeaves = (
  children: readonly Descendant[]
): Descendant[] => {
  const merged: Descendant[] = [];

  for (const child of children) {
    const prev = merged.at(-1);

    if (
      prev &&
      !ElementApi.isElement(prev) &&
      !ElementApi.isElement(child) &&
      Object.keys(prev).length === 1 &&
      Object.keys(child).length === 1
    ) {
      merged[merged.length - 1] = { text: prev.text + child.text };
    } else {
      merged.push(child);
    }
  }

  return merged;
};

export const stripPendingDeleteLeavesFromNode = <T extends Descendant>(
  node: T
): T => {
  if (!ElementApi.isElement(node)) return node;

  let changed = false;
  const nextChildren: Descendant[] = [];

  for (const child of node.children) {
    if (ElementApi.isElement(child)) {
      const stripped = stripPendingDeleteLeavesFromNode(child);

      if (stripped !== child) changed = true;
      nextChildren.push(stripped);
    } else if (isPendingDeleteLeaf(child)) {
      changed = true;
    } else {
      nextChildren.push(child);
    }
  }

  if (!changed) return node;

  const normalized =
    nextChildren.length === 0
      ? [{ text: '' }]
      : mergeAdjacentPlainTextLeaves(nextChildren);

  return { ...node, children: normalized };
};

export const getElementId = (node: unknown): string | null => {
  if (!ElementApi.isElement(node)) return null;
  const { id } = node as Readonly<{ id?: unknown }>;

  return typeof id === 'string' && id.length > 0 ? id : null;
};

export const isLensMarkedReadOnly = (lens: EditorLens | null): boolean => {
  if (!lens) return false;

  const internal = getInternalEditorLens(lens);

  return internal.stages.some(
    (stage) => stage.readOnly || stage.blocks?.readOnly === true
  );
};

export const rootChildrenOf = (
  doc: EditorDocumentValue | JsonEditorValue,
  root: RootKey
): readonly Descendant[] => {
  const value = doc as unknown as EditorDocumentValue;

  return root === MAIN_ROOT_KEY
    ? value.children
    : (readNamedRootChildren(value.roots, root) ?? []);
};

export const compareRangesByStart = (a: Range, b: Range): number => {
  const startA = RangeApi.start(a);
  const startB = RangeApi.start(b);
  const cmpStart = PointApi.compare(startA, startB);

  if (cmpStart !== 0) return cmpStart;

  return PointApi.compare(RangeApi.end(a), RangeApi.end(b));
};

export const rangesOverlap = (a: Range, b: Range): boolean => {
  const aStart = RangeApi.start(a);
  const aEnd = RangeApi.end(a);
  const bStart = RangeApi.start(b);
  const bEnd = RangeApi.end(b);

  if (PointApi.equals(aStart, aEnd) && PointApi.equals(bStart, bEnd)) {
    return PointApi.equals(aStart, bStart);
  }
  if (PointApi.equals(aStart, aEnd)) {
    return (
      PointApi.compare(aStart, bStart) >= 0 &&
      PointApi.compare(aStart, bEnd) < 0
    );
  }
  if (PointApi.equals(bStart, bEnd)) {
    return (
      PointApi.compare(bStart, aStart) >= 0 &&
      PointApi.compare(bStart, aEnd) < 0
    );
  }

  return (
    PointApi.compare(aStart, bEnd) < 0 && PointApi.compare(bStart, aEnd) < 0
  );
};

export const collectAllIdsInDoc = (
  doc: EditorDocumentValue | JsonEditorValue
): Set<string> => {
  const ids = new Set<string>();
  const walk = (children: readonly Descendant[]): void => {
    for (const child of children) {
      if (!ElementApi.isElement(child)) continue;
      const id = getElementId(child);

      if (id) ids.add(id);
      walk(child.children);
    }
  };
  const value = doc as unknown as EditorDocumentValue;

  walk(value.children);
  if (value.roots) {
    for (const children of Object.values(value.roots)) {
      walk(children);
    }
  }

  return ids;
};

export const buildDocWithRootChildren = (
  root: RootKey,
  children: readonly Element[]
): EditorDocumentValue =>
  root === MAIN_ROOT_KEY
    ? { children }
    : {
        children: [
          {
            children: [{ text: '' }],
            id: '__mb_main_placeholder__',
            type: 'p',
          },
        ],
        roots: {
          [root]: children,
        },
      };

export const toPublicExcerpt = (
  rec: InternalExcerptRecord,
  excerptIndex: number,
  startBlockIndex: number
): MultiBufferExcerpt =>
  Object.freeze({
    blockCount: rec.compositeBlocks.length,
    docId: rec.docId,
    endBlockIndex: startBlockIndex + rec.compositeBlocks.length,
    excerptIndex,
    id: rec.id,
    meta: rec.meta,
    range: rec.range,
    readOnly: rec.readOnly,
    root: rec.root,
    startBlockIndex,
    status: rec.status,
    writable: rec.writable,
  });

export const firstTextPointInElement = (
  element: Element,
  basePath: Path
): Point | null => {
  const walk = (node: Descendant, path: Path): Point | null => {
    if (TextApi.isText(node)) {
      return { offset: 0, path };
    }
    for (let i = 0; i < node.children.length; i += 1) {
      const hit = walk(node.children[i], [...path, i]);

      if (hit) return hit;
    }

    return null;
  };

  return walk(element, basePath);
};

export const lastTextPointInElement = (
  element: Element,
  basePath: Path
): Point | null => {
  const walk = (node: Descendant, path: Path): Point | null => {
    if (TextApi.isText(node)) {
      return { offset: node.text.length, path };
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const hit = walk(node.children[i], [...path, i]);

      if (hit) return hit;
    }

    return null;
  };

  return walk(element, basePath);
};

export const isValidTextPointInChildren = (
  children: readonly Descendant[],
  point: Point
): boolean => {
  if (point.path.length < 2 || point.offset < 0) return false;
  let current: Descendant | undefined = children[point.path[0]];

  for (let i = 1; i < point.path.length; i += 1) {
    if (!current || !ElementApi.isElement(current)) return false;
    current = current.children[point.path[i]];
  }

  return Boolean(
    current && TextApi.isText(current) && point.offset <= current.text.length
  );
};

/**
 * Create a composite `MultiBuffer` editor over a `Workspace`.
 *
 * Excerpts from one or more workspace documents are stitched in an internal
 * persistent summary tree into one continuous `Editor`. Edits, cross-excerpt
 * range deletes/replaces, and multi-cursor operations are pre-publication
 * routed through each excerpt's composed `EditorLens` (`handleLens` +
 * `excerpt.lens` + compiled `ExcerptRange`) into atomic `WorkspaceBranch`
 * commits.
 */
