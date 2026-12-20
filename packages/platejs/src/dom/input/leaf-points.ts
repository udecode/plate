import { type Path, pathEquals } from '../../core';

interface LeafPosition {
  readonly path: Path;
  readonly length: number;
}

// The direct renderer owns the leaf host, even if a mark splits its text into several nodes.
const leaves = new WeakMap<Node, LeafPosition>();
export function bindLeaf(node: Node, path: Path, length: number) {
  leaves.set(node, { path, length });
}

export function adoptLeaf(current: Node, next: Node) {
  const pos = leaves.get(next);
  if (pos) leaves.set(current, pos);
  else leaves.delete(current);
}

function findLeaf(node: Node, backward: boolean, path?: Path): Node | null {
  const pos = leaves.get(node);
  if (pos && (!path || pathEquals(pos.path, path))) return node;
  for (
    let child = backward ? node.lastChild : node.firstChild;
    child;
    child = backward ? child.previousSibling : child.nextSibling
  ) {
    const leaf = findLeaf(child, backward, path);
    if (leaf) return leaf;
  }
  return null;
}

const fromDOMPoint: typeof import('../input').fromDOMPoint = (
  editable,
  _,
  node,
  offset
) => {
  if (!node || !editable.contains(node)) return null;
  let cur: Node | null = node;
  while (cur && cur !== editable) {
    const pos = leaves.get(cur);
    if (pos) {
      let length = offset;
      if (cur !== node || node.nodeType !== 3) {
        const range = editable.ownerDocument.createRange();
        range.selectNodeContents(cur);
        range.setEnd(
          node,
          Math.max(
            0,
            Math.min(
              offset,
              node.nodeType === 3
                ? (node.nodeValue?.length ?? 0)
                : node.childNodes.length
            )
          )
        );
        ({ length } = range.toString());
      }
      return { path: pos.path, offset: Math.min(length, pos.length) };
    }
    cur = cur.parentNode;
  }
  if (node.nodeType !== 1) return null;
  for (const backward of [false, true]) {
    let child = node.childNodes[
      backward ? offset - 1 : offset
    ] as ChildNode | null;
    while (child) {
      const host = findLeaf(child, backward);
      const pos = host && leaves.get(host);
      if (pos) return { path: pos.path, offset: backward ? pos.length : 0 };
      child = backward ? child.previousSibling : child.nextSibling;
    }
  }
  return null;
};

const toDOMPoint: typeof import('../reconciler').toDOMPoint = (
  view,
  point,
  _children,
  _block,
  preferAfter
) => {
  const block = view.getBlockElement(point.path[0]);
  const host = block && findLeaf(block, false, point.path);
  if (!host) return null;
  let length = Math.max(
    0,
    Math.min(point.offset, leaves.get(host)?.length ?? 0)
  );
  if (host.nodeType === 3) return [host, length];
  const walker = host.ownerDocument?.createTreeWalker(host, 4);
  let last: Node = host;
  for (let text = walker?.nextNode(); text; text = walker?.nextNode()) {
    const n = text.nodeValue?.length ?? 0;
    if (length < n || (!preferAfter && length === n)) return [text, length];
    length -= n;
    last = text;
  }
  return [last, last.nodeValue?.length ?? 0];
};

export const leafPoints = { fromDOMPoint, toDOMPoint };
