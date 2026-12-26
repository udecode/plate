import type { Descendant, Path } from '../types';
import { isElementNode } from '../types';
import { type CountOrderTree, isOrderLeaf, type OrderNode } from './count-tree';

function trackIds(
  node: Descendant,
  byId: Map<string, object>,
  remove: boolean
): void {
  if (!isElementNode(node)) return;
  if (typeof node.id === 'string' && node.id) {
    if (remove) {
      if (byId.get(node.id) === node) byId.delete(node.id);
    } else if (!byId.has(node.id)) {
      byId.set(node.id, node);
    }
  }
  for (const child of node.children) {
    trackIds(child, byId, remove);
  }
}

function indexIds(
  n: OrderNode<Descendant, any>,
  byId: Map<string, object>
): void {
  if (isOrderLeaf(n)) {
    for (const item of n.items) {
      trackIds(item, byId, false);
    }
    return;
  }
  for (const child of n.children) {
    indexIds(child, byId);
  }
}

/** Attaches an incremental lineage `id -> node` map onto a CountOrderTree and locates `id` in O(log_32 N). */
export function locateTreeById(
  tree: CountOrderTree<Descendant, any>,
  id: string
): readonly [Descendant, Path] | null {
  let byId = tree.indexed ? tree._idMap : undefined;
  if (!byId) {
    tree.ensureIndexed();
    const map = new Map<string, object>();
    indexIds(tree.root, map);
    byId = map;
    tree._idMap = map;
    tree._onMutate = (rem, ins, clear) => {
      if (clear) {
        map.clear();
        return;
      }
      for (const item of rem) trackIds(item, map, true);
      for (const item of ins) trackIds(item, map, false);
    };
  }
  const obj = byId.get(id);
  if (!obj) return null;
  const path = tree.locateObject(obj);
  return path ? [obj as Descendant, path] : null;
}

export const hasTreeIdIndex = (tree: CountOrderTree<any, any>): boolean =>
  tree.indexed && tree._idMap !== undefined;
