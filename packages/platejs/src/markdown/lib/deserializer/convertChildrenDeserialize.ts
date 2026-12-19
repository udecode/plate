import type { Descendant } from '../internal/coreCompat';
import type { RootContent } from '../mdast';
import type { DeserializeMdContext, MarkdownMarks } from '../types';
import { convertNodesDeserialize } from './convertNodesDeserialize';

export const convertChildrenDeserialize = (
  children: RootContent[],
  marks: MarkdownMarks,
  options: DeserializeMdContext
): Descendant[] => {
  if (children.length === 0) {
    return [{ text: '' }];
  }

  return convertNodesDeserialize(children, marks, options);
};
