import {
  type BoardCamera,
  type BoardIntent,
  type BoardReadback,
  type BoardWorkload,
  boardRootName,
  isShapeType,
  type StoredNode,
  type StoredValue,
  typedIndexOf,
  VIEWPORT,
} from './stub-board-types.ts';

const shapesOfBoard = (value: StoredValue, board: StoredNode) =>
  value.roots?.[board.childRoots?.shapes ?? ''] ?? [];

const countTextBlocks = (nodes: readonly StoredNode[]): number =>
  nodes.reduce((sum, node) => {
    if (!node.children || node.type === 'board') return sum;
    if (node.children.every((child) => typeof child.text === 'string')) {
      return sum + 1;
    }

    return sum + countTextBlocks(node.children);
  }, 0);

export const readBoardWorkload = (
  value: StoredValue,
  typedShapeId: string,
  pendingShapes: readonly string[],
  camera: BoardCamera,
  collaboration: boolean
): BoardReadback => {
  const boards = value.children.filter((node) => node.type === 'board');
  const typedBoard = boards.find((board) =>
    shapesOfBoard(value, board).some((shape) => shape.shapeId === typedShapeId)
  );
  const shapes = typedBoard ? shapesOfBoard(value, typedBoard) : [];
  const typedIndex = shapes.findIndex(
    (shape) => shape.shapeId === typedShapeId
  );
  const typed = shapes[typedIndex];
  const ids = new Set(shapes.map((shape) => shape.shapeId));
  const frame = shapes.find(
    (shape) => shape.type === 'boardFrame' && shape.shapeId === typed?.frame
  );
  const view = {
    bottom: camera.y + VIEWPORT.height / camera.zoom,
    left: camera.x,
    right: camera.x + VIEWPORT.width / camera.zoom,
    top: camera.y,
  };
  const inView = (shape: StoredNode) => {
    const start = shape.start ?? shape.place ?? { x: 0, y: 0 };
    const end = shape.end ?? {
      x: start.x + (shape.size?.width ?? 0),
      y: start.y + (shape.size?.height ?? 0),
    };

    return (
      Math.max(start.x, end.x) >= view.left &&
      Math.min(start.x, end.x) <= view.right &&
      Math.max(start.y, end.y) >= view.top &&
      Math.min(start.y, end.y) <= view.bottom
    );
  };
  const last = shapes.length - 1;
  const pendingIds = new Set(pendingShapes);
  const pendingIndexes = shapes.flatMap((shape, index) =>
    shape.shapeId && pendingIds.has(shape.shapeId) ? [index] : []
  );
  const placement =
    pendingIndexes.length === 0
      ? 'none'
      : pendingIndexes.every((index, at) => index === at) &&
          typedIndex === pendingIndexes.length
        ? 'head'
        : pendingIndexes.every(
              (index, at) => at === 0 || index - pendingIndexes[at - 1] > 1
            )
          ? 'spread'
          : 'other';

  return {
    arrowsToTyped: shapes.filter(
      (shape) =>
        shape.type === 'boardArrow' &&
        ids.has(typedShapeId) &&
        (shape.start?.shape === typedShapeId ||
          shape.end?.shape === typedShapeId)
    ).length,
    blockCount: [value.children, ...Object.values(value.roots ?? {})].reduce(
      (sum, nodes) => sum + countTextBlocks(nodes),
      0
    ),
    boards: boards.length,
    collaboration,
    roots: Object.keys(value.roots ?? {}).length,
    typedRoot: typedBoard?.childRoots?.shapes ?? null,
    frameMembers: frame
      ? shapes.filter((shape) => shape.frame === frame.shapeId).length
      : 0,
    pending: new Set(pendingShapes.filter((id) => ids.has(id))).size,
    placement,
    shapesInView: shapes.filter(inView).length,
    shapesPerBoard: boards.map(
      (board) =>
        shapesOfBoard(value, board).filter((child) => isShapeType(child.type))
          .length
    ),
    typedIndex,
    typedPosition:
      typedIndex === -1
        ? 'missing'
        : typedIndex === 0
          ? 'first'
          : typedIndex === last
            ? 'last'
            : typedIndex === Math.floor(shapes.length / 2)
              ? 'middle'
              : 'other',
  };
};

export const expectedReadback = (workload: BoardWorkload) => ({
  arrowsToTyped: workload.arrowsToTyped,
  boards: workload.boards,
  collaboration: false,
  frameMembers: workload.frameMembers,
  pending: workload.pending,
  placement: workload.pending === 0 ? 'none' : workload.placement,
  roots: workload.boards,
  typedRoot: boardRootName(Math.floor(workload.boards / 2)),
  shapesPerBoard: Array.from(
    { length: workload.boards },
    () => workload.shapes
  ),
  typedPosition:
    workload.pending > 0 && workload.placement === 'head'
      ? 'other'
      : workload.position,
  typedIndex: typedIndexOf(workload.shapes, workload),
});

export const readIntent = (
  pendingBefore: number,
  pendingAfter: number
): BoardIntent => (pendingAfter > pendingBefore ? 'suggesting' : 'plain');
