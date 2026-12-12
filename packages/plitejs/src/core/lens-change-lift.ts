import type {
  AnyEditor as Editor,
  EditorDocumentValue,
} from '../interfaces/editor';
import { ElementApi, type Element } from '../interfaces/element';
import type { EditorJsonValue } from '../interfaces/json';
import { EditorLensError } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { getDefined } from '../internal/get-defined';
import { hasAuthoredRuntime } from './authored-runtime';
import {
  DocumentChange,
  createV4DocumentChange,
  hasAuthoritativeV4Source,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
} from './change/document-change';
import { cloneJson, jsonEqual } from './change/json';
import type { JsonElementNode, JsonEditorValue } from './change/tokens';
import { applyV4Steps } from './change/v4/apply';
import {
  applyRecordPropDelta,
  touchedRecordDeltaKeys,
} from './change/v4/record-delta';
import {
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4Place,
  type V4RecordPropDelta,
  type V4RecordStep,
  type V4Step,
} from './change/v4/types';
import type {
  ActiveLensDraftScope,
  LensProjectionSnapshot,
  LensSession,
} from './lens-runtime';
import {
  type ElementTextMaskStack,
  buildTypedTextStream,
  collectProtectedSlices,
  deleteRangeCoversMaskedInline,
  isTextBearingChildren,
  mapViewChildIndexToCanonical,
  mapViewOffsetToCanonical,
  mapViewRangeToCanonical,
  mergeTextMaskStacksOnJoin,
  subtreeHasMaskedText,
  transformTextMaskStackAcrossStep,
  verifyProtectedTextSlicesPreserved,
} from './lens-text-mask';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import { AUTHORED_INTERNAL_RECORD_SETS } from './record-policy';
import { materializeRecordForPut } from './record-schema';
import {
  type RecordOps,
  type RecordStore,
  NO_RECORD_OPS,
  getRecordSetVersion,
  getValueRecords,
  hasRecord,
  readRecord,
} from './record-store';
import { EditorReadOnlyError } from './refusal';

const findInlineParentAndStreamOffset = (
  doc: EditorDocumentValue,
  inlineId: string
): Readonly<{ length: number; offset: number; parentId: string }> | null => {
  const walk = (
    children: readonly Descendant[]
  ): Readonly<{ length: number; offset: number; parentId: string }> | null => {
    for (const child of children) {
      if (!ElementApi.isElement(child)) continue;
      const parentId = (child as Readonly<{ id?: unknown }>).id;

      if (
        typeof parentId === 'string' &&
        isTextBearingChildren(child.children)
      ) {
        let cursor = 0;

        for (const sub of child.children) {
          if (ElementApi.isElement(sub)) {
            if ((sub as Readonly<{ id?: unknown }>).id === inlineId) {
              return {
                length: isTextBearingChildren(sub.children)
                  ? buildTypedTextStream(sub.children).length
                  : 0,
                offset: cursor,
                parentId,
              };
            }
            cursor += 1;
          } else {
            cursor += sub.text.length;
          }
        }
      }
      const nested = walk(child.children);

      if (nested) return nested;
    }

    return null;
  };

  const inMain = walk(doc.children);

  if (inMain) return inMain;
  if (doc.roots) {
    for (const children of Object.values(doc.roots)) {
      const found = walk(children);

      if (found) return found;
    }
  }

  return null;
};

const collectElementIds = (
  children: readonly Descendant[],
  out: Set<string>
): void => {
  for (const node of children) {
    if (!ElementApi.isElement(node)) continue;
    const { id } = node as Readonly<{ id?: unknown }>;

    if (typeof id === 'string' && id.length > 0) out.add(id);
    collectElementIds(node.children, out);
  }
};

const collectVisibleElementIds = (
  snap: LensProjectionSnapshot
): ReadonlySet<string> => {
  const ids = new Set<string>();

  for (const root of snap.visibleRoots) {
    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.missingSubtree) continue;
    collectElementIds(mapping.projectedChildren, ids);
  }

  return ids;
};

const findTopLevelElementIdIndex = (
  children: readonly Descendant[],
  targetId: string
): number => {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (
      child &&
      ElementApi.isElement(child) &&
      (child as Readonly<{ id?: unknown }>).id === targetId
    ) {
      return i;
    }
  }

  return -1;
};

const findElementByIdInDoc = (
  doc: EditorDocumentValue,
  targetId: string
): Readonly<{ root: string; topIndex: number }> | null => {
  const checkRoot = (root: string, children: readonly Descendant[]) => {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];

      if (!child || !ElementApi.isElement(child)) continue;
      const ids = new Set<string>();

      collectElementIds([child], ids);
      if (ids.has(targetId)) return { root, topIndex: i };
    }

    return null;
  };

  const inMain = checkRoot(MAIN_ROOT_KEY, doc.children);

  if (inMain) return inMain;
  if (doc.roots) {
    for (const [root, children] of Object.entries(doc.roots)) {
      const found = checkRoot(root, children);

      if (found) return found;
    }
  }

  return null;
};

const findChildIndexContainingId = (
  children: readonly Descendant[],
  targetId: string
): number => {
  const walk = (node: Descendant): boolean => {
    if (!ElementApi.isElement(node)) return false;
    if ((node as Readonly<{ id?: unknown }>).id === targetId) return true;

    return node.children.some(walk);
  };

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (child && walk(child)) return i;
  }

  return -1;
};

const findElementNodeByIdInDoc = (
  doc: EditorDocumentValue,
  targetId: string
): Element | null => {
  const walk = (children: readonly Descendant[]): Element | null => {
    for (const child of children) {
      if (!ElementApi.isElement(child)) continue;
      if ((child as Readonly<{ id?: unknown }>).id === targetId) return child;
      const nested = walk(child.children);

      if (nested) return nested;
    }

    return null;
  };

  const inMain = walk(doc.children);

  if (inMain) return inMain;
  if (doc.roots) {
    for (const children of Object.values(doc.roots)) {
      const found = walk(children);

      if (found) return found;
    }
  }

  return null;
};

let globalLensWriteIdSeed = 0;

const remintCollidingHiddenIds = (
  node: Descendant,
  curCanonicalDoc: EditorDocumentValue,
  visibleIds: ReadonlySet<string>,
  introducedIds: ReadonlySet<string>,
  mintId: () => string,
  idRemap: Map<string, string>,
  isReservedId?: (id: string) => boolean
): Descendant => {
  if (!ElementApi.isElement(node)) return node;

  const rawId = (node as Readonly<{ id?: unknown }>).id;
  let nextId = rawId;

  if (typeof rawId === 'string' && !introducedIds.has(rawId)) {
    const existing = findElementByIdInDoc(curCanonicalDoc, rawId);
    const collidesHidden =
      (existing !== null && !visibleIds.has(rawId)) ||
      (isReservedId?.(rawId) === true && !visibleIds.has(rawId));

    if (collidesHidden) {
      const minted = mintId();

      nextId = minted;
      idRemap.set(rawId, minted);
    }
  }

  let childrenChanged = false;
  const nextChildren = node.children.map((child) => {
    const reminted = remintCollidingHiddenIds(
      child,
      curCanonicalDoc,
      visibleIds,
      introducedIds,
      mintId,
      idRemap,
      isReservedId
    );

    if (reminted !== child) childrenChanged = true;

    return reminted;
  });

  if (nextId === rawId && !childrenChanged) return node;

  return {
    ...node,
    ...(typeof nextId === 'string' ? { id: nextId } : {}),
    children: nextChildren,
  };
};

export type LiftProjectedChangeOptions = Readonly<{
  isReservedId?: (id: string) => boolean;
  mintId?: () => string;
  skipHiddenIdRemint?: boolean;
}>;

/**
 * Lift a projected-space `DocumentChange` (recorded in lens-projected coordinates,
 * such as from `#3 createBranch(lensView).merge()`, projected `changes.apply`, or
 * `SyncServer` scoped writers) into a canonical `DocumentChange` bound to `canonicalBaseDoc`.
 *
 * - Maps `V4Place` root/index/offset slots through `viewToCanonical`, `basePath`, and `text.mask`.
 * - Rejects hidden targets, missing subtrees, gap-spanning joins, masked-span writes,
 *   contextual unmasking, and read-only blocks.
 * - Preserves client record `writeId`s 1-to-1 and converts mutable record `put` steps into
 *   field-granular `patch` steps over visible writable fields so hidden canonical fields survive.
 */
export const liftProjectedDocumentChange = (
  owner: Editor,
  session: LensSession,
  canonicalBaseDoc: EditorDocumentValue,
  canonicalBaseSession: RecordStore,
  projectedChange: DocumentChange,
  draftScope?: ActiveLensDraftScope,
  options?: LiftProjectedChangeOptions
): DocumentChange => {
  if (projectedChange.empty) return DocumentChange.empty;
  if (session.isReadOnly()) {
    throw new EditorReadOnlyError(
      'Cannot apply changes through a read-only lens view.'
    );
  }

  const schema = getCompiledEditorSchema(owner);
  const baseSnap = session.project(
    canonicalBaseDoc,
    canonicalBaseSession,
    'stored'
  );
  const baseProtectedSlices = collectProtectedSlices(baseSnap.elementTextMasks);
  const activeTextMasks = new Map<string, ElementTextMaskStack>(
    baseSnap.elementTextMasks
  );
  const splitOrJoinTargets = new Map<string, string[]>();
  const rawSteps = getV4Steps(projectedChange) ?? [];
  const rawRecordSteps = getV4RecordSteps(projectedChange) ?? [];
  const rawRecordOps = getInternalDocumentChangeRecords(projectedChange);

  // Track live canonical document as we lift steps sequentially so multi-step
  // projected changes (insert followed by edit/move) resolve newly introduced IDs.
  let curCanonicalDoc: EditorDocumentValue = canonicalBaseDoc;
  let curSnap: LensProjectionSnapshot = baseSnap;
  const liftedTreeSteps: V4Step[] = [];
  const liftedRecordSteps: V4RecordStep[] = [];
  let hiddenCollisionSeq = 0;

  const mintNonCollidingId = () => {
    if (options?.mintId) {
      let candidate = options.mintId();

      while (
        findElementByIdInDoc(curCanonicalDoc, candidate) !== null ||
        introducedIds.has(candidate) ||
        options.isReservedId?.(candidate) === true
      ) {
        candidate = options.mintId();
      }

      return candidate;
    }

    let candidate = `lens-node-${(globalLensWriteIdSeed += 1)}-${(hiddenCollisionSeq += 1)}`;

    while (
      findElementByIdInDoc(curCanonicalDoc, candidate) !== null ||
      introducedIds.has(candidate) ||
      options?.isReservedId?.(candidate) === true
    ) {
      candidate = `lens-node-${(globalLensWriteIdSeed += 1)}-${(hiddenCollisionSeq += 1)}`;
    }

    return candidate;
  };

  const refreshSnap = (nextDoc: EditorDocumentValue) => {
    curCanonicalDoc = nextDoc;
    curSnap = session.project(curCanonicalDoc, canonicalBaseSession, 'stored');
  };

  const applyTreeStepToCursor = (step: V4Step) => {
    const applied = applyV4Steps(
      curCanonicalDoc as unknown as JsonEditorValue,
      [step]
    ) as unknown as EditorDocumentValue;

    refreshSnap(applied);
  };

  const assertVisibleTargetId = (
    id: string,
    introducedIds: ReadonlySet<string>
  ) => {
    if (introducedIds.has(id)) return;
    const visibleIds = collectVisibleElementIds(curSnap);

    if (!visibleIds.has(id)) {
      throw new EditorLensError(
        'hidden-target',
        `Target element "${id}" is not visible in this lens.`
      );
    }

    const located = findElementByIdInDoc(curCanonicalDoc, id);

    if (located) {
      const mapping = curSnap.rootMappings.get(located.root);

      if (mapping && mapping.basePath.length === 0) {
        session.assertBlocksWritable([located.topIndex], located.root, curSnap);
      } else if (mapping && mapping.basePath.length > 0) {
        // Inside subtree: verify block writability of the subtree child holding `id` (or its descendant).
        const childIdx = findChildIndexContainingId(
          mapping.canonicalChildren,
          id
        );

        if (childIdx !== -1) {
          session.assertBlocksWritable([childIdx], located.root, curSnap);
        }
      }
    }
  };

  const liftPlace = (
    place: V4Place,
    introducedIds: ReadonlySet<string>
  ): V4Place => {
    if ('root' in place) {
      const { root } = place;
      const mapping = curSnap.rootMappings.get(root);

      if (!curSnap.visibleRoots.has(root)) {
        throw new EditorLensError(
          'hidden-target',
          `Root "${root}" is hidden by this lens.`
        );
      }
      if (!mapping || mapping.missingSubtree) {
        throw new EditorLensError(
          'subtree-missing',
          'Focused subtree container is missing.'
        );
      }

      const liftedPath = session.liftViewPath(
        [place.index],
        'insert',
        root,
        curSnap
      );

      if (mapping.basePath.length > 0) {
        if (!mapping.parentContainerId) {
          throw new EditorLensError(
            'confinement-violation',
            'Cannot lift an ID-anchored insert into a nested hoisted container that has no stored element id.'
          );
        }

        return {
          id: mapping.parentContainerId,
          index: getDefined(liftedPath.at(-1)),
        };
      }

      return {
        index: getDefined(liftedPath[0]),
        root,
      };
    }

    const mappedId = idRemap.get(place.id) ?? place.id;

    assertVisibleTargetId(mappedId, introducedIds);

    const textMaskStack = activeTextMasks.get(mappedId);

    if (textMaskStack && textMaskStack.length > 0) {
      if ('offset' in place) {
        const cOffset = mapViewOffsetToCanonical(
          textMaskStack,
          place.offset,
          'caret'
        );

        return { id: mappedId, offset: cOffset };
      }
      if ('index' in place) {
        const cIndex = mapViewChildIndexToCanonical(textMaskStack, place.index);

        return { id: mappedId, index: cIndex };
      }
    }

    return mappedId === place.id ? place : { ...place, id: mappedId };
  };

  const introducedIds = new Set<string>();
  const idRemap = new Map<string, string>();
  const remapId = (id: string): string => idRemap.get(id) ?? id;

  for (const step of rawSteps) {
    if (step.op === 'patch_record') {
      continue;
    }

    if (session.isBlocksReadOnly()) {
      throw new EditorReadOnlyError(
        'Cannot edit blocks through a read-only lens view.'
      );
    }

    switch (step.op) {
      case 'create_root': {
        if (!session.canCreateRoot(step.root, curSnap)) {
          throw new EditorLensError(
            'create-denied',
            `Lens forbids creating root "${step.root}".`
          );
        }
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'delete_root': {
        if (!session.canDeleteRoot(step.root, curSnap)) {
          throw new EditorLensError(
            'delete-denied',
            `Lens forbids deleting root "${step.root}".`
          );
        }
        const mapping = curSnap.rootMappings.get(step.root);

        if (
          mapping &&
          (mapping.hiddenIndices.length > 0 ||
            mapping.prunedCanonicalIndices.size > 0 ||
            mapping.basePath.length > 0)
        ) {
          throw new EditorLensError(
            'non-interference',
            `Cannot delete root "${step.root}" while it contains hidden blocks.`
          );
        }
        if (mapping && mapping.viewToCanonical.length > 0) {
          session.assertBlocksRemovable(
            mapping.viewToCanonical,
            step.root,
            curSnap
          );
          for (const cIdx of mapping.viewToCanonical) {
            const child = mapping.canonicalChildren[cIdx];

            if (child && subtreeHasMaskedText(child, activeTextMasks)) {
              throw new EditorLensError(
                'non-interference',
                `Cannot delete root "${step.root}" while it contains masked text spans.`
              );
            }
          }
        }
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'insert_node': {
        const to = liftPlace(step.to, introducedIds);
        const root =
          'root' in to
            ? to.root
            : (findElementByIdInDoc(curCanonicalDoc, to.id)?.root ??
              MAIN_ROOT_KEY);
        const safeNode = (options?.skipHiddenIdRemint
          ? step.node
          : remintCollidingHiddenIds(
              step.node as unknown as Descendant,
              curCanonicalDoc,
              collectVisibleElementIds(curSnap),
              introducedIds,
              mintNonCollidingId,
              idRemap,
              options?.isReservedId
            )) as unknown as Element;
        const [prepared] = session.prepareInsertedBlocks(
          [safeNode],
          root,
          curSnap
        );
        const lifted: V4Step = {
          node: prepared as unknown as JsonElementNode,
          op: 'insert_node',
          to,
        };

        collectElementIds([prepared], introducedIds);
        liftedTreeSteps.push(lifted);
        applyTreeStepToCursor(lifted);
        if ('id' in to && 'offset' in to) {
          const stack = activeTextMasks.get(to.id);
          const nextEl = findElementNodeByIdInDoc(curCanonicalDoc, to.id);

          if (stack && nextEl) {
            const updated = transformTextMaskStackAcrossStep(
              stack,
              lifted,
              nextEl.children
            );

            activeTextMasks.set(to.id, updated.stack);
          }
        }
        break;
      }
      case 'move_node': {
        const mappedId = remapId(step.id);

        assertVisibleTargetId(mappedId, introducedIds);
        const sourceInline = findInlineParentAndStreamOffset(
          curCanonicalDoc,
          mappedId
        );
        const to = liftPlace(step.to, introducedIds);
        const lifted: V4Step = {
          id: mappedId,
          op: 'move_node',
          to,
        };

        liftedTreeSteps.push(lifted);
        applyTreeStepToCursor(lifted);
        if (sourceInline) {
          const srcStack = activeTextMasks.get(sourceInline.parentId);
          const nextSrcEl = findElementNodeByIdInDoc(
            curCanonicalDoc,
            sourceInline.parentId
          );

          if (srcStack && nextSrcEl) {
            const updatedSrc = transformTextMaskStackAcrossStep(
              srcStack,
              lifted,
              nextSrcEl.children,
              { sourceInlineOffset: sourceInline.offset }
            );

            activeTextMasks.set(sourceInline.parentId, updatedSrc.stack);
          }
        }
        if ('id' in to && 'offset' in to) {
          const stack = activeTextMasks.get(to.id);
          const nextEl = findElementNodeByIdInDoc(curCanonicalDoc, to.id);

          if (stack && nextEl) {
            const updated = transformTextMaskStackAcrossStep(
              stack,
              lifted,
              nextEl.children
            );

            activeTextMasks.set(to.id, updated.stack);
          }
        }
        break;
      }
      case 'remove_node': {
        const mappedId = remapId(step.id);

        assertVisibleTargetId(mappedId, introducedIds);
        const sourceInline = findInlineParentAndStreamOffset(
          curCanonicalDoc,
          mappedId
        );
        const targetNode = findElementNodeByIdInDoc(curCanonicalDoc, mappedId);

        if (targetNode && subtreeHasMaskedText(targetNode, activeTextMasks)) {
          throw new EditorLensError(
            'non-interference',
            `Cannot remove element "${mappedId}" because it contains masked text spans.`
          );
        }
        const located = findElementByIdInDoc(curCanonicalDoc, mappedId);

        if (located) {
          const mapping = curSnap.rootMappings.get(located.root);

          if (mapping) {
            const topCanonical = findTopLevelElementIdIndex(
              mapping.canonicalChildren,
              mappedId
            );

            if (topCanonical !== -1) {
              session.assertBlocksRemovable(
                [topCanonical],
                located.root,
                curSnap
              );
            }
          }
        }
        const liftedRemove: V4Step =
          mappedId === step.id ? step : { ...step, id: mappedId };

        liftedTreeSteps.push(liftedRemove);
        applyTreeStepToCursor(liftedRemove);
        if (sourceInline) {
          const srcStack = activeTextMasks.get(sourceInline.parentId);
          const nextSrcEl = findElementNodeByIdInDoc(
            curCanonicalDoc,
            sourceInline.parentId
          );

          if (srcStack && nextSrcEl) {
            const updatedSrc = transformTextMaskStackAcrossStep(
              srcStack,
              liftedRemove,
              nextSrcEl.children,
              { sourceInlineOffset: sourceInline.offset }
            );

            activeTextMasks.set(sourceInline.parentId, updatedSrc.stack);
          }
        }
        break;
      }
      case 'join_nodes': {
        const mappedSource = remapId(step.source);
        const mappedTarget = remapId(step.target);

        assertVisibleTargetId(mappedSource, introducedIds);
        assertVisibleTargetId(mappedTarget, introducedIds);

        const targetBeforeEl = findElementNodeByIdInDoc(
          curCanonicalDoc,
          mappedTarget
        );
        const sourceBeforeEl = findElementNodeByIdInDoc(
          curCanonicalDoc,
          mappedSource
        );
        const targetLenBefore =
          targetBeforeEl && isTextBearingChildren(targetBeforeEl.children)
            ? buildTypedTextStream(targetBeforeEl.children).length
            : 0;
        const sourceLenBefore =
          sourceBeforeEl && isTextBearingChildren(sourceBeforeEl.children)
            ? buildTypedTextStream(sourceBeforeEl.children).length
            : 0;

        // Verify adjacency in canonical tree (cannot join across a hidden block gap,
        // both at root level and directly inside a focused subtree container).
        const locA = findElementByIdInDoc(curCanonicalDoc, mappedTarget);
        const locB = findElementByIdInDoc(curCanonicalDoc, mappedSource);

        if (locA && locB && locA.root === locB.root) {
          const mapping = curSnap.rootMappings.get(locA.root);
          const idxA = mapping
            ? findChildIndexContainingId(
                mapping.canonicalChildren,
                mappedTarget
              )
            : locA.topIndex;
          const idxB = mapping
            ? findChildIndexContainingId(
                mapping.canonicalChildren,
                mappedSource
              )
            : locB.topIndex;

          if (idxA !== -1 && idxB !== -1 && Math.abs(idxA - idxB) > 1) {
            throw new EditorLensError(
              'gap-spanning-write',
              'Cannot join blocks across a hidden block gap.'
            );
          }
          if (mapping) {
            const topSourceCanonical = findTopLevelElementIdIndex(
              mapping.canonicalChildren,
              mappedSource
            );

            if (topSourceCanonical !== -1) {
              session.assertBlocksRemovable(
                [topSourceCanonical],
                locA.root,
                curSnap
              );
            }
          }
        }
        const liftedJoin: V4Step =
          mappedSource === step.source && mappedTarget === step.target
            ? step
            : { ...step, source: mappedSource, target: mappedTarget };

        const targetMaskBefore = activeTextMasks.get(mappedTarget);
        const sourceMaskBefore = activeTextMasks.get(mappedSource);

        if (sourceMaskBefore) {
          const list = splitOrJoinTargets.get(mappedSource) ?? [];

          list.push(mappedTarget);
          splitOrJoinTargets.set(mappedSource, list);
        }
        liftedTreeSteps.push(liftedJoin);
        applyTreeStepToCursor(liftedJoin);
        if (targetMaskBefore || sourceMaskBefore) {
          const nextTargetEl = findElementNodeByIdInDoc(
            curCanonicalDoc,
            mappedTarget
          );
          const mergedStack = mergeTextMaskStacksOnJoin(
            mappedTarget,
            targetMaskBefore,
            sourceMaskBefore,
            targetLenBefore,
            sourceLenBefore,
            nextTargetEl?.children ?? []
          );

          activeTextMasks.delete(mappedSource);
          if (mergedStack.length > 0) {
            activeTextMasks.set(mappedTarget, mergedStack);
          }
        }
        break;
      }
      case 'split_node': {
        const mappedId = remapId(step.id);

        assertVisibleTargetId(mappedId, introducedIds);
        const located = findElementByIdInDoc(curCanonicalDoc, mappedId);
        const splitTargetEl = findElementNodeByIdInDoc(
          curCanonicalDoc,
          mappedId
        );
        const splitMaskStack = activeTextMasks.get(mappedId);
        let mappedAt = step.at;

        if (
          splitMaskStack &&
          splitMaskStack.length > 0 &&
          splitTargetEl &&
          isTextBearingChildren(splitTargetEl.children)
        ) {
          mappedAt = mapViewOffsetToCanonical(splitMaskStack, step.at, 'caret');
        }
        let safeNewId = step.newId;

        if (
          !options?.skipHiddenIdRemint &&
          !introducedIds.has(safeNewId) &&
          ((findElementByIdInDoc(curCanonicalDoc, safeNewId) !== null &&
            !collectVisibleElementIds(curSnap).has(safeNewId)) ||
            (options?.isReservedId?.(safeNewId) === true &&
              !collectVisibleElementIds(curSnap).has(safeNewId)))
        ) {
          safeNewId = mintNonCollidingId();
          idRemap.set(step.newId, safeNewId);
        }
        let preparedSplitSet: Record<string, EditorJsonValue> | null = null;
        let preparedSplitUnset: string[] | null = null;

        if (located) {
          const mapping = curSnap.rootMappings.get(located.root);
          const topIdx = mapping
            ? findTopLevelElementIdIndex(mapping.canonicalChildren, mappedId)
            : -1;

          if (mapping && topIdx !== -1) {
            const sourceBlock = mapping.canonicalChildren[topIdx];
            const sourceProps: Record<string, unknown> = {};

            if (ElementApi.isElement(sourceBlock)) {
              for (const [key, val] of Object.entries(sourceBlock)) {
                if (key !== 'children' && key !== 'id') {
                  sourceProps[key] = cloneJson(val);
                }
              }
            }
            const candidateBlock = {
              type: 'p',
              ...sourceProps,
              children: [{ text: '' }],
              id: safeNewId,
            } as unknown as Element;
            const [prepared] = session.prepareInsertedBlocks(
              [candidateBlock],
              located.root,
              curSnap
            );

            if (ElementApi.isElement(prepared)) {
              const setMap: Record<string, EditorJsonValue> = {};
              const unsetList: string[] = [];
              const candidateRecord = candidateBlock as Readonly<
                Record<string, unknown>
              >;
              const preparedRecord = prepared as Readonly<
                Record<string, unknown>
              >;
              const allKeys = new Set([
                ...Object.keys(candidateRecord),
                ...Object.keys(preparedRecord),
              ]);

              for (const key of allKeys) {
                if (key === 'children' || key === 'id') continue;
                const beforeVal = candidateRecord[key];
                const afterVal = preparedRecord[key];

                const propChanged =
                  (beforeVal === undefined) !== (afterVal === undefined) ||
                  (beforeVal !== undefined &&
                    afterVal !== undefined &&
                    !jsonEqual(beforeVal, afterVal));

                if (propChanged) {
                  if (afterVal === undefined) {
                    unsetList.push(key);
                  } else {
                    setMap[key] = cloneJson(afterVal) as EditorJsonValue;
                  }
                }
              }
              if (Object.keys(setMap).length > 0) {
                preparedSplitSet = setMap;
              }
              if (unsetList.length > 0) {
                preparedSplitUnset = unsetList;
              }
            }
          }
        }
        const liftedSplit: V4Step =
          mappedId === step.id &&
          safeNewId === step.newId &&
          mappedAt === step.at
            ? step
            : { ...step, at: mappedAt, id: mappedId, newId: safeNewId };

        introducedIds.add(safeNewId);
        liftedTreeSteps.push(liftedSplit);
        applyTreeStepToCursor(liftedSplit);
        if (
          splitMaskStack &&
          splitMaskStack.length > 0 &&
          splitTargetEl &&
          isTextBearingChildren(splitTargetEl.children)
        ) {
          const leftEl = findElementNodeByIdInDoc(curCanonicalDoc, mappedId);
          const rightEl = findElementNodeByIdInDoc(curCanonicalDoc, safeNewId);
          const updated = transformTextMaskStackAcrossStep(
            splitMaskStack,
            liftedSplit,
            leftEl?.children ?? [],
            { rightCanonicalChildren: rightEl?.children ?? [] }
          );

          if (updated.stack.length > 0) {
            activeTextMasks.set(mappedId, updated.stack);
          } else {
            activeTextMasks.delete(mappedId);
          }
          if (updated.rightSplitStack && updated.rightSplitStack.length > 0) {
            activeTextMasks.set(safeNewId, updated.rightSplitStack);
          }
          const list = splitOrJoinTargets.get(mappedId) ?? [];

          list.push(safeNewId);
          splitOrJoinTargets.set(mappedId, list);
        }
        if (preparedSplitSet !== null || preparedSplitUnset !== null) {
          const propStep: V4Step = {
            id: safeNewId,
            op: 'set_props',
            ...(preparedSplitSet !== null ? { set: preparedSplitSet } : {}),
            ...(preparedSplitUnset !== null
              ? { unset: preparedSplitUnset }
              : {}),
          };

          liftedTreeSteps.push(propStep);
          applyTreeStepToCursor(propStep);
        }
        break;
      }
      case 'insert_text': {
        const mappedTarget = remapId(step.target);

        assertVisibleTargetId(mappedTarget, introducedIds);
        const maskStack = activeTextMasks.get(mappedTarget);
        const mappedOffset =
          maskStack && maskStack.length > 0
            ? mapViewOffsetToCanonical(maskStack, step.offset, 'caret')
            : step.offset;
        const liftedText: V4Step =
          mappedTarget === step.target && mappedOffset === step.offset
            ? step
            : { ...step, offset: mappedOffset, target: mappedTarget };

        liftedTreeSteps.push(liftedText);
        applyTreeStepToCursor(liftedText);
        if (maskStack && maskStack.length > 0) {
          const nextEl = findElementNodeByIdInDoc(
            curCanonicalDoc,
            mappedTarget
          );

          if (nextEl) {
            const updated = transformTextMaskStackAcrossStep(
              maskStack,
              liftedText,
              nextEl.children
            );

            activeTextMasks.set(mappedTarget, updated.stack);
          }
        }
        break;
      }
      case 'delete_text': {
        const mappedTarget = remapId(step.target);

        assertVisibleTargetId(mappedTarget, introducedIds);
        const maskStack = activeTextMasks.get(mappedTarget);
        let mappedOffset = step.offset;
        let mappedLength = step.length;

        if (maskStack && maskStack.length > 0) {
          const mappedRange = mapViewRangeToCanonical(
            maskStack,
            step.offset,
            step.length
          );

          mappedOffset = mappedRange.cOffset;
          mappedLength = mappedRange.cLength;
        }
        const targetEl = findElementNodeByIdInDoc(
          curCanonicalDoc,
          mappedTarget
        );

        if (
          targetEl &&
          deleteRangeCoversMaskedInline(
            targetEl.children,
            mappedOffset,
            mappedLength,
            activeTextMasks
          )
        ) {
          throw new EditorLensError(
            'non-interference',
            `Cannot delete inline element containing masked text in "${mappedTarget}".`
          );
        }
        const liftedDelete: V4Step =
          mappedTarget === step.target &&
          mappedOffset === step.offset &&
          mappedLength === step.length
            ? step
            : {
                ...step,
                length: mappedLength,
                offset: mappedOffset,
                target: mappedTarget,
              };

        liftedTreeSteps.push(liftedDelete);
        applyTreeStepToCursor(liftedDelete);
        if (maskStack && maskStack.length > 0) {
          const nextEl = findElementNodeByIdInDoc(
            curCanonicalDoc,
            mappedTarget
          );

          if (nextEl) {
            const updated = transformTextMaskStackAcrossStep(
              maskStack,
              liftedDelete,
              nextEl.children
            );

            activeTextMasks.set(mappedTarget, updated.stack);
          }
        }
        break;
      }
      case 'format_text': {
        const mappedTarget = remapId(step.target);

        assertVisibleTargetId(mappedTarget, introducedIds);
        const maskStack = activeTextMasks.get(mappedTarget);
        let mappedOffset = step.offset;
        let mappedLength = step.length;

        if (maskStack && maskStack.length > 0) {
          const mappedRange = mapViewRangeToCanonical(
            maskStack,
            step.offset,
            step.length
          );

          mappedOffset = mappedRange.cOffset;
          mappedLength = mappedRange.cLength;
        }
        const liftedFormat: V4Step =
          mappedTarget === step.target &&
          mappedOffset === step.offset &&
          mappedLength === step.length
            ? step
            : {
                ...step,
                length: mappedLength,
                offset: mappedOffset,
                target: mappedTarget,
              };

        liftedTreeSteps.push(liftedFormat);
        applyTreeStepToCursor(liftedFormat);
        break;
      }
      case 'set_props': {
        const mappedId = remapId(step.id);

        assertVisibleTargetId(mappedId, introducedIds);
        const mutatesId =
          (step.set !== undefined &&
            'id' in step.set &&
            step.set.id !== mappedId) ||
          (step.unset !== undefined && step.unset.includes('id'));

        if (mutatesId) {
          for (const mapping of curSnap.rootMappings.values()) {
            if (mapping.protectedAnchorIds.has(mappedId)) {
              throw new EditorLensError(
                'write-denied',
                `Cannot change id on protected hoisted anchor "${mappedId}".`
              );
            }
          }
        }
        const liftedProps: V4Step =
          mappedId === step.id ? step : { ...step, id: mappedId };

        liftedTreeSteps.push(liftedProps);
        applyTreeStepToCursor(liftedProps);
        break;
      }
      case 'wrap_inline': {
        const mappedTarget = remapId(step.target);

        assertVisibleTargetId(mappedTarget, introducedIds);
        const maskStack = activeTextMasks.get(mappedTarget);
        let mappedOffset = step.offset;
        let mappedLength = step.length;

        if (maskStack && maskStack.length > 0) {
          const mappedRange = mapViewRangeToCanonical(
            maskStack,
            step.offset,
            step.length
          );

          mappedOffset = mappedRange.cOffset;
          mappedLength = mappedRange.cLength;
        }
        const safeInline = options?.skipHiddenIdRemint
          ? (step.node as unknown as Descendant)
          : remintCollidingHiddenIds(
              step.node as unknown as Descendant,
              curCanonicalDoc,
              collectVisibleElementIds(curSnap),
              introducedIds,
              mintNonCollidingId,
              idRemap,
              options?.isReservedId
            );
        const liftedWrap: V4Step =
          mappedTarget === step.target &&
          mappedOffset === step.offset &&
          mappedLength === step.length &&
          safeInline === (step.node as unknown as Descendant)
            ? step
            : {
                ...step,
                length: mappedLength,
                node: safeInline as unknown as JsonElementNode,
                offset: mappedOffset,
                target: mappedTarget,
              };

        collectElementIds([safeInline], introducedIds);
        liftedTreeSteps.push(liftedWrap);
        applyTreeStepToCursor(liftedWrap);
        if (maskStack && maskStack.length > 0) {
          const nextEl = findElementNodeByIdInDoc(
            curCanonicalDoc,
            mappedTarget
          );
          const updated = transformTextMaskStackAcrossStep(
            maskStack,
            liftedWrap,
            nextEl?.children ?? []
          );

          activeTextMasks.set(mappedTarget, updated.stack);
        }
        break;
      }
      case 'unwrap_inline': {
        const mappedId = remapId(step.id);
        const mappedParent = remapId(step.parent);

        assertVisibleTargetId(mappedId, introducedIds);
        assertVisibleTargetId(mappedParent, introducedIds);
        const inlineEl = findElementNodeByIdInDoc(curCanonicalDoc, mappedId);

        if (inlineEl && subtreeHasMaskedText(inlineEl, activeTextMasks)) {
          throw new EditorLensError(
            'non-interference',
            `Cannot unwrap inline element "${mappedId}" containing masked text.`
          );
        }
        const inlinePos = findInlineParentAndStreamOffset(
          curCanonicalDoc,
          mappedId
        );
        const liftedUnwrap: V4Step =
          mappedId === step.id && mappedParent === step.parent
            ? step
            : { ...step, id: mappedId, parent: mappedParent };

        liftedTreeSteps.push(liftedUnwrap);
        applyTreeStepToCursor(liftedUnwrap);
        if (inlinePos) {
          const parentStack = activeTextMasks.get(mappedParent);
          const nextParentEl = findElementNodeByIdInDoc(
            curCanonicalDoc,
            mappedParent
          );

          if (parentStack && nextParentEl) {
            const updated = transformTextMaskStackAcrossStep(
              parentStack,
              liftedUnwrap,
              nextParentEl.children,
              {
                inlineLength: inlinePos.length,
                inlineOffset: inlinePos.offset,
              }
            );

            activeTextMasks.set(mappedParent, updated.stack);
          }
        }
        break;
      }
    }
  }

  // Lift V4 record steps (preserving hidden canonical fields on existing mutable rows!).
  const canonicalDocRecords = getValueRecords(canonicalBaseDoc);
  const allRecordSteps =
    rawRecordSteps.length > 0
      ? rawRecordSteps
      : rawSteps.filter((s): s is V4RecordStep => s.op === 'patch_record');

  // Track in-flight record state across multiple record steps within one change
  // so creating then patching/dropping a record in the same change sees the new row.
  const inFlightVisible = new Map<
    string,
    Map<string, Readonly<Record<string, EditorJsonValue>> | null>
  >();
  const getInFlightVisible = (
    setName: string,
    id: string
  ): Readonly<Record<string, EditorJsonValue>> | undefined => {
    const setMap = inFlightVisible.get(setName);

    if (setMap?.has(id)) {
      return setMap.get(id) ?? undefined;
    }

    return baseSnap.recordsApi.get(setName, id) as
      | Readonly<Record<string, EditorJsonValue>>
      | undefined;
  };
  const setInFlightVisible = (
    setName: string,
    id: string,
    rec: Readonly<Record<string, EditorJsonValue>> | null
  ) => {
    let setMap = inFlightVisible.get(setName);

    if (!setMap) {
      setMap = new Map();
      inFlightVisible.set(setName, setMap);
    }
    setMap.set(id, rec);
  };
  const applyDeltaToVisible = (
    before: Readonly<Record<string, EditorJsonValue>>,
    delta: V4RecordPropDelta
  ): Readonly<Record<string, EditorJsonValue>> =>
    Object.freeze(
      applyRecordPropDelta(before, delta) as Record<string, EditorJsonValue>
    );

  for (const step of allRecordSteps) {
    const setName = step.recordSet;

    if (setName === V4_RECORD_META_SET) continue;
    if (setName === V4_REGISTER_SET) {
      if (session.getStateFieldsPolicy() !== 'passthrough') {
        throw new EditorLensError(
          'write-denied',
          'Lens forbids mutating shared stateFields.'
        );
      }
      liftedRecordSteps.push(step);
      continue;
    }

    const compiledSet = schema?.recordSets.get(setName);
    const policy =
      baseSnap.recordPolicies.get(setName) ??
      session.resolveRecordSetPolicy(setName, schema);

    if (policy.mode === 'deny') {
      throw new EditorLensError(
        'write-denied',
        `Record set "${setName}" is not writable through this lens.`
      );
    }
    if (policy.mode === 'read-only') {
      throw new EditorReadOnlyError(
        `Record set "${setName}" is read-only in this lens.`
      );
    }

    const inFlightMap = inFlightVisible.get(setName);
    const createdInFlight =
      inFlightMap?.has(step.id) === true && inFlightMap.get(step.id) !== null;
    const droppedInFlight =
      inFlightMap?.has(step.id) === true && inFlightMap.get(step.id) === null;
    const canonicalExists =
      !droppedInFlight &&
      (createdInFlight || hasRecord(canonicalDocRecords, setName, step.id));
    const beforeVisible = getInFlightVisible(setName, step.id);

    if (step.action === 'drop') {
      if (!beforeVisible) {
        throw new EditorLensError(
          'write-denied',
          `Record "${step.id}" in "${setName}" is not visible in this lens.`
        );
      }
      if (!policy.allowDelete) {
        throw new EditorLensError(
          'delete-denied',
          `Deleting records in "${setName}" is denied by this lens.`
        );
      }
      session.runStageRecordAdmit(
        setName,
        step.id,
        'drop',
        beforeVisible,
        undefined,
        Object.keys(beforeVisible).sort(),
        policy,
        baseSnap
      );
      if (draftScope) {
        let drops = draftScope.authorizedRecordDrops.get(setName);

        if (!drops) {
          drops = new Set();
          draftScope.authorizedRecordDrops.set(setName, drops);
        }
        drops.add(step.id);
      }
      setInFlightVisible(setName, step.id, null);
      liftedRecordSteps.push({
        action: 'drop',
        ...(step.expectedWriteId !== undefined
          ? { expectedWriteId: step.expectedWriteId }
          : {}),
        id: step.id,
        op: 'patch_record',
        recordSet: setName,
        writeId: step.writeId,
      });
      continue;
    }

    if (step.action === 'patch') {
      if (!beforeVisible) {
        throw new EditorLensError(
          'write-denied',
          `Record "${step.id}" in "${setName}" is not visible in this lens.`
        );
      }
      const touched = touchedRecordDeltaKeys(step.delta);

      for (const key of touched) {
        if (!session.isFieldWritableInPolicy(setName, key, policy, schema)) {
          throw new EditorLensError(
            'write-denied',
            `Field "${key}" on record set "${setName}" is not writable through this lens.`
          );
        }
      }
      const nextVisible = applyDeltaToVisible(beforeVisible, step.delta);

      session.runStageRecordAdmit(
        setName,
        step.id,
        'patch',
        beforeVisible,
        nextVisible,
        [...touched].sort(),
        policy,
        baseSnap
      );
      setInFlightVisible(setName, step.id, nextVisible);
      liftedRecordSteps.push({
        action: 'patch',
        delta: step.delta,
        ...(step.expectedWriteIds
          ? { expectedWriteIds: step.expectedWriteIds }
          : {}),
        id: step.id,
        op: 'patch_record',
        recordSet: setName,
        writeId: step.writeId,
      });
      continue;
    }

    // step.action === 'put'
    if (canonicalExists && !beforeVisible) {
      throw new EditorLensError(
        'write-denied',
        `Cannot write record "${step.id}" in "${setName}" through this lens.`
      );
    }

    if (canonicalExists && beforeVisible) {
      // Convert existing-record put into a field-granular patch on visible writable fields
      // so hidden canonical fields are NEVER wiped!
      const setDelta: Record<string, EditorJsonValue> = {};
      const unsetKeys: string[] = [];
      const changedKeys: string[] = [];
      const allKeys = new Set([
        ...Object.keys(beforeVisible),
        ...Object.keys(step.record),
      ]);

      for (const key of allKeys) {
        const hadBefore = Object.hasOwn(beforeVisible, key);
        const hasAfter = Object.hasOwn(step.record, key);

        if (
          hadBefore &&
          hasAfter &&
          jsonEqual(beforeVisible[key], step.record[key])
        ) {
          continue;
        }
        if (!session.isFieldWritableInPolicy(setName, key, policy, schema)) {
          throw new EditorLensError(
            'write-denied',
            `Field "${key}" on record set "${setName}" is not writable through this lens.`
          );
        }
        changedKeys.push(key);
        if (hasAfter) {
          setDelta[key] = cloneJson(step.record[key]) as EditorJsonValue;
        } else {
          unsetKeys.push(key);
        }
      }

      if (changedKeys.length > 0) {
        const delta: V4RecordPropDelta = {
          ...(Object.keys(setDelta).length > 0 ? { set: setDelta } : {}),
          ...(unsetKeys.length > 0 ? { unset: unsetKeys } : {}),
        };
        const nextVisible = applyDeltaToVisible(beforeVisible, delta);

        session.runStageRecordAdmit(
          setName,
          step.id,
          'patch',
          beforeVisible,
          nextVisible,
          changedKeys.sort(),
          policy,
          baseSnap
        );
        setInFlightVisible(setName, step.id, nextVisible);
        liftedRecordSteps.push({
          action: 'patch',
          delta,
          id: step.id,
          op: 'patch_record',
          recordSet: setName,
          writeId: step.writeId,
        });
      }
      continue;
    }

    // New record creation via put (chains prepareCreate inner -> outer + admitWrite!)
    const { authorizedFields, prepared: preparedRec } =
      session.prepareRecordCreate(
        setName,
        step.id,
        step.record,
        policy,
        baseSnap
      );

    let finalPrepared = preparedRec;

    if (compiledSet) {
      finalPrepared = materializeRecordForPut(
        compiledSet,
        setName,
        step.id,
        finalPrepared
      );
      for (const key of Object.keys(finalPrepared)) authorizedFields.add(key);
    }

    if (draftScope) {
      let creates = draftScope.authorizedRecordCreates.get(setName);

      if (!creates) {
        creates = new Map();
        draftScope.authorizedRecordCreates.set(setName, creates);
      }
      creates.set(step.id, authorizedFields);
    }

    setInFlightVisible(setName, step.id, finalPrepared);
    liftedRecordSteps.push({
      action: 'put',
      ...(step.expectedWriteId !== undefined
        ? { expectedWriteId: step.expectedWriteId }
        : {}),
      ...(step.fieldWriteIds !== undefined
        ? { fieldWriteIds: step.fieldWriteIds }
        : {}),
      id: step.id,
      op: 'patch_record',
      record: finalPrepared,
      recordSet: setName,
      writeId: step.writeId,
    });
  }

  // Lift immutable RecordOps (non-mutable record sets).
  const liftedRecordOpsMap = new Map<string, Map<string, string | null>>();
  const allowAuthoredInternal = hasAuthoredRuntime(owner);

  if (rawRecordOps && rawRecordOps.size > 0) {
    for (const [set, writes] of rawRecordOps) {
      if (allowAuthoredInternal && AUTHORED_INTERNAL_RECORD_SETS.has(set)) {
        const canonicalAuthVer = getRecordSetVersion(canonicalDocRecords, set);
        const visibleAuthVer = getRecordSetVersion(
          getValueRecords(baseSnap.document),
          set
        );

        for (const [id] of writes) {
          const existsCanonically =
            canonicalAuthVer !== undefined &&
            readRecord(canonicalAuthVer, id) !== undefined;
          const existsVisibly =
            visibleAuthVer !== undefined &&
            readRecord(visibleAuthVer, id) !== undefined;

          if (existsCanonically && !existsVisibly) {
            throw new EditorLensError(
              'write-denied',
              `Authored record "${id}" in "${set}" is not visible in this lens.`
            );
          }
        }
        liftedRecordOpsMap.set(set, new Map(writes));
        continue;
      }
      const policy =
        baseSnap.recordPolicies.get(set) ??
        session.resolveRecordSetPolicy(set, schema);
      const canonicalVer = getRecordSetVersion(canonicalDocRecords, set);
      let outWrites: Map<string, string | null> | undefined;

      for (const [id, json] of writes) {
        if (json === null) {
          if (policy.mode !== 'write' || !policy.allowDelete) {
            throw new EditorLensError(
              'delete-denied',
              `Deleting records in "${set}" is denied by this lens.`
            );
          }
          const beforeImm = baseSnap.recordsApi.get(set, id) as
            | Readonly<Record<string, EditorJsonValue>>
            | undefined;

          if (!beforeImm) {
            throw new EditorLensError(
              'write-denied',
              `Record "${id}" in "${set}" is not visible in this lens.`
            );
          }
          session.runStageRecordAdmit(
            set,
            id,
            'drop',
            beforeImm,
            undefined,
            Object.keys(beforeImm).sort(),
            policy,
            baseSnap
          );
          if (draftScope) {
            let drops = draftScope.authorizedRecordDrops.get(set);

            if (!drops) {
              drops = new Set();
              draftScope.authorizedRecordDrops.set(set, drops);
            }
            drops.add(id);
          }
          outWrites ??= new Map();
          outWrites.set(id, null);
          continue;
        }

        if (policy.mode !== 'write') {
          throw new EditorLensError(
            'write-denied',
            `Record set "${set}" is not writable through this lens.`
          );
        }
        const existing = readRecord(canonicalVer, id);

        if (existing) {
          if (!baseSnap.recordsApi.has(set, id)) {
            throw new EditorLensError(
              'write-denied',
              `Cannot write record "${id}" in "${set}" through this lens.`
            );
          }
          continue;
        }
        const parsed = JSON.parse(json) as Readonly<Record<string, unknown>>;
        const { authorizedFields, prepared } = session.prepareRecordCreate(
          set,
          id,
          parsed,
          policy,
          baseSnap
        );

        if (draftScope) {
          let creates = draftScope.authorizedRecordCreates.get(set);

          if (!creates) {
            creates = new Map();
            draftScope.authorizedRecordCreates.set(set, creates);
          }
          creates.set(id, authorizedFields);
        }
        outWrites ??= new Map();
        outWrites.set(id, JSON.stringify(prepared));
      }

      if (outWrites && outWrites.size > 0) {
        liftedRecordOpsMap.set(set, outWrites);
      }
    }
  }

  const liftedRecordOps: RecordOps =
    liftedRecordOpsMap.size > 0 ? liftedRecordOpsMap : NO_RECORD_OPS;

  if (baseProtectedSlices.size > 0) {
    const finalAfterSnap = session.project(
      curCanonicalDoc,
      canonicalBaseSession,
      'stored'
    );

    verifyProtectedTextSlicesPreserved(
      baseProtectedSlices,
      (id) => findElementNodeByIdInDoc(curCanonicalDoc, id),
      finalAfterSnap.elementTextMasks,
      splitOrJoinTargets,
      {
        beforeDoc: canonicalBaseDoc,
        liftedSteps: liftedTreeSteps,
      }
    );
  }

  if (
    liftedTreeSteps.length === 0 &&
    liftedRecordSteps.length === 0 &&
    liftedRecordOps.size === 0
  ) {
    return DocumentChange.empty;
  }

  return createV4DocumentChange([...liftedTreeSteps, ...liftedRecordSteps], {
    authoritative: hasAuthoritativeV4Source(projectedChange),
    records: liftedRecordOps,
  });
};
