import {
  type EditorUpdateTransaction,
  type Element,
  ElementApi,
  type Location,
  type NodeEntry,
  type NodeKey,
  type NodeSelection,
  type Path,
  PathApi,
  SelectionApi,
} from '../../facade';

export const resolveOuterContainers = (
  tx: EditorUpdateTransaction,
  type: string,
  at?: Location | NodeSelection
): ReadonlyArray<readonly [NodeKey, Path]> => {
  const selected = at === undefined ? tx.selection.nodes() : [];
  const target = at ?? tx.selection();
  let sources: ReturnType<typeof tx.nodes.toArray>;

  if (SelectionApi.isNode(at)) {
    sources = tx.nodes.toArray({ at });
  } else if (selected.length > 0) {
    sources = [...selected];
  } else if (PathApi.isPath(target)) {
    const entry = tx.nodes.get(target);
    sources = entry ? [entry] : [];
  } else {
    sources = target ? tx.nodes.blocks({ at: target, mode: 'lowest' }) : [];
  }

  const containerPaths = new Map<NodeKey, Path>();

  for (const [node, path] of sources) {
    if (!ElementApi.isElement(node)) continue;

    const entry = ElementApi.isElementType(node, type)
      ? tx.nodes.get(path, { type })
      : tx.nodes.above({ at: path, type });
    const key = entry ? tx.key(entry[1]) : undefined;

    if (entry && key) containerPaths.set(key, entry[1]);
  }

  let outer: Path | undefined;

  return [...containerPaths]
    .toSorted(
      ([, left], [, right]) =>
        PathApi.compare(left, right) || left.length - right.length
    )
    .filter(([, path]) => {
      if (outer && PathApi.isAncestor(outer, path)) return false;

      outer = path;

      return true;
    });
};

const resolveSelectedNodeBlocks = (
  tx: EditorUpdateTransaction,
  at?: Location | NodeSelection
): ReadonlyArray<NodeEntry<Element>> => {
  const raw = SelectionApi.isNode(at)
    ? tx.nodes.toArray({ at })
    : tx.selection.nodes();
  const blocks: Array<NodeEntry<Element>> = [];

  for (const [node, path] of raw) {
    if (ElementApi.isElement(node) && tx.schema.isBlock(node)) {
      blocks.push([node, path]);
    }
  }

  let outer: Path | undefined;

  return blocks
    .toSorted(
      ([, left], [, right]) =>
        PathApi.compare(left, right) || left.length - right.length
    )
    .filter(([, path]) => {
      if (outer && PathApi.isAncestor(outer, path)) return false;

      outer = path;

      return true;
    });
};

export const resolveContainerWrapBlocks = (
  tx: EditorUpdateTransaction,
  at?: Location | NodeSelection
): ReadonlyArray<NodeEntry<Element>> => {
  if (PathApi.isPath(at)) {
    const entry = tx.nodes.get(at);

    return entry &&
      ElementApi.isElement(entry[0]) &&
      tx.schema.isBlock(entry[0])
      ? [[entry[0], entry[1]] as const]
      : [];
  }

  if (
    SelectionApi.isNode(at) ||
    (at === undefined && tx.selection.nodes().length > 0)
  ) {
    return resolveSelectedNodeBlocks(tx, at);
  }

  const lowest = tx.nodes.blocks({ at, mode: 'lowest' });

  if (lowest.length === 0) return [];

  let common = PathApi.parent(lowest[0][1]);

  for (let i = 1; i < lowest.length; i++) {
    common = PathApi.common(common, PathApi.parent(lowest[i][1]));
  }

  const depth = common.length + 1;
  const byPath = new Map<string, NodeEntry<Element>>();

  for (const [, path] of lowest) {
    const liftedPath = path.slice(0, depth);
    const id = liftedPath.join(',');

    if (byPath.has(id)) continue;

    const entry = tx.nodes.get(liftedPath);

    if (
      !entry ||
      !ElementApi.isElement(entry[0]) ||
      !tx.schema.isBlock(entry[0])
    ) {
      return [];
    }

    byPath.set(id, [entry[0], entry[1]] as const);
  }

  return [...byPath.values()].toSorted(([, left], [, right]) =>
    PathApi.compare(left, right)
  );
};

export const resolveContainerToggleBlocks = (
  tx: EditorUpdateTransaction,
  at?: Location | NodeSelection
): ReadonlyArray<NodeEntry<Element>> => {
  if (PathApi.isPath(at)) {
    const entry = tx.nodes.get(at);

    return entry &&
      ElementApi.isElement(entry[0]) &&
      tx.schema.isBlock(entry[0])
      ? [[entry[0], entry[1]] as const]
      : [];
  }

  if (
    SelectionApi.isNode(at) ||
    (at === undefined && tx.selection.nodes().length > 0)
  ) {
    return resolveSelectedNodeBlocks(tx, at);
  }

  return tx.nodes.blocks({ at });
};
