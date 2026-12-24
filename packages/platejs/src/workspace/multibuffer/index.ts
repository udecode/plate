import {
  type AnyPlugin,
  cloneValue,
  createEditor,
  createKit,
  type Descendant,
  type DocumentValue,
  type Editor,
  type EditorLensPort,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  type Path,
  type Point,
  type PortToken,
  type Range,
  sameValue,
  type Selection,
  childrenGet,
  selectionGet,
  textInsert,
  valueGet,
  valueReplace,
  nodesInsert,
  nodesReplaceChildren,
} from '../../core';
import { StandardSurfacesPlugin } from '../../core/standard-surfaces';
import type { DocHandleStatus, DocUrl, Workspace } from '../client';
import type { WorkspaceUndoManager } from '../history';
import type { DocId } from '../types';

/** Default transaction origin tag stamped on edits committed through a multi-buffer. */
export const WORKSPACE_MULTIBUFFER_ORIGIN = 'workspace-multibuffer';

/** Selector defining whether a multi-buffer excerpt spans a full document or block slice. */
export type ExcerptRange =
  | Readonly<{ kind: 'full' }>
  | Readonly<{
      contextAfter?: number;
      contextBefore?: number;
      endBlockId?: string;
      kind: 'blocks';
      startBlockId: string;
    }>;

/** Loading and resolution state of an excerpt mounted inside a multi-buffer. */
export type ExcerptStatus = DocHandleStatus | 'empty' | 'missing-range';

/** Descriptor specifying a document, range, lens, and options for an excerpt. */
export interface ExcerptInput {
  readonly authored?: Readonly<{
    authorId: string;
    intent: 'propose';
  }>;
  readonly doc: DocId | DocUrl;
  readonly id?: string;
  readonly lens?: EditorLensPort;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly range?: ExcerptRange;
  readonly readOnly?: boolean;
  readonly root?: string;
}

/** Mounted excerpt metadata mapping composite block positions to its source document. */
export interface MultiBufferExcerpt {
  readonly blockCount: number;
  readonly docId: DocId;
  readonly endBlockIndex: number;
  readonly excerptIndex: number;
  readonly id: string;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly range: ExcerptRange;
  readonly readOnly: boolean;
  readonly root: string;
  readonly startBlockIndex: number;
  readonly status: ExcerptStatus;
  readonly writable: boolean;
}

/** Mapping from a composite multi-buffer block index back to its source document path. */
export interface MultiBufferLocation {
  readonly compositeBlockId: string;
  readonly compositeBlockIndex: number;
  readonly docId: DocId;
  readonly excerpt: MultiBufferExcerpt;
  readonly localBlockIndex: number;
  readonly root: string;
  readonly sourceBlockId: string | null;
  readonly sourcePath: Path;
}

/** Multi-buffer location extended with the exact translated source document point. */
export interface MultiBufferPointLocation extends MultiBufferLocation {
  readonly sourcePoint: Point;
}

/** Reason code explaining why a multi-buffer edit request was refused. */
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

/** Structured refusal payload returned when a multi-buffer edit cannot commit. */
export interface MultiBufferEditRefusal {
  readonly docId?: DocId;
  readonly excerptId?: string;
  readonly lensCode?: string;
  readonly message: string;
  readonly reason: MultiBufferRefusalReason;
  readonly status: 'refused';
}

/** Result returned by `MultiBuffer.replaceRanges` indicating commit, noop, or refusal. */
export type MultiBufferEditResult =
  | Readonly<{
      docIds: readonly DocId[];
      excerptIds: readonly string[];
      status: 'committed';
      txid: string;
    }>
  | Readonly<{ status: 'unchanged' }>
  | MultiBufferEditRefusal;

/** Single composite range replacement instruction passed to `MultiBuffer.replaceRanges`. */
export interface MultiBufferRangeEdit {
  readonly range: Range;
  readonly text: string;
}

/** Author, origin, and transaction ID metadata attached to multi-buffer edits. */
export interface MultiBufferEditOptions {
  readonly author?: string;
  readonly origin?: string;
  readonly txid?: string;
}

/** Immutable summary of composite counts, revision, and selection in a multi-buffer. */
export interface MultiBufferSnapshot {
  readonly blockCount: number;
  readonly excerptCount: number;
  readonly readyCount: number;
  readonly revision: number;
  readonly selection: Selection | null;
  readonly writableCount: number;
}

/** Context passed to a custom composite editor factory for a multi-buffer. */
export interface MultiBufferCreateEditorContext {
  readonly plugins: readonly AnyPlugin[];
}

/** Configuration options for creating a multi-document `MultiBuffer` editor. */
export interface CreateMultiBufferOptions<
  TSourceEditor = Editor,
  TCompositeEditor = Editor,
> {
  readonly author?: string;
  readonly autoOpen?: boolean;
  readonly createEditor?: (
    context: MultiBufferCreateEditorContext
  ) => TCompositeEditor;
  readonly excerpts?: readonly ExcerptInput[];
  readonly maxAutoOpen?: number;
  readonly onEditRefused?: (refusal: MultiBufferEditRefusal) => void;
  readonly origin?: string;
  readonly readOnly?: boolean;
  readonly undoManager?: WorkspaceUndoManager;
  readonly '~source'?: (editor: TSourceEditor) => void;
}

/** Partial update applied to an existing excerpt's range, lens, metadata, or mutability. */
export interface MultiBufferExcerptPatch {
  readonly authored?: ExcerptInput['authored'] | null;
  readonly lens?: EditorLensPort | null;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly range?: ExcerptRange;
  readonly readOnly?: boolean;
}

/** Composite multi-document editor projecting live editable excerpts from a workspace. */
export interface MultiBuffer<TCompositeEditor = Editor> {
  readonly destroy: () => void;
  readonly editor: TCompositeEditor;
  readonly excerpt: (id: string) => MultiBufferExcerpt | null;
  readonly excerpts: () => readonly MultiBufferExcerpt[];
  readonly expandExcerpt: (
    id: string,
    delta: Readonly<{ after?: number; before?: number }>
  ) => MultiBufferExcerpt | null;
  readonly insertExcerpts: (
    inputs: readonly ExcerptInput[],
    atIndex?: number
  ) => readonly string[];
  readonly locateBlock: (
    compositeBlockIndex: number
  ) => MultiBufferLocation | null;
  readonly locatePoint: (point: Point) => MultiBufferPointLocation | null;
  readonly removeExcerpts: (ids: readonly string[]) => number;
  readonly replaceRanges: (
    edits: readonly MultiBufferRangeEdit[],
    options?: MultiBufferEditOptions
  ) => MultiBufferEditResult;
  readonly setExcerpts: (inputs: readonly ExcerptInput[]) => readonly string[];
  readonly setSelection: (
    selection: Selection | Range | null
  ) => Selection | null;
  readonly snapshot: () => MultiBufferSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly toCompositeBlockIndex: (
    excerptId: string,
    target: number | string
  ) => number | null;
  readonly toCompositePoint: (
    excerptId: string,
    sourcePoint: Point
  ) => Point | null;
  readonly updateExcerpt: (
    id: string,
    patch: MultiBufferExcerptPatch
  ) => MultiBufferExcerpt | null;
}

interface InternalExcerptState {
  authored?: ExcerptInput['authored'];
  blockCount: number;
  readonly docId: DocId;
  endBlockIndex: number;
  excerptIndex: number;
  readonly id: string;
  lens?: EditorLensPort;
  meta: Readonly<Record<string, unknown>>;
  range: ExcerptRange;
  readOnly: boolean;
  readonly root: string;
  sourceEndIndex: number;
  sourceStartIndex: number;
  startBlockIndex: number;
  status: ExcerptStatus;
  writable: boolean;
}

interface CompositeBlockMapping {
  readonly compositeBlockId: string;
  readonly compositeBlockIndex: number;
  readonly docId: DocId;
  readonly excerptId: string;
  readonly localBlockIndex: number;
  readonly root: string;
  readonly sourceBlockId: string | null;
  readonly sourceBlockIndex: number;
}

type LensRuntimeLike = {
  readonly blocks?: {
    readonly canRemove?: (block: ElementNode) => boolean;
    readonly select?: (
      children: readonly Descendant[]
    ) => readonly number[] | undefined;
    readonly writable?: (block: ElementNode) => boolean;
  };
  readonly project?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[] | DocumentValue;
  readonly projectValue?: (doc: DocumentValue) => DocumentValue;
  readonly readOnly?: boolean;
};

function normalizeDocId(doc: DocId | DocUrl): DocId {
  return String(doc)
    .replace(/^(?:doc:\/\/|plate:\/\/doc\/)/, '')
    .split(/[?#]/)[0] as DocId;
}

function getBlockId(node: Descendant | undefined): string | null {
  if (!node || !isElementNode(node)) return null;
  return typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
}

function getRootChildren(
  doc: DocumentValue,
  root: string
): readonly Descendant[] {
  if (root === 'main' || !root) return doc.children;
  return isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : [];
}

function setNodeId(node: Descendant, id: string | null): Descendant {
  if (!isElementNode(node)) return node;
  if (id === null) {
    const next = { ...node } as Record<string, unknown>;
    delete next.id;
    return next as unknown as ElementNode;
  }
  return { ...node, id };
}

/** Creates a live `MultiBuffer` projecting excerpts from a `Workspace`. */
export function createMultiBuffer<
  TSourceEditor = Editor,
  TCompositeEditor = Editor,
>(
  workspace: Workspace<TSourceEditor>,
  options?: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>
): MultiBuffer<TCompositeEditor>;
/** Creates a standalone `MultiBuffer` from configuration options without a workspace. */
export function createMultiBuffer<TCompositeEditor = Editor>(
  options: CreateMultiBufferOptions<Editor, TCompositeEditor>
): MultiBuffer<TCompositeEditor>;
export function createMultiBuffer<
  TSourceEditor = Editor,
  TCompositeEditor = Editor,
>(
  workspaceOrOptions:
    | Workspace<TSourceEditor>
    | CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>,
  maybeOptions?: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>
): MultiBuffer<TCompositeEditor> {
  const isWorkspace =
    typeof workspaceOrOptions === 'object' &&
    workspaceOrOptions !== null &&
    'doc' in workspaceOrOptions;
  const workspace = isWorkspace ? workspaceOrOptions : null;
  const options = isWorkspace ? (maybeOptions ?? {}) : workspaceOrOptions;

  const compositeEditor = (
    options.createEditor
      ? options.createEditor({ plugins: [] })
      : createEditor(
          createKit([], { surfaces: StandardSurfacesPlugin.spec.surfaces }),
          {
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
          }
        )
  ) as TCompositeEditor;
  const compEd = compositeEditor as unknown as Editor;

  let revision = 0;
  let seq = 0;
  let txSeq = 0;
  let disposed = false;
  let reconciling = false;
  let syncingToSource = false;

  let excerptStates: InternalExcerptState[] = [];
  let publicExcerpts: MultiBufferExcerpt[] = [];
  let blockMap: CompositeBlockMapping[] = [];
  let compositeIdToSourceId = new Map<string, string>();
  const listeners = new Set<() => void>();
  const docHandleUnsubs = new Map<DocId, () => void>();

  const toPublicExcerpt = (st: InternalExcerptState): MultiBufferExcerpt =>
    Object.freeze({
      blockCount: st.blockCount,
      docId: st.docId,
      endBlockIndex: st.endBlockIndex,
      excerptIndex: st.excerptIndex,
      id: st.id,
      meta: st.meta,
      range: st.range,
      readOnly: st.readOnly,
      root: st.root,
      startBlockIndex: st.startBlockIndex,
      status: st.status,
      writable: st.writable,
    });

  const buildSnapshot = (): MultiBufferSnapshot =>
    Object.freeze({
      blockCount: blockMap.length,
      excerptCount: publicExcerpts.length,
      readyCount: publicExcerpts.filter((e) => e.status === 'ready').length,
      revision,
      selection: blockMap.length > 0 ? (selectionGet(compEd) ?? null) : null,
      writableCount: publicExcerpts.filter((e) => e.writable).length,
    });

  let cachedSnapshot = buildSnapshot();

  const notify = () => {
    revision += 1;
    cachedSnapshot = buildSnapshot();
    for (const l of [...listeners]) l();
  };

  const emitRefusal = (
    reason: MultiBufferRefusalReason,
    message: string,
    extra?: { readonly docId?: DocId; readonly excerptId?: string }
  ): MultiBufferEditRefusal => {
    const refusal: MultiBufferEditRefusal = Object.freeze({
      ...(extra?.docId !== undefined ? { docId: extra.docId } : {}),
      ...(extra?.excerptId !== undefined ? { excerptId: extra.excerptId } : {}),
      message,
      reason,
      status: 'refused',
    });
    options.onEditRefused?.(refusal);
    return refusal;
  };

  const getSourceEditor = (docId: DocId): Editor | null => {
    if (!workspace) return null;
    return (workspace.doc(docId).editor() as unknown as Editor | null) ?? null;
  };

  const refreshDocSubscriptions = () => {
    if (!workspace) return;
    const needed = new Set(excerptStates.map((e) => e.docId));
    for (const [docId, unsub] of docHandleUnsubs.entries()) {
      if (!needed.has(docId)) {
        unsub();
        docHandleUnsubs.delete(docId);
      }
    }
    for (const docId of needed) {
      if (docHandleUnsubs.has(docId)) continue;
      const unsub = workspace.doc(docId).subscribe(() => {
        if (disposed || syncingToSource) return;
        reconcile(true);
      });
      docHandleUnsubs.set(docId, unsub);
    }
  };

  const computeProjection = (): {
    readonly blocks: Descendant[];
    readonly idMap: Map<string, string>;
    readonly map: CompositeBlockMapping[];
  } => {
    const blocks: Descendant[] = [];
    const map: CompositeBlockMapping[] = [];
    const idMap = new Map<string, string>();
    const usedCompositeIds = new Set<string>();

    for (let idx = 0; idx < excerptStates.length; idx += 1) {
      const st = excerptStates[idx];
      st.excerptIndex = idx;
      st.startBlockIndex = blocks.length;

      const lens = st.lens as LensRuntimeLike | undefined;
      const lensReadOnly = lens?.readOnly === true;

      if (!workspace) {
        st.blockCount = 0;
        st.endBlockIndex = st.startBlockIndex;
        st.sourceStartIndex = 0;
        st.sourceEndIndex = -1;
        st.status = 'ready';
        st.writable = !st.readOnly && !lensReadOnly;
        continue;
      }

      const handle = workspace.doc(st.docId);
      const srcEd = handle.editor() as unknown as Editor | null;
      if (!srcEd || !('~state' in srcEd)) {
        st.blockCount = 0;
        st.endBlockIndex = st.startBlockIndex;
        st.sourceStartIndex = 0;
        st.sourceEndIndex = -1;
        st.status = handle.status();
        st.writable = false;
        continue;
      }

      const rawDoc = valueGet(srcEd);
      let rootKids: readonly Descendant[];
      if (typeof lens?.projectValue === 'function') {
        rootKids = getRootChildren(lens.projectValue(rawDoc), st.root);
      } else if (typeof lens?.project === 'function') {
        const projected = lens.project(getRootChildren(rawDoc, st.root));
        rootKids = Array.isArray(projected)
          ? (projected as readonly Descendant[])
          : getRootChildren(projected as DocumentValue, st.root);
      } else {
        rootKids = getRootChildren(rawDoc, st.root);
      }

      let sliceIndices: number[] = [];
      const { range } = st;
      if (rootKids.length === 0) {
        st.status = 'empty';
      } else if (range.kind === 'full') {
        for (let i = 0; i < rootKids.length; i += 1) sliceIndices.push(i);
        st.status = 'ready';
      } else {
        const startIdx = rootKids.findIndex(
          (n) => getBlockId(n) === range.startBlockId
        );
        if (startIdx === -1) {
          st.status = 'missing-range';
        } else {
          const endIdx = range.endBlockId
            ? rootKids.findIndex((n) => getBlockId(n) === range.endBlockId)
            : startIdx;
          const rawLo = Math.min(startIdx, endIdx === -1 ? startIdx : endIdx);
          const rawHi = Math.max(startIdx, endIdx === -1 ? startIdx : endIdx);
          const lo = Math.max(0, rawLo - (range.contextBefore ?? 0));
          const hi = Math.min(
            rootKids.length - 1,
            rawHi + (range.contextAfter ?? 0)
          );
          for (let i = lo; i <= hi; i += 1) sliceIndices.push(i);
          st.status = 'ready';
        }
      }

      const lensBlocks =
        lens?.blocks ??
        (
          lens as
            | {
                readonly definition?: {
                  readonly blocks?: LensRuntimeLike['blocks'];
                };
              }
            | undefined
        )?.definition?.blocks;
      if (typeof lensBlocks?.select === 'function' && sliceIndices.length > 0) {
        const selected = lensBlocks.select(rootKids);
        if (Array.isArray(selected)) {
          const allowed = new Set(selected);
          sliceIndices = sliceIndices.filter((i) => allowed.has(i));
        }
      }

      st.sourceStartIndex = sliceIndices[0] ?? 0;
      st.sourceEndIndex = sliceIndices.at(-1) ?? -1;

      for (let localIdx = 0; localIdx < sliceIndices.length; localIdx += 1) {
        const srcIdx = sliceIndices[localIdx];
        const srcNode = rootKids[srcIdx];
        if (!srcNode) continue;
        const sourceBlockId = getBlockId(srcNode);
        let compositeBlockId = sourceBlockId ?? `${st.id}:${localIdx}`;
        if (usedCompositeIds.has(compositeBlockId)) {
          compositeBlockId = `${st.id}:${compositeBlockId}:${localIdx}`;
        }
        usedCompositeIds.add(compositeBlockId);
        if (sourceBlockId) {
          idMap.set(compositeBlockId, sourceBlockId);
        }
        const cloned = cloneValue(srcNode);
        const compositeNode = isElementNode(cloned)
          ? setNodeId(cloned, compositeBlockId)
          : cloned;
        const compositeBlockIndex = blocks.length;
        blocks.push(compositeNode);
        map.push({
          compositeBlockId,
          compositeBlockIndex,
          docId: st.docId,
          excerptId: st.id,
          localBlockIndex: localIdx,
          root: st.root,
          sourceBlockId,
          sourceBlockIndex: srcIdx,
        });
      }

      st.blockCount = sliceIndices.length;
      st.endBlockIndex = st.startBlockIndex + st.blockCount;
      st.writable = st.status === 'ready' && !st.readOnly && !lensReadOnly;
    }

    return { blocks, idMap, map };
  };

  const replaceCompositeChildren = (nextBlocks: readonly Descendant[]) => {
    if (!compEd?.tx) return;
    const targetChildren =
      nextBlocks.length > 0
        ? nextBlocks
        : [{ children: [{ text: '' }], type: 'paragraph' }];
    const currentChildren = childrenGet(compEd) ?? [];
    if (sameValue(currentChildren, targetChildren)) return;
    reconciling = true;
    try {
      compEd.tx(
        (tx) => {
          valueReplace(tx, targetChildren);
        },
        { merge: false, origin: 'multibuffer:reconcile', save: false }
      );
    } finally {
      reconciling = false;
    }
  };

  const reconcile = (writeComposite: boolean, emit = true) => {
    if (disposed) return;
    const { blocks, idMap, map } = computeProjection();
    blockMap = map;
    compositeIdToSourceId = idMap;
    publicExcerpts = excerptStates.map(toPublicExcerpt);
    if (writeComposite) {
      replaceCompositeChildren(blocks);
    }
    if (emit) notify();
    else cachedSnapshot = buildSnapshot();
  };

  const makeExcerptState = (
    input: ExcerptInput,
    excerptIndex: number
  ): InternalExcerptState => {
    seq += 1;
    const docId = normalizeDocId(input.doc);
    const readOnly = input.readOnly ?? options.readOnly ?? false;
    return {
      ...(input.authored ? { authored: input.authored } : {}),
      blockCount: 0,
      docId,
      endBlockIndex: 0,
      excerptIndex,
      id: input.id ?? `excerpt-${seq}`,
      ...(input.lens ? { lens: input.lens } : {}),
      meta: input.meta ?? {},
      range: input.range ?? { kind: 'full' },
      readOnly,
      root: input.root ?? 'main',
      sourceEndIndex: -1,
      sourceStartIndex: 0,
      startBlockIndex: 0,
      status: 'ready',
      writable: !readOnly,
    };
  };

  const syncCompositeCommitToSources = (
    beforeChildren: readonly Descendant[],
    afterChildren: readonly Descendant[]
  ) => {
    if (!workspace || blockMap.length === 0) return;

    // Identify modified range between beforeChildren and afterChildren.
    let prefix = 0;
    const minLen = Math.min(beforeChildren.length, afterChildren.length);
    while (
      prefix < minLen &&
      sameValue(beforeChildren[prefix], afterChildren[prefix])
    ) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < minLen - prefix &&
      sameValue(
        beforeChildren[beforeChildren.length - 1 - suffix],
        afterChildren[afterChildren.length - 1 - suffix]
      )
    ) {
      suffix += 1;
    }
    const beforeEnd = beforeChildren.length - suffix;
    const afterEnd = afterChildren.length - suffix;
    if (prefix >= beforeEnd && prefix >= afterEnd) return;

    // Find affected excerpts in [prefix, beforeEnd).
    const touchedExcerptIds = new Set<string>();
    const scanStart = Math.min(prefix, blockMap.length - 1);
    const scanEnd = Math.max(prefix + 1, Math.min(beforeEnd, blockMap.length));
    for (let i = scanStart; i < scanEnd; i += 1) {
      const m = blockMap[i];
      if (m) touchedExcerptIds.add(m.excerptId);
    }
    if (touchedExcerptIds.size === 0) return;

    if (
      touchedExcerptIds.size > 1 &&
      beforeChildren.length !== afterChildren.length
    ) {
      emitRefusal(
        'cross-excerpt-boundary',
        'Edits cannot merge or delete across separate excerpts.'
      );
      reconcile(true);
      return;
    }

    // Apply per-excerpt edits to owning source editors.
    const deltaLen = afterChildren.length - beforeChildren.length;
    const excerptUpdates: Array<{
      readonly nextSlice: Descendant[];
      readonly st: InternalExcerptState;
    }> = [];

    const excerptStateById = new Map(excerptStates.map((e) => [e.id, e]));
    for (const excerptId of touchedExcerptIds) {
      const st = excerptStateById.get(excerptId);
      if (!st) continue;
      if (!st.writable || st.readOnly) {
        emitRefusal('read-only', `Excerpt "${st.id}" is read-only.`, {
          docId: st.docId,
          excerptId: st.id,
        });
        reconcile(true);
        return;
      }

      const lens = st.lens as LensRuntimeLike | undefined;
      const exStart = st.startBlockIndex;
      const exEndBefore = st.endBlockIndex;
      const exEndAfter =
        touchedExcerptIds.size === 1 ? exEndBefore + deltaLen : exEndBefore;

      // Check per-block lens writability / removal permissions.
      const lensBlocks =
        lens?.blocks ??
        (
          lens as
            | {
                readonly definition?: {
                  readonly blocks?: LensRuntimeLike['blocks'];
                };
              }
            | undefined
        )?.definition?.blocks;
      if (lensBlocks) {
        const srcEd = getSourceEditor(st.docId);
        const srcKids = srcEd ? getRootChildren(valueGet(srcEd), st.root) : [];
        for (
          let ci = Math.max(exStart, prefix);
          ci < Math.min(exEndBefore, beforeEnd);
          ci += 1
        ) {
          const mapping = blockMap[ci];
          if (!mapping) continue;
          const srcBlock = srcKids[mapping.sourceBlockIndex];
          if (!srcBlock || !isElementNode(srcBlock)) continue;
          if (
            typeof lensBlocks.writable === 'function' &&
            !lensBlocks.writable(srcBlock)
          ) {
            emitRefusal(
              'lens-denied',
              'Block is not writable under the active excerpt lens.',
              { docId: st.docId, excerptId: st.id }
            );
            reconcile(true);
            return;
          }
          if (
            exEndAfter < exEndBefore &&
            typeof lensBlocks.canRemove === 'function' &&
            !lensBlocks.canRemove(srcBlock)
          ) {
            emitRefusal(
              'lens-denied',
              'Block cannot be removed under the active excerpt lens.',
              { docId: st.docId, excerptId: st.id }
            );
            reconcile(true);
            return;
          }
        }
      }

      const nextSlice: Descendant[] = [];
      for (let ci = exStart; ci < exEndAfter; ci += 1) {
        const node = afterChildren[ci];
        if (!node) continue;
        const cloned = cloneValue(node);
        const compId = getBlockId(cloned);
        const sourceId = compId ? compositeIdToSourceId.get(compId) : undefined;
        if (sourceId !== undefined) {
          nextSlice.push(setNodeId(cloned, sourceId));
        } else if (compId && compId.startsWith(`${st.id}:`)) {
          nextSlice.push(setNodeId(cloned, null));
        } else {
          nextSlice.push(cloned);
        }
      }
      excerptUpdates.push({ nextSlice, st });
    }

    let txid: string | undefined;
    if (excerptUpdates.length > 1) {
      txSeq += 1;
      txid = `mb-tx-${txSeq}`;
    }
    syncingToSource = true;
    try {
      for (const { nextSlice, st } of excerptUpdates) {
        const srcEd = getSourceEditor(st.docId);
        if (!srcEd?.tx) continue;
        const srcRoot = st.root === 'main' ? undefined : st.root;
        const srcStart = st.sourceStartIndex;
        const removeCount = Math.max(
          0,
          st.sourceEndIndex - st.sourceStartIndex + 1
        );
        const curSlice = getRootChildren(valueGet(srcEd), st.root).slice(
          srcStart,
          srcStart + removeCount
        );
        let slicePrefix = 0;
        const sliceMinLen = Math.min(curSlice.length, nextSlice.length);
        while (
          slicePrefix < sliceMinLen &&
          sameValue(curSlice[slicePrefix], nextSlice[slicePrefix])
        ) {
          slicePrefix += 1;
        }
        let sliceSuffix = 0;
        while (
          sliceSuffix < sliceMinLen - slicePrefix &&
          sameValue(
            curSlice[curSlice.length - 1 - sliceSuffix],
            nextSlice[nextSlice.length - 1 - sliceSuffix]
          )
        ) {
          sliceSuffix += 1;
        }
        const remSliceCount = curSlice.length - slicePrefix - sliceSuffix;
        const insSlice = nextSlice.slice(
          slicePrefix,
          nextSlice.length - sliceSuffix
        );
        if (remSliceCount === 0 && insSlice.length === 0) continue;
        srcEd.tx(
          (tx) => {
            if (remSliceCount > 0) {
              nodesReplaceChildren(tx, [], {
                at: [],
                count: remSliceCount,
                index: srcStart + slicePrefix,
                root: srcRoot,
              });
            }
            if (insSlice.length > 0) {
              nodesInsert(tx, insSlice, {
                at: [srcStart + slicePrefix],
                root: srcRoot,
              });
            }
          },
          {
            ...(options.author ? { author: options.author } : {}),
            merge: false,
            origin: options.origin ?? WORKSPACE_MULTIBUFFER_ORIGIN,
            ...(txid !== undefined ? { txid } : {}),
          }
        );
      }
    } finally {
      syncingToSource = false;
    }

    // Refresh metadata and mappings without clobbering the live composite selection.
    reconcile(false);
  };

  const stopCompositeSub =
    typeof compEd?.subscribeCommit === 'function'
      ? compEd.subscribeCommit((commit) => {
          if (disposed || reconciling || !commit.docChanged) return;
          syncCompositeCommitToSources(
            commit.before.children,
            commit.after.children
          );
        })
      : null;

  const LOCK_REFUSAL_PORT: PortToken<
    (
      listener: (event: {
        readonly path?: readonly number[];
        readonly reason?: string;
      }) => void
    ) => () => void
  > = {
    description: 'lock.onRefusal',
    id: Symbol.for('platejs.port.lock.onRefusal'),
  };
  const onLockRefusal = compEd?.getPort?.(LOCK_REFUSAL_PORT);
  const stopLockRefusalSub =
    typeof onLockRefusal === 'function'
      ? onLockRefusal((event) => {
          if (disposed || reconciling) return;
          const blockIdx =
            Array.isArray(event.path) && typeof event.path[0] === 'number'
              ? event.path[0]
              : -1;
          const mapping = blockIdx >= 0 ? blockMap[blockIdx] : undefined;
          const st = mapping
            ? excerptStates.find((e) => e.id === mapping.excerptId)
            : undefined;
          if (st && (!st.writable || st.readOnly)) {
            emitRefusal('read-only', `Excerpt "${st.id}" is read-only.`, {
              docId: st.docId,
              excerptId: st.id,
            });
          } else {
            emitRefusal(
              'lens-denied',
              'Block is not writable under the active excerpt lens.',
              st ? { docId: st.docId, excerptId: st.id } : undefined
            );
          }
        })
      : null;

  const stopWorkspaceDeltaSub = workspace
    ? workspace.subscribeDeltas((delta) => {
        if (disposed || syncingToSource) return;
        const trackedDocs = new Set(excerptStates.map((e) => e.docId));
        const affectsExcerpt = delta.entries.some(
          (entry) =>
            entry.kind === 'clear' ||
            ((entry.kind === 'remove' ||
              entry.kind === 'invalidate-content' ||
              (entry.kind === 'upsert' && entry.bodyChanged)) &&
              trackedDocs.has(entry.docId))
        );
        if (affectsExcerpt) {
          reconcile(true);
        }
      })
    : null;

  if (options.excerpts?.length) {
    excerptStates = options.excerpts.map((inp, idx) =>
      makeExcerptState(inp, idx)
    );
    refreshDocSubscriptions();
    reconcile(true, false);
  }

  const locateBlock = (
    compositeBlockIndex: number
  ): MultiBufferLocation | null => {
    const mapping = blockMap[compositeBlockIndex];
    if (!mapping) return null;
    const excerpt = publicExcerpts.find((e) => e.id === mapping.excerptId);
    if (!excerpt) return null;
    return {
      compositeBlockId: mapping.compositeBlockId,
      compositeBlockIndex: mapping.compositeBlockIndex,
      docId: mapping.docId,
      excerpt,
      localBlockIndex: mapping.localBlockIndex,
      root: mapping.root,
      sourceBlockId: mapping.sourceBlockId,
      sourcePath: [mapping.sourceBlockIndex],
    };
  };

  const locatePoint = (point: Point): MultiBufferPointLocation | null => {
    const blockIdx = point.path[0];
    if (typeof blockIdx !== 'number') return null;
    const loc = locateBlock(blockIdx);
    if (!loc) return null;
    return {
      ...loc,
      sourcePoint: {
        offset: point.offset,
        path: [loc.sourcePath[0], ...point.path.slice(1)],
        ...(loc.root !== 'main' ? { root: loc.root } : {}),
      },
    };
  };

  const toCompositeBlockIndex = (
    excerptId: string,
    target: number | string
  ): number | null => {
    const ex = publicExcerpts.find((e) => e.id === excerptId);
    if (!ex || ex.blockCount === 0) return null;
    if (typeof target === 'number') {
      if (target < 0 || target >= ex.blockCount) return null;
      return ex.startBlockIndex + target;
    }
    const hit = blockMap.find(
      (m) => m.excerptId === excerptId && m.sourceBlockId === target
    );
    return hit ? hit.compositeBlockIndex : null;
  };

  const toCompositePoint = (
    excerptId: string,
    sourcePoint: Point
  ): Point | null => {
    const srcBlockIdx = sourcePoint.path[0];
    if (typeof srcBlockIdx !== 'number') return null;
    const hit = blockMap.find(
      (m) => m.excerptId === excerptId && m.sourceBlockIndex === srcBlockIdx
    );
    if (!hit) return null;
    return {
      offset: sourcePoint.offset,
      path: [hit.compositeBlockIndex, ...sourcePoint.path.slice(1)],
    };
  };

  const setSelection = (
    selection: Selection | Range | null
  ): Selection | null => {
    if (disposed || selection === null || blockMap.length === 0) {
      reconciling = true;
      try {
        compEd.tx?.((tx) => tx.setSelection(null), { save: false });
      } finally {
        reconciling = false;
      }
      notify();
      return null;
    }
    const normalized: Selection =
      'kind' in selection
        ? selection
        : {
            anchor: selection.anchor,
            focus: selection.focus,
            kind: 'text',
          };
    reconciling = true;
    try {
      compEd.tx?.((tx) => tx.setSelection(normalized), { save: false });
    } finally {
      reconciling = false;
    }
    notify();
    return selectionGet(compEd) ?? normalized;
  };

  const replaceRanges = (
    edits: readonly MultiBufferRangeEdit[],
    editOptions?: MultiBufferEditOptions
  ): MultiBufferEditResult => {
    if (disposed) {
      return emitRefusal('disposed', 'MultiBuffer has been destroyed.');
    }
    if (edits.length === 0) return { status: 'unchanged' };
    if (blockMap.length === 0) {
      return emitRefusal(
        'empty-buffer',
        'MultiBuffer has no projected blocks.'
      );
    }
    const docIds = new Set<DocId>();
    const excerptIds = new Set<string>();
    const sorted = [...edits].sort((a, b) => {
      const len = Math.min(
        a.range.anchor.path.length,
        b.range.anchor.path.length
      );
      for (let i = 0; i < len; i += 1) {
        if (a.range.anchor.path[i] !== b.range.anchor.path[i]) {
          return b.range.anchor.path[i] - a.range.anchor.path[i];
        }
      }
      return b.range.anchor.offset - a.range.anchor.offset;
    });
    for (const edit of sorted) {
      const startLoc = locatePoint(edit.range.anchor);
      const endLoc = locatePoint(edit.range.focus);
      if (!startLoc || !endLoc) {
        return emitRefusal(
          'invalid-range',
          'Range does not map to a projected block.'
        );
      }
      if (startLoc.excerpt.id !== endLoc.excerpt.id) {
        return emitRefusal(
          'cross-excerpt-boundary',
          'Range spans multiple excerpts.'
        );
      }
      if (!startLoc.excerpt.writable) {
        return emitRefusal('read-only', 'Excerpt is read-only.', {
          docId: startLoc.docId,
          excerptId: startLoc.excerpt.id,
        });
      }
      docIds.add(startLoc.docId);
      excerptIds.add(startLoc.excerpt.id);
    }
    txSeq += 1;
    const txid = editOptions?.txid ?? `mb-tx-${txSeq}`;
    compEd.tx(
      (tx) => {
        for (const edit of sorted) {
          tx.setSelection({
            anchor: edit.range.anchor,
            focus: edit.range.focus,
            kind: 'text',
          });
          textInsert(tx, edit.text);
        }
      },
      {
        ...(editOptions?.author ? { author: editOptions.author } : {}),
        origin:
          editOptions?.origin ?? options.origin ?? WORKSPACE_MULTIBUFFER_ORIGIN,
        txid,
      }
    );
    return {
      docIds: [...docIds],
      excerptIds: [...excerptIds],
      status: 'committed',
      txid,
    };
  };

  return {
    destroy: () => {
      if (disposed) return;
      disposed = true;
      stopCompositeSub?.();
      stopLockRefusalSub?.();
      stopWorkspaceDeltaSub?.();
      for (const unsub of docHandleUnsubs.values()) unsub();
      docHandleUnsubs.clear();
      listeners.clear();
      excerptStates = [];
      publicExcerpts = [];
      blockMap = [];
      compEd?.destroy?.();
    },
    editor: compositeEditor,
    excerpt: (id) => publicExcerpts.find((e) => e.id === id) ?? null,
    excerpts: () => publicExcerpts,
    expandExcerpt: (id, delta) => {
      const st = excerptStates.find((e) => e.id === id);
      if (!st) return null;
      if (st.range.kind === 'blocks') {
        st.range = {
          ...st.range,
          contextAfter: Math.max(
            0,
            (st.range.contextAfter ?? 0) + (delta.after ?? 0)
          ),
          contextBefore: Math.max(
            0,
            (st.range.contextBefore ?? 0) + (delta.before ?? 0)
          ),
        };
      }
      reconcile(true);
      return publicExcerpts.find((e) => e.id === id) ?? null;
    },
    insertExcerpts: (inputs, atIndex) => {
      const idx = Math.max(
        0,
        Math.min(atIndex ?? excerptStates.length, excerptStates.length)
      );
      const created = inputs.map((inp, i) => makeExcerptState(inp, idx + i));
      excerptStates.splice(idx, 0, ...created);
      refreshDocSubscriptions();
      reconcile(true);
      return created.map((e) => e.id);
    },
    locateBlock,
    locatePoint,
    removeExcerpts: (ids) => {
      const removeSet = new Set(ids);
      const before = excerptStates.length;
      excerptStates = excerptStates.filter((e) => !removeSet.has(e.id));
      const removed = before - excerptStates.length;
      if (removed > 0) {
        refreshDocSubscriptions();
        reconcile(true);
      }
      return removed;
    },
    replaceRanges,
    setExcerpts: (inputs) => {
      excerptStates = inputs.map((inp, i) => makeExcerptState(inp, i));
      refreshDocSubscriptions();
      reconcile(true);
      return publicExcerpts.map((e) => e.id);
    },
    setSelection,
    snapshot: () => cachedSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toCompositeBlockIndex,
    toCompositePoint,
    updateExcerpt: (id, patch) => {
      const st = excerptStates.find((e) => e.id === id);
      if (!st) return null;
      if (patch.authored !== undefined) {
        st.authored = patch.authored ?? undefined;
      }
      if (patch.lens !== undefined) {
        st.lens = patch.lens ?? undefined;
      }
      if (patch.meta !== undefined) st.meta = patch.meta;
      if (patch.range !== undefined) st.range = patch.range;
      if (patch.readOnly !== undefined) st.readOnly = patch.readOnly;
      reconcile(true);
      return publicExcerpts.find((e) => e.id === id) ?? null;
    },
  };
}
