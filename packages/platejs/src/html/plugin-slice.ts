import {
  blockOf,
  type EditorState,
  isElementNode,
  isTextblock,
  isTextNode,
  type NodeJSON,
  type Slice,
} from '../core';

export const hasHtmlContent = (nodes: readonly NodeJSON[]): boolean =>
  nodes.some((n) =>
    isTextNode(n)
      ? n.text.length > 0
      : n.type !== 'paragraph' || hasHtmlContent(n.children)
  );

export const adjustHtmlSlice = (
  slice: Slice,
  nodes: readonly NodeJSON[],
  inlineOnly: boolean,
  state: EditorState
): Slice => {
  const first = !inlineOnly && nodes.length === 1 ? nodes[0] : undefined;
  const nodeSpec =
    first && isElementNode(first) ? state.schema.nodes[first.type] : undefined;
  const target = blockOf(state);
  if (
    first &&
    isElementNode(first) &&
    isTextblock(state, first.type) &&
    !nodeSpec?.isolating &&
    !nodeSpec?.void &&
    nodeSpec?.allowMarks?.length !== 0 &&
    !('listType' in first) &&
    target &&
    target.start < target.end
  ) {
    return { ...slice, openEnd: 1, openStart: 1 };
  }
  return slice;
};
