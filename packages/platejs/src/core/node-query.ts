import { cloneValue, pathCompare, pathStartsWith } from './clone';
import { asObject, nonEmptyString } from './plugin-utils';
import type { CompiledSchema } from './schema';
import { findInListDir, isRangeLike } from './tx-delete';
import { optRoot } from './tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type TextNode,
} from './types';

export const collectNodeText = (node: Descendant | null | undefined): string =>
  !node
    ? ''
    : isElementNode(node)
      ? node.children.map(collectNodeText).join('')
      : node.text;

export function queryBounds(at: unknown): readonly [Path, Path] | null {
  if (isRangeLike(at)) {
    const a = at.anchor.path;
    const b = at.focus.path;
    return pathCompare(a, b) <= 0 ? [a, b] : [b, a];
  }
  return at && typeof at === 'object' && 'path' in at && Array.isArray(at.path)
    ? [at.path, at.path]
    : null;
}

export const intersectsRange = (
  path: Path,
  bounds: readonly [Path, Path] | null
): boolean =>
  !bounds ||
  pathStartsWith(bounds[0], path) ||
  (pathCompare(bounds[0], path) <= 0 && pathCompare(path, bounds[1]) <= 0);

export function extractFilterNodeTypes(
  typeSpec: unknown
): ReadonlySet<string> | null {
  if (typeSpec == null) return null;
  const out = new Set<string>();
  for (const item of Array.isArray(typeSpec) ? typeSpec : [typeSpec]) {
    if (typeof item === 'string') out.add(item);
    else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const h = asObject(rec.handle) ?? asObject(rec.base);
      const s = asObject(h?.spec) ?? asObject(rec.spec);
      const resolved =
        nonEmptyString(
          (asObject(rec.schema) ?? asObject(h?.schema) ?? asObject(s?.schema))
            ?.type
        ) ??
        nonEmptyString(
          (asObject(rec.node) ?? asObject(h?.node) ?? asObject(s?.node))?.type
        ) ??
        nonEmptyString(h?.key) ??
        nonEmptyString(rec.key) ??
        nonEmptyString(h?.name) ??
        nonEmptyString(rec.name);
      if (resolved) out.add(resolved);
    }
  }
  return out;
}

export function findAncestor(
  getNode: (path: Path, root?: string) => Descendant | null,
  path: Path,
  root: string | undefined,
  types: ReadonlySet<string> | null,
  match?: (node: ElementNode, path: Path) => boolean,
  start = path.length - 1,
  min = 1
) {
  for (let len = start; len >= min; len--) {
    const at = path.slice(0, len);
    const node = getNode(at, root);
    if (
      isElementNode(node) &&
      (!types || types.has(node.type)) &&
      (!match || match(node, at))
    ) {
      return [node, at] as const;
    }
  }
  return undefined;
}

export const enclosingBlockPath = (
  getNode: (path: Path, root?: string) => Descendant | null,
  schema: CompiledSchema,
  leafPath: Path,
  root?: string
): Path =>
  findAncestor(
    getNode,
    leafPath,
    root,
    null,
    (n) => !schema.isInline(n.type),
    leafPath.length - 1,
    2
  )?.[1] ?? leafPath.slice(0, 1);

export const isEmptyNode = (
  node: Descendant | null | undefined,
  isVoid: (node: ElementNode) => boolean
): boolean =>
  isTextNode(node)
    ? !node.text
    : isElementNode(node) &&
      !isVoid(node) &&
      node.children.every((c) => isEmptyNode(c, isVoid));

export function findEdgeTextPointIn(
  getNode: (path: Path, root?: string) => Descendant | null,
  getRootChildren: (root?: string) => readonly Descendant[],
  targetPath: Path,
  isLast: boolean,
  root?: string,
  skipVoid?: (node: ElementNode) => boolean,
  pointRoot: string | null | undefined = root
): Point | null {
  const walkList = (list: readonly Descendant[], pre: Path): Point | null =>
    findInListDir(list, isLast, (node, i) => walkNode(node, [...pre, i]));
  const walkNode = (node: Descendant, path: Path): Point | null =>
    isTextNode(node)
      ? {
          offset: isLast ? node.text.length : 0,
          path,
          ...optRoot(pointRoot ?? undefined),
        }
      : skipVoid?.(node)
        ? null
        : walkList(node.children, path);
  if (!targetPath.length) return walkList(getRootChildren(root), []);
  const target = getNode(targetPath, root);
  return target ? walkNode(target, targetPath) : null;
}

export function* walkNodeEntries(
  getNodeAtPath: (path: Path) => Descendant | null,
  blockCount: number,
  getBlockAt: (index: number) => Descendant | undefined,
  opts?: {
    readonly bounds?: readonly [Path, Path] | null;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly onVisit?: (checkRange: boolean) => void;
    readonly scopePath?: Path | null;
    readonly types?: ReadonlySet<string> | null;
  }
): IterableIterator<readonly [Descendant, Path]> {
  const {
    bounds = null,
    match,
    onVisit,
    scopePath = null,
    types = null,
  } = opts ?? {};
  function* visit(
    item: Descendant,
    p: Path,
    checkRange: boolean
  ): IterableIterator<readonly [Descendant, Path]> {
    onVisit?.(checkRange);
    if (
      checkRange &&
      bounds &&
      !intersectsRange(p, bounds) &&
      !pathStartsWith(p, bounds[1])
    ) {
      return;
    }
    if (
      (!types || (isElementNode(item) && types.has(item.type))) &&
      (!match || match(item, p))
    ) {
      yield [item, p] as const;
    }
    if (
      isElementNode(item) &&
      !(
        checkRange &&
        bounds &&
        p.length >= bounds[1].length &&
        pathCompare(p, bounds[1]) >= 0
      )
    ) {
      for (let i = 0; i < item.children.length; i += 1) {
        yield* visit(item.children[i], [...p, i], checkRange);
      }
    }
  }
  if (scopePath?.length) {
    const target = getNodeAtPath(scopePath);
    if (target) yield* visit(target, [...scopePath], false);
    return;
  }
  const from = bounds?.[0].length ? Math.max(0, bounds[0][0]) : 0;
  const to = bounds?.[1].length
    ? Math.min(blockCount - 1, bounds[1][0])
    : blockCount - 1;
  for (let i = from; i <= to; i += 1) {
    const blk = getBlockAt(i);
    if (blk) yield* visit(blk, [i], Boolean(bounds));
  }
}

export function stepTextPoint(
  origin: Point,
  distance: number,
  reverse: boolean,
  opts: {
    readonly advanceAcrossLeaves: boolean;
    readonly clampAtBoundary?: boolean;
    readonly enclosingBlock: (path: Path) => Path;
    readonly findNextLeaf: (
      path: Path
    ) => readonly [TextNode, Path, boolean] | null;
    readonly getNode: (path: Path) => Descendant | null;
    readonly stepOffset: (text: string, offset: number) => number;
  }
): Point | null {
  let cur: Point = { offset: origin.offset, path: origin.path };
  for (let s = 0; s < distance; s += 1) {
    const leaf = opts.getNode(cur.path);
    if (!isTextNode(leaf)) return opts.clampAtBoundary ? cur : null;
    if (reverse ? cur.offset > 0 : cur.offset < leaf.text.length) {
      cur = { offset: opts.stepOffset(leaf.text, cur.offset), path: cur.path };
      continue;
    }
    const adj = opts.findNextLeaf(cur.path);
    if (!adj) return opts.clampAtBoundary ? cur : null;
    const [adjLeaf, adjPath, crossed] = adj;
    const edge = reverse ? adjLeaf.text.length : 0;
    const sameBlock =
      opts.advanceAcrossLeaves &&
      !crossed &&
      adjLeaf.text.length > 0 &&
      pathCompare(
        opts.enclosingBlock(cur.path),
        opts.enclosingBlock(adjPath)
      ) === 0;
    cur = {
      offset: sameBlock ? opts.stepOffset(adjLeaf.text, edge) : edge,
      path: adjPath,
    };
  }
  return cur;
}

export function fitNodesToParent(
  schema: CompiledSchema,
  nodes: readonly Descendant[],
  parentType: string,
  opts?: {
    readonly coalesceInline?: (list: readonly Descendant[]) => Descendant[];
    readonly createWrapper?: (
      target: string,
      children: Descendant[]
    ) => readonly Descendant[];
    readonly isInline?: (node: ElementNode) => boolean;
    readonly recurseAllowed?: boolean;
  }
): Descendant[] {
  const recurse = opts?.recurseAllowed !== false;
  const checkInline =
    opts?.isInline ?? ((n: ElementNode) => schema.isInline(n.type));
  const fit = (list: readonly Descendant[], target: string): Descendant[] => {
    const out: Descendant[] = [];
    const pending: Descendant[] = [];
    const flush = () => {
      if (!pending.length) return;
      const items = opts?.coalesceInline
        ? opts.coalesceInline(pending.splice(0))
        : pending.splice(0);
      if (opts?.createWrapper) {
        out.push(...opts.createWrapper(target, items));
        return;
      }
      const w = schema.createDefaultChild(target);
      out.push(
        ...(isElementNode(w) ? [{ ...cloneValue(w), children: items }] : items)
      );
    };
    const allowsText =
      !opts?.createWrapper && schema.allowsElementType(target, 'text');
    const expectsBlock =
      Boolean(opts?.createWrapper) ||
      (!allowsText && schema.isBlockContent(target));
    for (const n of list) {
      const leaf = isTextNode(n);
      const allow = leaf
        ? allowsText
        : schema.allowsElementType(target, n.type);
      if (leaf || checkInline(n)) {
        const copy = leaf
          ? cloneValue(n)
          : recurse
            ? { ...cloneValue(n), children: fit(n.children, n.type) }
            : cloneValue(n);
        if (!opts?.createWrapper && allow) out.push(copy);
        else if (expectsBlock) pending.push(copy);
      } else {
        flush();
        if (allow) {
          out.push(
            recurse
              ? {
                  ...cloneValue(n),
                  children: schema.isVoid(n.type)
                    ? cloneValue(n.children)
                    : fit(n.children, n.type),
                }
              : cloneValue(n)
          );
        } else {
          out.push(...fit(n.children, target));
        }
      }
    }
    flush();
    return out;
  };
  return fit(nodes, parentType);
}

export function findFirstRangeLeaf(
  entries: Iterable<readonly [Descendant, Path]>,
  start: Point,
  end: Point,
  accept?: (node: TextNode, path: Path) => boolean
): TextNode | null {
  for (const [node, path] of entries) {
    if (!isTextNode(node)) continue;
    const cmpS = pathCompare(path, start.path);
    const cmpE = pathCompare(path, end.path);
    if (
      cmpS < 0 ||
      cmpE > 0 ||
      (cmpS === 0 && node.text.length && start.offset >= node.text.length) ||
      (cmpE === 0 && !end.offset) ||
      (accept && !accept(node, path))
    ) {
      continue;
    }
    return node;
  }
  return null;
}
