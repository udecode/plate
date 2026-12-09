import {
  type EditorCoreStateView,
  type NodeTarget,
  PathApi,
  RangeApi,
  type Selection,
  SelectionApi,
} from '../../../facade';

const isPlainTextRange = (
  state: EditorCoreStateView,
  range: import('../../../facade').Range
): boolean => {
  const startBlock = state.nodes.block({ at: RangeApi.start(range) });

  if (!startBlock) return false;

  const endBlock = RangeApi.isCollapsed(range)
    ? startBlock
    : state.nodes.block({ at: RangeApi.end(range) });

  return (
    !!endBlock &&
    PathApi.equals(startBlock[1], endBlock[1]) &&
    state.schema.getElementSlicePolicy(startBlock[0]).plainText
  );
};

export const isPlainTextPasteTarget = (
  state: EditorCoreStateView,
  at?: NodeTarget | Selection
): boolean => {
  if (
    at === null ||
    (at !== undefined && (SelectionApi.isNode(at) || SelectionApi.isGrid(at)))
  ) {
    return false;
  }

  if (at !== undefined && SelectionApi.isMultiRange(at)) {
    return at.ranges.every((range) => isPlainTextRange(state, range));
  }

  if (at === undefined) {
    const selection = state.selection.value();

    if (
      !selection ||
      SelectionApi.isNode(selection) ||
      SelectionApi.isGrid(selection) ||
      SelectionApi.isRecord(selection)
    ) {
      return false;
    }

    if (SelectionApi.isMultiRange(selection)) {
      return selection.ranges.every((range) => isPlainTextRange(state, range));
    }

    return isPlainTextRange(state, selection);
  }

  if (SelectionApi.isRecord(at)) return false;

  const target = RangeApi.isRange(at) ? at : state.ranges.get(at);

  if (!target || !RangeApi.isRange(target)) return false;

  return isPlainTextRange(state, target);
};
