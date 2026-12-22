import {
  countWork,
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  pathCompare,
  type Selection as CoreSelection,
  type Transaction,
} from '../../core';
import { normalizeElementListKind } from './markers';

export const isAncestorOrEqualPath = (
  ancestor: Path,
  target: Path
): boolean => {
  if (ancestor.length > target.length) return false;
  for (let i = 0; i < ancestor.length; i += 1) {
    if (ancestor[i] !== target[i]) return false;
  }
  return true;
};

const isLowestBlockEl = (tx: Transaction, el: ElementNode): boolean => {
  if (tx.schema.isInline(el.type)) return false;
  if (tx.schema.isVoid(el.type)) return true;
  return !el.children.some(
    (child) => isElementNode(child) && !tx.schema.isInline(child.type)
  );
};

const collectLowestBlocksUnder = (
  tx: Transaction,
  node: Descendant,
  path: Path,
  out: Array<readonly [ElementNode, Path]>
): void => {
  if (!isElementNode(node) || tx.schema.isInline(node.type)) return;
  if (isLowestBlockEl(tx, node)) {
    out.push([node, path]);
    return;
  }
  for (let i = 0; i < node.children.length; i += 1) {
    collectLowestBlocksUnder(tx, node.children[i], [...path, i], out);
  }
};

export const resolveListTargetBlocks = (
  tx: Transaction,
  atOrSel: unknown,
  root?: string
): Array<readonly [ElementNode, Path]> => {
  const out: Array<readonly [ElementNode, Path]> = [];
  const seen = new Set<string>();
  const pushUnique = (entry: readonly [ElementNode, Path]) => {
    const key = entry[1].join(',');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };
  const collectFromPaths = (paths: readonly Path[]) => {
    const docVal = tx.getValue();
    for (const p of paths) {
      const node = getNodeAtDoc(docVal, p, root);
      if (!node) continue;
      const entries: Array<readonly [ElementNode, Path]> = [];
      collectLowestBlocksUnder(tx, node, p, entries);
      for (const entry of entries) pushUnique(entry);
    }
  };
  if (Array.isArray(atOrSel)) {
    collectFromPaths([atOrSel as Path]);
    return out;
  }
  if (atOrSel && typeof atOrSel === 'object') {
    const selObj = atOrSel as CoreSelection;
    if (selObj.kind === 'node' && Array.isArray(selObj.paths)) {
      collectFromPaths(selObj.paths);
      return out;
    }
    if (selObj.kind === 'grid') {
      const gridPaths = (selObj as { readonly paths?: readonly Path[] }).paths;
      if (Array.isArray(gridPaths) && gridPaths.length > 0) {
        collectFromPaths(gridPaths);
        return out;
      }
      const minRow = Math.min(selObj.anchorCell[0], selObj.focusCell[0]);
      const maxRow = Math.max(selObj.anchorCell[0], selObj.focusCell[0]);
      const minCol = Math.min(selObj.anchorCell[1], selObj.focusCell[1]);
      const maxCol = Math.max(selObj.anchorCell[1], selObj.focusCell[1]);
      const rectPaths: Path[] = [];
      for (let r = minRow; r <= maxRow; r += 1) {
        for (let c = minCol; c <= maxCol; c += 1) {
          rectPaths.push([...selObj.tablePath, r, c]);
        }
      }
      collectFromPaths(rectPaths);
      return out;
    }
    if (selObj.kind === 'text' && selObj.anchor && selObj.focus) {
      const forward = pathCompare(selObj.anchor.path, selObj.focus.path) <= 0;
      const startPath = forward ? selObj.anchor.path : selObj.focus.path;
      const endPath = forward ? selObj.focus.path : selObj.anchor.path;
      const allLowest: Array<readonly [ElementNode, Path]> = [];
      const children = tx.children(root);
      for (let i = 0; i < children.length; i += 1) {
        collectLowestBlocksUnder(tx, children[i], [i], allLowest);
      }
      for (const entry of allLowest) {
        const blockPath = entry[1];
        const afterStart =
          pathCompare(startPath, blockPath) <= 0 ||
          isAncestorOrEqualPath(blockPath, startPath);
        const beforeEnd =
          pathCompare(blockPath, endPath) <= 0 ||
          isAncestorOrEqualPath(blockPath, endPath);
        if (afterStart && beforeEnd) {
          pushUnique(entry);
        }
      }
      return out;
    }
  }
  const children = tx.children(root);
  for (let i = 0; i < children.length; i += 1) {
    const entries: Array<readonly [ElementNode, Path]> = [];
    collectLowestBlocksUnder(tx, children[i], [i], entries);
    for (const entry of entries) pushUnique(entry);
  }
  return out;
};

export const collectSameListTargets = (
  tx: Transaction,
  blocks: ReadonlyArray<readonly [Descendant, Path]>,
  root?: string
): Array<readonly [ElementNode, Path]> => {
  const targetIds = new Map<string, Set<string>>();
  const anonymousSeeds: Array<readonly [Path, string]> = [];
  const byPathKey = new Map<string, readonly [ElementNode, Path]>();
  for (const [node, path] of blocks) {
    if (!isElementNode(node)) continue;
    byPathKey.set(path.join(','), [node, path]);
    const kind = normalizeElementListKind(node);
    if (kind && typeof node.listId === 'string' && node.listId.length > 0) {
      let set = targetIds.get(node.listId);
      if (!set) {
        set = new Set();
        targetIds.set(node.listId, set);
      }
      set.add(kind);
    } else if (kind) {
      anonymousSeeds.push([path, kind]);
    }
  }
  if (targetIds.size > 0) {
    const walk = (nodes: readonly Descendant[], prefix: Path): void => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (!isElementNode(n)) continue;
        const p = [...prefix, i];
        const kind = normalizeElementListKind(n);
        if (
          kind &&
          typeof n.listId === 'string' &&
          targetIds.get(n.listId)?.has(kind)
        ) {
          byPathKey.set(p.join(','), [n, p]);
        }
        if (n.children.length > 0) walk(n.children, p);
      }
    };
    walk(tx.children(root), []);
  }
  for (const [seedPath, seedKind] of anonymousSeeds) {
    const parentPath = seedPath.slice(0, -1);
    const seedIdx = seedPath.at(-1) ?? 0;
    const parent =
      parentPath.length === 0
        ? { children: tx.children(root) }
        : getNodeAtDoc(tx.getValue(), parentPath, root);
    const siblings =
      parent && 'children' in parent && Array.isArray(parent.children)
        ? (parent.children as readonly Descendant[])
        : [];
    const matchesAnon = (cand: Descendant | undefined): cand is ElementNode =>
      Boolean(
        cand &&
        isElementNode(cand) &&
        normalizeElementListKind(cand) === seedKind &&
        !(typeof cand.listId === 'string' && cand.listId.length > 0)
      );
    for (let i = seedIdx - 1; i >= 0; i -= 1) {
      countWork('list.siblingWalk');
      const sib = siblings[i];
      if (!matchesAnon(sib)) break;
      const p = [...parentPath, i];
      byPathKey.set(p.join(','), [sib, p]);
    }
    for (let i = seedIdx + 1; i < siblings.length; i += 1) {
      countWork('list.siblingWalk');
      const sib = siblings[i];
      if (!matchesAnon(sib)) break;
      const p = [...parentPath, i];
      byPathKey.set(p.join(','), [sib, p]);
    }
  }
  return [...byPathKey.values()];
};
