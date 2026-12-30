import {
  type DocumentJSON,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type Point,
  point as makePoint,
  valueOf,
} from '../../core';
import type { Workspace } from '../client-types';
import type { DocUrl } from '../documents';
import type { DocId } from '../types';
import {
  cloneValue,
  isSafeObjectKey,
  type WorkspaceLensLike,
} from '../value-utils.internal';
import type {
  ExcerptInput,
  ExcerptRange,
  ExcerptStatus,
  MultiBufferExcerpt,
  MultiBufferLocation,
  MultiBufferPointLocation,
} from './types';

export interface InternalExcerptState {
  authored?: ExcerptInput['authored'];
  blockCount: number;
  readonly docId: DocId;
  endBlockIndex: number;
  excerptIndex: number;
  readonly id: string;
  lens?: WorkspaceLensLike;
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

export interface CompositeBlockMapping {
  readonly compositeBlockId: string;
  readonly compositeBlockIndex: number;
  readonly docId: DocId;
  readonly excerptId: string;
  readonly localBlockIndex: number;
  readonly root: string;
  readonly sourceBlockId: string | null;
  readonly sourceBlockIndex: number;
}

export type LensRuntimeLike = {
  readonly blocks?: {
    readonly canRemove?: (block: ElementNode) => boolean;
    readonly select?: (
      children: readonly NodeJSON[]
    ) => readonly number[] | undefined;
    readonly writable?: (block: ElementNode) => boolean;
  };
  readonly definition?: {
    readonly blocks?: {
      readonly canRemove?: (block: ElementNode) => boolean;
      readonly select?: (
        children: readonly NodeJSON[]
      ) => readonly number[] | undefined;
      readonly writable?: (block: ElementNode) => boolean;
    };
  };
  readonly project?: (
    nodes: readonly NodeJSON[]
  ) => readonly NodeJSON[] | DocumentJSON;
  readonly projectValue?: (doc: DocumentJSON) => DocumentJSON;
  readonly readOnly?: boolean;
};

export function normalizeDocId(doc: DocId | DocUrl): DocId {
  return String(doc)
    .replace(/^(?:doc:\/\/|plate:\/\/doc\/)/, '')
    .split(/[?#]/)[0] as DocId;
}

export function getBlockId(node: NodeJSON | undefined): string | null {
  if (!node || !isElementNode(node)) return null;
  return typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
}

export function getRootChildren(
  doc: DocumentJSON,
  root: string
): readonly NodeJSON[] {
  if (root === 'main' || !root) return doc.children;
  return isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : [];
}

export function setNodeId(node: NodeJSON, id: string | null): NodeJSON {
  if (!isElementNode(node)) return node;
  if (id === null) {
    const next = { ...node } as Record<string, unknown>;
    delete next.id;
    return next as unknown as ElementNode;
  }
  return { ...node, id };
}

export function getLensBlocks(lens: LensRuntimeLike | undefined) {
  return lens?.blocks ?? lens?.definition?.blocks;
}

export const toPublicExcerpt = (st: InternalExcerptState): MultiBufferExcerpt =>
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

export function computeMultiBufferProjection<TSourceEditor>(
  workspace: Workspace<TSourceEditor> | null,
  excerptStates: readonly InternalExcerptState[]
): {
  readonly blocks: NodeJSON[];
  readonly idMap: Map<string, string>;
  readonly map: CompositeBlockMapping[];
} {
  const blocks: NodeJSON[] = [];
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
    if (!srcEd || !('state' in srcEd)) {
      st.blockCount = 0;
      st.endBlockIndex = st.startBlockIndex;
      st.sourceStartIndex = 0;
      st.sourceEndIndex = -1;
      st.status = handle.status();
      st.writable = false;
      continue;
    }

    const rawDoc = valueOf(srcEd);
    let rootKids: readonly NodeJSON[];
    if (typeof lens?.projectValue === 'function') {
      rootKids = getRootChildren(lens.projectValue(rawDoc), st.root);
    } else if (typeof lens?.project === 'function') {
      const projected = lens.project(getRootChildren(rawDoc, st.root));
      rootKids = Array.isArray(projected)
        ? (projected as readonly NodeJSON[])
        : getRootChildren(projected as DocumentJSON, st.root);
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

    const lensBlocks = getLensBlocks(lens);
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
}

export function locateCompositeBlock(
  blockMap: readonly CompositeBlockMapping[],
  publicExcerpts: readonly MultiBufferExcerpt[],
  compositeBlockIndex: number
): MultiBufferLocation | null {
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
}

export function locateCompositePoint(
  compEd: Editor,
  getSourceEditor: (docId: DocId) => Editor | null,
  blockMap: readonly CompositeBlockMapping[],
  publicExcerpts: readonly MultiBufferExcerpt[],
  at: Point
): MultiBufferPointLocation | null {
  const located = compEd.doc.path(at);
  const blockIdx = located?.path[0];
  if (typeof blockIdx !== 'number' || !located) return null;
  const loc = locateCompositeBlock(blockMap, publicExcerpts, blockIdx);
  if (!loc) return null;
  const srcRoot = loc.root !== 'main' ? loc.root : undefined;
  const srcPath = [loc.sourcePath[0], ...located.path.slice(1)];
  const srcEd = getSourceEditor(loc.docId);
  const sourcePoint =
    srcEd?.doc.point(srcPath, located.offset, srcRoot, at.assoc) ??
    makePoint(at.pos, srcRoot, at.assoc);
  return {
    ...loc,
    sourcePoint,
  };
}

export function findCompositeBlockIndex(
  blockMap: readonly CompositeBlockMapping[],
  publicExcerpts: readonly MultiBufferExcerpt[],
  excerptId: string,
  target: number | string
): number | null {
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
}

export function findCompositePoint(
  compEd: Editor,
  getSourceEditor: (docId: DocId) => Editor | null,
  blockMap: readonly CompositeBlockMapping[],
  excerptId: string,
  sourcePoint: Point
): Point | null {
  const firstMapping = blockMap.find((m) => m.excerptId === excerptId);
  if (!firstMapping) return null;
  const srcEd = getSourceEditor(firstMapping.docId);
  const located = srcEd?.doc.path(sourcePoint);
  const srcBlockIdx = located?.path[0];
  if (typeof srcBlockIdx !== 'number' || !located) return null;
  const hit = blockMap.find(
    (m) => m.excerptId === excerptId && m.sourceBlockIndex === srcBlockIdx
  );
  if (!hit) return null;
  return compEd.doc.point(
    [hit.compositeBlockIndex, ...located.path.slice(1)],
    located.offset,
    undefined,
    sourcePoint.assoc
  );
}
