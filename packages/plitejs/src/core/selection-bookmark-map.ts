import type { RootKey } from '../interfaces/editor';
import {
  MAIN_ROOT_KEY,
  readDocumentRootChildren,
} from '../internal/root-location';
import {
  type DocumentChange,
  getDocumentChangeLazyBefore,
  getV4Steps,
  hasInternalDocumentChangeRoot,
} from './change/document-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from './change/tokens';
import { mapV4StreamPoints, type V4StreamPoint } from './change/v4/map-point';
import type { V4Step } from './change/v4/types';
import { isFillElementId } from './element-id';
import type {
  MapSelectionBookmarkOptions,
  SelectionBookmark,
  SelectionNodeBookmark,
  SelectionPointBookmark,
  SelectionRangeBookmark,
} from './selection-bookmark';

const collectDescendants = (node: JsonElementNode, out: Set<string>): void => {
  if (typeof node.id === 'string' && node.id.length > 0) {
    out.add(node.id);
  }
  for (const child of node.children) {
    if (isElementNode(child)) {
      collectDescendants(child, out);
    }
  }
};

const collectElementTreeIndex = (
  value: JsonEditorValue
): ReadonlyMap<string, JsonElementNode> => {
  const byId = new Map<string, JsonElementNode>();
  const walk = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        byId.set(node.id, node);
      }
      walk(node.children);
    }
  };

  walk(value.children);
  if (value.roots) {
    for (const root of Object.keys(value.roots)) {
      const children = readDocumentRootChildren(value, root);

      if (children) walk(children);
    }
  }

  return byId;
};

const collectRemovedElementIds = (
  steps: readonly V4Step[],
  base?: JsonEditorValue
): ReadonlySet<string> => {
  const removed = new Set<string>();
  const baseElements = base ? collectElementTreeIndex(base) : null;
  const insertedElements = new Map<string, JsonElementNode>();

  for (const step of steps) {
    if (step.op === 'insert_node') {
      const walk = (node: JsonElementNode) => {
        if (typeof node.id === 'string' && node.id.length > 0) {
          insertedElements.set(node.id, node);
        }
        for (const child of node.children) {
          if (isElementNode(child)) walk(child);
        }
      };

      walk(step.node);
    } else if (step.op === 'remove_node') {
      removed.add(step.id);
      const node = insertedElements.get(step.id) ?? baseElements?.get(step.id);

      if (node) collectDescendants(node, removed);
    } else if (step.op === 'join_nodes') {
      removed.add(step.source);
    } else if (step.op === 'unwrap_inline') {
      removed.add(step.id);
    }
  }

  return removed;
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
      return (
        'offset' in step.to || ('root' in step.to && step.to.root !== root)
      );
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

const stepNeedsBaseForNodeId = (
  step: V4Step,
  elementId: string,
  root: RootKey
): boolean => {
  switch (step.op) {
    case 'remove_node': {
      return step.id !== elementId;
    }
    case 'move_node': {
      return 'root' in step.to && step.to.root !== root;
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
  const v4RemovedIds = hasSteps
    ? collectRemovedElementIds(steps, baseValue)
    : null;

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
        if (v4RemovedIds?.has(node.elementId)) {
          return null;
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

      return Object.freeze({
        ...(bookmark.affinity === undefined
          ? {}
          : { affinity: bookmark.affinity }),
        anchor,
        focus,
        kind: 'text',
        ...(bookmark.marks === undefined ? {} : { marks: bookmark.marks }),
        ...rootProp,
      });
    }

    case 'node': {
      const mappedNodes: SelectionNodeBookmark[] = [];

      for (const entry of bookmark.nodes) {
        const mapped = mapNode(entry);

        if (mapped) mappedNodes.push(mapped);
      }

      const first = mappedNodes[0];

      if (!first) return null;

      const anchor = mapNode(bookmark.anchor) ?? first;
      const focus = mapNode(bookmark.focus) ?? mappedNodes.at(-1) ?? first;

      const frozenNodes: readonly [
        SelectionNodeBookmark,
        ...SelectionNodeBookmark[],
      ] = Object.freeze([first, ...mappedNodes.slice(1)]);

      return Object.freeze({
        anchor,
        focus,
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

      let bestIndex = 0;
      let bestDist = Number.POSITIVE_INFINITY;

      for (let i = 0; i < mappedEntries.length; i += 1) {
        const dist = Math.abs(
          mappedEntries[i].origIndex - bookmark.primaryIndex
        );

        if (dist < bestDist) {
          bestDist = dist;
          bestIndex = i;
        }
      }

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
