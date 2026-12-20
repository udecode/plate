import { pathCompare, pathIsAncestor, pathStartsWith } from './clone';
import { asObject, nonEmptyString } from './plugin-utils';
import type { CompiledSchema } from './schema';
import { gridPaths, validPaths } from './selected-cells';
import { isRangeLike, orderRangePoints } from './tx-delete';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
} from './types';

export function collectNodeText(node: Descendant): string {
  return isElementNode(node)
    ? node.children.map(collectNodeText).join('')
    : node.text;
}

export function rangeText(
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

export function queryBounds(at: unknown): readonly [Path, Path] | null {
  if (isRangeLike(at)) {
    const a = at.anchor.path;
    const b = at.focus.path;
    return pathCompare(a, b) <= 0 ? [a, b] : [b, a];
  }
  if (at && typeof at === 'object' && 'path' in at && Array.isArray(at.path)) {
    return [at.path, at.path];
  }
  return null;
}

export function intersectsRange(
  path: Path,
  bounds: readonly [Path, Path] | null
): boolean {
  if (!bounds) return true;
  const [start, end] = bounds;
  return (
    pathStartsWith(start, path) ||
    (pathCompare(start, path) <= 0 && pathCompare(path, end) <= 0)
  );
}

export function extractFilterNodeTypes(
  typeSpec: unknown
): ReadonlySet<string> | null {
  if (typeSpec === undefined || typeSpec === null) return null;
  const items = Array.isArray(typeSpec) ? typeSpec : [typeSpec];
  const out = new Set<string>();
  for (const item of items) {
    if (typeof item === 'string') {
      out.add(item);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const handle = asObject(rec.handle) ?? asObject(rec.base);
      const spec = asObject(handle?.spec) ?? asObject(rec.spec);
      const schema =
        asObject(rec.schema) ??
        asObject(handle?.schema) ??
        asObject(spec?.schema);
      const node =
        asObject(rec.node) ?? asObject(handle?.node) ?? asObject(spec?.node);
      const resolved =
        nonEmptyString(schema?.type) ??
        nonEmptyString(node?.type) ??
        nonEmptyString(handle?.key) ??
        nonEmptyString(rec.key) ??
        nonEmptyString(handle?.name) ??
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
  start = path.length - 1
) {
  for (let len = start; len >= 1; len--) {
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
  mode?: 'highest' | 'lowest' | 'all';
  root?: string;
  schema: CompiledSchema;
  types?: ReadonlySet<string> | null;
}) {
  const selection = at && typeof at === 'object' && 'kind' in at ? at : null;
  const scopedCellPaths =
    selection?.kind === 'grid' ? gridPaths(selection) : null;
  const nodePaths =
    selection?.kind === 'node' ? validPaths(selection.paths) : null;
  const scopePath: Path | null = Array.isArray(at) && at.length ? at : null;
  const scopeNode = scopePath && getNode(scopePath, root);
  const scopeIsBlock =
    isElementNode(scopeNode) && !schema.isInline(scopeNode.type);
  const bounds =
    !scopedCellPaths && !nodePaths?.length && !scopePath
      ? queryBounds(at)
      : null;
  const out: Array<readonly [ElementNode, Path]> = [];
  const walk = (nodes: readonly Descendant[], prefix: Path): boolean => {
    const initialCount = out.length;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...prefix, i];
      if (!isElementNode(n) || schema.isInline(n.type)) continue;
      if (scopePath && pathIsAncestor(p, scopePath) && scopeIsBlock) {
        walk(n.children, p);
        continue;
      }
      if (
        scopePath &&
        !pathStartsWith(p, scopePath) &&
        !pathIsAncestor(p, scopePath)
      ) {
        continue;
      }
      if (
        nodePaths?.length &&
        !nodePaths.some((np) => pathStartsWith(p, np) || pathIsAncestor(p, np))
      ) {
        continue;
      }
      if (!intersectsRange(p, bounds)) continue;
      const selfMatches =
        (!types || types.has(n.type)) && (!match || match(n, p));
      if (selfMatches && mode !== 'lowest') out.push([n, p]);
      if (selfMatches && mode === 'highest') continue;
      if (!walk(n.children, p) && selfMatches && mode === 'lowest') {
        out.push([n, p]);
      }
    }
    return out.length > initialCount;
  };
  if (scopedCellPaths !== null) {
    for (const cellPath of scopedCellPaths) {
      const cellNode = getNode(cellPath, root);
      if (isElementNode(cellNode)) {
        walk(cellNode.children, cellPath);
      }
    }
    return out;
  }
  walk(getRootChildren(root), []);
  return out;
}
