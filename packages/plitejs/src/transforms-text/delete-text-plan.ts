import {
  getCurrentSelection,
  getCurrentSelectionRoot,
} from '../core/draft-selection';
import { getEditorSchema } from '../core/editor-runtime';
import {
  above as editorAbove,
  hasPath as editorHasPath,
  point as editorPoint,
} from '../core/editor-static-api';
import { isNonEditable } from '../core/writable-text';
import { node as getNode } from '../editor/node';
import {
  type Location,
  LocationApi,
  NodeApi,
  type Path,
  PathApi,
  type Element as EditorElement,
  type Point,
  PointApi,
  type Range,
  type Selection,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import type { TextMutationMethods } from '../interfaces/transforms/text';
import { getLocationRoot, stripLocationRoots } from '../internal/root-location';

export type DeleteOptions = NonNullable<
  Parameters<TextMutationMethods['delete']>[1]
> & {
  preserveInlineEdge?: boolean;
};

export type DeletePathTarget = {
  fallbackAssociation: 'backward' | 'forward';
  fallbackPoint?: Point;
  initialAt: DeleteOptions['at'];
  kind: 'path';
  path: Path;
};

export type TransactionWriter = {
  setMarks: (marks: Record<string, unknown> | null) => void;
  setSelection: (selection: Selection) => void;
};

export const getCurrentNode = (editor: Editor, path: Path) =>
  getNode(editor, path)[0];

export const isTextNode = (
  node: unknown
): node is import('../interfaces').Text =>
  node != null && typeof node === 'object' && 'text' in node;

const getImplicitSelectionRoot = (editor: Editor) =>
  getCurrentSelection(editor) ? getCurrentSelectionRoot(editor) : undefined;

export const getTransactionRoot = (
  editor: Editor,
  at: Location | undefined
): string | undefined => {
  if (at === undefined) {
    return getImplicitSelectionRoot(editor);
  }

  return LocationApi.isPath(at) ? undefined : getLocationRoot(at);
};

export const getHighestNonEditable = (editor: Editor, at: Path | Point) => {
  const schema = getEditorSchema(editor);

  return editorAbove(editor, {
    at,
    match: (node) => NodeApi.isElement(node) && isNonEditable(schema, node),
    mode: 'highest',
    voids: true,
  });
};

export const pathContainsPoint = (path: readonly number[], point: Point) =>
  PathApi.equals(path, point.path) || PathApi.isAncestor(path, point.path);

export const matchPointRootVisibility = (
  point: Point,
  reference: Point
): Point => {
  if (reference.root === undefined) {
    return stripLocationRoots(point);
  }

  return point.root === undefined ? { ...point, root: reference.root } : point;
};

export const getLivePoint = (
  editor: Editor,
  point: Point | null | undefined
) => {
  if (!point || !editorHasPath(editor, point.path)) {
    return null;
  }

  return point;
};

export const shouldKeepSplitTextAfterInteriorElementRemoval = (
  editor: Editor,
  start: Point,
  end: Point,
  isAcrossBlocks: boolean
) =>
  !isAcrossBlocks &&
  start.path.length === end.path.length &&
  PathApi.equals(start.path.slice(0, -1), end.path.slice(0, -1)) &&
  Math.abs((start.path.at(-1) ?? 0) - (end.path.at(-1) ?? 0)) > 1 &&
  (() => {
    const parentPath = start.path.slice(0, -1) as Path;

    if (!editorHasPath(editor, parentPath)) {
      return false;
    }

    const parent = getCurrentNode(editor, parentPath);

    if (!NodeApi.isElement(parent)) {
      return false;
    }

    const from = Math.min(start.path.at(-1) ?? 0, end.path.at(-1) ?? 0) + 1;
    const to = Math.max(start.path.at(-1) ?? 0, end.path.at(-1) ?? 0);

    for (let index = from; index < to; index += 1) {
      const child = parent.children[index];

      if (child && NodeApi.isElement(child)) {
        return true;
      }
    }

    return false;
  })();

export const shouldPreserveEmptyStartBlockForHangingRange = (
  editor: Editor,
  start: Point,
  isSingleText: boolean,
  isAcrossBlocks: boolean,
  preserveEndBlock: boolean,
  originalHangingBlockRange: boolean,
  startLineBlock: readonly [import('../interfaces').Node, Path] | undefined
) =>
  !isSingleText &&
  isAcrossBlocks &&
  (preserveEndBlock || originalHangingBlockRange) &&
  startLineBlock &&
  NodeApi.isElement(startLineBlock[0]) &&
  !getEditorSchema(editor).isVoid(startLineBlock[0]) &&
  PointApi.equals(
    start,
    matchPointRootVisibility(
      editorPoint(editor, startLineBlock[1], { edge: 'start' }),
      start
    )
  )
    ? startLineBlock[1]
    : null;

export type DeleteRangePlan = {
  distance: number;
  effectiveEndBlockPath: Path | null;
  editableEdges: boolean;
  effectiveRange: Range;
  effectiveStartBlockPath: Path | null;
  end: Point;
  endNonEditable: ReturnType<typeof getHighestNonEditable>;
  hanging: boolean;
  initialAt: DeleteOptions['at'];
  isAcrossBlocks: boolean;
  isCollapsed: boolean;
  isSingleText: boolean;
  kind: 'range';
  originalEndAtEffectiveEndStart: boolean;
  preserveEmptyStartBlockPath: Path | null;
  preserveEndBlock: boolean;
  preserveInlineEdge: boolean;
  preservedEmptyStartBlock: EditorElement | null;
  removedInteriorElementSiblingStructure: boolean;
  reverse: boolean;
  start: Point;
  startJoinBlockPath: Path | null;
  startNonEditable: ReturnType<typeof getHighestNonEditable>;
  topLevelCountBefore: number;
  unit: NonNullable<DeleteOptions['unit']>;
  voids: boolean;
};
