import { sameValue } from '../../../core';
import type { MdContainer } from '../internal/markdownEncodeScope';
import type { RootContent as MdRootContent } from '../mdast';

export type OwnContainers = WeakSet<MdRootContent>;

const LEADING_SPACES = /^ +/;
const TRAILING_SPACES = / +$/;

export const isMdMarkContainer = (node: MdRootContent): node is MdContainer =>
  node.type === 'delete' ||
  node.type === 'emphasis' ||
  node.type === 'mdxJsxTextElement' ||
  node.type === 'strong';

export const sameContainer = (
  left: MdRootContent,
  right: MdRootContent
): boolean =>
  left.type === right.type &&
  (left.type !== 'mdxJsxTextElement' ||
    (left.name === (right as typeof left).name &&
      sameValue(left.attributes, (right as typeof left).attributes)));

const isOwn = (
  own: OwnContainers,
  node: MdRootContent | undefined
): node is MdContainer => !!node && own.has(node);

const copyOwn = (
  own: OwnContainers,
  node: MdContainer,
  children: MdRootContent[]
): MdContainer => {
  const copy = { ...node, children } as MdContainer;

  own.add(copy);

  return copy;
};

const takeEdgeWhitespace = (
  children: MdRootContent[],
  end: 'end' | 'start'
): MdRootContent[] => {
  const taken: MdRootContent[] = [];

  for (;;) {
    const index = end === 'start' ? 0 : children.length - 1;
    const edge = children[index];

    if (edge?.type === 'break') {
      children.splice(index, 1);
      taken.push(edge);
      continue;
    }
    if (edge?.type !== 'text') break;
    const spaces = (end === 'start' ? LEADING_SPACES : TRAILING_SPACES).exec(
      edge.value
    )?.[0];

    if (!spaces) break;
    taken.push({ type: 'text', value: spaces });
    const rest =
      end === 'start'
        ? edge.value.slice(spaces.length)
        : edge.value.slice(0, -spaces.length);

    if (rest) {
      children[index] = { ...edge, value: rest };
      break;
    }
    children.splice(index, 1);
  }

  return end === 'start' ? taken : taken.reverse();
};

const hasContent = (node: MdRootContent, own: OwnContainers): boolean =>
  node.type === 'text' || node.type === 'inlineCode'
    ? node.value !== ''
    : !isOwn(own, node) ||
      (node.children as MdRootContent[]).some((child) =>
        hasContent(child, own)
      );

/**
 * A delimiter run cannot open before or close after a space or a line break,
 * so the spaces and line breaks at the ends of a container are written
 * outside it.
 */
export const withEdgesOutside = (
  nodes: readonly MdRootContent[],
  own: OwnContainers
): MdRootContent[] =>
  nodes.flatMap((node): MdRootContent[] => {
    if (!isOwn(own, node)) return [node];
    const children = withEdgesOutside(node.children, own);
    const before = takeEdgeWhitespace(children, 'start');
    const after = takeEdgeWhitespace(children, 'end');

    return [
      ...before,
      ...(children.some((child) => hasContent(child, own))
        ? [copyOwn(own, node, children)]
        : []),
      ...after,
    ];
  });

export const mergePhrasing = (
  nodes: readonly MdRootContent[],
  own: OwnContainers
): MdRootContent[] => {
  const merged: MdRootContent[] = [];

  for (const node of nodes) {
    const last = merged.at(-1);

    if (node.type === 'text' && node.value === '') continue;
    // Two code spans side by side would read as one span holding backticks.
    if (
      (last?.type === 'text' && node.type === 'text') ||
      (last?.type === 'inlineCode' && node.type === 'inlineCode')
    ) {
      merged[merged.length - 1] = { ...last, value: last.value + node.value };
    } else if (
      isOwn(own, last) &&
      isOwn(own, node) &&
      sameContainer(last, node)
    ) {
      merged[merged.length - 1] = copyOwn(
        own,
        last,
        mergePhrasing(
          [
            ...(last.children as MdRootContent[]),
            ...(node.children as MdRootContent[]),
          ],
          own
        )
      );
    } else if (isOwn(own, node)) {
      merged.push(copyOwn(own, node, mergePhrasing(node.children, own)));
    } else {
      merged.push(node);
    }
  }

  return merged;
};
