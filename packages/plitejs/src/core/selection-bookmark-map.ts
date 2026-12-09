import type { RootKey } from '../interfaces/editor';
import {
  MAIN_ROOT_KEY,
  readDocumentRootChildren,
} from '../internal/root-location';
import {
  type DocumentChange,
  getDocumentChangeLazyBefore,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
  hasInternalDocumentChangeRoot,
} from './change/document-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
} from './change/tokens';
import { applyV4Steps } from './change/v4/apply';
import { mapV4StreamPoints, type V4StreamPoint } from './change/v4/map-point';
import type { V4Step } from './change/v4/types';
import { cloneFrozen } from './clone';
import { isFillElementId } from './element-id';
import type {
  MapSelectionBookmarkOptions,
  SelectionBookmark,
  SelectionNodeBookmark,
  SelectionPointBookmark,
  SelectionRangeBookmark,
} from './selection-bookmark';
import {
  filterRecordSelectionIds,
  pickNearestSurvivingIndex,
  resolveSurvivingNodeEndpoints,
} from './selection-helpers';

type ElementRootState = Readonly<{
  hasFinalTree: boolean;
  removed: ReadonlySet<string>;
  rootOf: ReadonlyMap<string, RootKey>;
}>;

const indexSubtreeRoots = (
  node: JsonElementNode,
  root: RootKey,
  rootOf: Map<string, RootKey>
) => {
  if (typeof node.id === 'string' && node.id.length > 0) {
    rootOf.set(node.id, root);
  }
  for (const child of node.children) {
    if (isElementNode(child)) {
      indexSubtreeRoots(child, root, rootOf);
    }
  }
};

const clearSubtreeRemoved = (node: JsonElementNode, removed: Set<string>) => {
  if (typeof node.id === 'string' && node.id.length > 0) {
    removed.delete(node.id);
  }
  for (const child of node.children) {
    if (isElementNode(child)) {
      clearSubtreeRemoved(child, removed);
    }
  }
};

const resolveV4ElementRootState = (
  steps: readonly V4Step[],
  base?: JsonEditorValue
): ElementRootState => {
  const removed = new Set<string>();
  const rootOf = new Map<string, RootKey>();

  if (base) {
    const afterValue = applyV4Steps(base, steps);

    for (const node of afterValue.children) {
      if (isElementNode(node)) indexSubtreeRoots(node, MAIN_ROOT_KEY, rootOf);
    }
    if (afterValue.roots) {
      for (const r of Object.keys(afterValue.roots)) {
        const children = readDocumentRootChildren(afterValue, r);

        if (children) {
          for (const node of children) {
            if (isElementNode(node)) indexSubtreeRoots(node, r, rootOf);
          }
        }
      }
    }

    return { hasFinalTree: true, removed, rootOf };
  }

  for (const step of steps) {
    switch (step.op) {
      case 'insert_node': {
        clearSubtreeRemoved(step.node, removed);
        if ('root' in step.to) {
          indexSubtreeRoots(step.node, step.to.root, rootOf);
        }
        break;
      }
      case 'move_node': {
        if ('root' in step.to) {
          rootOf.set(step.id, step.to.root);
        }
        break;
      }
      case 'remove_node': {
        removed.add(step.id);
        rootOf.delete(step.id);
        break;
      }
      case 'join_nodes': {
        removed.add(step.source);
        rootOf.delete(step.source);
        break;
      }
      case 'unwrap_inline': {
        removed.add(step.id);
        rootOf.delete(step.id);
        break;
      }
      default: {
        break;
      }
    }
  }

  return { hasFinalTree: false, removed, rootOf };
};

const stepNeedsBaseForPointId = (
  step: V4Step,
  elementId: string,
  root: RootKey
): boolean => {
  switch (step.op) {
    case 'join_nodes': {
      return step.source === elementId;
    }
    case 'unwrap_inline': {
      return true;
    }
    case 'remove_node': {
      return step.id !== elementId;
    }
    case 'move_node': {
      return !('root' in step.to) || step.to.root !== root;
    }
    case 'insert_node': {
      return 'offset' in step.to;
    }
    case 'wrap_inline': {
      return step.target === elementId;
    }
    default: {
      return false;
    }
  }
};

const stepsNeedBaseForPointId = (
  steps: readonly V4Step[],
  elementId: string,
  root: RootKey
): boolean =>
  steps.some((step) => stepNeedsBaseForPointId(step, elementId, root));

const isStructuralElementStep = (step: V4Step): boolean =>
  step.op === 'insert_node' ||
  step.op === 'remove_node' ||
  step.op === 'move_node' ||
  step.op === 'join_nodes' ||
  step.op === 'unwrap_inline';

const stepNeedsBaseForNodeId = (
  step: V4Step,
  elementId: string,
  root: RootKey
): boolean => {
  switch (step.op) {
    case 'insert_node': {
      return !('root' in step.to) || step.to.root !== root;
    }
    case 'remove_node': {
      return step.id !== elementId;
    }
    case 'move_node': {
      return !('root' in step.to) || step.to.root !== root;
    }
    default: {
      return false;
    }
  }
};

const stepsNeedBaseForNodeId = (
  steps: readonly V4Step[],
  elementId: string,
  root: RootKey
): boolean =>
  steps.some((step) => stepNeedsBaseForNodeId(step, elementId, root));

const mapPosWithChange = (
  change: DocumentChange,
  root: RootKey,
  pos: number,
  options: MapSelectionBookmarkOptions,
  trackDeletion: boolean
): number | null =>
  change.mapPosition(pos, {
    association: options.association ?? 'forward',
    ...(options.base === undefined ? {} : { base: options.base }),
    ...(root === MAIN_ROOT_KEY ? {} : { root }),
    ...(trackDeletion ? { track: 'around' as const } : {}),
  });

/** @internal */
export const mapSelectionBookmarkCore = (
  bookmark: SelectionBookmark,
  change: DocumentChange,
  options: MapSelectionBookmarkOptions = {}
): SelectionBookmark | null => {
  if (change.empty) return bookmark;

  if (bookmark.kind === 'record') {
    const droppedIds = new Set<string>();
    const v4Steps = getV4Steps(change);

    if (v4Steps) {
      for (const step of v4Steps) {
        if (
          step.op !== 'patch_record' ||
          step.recordSet !== bookmark.recordSet
        ) {
          continue;
        }
        if (step.action === 'drop') {
          droppedIds.add(step.id);
        } else {
          droppedIds.delete(step.id);
        }
      }
    } else {
      for (const step of getV4RecordSteps(change)) {
        if (step.recordSet !== bookmark.recordSet) continue;
        if (step.action === 'drop') {
          droppedIds.add(step.id);
        } else {
          droppedIds.delete(step.id);
        }
      }
    }

    const immutableOps = getInternalDocumentChangeRecords(change).get(
      bookmark.recordSet
    );

    if (immutableOps) {
      for (const [id, json] of immutableOps) {
        if (json === null) {
          droppedIds.add(id);
        } else {
          droppedIds.delete(id);
        }
      }
    }

    if (droppedIds.size === 0) return bookmark;

    return filterRecordSelectionIds(bookmark, (id) => !droppedIds.has(id));
  }

  const root: RootKey = bookmark.root ?? MAIN_ROOT_KEY;

  if (change.deleteRoots.has(root)) return null;

  const baseValue =
    (options.base as JsonEditorValue | undefined) ??
    getDocumentChangeLazyBefore(change);
  const steps = getV4Steps(change) ?? [];
  const isBoundForRoot = hasInternalDocumentChangeRoot(change, root);
  const hasSteps = steps.length > 0;

  if (hasSteps && !isBoundForRoot && !baseValue) {
    try {
      change.mapPosition(0, {
        ...(root === MAIN_ROOT_KEY ? {} : { root }),
      });
    } catch {
      throw new Error(
        'mapSelectionBookmark requires options.base for an unbound v4 change.'
      );
    }
  }

  const deletion = options.deletion ?? 'nearest';
  const assocNum: -1 | 1 = options.association === 'backward' ? -1 : 1;
  const hasMoveStep = steps.some((step) => step.op === 'move_node');
  const hasStructuralElementStep =
    hasSteps && steps.some(isStructuralElementStep);
  let cachedElementRoots: ElementRootState | null | undefined;
  const getV4ElementRoots = (): ElementRootState | null => {
    if (!hasStructuralElementStep) return null;
    if (cachedElementRoots === undefined) {
      cachedElementRoots = resolveV4ElementRootState(steps, baseValue);
    }

    return cachedElementRoots;
  };

  const mapPoint = (
    point: SelectionPointBookmark,
    pointDeletion: 'drop' | 'nearest'
  ): SelectionPointBookmark | null => {
    const canMapPointV4 =
      hasSteps &&
      point.elementId !== undefined &&
      point.offset !== undefined &&
      (baseValue !== undefined ||
        !stepsNeedBaseForPointId(steps, point.elementId, root));
    let nextPos: number | undefined;

    if (point.pos !== undefined) {
      const trackDeletion =
        pointDeletion === 'drop' || (hasMoveStep && canMapPointV4);
      const mappedPos = mapPosWithChange(
        change,
        root,
        point.pos,
        options,
        trackDeletion
      );

      if (mappedPos === null) {
        if (!canMapPointV4) {
          return null;
        }
      } else {
        nextPos = mappedPos;
      }
    }

    let nextElementId: string | undefined;
    let nextOffset: number | undefined;

    if (point.elementId !== undefined && point.offset !== undefined) {
      if (!hasSteps) {
        if (isBoundForRoot) {
          nextElementId = undefined;
          nextOffset = undefined;
        } else {
          nextElementId = point.elementId;
          nextOffset = point.offset;
        }
      } else if (canMapPointV4) {
        const streamPoint: V4StreamPoint = {
          id: point.elementId,
          offset: point.offset,
          ...(root === MAIN_ROOT_KEY ? {} : { root }),
        };
        const mappedV4 = mapV4StreamPoints(
          steps,
          [streamPoint],
          [
            {
              deletion: pointDeletion,
              insertAssociation: assocNum,
              splitAssociation: assocNum,
            },
          ],
          baseValue
        );
        const mappedCursor = mappedV4.points[0];

        if (!mappedCursor) {
          return null;
        }
        if ((mappedCursor.root ?? MAIN_ROOT_KEY) !== root) {
          return null;
        }
        if (!isFillElementId(mappedCursor.id)) {
          nextElementId = mappedCursor.id;
          nextOffset = mappedCursor.offset;
        }
      } else {
        nextElementId = undefined;
        nextOffset = undefined;
      }
    }

    if (nextElementId === undefined && nextPos === undefined) {
      return null;
    }

    return Object.freeze({
      ...(point.affinity === undefined ? {} : { affinity: point.affinity }),
      ...(nextElementId === undefined || nextOffset === undefined
        ? {}
        : { elementId: nextElementId, offset: nextOffset }),
      ...(nextPos === undefined ? {} : { pos: nextPos }),
    });
  };

  const mapNode = (
    node: SelectionNodeBookmark
  ): SelectionNodeBookmark | null => {
    const canMapNodeV4 =
      hasSteps &&
      node.elementId !== undefined &&
      (baseValue !== undefined ||
        !stepsNeedBaseForNodeId(steps, node.elementId, root));
    let nextPos: number | undefined;

    if (node.pos !== undefined) {
      const mappedPos = mapPosWithChange(change, root, node.pos, options, true);

      if (mappedPos !== null) {
        nextPos = mappedPos;
      }
    }

    let nextElementId: string | undefined;

    if (node.elementId !== undefined) {
      if (!hasSteps) {
        if (isBoundForRoot) {
          nextElementId = undefined;
        } else {
          nextElementId = node.elementId;
        }
      } else if (canMapNodeV4) {
        const elementRoots = getV4ElementRoots();

        if (elementRoots) {
          if (elementRoots.hasFinalTree) {
            if (elementRoots.rootOf.get(node.elementId) !== root) {
              return null;
            }
          } else {
            if (elementRoots.removed.has(node.elementId)) {
              return null;
            }
            const finalRoot = elementRoots.rootOf.get(node.elementId);

            if (finalRoot !== undefined && finalRoot !== root) {
              return null;
            }
          }
        }
        nextElementId = node.elementId;
      } else {
        nextElementId = undefined;
      }
    }

    if (nextElementId === undefined && nextPos === undefined) {
      return null;
    }

    return Object.freeze({
      ...(nextElementId === undefined ? {} : { elementId: nextElementId }),
      ...(nextPos === undefined ? {} : { pos: nextPos }),
    });
  };

  const rootProp =
    bookmark.root === undefined
      ? ({} as const)
      : ({ root: bookmark.root } as const);

  switch (bookmark.kind) {
    case 'text': {
      const anchor = mapPoint(bookmark.anchor, deletion);
      const focus = mapPoint(bookmark.focus, deletion);

      if (!anchor || !focus) return null;

      const staysCollapsed =
        anchor.elementId === focus.elementId &&
        anchor.offset === focus.offset &&
        anchor.pos === focus.pos &&
        anchor.affinity === focus.affinity;

      return Object.freeze({
        ...(bookmark.affinity === undefined
          ? {}
          : { affinity: bookmark.affinity }),
        anchor,
        focus,
        kind: 'text',
        ...(staysCollapsed && bookmark.marks !== undefined
          ? { marks: cloneFrozen(bookmark.marks) }
          : {}),
        ...rootProp,
      });
    }

    case 'node': {
      const sameNodeBookmark = (
        left: SelectionNodeBookmark,
        right: SelectionNodeBookmark
      ) => left.elementId === right.elementId && left.pos === right.pos;
      const anchorIndex = bookmark.nodes.findIndex((entry) =>
        sameNodeBookmark(entry, bookmark.anchor)
      );
      const focusIndex = bookmark.nodes.findIndex((entry) =>
        sameNodeBookmark(entry, bookmark.focus)
      );
      const backward =
        anchorIndex !== -1 && focusIndex !== -1 && anchorIndex > focusIndex;
      const mappedNodes: SelectionNodeBookmark[] = [];

      for (const entry of bookmark.nodes) {
        const mapped = mapNode(entry);

        if (mapped) mappedNodes.push(mapped);
      }

      const first = mappedNodes[0];

      if (!first) return null;

      const frozenNodes: readonly [
        SelectionNodeBookmark,
        ...SelectionNodeBookmark[],
      ] = Object.freeze([first, ...mappedNodes.slice(1)]);
      const endpoints = resolveSurvivingNodeEndpoints(
        frozenNodes,
        mapNode(bookmark.anchor),
        mapNode(bookmark.focus),
        backward
      );

      return Object.freeze({
        anchor: endpoints.anchor,
        focus: endpoints.focus,
        kind: 'node',
        mode: mappedNodes.length === 1 ? bookmark.mode : 'block',
        nodes: frozenNodes,
        ...rootProp,
      });
    }

    case 'multi-range': {
      const mappedEntries: Array<
        Readonly<{ origIndex: number; range: SelectionRangeBookmark }>
      > = [];

      for (let index = 0; index < bookmark.ranges.length; index += 1) {
        const entry = bookmark.ranges[index];
        const anchor = mapPoint(entry.anchor, deletion);
        const focus = mapPoint(entry.focus, deletion);

        if (anchor && focus) {
          mappedEntries.push({
            origIndex: index,
            range: Object.freeze({ anchor, focus }),
          });
        }
      }

      if (mappedEntries.length === 0) return null;
      if (mappedEntries.length === 1) {
        const only = mappedEntries[0].range;

        return Object.freeze({
          anchor: only.anchor,
          focus: only.focus,
          kind: 'text',
          ...rootProp,
        });
      }

      const bestIndex = pickNearestSurvivingIndex(
        mappedEntries,
        bookmark.primaryIndex
      );

      return Object.freeze({
        kind: 'multi-range',
        primaryIndex: bestIndex,
        ranges: Object.freeze(
          mappedEntries.map((entry) => entry.range)
        ) as readonly [
          SelectionRangeBookmark,
          SelectionRangeBookmark,
          ...SelectionRangeBookmark[],
        ],
        ...rootProp,
      });
    }

    case 'grid': {
      const anchorCell = mapNode(bookmark.anchorCell);
      const focusCell = mapNode(bookmark.focusCell);

      const resolvedAnchor = anchorCell ?? focusCell;
      const resolvedFocus = focusCell ?? anchorCell;

      if (!resolvedAnchor || !resolvedFocus) return null;

      return Object.freeze({
        anchorCell: resolvedAnchor,
        focusCell: resolvedFocus,
        kind: 'grid',
        ...rootProp,
      });
    }

    default: {
      const _exhaustive: never = bookmark;

      return _exhaustive;
    }
  }
};
