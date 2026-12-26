import type { Descendant } from '../../../core';
import type { DeserializeMdContext } from '../internal/conversionTypes';
import type { RootContent } from '../mdast';
import type { MarkdownMarks } from '../types';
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
