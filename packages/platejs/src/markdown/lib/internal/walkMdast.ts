import type { Node as UnistNode } from 'unist';

type WalkParent = UnistNode & { children: UnistNode[] };

const isParentNode = (node: UnistNode): node is WalkParent =>
  Array.isArray((node as Partial<WalkParent>).children);

type WalkTest<TNode extends UnistNode> =
  | string
  | ((node: UnistNode) => node is TNode)
  | ((node: UnistNode) => boolean);

/**
 * Depth-first pre-order tree walker for MDAST/UNIST trees.
 *
 * Returning a number resumes iteration of `parent.children` at that index
 * without descending into the removed node. Replacing `parent.children[index]`
 * in place and returning `undefined` descends into the replacement node.
 */
export function walkMdast<TNode extends UnistNode = UnistNode>(
  tree: UnistNode,
  test: WalkTest<TNode>,
  visitor: (
    node: TNode,
    index: number | undefined,
    parent: WalkParent | undefined
  ) => number | undefined | void
): void {
  const matches =
    typeof test === 'string' ? (node: UnistNode) => node.type === test : test;

  const visitNode = (
    node: UnistNode,
    index: number | undefined,
    parent: WalkParent | undefined
  ): number | undefined => {
    let current = node;

    if (matches(current)) {
      const next = visitor(current as TNode, index, parent);

      if (typeof next === 'number') {
        return next;
      }

      if (parent !== undefined && index !== undefined) {
        const updated = parent.children[index];

        if (!updated) return undefined;
        current = updated;
      }
    }

    if (isParentNode(current)) {
      const { children } = current;

      for (let i = 0; i < children.length;) {
        const nextIndex = visitNode(children[i], i, current);

        i = typeof nextIndex === 'number' ? nextIndex : i + 1;
      }
    }

    return undefined;
  };

  visitNode(tree, undefined, undefined);
}
