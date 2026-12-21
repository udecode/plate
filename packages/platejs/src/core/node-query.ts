import {
  cloneValue,
  pathCompare,
  pathIsAncestor,
  pathStartsWith,
} from './clone';
import { asObject, nonEmptyString } from './plugin-utils';
import type { CompiledSchema } from './schema';
import { gridPaths, validPaths } from './selected-cells';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import {
  commonPathLength,
  findInListDir,
  isPointLike,
  isRangeLike,
  orderRangePoints,
} from './tx-delete';
import { optRoot } from './tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type TextNode,
} from './types';

export const collectNodeText = (node: Descendant): string =>
  isElementNode(node) ? node.children.map(collectNodeText).join('') : node.text;

function rangeText(
  range: { readonly anchor: Point; readonly focus: Point },
  root: string | undefined,
  getNode: (path: Path, root?: string) => Descendant | null,
  entries: (opts: { root?: string }) => Iterable<readonly [Descendant, Path]>
): string {
  const [start, end] = orderRangePoints(range.anchor, range.focus);
  if (pathCompare(start.path, end.path) === 0) {
    const leaf = getNode(start.path, root);
    return isTextNode(leaf) ? leaf.text.slice(start.offset, end.offset) : '';
  }
  let out = '';
  for (const [node, path] of entries({ root })) {
    if (!isTextNode(node)) continue;
    const from = pathCompare(path, start.path);
    const to = pathCompare(path, end.path);
    if (from >= 0 && to <= 0) {
      out += node.text.slice(
        from === 0 ? start.offset : 0,
        to === 0 ? end.offset : node.text.length
      );
    }
  }
  return out;
}

export function readTextString(
  getNode: (path: Path, root?: string) => Descendant | null,
  getChildren: (root?: string) => readonly Descendant[],
  entries: (opts: { root?: string }) => Iterable<readonly [Descendant, Path]>,
  at: unknown,
  root: string | undefined,
  filterVoidRoot?: (node: ElementNode) => boolean
): string {
  if (Array.isArray(at)) {
    if (!at.length) {
      const kids = getChildren(root);
      return filterVoidRoot
        ? kids
            .filter((n) => !isElementNode(n) || !filterVoidRoot(n))
            .map(collectNodeText)
            .join('')
        : kids.map(collectNodeText).join('\n');
    }
    const n = getNode(at, root);
    return n ? collectNodeText(n) : '';
  }
  return isRangeLike(at)
    ? rangeText(
        at,
        root ?? explicitRootOf(at) ?? trySelectionRoot(at),
        getNode,
        entries
      )
    : getChildren(root).map(collectNodeText).join('\n');
}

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

const intersectsRange = (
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

export function withTextSelectionAt<
  T extends { readonly at?: unknown; readonly root?: string } | undefined,
>(
  opts: T,
  sel: Selection | null,
  normRoot: (r: unknown) => string | undefined,
  checkRoot = false
): T {
  return opts?.at === undefined &&
    sel?.kind === 'text' &&
    (!checkRoot ||
      opts?.root === undefined ||
      normRoot(opts.root) === normRoot(sel.root))
    ? { ...opts, at: sel }
    : opts;
}

export function resolveAboveStart(
  rawAt: unknown,
  hitPath?: Path
): { readonly path: Path; readonly start: number } | null {
  const paths: readonly Path[] = Array.isArray(rawAt)
    ? [rawAt]
    : hitPath
      ? [hitPath]
      : isRangeLike(rawAt) &&
          Array.isArray(rawAt.anchor.path) &&
          Array.isArray(rawAt.focus.path)
        ? [rawAt.anchor.path, rawAt.focus.path]
        : rawAt &&
            typeof rawAt === 'object' &&
            (rawAt as { kind?: unknown }).kind === 'node' &&
            Array.isArray((rawAt as { paths?: unknown }).paths)
          ? (rawAt as { paths: readonly Path[] }).paths
          : isPointLike(rawAt)
            ? [rawAt.path]
            : rawAt &&
                typeof rawAt === 'object' &&
                Array.isArray((rawAt as { path?: unknown }).path)
              ? [(rawAt as { path: Path }).path]
              : [];
  const first = paths[0];
  if (!first) return null;
  let len = first.length;
  let allEq = true;
  for (let i = 1; i < paths.length; i += 1) {
    const shared = commonPathLength(first, paths[i]);
    if (shared !== first.length || shared !== paths[i].length) allEq = false;
    len = Math.min(len, shared);
  }
  return { path: first, start: allEq ? len - 1 : len };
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

export function collectBlocks({
  at,
  getNode,
  getRootChildren,
  match,
  mode = 'all',
  root,
  schema,
  types,
}: {
  at: Selection | Path | Point | undefined | null;
  getNode: (path: Path, root?: string) => Descendant | null;
  getRootChildren: (root?: string) => readonly Descendant[];
  match?: (node: ElementNode, path: Path) => boolean;
  mode?: 'all' | 'highest' | 'lowest';
  root?: string;
  schema: CompiledSchema;
  types?: ReadonlySet<string> | null;
}) {
  const sel = at && typeof at === 'object' && 'kind' in at ? at : null;
  const cells = sel?.kind === 'grid' ? gridPaths(sel) : null;
  const nodePaths = sel?.kind === 'node' ? validPaths(sel.paths) : null;
  const scope: Path | null = Array.isArray(at) && at.length ? at : null;
  const scopeNode = scope && getNode(scope, root);
  const scopeBlock =
    isElementNode(scopeNode) && !schema.isInline(scopeNode.type);
  const bounds =
    !cells && !nodePaths?.length && !scope ? queryBounds(at) : null;
  const out: Array<readonly [ElementNode, Path]> = [];
  const walk = (nodes: readonly Descendant[], prefix: Path): boolean => {
    const start = out.length;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...prefix, i];
      if (!isElementNode(n) || schema.isInline(n.type)) continue;
      if (scope) {
        if (pathIsAncestor(p, scope) && scopeBlock) {
          walk(n.children, p);
          continue;
        }
        if (!pathStartsWith(p, scope) && !pathIsAncestor(p, scope)) continue;
      }
      if (
        (nodePaths?.length &&
          !nodePaths.some(
            (np) => pathStartsWith(p, np) || pathIsAncestor(p, np)
          )) ||
        !intersectsRange(p, bounds)
      ) {
        continue;
      }
      const ok = (!types || types.has(n.type)) && (!match || match(n, p));
      if (ok && mode !== 'lowest') out.push([n, p]);
      if (ok && mode === 'highest') continue;
      if (!walk(n.children, p) && ok && mode === 'lowest') out.push([n, p]);
    }
    return out.length > start;
  };
  if (cells !== null) {
    for (const cellPath of cells) {
      const cell = getNode(cellPath, root);
      if (isElementNode(cell)) walk(cell.children, cellPath);
    }
  } else walk(getRootChildren(root), []);
  return out;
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
  pointRoot = root
): Point | null {
  const walkList = (list: readonly Descendant[], pre: Path): Point | null =>
    findInListDir(list, isLast, (node, i) => walkNode(node, [...pre, i]));
  const walkNode = (node: Descendant, path: Path): Point | null =>
    isTextNode(node)
      ? {
          offset: isLast ? node.text.length : 0,
          path,
          ...optRoot(pointRoot),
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
