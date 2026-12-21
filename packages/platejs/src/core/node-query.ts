import { pathCompare, pathIsAncestor, pathStartsWith } from './clone';
import { asObject, nonEmptyString } from './plugin-utils';
import type { CompiledSchema } from './schema';
import { gridPaths, validPaths } from './selected-cells';
import { explicitRootOf, trySelectionRoot } from './selection-root';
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
