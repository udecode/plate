import { NodeApi } from '../interfaces';
import type {
  AnyEditor as Editor,
  EditorFragmentReadOptions,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { getContentSlice } from './get-content-slice';
import { getLiveSelection } from './state-live-queries';

const unwrapFragmentNodes = (
  nodes: readonly Descendant[],
  types: ReadonlySet<string>,
  result: Descendant[] = []
) => {
  for (const node of nodes) {
    if (
      NodeApi.isElement(node) &&
      typeof node.type === 'string' &&
      types.has(node.type)
    ) {
      unwrapFragmentNodes(node.children, types, result);
    } else {
      result.push(node);
    }
  }

  return result;
};

export const getFragment = (
  editor: Editor,
  options: EditorFragmentReadOptions = {}
) => {
  const selection = options.at ?? getLiveSelection(editor);

  const fragment = SelectionApi.isNode(selection)
    ? [...getContentSlice(editor, selection).content]
    : RangeApi.isRange(selection)
      ? NodeApi.fragment(editor, selection)
      : [];

  if (fragment.length > 0) {
    if (options.unwrap && options.unwrap.length > 0) {
      return unwrapFragmentNodes(fragment, new Set(options.unwrap));
    }

    return fragment;
  }
  return [];
};
