import type { EditorStateView, Value } from '../interfaces/editor';
import { NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { RangeApi } from '../interfaces/range';

type CommandStateView = EditorStateView<Value, any>;

export const equalsInRoot = (point: Point | undefined, target: Point) => {
  if (!point) return false;

  return PointApi.equals(
    point.root === undefined && target.root !== undefined
      ? { ...point, root: target.root }
      : point,
    target
  );
};

const withPointRoot = (
  point: Point | undefined,
  root: Point['root']
): Point | undefined =>
  point && root !== undefined ? { ...point, root } : point;

export const getBlockVoidBoundaryDeleteSpec = (state: CommandStateView) => {
  const selection = state.selection();

  if (!selection || !RangeApi.isCollapsed(selection)) {
    return null;
  }

  const block = state.nodes.block({
    at: selection.anchor,
    mode: 'highest',
    voids: true,
  });

  if (
    !block ||
    !PathApi.hasPrevious(block[1]) ||
    !equalsInRoot(state.points.start(block[1]), selection.anchor) ||
    NodeApi.string(block[0]) !== ''
  ) {
    return null;
  }

  const previousPath = PathApi.previous(block[1]);
  const previous = state.nodes.get(previousPath)?.[0];
  const point = withPointRoot(
    state.points.start(previousPath),
    selection.anchor.root
  );

  if (
    !point ||
    !previous ||
    !NodeApi.isElement(previous) ||
    !state.schema.isBlock(previous) ||
    !state.schema.isVoid(previous) ||
    !state.nodes.isSelectable(previous)
  ) {
    return null;
  }

  return state.transaction((tx) => {
    tx.nodes.remove({ at: block[1] });
    tx.selection.set(point);
  });
};

export const getLeadingInlineVoidBoundaryDeleteSpec = (
  state: CommandStateView
) => {
  const selection = state.selection();

  if (
    !selection ||
    !RangeApi.isCollapsed(selection) ||
    selection.anchor.offset !== 0
  ) {
    return null;
  }

  const point = selection.anchor;
  const isInlineVoidAt = (at: Path | Point) => {
    const node = PathApi.isPath(at)
      ? state.nodes.get(at)?.[0]
      : state.nodes.above({
          at,
          match: (candidate) =>
            NodeApi.isElement(candidate) &&
            state.schema.isInline(candidate) &&
            state.schema.isVoid(candidate),
          mode: 'lowest',
          voids: true,
        })?.[0];

    return (
      !!node &&
      NodeApi.isElement(node) &&
      state.schema.isInline(node) &&
      state.schema.isVoid(node)
    );
  };
  const block = state.nodes.block({
    at: point,
    mode: 'lowest',
    voids: true,
  });

  if (
    !block ||
    block[1].length !== 1 ||
    !PathApi.hasPrevious(block[1]) ||
    !equalsInRoot(state.points.start(block[1]), point)
  ) {
    return null;
  }

  const previousPath = PathApi.previous(block[1]);
  const previous = state.nodes.get(previousPath)?.[0];
  const nextSiblingPath = PathApi.next(point.path);

  if (
    !previous ||
    !NodeApi.isElement(previous) ||
    !state.schema.isBlock(previous) ||
    (!isInlineVoidAt(point) && !isInlineVoidAt(nextSiblingPath))
  ) {
    return null;
  }

  const firstChild = block[0].children[0];
  const sourceChildIndex =
    point.path.length === block[1].length + 1 &&
    point.path.at(-1) === 0 &&
    NodeApi.isText(firstChild) &&
    firstChild.text === ''
      ? 1
      : 0;
  const moveCount = block[0].children.length - sourceChildIndex;
  const previousEnd = withPointRoot(state.points.end(previousPath), point.root);

  if (!previousEnd) return null;

  return state.transaction((tx) => {
    const insertIndex = previous.children.length;
    const sourcePath = [...block[1], sourceChildIndex];

    for (let index = 0; index < moveCount; index++) {
      tx.nodes.move({
        at: sourcePath,
        to: [...previousPath, insertIndex + index],
        voids: true,
      });
    }
    tx.nodes.remove({ at: block[1], voids: true });
    tx.selection.set(previousEnd);
  });
};
