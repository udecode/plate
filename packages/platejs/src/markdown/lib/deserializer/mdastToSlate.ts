import type { Descendant } from '../internal/coreCompat';
import { isSingleBrHtml } from '../internal/markdownBreaks';
import type { Root } from '../mdast';
import type { DeserializeMdContext } from '../types';
import { buildSlateNode } from './convertNodesDeserialize';

export const mdastToSlate = (
  root: Root,
  options: DeserializeMdContext
): Descendant[] => {
  if (options.textWire !== false) {
    root.children = root.children.map((child) => {
      if (isSingleBrHtml(child)) {
        return {
          children: [{ type: 'text', value: '' }],
          position: child.position,
          type: 'paragraph',
        };
      }
      return child;
    });
  }

  options.onRootChildren?.(root.children);
  const marks = {};
  const nodes: Descendant[] = [];

  root.children.forEach((child, index) => {
    const converted = buildSlateNode(
      child,
      marks,
      options,
      index === 0
        ? (options.previousRootSibling ?? null)
        : root.children[index - 1]
    );

    options.onTopLevelBlockSpan?.(converted, child);
    for (const node of converted) nodes.push(node);
  });

  return nodes;
};
