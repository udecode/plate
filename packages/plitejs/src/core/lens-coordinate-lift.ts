import type { EditorSelectionTarget, NodeTarget } from '../interfaces/editor';
import { ElementApi } from '../interfaces/element';
import { EditorLensError } from '../interfaces/lens';
import { type Descendant, NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import { TextApi } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { getOrCreateNodeKey } from '../utils/node-keys';
import { DocumentIndex } from './change/document-index';
import { getEditorSchema } from './editor-runtime';
import {
  mapCanonicalPathToView,
  mapCanonicalPointToView,
} from './lens-coordinate-map';
import {
  mapViewChildThroughPrunedMapping,
  mapViewPointThroughPrunedMapping,
} from './lens-elements';
import type { LensSession } from './lens-runtime';
import {
  childPointToStreamOffset,
  mapViewOffsetToCanonical,
  streamOffsetToChildPoint,
  streamOffsetToInlineChildIndex,
  streamOffsetToTextChildIndex,
} from './lens-text-mask';
import {
  findElementPathById,
  getFirstTextPointInSubtree,
  getLastTextPointInSubtree,
  resolveCoordinateRoot,
  rootChildrenOfDoc,
} from './lens-tree-utils';
import type {
  ElementChildTransformStack,
  LensProjectionSnapshot,
  LiftedViewRange,
} from './lens-types';
import { MAIN_ROOT_KEY } from './public-root';
import { settleSelectionMode } from './selection-protocol';
import { snapshotIndexOf } from './snapshot-index';

/**
 * Lift a view `Path` to canonical coordinates.
 * - `mode === 'existing'`: path must refer to an existing visible block/descendant.
 * - `mode === 'insert'`: allows slot `[viewLen]` (append after last visible block) and
 *   checks `blocks.select` gap anchoring when inserting before a visible block after a gap.
 */
export const liftViewPath = (
  session: LensSession,
  viewPath: Path,
  mode: 'existing' | 'insert',
  root: string,
  snap: LensProjectionSnapshot
): Path => {
  if (!snap.visibleRoots.has(root)) {
    throw new EditorLensError(
      'hidden-target',
      `Root "${root}" is hidden by this lens.`
    );
  }

  const mapping = snap.rootMappings.get(root);

  if (!mapping || mapping.missingSubtree) {
    throw new EditorLensError(
      'subtree-missing',
      mapping?.hoistAnchorId
        ? `Focused hoist target "${mapping.hoistAnchorId}" is missing.`
        : `Root "${root}" is unavailable in this lens.`
    );
  }

  if (viewPath.length === 0) {
    if (mode === 'insert' && mapping.hiddenIndices.length === 0) {
      return [...mapping.basePath];
    }
    if (mapping.basePath.length > 0 && mapping.hiddenIndices.length === 0) {
      return [...mapping.basePath];
    }
    throw new EditorLensError(
      'non-interference',
      'Cannot target the entire root of a filtered lens.'
    );
  }

  const v0 = getDefined(viewPath[0]);
  const len = mapping.viewToCanonical.length;

  if (mode === 'insert' && viewPath.length === 1) {
    if (v0 < 0 || v0 > len) {
      throw new RangeError(
        `Insertion index ${v0} is out of bounds for view length ${len}.`
      );
    }
    if (
      mapping.hoistMode === 'section' &&
      v0 === 0 &&
      len > 0 &&
      mapping.protectedAnchorCanonicalIndices.has(
        getDefined(mapping.viewToCanonical[0])
      )
    ) {
      throw new EditorLensError(
        'create-denied',
        'Cannot insert before a protected hoisted section anchor.'
      );
    }

    if (v0 === len) {
      const canonicalSlot =
        len > 0
          ? getDefined(mapping.viewToCanonical[len - 1]) + 1
          : mapping.hoistWritableSpan
            ? mapping.hoistWritableSpan.endCanonical + 1
            : mapping.canonicalChildren.length;

      return [...mapping.basePath, canonicalSlot];
    }

    // If there is a hidden gap immediately before `v0` (e.g. hidden heading section S2
    // between S1 and S3) and `v0 > 0`, anchor right after `v0 - 1` when `blocks.select`
    // is active so inserts between S1 and S3 stay inside S1 instead of vanishing into S2.
    const hasSelectStage = session.internal.stages.some(
      (s) => s.blocks?.select !== undefined
    );
    const targetCanonical = getDefined(mapping.viewToCanonical[v0]);

    if (hasSelectStage && v0 > 0) {
      const prevCanonical = getDefined(mapping.viewToCanonical[v0 - 1]);

      if (targetCanonical > prevCanonical + 1) {
        return [...mapping.basePath, prevCanonical + 1];
      }
    }

    return [...mapping.basePath, targetCanonical];
  }

  if (v0 < 0 || v0 >= len) {
    throw new EditorLensError(
      'hidden-target',
      `Path [${viewPath.join(', ')}] is outside the visible blocks of this lens.`
    );
  }

  const c0 = getDefined(mapping.viewToCanonical[v0]);
  const liftedTail = viewPath.slice(1);
  const blockPruned = mapping.prunedCanonicalIndices.has(c0);

  if ((!session.hasTextMask() && !blockPruned) || liftedTail.length === 0) {
    return [...mapping.basePath, c0, ...liftedTail];
  }

  const canonicalRootChildren = rootChildrenOfDoc(snap.baseDoc, root);
  const projectedRootChildren = mapping.projectedChildren;

  if (!canonicalRootChildren || !projectedRootChildren) {
    return [...mapping.basePath, c0, ...liftedTail];
  }

  let projNode: Descendant | undefined = projectedRootChildren[v0];
  let canonNode: Descendant | undefined = DocumentIndex.fromValue(
    canonicalRootChildren
  ).node([...mapping.basePath, c0]) as Descendant | undefined;
  const mappedTail: number[] = [];

  for (const vChildIdx of liftedTail) {
    if (
      !projNode ||
      !ElementApi.isElement(projNode) ||
      !canonNode ||
      !ElementApi.isElement(canonNode)
    ) {
      mappedTail.push(vChildIdx);
      projNode = undefined;
      canonNode = undefined;
      continue;
    }

    const nextProj: Descendant | undefined = projNode.children[vChildIdx];
    const steps: ElementChildTransformStack | undefined =
      snap.elementChildTransforms.get(projNode) ??
      snap.elementChildTransforms.get(canonNode) ??
      (typeof (canonNode as Readonly<{ id?: unknown }>).id === 'string'
        ? snap.elementTextMasks
            .get((canonNode as Readonly<{ id: string }>).id)
            ?.map((mask) => ({ kind: 'mask' as const, mask }))
        : undefined);

    if (steps && steps.length > 0) {
      let workingIdx = vChildIdx;
      const isElementChild = Boolean(
        nextProj && ElementApi.isElement(nextProj)
      );
      const nextId = isElementChild
        ? (nextProj as Readonly<{ id?: unknown }>).id
        : undefined;

      for (let s = steps.length - 1; s >= 0; s -= 1) {
        const step = getDefined(steps[s]);

        if (step.kind === 'prune') {
          const prevIdx = mapViewChildThroughPrunedMapping(
            step.mapping,
            workingIdx
          );

          if (prevIdx === null) {
            throw new EditorLensError(
              'hidden-target',
              `Path [${viewPath.join(', ')}] targets a pruned container.`
            );
          }
          workingIdx = prevIdx;
          continue;
        }

        if (!isElementChild) {
          const projChild = step.mask.projectedChildren[workingIdx];
          const leafLen =
            projChild && !ElementApi.isElement(projChild)
              ? (projChild as Readonly<{ text: string }>).text.length
              : 0;
          const vOff = childPointToStreamOffset(
            step.mask.projectedChildren,
            workingIdx,
            0
          );

          if (vOff !== null) {
            try {
              const cOff = mapViewOffsetToCanonical([step.mask], vOff, 'right');
              const cChildIdx = streamOffsetToTextChildIndex(
                step.mask.canonicalChildren,
                cOff,
                leafLen > 0
              );

              if (cChildIdx !== null) workingIdx = cChildIdx;
            } catch {
              // Keep current index if leaf starts strictly inside a replacement span.
            }
          }
          continue;
        }

        let matchedIdx = -1;

        if (typeof nextId === 'string' && nextId.length > 0) {
          matchedIdx = step.mask.canonicalChildren.findIndex(
            (c) =>
              ElementApi.isElement(c) &&
              (c as Readonly<{ id?: unknown }>).id === nextId
          );
        }
        if (matchedIdx === -1) {
          const vOff = childPointToStreamOffset(
            step.mask.projectedChildren,
            workingIdx,
            0
          );

          if (vOff !== null) {
            const cOff = mapViewOffsetToCanonical([step.mask], vOff, 'right');
            const cInlineIdx = streamOffsetToInlineChildIndex(
              step.mask.canonicalChildren,
              cOff
            );

            if (cInlineIdx !== null) matchedIdx = cInlineIdx;
          }
        }
        if (matchedIdx !== -1) {
          workingIdx = matchedIdx;
        }
      }

      mappedTail.push(workingIdx);
      projNode = nextProj;
      canonNode = canonNode.children[workingIdx];
      continue;
    }

    mappedTail.push(vChildIdx);
    projNode = nextProj;
    canonNode = canonNode.children[vChildIdx];
  }

  return [...mapping.basePath, c0, ...mappedTail];
};

export const liftViewPoint = (
  session: LensSession,
  point: Point,
  defaultRoot: string,
  snap: LensProjectionSnapshot
): Point => {
  const root = resolveCoordinateRoot(point.root, defaultRoot);

  if (point.path.length < 2) {
    const path = liftViewPath(session, point.path, 'existing', root, snap);

    return point.root !== undefined
      ? { offset: point.offset, path, root: point.root }
      : { offset: point.offset, path };
  }

  const parentViewPath = point.path.slice(0, -1);
  const parentCanonicalPath = liftViewPath(
    session,
    parentViewPath,
    'existing',
    root,
    snap
  );
  const mapping = snap.rootMappings.get(root);
  const canonicalRootChildren = rootChildrenOfDoc(snap.baseDoc, root);
  const projectedRootChildren = mapping?.projectedChildren;

  if (canonicalRootChildren && projectedRootChildren) {
    const projectedParent = DocumentIndex.fromValue(projectedRootChildren).node(
      parentViewPath
    );
    const canonicalParent = DocumentIndex.fromValue(canonicalRootChildren).node(
      parentCanonicalPath
    );

    if (
      projectedParent &&
      ElementApi.isElement(projectedParent) &&
      canonicalParent &&
      ElementApi.isElement(canonicalParent)
    ) {
      const steps: ElementChildTransformStack | undefined =
        snap.elementChildTransforms.get(projectedParent) ??
        snap.elementChildTransforms.get(canonicalParent) ??
        (typeof (canonicalParent as Readonly<{ id?: unknown }>).id === 'string'
          ? snap.elementTextMasks
              .get((canonicalParent as Readonly<{ id: string }>).id)
              ?.map((mask) => ({ kind: 'mask' as const, mask }))
          : undefined);

      if (steps && steps.length > 0) {
        let leafIdx = getDefined(point.path.at(-1));
        let leafOffset = point.offset;

        for (let s = steps.length - 1; s >= 0; s -= 1) {
          const step = getDefined(steps[s]);

          if (step.kind === 'mask') {
            const vStreamOffset = childPointToStreamOffset(
              step.mask.projectedChildren,
              leafIdx,
              leafOffset
            );

            if (vStreamOffset === null) {
              throw new EditorLensError(
                'hidden-target',
                'View point is outside the projected text stream.'
              );
            }
            const cStreamOffset = mapViewOffsetToCanonical(
              [step.mask],
              vStreamOffset,
              'caret'
            );
            const cLeaf = streamOffsetToChildPoint(
              step.mask.canonicalChildren,
              cStreamOffset
            );

            if (!cLeaf) {
              throw new EditorLensError(
                'hidden-target',
                'Cannot map masked text offset to a canonical leaf.'
              );
            }
            leafIdx = cLeaf.childIndex;
            ({ leafOffset } = cLeaf);
          } else {
            const mapped = mapViewPointThroughPrunedMapping(
              step.mapping,
              leafIdx,
              leafOffset
            );

            if (!mapped) {
              throw new EditorLensError(
                'hidden-target',
                `View point [${point.path.join(', ')}]:${point.offset} is outside the pruned container.`
              );
            }
            leafIdx = mapped.childIndex;
            leafOffset = mapped.offset;
          }
        }

        const mappedPath: Path = [...parentCanonicalPath, leafIdx];

        return point.root !== undefined
          ? { offset: leafOffset, path: mappedPath, root: point.root }
          : { offset: leafOffset, path: mappedPath };
      }
    }
  }

  const path = liftViewPath(session, point.path, 'existing', root, snap);

  return point.root !== undefined
    ? { offset: point.offset, path, root: point.root }
    : { offset: point.offset, path };
};

export const liftViewRange = (
  session: LensSession,
  range: Range,
  defaultRoot: string,
  snap: LensProjectionSnapshot
): LiftedViewRange => {
  const anchorRoot = resolveCoordinateRoot(range.anchor.root, defaultRoot);
  const focusRoot = resolveCoordinateRoot(range.focus.root, defaultRoot);

  if (anchorRoot !== focusRoot) {
    throw new EditorLensError(
      'hidden-target',
      'Cannot span a range across different roots in a lens view.'
    );
  }

  const [start, end] = RangeApi.edges(range);
  const vStart = start.path[0];
  const vEnd = end.path[0];
  const mapping = snap.rootMappings.get(anchorRoot);

  if (!mapping) {
    throw new EditorLensError(
      'hidden-target',
      `Root "${anchorRoot}" is hidden by this lens.`
    );
  }
  if (mapping.missingSubtree) {
    throw new EditorLensError(
      'subtree-missing',
      'Focused subtree container is missing.'
    );
  }
  if (
    vStart === undefined ||
    vEnd === undefined ||
    vStart < 0 ||
    vEnd < 0 ||
    vStart >= mapping.viewToCanonical.length ||
    vEnd >= mapping.viewToCanonical.length
  ) {
    throw new EditorLensError(
      'hidden-target',
      'Range endpoint lies outside the visible blocks of this lens.'
    );
  }

  const cStart = getDefined(mapping.viewToCanonical[vStart]);
  const cEnd = getDefined(mapping.viewToCanonical[vEnd]);
  const contiguous = cEnd - cStart === vEnd - vStart;

  const liftedAnchor = liftViewPoint(session, range.anchor, anchorRoot, snap);
  const liftedFocus = liftViewPoint(session, range.focus, anchorRoot, snap);
  const liftedRange: Range = { anchor: liftedAnchor, focus: liftedFocus };

  if (contiguous) {
    return Object.freeze({
      contiguous: true,
      range: liftedRange,
      vEnd,
      vStart,
      visibleRanges: Object.freeze([liftedRange]),
    });
  }

  // Build per-visible-block canonical sub-ranges for non-destructive ops across a gap.
  const visibleRanges: Range[] = [];
  const rootProp = start.root !== undefined ? { root: start.root } : undefined;

  for (let v = vStart; v <= vEnd; v += 1) {
    const c = getDefined(mapping.viewToCanonical[v]);
    const block = getDefined(mapping.canonicalChildren[c]);
    const blockCanonicalPath: Path = [...mapping.basePath, c];
    const subStart =
      v === vStart
        ? liftViewPoint(session, start, anchorRoot, snap)
        : getFirstTextPointInSubtree(block, blockCanonicalPath);
    const subEnd =
      v === vEnd
        ? liftViewPoint(session, end, anchorRoot, snap)
        : getLastTextPointInSubtree(block, blockCanonicalPath);

    if (subStart && subEnd) {
      visibleRanges.push({
        anchor: rootProp ? { ...subStart, ...rootProp } : subStart,
        focus: rootProp ? { ...subEnd, ...rootProp } : subEnd,
      });
    }
  }

  return Object.freeze({
    contiguous: false,
    range: liftedRange,
    vEnd,
    vStart,
    visibleRanges: Object.freeze(visibleRanges),
  });
};

export const liftSelectionTarget = (
  session: LensSession,
  target: EditorSelectionTarget,
  defaultRoot: string,
  snap: LensProjectionSnapshot
): EditorSelection | null => {
  if (SelectionApi.isNode(target)) {
    const root = resolveCoordinateRoot(target.root, defaultRoot);
    const paths: Path[] = [];

    for (const p of target.paths) {
      try {
        paths.push(liftViewPath(session, p, 'existing', root, snap));
      } catch {
        return null;
      }
    }
    try {
      const anchorPath = liftViewPath(
        session,
        target.anchorPath,
        'existing',
        root,
        snap
      );
      const focusPath = liftViewPath(
        session,
        target.focusPath,
        'existing',
        root,
        snap
      );

      const firstPath = paths[0];

      if (!firstPath) return null;

      return SelectionApi.nodes([firstPath, ...paths.slice(1)], {
        anchorPath,
        focusPath,
        mode: target.mode,
        ...(target.root !== undefined ? { root: target.root } : {}),
      });
    } catch {
      return null;
    }
  }

  if (SelectionApi.isGrid(target)) {
    const root = resolveCoordinateRoot(target.root, defaultRoot);

    try {
      const anchorCellPath = liftViewPath(
        session,
        target.anchorCellPath,
        'existing',
        root,
        snap
      );
      const focusCellPath = liftViewPath(
        session,
        target.focusCellPath,
        'existing',
        root,
        snap
      );

      if (
        anchorCellPath.length < 3 ||
        focusCellPath.length !== anchorCellPath.length ||
        !PathApi.equals(anchorCellPath.slice(0, -2), focusCellPath.slice(0, -2))
      ) {
        return null;
      }

      return SelectionApi.grid({
        anchorCellPath,
        focusCellPath,
        ...(target.root !== undefined ? { root: target.root } : {}),
      });
    } catch {
      return null;
    }
  }

  if (SelectionApi.isMultiRange(target)) {
    const liftedRanges: Range[] = [];

    for (const range of target.ranges) {
      try {
        liftedRanges.push(
          liftViewRange(session, range, defaultRoot, snap).range
        );
      } catch {
        return null;
      }
    }

    if (liftedRanges.length === 0) return null;

    return SelectionApi.multiRange(liftedRanges as [Range, ...Range[]], {
      primaryIndex: Math.min(target.primaryIndex, liftedRanges.length - 1),
    });
  }

  if (SelectionApi.isRecord(target)) {
    if (snap.recordPolicies.get(target.recordSet)?.mode === 'deny') {
      return null;
    }
    for (const id of target.ids) {
      if (!snap.recordsApi.has(target.recordSet, id)) {
        return null;
      }
    }

    return target;
  }

  if (RangeApi.isRange(target)) {
    try {
      const lifted = liftViewRange(session, target, defaultRoot, snap);

      return SelectionApi.text(lifted.range, {
        ...(SelectionApi.isText(target) && target.affinity !== undefined
          ? { affinity: target.affinity }
          : {}),
        ...(SelectionApi.isText(target) && target.marks !== undefined
          ? { marks: target.marks }
          : {}),
      });
    } catch {
      return null;
    }
  }

  if (PointApi.isPoint(target)) {
    try {
      const point = liftViewPoint(session, target, defaultRoot, snap);

      return SelectionApi.text({ anchor: point, focus: point });
    } catch {
      return null;
    }
  }

  if (PathApi.isPath(target)) {
    try {
      const canonicalPath = liftViewPath(
        session,
        target,
        'existing',
        defaultRoot,
        snap
      );
      const mapping = snap.rootMappings.get(defaultRoot);
      const canonicalRoot = rootChildrenOfDoc(snap.baseDoc, defaultRoot) ?? [];
      const docIndex = DocumentIndex.fromValue(canonicalRoot);
      const node = docIndex.node(canonicalPath);

      if (!node) return null;
      if (TextApi.isText(node)) {
        const point: Point = {
          offset: 0,
          path: canonicalPath,
          ...(defaultRoot === MAIN_ROOT_KEY ? {} : { root: defaultRoot }),
        };

        return SelectionApi.text({ anchor: point, focus: point });
      }

      const first = getFirstTextPointInSubtree(
        node as unknown as Descendant,
        canonicalPath
      );

      if (first) {
        const point: Point =
          defaultRoot === MAIN_ROOT_KEY
            ? first
            : { ...first, root: defaultRoot };

        return SelectionApi.text({ anchor: point, focus: point });
      }

      if (mapping) {
        return settleSelectionMode(
          getEditorSchema(session.owner),
          SelectionApi.nodes([canonicalPath], {
            anchorPath: canonicalPath,
            focusPath: canonicalPath,
            mode: 'block',
            ...(defaultRoot === MAIN_ROOT_KEY ? {} : { root: defaultRoot }),
          }),
          docIndex
        );
      }

      return null;
    } catch {
      return null;
    }
  }

  return null;
};

/**
 * Resolve a `NodeTarget` (`Path | NodeKey | Descendant | { id }`) strictly within
 * the lens-projected frame, rejecting any hidden node with `EditorLensError('hidden-target')`.
 */
export const resolveVisibleNodePath = (
  session: LensSession,
  target: NodeTarget,
  root: string,
  snap: LensProjectionSnapshot
): Path => {
  if (PathApi.isPath(target)) {
    return target;
  }

  const mapping = snap.rootMappings.get(root);

  if (!mapping || mapping.missingSubtree) {
    throw new EditorLensError(
      'subtree-missing',
      'Focused subtree container is missing.'
    );
  }

  // `{ id }` target
  if (
    typeof target === 'object' &&
    target !== null &&
    !Array.isArray(target) &&
    Object.hasOwn(target, 'id') &&
    Reflect.ownKeys(target).length === 1 &&
    typeof (target as Readonly<{ id?: unknown }>).id === 'string'
  ) {
    const { id } = target as Readonly<{ id: string }>;
    const found = findElementPathById(mapping.projectedChildren, id);

    if (!found) {
      throw new EditorLensError(
        'hidden-target',
        `Element "${id}" is not visible in this lens.`
      );
    }

    return found.path;
  }

  // `NodeKey` or `Descendant`
  const snapIndex = snapshotIndexOf(
    session.owner,
    mapping.projectedChildren,
    snap.baseLane
  );

  if (typeof target === 'string') {
    const path = snapIndex.pathOf(target);

    if (!path) {
      throw new EditorLensError(
        'hidden-target',
        `Node key "${target}" is not visible in this lens.`
      );
    }

    return [...path];
  }

  if (NodeApi.isDescendant(target)) {
    const key = getOrCreateNodeKey(target, session.owner, snap.baseLane);
    const path = snapIndex.pathOf(key);

    if (!path) {
      throw new EditorLensError(
        'hidden-target',
        'Target node is not visible in this lens.'
      );
    }

    return [...path];
  }

  throw new EditorLensError(
    'hidden-target',
    'Target is not visible in this lens.'
  );
};

/**
 * Clamp a canonical point (for example a post-delete fallback caret that landed
 * inside a hidden block) to the nearest surviving visible text point.
 */
export const clampCanonicalPointToVisible = (
  session: LensSession,
  canonicalPoint: Point,
  root: string,
  snap: LensProjectionSnapshot
): Point | null => {
  const mapped = mapCanonicalPointToView(session, canonicalPoint, root, snap);

  if (mapped) return canonicalPoint;

  const mapping = snap.rootMappings.get(root);

  if (
    !mapping ||
    mapping.missingSubtree ||
    mapping.viewToCanonical.length === 0
  ) {
    return null;
  }

  const baseLen = mapping.basePath.length;
  const rawIdx =
    canonicalPoint.path.length > baseLen
      ? getDefined(canonicalPoint.path[baseLen])
      : 0;

  // Prefer nearest preceding visible block (end of text), else nearest following (start of text).
  let prevVisible = -1;
  let nextVisible = -1;

  for (const c of mapping.viewToCanonical) {
    if (c < rawIdx) prevVisible = c;
    else if (c > rawIdx && nextVisible === -1) nextVisible = c;
  }

  const chosen = prevVisible !== -1 ? prevVisible : nextVisible;

  if (chosen === -1) return null;

  const block = getDefined(mapping.canonicalChildren[chosen]);
  const blockPath: Path = [...mapping.basePath, chosen];
  const point =
    prevVisible !== -1
      ? getLastTextPointInSubtree(block, blockPath)
      : getFirstTextPointInSubtree(block, blockPath);

  if (!point) return null;

  return canonicalPoint.root !== undefined
    ? { ...point, root: canonicalPoint.root }
    : point;
};

/** Lift a view-coordinate `Path`, `Point`, or `Range` for `editor.anchor` / `tx.anchor`. */
export const liftLocationForAnchor = (
  session: LensSession,
  value: Path | Point | Range,
  root: string,
  snap: LensProjectionSnapshot
): Path | Point | Range | null => {
  const mapping = snap.rootMappings.get(root);

  if (!mapping || mapping.missingSubtree) return null;

  try {
    if (PathApi.isPath(value)) {
      if (value.length === 0) return [...mapping.basePath];

      return liftViewPath(session, value, 'existing', root, snap);
    }
    if (PointApi.isPoint(value)) {
      return liftViewPoint(session, value, root, snap);
    }
    if (RangeApi.isRange(value)) {
      const anchor = liftViewPoint(session, value.anchor, root, snap);
      const focus = liftViewPoint(session, value.focus, root, snap);

      return { anchor, focus };
    }
  } catch {
    return null;
  }

  return null;
};

/** Project a canonical `Path`, `Point`, or `Range` back to view coordinates for `anchor.resolve()`. */
export const projectLocationForAnchor = (
  session: LensSession,
  value: Path | Point | Range,
  root: string,
  snap: LensProjectionSnapshot
): Path | Point | Range | null => {
  const mapping = snap.rootMappings.get(root);

  if (!mapping || mapping.missingSubtree) return null;

  if (PathApi.isPath(value)) {
    if (
      mapping.basePath.length > 0 &&
      PathApi.equals(value, mapping.basePath)
    ) {
      return [];
    }

    return mapCanonicalPathToView(session, value, root, snap);
  }
  if (PointApi.isPoint(value)) {
    return mapCanonicalPointToView(session, value, root, snap);
  }
  if (RangeApi.isRange(value)) {
    const anchor = mapCanonicalPointToView(session, value.anchor, root, snap);
    const focus = mapCanonicalPointToView(session, value.focus, root, snap);

    return anchor && focus ? { anchor, focus } : null;
  }

  return null;
};
