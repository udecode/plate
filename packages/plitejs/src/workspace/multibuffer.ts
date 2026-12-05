import {
  hasAuthoredRuntime,
  withAuthoredPreLiftedProposal,
} from '../core/authored-runtime';
import { createDetachedEditorAt } from '../core/branch';
import {
  DocumentChange,
  createV4DocumentChange,
  getV4Steps,
} from '../core/change/document-change';
import { cloneJson, jsonEqual } from '../core/change/json';
import type { JsonElementNode, JsonEditorValue } from '../core/change/tokens';
import type { V4Place, V4Step } from '../core/change/v4/types';
import { editorCommands } from '../core/editor-commands';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../core/editor-runtime';
import {
  fractionalKeyBetween,
  fractionalKeysBetween,
} from '../core/fractional-index';
import { composeLenses, defineLens, getInternalEditorLens } from '../core/lens';
import {
  liftLensChange,
  projectDocumentWithLens,
} from '../core/lens-change-project';
import {
  type LensProjectionSnapshot,
  diffProjectedDocuments,
} from '../core/lens-runtime';
import {
  childPointToStreamOffset,
  mapCanonicalOffsetToView,
  mapViewOffsetToCanonical,
  streamOffsetToChildPoint,
} from '../core/lens-text-mask';
import {
  isEditorDryRun,
  peekOwnerStore,
  registerEditorMergeBoundaryGuard,
} from '../core/owner-store';
import { definePlugin } from '../core/plugin-definition';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { MAIN_ROOT_KEY, toPublicRoot } from '../core/public-root';
import { getChildList } from '../core/public-state';
import { EditorReadOnlyError, EditorRefusalError } from '../core/refusal';
import { SumTree, type SumTreeSummaryMonoid } from '../core/sum-tree';
import {
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
} from '../core/transaction-runner';
import { defineUpdateAnnotation } from '../core/transaction-values';
import { createEditor } from '../create-editor';
import { createEditorView } from '../editor-runtime-view';
import type {
  Editor,
  EditorDocumentValue,
  NamedRootKey,
  PluginInput,
  RootKey,
} from '../interfaces/editor';
import { type Element, ElementApi } from '../interfaces/element';
import type { EditorJsonValue } from '../interfaces/json';
import {
  type EditorLens,
  EditorLensError,
  type EditorLensErrorCode,
} from '../interfaces/lens';
import { type Descendant, NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { TextApi } from '../interfaces/text';
import { readNamedRootChildren } from '../internal/root-location';
import { WorkspaceError } from './errors';
import type {
  DocHandle,
  DocHandleStatus,
  DocId,
  DocUrl,
  Workspace,
  WorkspaceDelta,
  WorkspaceUndoManager,
} from './types';
import { getWorkspaceUndoHost } from './undo-host';
import { isDocUrl, parseDocId, parseDocUrl } from './url';

/** Default commit origin stamped on `WorkspaceBranch` merges initiated by a `MultiBuffer`. */
export const WORKSPACE_MULTIBUFFER_ORIGIN = 'workspace-multibuffer';

const DEFAULT_MAX_AUTO_OPEN = 64;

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

/** Canonical sorted, disjoint multi-range selection in composite editor coordinates. */
export type MultiBufferSelection = Readonly<{
  primaryIndex: number;
  ranges: readonly [Range, ...Range[]];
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
  selection: MultiBufferSelection | null;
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
  dispose: () => void;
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
    selection: MultiBufferSelection | Range | null
  ) => MultiBufferSelection | null;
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

type ExcerptTreeSummary = Readonly<{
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

type InternalExcerptRecord = {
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

type DocPinEntry<TEditor extends EditorRuntimeCarrier> = {
  abortController: AbortController;
  generation: number;
  handle: DocHandle<TEditor>;
  refCount: number;
  releasePin: () => void;
  stopHandleSub: () => void;
};

const AROUND_RECONCILE_ANNOTATION = defineUpdateAnnotation<boolean>({
  key: 'workspace.multibuffer.aroundReconcile',
});

const COMMAND_OWNER_ANNOTATION = defineUpdateAnnotation<string>({
  key: 'workspace.multibuffer.commandOwner',
});

const getNodeAtChildren = (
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

const stepUtf16Backward = (text: string, offset: number): number => {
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

const stepUtf16Forward = (text: string, offset: number): number => {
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

const storedLogicalOffsetToChildPoint = (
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

const storedChildPointToLogicalOffset = (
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

const collectTextPointsInElement = (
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

type CanonicalAnchorRange = Readonly<{
  docId: DocId;
  excerptId: string;
  localRange: Range;
  root: RootKey;
  sourceRange: Range;
  text: string;
}>;

const EXCERPT_TREE_MONOID: SumTreeSummaryMonoid<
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

const EMPTY_META: Readonly<Record<string, EditorJsonValue>> = Object.freeze({});

const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const validateExcerptRange = (range: ExcerptRange): ExcerptRange => {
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

const resolveInputDoc = (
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

const stripPendingDeleteLeavesFromNode = <T extends Descendant>(node: T): T => {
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

const getElementId = (node: unknown): string | null => {
  if (!ElementApi.isElement(node)) return null;
  const { id } = node as Readonly<{ id?: unknown }>;

  return typeof id === 'string' && id.length > 0 ? id : null;
};

const isLensMarkedReadOnly = (lens: EditorLens | null): boolean => {
  if (!lens) return false;

  const internal = getInternalEditorLens(lens);

  return internal.stages.some(
    (stage) => stage.readOnly || stage.blocks?.readOnly === true
  );
};

const composeOptionalLenses = (
  ...lenses: ReadonlyArray<EditorLens | null | undefined>
): EditorLens | null => {
  const present = lenses.filter((l): l is EditorLens => Boolean(l));

  if (present.length === 0) return null;
  if (present.length === 1) return present[0];

  return composeLenses(
    ...(present as [EditorLens, EditorLens, ...EditorLens[]])
  );
};

const rootChildrenOf = (
  doc: EditorDocumentValue | JsonEditorValue,
  root: RootKey
): readonly Descendant[] => {
  const value = doc as unknown as EditorDocumentValue;

  return root === MAIN_ROOT_KEY
    ? value.children
    : (readNamedRootChildren(value.roots, root) ?? []);
};

const compareRangesByStart = (a: Range, b: Range): number => {
  const startA = RangeApi.start(a);
  const startB = RangeApi.start(b);
  const cmpStart = PointApi.compare(startA, startB);

  if (cmpStart !== 0) return cmpStart;

  return PointApi.compare(RangeApi.end(a), RangeApi.end(b));
};

const rangesOverlap = (a: Range, b: Range): boolean => {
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

const collectAllIdsInDoc = (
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

const buildDocWithRootChildren = (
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

const toPublicExcerpt = (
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

const firstTextPointInElement = (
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

const lastTextPointInElement = (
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

const isValidTextPointInChildren = (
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
export const createMultiBuffer = <
  TSourceEditor extends EditorRuntimeCarrier = Editor,
  TCompositeEditor extends Editor = Editor,
>(
  workspace: Workspace<TSourceEditor>,
  options: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor> = {}
): MultiBuffer<TCompositeEditor> => {
  const workspaceHost = getWorkspaceUndoHost(workspace);
  const autoOpen = options.autoOpen ?? true;
  const maxAutoOpen = options.maxAutoOpen ?? DEFAULT_MAX_AUTO_OPEN;

  if (!isNonNegativeInt(maxAutoOpen)) {
    throw new RangeError(
      `Expected non-negative integer maxAutoOpen, received ${String(maxAutoOpen)}.`
    );
  }

  const bufferReadOnly = options.readOnly === true;
  const defaultAuthor = options.author;
  const defaultOrigin = options.origin ?? WORKSPACE_MULTIBUFFER_ORIGIN;
  const { onEditRefused } = options;
  const { undoManager } = options;

  let disposed = false;
  let workspaceAlive = workspaceHost ? workspaceHost.isAlive() : true;
  let revision = 0;
  let excerptIdSeq = 0;
  let compositeIdSeq = 0;
  let txSeq = 0;
  let tree: SumTree<InternalExcerptRecord, ExcerptTreeSummary> =
    SumTree.empty(EXCERPT_TREE_MONOID);

  const idToLocator = new Map<string, string>();
  const docToExcerptIds = new Map<DocId, Set<string>>();
  const docPins = new Map<DocId, DocPinEntry<TSourceEditor>>();
  const autoOpenedDocs = new Set<DocId>();
  const compositeIdOwner = new Map<
    string,
    Readonly<{ excerptId: string; sourceId: string }>
  >();
  const listeners = new Set<() => void>();

  let multiSelection: MultiBufferSelection | null = null;
  let cachedSnapshot: MultiBufferSnapshot | null = null;
  let reconcilingComposite = false;
  let activeOwnMerge = false;
  let deferredClearAll = false;
  const deferredDeltaDocIds = new Set<DocId>();
  let pendingAroundSelection: MultiBufferSelection | null = null;
  let pluginInstalled = false;

  const nextTxid = (override?: string): string => {
    if (override) return override;
    txSeq += 1;

    return `mb-tx-${txSeq}`;
  };

  const notifyRefusal = (
    refusal: MultiBufferEditRefusal
  ): MultiBufferEditRefusal => {
    onEditRefused?.(refusal);

    return refusal;
  };

  const makeRefusal = (
    reason: MultiBufferRefusalReason,
    message: string,
    extra?: Readonly<{
      docId?: DocId;
      excerptId?: string;
      lensCode?: EditorLensErrorCode;
    }>
  ): MultiBufferEditRefusal =>
    Object.freeze({
      ...(extra?.docId !== undefined ? { docId: extra.docId } : {}),
      ...(extra?.excerptId !== undefined ? { excerptId: extra.excerptId } : {}),
      ...(extra?.lensCode !== undefined ? { lensCode: extra.lensCode } : {}),
      message,
      reason,
      status: 'refused' as const,
    });

  const emitChange = (): void => {
    revision += 1;
    cachedSnapshot = null;
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener();
    }
  };

  const allocateCompositeId = (excerptId: string, sourceId: string): string => {
    const base = `mb:${excerptId.length}:${excerptId}:${sourceId}`;

    if (!compositeIdOwner.has(base)) return base;
    compositeIdSeq += 1;

    return `mb:${excerptId.length}:${excerptId}:${compositeIdSeq}:${sourceId}`;
  };

  const unregisterExcerptCompositeIds = (rec: InternalExcerptRecord): void => {
    for (const compositeId of rec.compositeToSource.keys()) {
      const owner = compositeIdOwner.get(compositeId);

      if (owner && owner.excerptId === rec.id) {
        compositeIdOwner.delete(compositeId);
      }
    }
    rec.compositeToSource.clear();
    rec.sourceToComposite.clear();
  };

  const remapElementSourceToComposite = (
    rec: InternalExcerptRecord,
    node: Element,
    activeCompositeIds: Set<string>
  ): Element => {
    const sourceId = getElementId(node);
    let compositeId: string | undefined;

    if (sourceId !== null) {
      compositeId = rec.sourceToComposite.get(sourceId);
      if (!compositeId) {
        compositeId = allocateCompositeId(rec.id, sourceId);
        rec.sourceToComposite.set(sourceId, compositeId);
        rec.compositeToSource.set(compositeId, sourceId);
        compositeIdOwner.set(
          compositeId,
          Object.freeze({ excerptId: rec.id, sourceId })
        );
      }
      activeCompositeIds.add(compositeId);
    }

    const nextChildren = node.children.map((child) =>
      ElementApi.isElement(child)
        ? remapElementSourceToComposite(rec, child, activeCompositeIds)
        : cloneJson(child)
    );
    const cloned = cloneJson(node) as Record<string, unknown>;

    if (compositeId !== undefined) {
      cloned.id = compositeId;
    }
    cloned.children = nextChildren;

    return cloned as unknown as Element;
  };

  const remapNodeCompositeToSource = (
    rec: InternalExcerptRecord,
    node: Descendant,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): Descendant => {
    if (!ElementApi.isElement(node)) return cloneJson(node);

    const compositeId = getElementId(node);
    let mappedId: string | undefined;

    if (compositeId !== null) {
      const known = rec.compositeToSource.get(compositeId);

      if (known !== undefined) {
        mappedId = known;
      } else {
        let minted = newIdMap.get(compositeId);

        if (!minted) {
          if (existingSourceIds.has(compositeId)) {
            compositeIdSeq += 1;
            minted = `mbn-${compositeIdSeq}-${compositeId}`;
          } else {
            minted = compositeId;
          }
          while (existingSourceIds.has(minted)) {
            compositeIdSeq += 1;
            minted = `mbn-${compositeIdSeq}`;
          }
          existingSourceIds.add(minted);
          newIdMap.set(compositeId, minted);
        }
        mappedId = minted;
      }
    }

    const nextChildren = node.children.map((child) =>
      remapNodeCompositeToSource(rec, child, newIdMap, existingSourceIds)
    );
    const cloned = cloneJson(node) as Record<string, unknown>;

    if (mappedId !== undefined) {
      cloned.id = mappedId;
    }
    cloned.children = nextChildren;

    return cloned as unknown as Descendant;
  };

  const mapCompositeIdToSource = (
    rec: InternalExcerptRecord,
    compositeId: string,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): string => {
    const known = rec.compositeToSource.get(compositeId);

    if (known !== undefined) return known;
    let minted = newIdMap.get(compositeId);

    if (!minted) {
      if (existingSourceIds.has(compositeId)) {
        compositeIdSeq += 1;
        minted = `mbn-${compositeIdSeq}-${compositeId}`;
      } else {
        minted = compositeId;
      }
      while (existingSourceIds.has(minted)) {
        compositeIdSeq += 1;
        minted = `mbn-${compositeIdSeq}`;
      }
      existingSourceIds.add(minted);
      newIdMap.set(compositeId, minted);
    }

    return minted;
  };

  const compileRangeLens = (
    rec: InternalExcerptRecord,
    resolvedBlockIds: readonly string[],
    beforeAnchorId: string | null,
    afterAnchorId: string | null,
    hasBefore: boolean,
    hasAfter: boolean
  ): EditorLens => {
    const allowedSet = new Set(resolvedBlockIds);

    if (rec.range.kind === 'full') {
      return defineLens({
        name: `multibuffer-root:${rec.id}`,
        roots: { allow: [rec.root] },
      });
    }

    return defineLens({
      blocks: {
        select: (children) => {
          if (children.length === 0) return [];

          let lo = 0;
          let hi = children.length - 1;

          if (beforeAnchorId !== null) {
            const beforeIdx = children.findIndex(
              (child) => getElementId(child) === beforeAnchorId
            );

            if (beforeIdx !== -1) {
              lo = beforeIdx + 1;
            } else {
              const firstAllowed = children.findIndex((child) => {
                const id = getElementId(child);

                return id !== null && allowedSet.has(id);
              });

              if (firstAllowed === -1) return [];
              lo = firstAllowed;
            }
          } else if (hasBefore) {
            const firstAllowed = children.findIndex((child) => {
              const id = getElementId(child);

              return id !== null && allowedSet.has(id);
            });

            if (firstAllowed === -1) return [];
            lo = firstAllowed;
          }

          if (afterAnchorId !== null) {
            const afterIdx = children.findIndex(
              (child) => getElementId(child) === afterAnchorId
            );

            if (afterIdx !== -1) {
              hi = afterIdx - 1;
            } else {
              let lastAllowed = -1;

              for (let i = children.length - 1; i >= 0; i -= 1) {
                const id = getElementId(children[i]);

                if (id !== null && allowedSet.has(id)) {
                  lastAllowed = i;
                  break;
                }
              }
              if (lastAllowed === -1) return [];
              hi = lastAllowed;
            }
          } else if (hasAfter) {
            let lastAllowed = -1;

            for (let i = children.length - 1; i >= 0; i -= 1) {
              const id = getElementId(children[i]);

              if (id !== null && allowedSet.has(id)) {
                lastAllowed = i;
                break;
              }
            }
            if (lastAllowed === -1) return [];
            hi = lastAllowed;
          }

          if (lo > hi) return [];

          const indices: number[] = [];

          for (let i = lo; i <= hi; i += 1) {
            indices.push(i);
          }

          return indices;
        },
      },
      name: `multibuffer-range:${rec.id}`,
      roots: { allow: [rec.root] },
    });
  };

  const projectExcerptRecord = (
    rec: InternalExcerptRecord
  ): InternalExcerptRecord => {
    if (disposed || !workspaceAlive) {
      unregisterExcerptCompositeIds(rec);

      return {
        ...rec,
        compositeBlocks: Object.freeze([]),
        effectiveLens: null,
        lensSnapshot: null,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        status: 'unavailable',
        writable: false,
      };
    }

    const handle = workspace.doc(rec.docId);
    const snap = handle.snapshot();

    if (snap.status !== 'ready') {
      unregisterExcerptCompositeIds(rec);

      return {
        ...rec,
        compositeBlocks: Object.freeze([]),
        effectiveLens: null,
        lensSnapshot: null,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        status: snap.status,
        writable: false,
      };
    }

    const sourceEditor = snap.editor as unknown as Editor;
    const rawDoc = sourceEditor.read.value();
    const handleLens = workspaceHost?.getHandleLens(rec.docId);
    const baseDocLens = composeOptionalLenses(handleLens, rec.lens);
    const preRangeDoc = baseDocLens
      ? (projectDocumentWithLens(sourceEditor, rawDoc, baseDocLens)
          .document as unknown as EditorDocumentValue)
      : rawDoc;

    const visibleRootChildren = rootChildrenOf(preRangeDoc, rec.root).filter(
      (child): child is Element => ElementApi.isElement(child)
    );

    let nextRange = rec.range;
    let selectedIndices: number[] = [];
    let status: ExcerptStatus = 'ready';

    if (nextRange.kind === 'full') {
      selectedIndices = visibleRootChildren.map((_, i) => i);
      status = selectedIndices.length === 0 ? 'empty' : 'ready';
    } else {
      const idToIdx = new Map<string, number>();

      for (let i = 0; i < visibleRootChildren.length; i += 1) {
        const id = getElementId(visibleRootChildren[i]);

        if (id) idToIdx.set(id, i);
      }

      let startIdx = idToIdx.get(nextRange.startBlockId);
      const targetEndId = nextRange.endBlockId ?? nextRange.startBlockId;
      let endIdx = idToIdx.get(targetEndId);

      // Shrink ONLY against coreTrackedBlockIds (never context blocks) so deleting
      // an endpoint never widens the excerpt into contextBefore/contextAfter neighbors.
      if (
        (startIdx === undefined || endIdx === undefined) &&
        rec.coreTrackedBlockIds.length > 0
      ) {
        const survivingIds = rec.coreTrackedBlockIds.filter((id) =>
          idToIdx.has(id)
        );

        if (survivingIds.length > 0) {
          const nextStartId = survivingIds[0];
          const nextEndId = survivingIds.at(-1) ?? nextStartId;

          nextRange = Object.freeze({
            ...nextRange,
            endBlockId: nextEndId,
            startBlockId: nextStartId,
          });
          startIdx = idToIdx.get(nextStartId);
          endIdx = idToIdx.get(nextEndId);
        }
      }

      if (startIdx === undefined || endIdx === undefined) {
        status = 'missing-range';
        selectedIndices = [];
      } else {
        const lo = Math.min(startIdx, endIdx);
        const hi = Math.max(startIdx, endIdx);
        const sliceStart = Math.max(0, lo - (nextRange.contextBefore ?? 0));
        const sliceEnd = Math.min(
          visibleRootChildren.length - 1,
          hi + (nextRange.contextAfter ?? 0)
        );

        for (let i = sliceStart; i <= sliceEnd; i += 1) {
          selectedIndices.push(i);
        }
        status = selectedIndices.length === 0 ? 'empty' : 'ready';
      }
    }

    if (status !== 'ready') {
      unregisterExcerptCompositeIds(rec);

      return {
        ...rec,
        compositeBlocks: Object.freeze([]),
        coreTrackedBlockIds:
          status === 'missing-range'
            ? Object.freeze([])
            : rec.coreTrackedBlockIds,
        effectiveLens: null,
        lensSnapshot: null,
        range: nextRange,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        status,
        trackedBlockIds:
          status === 'missing-range' ? Object.freeze([]) : rec.trackedBlockIds,
        writable: false,
      };
    }

    const selectedBlockIds: string[] = [];

    for (const idx of selectedIndices) {
      const id = getElementId(visibleRootChildren[idx]);

      if (id) selectedBlockIds.push(id);
    }

    const firstSelectedIdx = selectedIndices[0];
    const lastSelectedIdx = selectedIndices.at(-1) ?? firstSelectedIdx;
    const hasBefore = firstSelectedIdx > 0;
    const hasAfter = lastSelectedIdx + 1 < visibleRootChildren.length;
    const beforeAnchorId = hasBefore
      ? getElementId(visibleRootChildren[firstSelectedIdx - 1])
      : null;
    const afterAnchorId = hasAfter
      ? getElementId(visibleRootChildren[lastSelectedIdx + 1])
      : null;

    const rangeLens = compileRangeLens(
      rec,
      selectedBlockIds,
      beforeAnchorId,
      afterAnchorId,
      hasBefore,
      hasAfter
    );
    const effectiveLens =
      composeOptionalLenses(baseDocLens, rangeLens) ?? rangeLens;
    const projected = projectDocumentWithLens(
      sourceEditor,
      rawDoc,
      effectiveLens
    );
    const projectedRootChildren = rootChildrenOf(
      projected.document,
      rec.root
    ).filter((child): child is Element => ElementApi.isElement(child));
    const rootMapping = projected.snapshot.rootMappings.get(rec.root);

    if (projectedRootChildren.length === 0) {
      unregisterExcerptCompositeIds(rec);

      return {
        ...rec,
        compositeBlocks: Object.freeze([]),
        effectiveLens,
        lensSnapshot: projected.snapshot,
        range: nextRange,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        status: 'empty',
        trackedBlockIds: Object.freeze([]),
        writable: false,
      };
    }

    const activeCompositeIds = new Set<string>();
    const compositeBlocks: Element[] = [];
    const sourceBlockIds: Array<string | null> = [];
    const sourcePaths: Path[] = [];

    const stripProposeDeletes =
      rec.authored?.intent === 'propose' && hasAuthoredRuntime(sourceEditor);

    for (let i = 0; i < projectedRootChildren.length; i += 1) {
      const rawBlock = projectedRootChildren[i];
      const block = stripProposeDeletes
        ? stripPendingDeleteLeavesFromNode(rawBlock)
        : rawBlock;

      compositeBlocks.push(
        remapElementSourceToComposite(rec, block, activeCompositeIds)
      );
      sourceBlockIds.push(getElementId(rawBlock));

      const canonicalIdx = rootMapping?.viewToCanonical[i] ?? i;
      const basePath = rootMapping?.basePath ?? [];

      sourcePaths.push([...basePath, canonicalIdx]);
    }

    for (const [compositeId, sourceId] of [...rec.compositeToSource]) {
      if (!activeCompositeIds.has(compositeId)) {
        rec.compositeToSource.delete(compositeId);
        rec.sourceToComposite.delete(sourceId);
        const owner = compositeIdOwner.get(compositeId);

        if (owner && owner.excerptId === rec.id) {
          compositeIdOwner.delete(compositeId);
        }
      }
    }

    const missingAuthored =
      rec.authored?.intent === 'propose' && !hasAuthoredRuntime(sourceEditor);
    const effectiveReadOnly =
      bufferReadOnly ||
      rec.readOnly ||
      isLensMarkedReadOnly(effectiveLens) ||
      missingAuthored;

    const coreTrackedIds = (() => {
      if (nextRange.kind === 'full') {
        return sourceBlockIds.filter((id): id is string => id !== null);
      }
      const startCoreIdx = sourceBlockIds.indexOf(nextRange.startBlockId);
      const endCoreId = nextRange.endBlockId ?? nextRange.startBlockId;
      const endCoreIdx = sourceBlockIds.indexOf(endCoreId);

      if (startCoreIdx === -1 || endCoreIdx === -1) {
        return sourceBlockIds.filter((id): id is string => id !== null);
      }
      const lo = Math.min(startCoreIdx, endCoreIdx);
      const hi = Math.max(startCoreIdx, endCoreIdx);

      return sourceBlockIds
        .slice(lo, hi + 1)
        .filter((id): id is string => id !== null);
    })();

    return {
      ...rec,
      compositeBlocks: Object.freeze(compositeBlocks),
      coreTrackedBlockIds: Object.freeze(coreTrackedIds),
      effectiveLens,
      lensSnapshot: projected.snapshot,
      range: nextRange,
      sourceBlockIds: Object.freeze(sourceBlockIds),
      sourcePaths: Object.freeze(sourcePaths),
      status: 'ready',
      trackedBlockIds: Object.freeze(
        sourceBlockIds.filter((id): id is string => id !== null)
      ),
      writable: !effectiveReadOnly,
    };
  };

  const buildCompositeChildren = (): Element[] => {
    const blocks: Element[] = [];

    for (const entry of tree.toArray()) {
      for (const block of entry.item.compositeBlocks) {
        blocks.push(block);
      }
    }

    return blocks;
  };

  const syncCompositeIdsFromEditor = (): void => {
    const actualChildren = compositeEditor.read.value().children;
    let blockCursor = 0;
    let nextTree = tree;

    compositeIdOwner.clear();

    for (const entry of tree.toArray()) {
      const rec = entry.item;
      const prevCompositeToSource = new Map(rec.compositeToSource);
      const nextCompositeToSource = new Map<string, string>();
      const nextSourceToComposite = new Map<string, string>();

      const updatedBlocks: Element[] = [];

      for (let i = 0; i < rec.compositeBlocks.length; i += 1) {
        const actual = actualChildren[blockCursor + i];
        const sourceId = rec.sourceBlockIds[i] ?? null;

        if (actual && ElementApi.isElement(actual)) {
          updatedBlocks.push(actual);
          const actualId = getElementId(actual);

          if (actualId && sourceId) {
            nextCompositeToSource.set(actualId, sourceId);
            nextSourceToComposite.set(sourceId, actualId);
            compositeIdOwner.set(
              actualId,
              Object.freeze({ excerptId: rec.id, sourceId })
            );
          }

          // Recursively bind nested elements by parallel tree position.
          const projectedBlock = rec.compositeBlocks[i];

          if (projectedBlock) {
            const bindNested = (projNode: Element, actNode: Element): void => {
              const len = Math.min(
                projNode.children.length,
                actNode.children.length
              );

              for (let c = 0; c < len; c += 1) {
                const pChild = projNode.children[c];
                const aChild = actNode.children[c];

                if (
                  pChild &&
                  aChild &&
                  ElementApi.isElement(pChild) &&
                  ElementApi.isElement(aChild)
                ) {
                  const pId = getElementId(pChild);
                  const aId = getElementId(aChild);
                  const srcChildId =
                    pId !== null
                      ? (prevCompositeToSource.get(pId) ?? pId)
                      : null;

                  if (aId && srcChildId) {
                    nextCompositeToSource.set(aId, srcChildId);
                    nextSourceToComposite.set(srcChildId, aId);
                    compositeIdOwner.set(
                      aId,
                      Object.freeze({ excerptId: rec.id, sourceId: srcChildId })
                    );
                  }
                  bindNested(pChild, aChild);
                }
              }
            };

            bindNested(projectedBlock, actual);
          }
        }
      }

      const nextBlocks =
        updatedBlocks.length === rec.compositeBlocks.length
          ? Object.freeze(updatedBlocks)
          : rec.compositeBlocks;

      nextTree = nextTree.updateByKey(rec.locator, (prev) => ({
        ...prev,
        compositeBlocks: nextBlocks,
        compositeToSource: nextCompositeToSource,
        sourceToComposite: nextSourceToComposite,
      }));
      blockCursor += rec.compositeBlocks.length;
    }

    tree = nextTree;
  };

  const applyCompositeDiffToTx = (
    tx: {
      nodes: {
        replaceChildren: (
          children: readonly Element[],
          options: {
            at: Path;
            count: number;
            index: number;
            preserveKeys?: boolean;
          }
        ) => void;
      };
      selection: { set: (selection: any) => void };
    },
    currentChildren: readonly Descendant[],
    nextBlocks: readonly Element[],
    prevSelection: Range | null
  ): void => {
    const currentLen = currentChildren.length;
    const nextLen = nextBlocks.length;
    let prefix = 0;

    while (
      prefix < currentLen &&
      prefix < nextLen &&
      jsonEqual(currentChildren[prefix], nextBlocks[prefix])
    ) {
      prefix += 1;
    }

    let currentEnd = currentLen;
    let nextEnd = nextLen;

    while (
      currentEnd > prefix &&
      nextEnd > prefix &&
      jsonEqual(currentChildren[currentEnd - 1], nextBlocks[nextEnd - 1])
    ) {
      currentEnd -= 1;
      nextEnd -= 1;
    }

    const replacementSlice = nextBlocks
      .slice(prefix, nextEnd)
      .map((block) => cloneJson(block));

    tx.nodes.replaceChildren(replacementSlice, {
      at: [],
      count: currentEnd - prefix,
      index: prefix,
      preserveKeys: true,
    });

    const remapPointAcrossLeafSplit = (pt: Point): Point | null => {
      if (isValidTextPointInChildren(nextBlocks, pt)) return pt;
      const blockIdx = pt.path[0];

      if (
        pt.path.length === 2 &&
        blockIdx !== undefined &&
        blockIdx >= 0 &&
        blockIdx < currentChildren.length &&
        blockIdx < nextBlocks.length
      ) {
        const prevBlock = currentChildren[blockIdx];
        const nextBlock = nextBlocks[blockIdx];

        if (
          ElementApi.isElement(prevBlock) &&
          ElementApi.isElement(nextBlock)
        ) {
          const streamOffset = childPointToStreamOffset(
            prevBlock.children,
            pt.path[1],
            pt.offset
          );

          if (streamOffset !== null) {
            const mapped = streamOffsetToChildPoint(
              nextBlock.children,
              streamOffset
            );

            if (mapped) {
              return {
                offset: mapped.leafOffset,
                path: [blockIdx, mapped.childIndex],
              };
            }
          }
        }
      }

      return null;
    };

    if (nextBlocks.length === 0) {
      tx.selection.set(null);
    } else if (prevSelection) {
      const nextAnchor = remapPointAcrossLeafSplit(prevSelection.anchor);
      const nextFocus = remapPointAcrossLeafSplit(prevSelection.focus);

      if (nextAnchor && nextFocus) {
        tx.selection.set({
          anchor: nextAnchor,
          focus: nextFocus,
          kind: 'text',
        });
      }
    }
  };

  const reconcileCompositeEditor = (
    reconcileOptions?: Readonly<{ preserveLiveCaret?: boolean }>
  ): void => {
    const nextBlocks = buildCompositeChildren();
    const currentChildren = compositeEditor.read.value().children;

    let same = currentChildren.length === nextBlocks.length;

    if (same) {
      for (let i = 0; i < currentChildren.length; i += 1) {
        if (!jsonEqual(currentChildren[i], nextBlocks[i])) {
          same = false;
          break;
        }
      }
    }

    if (same) return;

    const prevSelection = reconcileOptions?.preserveLiveCaret
      ? compositeEditor.read.selection()
      : null;

    reconcilingComposite = true;
    try {
      compositeEditor.update({ tags: ['history-skip'] }, (tx) => {
        applyCompositeDiffToTx(
          tx,
          currentChildren,
          nextBlocks,
          prevSelection && RangeApi.isRange(prevSelection)
            ? prevSelection
            : null
        );
      });
    } finally {
      reconcilingComposite = false;
    }

    syncCompositeIdsFromEditor();

    if (nextBlocks.length === 0) {
      multiSelection = null;
    } else if (multiSelection) {
      const validRanges = multiSelection.ranges.filter(
        (range) =>
          isValidTextPointInChildren(nextBlocks, range.anchor) &&
          isValidTextPointInChildren(nextBlocks, range.focus)
      );

      if (validRanges.length === 0) {
        multiSelection = null;
      } else {
        const primaryIndex = Math.min(
          multiSelection.primaryIndex,
          validRanges.length - 1
        );

        multiSelection = Object.freeze({
          primaryIndex,
          ranges: Object.freeze(validRanges as [Range, ...Range[]]),
        });
      }
    }
  };

  const reconcileDocIds = (
    docIds: Iterable<DocId>,
    docReconcileOptions?: Readonly<{
      deferCompositeSync?: boolean;
      fromForeignDelta?: boolean;
      preserveLiveCaret?: boolean;
    }>
  ): boolean => {
    const affectedExcerptIds = new Set<string>();

    for (const docId of docIds) {
      const set = docToExcerptIds.get(docId);

      if (!set) continue;
      for (const excerptId of set) {
        affectedExcerptIds.add(excerptId);
      }
    }

    if (affectedExcerptIds.size === 0) return false;

    let nextTree = tree;
    let blocksChanged = false;
    let metadataChanged = false;

    for (const excerptId of affectedExcerptIds) {
      const locator = idToLocator.get(excerptId);

      if (!locator) continue;
      nextTree = nextTree.updateByKey(locator, (prev) => {
        const next = projectExcerptRecord(prev);

        if (
          next.status !== prev.status ||
          next.writable !== prev.writable ||
          next.range !== prev.range ||
          !jsonEqual(next.compositeBlocks, prev.compositeBlocks)
        ) {
          blocksChanged = true;
        }
        if (
          next.effectiveLens !== prev.effectiveLens ||
          !jsonEqual(next.sourcePaths, prev.sourcePaths) ||
          !jsonEqual(next.sourceBlockIds, prev.sourceBlockIds)
        ) {
          metadataChanged = true;
        }

        return next;
      });
    }

    tree = nextTree;
    if (blocksChanged && !docReconcileOptions?.deferCompositeSync) {
      reconcileCompositeEditor({
        preserveLiveCaret: docReconcileOptions?.preserveLiveCaret,
      });
    }
    if (
      (blocksChanged || metadataChanged) &&
      !docReconcileOptions?.deferCompositeSync
    ) {
      emitChange();
    }

    return blocksChanged || metadataChanged;
  };

  const flushDeferredDeltas = (
    alreadyReconciled?: ReadonlySet<DocId>
  ): void => {
    if (disposed || (!deferredClearAll && deferredDeltaDocIds.size === 0)) {
      return;
    }
    const clearAll = deferredClearAll;
    const queued = [...deferredDeltaDocIds];

    deferredClearAll = false;
    deferredDeltaDocIds.clear();

    if (clearAll) {
      reconcileDocIds(docToExcerptIds.keys(), {
        fromForeignDelta: true,
        preserveLiveCaret: true,
      });

      return;
    }

    const remaining = alreadyReconciled
      ? queued.filter((id) => !alreadyReconciled.has(id))
      : queued;

    if (remaining.length > 0) {
      reconcileDocIds(remaining, {
        fromForeignDelta: true,
        preserveLiveCaret: true,
      });
    }
  };

  const retainDocRef = (docId: DocId): void => {
    const existing = docPins.get(docId);

    if (existing) {
      existing.refCount += 1;

      return;
    }

    if (!workspaceAlive) return;

    const handle = workspace.doc(docId);
    const releasePin = handle.retain();
    const abortController = new AbortController();
    const entry: DocPinEntry<TSourceEditor> = {
      abortController,
      generation: 1,
      handle,
      refCount: 1,
      releasePin,
      stopHandleSub: () => {},
    };

    entry.stopHandleSub = handle.subscribe(() => {
      if (disposed) return;
      if (docPins.get(docId) !== entry) return;
      if (activeOwnMerge) {
        deferredDeltaDocIds.add(docId);

        return;
      }
      reconcileDocIds([docId], { fromForeignDelta: true });
    });

    docPins.set(docId, entry);

    if (
      autoOpen &&
      handle.status() === 'idle' &&
      autoOpenedDocs.size < maxAutoOpen
    ) {
      autoOpenedDocs.add(docId);
      const gen = entry.generation;

      void workspace
        .open(docId, { signal: abortController.signal })
        .then(() => {
          if (disposed || !workspaceAlive) return;
          const current = docPins.get(docId);

          if (!current || current !== entry || current.generation !== gen) {
            return;
          }
          reconcileDocIds([docId], { fromForeignDelta: false });
        })
        .catch(() => {
          // Expected when removed, disposed, or aborted before hydration settles.
        });
    }
  };

  const releaseDocRef = (docId: DocId): void => {
    const entry = docPins.get(docId);

    if (!entry) return;
    entry.refCount -= 1;
    if (entry.refCount > 0) return;

    entry.generation += 1;
    entry.abortController.abort();
    entry.stopHandleSub();
    entry.releasePin();
    docPins.delete(docId);
    autoOpenedDocs.delete(docId);
  };

  const locateBlockInternal = (
    compositeBlockIndex: number
  ): Readonly<{
    compositeBlockId: string;
    localBlockIndex: number;
    rec: InternalExcerptRecord;
    startBlockIndex: number;
    excerptIndex: number;
  }> | null => {
    if (
      !Number.isSafeInteger(compositeBlockIndex) ||
      compositeBlockIndex < 0 ||
      compositeBlockIndex >= tree.summary.blockCount
    ) {
      return null;
    }

    const hit = tree.seek((acc) => acc.blockCount > compositeBlockIndex);

    if (!hit) return null;

    const startBlockIndex = hit.prefixSummary.blockCount;
    const localBlockIndex = compositeBlockIndex - startBlockIndex;
    const block = hit.item.compositeBlocks[localBlockIndex];

    if (!block) return null;

    return {
      compositeBlockId: getElementId(block) ?? '',
      excerptIndex: hit.index,
      localBlockIndex,
      rec: hit.item,
      startBlockIndex,
    };
  };

  const mapCompositePointToSource = (
    point: Point
  ): MultiBufferPointLocation | null => {
    if (point.path.length < 2 || point.offset < 0) return null;
    const blockIdx = point.path[0];
    const hit = locateBlockInternal(blockIdx);

    if (!hit) return null;

    const {
      compositeBlockId,
      excerptIndex,
      localBlockIndex,
      rec,
      startBlockIndex,
    } = hit;
    const sourcePath = rec.sourcePaths[localBlockIndex];

    if (!sourcePath) return null;

    const blockNode = rec.compositeBlocks[localBlockIndex];

    if (
      !isValidTextPointInChildren([blockNode], {
        offset: point.offset,
        path: [0, ...point.path.slice(1)],
      })
    ) {
      return null;
    }

    const localTailPath = point.path.slice(1);
    const maskStack = rec.lensSnapshot?.elementTextMasks.get(
      rec.sourceBlockIds[localBlockIndex] ?? ''
    );
    const hasMask = Boolean(maskStack && maskStack.length > 0);
    const handleSnap = workspace.doc(rec.docId).snapshot();
    const stripProposeDeletes =
      handleSnap.status === 'ready' &&
      rec.authored?.intent === 'propose' &&
      hasAuthoredRuntime(handleSnap.editor as unknown as Editor);

    let sourcePoint: Point;

    if ((hasMask || stripProposeDeletes) && localTailPath.length === 1) {
      if (handleSnap.status !== 'ready') return null;

      const viewStreamOffset = childPointToStreamOffset(
        blockNode.children,
        localTailPath[0],
        point.offset
      );

      if (viewStreamOffset === null) return null;

      let canonicalOffset = viewStreamOffset;

      if (maskStack && maskStack.length > 0) {
        try {
          canonicalOffset = mapViewOffsetToCanonical(
            maskStack,
            viewStreamOffset,
            'caret'
          );
        } catch {
          return null;
        }
      }

      const sourceDoc = (handleSnap.editor as unknown as Editor).read.value();
      const sourceChildren = rootChildrenOf(sourceDoc, rec.root);
      const sourceBlock = getNodeAtChildren(sourceChildren, sourcePath);

      if (!sourceBlock || !ElementApi.isElement(sourceBlock)) return null;

      const childPoint = stripProposeDeletes
        ? storedLogicalOffsetToChildPoint(sourceBlock.children, canonicalOffset)
        : streamOffsetToChildPoint(sourceBlock.children, canonicalOffset);

      if (!childPoint) return null;

      sourcePoint = {
        offset: childPoint.leafOffset,
        path: [...sourcePath, childPoint.childIndex],
        ...(rec.root !== MAIN_ROOT_KEY ? { root: rec.root } : {}),
      };
    } else {
      sourcePoint = {
        offset: point.offset,
        path: [...sourcePath, ...localTailPath],
        ...(rec.root !== MAIN_ROOT_KEY ? { root: rec.root } : {}),
      };
    }

    return Object.freeze({
      compositeBlockId,
      compositeBlockIndex: blockIdx,
      docId: rec.docId,
      excerpt: toPublicExcerpt(rec, excerptIndex, startBlockIndex),
      localBlockIndex,
      root: rec.root,
      sourceBlockId: rec.sourceBlockIds[localBlockIndex] ?? null,
      sourcePath,
      sourcePoint,
    });
  };

  const mapSourcePointToComposite = (
    excerptId: string,
    sourcePoint: Point
  ): Point | null => {
    const locator = idToLocator.get(excerptId);

    if (!locator) return null;
    const hit = tree.getByKey(locator);

    if (!hit || hit.item.status !== 'ready') return null;

    const rec = hit.item;
    const pointRoot: RootKey = sourcePoint.root ?? MAIN_ROOT_KEY;

    if (pointRoot !== rec.root) return null;

    let matchedLocalIdx = -1;

    for (let i = 0; i < rec.sourcePaths.length; i += 1) {
      const sp = rec.sourcePaths[i];

      if (
        sourcePoint.path.length > sp.length &&
        sp.every((seg, idx) => sourcePoint.path[idx] === seg)
      ) {
        matchedLocalIdx = i;
        break;
      }
    }

    if (matchedLocalIdx === -1) return null;

    const sp = rec.sourcePaths[matchedLocalIdx];
    const tail = sourcePoint.path.slice(sp.length);
    const compositeBlockIndex = hit.prefixSummary.blockCount + matchedLocalIdx;
    const blockNode = rec.compositeBlocks[matchedLocalIdx];
    const maskStack = rec.lensSnapshot?.elementTextMasks.get(
      rec.sourceBlockIds[matchedLocalIdx] ?? ''
    );
    const hasMask = Boolean(maskStack && maskStack.length > 0);
    const handleSnap = workspace.doc(rec.docId).snapshot();
    const stripProposeDeletes =
      handleSnap.status === 'ready' &&
      rec.authored?.intent === 'propose' &&
      hasAuthoredRuntime(handleSnap.editor as unknown as Editor);

    if ((hasMask || stripProposeDeletes) && tail.length === 1) {
      if (handleSnap.status !== 'ready') return null;

      const sourceDoc = (handleSnap.editor as unknown as Editor).read.value();
      const sourceChildren = rootChildrenOf(sourceDoc, rec.root);
      const sourceBlock = getNodeAtChildren(sourceChildren, sp);

      if (!sourceBlock || !ElementApi.isElement(sourceBlock)) return null;

      const canonicalOffset = stripProposeDeletes
        ? storedChildPointToLogicalOffset(
            sourceBlock.children,
            tail[0],
            sourcePoint.offset
          )
        : childPointToStreamOffset(
            sourceBlock.children,
            tail[0],
            sourcePoint.offset
          );

      if (canonicalOffset === null) return null;

      const viewOffset =
        maskStack && maskStack.length > 0
          ? mapCanonicalOffsetToView(maskStack, canonicalOffset)
          : canonicalOffset;

      if (viewOffset === null) return null;

      const childPoint = streamOffsetToChildPoint(
        blockNode.children,
        viewOffset
      );

      if (!childPoint) return null;

      return {
        offset: childPoint.leafOffset,
        path: [compositeBlockIndex, childPoint.childIndex],
      };
    }

    const candidate: Point = {
      offset: sourcePoint.offset,
      path: [compositeBlockIndex, ...tail],
    };

    return isValidTextPointInChildren([blockNode], {
      offset: candidate.offset,
      path: [0, ...tail],
    })
      ? candidate
      : null;
  };

  const applyLocalTextRangeEdit = (
    rec: InternalExcerptRecord,
    stagedDoc: EditorDocumentValue,
    sourceEditor: Editor,
    localRange: Range,
    text: string
  ): DocumentChange => {
    if (!rec.effectiveLens) {
      throw new EditorLensError(
        'confinement-violation',
        `Excerpt "${rec.id}" has no active lens.`
      );
    }

    if (RangeApi.isCollapsed(localRange) && text.length === 0) {
      return DocumentChange.empty;
    }

    const projected = projectDocumentWithLens(
      sourceEditor,
      stagedDoc,
      rec.effectiveLens
    );
    const projectedDoc = projected.document as unknown as EditorDocumentValue;
    const stripProposeDeletes =
      rec.authored?.intent === 'propose' && hasAuthoredRuntime(sourceEditor);
    const projectedRootBlocks = rootChildrenOf(projectedDoc, rec.root)
      .filter((child): child is Element => ElementApi.isElement(child))
      .map((block) =>
        stripProposeDeletes ? stripPendingDeleteLeavesFromNode(block) : block
      );

    if (projectedRootBlocks.length === 0) {
      throw new EditorLensError(
        'hidden-target',
        `Excerpt "${rec.id}" has no visible blocks.`
      );
    }

    const start = RangeApi.start(localRange);
    const end = RangeApi.end(localRange);

    if (
      !isValidTextPointInChildren(projectedRootBlocks, start) ||
      !isValidTextPointInChildren(projectedRootBlocks, end)
    ) {
      throw new EditorLensError(
        'hidden-target',
        `Local range out of bounds for excerpt "${rec.id}".`
      );
    }

    // Preserve the source editor's real main-root content when editing a named root
    // so scratch editor initialization satisfies arbitrary custom main-root schemas.
    const scratchInitialDoc: EditorDocumentValue =
      rec.root === MAIN_ROOT_KEY
        ? { children: cloneJson(projectedRootBlocks) }
        : {
            children: cloneJson(stagedDoc.children),
            roots: {
              [rec.root]: cloneJson(projectedRootBlocks),
            },
          };
    const scratch = createDetachedEditorAt(sourceEditor, scratchInitialDoc);
    let afterRootBlocks: Element[];

    try {
      const rootEditor =
        rec.root === MAIN_ROOT_KEY
          ? scratch
          : (createEditorView(scratch, {
              root: toPublicRoot(rec.root),
            }) as Editor);

      withAuthoredPreLiftedProposal(scratch, () => {
        getEditorRuntime(rootEditor).update(
          (tx) => {
            tx.selection.set({
              anchor: start,
              focus: end,
              kind: 'text',
            });
            if (text.length > 0) {
              tx.text.insert(text);
            } else {
              tx.text.delete();
            }
          },
          { skipCorrections: true, tags: ['history-skip'] }
        );
      });

      afterRootBlocks = rootChildrenOf(scratch.read.value(), rec.root).filter(
        (child): child is Element => ElementApi.isElement(child)
      );
    } catch (error) {
      if (
        error instanceof EditorReadOnlyError ||
        error instanceof EditorLensError
      ) {
        throw error;
      }
      throw new EditorLensError(
        'hidden-target',
        error instanceof Error
          ? error.message
          : `Failed to apply range edit in excerpt "${rec.id}".`
      );
    } finally {
      try {
        scratch.destroy();
      } catch {
        // Ignore scratch teardown errors.
      }
    }

    const beforeProjectedDoc = buildDocWithRootChildren(
      rec.root,
      projectedRootBlocks
    );
    const afterProjectedDoc = buildDocWithRootChildren(
      rec.root,
      afterRootBlocks
    );

    if (jsonEqual(beforeProjectedDoc, afterProjectedDoc)) {
      return DocumentChange.empty;
    }

    const schema = getCompiledEditorSchema(getEditorRuntimeOwner(sourceEditor));
    const localChange = diffProjectedDocuments(
      beforeProjectedDoc,
      afterProjectedDoc,
      schema
    );

    if (localChange.empty) return DocumentChange.empty;

    return liftLensChange({
      ...(rec.authored ? { authored: rec.authored } : {}),
      base: stagedDoc,
      change: localChange,
      editor: sourceEditor,
      lens: rec.effectiveLens,
    });
  };

  const partitionCrossExcerptEdit = (
    range: Range,
    text: string
  ):
    | Readonly<{ edits: readonly MultiBufferRangeEdit[]; ok: true }>
    | Readonly<{ ok: false; refusal: MultiBufferEditRefusal }> => {
    const start = RangeApi.start(range);
    const end = RangeApi.end(range);
    const startBlockIdx = start.path[0];
    const endBlockIdx = end.path[0];
    const startHit = locateBlockInternal(startBlockIdx);
    const endHit = locateBlockInternal(endBlockIdx);

    if (!startHit || !endHit) {
      return {
        ok: false,
        refusal: makeRefusal(
          'invalid-range',
          'Range endpoint does not resolve to an active excerpt.'
        ),
      };
    }

    if (startHit.rec.id === endHit.rec.id) {
      return { edits: [{ range, text }], ok: true };
    }

    const subEdits: MultiBufferRangeEdit[] = [];
    const entries = tree.toArray();
    let blockCursor = 0;

    for (const { item: rec } of entries) {
      const exStart = blockCursor;
      const exEnd = blockCursor + rec.compositeBlocks.length;

      blockCursor = exEnd;
      if (rec.compositeBlocks.length === 0) continue;
      if (exEnd <= startBlockIdx || exStart > endBlockIdx) continue;

      if (rec.id === startHit.rec.id) {
        const lastIdx = exEnd - 1;
        const lastBlock = rec.compositeBlocks.at(-1);
        const lastPt = lastBlock
          ? lastTextPointInElement(lastBlock, [lastIdx])
          : null;

        if (!lastPt) {
          return {
            ok: false,
            refusal: makeRefusal(
              'invalid-range',
              `Cannot resolve trailing boundary of excerpt "${rec.id}".`,
              { docId: rec.docId, excerptId: rec.id }
            ),
          };
        }
        subEdits.push({
          range: { anchor: start, focus: lastPt },
          text,
        });
      } else if (rec.id === endHit.rec.id) {
        const firstPt = firstTextPointInElement(rec.compositeBlocks[0], [
          exStart,
        ]);

        if (!firstPt) {
          return {
            ok: false,
            refusal: makeRefusal(
              'invalid-range',
              `Cannot resolve leading boundary of excerpt "${rec.id}".`,
              { docId: rec.docId, excerptId: rec.id }
            ),
          };
        }
        subEdits.push({
          range: { anchor: firstPt, focus: end },
          text: '',
        });
      } else {
        const firstPt = firstTextPointInElement(rec.compositeBlocks[0], [
          exStart,
        ]);
        const lastBlock = rec.compositeBlocks.at(-1);
        const lastPt = lastBlock
          ? lastTextPointInElement(lastBlock, [exEnd - 1])
          : null;

        if (!firstPt || !lastPt) {
          return {
            ok: false,
            refusal: makeRefusal(
              'invalid-range',
              `Cannot resolve span of middle excerpt "${rec.id}".`,
              { docId: rec.docId, excerptId: rec.id }
            ),
          };
        }
        subEdits.push({
          range: { anchor: firstPt, focus: lastPt },
          text: '',
        });
      }
    }

    return { edits: subEdits, ok: true };
  };

  const replaceRangesImpl = (
    edits: readonly MultiBufferRangeEdit[],
    editOptions?: MultiBufferEditOptions,
    deferCompositeSync = false,
    dryRun = false
  ): MultiBufferEditResult => {
    const refuse = (refusal: MultiBufferEditRefusal): MultiBufferEditRefusal =>
      dryRun ? refusal : notifyRefusal(refusal);

    if (disposed) {
      return refuse(makeRefusal('disposed', 'MultiBuffer has been disposed.'));
    }
    if (tree.summary.blockCount === 0) {
      return refuse(
        makeRefusal('empty-buffer', 'MultiBuffer has no ready blocks to edit.')
      );
    }
    if (edits.length === 0) {
      return Object.freeze({ status: 'unchanged' as const });
    }

    const expandedEdits: MultiBufferRangeEdit[] = [];

    for (const edit of edits) {
      const partitioned = partitionCrossExcerptEdit(edit.range, edit.text);

      if (!partitioned.ok) {
        return refuse(partitioned.refusal);
      }
      for (const sub of partitioned.edits) {
        expandedEdits.push(sub);
      }
    }

    const resolved: CanonicalAnchorRange[] = [];
    const touchedExcerptIds = new Set<string>();

    for (const edit of expandedEdits) {
      const start = RangeApi.start(edit.range);
      const end = RangeApi.end(edit.range);
      const startLoc = mapCompositePointToSource(start);
      const endLoc = mapCompositePointToSource(end);

      if (!startLoc || !endLoc) {
        return refuse(
          makeRefusal(
            'invalid-range',
            'Edit range does not map to a valid visible source position.'
          )
        );
      }
      if (startLoc.excerpt.id !== endLoc.excerpt.id) {
        return refuse(
          makeRefusal(
            'cross-excerpt-boundary',
            'Edit cannot cross excerpt boundaries.'
          )
        );
      }

      const locator = idToLocator.get(startLoc.excerpt.id);
      const hit = locator ? tree.getByKey(locator) : null;

      if (!hit || hit.item.status !== 'ready') {
        return refuse(
          makeRefusal(
            'excerpt-unavailable',
            `Excerpt "${startLoc.excerpt.id}" is not ready.`,
            { docId: startLoc.docId, excerptId: startLoc.excerpt.id }
          )
        );
      }
      if (!hit.item.writable) {
        return refuse(
          makeRefusal('read-only', `Excerpt "${hit.item.id}" is read-only.`, {
            docId: hit.item.docId,
            excerptId: hit.item.id,
          })
        );
      }

      const exStartBlock = hit.prefixSummary.blockCount;
      const localRange: Range = {
        anchor: {
          offset: start.offset,
          path: [start.path[0] - exStartBlock, ...start.path.slice(1)],
        },
        focus: {
          offset: end.offset,
          path: [end.path[0] - exStartBlock, ...end.path.slice(1)],
        },
      };

      resolved.push({
        docId: hit.item.docId,
        excerptId: hit.item.id,
        localRange,
        root: hit.item.root,
        sourceRange: {
          anchor: startLoc.sourcePoint,
          focus: endLoc.sourcePoint,
        },
        text: edit.text,
      });
      touchedExcerptIds.add(hit.item.id);
    }

    const byDocRoot = new Map<string, CanonicalAnchorRange[]>();

    for (const item of resolved) {
      const key = `${item.docId}\0${item.root}`;
      const list = byDocRoot.get(key) ?? [];

      list.push(item);
      byDocRoot.set(key, list);
    }

    for (const group of byDocRoot.values()) {
      const ascending = group
        .slice()
        .sort((a, b) => compareRangesByStart(a.sourceRange, b.sourceRange));

      for (let i = 1; i < ascending.length; i += 1) {
        if (
          rangesOverlap(ascending[i - 1].sourceRange, ascending[i].sourceRange)
        ) {
          const cur = ascending[i];

          return refuse(
            makeRefusal(
              'overlapping-edit',
              `Multiple ranges overlap the same canonical span in document "${cur.docId}".`,
              { docId: cur.docId, excerptId: cur.excerptId }
            )
          );
        }
      }
    }

    const txid = nextTxid(editOptions?.txid);
    const author = editOptions?.author ?? defaultAuthor;
    const origin = editOptions?.origin ?? defaultOrigin;
    const touchedDocIds = new Set<DocId>();
    const branch = workspace.branch();

    try {
      for (const group of byDocRoot.values()) {
        // Strict descending source order keeps earlier offsets stable across sequential lifts.
        const descending = group
          .slice()
          .sort((a, b) => compareRangesByStart(b.sourceRange, a.sourceRange));

        for (const item of descending) {
          const handleSnap = workspace.doc(item.docId).snapshot();

          if (handleSnap.status !== 'ready') {
            return refuse(
              makeRefusal(
                'excerpt-unavailable',
                `Document "${item.docId}" became unavailable.`,
                { docId: item.docId, excerptId: item.excerptId }
              )
            );
          }

          const sourceEditor = handleSnap.editor as unknown as Editor;
          const locator = idToLocator.get(item.excerptId);
          const rec = locator ? tree.getByKey(locator)?.item : null;

          if (!rec || !rec.effectiveLens) {
            return refuse(
              makeRefusal(
                'excerpt-unavailable',
                `Excerpt "${item.excerptId}" is unavailable.`,
                { docId: item.docId, excerptId: item.excerptId }
              )
            );
          }

          const staged = branch.doc(item.docId);
          const stagedValue = (staged as unknown as Editor).read.value();

          let lifted: DocumentChange;

          try {
            lifted = applyLocalTextRangeEdit(
              rec,
              stagedValue,
              sourceEditor,
              item.localRange,
              item.text
            );
          } catch (error) {
            if (error instanceof EditorReadOnlyError) {
              return refuse(
                makeRefusal('read-only', error.message, {
                  docId: item.docId,
                  excerptId: item.excerptId,
                })
              );
            }
            if (error instanceof EditorLensError) {
              return refuse(
                makeRefusal('lens-denied', error.message, {
                  docId: item.docId,
                  excerptId: item.excerptId,
                  lensCode: error.code,
                })
              );
            }
            throw error;
          }

          if (!lifted.empty) {
            const stagedEditor = staged as unknown as Editor;

            if (rec.authored?.intent === 'propose') {
              withAuthoredPreLiftedProposal(stagedEditor, () => {
                stagedEditor.update((tx) => {
                  tx.changes.apply(lifted);
                });
              });
            } else {
              stagedEditor.update((tx) => {
                tx.changes.apply(lifted);
              });
            }
            touchedDocIds.add(item.docId);
          }
        }
      }

      if (touchedDocIds.size === 0) {
        return Object.freeze({ status: 'unchanged' as const });
      }

      if (dryRun) {
        const preview = branch.merge({
          ...(author !== undefined ? { author } : {}),
          dryRun: true,
          origin,
          txid,
        });

        if (preview.status === 'unchanged') {
          return Object.freeze({ status: 'unchanged' as const });
        }
        if (preview.status === 'conflict') {
          return refuse(
            makeRefusal(
              'branch-conflict',
              `WorkspaceBranch merge conflicted on ${preview.conflicts.length} document(s).`,
              { docId: preview.conflicts[0].docId }
            )
          );
        }
        if (preview.status === 'blocked') {
          return refuse(
            makeRefusal('branch-blocked', preview.message, {
              ...(preview.docId !== undefined ? { docId: preview.docId } : {}),
            })
          );
        }

        return Object.freeze({
          docIds: Object.freeze([...touchedDocIds]),
          excerptIds: Object.freeze([...touchedExcerptIds]),
          status: 'committed' as const,
          txid,
        });
      }

      activeOwnMerge = true;
      let merged;

      try {
        merged = branch.merge({
          ...(author !== undefined ? { author } : {}),
          origin,
          txid,
        });
      } finally {
        activeOwnMerge = false;
      }

      if (merged.status === 'unchanged') {
        flushDeferredDeltas();

        return Object.freeze({ status: 'unchanged' as const });
      }
      if (merged.status === 'conflict') {
        flushDeferredDeltas();

        return refuse(
          makeRefusal(
            'branch-conflict',
            `WorkspaceBranch merge conflicted on ${merged.conflicts.length} document(s).`,
            { docId: merged.conflicts[0].docId }
          )
        );
      }
      if (merged.status === 'blocked') {
        flushDeferredDeltas();

        return refuse(
          makeRefusal('branch-blocked', merged.message, {
            ...(merged.docId !== undefined ? { docId: merged.docId } : {}),
          })
        );
      }

      reconcileDocIds(touchedDocIds, {
        deferCompositeSync,
        fromForeignDelta: false,
        preserveLiveCaret: false,
      });
      flushDeferredDeltas(touchedDocIds);

      return Object.freeze({
        docIds: Object.freeze([...touchedDocIds]),
        excerptIds: Object.freeze([...touchedExcerptIds]),
        status: 'committed' as const,
        txid,
      });
    } finally {
      branch.destroy();
    }
  };

  const remapV4PlaceForExcerpt = (
    place: V4Place,
    rec: InternalExcerptRecord,
    exStartBlock: number,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): V4Place => {
    if ('root' in place) {
      return {
        index: Math.max(0, place.index - exStartBlock),
        root: place.root === MAIN_ROOT_KEY ? rec.root : place.root,
      };
    }

    const mappedId = mapCompositeIdToSource(
      rec,
      place.id,
      newIdMap,
      existingSourceIds
    );

    if ('offset' in place) {
      return { id: mappedId, offset: place.offset };
    }

    return { id: mappedId, index: place.index };
  };

  const resolveStepOwnerExcerptIds = (
    steps: readonly V4Step[],
    beforeDoc: EditorDocumentValue,
    commandOwnerExcerptId?: string
  ): Readonly<{
    boundaryError: boolean;
    excerptIds: Set<string>;
  }> => {
    const excerptIds = new Set<string>();
    let boundaryError = false;

    const addId = (id: string): void => {
      const owner = compositeIdOwner.get(id);

      if (owner) excerptIds.add(owner.excerptId);
    };

    const addPlace = (place: V4Place): void => {
      if ('id' in place) {
        addId(place.id);

        return;
      }

      const idx = place.index;
      const rightHit = locateBlockInternal(idx);
      const leftHit = idx > 0 ? locateBlockInternal(idx - 1) : null;

      if (commandOwnerExcerptId) {
        const atBoundary =
          rightHit === null ||
          leftHit === null ||
          rightHit.rec.id !== leftHit.rec.id;

        if (
          atBoundary &&
          (rightHit?.rec.id === commandOwnerExcerptId ||
            leftHit?.rec.id === commandOwnerExcerptId)
        ) {
          excerptIds.add(commandOwnerExcerptId);

          return;
        }
      }

      const hit = rightHit ?? leftHit;

      if (hit) excerptIds.add(hit.rec.id);
    };

    for (const step of steps) {
      switch (step.op) {
        case 'join_nodes': {
          const srcOwner = compositeIdOwner.get(step.source);
          const tgtOwner = compositeIdOwner.get(step.target);

          if (srcOwner) excerptIds.add(srcOwner.excerptId);
          if (tgtOwner) excerptIds.add(tgtOwner.excerptId);
          if (
            srcOwner &&
            tgtOwner &&
            srcOwner.excerptId !== tgtOwner.excerptId
          ) {
            boundaryError = true;
          }
          break;
        }
        case 'split_node': {
          addId(step.id);
          break;
        }
        case 'insert_node': {
          addPlace(step.to);
          break;
        }
        case 'move_node': {
          addId(step.id);
          addPlace(step.to);
          break;
        }
        case 'remove_node':
        case 'set_props': {
          addId(step.id);
          break;
        }
        case 'insert_text':
        case 'delete_text':
        case 'format_text':
        case 'wrap_inline': {
          addId(step.target);
          break;
        }
        case 'unwrap_inline': {
          addId(step.id);
          addId(step.parent);
          break;
        }
        default: {
          if (commandOwnerExcerptId) {
            excerptIds.add(commandOwnerExcerptId);
          } else if (beforeDoc.children.length > 0) {
            const sel = compositeEditor.read.selection();

            if (sel && RangeApi.isRange(sel)) {
              const hit = locateBlockInternal(sel.anchor.path[0]);

              if (hit) excerptIds.add(hit.rec.id);
            }
          }
          break;
        }
      }
    }

    return { boundaryError, excerptIds };
  };

  const remapV4StepsForExcerpt = (
    steps: readonly V4Step[],
    rec: InternalExcerptRecord,
    exStartBlock: number,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): V4Step[] =>
    steps.map((step): V4Step => {
      switch (step.op) {
        case 'insert_text':
        case 'delete_text':
        case 'format_text': {
          return {
            ...step,
            target: mapCompositeIdToSource(
              rec,
              step.target,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'set_props':
        case 'remove_node': {
          return {
            ...step,
            id: mapCompositeIdToSource(
              rec,
              step.id,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'unwrap_inline': {
          return {
            ...step,
            id: mapCompositeIdToSource(
              rec,
              step.id,
              newIdMap,
              existingSourceIds
            ),
            parent: mapCompositeIdToSource(
              rec,
              step.parent,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'split_node': {
          return {
            ...step,
            id: mapCompositeIdToSource(
              rec,
              step.id,
              newIdMap,
              existingSourceIds
            ),
            newId: mapCompositeIdToSource(
              rec,
              step.newId,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'join_nodes': {
          return {
            ...step,
            source: mapCompositeIdToSource(
              rec,
              step.source,
              newIdMap,
              existingSourceIds
            ),
            target: mapCompositeIdToSource(
              rec,
              step.target,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'insert_node': {
          return {
            ...step,
            node: remapNodeCompositeToSource(
              rec,
              step.node as unknown as Descendant,
              newIdMap,
              existingSourceIds
            ) as unknown as JsonElementNode,
            to: remapV4PlaceForExcerpt(
              step.to,
              rec,
              exStartBlock,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'move_node': {
          return {
            ...step,
            id: mapCompositeIdToSource(
              rec,
              step.id,
              newIdMap,
              existingSourceIds
            ),
            to: remapV4PlaceForExcerpt(
              step.to,
              rec,
              exStartBlock,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'wrap_inline': {
          return {
            ...step,
            node: remapNodeCompositeToSource(
              rec,
              step.node as unknown as Descendant,
              newIdMap,
              existingSourceIds
            ) as unknown as JsonElementNode,
            target: mapCompositeIdToSource(
              rec,
              step.target,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        default: {
          return step;
        }
      }
    });

  const isCollapsedAtExcerptBoundary = (
    selection: Range,
    direction: 'backward' | 'forward',
    draftChildren: readonly Descendant[]
  ): MultiBufferEditRefusal | null => {
    if (!RangeApi.isCollapsed(selection)) return null;
    const pt = selection.anchor;
    const blockIdx = pt.path[0];

    if (
      blockIdx === undefined ||
      blockIdx < 0 ||
      blockIdx >= draftChildren.length
    ) {
      return null;
    }

    const curBlock = draftChildren[blockIdx];

    if (!curBlock || !ElementApi.isElement(curBlock)) return null;

    const ownerOfBlock = (node: Descendant | undefined): string | null => {
      if (!node || !ElementApi.isElement(node)) return null;
      const id = getElementId(node);

      return id ? (compositeIdOwner.get(id)?.excerptId ?? null) : null;
    };

    const curExcerptId = ownerOfBlock(curBlock);

    if (!curExcerptId) return null;

    const curLocator = idToLocator.get(curExcerptId);
    const curHit = curLocator ? tree.getByKey(curLocator) : null;

    if (!curHit) return null;

    if (direction === 'backward' && blockIdx > 0) {
      const prevExcerptId = ownerOfBlock(draftChildren[blockIdx - 1]);

      if (prevExcerptId && prevExcerptId !== curExcerptId) {
        const startPt = firstTextPointInElement(curBlock, [blockIdx]);

        if (startPt && PointApi.equals(pt, startPt)) {
          return makeRefusal(
            'cross-excerpt-boundary',
            `Cannot delete backward across leading boundary of excerpt "${curHit.item.id}".`,
            { docId: curHit.item.docId, excerptId: curHit.item.id }
          );
        }
      }
    }

    if (direction === 'forward' && blockIdx + 1 < draftChildren.length) {
      const nextExcerptId = ownerOfBlock(draftChildren[blockIdx + 1]);

      if (nextExcerptId && nextExcerptId !== curExcerptId) {
        const endPt = lastTextPointInElement(curBlock, [blockIdx]);

        if (endPt && PointApi.equals(pt, endPt)) {
          return makeRefusal(
            'cross-excerpt-boundary',
            `Cannot delete forward across trailing boundary of excerpt "${curHit.item.id}".`,
            { docId: curHit.item.docId, excerptId: curHit.item.id }
          );
        }
      }
    }

    return null;
  };

  const spansMultipleExcerpts = (range: Range): boolean => {
    const startHit = locateBlockInternal(RangeApi.start(range).path[0] ?? -1);
    const endHit = locateBlockInternal(RangeApi.end(range).path[0] ?? -1);

    return Boolean(startHit && endHit && startHit.rec.id !== endHit.rec.id);
  };

  const withCommandOwner = (
    state: {
      transaction: (fn: (tx: any) => void) => any;
    },
    selection: Range | null,
    next: {
      (): any;
      after: (prefix: any) => any;
    }
  ) => {
    if (selection) {
      const anchorPt = RangeApi.start(selection);
      const hit = locateBlockInternal(anchorPt.path[0] ?? -1);

      if (hit) {
        const prefix = state.transaction((tx) => {
          tx.annotations.set(COMMAND_OWNER_ANNOTATION, hit.rec.id);
        });

        return next.after(prefix);
      }
    }

    return next();
  };

  const clampCompositePoint = (
    blocks: readonly Element[],
    point: Point
  ): Point | null => {
    if (blocks.length === 0) return null;
    if (isValidTextPointInChildren(blocks, point)) return point;

    const blockIdx = Math.max(
      0,
      Math.min(blocks.length - 1, point.path[0] ?? 0)
    );
    const block = blocks[blockIdx];
    const targetNode = getNodeAtChildren(blocks, [
      blockIdx,
      ...point.path.slice(1),
    ]);

    if (targetNode && TextApi.isText(targetNode)) {
      return {
        offset: Math.max(0, Math.min(targetNode.text.length, point.offset)),
        path: [blockIdx, ...point.path.slice(1)],
      };
    }

    return (
      firstTextPointInElement(block, [blockIdx]) ??
      lastTextPointInElement(block, [blockIdx])
    );
  };

  const computePostEditCarets = (
    currentChildren: readonly Descendant[],
    edits: readonly MultiBufferRangeEdit[]
  ): ReadonlyArray<
    Readonly<{
      blockStreamOffset: number | null;
      excerptId: string;
      localBlockIndex: number;
      nextOffset: number;
      sourceBlockId: string | null;
      tailPath: Path;
    }>
  > => {
    const descriptors = edits.map((edit, idx) => {
      const start = RangeApi.start(edit.range);
      const end = RangeApi.end(edit.range);
      const startLoc = mapCompositePointToSource(start);
      const endLoc = mapCompositePointToSource(end);
      const startBlock = currentChildren[start.path[0]];
      const endBlock = currentChildren[end.path[0]];
      const sameCompositeBlock =
        start.path[0] === end.path[0] &&
        start.path.length === 2 &&
        end.path.length === 2 &&
        startBlock !== undefined &&
        ElementApi.isElement(startBlock) &&
        endBlock !== undefined &&
        ElementApi.isElement(endBlock);
      const startStreamOffset =
        start.path.length === 2 &&
        startBlock !== undefined &&
        ElementApi.isElement(startBlock)
          ? childPointToStreamOffset(
              startBlock.children,
              start.path[1],
              start.offset
            )
          : null;
      const endStreamOffset =
        sameCompositeBlock && ElementApi.isElement(endBlock)
          ? childPointToStreamOffset(endBlock.children, end.path[1], end.offset)
          : null;
      const sourceBlockKey =
        startLoc && startLoc.sourceBlockId !== null
          ? `${startLoc.docId}\0${startLoc.root}\0${startLoc.sourceBlockId}`
          : '';
      const sameSourceBlock = Boolean(
        startLoc &&
        endLoc &&
        startLoc.docId === endLoc.docId &&
        startLoc.root === endLoc.root &&
        startLoc.sourceBlockId !== null &&
        startLoc.sourceBlockId === endLoc.sourceBlockId
      );

      return {
        endStreamOffset,
        excerptId: startLoc?.excerpt.id ?? '',
        idx,
        localBlockIndex: startLoc?.localBlockIndex ?? 0,
        sameSourceBlock,
        sourceBlockId: startLoc?.sourceBlockId ?? null,
        sourceBlockKey,
        sourceStartOffset: startStreamOffset ?? start.offset,
        startOffset: start.offset,
        startStreamOffset,
        tailPath: start.path.slice(1),
        textLength: edit.text.length,
      };
    });

    const sorted = descriptors.slice().sort((a, b) => {
      if (a.sourceBlockKey !== b.sourceBlockKey) {
        return a.sourceBlockKey < b.sourceBlockKey ? -1 : 1;
      }

      return a.sourceStartOffset - b.sourceStartOffset;
    });

    const deltaByBlock = new Map<string, number>();
    const results = new Array<
      Readonly<{
        blockStreamOffset: number | null;
        excerptId: string;
        localBlockIndex: number;
        nextOffset: number;
        sourceBlockId: string | null;
        tailPath: Path;
      }>
    >(descriptors.length);

    for (const d of sorted) {
      const priorDelta =
        d.sourceBlockKey.length > 0
          ? (deltaByBlock.get(d.sourceBlockKey) ?? 0)
          : 0;
      const nextStreamOffset =
        d.startStreamOffset !== null
          ? Math.max(0, d.startStreamOffset + priorDelta + d.textLength)
          : null;
      const nextOffset = Math.max(0, d.startOffset + priorDelta + d.textLength);

      results[d.idx] = {
        blockStreamOffset: nextStreamOffset,
        excerptId: d.excerptId,
        localBlockIndex: d.localBlockIndex,
        nextOffset,
        sourceBlockId: d.sourceBlockId,
        tailPath: d.tailPath,
      };

      if (
        d.sourceBlockKey.length > 0 &&
        d.sameSourceBlock &&
        d.startStreamOffset !== null &&
        d.endStreamOffset !== null
      ) {
        const deletedLen = Math.max(0, d.endStreamOffset - d.startStreamOffset);

        deltaByBlock.set(
          d.sourceBlockKey,
          priorDelta + d.textLength - deletedLen
        );
      }
    }

    return results;
  };

  const runAroundReplaceRanges = (
    state: {
      transaction: (fn: (tx: any) => void) => any;
      value: () => EditorDocumentValue;
    },
    edits: readonly MultiBufferRangeEdit[],
    isMultiCursor: boolean
  ) => {
    const dryRun = isEditorDryRun(compositeEditor);

    if (dryRun) {
      const preview = replaceRangesImpl(edits, undefined, true, true);

      if (preview.status !== 'committed') return false;

      return state.transaction((tx) => {
        tx.annotations.set(AROUND_RECONCILE_ANNOTATION, true);
      });
    }

    const currentChildren = state.value().children;
    const prevPrimaryIndex = multiSelection?.primaryIndex ?? 0;
    const plannedCarets = computePostEditCarets(currentChildren, edits);
    const result = replaceRangesImpl(edits, undefined, true, false);

    if (result.status !== 'committed') return false;

    const nextBlocks = buildCompositeChildren();
    const remappedRanges: Range[] = [];

    for (const caret of plannedCarets) {
      const locator = idToLocator.get(caret.excerptId);
      const hit = locator ? tree.getByKey(locator) : null;

      if (!hit || hit.item.compositeBlocks.length === 0) continue;

      const resolvedById =
        caret.sourceBlockId !== null
          ? hit.item.sourceBlockIds.indexOf(caret.sourceBlockId)
          : -1;
      const localIdx =
        resolvedById !== -1
          ? resolvedById
          : Math.min(
              caret.localBlockIndex,
              hit.item.compositeBlocks.length - 1
            );
      const compBlockIdx = hit.prefixSummary.blockCount + localIdx;
      const targetBlock = nextBlocks[compBlockIdx];
      let targetPoint: Point | null = null;

      if (caret.blockStreamOffset !== null && targetBlock) {
        const mapped = streamOffsetToChildPoint(
          targetBlock.children,
          caret.blockStreamOffset
        );

        if (mapped) {
          targetPoint = {
            offset: mapped.leafOffset,
            path: [compBlockIdx, mapped.childIndex],
          };
        }
      }

      const clamped =
        targetPoint && isValidTextPointInChildren(nextBlocks, targetPoint)
          ? targetPoint
          : clampCompositePoint(nextBlocks, {
              offset: caret.nextOffset,
              path: [compBlockIdx, ...caret.tailPath],
            });

      if (clamped) {
        remappedRanges.push({ anchor: clamped, focus: clamped });
      }
    }

    const clampedPrimaryIdx =
      remappedRanges.length > 0
        ? Math.max(0, Math.min(remappedRanges.length - 1, prevPrimaryIndex))
        : 0;
    const primaryRange = remappedRanges[clampedPrimaryIdx] ?? null;

    pendingAroundSelection =
      remappedRanges.length > 0
        ? Object.freeze({
            primaryIndex: isMultiCursor ? clampedPrimaryIdx : 0,
            ranges: Object.freeze(
              (isMultiCursor ? remappedRanges : [remappedRanges[0]]) as [
                Range,
                ...Range[],
              ]
            ),
          })
        : null;

    return state.transaction((tx) => {
      tx.tags.add('history-skip');
      tx.annotations.set(AROUND_RECONCILE_ANNOTATION, true);
      applyCompositeDiffToTx(tx, currentChildren, nextBlocks, primaryRange);
    });
  };

  const rejectAroundUnavailable = (dryRun: boolean): boolean => {
    if (disposed) {
      if (!dryRun) {
        notifyRefusal(
          makeRefusal('disposed', 'MultiBuffer has been disposed.')
        );
      }

      return true;
    }
    if (tree.summary.blockCount === 0) {
      if (!dryRun) {
        notifyRefusal(
          makeRefusal(
            'empty-buffer',
            'MultiBuffer has no ready blocks to edit.'
          )
        );
      }

      return true;
    }

    return false;
  };

  const buildMultiCursorDeleteRange = (
    children: readonly Descendant[],
    pt: Point,
    direction: 'backward' | 'forward'
  ): Range | null => {
    const hit = locateBlockInternal(pt.path[0] ?? -1);

    if (!hit) return null;

    const leaf = getNodeAtChildren(children, pt.path);

    if (!leaf || !TextApi.isText(leaf)) return null;

    if (direction === 'backward' && pt.offset > 0) {
      return {
        anchor: {
          offset: stepUtf16Backward(leaf.text, pt.offset),
          path: pt.path,
        },
        focus: pt,
      };
    }
    if (direction === 'forward' && pt.offset < leaf.text.length) {
      return {
        anchor: pt,
        focus: {
          offset: stepUtf16Forward(leaf.text, pt.offset),
          path: pt.path,
        },
      };
    }

    const exStart = hit.startBlockIndex;
    const exEnd = exStart + hit.rec.compositeBlocks.length;
    const allLeaves: Array<Readonly<{ length: number; path: Path }>> = [];

    for (let b = exStart; b < exEnd; b += 1) {
      const block = children[b];

      if (block && ElementApi.isElement(block)) {
        collectTextPointsInElement(block, [b], allLeaves);
      }
    }

    const curIdx = allLeaves.findIndex((entry) =>
      PathApi.equals(entry.path, pt.path)
    );

    if (curIdx === -1) return null;

    if (direction === 'backward' && curIdx > 0) {
      const prevLeafEntry = allLeaves[curIdx - 1];
      const prevLeafNode = getNodeAtChildren(children, prevLeafEntry.path);
      const prevText =
        prevLeafNode && TextApi.isText(prevLeafNode) ? prevLeafNode.text : '';
      const sameBlock = prevLeafEntry.path[0] === pt.path[0];

      return {
        anchor: {
          offset:
            sameBlock && prevLeafEntry.length > 0
              ? stepUtf16Backward(prevText, prevLeafEntry.length)
              : prevLeafEntry.length,
          path: prevLeafEntry.path,
        },
        focus: pt,
      };
    }
    if (direction === 'forward' && curIdx + 1 < allLeaves.length) {
      const nextLeafEntry = allLeaves[curIdx + 1];
      const nextLeafNode = getNodeAtChildren(children, nextLeafEntry.path);
      const nextText =
        nextLeafNode && TextApi.isText(nextLeafNode) ? nextLeafNode.text : '';
      const sameBlock = nextLeafEntry.path[0] === pt.path[0];

      return {
        anchor: pt,
        focus: {
          offset:
            sameBlock && nextLeafEntry.length > 0
              ? stepUtf16Forward(nextText, 0)
              : 0,
          path: nextLeafEntry.path,
        },
      };
    }

    return null;
  };

  const multiBufferPlugin = definePlugin('workspaceMultiBuffer', {
    activate() {
      pluginInstalled = true;
    },
    commands: ({ around }) => [
      around(editorCommands.delete, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        if (multiSelection && multiSelection.ranges.length > 1) {
          const edits: MultiBufferRangeEdit[] = [];
          const { children } = state.value();

          for (const range of multiSelection.ranges) {
            if (RangeApi.isExpanded(range)) {
              edits.push({ range, text: '' });
            } else {
              const boundary = isCollapsedAtExcerptBoundary(
                range,
                input.direction,
                children
              );

              if (boundary) {
                if (!dryRun) notifyRefusal(boundary);

                return false;
              }
              const deleteRange = buildMultiCursorDeleteRange(
                children,
                range.anchor,
                input.direction
              );

              if (deleteRange) {
                edits.push({ range: deleteRange, text: '' });
              }
            }
          }
          if (edits.length > 0) {
            return runAroundReplaceRanges(state, edits, true);
          }

          return false;
        }

        const sel = state.selection();

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            return runAroundReplaceRanges(
              state,
              [{ range: sel, text: '' }],
              false
            );
          }
          const boundary = isCollapsedAtExcerptBoundary(
            sel,
            input.direction,
            state.value().children
          );

          if (boundary) {
            if (!dryRun) notifyRefusal(boundary);

            return false;
          }

          return withCommandOwner(state, sel, next);
        }

        return next();
      }),
      around(editorCommands.deleteSlice, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = state.selection();
        const explicitAt = input.at;
        const target =
          explicitAt && RangeApi.isRange(explicitAt)
            ? explicitAt
            : sel && RangeApi.isRange(sel)
              ? sel
              : null;

        if (
          target &&
          RangeApi.isExpanded(target) &&
          spansMultipleExcerpts(target)
        ) {
          return runAroundReplaceRanges(
            state,
            [{ range: target, text: '' }],
            false
          );
        }

        return withCommandOwner(
          state,
          explicitAt === undefined ? target : null,
          next
        );
      }),
      around(editorCommands.insertText, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const explicitAt = input.options?.at;

        if (
          explicitAt === undefined &&
          multiSelection &&
          multiSelection.ranges.length > 1
        ) {
          return runAroundReplaceRanges(
            state,
            multiSelection.ranges.map((range) => ({
              range,
              text: input.text,
            })),
            true
          );
        }

        const sel = state.selection();
        const target =
          explicitAt && RangeApi.isRange(explicitAt)
            ? explicitAt
            : explicitAt === undefined && sel && RangeApi.isRange(sel)
              ? sel
              : null;

        if (
          target &&
          RangeApi.isExpanded(target) &&
          spansMultipleExcerpts(target)
        ) {
          return runAroundReplaceRanges(
            state,
            [{ range: target, text: input.text }],
            false
          );
        }

        return withCommandOwner(
          state,
          explicitAt === undefined ? target : null,
          next
        );
      }),
      around(editorCommands.insertBreak, ({ next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = state.selection();

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            if (!dryRun) {
              notifyRefusal(
                makeRefusal(
                  'cross-excerpt-boundary',
                  'Cannot split across excerpt boundaries.'
                )
              );
            }

            return false;
          }

          return withCommandOwner(state, sel, next);
        }

        return next();
      }),
      around(editorCommands.insertSoftBreak, ({ next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        if (multiSelection && multiSelection.ranges.length > 1) {
          return runAroundReplaceRanges(
            state,
            multiSelection.ranges.map((range) => ({
              range,
              text: '\n',
            })),
            true
          );
        }

        const sel = state.selection();

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            return runAroundReplaceRanges(
              state,
              [{ range: sel, text: '\n' }],
              false
            );
          }

          return withCommandOwner(state, sel, next);
        }

        return next();
      }),
      around(editorCommands.replaceSlice, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const explicitAt = input.options?.at;
        const sel = state.selection();
        const target =
          explicitAt && RangeApi.isRange(explicitAt)
            ? explicitAt
            : explicitAt === undefined && sel && RangeApi.isRange(sel)
              ? sel
              : null;

        if (
          target &&
          RangeApi.isExpanded(target) &&
          spansMultipleExcerpts(target)
        ) {
          if (!dryRun) {
            notifyRefusal(
              makeRefusal(
                'cross-excerpt-boundary',
                'Cannot replace a slice spanning multiple excerpts.'
              )
            );
          }

          return false;
        }

        return withCommandOwner(
          state,
          explicitAt === undefined ? target : null,
          next
        );
      }),
      around(editorCommands.insertNodes, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        if (input.options?.at !== undefined) return next();

        const sel = state.selection();

        return withCommandOwner(
          state,
          sel && RangeApi.isRange(sel) ? sel : null,
          next
        );
      }),
      around(editorCommands.removeNodes, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        if (input.options?.at !== undefined) return next();

        const sel = state.selection();

        return withCommandOwner(
          state,
          sel && RangeApi.isRange(sel) ? sel : null,
          next
        );
      }),
    ],
  });

  const mapWorkspaceUndoResult = (
    result: Awaited<ReturnType<WorkspaceUndoManager['undo']>>
  ) => {
    switch (result.status) {
      case 'applied': {
        return Object.freeze({ status: 'applied' as const });
      }
      case 'empty': {
        return Object.freeze({ status: 'empty' as const });
      }
      case 'busy': {
        return Object.freeze({ status: 'busy' as const });
      }
      case 'blocked': {
        return Object.freeze({
          reason: 'workspace-undo-blocked',
          status: 'blocked' as const,
        });
      }
      default: {
        return Object.freeze({ status: 'failed' as const });
      }
    }
  };

  const bridgePlugins: PluginInput[] = [multiBufferPlugin];

  if (undoManager) {
    bridgePlugins.push(
      definePlugin('history', {
        api: () => ({
          canRedo: () => !disposed && undoManager.canRedo(),
          canUndo: () => !disposed && undoManager.canUndo(),
          redo: () => {
            if (disposed || !undoManager.canRedo()) {
              return Object.freeze({ status: 'empty' as const });
            }

            return Object.freeze({
              settled: undoManager.redo().then(mapWorkspaceUndoResult),
              status: 'pending' as const,
            });
          },
          undo: () => {
            if (disposed || !undoManager.canUndo()) {
              return Object.freeze({ status: 'empty' as const });
            }

            return Object.freeze({
              settled: undoManager.undo().then(mapWorkspaceUndoResult),
              status: 'pending' as const,
            });
          },
        }),
      })
    );
  }

  let compositeEditor: TCompositeEditor;

  try {
    compositeEditor = (
      options.createEditor
        ? options.createEditor({ plugins: Object.freeze(bridgePlugins) })
        : createEditor({ plugins: bridgePlugins })
    ) as TCompositeEditor;
  } catch (error) {
    if (
      undoManager &&
      error instanceof Error &&
      error.message.includes('plugin "history"')
    ) {
      throw new WorkspaceError(
        'invalid-shape',
        'MultiBuffer composite editor must not install HistoryPlugin; pass options.undoManager (WorkspaceUndoManager) instead.'
      );
    }
    throw error;
  }

  if (!pluginInstalled) {
    throw new WorkspaceError(
      'invalid-shape',
      'CreateMultiBufferOptions.createEditor must include context.plugins in createEditor({ plugins: [...plugins, ...] }).'
    );
  }

  if (peekOwnerStore(compositeEditor)?.historyRuntime) {
    throw new WorkspaceError(
      'invalid-shape',
      'MultiBuffer composite editor must not install HistoryPlugin; pass options.undoManager (WorkspaceUndoManager) instead.'
    );
  }

  // Resolve excerpt ownership from live draft block IDs so compound transactions
  // that shift indices (remove + merge, or split + merge) check real draft boundaries.
  const resolveDraftBlockExcerptId = (blockIdx: number): string | null => {
    if (blockIdx < 0) return null;
    const draftChildren = getChildList(compositeEditor);
    const block = draftChildren.at(blockIdx);
    const id =
      block && ElementApi.isElement(block) ? getElementId(block) : null;

    return id ? (compositeIdOwner.get(id)?.excerptId ?? null) : null;
  };

  // Enforce cross-excerpt merge refusal directly inside mergeNodes and collapsed
  // empty-block delete fast-paths before removesPrev can delete another excerpt's block.
  const stopMergeGuard = registerEditorMergeBoundaryGuard(
    compositeEditor,
    (prevPath, nextPath) => {
      if (reconcilingComposite) return;
      const prevExcerptId = resolveDraftBlockExcerptId(prevPath[0] ?? -1);
      const nextExcerptId = resolveDraftBlockExcerptId(nextPath[0] ?? -1);

      if (prevExcerptId && nextExcerptId && prevExcerptId !== nextExcerptId) {
        const nextLocator = idToLocator.get(nextExcerptId);
        const nextHit = nextLocator ? tree.getByKey(nextLocator) : null;
        const refusal = makeRefusal(
          'cross-excerpt-boundary',
          `Cannot merge across excerpt boundary between "${prevExcerptId}" and "${nextExcerptId}".`,
          {
            ...(nextHit ? { docId: nextHit.item.docId } : {}),
            excerptId: nextExcerptId,
          }
        );

        if (!isEditorDryRun(compositeEditor)) {
          notifyRefusal(refusal);
        }
        throw new EditorRefusalError(refusal, refusal.message);
      }
    }
  );

  // Validate dry-run editor.can() probes against MultiBuffer admission rules
  // without mutating Workspace docs or emitting onEditRefused.
  const stopAdmissionCheck = registerEditorAdmissionCheck(
    compositeEditor,
    (ctx) => {
      if (!isEditorDryRun(compositeEditor) || reconcilingComposite) return;
      if (ctx.commit.annotations[AROUND_RECONCILE_ANNOTATION.key] === true) {
        return;
      }
      if (ctx.change.empty) return;

      if (disposed) {
        const refusal = makeRefusal(
          'disposed',
          'MultiBuffer has been disposed.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }
      if (tree.summary.blockCount === 0) {
        const refusal = makeRefusal(
          'empty-buffer',
          'MultiBuffer has no ready blocks to edit.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const steps = getV4Steps(ctx.change);

      if (!steps) {
        const refusal = makeRefusal(
          'invalid-range',
          'Direct edit could not be represented as V4 steps.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const commandOwnerId = ctx.commit.annotations[
        COMMAND_OWNER_ANNOTATION.key
      ] as string | undefined;
      const { boundaryError, excerptIds } = resolveStepOwnerExcerptIds(
        steps,
        ctx.before,
        commandOwnerId
      );

      if (boundaryError || excerptIds.size > 1) {
        const refusal = makeRefusal(
          'cross-excerpt-boundary',
          'Direct edit cannot cross or join across excerpt boundaries.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }
      if (excerptIds.size === 0) {
        const refusal = makeRefusal(
          'invalid-range',
          'Edit target does not resolve to any excerpt.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const [excerptId] = excerptIds;
      const locator = idToLocator.get(excerptId);
      const hit = locator ? tree.getByKey(locator) : null;
      const effectiveLens = hit?.item.effectiveLens ?? null;

      if (!hit || hit.item.status !== 'ready' || !effectiveLens) {
        const refusal = makeRefusal(
          'excerpt-unavailable',
          `Excerpt "${excerptId}" is not ready.`
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const rec = hit.item;

      if (!rec.writable) {
        const refusal = makeRefusal(
          'read-only',
          `Excerpt "${rec.id}" is read-only.`,
          { docId: rec.docId, excerptId: rec.id }
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const handleSnap = workspace.doc(rec.docId).snapshot();

      if (handleSnap.status !== 'ready') {
        const refusal = makeRefusal(
          'excerpt-unavailable',
          `Document "${rec.docId}" is not ready.`,
          { docId: rec.docId, excerptId: rec.id }
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const sourceEditor = handleSnap.editor as unknown as Editor;
      const baseDoc = sourceEditor.read.value();
      const existingSourceIds = collectAllIdsInDoc(baseDoc);
      const newIdMap = new Map<string, string>();
      const remappedSteps = remapV4StepsForExcerpt(
        steps,
        rec,
        hit.prefixSummary.blockCount,
        newIdMap,
        existingSourceIds
      );
      const localChange = createV4DocumentChange(remappedSteps);

      if (localChange.empty) return;

      let lifted: DocumentChange;

      try {
        lifted = liftLensChange({
          ...(rec.authored ? { authored: rec.authored } : {}),
          base: baseDoc,
          change: localChange,
          editor: sourceEditor,
          lens: effectiveLens,
        });
      } catch (error) {
        if (error instanceof EditorReadOnlyError) {
          const refusal = makeRefusal('read-only', error.message, {
            docId: rec.docId,
            excerptId: rec.id,
          });

          throw new EditorRefusalError(refusal, refusal.message);
        }
        if (error instanceof EditorLensError) {
          const refusal = makeRefusal('lens-denied', error.message, {
            docId: rec.docId,
            excerptId: rec.id,
            lensCode: error.code,
          });

          throw new EditorRefusalError(refusal, refusal.message);
        }
        throw error;
      }

      if (lifted.empty) return;

      const branch = workspace.branch();

      try {
        const stagedEditor = branch.doc(rec.docId) as unknown as Editor;

        if (rec.authored?.intent === 'propose') {
          withAuthoredPreLiftedProposal(stagedEditor, () => {
            stagedEditor.update((tx) => {
              tx.changes.apply(lifted);
            });
          });
        } else {
          stagedEditor.update((tx) => {
            tx.changes.apply(lifted);
          });
        }

        const preview = branch.merge({
          ...(defaultAuthor !== undefined ? { author: defaultAuthor } : {}),
          dryRun: true,
          origin: defaultOrigin,
        });

        if (preview.status === 'conflict' || preview.status === 'blocked') {
          const refusal = makeRefusal(
            preview.status === 'conflict'
              ? 'branch-conflict'
              : 'branch-blocked',
            preview.status === 'blocked'
              ? preview.message
              : `WorkspaceBranch merge conflicted on "${rec.docId}".`,
            { docId: rec.docId, excerptId: rec.id }
          );

          throw new EditorRefusalError(refusal, refusal.message);
        }
      } finally {
        branch.destroy();
      }
    }
  );

  // Register pre-publication transaction guard so EVERY direct editor.update()
  // or native input mutation settles atomically into WorkspaceBranch BEFORE
  // publishing to the composite editor (rolling back cleanly via EditorRefusalError).
  const stopGuard = registerEditorTransactionGuard(compositeEditor, (ctx) => {
    if (reconcilingComposite) return undefined;
    if (ctx.commit.annotations[AROUND_RECONCILE_ANNOTATION.key] === true) {
      const expectedBlocks = buildCompositeChildren();
      const afterChildren = ctx.after.children;
      let matchesReconciled = afterChildren.length === expectedBlocks.length;

      if (matchesReconciled) {
        for (let i = 0; i < afterChildren.length; i += 1) {
          if (!jsonEqual(afterChildren[i], expectedBlocks[i])) {
            matchesReconciled = false;
            break;
          }
        }
      }
      if (!matchesReconciled) {
        pendingAroundSelection = null;
        const refusal = notifyRefusal(
          makeRefusal(
            'cross-excerpt-boundary',
            'Cannot mix additional composite edits in the same transaction as a cross-excerpt or multi-cursor command.'
          )
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const nextMultiSel = pendingAroundSelection;

      pendingAroundSelection = null;

      return () => {
        syncCompositeIdsFromEditor();
        if (nextMultiSel) {
          multiSelection = nextMultiSel;
        }
        emitChange();
      };
    }

    if (ctx.change.empty) {
      return () => {
        const sel = compositeEditor.read.selection();

        if (sel && RangeApi.isRange(sel)) {
          multiSelection = Object.freeze({
            primaryIndex: 0,
            ranges: Object.freeze([
              { anchor: sel.anchor, focus: sel.focus },
            ] as [Range, ...Range[]]),
          });
        } else {
          multiSelection = null;
        }
        emitChange();
      };
    }

    if (disposed) {
      const refusal = notifyRefusal(
        makeRefusal('disposed', 'MultiBuffer has been disposed.')
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    if (tree.summary.blockCount === 0) {
      const refusal = notifyRefusal(
        makeRefusal('empty-buffer', 'MultiBuffer has no ready blocks to edit.')
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const steps = getV4Steps(ctx.change);

    if (!steps) {
      const refusal = notifyRefusal(
        makeRefusal(
          'invalid-range',
          'Direct edit could not be represented as V4 steps.'
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const commandOwnerId = ctx.commit.annotations[
      COMMAND_OWNER_ANNOTATION.key
    ] as string | undefined;
    const { boundaryError, excerptIds } = resolveStepOwnerExcerptIds(
      steps,
      ctx.before,
      commandOwnerId
    );

    if (boundaryError || excerptIds.size > 1) {
      const refusal = notifyRefusal(
        makeRefusal(
          'cross-excerpt-boundary',
          'Direct edit cannot cross or join across excerpt boundaries.'
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    if (excerptIds.size === 0) {
      const refusal = notifyRefusal(
        makeRefusal(
          'invalid-range',
          'Edit target does not resolve to any excerpt.'
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const [excerptId] = excerptIds;
    const locator = idToLocator.get(excerptId);
    const hit = locator ? tree.getByKey(locator) : null;
    const effectiveLens = hit?.item.effectiveLens ?? null;

    if (!hit || hit.item.status !== 'ready' || !effectiveLens) {
      const refusal = notifyRefusal(
        makeRefusal(
          'excerpt-unavailable',
          `Excerpt "${excerptId}" is not ready.`,
          { ...(hit ? { docId: hit.item.docId } : {}), excerptId }
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const rec = hit.item;

    if (!rec.writable) {
      const refusal = notifyRefusal(
        makeRefusal('read-only', `Excerpt "${rec.id}" is read-only.`, {
          docId: rec.docId,
          excerptId: rec.id,
        })
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const handleSnap = workspace.doc(rec.docId).snapshot();

    if (handleSnap.status !== 'ready') {
      const refusal = notifyRefusal(
        makeRefusal(
          'excerpt-unavailable',
          `Document "${rec.docId}" is not ready.`,
          { docId: rec.docId, excerptId: rec.id }
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const sourceEditor = handleSnap.editor as unknown as Editor;
    const baseDoc = sourceEditor.read.value();
    const existingSourceIds = collectAllIdsInDoc(baseDoc);
    const newIdMap = new Map<string, string>();
    const remappedSteps = remapV4StepsForExcerpt(
      steps,
      rec,
      hit.prefixSummary.blockCount,
      newIdMap,
      existingSourceIds
    );
    const localChange = createV4DocumentChange(remappedSteps);

    if (localChange.empty) return undefined;

    let lifted: DocumentChange;

    try {
      lifted = liftLensChange({
        ...(rec.authored ? { authored: rec.authored } : {}),
        base: baseDoc,
        change: localChange,
        editor: sourceEditor,
        lens: effectiveLens,
      });
    } catch (error) {
      const refusal =
        error instanceof EditorReadOnlyError
          ? notifyRefusal(
              makeRefusal('read-only', error.message, {
                docId: rec.docId,
                excerptId: rec.id,
              })
            )
          : error instanceof EditorLensError
            ? notifyRefusal(
                makeRefusal('lens-denied', error.message, {
                  docId: rec.docId,
                  excerptId: rec.id,
                  lensCode: error.code,
                })
              )
            : null;

      if (refusal) {
        throw new EditorRefusalError(refusal, refusal.message);
      }
      throw error;
    }

    if (lifted.empty) return undefined;

    const branch = workspace.branch();
    const txid = nextTxid();

    try {
      const staged = branch.doc(rec.docId);
      const stagedEditor = staged as unknown as Editor;

      if (rec.authored?.intent === 'propose') {
        withAuthoredPreLiftedProposal(stagedEditor, () => {
          stagedEditor.update((tx) => {
            tx.changes.apply(lifted);
          });
        });
      } else {
        stagedEditor.update((tx) => {
          tx.changes.apply(lifted);
        });
      }

      activeOwnMerge = true;
      let merged;

      try {
        merged = branch.merge({
          ...(defaultAuthor !== undefined ? { author: defaultAuthor } : {}),
          origin: defaultOrigin,
          txid,
        });
      } finally {
        activeOwnMerge = false;
      }

      if (merged.status === 'conflict') {
        flushDeferredDeltas();
        const refusal = notifyRefusal(
          makeRefusal(
            'branch-conflict',
            `WorkspaceBranch merge conflicted on "${rec.docId}".`,
            { docId: rec.docId, excerptId: rec.id }
          )
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }
      if (merged.status === 'blocked') {
        flushDeferredDeltas();
        const refusal = notifyRefusal(
          makeRefusal('branch-blocked', merged.message, {
            docId: merged.docId ?? rec.docId,
            excerptId: rec.id,
          })
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }
    } finally {
      branch.destroy();
    }

    // Preserve composite NodeKeys on newly split/inserted blocks by recording
    // (compositeId <-> canonicalId) in the excerpt's bijective table.
    for (const [compositeId, canonicalId] of newIdMap) {
      rec.sourceToComposite.set(canonicalId, compositeId);
      rec.compositeToSource.set(compositeId, canonicalId);
      compositeIdOwner.set(
        compositeId,
        Object.freeze({ excerptId: rec.id, sourceId: canonicalId })
      );
    }

    // Evolve explicit kind:'blocks' endpoints when this excerpt's own split/insert
    // creates a block immediately after endBlockId or before startBlockId.
    if (rec.range.kind === 'blocks') {
      const targetEndId = rec.range.endBlockId ?? rec.range.startBlockId;
      let nextEndId = targetEndId;
      let nextStartId = rec.range.startBlockId;
      let rangeEvolved = false;

      for (const step of remappedSteps) {
        if (step.op === 'split_node' && step.id === targetEndId) {
          nextEndId = step.newId;
          rangeEvolved = true;
        } else if (step.op === 'insert_node' && 'root' in step.to) {
          const insertedId = getElementId(step.node);

          if (insertedId) {
            if (step.to.index === 0 && (rec.range.contextBefore ?? 0) === 0) {
              nextStartId = insertedId;
              rangeEvolved = true;
            } else if (
              step.to.index >= rec.compositeBlocks.length &&
              (rec.range.contextAfter ?? 0) === 0
            ) {
              nextEndId = insertedId;
              rangeEvolved = true;
            }
          }
        }
      }

      if (rangeEvolved) {
        const evolvedRange: ExcerptRange = Object.freeze({
          ...rec.range,
          endBlockId: nextEndId,
          startBlockId: nextStartId,
        });

        tree = tree.updateByKey(rec.locator, (prev) => ({
          ...prev,
          range: evolvedRange,
        }));
      }
    }

    const committedDocId = rec.docId;

    return () => {
      const sel = compositeEditor.read.selection();

      if (sel && RangeApi.isRange(sel)) {
        multiSelection = Object.freeze({
          primaryIndex: 0,
          ranges: Object.freeze([{ anchor: sel.anchor, focus: sel.focus }] as [
            Range,
            ...Range[],
          ]),
        });
      }
      reconcileDocIds([committedDocId], {
        fromForeignDelta: false,
        preserveLiveCaret: true,
      });
      flushDeferredDeltas(new Set([committedDocId]));
    };
  });

  // Subscribe once to workspace.subscribeDeltas (single channel; never suppress by global origin).
  const stopWorkspaceDeltaSub = workspaceAlive
    ? workspace.subscribeDeltas((delta: WorkspaceDelta) => {
        if (disposed) return;

        const affected = new Set<DocId>();
        let clearAll = false;

        for (const entry of delta.entries) {
          if (entry.kind === 'clear') {
            clearAll = true;
            break;
          }
          if (
            (entry.kind === 'remove' ||
              entry.kind === 'invalidate-content' ||
              (entry.kind === 'upsert' && entry.bodyChanged)) &&
            docToExcerptIds.has(entry.docId)
          ) {
            affected.add(entry.docId);
          }
        }

        if (activeOwnMerge) {
          if (clearAll) {
            deferredClearAll = true;
          } else {
            for (const docId of affected) {
              deferredDeltaDocIds.add(docId);
            }
          }

          return;
        }

        if (clearAll) {
          reconcileDocIds(docToExcerptIds.keys(), { fromForeignDelta: true });
        } else if (affected.size > 0) {
          reconcileDocIds(affected, { fromForeignDelta: true });
        }
      })
    : () => {};

  const stopWorkspaceDestroySub = workspaceHost
    ? workspaceHost.subscribeDestroy(() => {
        workspaceAlive = false;
        if (disposed) return;
        reconcileDocIds(docToExcerptIds.keys(), { fromForeignDelta: true });
      })
    : () => {};

  const insertExcerptsImpl = (
    inputs: readonly ExcerptInput[],
    atIndex?: number
  ): readonly string[] => {
    if (disposed) {
      throw new WorkspaceError('destroyed', 'MultiBuffer has been disposed.');
    }
    if (inputs.length === 0) return Object.freeze([]);

    const currentCount = tree.size;
    const insertIdx =
      atIndex === undefined
        ? currentCount
        : Math.max(0, Math.min(currentCount, Math.floor(atIndex)));

    if (atIndex !== undefined && !Number.isFinite(atIndex)) {
      throw new RangeError(
        `Expected finite atIndex for insertExcerpts, received ${String(atIndex)}.`
      );
    }

    // Validate every input before mutating tree or retain counts.
    const plannedIds = new Set<string>();
    const prepared: Array<{
      authored?: Readonly<{ authorId: string; intent: 'propose' }>;
      docId: DocId;
      id: string;
      lens?: EditorLens;
      meta: Readonly<Record<string, EditorJsonValue>>;
      range: ExcerptRange;
      readOnly: boolean;
      root: RootKey;
    }> = [];

    for (const input of inputs) {
      const resolved = resolveInputDoc(input);
      let id: string;

      if (input.id !== undefined) {
        if (typeof input.id !== 'string' || input.id.length === 0) {
          throw new TypeError('ExcerptInput.id must be a non-empty string.');
        }
        if (idToLocator.has(input.id) || plannedIds.has(input.id)) {
          throw new WorkspaceError(
            'doc-exists',
            `Duplicate MultiBuffer excerpt ID "${input.id}".`
          );
        }
        ({ id } = input);
      } else {
        do {
          excerptIdSeq += 1;
          id = `ex-${excerptIdSeq}`;
        } while (idToLocator.has(id) || plannedIds.has(id));
      }

      plannedIds.add(id);
      prepared.push({
        ...(input.authored
          ? { authored: Object.freeze({ ...input.authored }) }
          : {}),
        docId: resolved.docId,
        id,
        ...(input.lens ? { lens: input.lens } : {}),
        meta: input.meta ? Object.freeze(cloneJson(input.meta)) : EMPTY_META,
        range: resolved.range,
        readOnly: input.readOnly === true,
        root: resolved.root,
      });
    }

    const beforeLocator =
      insertIdx > 0 ? (tree.getAt(insertIdx - 1)?.key ?? null) : null;
    const afterLocator =
      insertIdx < currentCount ? (tree.getAt(insertIdx)?.key ?? null) : null;
    const locators =
      prepared.length === 1
        ? [fractionalKeyBetween(beforeLocator, afterLocator)]
        : fractionalKeysBetween(beforeLocator, afterLocator, prepared.length);

    let nextTree = tree;
    const insertedIds: string[] = [];

    for (let i = 0; i < prepared.length; i += 1) {
      const spec = prepared[i];
      const locator = locators[i];

      retainDocRef(spec.docId);

      let docExcerpts = docToExcerptIds.get(spec.docId);

      if (!docExcerpts) {
        docExcerpts = new Set();
        docToExcerptIds.set(spec.docId, docExcerpts);
      }
      docExcerpts.add(spec.id);
      idToLocator.set(spec.id, locator);

      const baseRecord: InternalExcerptRecord = {
        ...(spec.authored ? { authored: spec.authored } : {}),
        compositeBlocks: Object.freeze([]),
        compositeToSource: new Map(),
        coreTrackedBlockIds: Object.freeze([]),
        docId: spec.docId,
        effectiveLens: null,
        id: spec.id,
        ...(spec.lens ? { lens: spec.lens } : {}),
        lensSnapshot: null,
        locator,
        meta: spec.meta,
        range: spec.range,
        readOnly: spec.readOnly,
        root: spec.root,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        sourceToComposite: new Map(),
        status: 'idle',
        trackedBlockIds: Object.freeze([]),
        writable: false,
      };
      const projectedRecord = projectExcerptRecord(baseRecord);

      nextTree = nextTree.insert(locator, projectedRecord);
      insertedIds.push(spec.id);
    }

    tree = nextTree;
    reconcileCompositeEditor({ preserveLiveCaret: true });
    emitChange();

    return Object.freeze(insertedIds);
  };

  const removeExcerptsImpl = (ids: readonly string[]): number => {
    if (disposed || ids.length === 0) return 0;

    let removed = 0;
    let nextTree = tree;

    for (const id of ids) {
      const locator = idToLocator.get(id);

      if (!locator) continue;
      const hit = nextTree.getByKey(locator);

      if (!hit) {
        idToLocator.delete(id);
        continue;
      }

      const rec = hit.item;

      unregisterExcerptCompositeIds(rec);
      nextTree = nextTree.removeByKey(locator);
      idToLocator.delete(id);

      const docSet = docToExcerptIds.get(rec.docId);

      if (docSet) {
        docSet.delete(id);
        if (docSet.size === 0) {
          docToExcerptIds.delete(rec.docId);
        }
      }
      releaseDocRef(rec.docId);
      removed += 1;
    }

    if (removed > 0) {
      tree = nextTree;
      reconcileCompositeEditor({ preserveLiveCaret: true });
      emitChange();
    }

    return removed;
  };

  const setExcerptsImpl = (
    inputs: readonly ExcerptInput[]
  ): readonly string[] => {
    if (disposed) {
      throw new WorkspaceError('destroyed', 'MultiBuffer has been disposed.');
    }

    // Validate every new input BEFORE mutating existing excerpts or doc pins.
    const plannedIds = new Set<string>();
    const prepared: Array<{
      authored?: Readonly<{ authorId: string; intent: 'propose' }>;
      docId: DocId;
      id: string;
      lens?: EditorLens;
      meta: Readonly<Record<string, EditorJsonValue>>;
      range: ExcerptRange;
      readOnly: boolean;
      root: RootKey;
    }> = [];

    for (const input of inputs) {
      const resolved = resolveInputDoc(input);
      let id: string;

      if (input.id !== undefined) {
        if (typeof input.id !== 'string' || input.id.length === 0) {
          throw new TypeError('ExcerptInput.id must be a non-empty string.');
        }
        if (plannedIds.has(input.id)) {
          throw new WorkspaceError(
            'doc-exists',
            `Duplicate MultiBuffer excerpt ID "${input.id}".`
          );
        }
        ({ id } = input);
      } else {
        do {
          excerptIdSeq += 1;
          id = `ex-${excerptIdSeq}`;
        } while (plannedIds.has(id));
      }

      plannedIds.add(id);
      prepared.push({
        ...(input.authored
          ? { authored: Object.freeze({ ...input.authored }) }
          : {}),
        docId: resolved.docId,
        id,
        ...(input.lens ? { lens: input.lens } : {}),
        meta: input.meta ? Object.freeze(cloneJson(input.meta)) : EMPTY_META,
        range: resolved.range,
        readOnly: input.readOnly === true,
        root: resolved.root,
      });
    }

    const oldEntries = tree.toArray();
    const oldDocIds = oldEntries.map((entry) => entry.item.docId);
    const retainedNew: DocId[] = [];
    const projectedRecords: Array<
      Readonly<{
        locator: string;
        record: InternalExcerptRecord;
        spec: (typeof prepared)[number];
      }>
    > = [];

    const locators =
      prepared.length > 0
        ? fractionalKeysBetween(null, null, prepared.length)
        : [];

    // Retain and project all new excerpts BEFORE clearing existing state so
    // any throwing lens rolls back newly retained pins without losing old excerpts.
    try {
      for (let i = 0; i < prepared.length; i += 1) {
        const spec = prepared[i];
        const locator = locators[i];

        retainDocRef(spec.docId);
        retainedNew.push(spec.docId);

        const rawRecord: InternalExcerptRecord = {
          ...(spec.authored ? { authored: spec.authored } : {}),
          compositeBlocks: Object.freeze([]),
          compositeToSource: new Map(),
          coreTrackedBlockIds: Object.freeze([]),
          docId: spec.docId,
          effectiveLens: null,
          id: spec.id,
          ...(spec.lens ? { lens: spec.lens } : {}),
          lensSnapshot: null,
          locator,
          meta: spec.meta,
          range: spec.range,
          readOnly: spec.readOnly,
          root: spec.root,
          sourceBlockIds: Object.freeze([]),
          sourcePaths: Object.freeze([]),
          sourceToComposite: new Map(),
          status: 'opening',
          trackedBlockIds: Object.freeze([]),
          writable: false,
        };
        const projected = projectExcerptRecord(rawRecord);

        projectedRecords.push({ locator, record: projected, spec });
      }
    } catch (error) {
      for (const { record } of projectedRecords) {
        unregisterExcerptCompositeIds(record);
      }
      for (const docId of retainedNew) {
        releaseDocRef(docId);
      }
      throw error;
    }

    for (const entry of oldEntries) {
      unregisterExcerptCompositeIds(entry.item);
    }
    idToLocator.clear();
    docToExcerptIds.clear();
    let nextTree: SumTree<InternalExcerptRecord, ExcerptTreeSummary> =
      SumTree.empty(EXCERPT_TREE_MONOID);
    const createdIds: string[] = [];

    for (const { locator, record, spec } of projectedRecords) {
      nextTree = nextTree.insert(locator, record);
      idToLocator.set(spec.id, locator);

      let set = docToExcerptIds.get(spec.docId);

      if (!set) {
        set = new Set();
        docToExcerptIds.set(spec.docId, set);
      }
      set.add(spec.id);
      createdIds.push(spec.id);
    }

    tree = nextTree;
    for (const oldDocId of oldDocIds) {
      releaseDocRef(oldDocId);
    }

    reconcileCompositeEditor({ preserveLiveCaret: true });
    emitChange();

    return Object.freeze(createdIds);
  };

  const updateExcerptImpl = (
    id: string,
    patch: MultiBufferExcerptPatch
  ): MultiBufferExcerpt | null => {
    if (disposed) return null;
    const locator = idToLocator.get(id);

    if (!locator) return null;
    const existing = tree.getByKey(locator);

    if (!existing) return null;

    const prev = existing.item;
    const nextRange =
      patch.range !== undefined
        ? validateExcerptRange(patch.range)
        : prev.range;
    const nextLens =
      patch.lens === null ? undefined : (patch.lens ?? prev.lens);
    const nextAuthored =
      patch.authored === null
        ? undefined
        : patch.authored !== undefined
          ? Object.freeze({ ...patch.authored })
          : prev.authored;
    const nextMeta =
      patch.meta !== undefined
        ? Object.freeze(cloneJson(patch.meta))
        : prev.meta;
    const nextReadOnly =
      patch.readOnly !== undefined ? patch.readOnly : prev.readOnly;

    const updatedBase: InternalExcerptRecord = {
      ...prev,
      ...(nextAuthored ? { authored: nextAuthored } : { authored: undefined }),
      ...(nextLens ? { lens: nextLens } : { lens: undefined }),
      meta: nextMeta,
      range: nextRange,
      readOnly: nextReadOnly,
    };

    const projected = projectExcerptRecord(updatedBase);

    tree = tree.updateByKey(locator, () => projected);
    reconcileCompositeEditor({ preserveLiveCaret: true });
    emitChange();

    const hit = tree.getByKey(locator);

    return hit
      ? toPublicExcerpt(hit.item, hit.index, hit.prefixSummary.blockCount)
      : null;
  };

  const expandExcerptImpl = (
    id: string,
    delta: Readonly<{ after?: number; before?: number }>
  ): MultiBufferExcerpt | null => {
    if (disposed) return null;
    const locator = idToLocator.get(id);

    if (!locator) return null;
    const hit = tree.getByKey(locator);

    if (!hit) return null;

    const rec = hit.item;

    if (rec.range.kind === 'full') {
      return toPublicExcerpt(rec, hit.index, hit.prefixSummary.blockCount);
    }

    const deltaBefore = delta.before ?? 0;
    const deltaAfter = delta.after ?? 0;

    if (
      !Number.isSafeInteger(deltaBefore) ||
      !Number.isSafeInteger(deltaAfter)
    ) {
      throw new RangeError('expandExcerpt delta values must be safe integers.');
    }

    const nextBefore = Math.max(
      0,
      (rec.range.contextBefore ?? 0) + deltaBefore
    );
    const nextAfter = Math.max(0, (rec.range.contextAfter ?? 0) + deltaAfter);

    return updateExcerptImpl(id, {
      range: Object.freeze({
        ...rec.range,
        contextAfter: nextAfter,
        contextBefore: nextBefore,
      }),
    });
  };

  const setSelectionImpl = (
    input: MultiBufferSelection | Range | null
  ): MultiBufferSelection | null => {
    if (disposed || input === null || tree.summary.blockCount === 0) {
      multiSelection = null;
      reconcilingComposite = true;
      try {
        compositeEditor.update.selection.set(null);
      } finally {
        reconcilingComposite = false;
      }
      emitChange();

      return null;
    }

    const rawRanges =
      'ranges' in input
        ? input.ranges
        : ([input] as readonly [Range, ...Range[]]);
    const rawPrimary =
      'ranges' in input
        ? rawRanges[
            Math.max(0, Math.min(rawRanges.length - 1, input.primaryIndex))
          ]
        : input;

    const { children } = compositeEditor.read.value();
    const validRanges: Range[] = [];

    for (const r of rawRanges) {
      if (
        isValidTextPointInChildren(children, r.anchor) &&
        isValidTextPointInChildren(children, r.focus)
      ) {
        validRanges.push(
          Object.freeze({
            anchor: Object.freeze({
              offset: r.anchor.offset,
              path: Object.freeze([...r.anchor.path]),
            }),
            focus: Object.freeze({
              offset: r.focus.offset,
              path: Object.freeze([...r.focus.path]),
            }),
          })
        );
      }
    }

    if (validRanges.length === 0) {
      multiSelection = null;
      emitChange();

      return null;
    }

    // Canonicalize: sort by start ascending and drop overlapping duplicates.
    validRanges.sort(compareRangesByStart);
    const canonical: Range[] = [validRanges[0]];

    for (let i = 1; i < validRanges.length; i += 1) {
      const prev = canonical.at(-1);
      const cur = validRanges[i];

      if (!prev || !rangesOverlap(prev, cur)) {
        canonical.push(cur);
      }
    }

    let primaryIndex = canonical.findIndex(
      (r) =>
        PointApi.equals(r.anchor, rawPrimary.anchor) &&
        PointApi.equals(r.focus, rawPrimary.focus)
    );

    if (primaryIndex === -1) primaryIndex = 0;

    const nextSelection: MultiBufferSelection = Object.freeze({
      primaryIndex,
      ranges: Object.freeze(canonical as [Range, ...Range[]]),
    });

    multiSelection = nextSelection;
    const primary = nextSelection.ranges[primaryIndex];

    reconcilingComposite = true;
    try {
      compositeEditor.update.selection.set({
        anchor: primary.anchor,
        focus: primary.focus,
        kind: 'text',
      });
    } finally {
      reconcilingComposite = false;
    }
    emitChange();

    return nextSelection;
  };

  if (options.excerpts && options.excerpts.length > 0) {
    insertExcerptsImpl(options.excerpts, 0);
  }

  const multiBufferObj: MultiBuffer<TCompositeEditor> = Object.freeze({
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopMergeGuard();
      stopAdmissionCheck();
      stopGuard();
      stopWorkspaceDeltaSub();
      stopWorkspaceDestroySub();
      autoOpenedDocs.clear();
      deferredDeltaDocIds.clear();
      deferredClearAll = false;
      pendingAroundSelection = null;

      for (const entry of tree.toArray()) {
        unregisterExcerptCompositeIds(entry.item);
      }
      for (const pin of docPins.values()) {
        pin.generation += 1;
        pin.abortController.abort();
        pin.stopHandleSub();
        pin.releasePin();
      }
      docPins.clear();
      docToExcerptIds.clear();
      idToLocator.clear();
      compositeIdOwner.clear();
      tree = SumTree.empty(EXCERPT_TREE_MONOID);
      multiSelection = null;
      cachedSnapshot = null;
      listeners.clear();
      try {
        (compositeEditor as unknown as Editor).destroy();
      } catch {
        // Ignore composite editor teardown errors.
      }
    },
    editor: compositeEditor,
    excerpt: (id) => {
      const locator = idToLocator.get(id);

      if (!locator) return null;
      const hit = tree.getByKey(locator);

      return hit
        ? toPublicExcerpt(hit.item, hit.index, hit.prefixSummary.blockCount)
        : null;
    },
    excerpts: () => {
      const out: MultiBufferExcerpt[] = [];
      let blockCursor = 0;
      const entries = tree.toArray();

      for (let i = 0; i < entries.length; i += 1) {
        const rec = entries[i].item;

        out.push(toPublicExcerpt(rec, i, blockCursor));
        blockCursor += rec.compositeBlocks.length;
      }

      return Object.freeze(out);
    },
    expandExcerpt: expandExcerptImpl,
    insertExcerpts: insertExcerptsImpl,
    locateBlock: (compositeBlockIndex) => {
      const hit = locateBlockInternal(compositeBlockIndex);

      if (!hit) return null;

      return Object.freeze({
        compositeBlockId: hit.compositeBlockId,
        compositeBlockIndex,
        docId: hit.rec.docId,
        excerpt: toPublicExcerpt(
          hit.rec,
          hit.excerptIndex,
          hit.startBlockIndex
        ),
        localBlockIndex: hit.localBlockIndex,
        root: hit.rec.root,
        sourceBlockId: hit.rec.sourceBlockIds[hit.localBlockIndex] ?? null,
        sourcePath: hit.rec.sourcePaths[hit.localBlockIndex] ?? [],
      });
    },
    locatePoint: mapCompositePointToSource,
    removeExcerpts: removeExcerptsImpl,
    replaceRanges: replaceRangesImpl,
    setExcerpts: setExcerptsImpl,
    setSelection: setSelectionImpl,
    snapshot: () => {
      if (cachedSnapshot === null) {
        const s = tree.summary;

        cachedSnapshot = Object.freeze({
          blockCount: s.blockCount,
          excerptCount: s.excerptCount,
          readyCount: s.readyCount,
          revision,
          selection: multiSelection,
          writableCount: s.writableCount,
        });
      }

      return cachedSnapshot;
    },
    subscribe: (listener) => {
      if (disposed) return () => {};
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    toCompositeBlockIndex: (excerptId, target) => {
      const locator = idToLocator.get(excerptId);

      if (!locator) return null;
      const hit = tree.getByKey(locator);

      if (!hit || hit.item.status !== 'ready') return null;

      if (typeof target === 'number') {
        if (
          !Number.isSafeInteger(target) ||
          target < 0 ||
          target >= hit.item.compositeBlocks.length
        ) {
          return null;
        }

        return hit.prefixSummary.blockCount + target;
      }

      const localIdx = hit.item.sourceBlockIds.indexOf(target);

      return localIdx === -1 ? null : hit.prefixSummary.blockCount + localIdx;
    },
    toCompositePoint: mapSourcePointToComposite,
    updateExcerpt: updateExcerptImpl,
  });

  return multiBufferObj;
};
