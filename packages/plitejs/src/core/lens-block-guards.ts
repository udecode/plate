import {
  type Element,
  ElementApi,
  type ReadElement,
} from '../interfaces/element';
import { EditorLensError, type LensBlockContext } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { getDefined } from '../internal/get-defined';
import { getLensIndexHost } from './active-scope';
import type { LensSession } from './lens-runtime';
import { createFallbackSchemaView } from './lens-tree-utils';
import type { LensProjectionSnapshot } from './lens-types';
import { EditorReadOnlyError } from './refusal';

const getRegisteredLensIndexHost = () => getLensIndexHost();

export const assertBlocksWritable = (
  session: LensSession,
  canonicalIndices: readonly number[],
  root: string,
  snap: LensProjectionSnapshot
): void => {
  if (session.isBlocksReadOnly()) {
    throw new EditorReadOnlyError(
      'Cannot edit blocks through a read-only lens view.'
    );
  }

  const mapping = snap.rootMappings.get(root);

  if (!mapping || mapping.missingSubtree) {
    throw new EditorLensError(
      'subtree-missing',
      'Focused subtree container is missing.'
    );
  }

  const schemaView =
    getRegisteredLensIndexHost()?.createSchemaView(session.owner) ??
    createFallbackSchemaView(session.owner);

  for (const cIdx of canonicalIndices) {
    if (!mapping.canonicalToView.has(cIdx)) {
      throw new EditorLensError(
        'hidden-target',
        'Cannot edit a hidden block through this lens.'
      );
    }
    if (mapping.prunedCanonicalIndices.has(cIdx)) {
      throw new EditorLensError(
        'hidden-target',
        'Cannot edit a block containing hidden descendants through this lens.'
      );
    }

    const block = mapping.canonicalChildren[cIdx];

    if (!block || !ElementApi.isElement(block)) continue;

    for (let s = 0; s < session.internal.stages.length; s += 1) {
      const stage = getDefined(session.internal.stages[s]);

      if (!stage.blocks?.writable) continue;
      const stageFrame = getDefined(snap.stageSnapshots[s]);
      const stageCtx = session.buildStageReadContext(
        root,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        s,
        snap.baseLane,
        stageFrame.prepared
      );
      const blockFrame = stageFrame.rootBlockFrames.get(root);
      const stageChildren = (blockFrame?.children ??
        mapping.projectedChildren) as readonly ReadElement[];
      const fullCanonicalPath = [...mapping.basePath, cIdx];
      const stageCanonicalIdx =
        blockFrame && blockFrame.basePath.length < fullCanonicalPath.length
          ? getDefined(fullCanonicalPath[blockFrame.basePath.length])
          : cIdx;
      const stageChildIndex =
        blockFrame?.canonicalToStageIndex.get(stageCanonicalIdx) ??
        mapping.canonicalToView.get(cIdx) ??
        0;
      const stageBlock = stageChildren[stageChildIndex] ?? block;
      const blockCtx: LensBlockContext = Object.freeze({
        ...stageCtx,
        childIndex: stageChildIndex,
        siblings: stageChildren,
      });

      if (!stage.blocks.writable(stageBlock, blockCtx)) {
        throw new EditorLensError(
          'write-denied',
          'Lens blocks.writable denied editing this block.'
        );
      }
    }
  }
};

export const assertEnclosingContainersWritable = (
  session: LensSession,
  root: string,
  snap: LensProjectionSnapshot
): void => {
  const mapping = snap.rootMappings.get(root);

  if (!mapping || mapping.basePath.length === 0) return;

  const schemaView =
    getRegisteredLensIndexHost()?.createSchemaView(session.owner) ??
    createFallbackSchemaView(session.owner);

  for (let s = 0; s < session.internal.stages.length; s += 1) {
    const stage = getDefined(session.internal.stages[s]);

    if (!stage.blocks?.writable) continue;
    const stageFrame = getDefined(snap.stageSnapshots[s]);
    const blockFrame = stageFrame.rootBlockFrames.get(root);

    if (!blockFrame || blockFrame.basePath.length >= mapping.basePath.length) {
      continue;
    }
    const enclosingCanonicalIdx = getDefined(
      mapping.basePath[blockFrame.basePath.length]
    );
    const stageChildIndex = blockFrame.canonicalToStageIndex.get(
      enclosingCanonicalIdx
    );

    if (stageChildIndex === undefined) continue;
    const stageChildren = blockFrame.children as readonly ReadElement[];
    const stageBlock = stageChildren[stageChildIndex];

    if (!stageBlock || !ElementApi.isElement(stageBlock)) continue;
    const stageCtx = session.buildStageReadContext(
      root,
      stageFrame.document,
      stageFrame.sessionRecords,
      stageFrame.recordsApi,
      schemaView,
      s,
      snap.baseLane,
      stageFrame.prepared
    );
    const blockCtx: LensBlockContext = Object.freeze({
      ...stageCtx,
      childIndex: stageChildIndex,
      siblings: stageChildren,
    });

    if (!stage.blocks.writable(stageBlock, blockCtx)) {
      throw new EditorLensError(
        'write-denied',
        'Lens blocks.writable denied editing inside a non-writable hoisted container.'
      );
    }
  }
};

export const assertBlocksRemovable = (
  session: LensSession,
  canonicalIndices: readonly number[],
  root: string,
  snap: LensProjectionSnapshot
): void => {
  assertBlocksWritable(session, canonicalIndices, root, snap);

  const mapping = getDefined(snap.rootMappings.get(root));
  const schemaView =
    getRegisteredLensIndexHost()?.createSchemaView(session.owner) ??
    createFallbackSchemaView(session.owner);

  for (const cIdx of canonicalIndices) {
    if (mapping.protectedAnchorCanonicalIndices.has(cIdx)) {
      throw new EditorLensError(
        'delete-denied',
        'Cannot remove a protected hoisted anchor block.'
      );
    }
    const block = mapping.canonicalChildren[cIdx];

    if (!block || !ElementApi.isElement(block)) continue;
    for (let s = 0; s < session.internal.stages.length; s += 1) {
      const stage = getDefined(session.internal.stages[s]);

      if (!stage.blocks?.canRemove) continue;
      const stageFrame = getDefined(snap.stageSnapshots[s]);
      const stageCtx = session.buildStageReadContext(
        root,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        s,
        snap.baseLane,
        stageFrame.prepared
      );
      const blockFrame = stageFrame.rootBlockFrames.get(root);
      const stageChildren = (blockFrame?.children ??
        mapping.projectedChildren) as readonly ReadElement[];
      const fullCanonicalPath = [...mapping.basePath, cIdx];
      const stageCanonicalIdx =
        blockFrame && blockFrame.basePath.length < fullCanonicalPath.length
          ? getDefined(fullCanonicalPath[blockFrame.basePath.length])
          : cIdx;
      const stageChildIndex =
        blockFrame?.canonicalToStageIndex.get(stageCanonicalIdx) ??
        mapping.canonicalToView.get(cIdx) ??
        0;
      const stageBlock = stageChildren[stageChildIndex] ?? block;
      const blockCtx: LensBlockContext = Object.freeze({
        ...stageCtx,
        childIndex: stageChildIndex,
        siblings: stageChildren,
      });

      if (!stage.blocks.canRemove(stageBlock, blockCtx)) {
        throw new EditorLensError(
          'delete-denied',
          'Lens blocks.canRemove denied removing this block.'
        );
      }
    }
  }
};

/**
 * Run `prepareInsert` (`inner -> outer`) and `canInsert` across all stages on newly inserted blocks.
 */
export const prepareInsertedBlocks = <T extends Descendant>(
  session: LensSession,
  nodes: readonly T[],
  root: string,
  snap: LensProjectionSnapshot
): T[] => {
  if (session.isBlocksReadOnly()) {
    throw new EditorReadOnlyError(
      'Cannot insert blocks through a read-only lens view.'
    );
  }

  const schemaView =
    getRegisteredLensIndexHost()?.createSchemaView(session.owner) ??
    createFallbackSchemaView(session.owner);

  return nodes.map((rawNode) => {
    if (!ElementApi.isElement(rawNode)) return rawNode;

    let current: Element = rawNode;

    // Apply prepareInsert inner -> outer, checking canInsert at each stage.
    for (let s = session.internal.stages.length - 1; s >= 0; s -= 1) {
      const stage = getDefined(session.internal.stages[s]);
      const stageFrame = getDefined(snap.stageSnapshots[s]);
      const stageCtx = session.buildStageReadContext(
        root,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        s,
        snap.baseLane,
        stageFrame.prepared
      );

      if (stage.blocks?.prepareInsert) {
        current = stage.blocks.prepareInsert(current, stageCtx);
      }
      if (
        stage.blocks?.canInsert &&
        !stage.blocks.canInsert(current, stageCtx)
      ) {
        throw new EditorLensError(
          'create-denied',
          'Lens blocks.canInsert denied inserting this block.'
        );
      }
    }

    return current as unknown as T;
  });
};
