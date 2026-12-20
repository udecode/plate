import { type Descendant, isElementNode } from './types';

/** Unwrap nested groups and their items without discarding intermediate blocks. */
export function flattenNestedGroups(
  nodes: readonly Descendant[],
  groupType: string,
  itemType: string,
  insideItem: boolean
): Descendant[] {
  const visit = (list: readonly Descendant[], inside: boolean): Descendant[] =>
    list.flatMap((node): Descendant[] => {
      if (!isElementNode(node)) return [node];
      if (inside && node.type === groupType) {
        return node.children.flatMap((item) =>
          visit(
            isElementNode(item) && item.type === itemType
              ? item.children
              : [item],
            true
          )
        );
      }
      const children = visit(node.children, inside || node.type === itemType);
      return [
        children.length === node.children.length &&
        children.every((child, i) => child === node.children[i])
          ? node
          : { ...node, children },
      ];
    });
  return visit(nodes, insideItem);
}
