import type { Selection } from '../interfaces/editor';
import { type Element, ElementApi } from '../interfaces/element';
import type { Descendant } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { DocumentIndex } from './change/document-index';
import {
  doesRangeTouchHiddenDescendants,
  isPathHiddenByDescendants,
  mapCanonicalChildThroughPrunedMapping,
} from './lens-elements';
import type { LensSession } from './lens-runtime';
import {
  childPointToStreamOffset,
  doesCanonicalRangeTouchTextMask,
  mapCanonicalOffsetToView,
  mapCanonicalRangeToView,
  streamOffsetToChildPoint,
  streamOffsetToInlineChildIndex,
  streamOffsetToTextChildIndex,
  subtreeHasMaskedText,
} from './lens-text-mask';
import {
  readElementAtPath,
  resolveCoordinateRoot,
  rootChildrenOfDoc,
} from './lens-tree-utils';
import type {
  ElementChildTransformStack,
  LensProjectionSnapshot,
} from './lens-types';
import {
  filterRecordSelectionIds,
  pickNearestSurvivingIndex,
} from './selection-helpers';

const resolveElementTransformSteps = (
  snap: LensProjectionSnapshot,
  canonEl: Element,
  projEl?: Element | null
): ElementChildTransformStack | undefined => {
  const byRef =
    (projEl ? snap.elementChildTransforms.get(projEl) : undefined) ??
    snap.elementChildTransforms.get(canonEl);

  if (byRef && byRef.length > 0) return byRef;

  const { id } = canonEl as Readonly<{ id?: unknown }>;

  if (typeof id === 'string') {
    const masks = snap.elementTextMasks.get(id);

    if (masks && masks.length > 0) {
      return masks.map((mask) => ({ kind: 'mask' as const, mask }));
    }
  }

  return undefined;
};

export const mapCanonicalPathToView = (
  session: LensSession,
  canonicalPath: Path,
  root: string,
  snap: LensProjectionSnapshot
): Path | null => {
  const mapping = snap.rootMappings.get(root);

  if (!mapping || mapping.missingSubtree) return null;
  if (canonicalPath.length === 0) {
    return mapping.basePath.length === 0 ? [] : null;
  }

  const baseLen = mapping.basePath.length;

  if (canonicalPath.length <= baseLen) return null;
  for (let i = 0; i < baseLen; i += 1) {
    if (canonicalPath[i] !== mapping.basePath[i]) return null;
  }

  const childIdx = getDefined(canonicalPath[baseLen]);
  const viewIdx = mapping.canonicalToView.get(childIdx);

  if (viewIdx === undefined) return null;

  if (
    mapping.hiddenDescendantPaths.length > 0 &&
    isPathHiddenByDescendants(canonicalPath, mapping.hiddenDescendantPaths)
  ) {
    return null;
  }

  const canonicalTail = canonicalPath.slice(baseLen + 1);
  const blockPruned = mapping.prunedCanonicalIndices.has(childIdx);

  if ((!session.hasTextMask() && !blockPruned) || canonicalTail.length === 0) {
    return [viewIdx, ...canonicalTail];
  }

  const canonicalRootChildren = rootChildrenOfDoc(snap.baseDoc, root);
  const projectedRootChildren = mapping.projectedChildren;

  if (!canonicalRootChildren || !projectedRootChildren) {
    return [viewIdx, ...canonicalTail];
  }

  let projNode: Descendant | undefined = projectedRootChildren[viewIdx];
  let canonNode: Descendant | undefined = DocumentIndex.fromValue(
    canonicalRootChildren
  ).node([...mapping.basePath, childIdx]) as Descendant | undefined;
  const mappedTail: number[] = [];

  for (const cChildIdx of canonicalTail) {
    if (
      !projNode ||
      !ElementApi.isElement(projNode) ||
      !canonNode ||
      !ElementApi.isElement(canonNode)
    ) {
      mappedTail.push(cChildIdx);
      projNode = undefined;
      canonNode = undefined;
      continue;
    }

    const steps = resolveElementTransformSteps(snap, canonNode, projNode);
    const nextCanon: Descendant | undefined = canonNode.children[cChildIdx];
    let workingChildIdx = cChildIdx;

    if (steps && steps.length > 0) {
      const isElementChild = Boolean(
        nextCanon && ElementApi.isElement(nextCanon)
      );
      const nextId = isElementChild
        ? (nextCanon as Readonly<{ id?: unknown }>).id
        : undefined;

      for (const step of steps) {
        if (step.kind === 'prune') {
          const mapped = mapCanonicalChildThroughPrunedMapping(
            step.mapping,
            workingChildIdx
          );

          if (!mapped) return null;
          workingChildIdx = mapped.childIndex;
          continue;
        }

        if (!isElementChild) {
          const upstreamChild = step.mask.canonicalChildren[workingChildIdx];
          const cStart = childPointToStreamOffset(
            step.mask.canonicalChildren,
            workingChildIdx,
            0
          );

          if (cStart === null || !upstreamChild) return null;
          const leafLen = ElementApi.isElement(upstreamChild)
            ? 0
            : (upstreamChild as Readonly<{ text: string }>).text.length;
          let vOff: number | null;

          if (leafLen === 0) {
            vOff = mapCanonicalOffsetToView([step.mask], cStart);
          } else {
            const intervals = mapCanonicalRangeToView(
              [step.mask],
              cStart,
              cStart + leafLen
            );

            vOff = intervals.length > 0 ? intervals[0][0] : null;
          }

          if (vOff === null) return null;
          const vChildIdx = streamOffsetToTextChildIndex(
            step.mask.projectedChildren,
            vOff,
            leafLen > 0
          );

          if (vChildIdx === null) return null;
          workingChildIdx = vChildIdx;
          continue;
        }

        let matchedIdx = -1;

        if (typeof nextId === 'string' && nextId.length > 0) {
          matchedIdx = step.mask.projectedChildren.findIndex(
            (c) =>
              ElementApi.isElement(c) &&
              (c as Readonly<{ id?: unknown }>).id === nextId
          );
          if (matchedIdx === -1) return null;
        } else {
          const cOff = childPointToStreamOffset(
            step.mask.canonicalChildren,
            workingChildIdx,
            0
          );

          if (cOff === null) return null;
          const intervals = mapCanonicalRangeToView(
            [step.mask],
            cOff,
            cOff + 1
          );

          if (
            intervals.length !== 1 ||
            intervals[0][1] - intervals[0][0] !== 1
          ) {
            return null;
          }
          const vInlineIdx = streamOffsetToInlineChildIndex(
            step.mask.projectedChildren,
            intervals[0][0]
          );

          if (vInlineIdx === null) return null;
          matchedIdx = vInlineIdx;
        }

        workingChildIdx = matchedIdx;
      }
    }

    mappedTail.push(workingChildIdx);
    projNode = projNode.children[workingChildIdx];
    canonNode = nextCanon;
  }

  return [viewIdx, ...mappedTail];
};

export const mapCanonicalPointToView = (
  session: LensSession,
  point: Point,
  defaultRoot: string,
  snap: LensProjectionSnapshot
): Point | null => {
  const root = resolveCoordinateRoot(point.root, defaultRoot);
  const mapping = snap.rootMappings.get(root);

  if (!mapping || mapping.missingSubtree) return null;

  if (point.path.length < 2) {
    const viewPath = mapCanonicalPathToView(session, point.path, root, snap);

    if (!viewPath) return null;

    return point.root !== undefined
      ? { offset: point.offset, path: viewPath, root: point.root }
      : { offset: point.offset, path: viewPath };
  }

  if (
    mapping.hiddenDescendantPaths.length > 0 &&
    isPathHiddenByDescendants(point.path, mapping.hiddenDescendantPaths)
  ) {
    return null;
  }

  const parentCanonicalPath = point.path.slice(0, -1);
  const parentViewPath = mapCanonicalPathToView(
    session,
    parentCanonicalPath,
    root,
    snap
  );

  if (!parentViewPath) return null;

  const cLeafIdx = getDefined(point.path.at(-1));
  let mappedLeafIdx = cLeafIdx;
  let mappedOffset = point.offset;
  const topCanonicalIdx =
    point.path.length > mapping.basePath.length
      ? mapping.viewToCanonical[getDefined(parentViewPath[0])]
      : undefined;
  const blockPruned =
    topCanonicalIdx !== undefined &&
    mapping.prunedCanonicalIndices.has(topCanonicalIdx);

  if (session.hasTextMask() || blockPruned) {
    const canonicalRootChildren = rootChildrenOfDoc(snap.baseDoc, root);
    const projectedRootChildren = mapping.projectedChildren;

    if (canonicalRootChildren && projectedRootChildren) {
      const canonicalParent = DocumentIndex.fromValue(
        canonicalRootChildren
      ).node(parentCanonicalPath);
      const projectedParent = DocumentIndex.fromValue(
        projectedRootChildren
      ).node(parentViewPath);

      if (
        canonicalParent &&
        ElementApi.isElement(canonicalParent) &&
        projectedParent &&
        ElementApi.isElement(projectedParent)
      ) {
        const steps = resolveElementTransformSteps(
          snap,
          canonicalParent,
          projectedParent
        );

        if (steps && steps.length > 0) {
          for (const step of steps) {
            if (step.kind === 'prune') {
              const mapped = mapCanonicalChildThroughPrunedMapping(
                step.mapping,
                mappedLeafIdx,
                mappedOffset
              );

              if (!mapped) return null;
              mappedLeafIdx = mapped.childIndex;
              mappedOffset = mapped.offset ?? mappedOffset;
            } else {
              const cStreamOffset = childPointToStreamOffset(
                step.mask.canonicalChildren,
                mappedLeafIdx,
                mappedOffset
              );

              if (cStreamOffset === null) return null;
              const vStreamOffset = mapCanonicalOffsetToView(
                [step.mask],
                cStreamOffset
              );

              if (vStreamOffset === null) return null;
              const vLeaf = streamOffsetToChildPoint(
                step.mask.projectedChildren,
                vStreamOffset
              );

              if (!vLeaf) return null;
              mappedLeafIdx = vLeaf.childIndex;
              mappedOffset = vLeaf.leafOffset;
            }
          }
        }
      }
    }
  }

  const mappedViewPath: Path = [...parentViewPath, mappedLeafIdx];

  return point.root !== undefined
    ? { offset: mappedOffset, path: mappedViewPath, root: point.root }
    : { offset: mappedOffset, path: mappedViewPath };
};

export const mapSelectionToView = (
  session: LensSession,
  selection: Selection,
  defaultRoot: string,
  snap: LensProjectionSnapshot
): Selection => {
  if (!selection) return null;

  switch (selection.kind) {
    case 'node': {
      const root = resolveCoordinateRoot(selection.root, defaultRoot);
      const anchorPath = mapCanonicalPathToView(
        session,
        selection.anchorPath,
        root,
        snap
      );
      const focusPath = mapCanonicalPathToView(
        session,
        selection.focusPath,
        root,
        snap
      );

      if (!anchorPath || !focusPath) return null;

      const mappedPaths: Path[] = [];

      for (const p of selection.paths) {
        const mapped = mapCanonicalPathToView(session, p, root, snap);

        if (!mapped) return null;
        mappedPaths.push(mapped);
      }

      const firstMapped = mappedPaths[0];

      if (!firstMapped) return null;

      return SelectionApi.nodes([firstMapped, ...mappedPaths.slice(1)], {
        anchorPath,
        focusPath,
        mode: selection.mode,
        ...(selection.root !== undefined ? { root: selection.root } : {}),
      });
    }

    case 'grid': {
      const root = resolveCoordinateRoot(selection.root, defaultRoot);
      const gridMapping = snap.rootMappings.get(root);

      if (
        gridMapping &&
        doesRangeTouchHiddenDescendants(
          selection.anchorCellPath,
          selection.focusCellPath,
          gridMapping.hiddenDescendantPaths
        )
      ) {
        return null;
      }
      const anchorCellPath = mapCanonicalPathToView(
        session,
        selection.anchorCellPath,
        root,
        snap
      );
      const focusCellPath = mapCanonicalPathToView(
        session,
        selection.focusCellPath,
        root,
        snap
      );

      if (
        !anchorCellPath ||
        !focusCellPath ||
        anchorCellPath.length < 3 ||
        focusCellPath.length !== anchorCellPath.length ||
        !PathApi.equals(anchorCellPath.slice(0, -2), focusCellPath.slice(0, -2))
      ) {
        return null;
      }

      return SelectionApi.grid({
        anchorCellPath,
        focusCellPath,
        ...(selection.root !== undefined ? { root: selection.root } : {}),
      });
    }

    case 'multi-range': {
      const mappedEntries: Array<
        Readonly<{ origIndex: number; range: Range }>
      > = [];

      for (let index = 0; index < selection.ranges.length; index += 1) {
        const range = selection.ranges[index];
        const anchorRoot = resolveCoordinateRoot(
          range.anchor.root,
          defaultRoot
        );
        const focusRoot = resolveCoordinateRoot(range.focus.root, defaultRoot);

        if (anchorRoot !== focusRoot) continue;
        const rangeMapping = snap.rootMappings.get(anchorRoot);

        if (
          rangeMapping &&
          doesRangeTouchHiddenDescendants(
            range.anchor.path,
            range.focus.path,
            rangeMapping.hiddenDescendantPaths
          )
        ) {
          continue;
        }
        const anchor = mapCanonicalPointToView(
          session,
          range.anchor,
          anchorRoot,
          snap
        );
        const focus = mapCanonicalPointToView(
          session,
          range.focus,
          focusRoot,
          snap
        );

        if (anchor && focus) {
          mappedEntries.push({ origIndex: index, range: { anchor, focus } });
        }
      }

      if (mappedEntries.length === 0) return null;

      const primaryIndex = pickNearestSurvivingIndex(
        mappedEntries,
        selection.primaryIndex
      );

      return SelectionApi.multiRange(
        mappedEntries.map((entry) => entry.range) as [Range, ...Range[]],
        { primaryIndex }
      );
    }

    case 'record': {
      if (snap.recordPolicies.get(selection.recordSet)?.mode === 'deny') {
        return null;
      }

      return filterRecordSelectionIds(selection, (id) =>
        snap.recordsApi.has(selection.recordSet, id)
      );
    }

    case 'text': {
      const anchorRoot = resolveCoordinateRoot(
        selection.anchor.root,
        defaultRoot
      );
      const focusRoot = resolveCoordinateRoot(
        selection.focus.root,
        defaultRoot
      );

      if (anchorRoot !== focusRoot) return null;

      const textMapping = snap.rootMappings.get(anchorRoot);

      if (
        textMapping &&
        doesRangeTouchHiddenDescendants(
          selection.anchor.path,
          selection.focus.path,
          textMapping.hiddenDescendantPaths
        )
      ) {
        return null;
      }

      const anchor = mapCanonicalPointToView(
        session,
        selection.anchor,
        anchorRoot,
        snap
      );
      const focus = mapCanonicalPointToView(
        session,
        selection.focus,
        focusRoot,
        snap
      );

      if (!anchor || !focus) return null;

      return SelectionApi.text(
        { anchor, focus },
        {
          ...(selection.affinity !== undefined
            ? { affinity: selection.affinity }
            : {}),
          ...(selection.marks !== undefined ? { marks: selection.marks } : {}),
        }
      );
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const childStreamSpanInElement = (
  children: readonly Descendant[],
  childIndex: number
): Readonly<{ end: number; start: number }> | null => {
  if (childIndex < 0 || childIndex >= children.length) return null;

  let offset = 0;

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const len =
      child && !ElementApi.isElement(child)
        ? (child as Readonly<{ text: string }>).text.length
        : 1;

    if (i === childIndex) {
      return { end: offset + len, start: offset };
    }
    offset += len;
  }

  return null;
};

const doesCanonicalRangeTouchTextMaskInSnapshot = (
  session: LensSession,
  canonicalRange: Range,
  root: string,
  snap: LensProjectionSnapshot
): boolean => {
  if (!session.hasTextMask()) return false;

  const baseRootChildren = rootChildrenOfDoc(snap.baseDoc, root);

  if (!baseRootChildren) return false;

  const projectedRootChildren = rootChildrenOfDoc(snap.document, root) ?? [];
  const [start, end] = RangeApi.edges(canonicalRange);

  const resolveProjectedNode = (canonicalPath: Path) => {
    const viewPath = mapCanonicalPathToView(session, canonicalPath, root, snap);

    return viewPath ? readElementAtPath(projectedRootChildren, viewPath) : null;
  };

  const resolveTransformSteps = (canonicalPath: Path, node: Descendant) => {
    if (!ElementApi.isElement(node)) return null;
    const projectedNode = resolveProjectedNode(canonicalPath);
    const steps = resolveElementTransformSteps(snap, node, projectedNode);

    if (!steps || !steps.some((step) => step.kind === 'mask')) {
      return null;
    }

    return steps;
  };

  const walkSubtree = (nodes: readonly Descendant[], prefix: Path): boolean => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (!node) continue;
      const childPath = [...prefix, i];
      const isStart = PathApi.equals(childPath, start.path);
      const isEnd = PathApi.equals(childPath, end.path);
      const isAncestorStart = PathApi.isAncestor(childPath, start.path);
      const isAncestorEnd = PathApi.isAncestor(childPath, end.path);

      if (
        !isStart &&
        !isAncestorStart &&
        PathApi.isBefore(childPath, start.path)
      ) {
        continue;
      }
      if (!isEnd && !isAncestorEnd && PathApi.isAfter(childPath, end.path)) {
        break;
      }

      if (!isStart && !isEnd && !isAncestorStart && !isAncestorEnd) {
        if (
          subtreeHasMaskedText(
            node,
            snap.elementTextMasks,
            snap.maskedElementRefs
          )
        ) {
          return true;
        }
        if (ElementApi.isElement(node)) {
          const projectedNode = resolveProjectedNode(childPath);

          if (
            projectedNode &&
            subtreeHasMaskedText(
              projectedNode,
              snap.elementTextMasks,
              snap.maskedElementRefs
            )
          ) {
            return true;
          }
        }
        continue;
      }

      if (!ElementApi.isElement(node)) continue;

      const steps = resolveTransformSteps(childPath, node);

      if (steps) {
        const depth = childPath.length;
        let startState: Readonly<{
          childIndex: number;
          offset: number | null;
        }> | null = isAncestorStart
          ? {
              childIndex: getDefined(start.path[depth]),
              offset: start.path.length === depth + 1 ? start.offset : null,
            }
          : null;
        let endState: Readonly<{
          childIndex: number;
          offset: number | null;
        }> | null = isAncestorEnd
          ? {
              childIndex: getDefined(end.path[depth]),
              offset: end.path.length === depth + 1 ? end.offset : null,
            }
          : null;

        for (let stepIdx = 0; stepIdx < steps.length; stepIdx += 1) {
          const step = getDefined(steps[stepIdx]);

          if (step.kind === 'prune') {
            if (startState !== null) {
              const mapped = mapCanonicalChildThroughPrunedMapping(
                step.mapping,
                startState.childIndex,
                startState.offset ?? 0
              );

              if (!mapped) return true;
              startState = {
                childIndex: mapped.childIndex,
                offset:
                  startState.offset === null
                    ? null
                    : (mapped.offset ?? startState.offset),
              };
            }
            if (endState !== null) {
              const mapped = mapCanonicalChildThroughPrunedMapping(
                step.mapping,
                endState.childIndex,
                endState.offset ?? 0
              );

              if (!mapped) return true;
              endState = {
                childIndex: mapped.childIndex,
                offset:
                  endState.offset === null
                    ? null
                    : (mapped.offset ?? endState.offset),
              };
            }
            continue;
          }

          const { mask } = step;
          const cStart =
            startState === null
              ? 0
              : startState.offset !== null
                ? childPointToStreamOffset(
                    mask.canonicalChildren,
                    startState.childIndex,
                    startState.offset
                  )
                : (childStreamSpanInElement(
                    mask.canonicalChildren,
                    startState.childIndex
                  )?.start ?? null);
          const cEnd =
            endState === null
              ? mask.canonicalLength
              : endState.offset !== null
                ? childPointToStreamOffset(
                    mask.canonicalChildren,
                    endState.childIndex,
                    endState.offset
                  )
                : (childStreamSpanInElement(
                    mask.canonicalChildren,
                    endState.childIndex
                  )?.end ?? null);

          if (
            cStart === null ||
            cEnd === null ||
            doesCanonicalRangeTouchTextMask([mask], cStart, cEnd)
          ) {
            return true;
          }

          if (stepIdx < steps.length - 1) {
            if (startState !== null) {
              if (startState.offset !== null) {
                const vOff = mapCanonicalOffsetToView([mask], cStart);

                if (vOff === null) return true;
                const vPt = streamOffsetToChildPoint(
                  mask.projectedChildren,
                  vOff
                );

                if (!vPt) return true;
                startState = {
                  childIndex: vPt.childIndex,
                  offset: vPt.leafOffset,
                };
              } else {
                const intervals = mapCanonicalRangeToView(
                  [mask],
                  cStart,
                  cStart + 1
                );

                if (
                  intervals.length !== 1 ||
                  intervals[0][1] - intervals[0][0] !== 1
                ) {
                  return true;
                }
                const vIdx = streamOffsetToInlineChildIndex(
                  mask.projectedChildren,
                  intervals[0][0]
                );

                if (vIdx === null) return true;
                startState = { childIndex: vIdx, offset: null };
              }
            }
            if (endState !== null) {
              if (endState.offset !== null) {
                const vOff = mapCanonicalOffsetToView([mask], cEnd);

                if (vOff === null) return true;
                const vPt = streamOffsetToChildPoint(
                  mask.projectedChildren,
                  vOff
                );

                if (!vPt) return true;
                endState = {
                  childIndex: vPt.childIndex,
                  offset: vPt.leafOffset,
                };
              } else {
                const intervals = mapCanonicalRangeToView(
                  [mask],
                  cEnd - 1,
                  cEnd
                );

                if (
                  intervals.length !== 1 ||
                  intervals[0][1] - intervals[0][0] !== 1
                ) {
                  return true;
                }
                const vIdx = streamOffsetToInlineChildIndex(
                  mask.projectedChildren,
                  intervals[0][0]
                );

                if (vIdx === null) return true;
                endState = { childIndex: vIdx, offset: null };
              }
            }
          }
        }
      }

      if (walkSubtree(node.children, childPath)) {
        return true;
      }
    }

    return false;
  };

  return walkSubtree(baseRootChildren, []);
};

/**
 * Map a canonical `Range` into `snap`'s view coordinates while failing closed
 * when it hits or spans hidden roots, hidden top-level blocks, pruned
 * descendants, or redacted text-mask spans.
 */
export const mapCanonicalRangeConfinedToView = (
  session: LensSession,
  canonicalRange: Range,
  defaultRoot: string,
  snap: LensProjectionSnapshot,
  options?: Readonly<{ allowTopLevelGaps?: boolean }>
): Range | null => {
  const anchorRoot = resolveCoordinateRoot(
    canonicalRange.anchor.root,
    defaultRoot
  );
  const focusRoot = resolveCoordinateRoot(
    canonicalRange.focus.root,
    defaultRoot
  );

  if (anchorRoot !== focusRoot) return null;

  const mapping = snap.rootMappings.get(anchorRoot);

  if (!mapping || mapping.missingSubtree) return null;
  if (
    doesRangeTouchHiddenDescendants(
      canonicalRange.anchor.path,
      canonicalRange.focus.path,
      mapping.hiddenDescendantPaths
    )
  ) {
    return null;
  }

  const anchor = mapCanonicalPointToView(
    session,
    canonicalRange.anchor,
    anchorRoot,
    snap
  );
  const focus = mapCanonicalPointToView(
    session,
    canonicalRange.focus,
    focusRoot,
    snap
  );

  if (!anchor || !focus) return null;

  if (!options?.allowTopLevelGaps) {
    const baseLen = mapping.basePath.length;
    const aTop = canonicalRange.anchor.path[baseLen];
    const fTop = canonicalRange.focus.path[baseLen];
    const vAnchorTop = anchor.path[0];
    const vFocusTop = focus.path[0];

    if (
      aTop !== undefined &&
      fTop !== undefined &&
      vAnchorTop !== undefined &&
      vFocusTop !== undefined &&
      Math.abs(fTop - aTop) !== Math.abs(vFocusTop - vAnchorTop)
    ) {
      return null;
    }

    if (
      doesCanonicalRangeTouchTextMaskInSnapshot(
        session,
        canonicalRange,
        anchorRoot,
        snap
      )
    ) {
      return null;
    }
  }

  return { ...canonicalRange, anchor, focus };
};
