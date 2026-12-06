import {
  type EditorCoreStateView,
  type NodeTarget,
  PathApi,
  RangeApi,
  type Selection,
  SelectionApi,
} from '../../../facade';

export const isPlainTextPasteTarget = (
  state: EditorCoreStateView,
  at?: NodeTarget | Selection
): boolean => {
  if (
    at === null ||
    (at !== undefined &&
      (SelectionApi.isNode(at) ||
        SelectionApi.isGrid(at) ||
        SelectionApi.isMultiRange(at)))
  ) {
    return false;
  }

  const target =
    at !== undefined
      ? RangeApi.isRange(at)
        ? at
        : state.ranges.get(at)
      : state.selection.nodes().length > 0
        ? null
        : state.selection();

  if (!target || !RangeApi.isRange(target)) return false;

  const startBlock = state.nodes.block({ at: RangeApi.start(target) });

  if (!startBlock) return false;

  const endBlock = RangeApi.isCollapsed(target)
    ? startBlock
    : state.nodes.block({ at: RangeApi.end(target) });

  return (
    !!endBlock &&
    PathApi.equals(startBlock[1], endBlock[1]) &&
    state.schema.getElementSlicePolicy(startBlock[0]).plainText
  );
};
