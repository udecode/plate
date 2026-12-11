import { type ChildRun, normalizeChildRuns } from '../core/change/child-runs';
import type { JsonNode } from '../core/change/tokens';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { keepElementIds } from '../core/element-id';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import {
  applyBuiltDocumentChange,
  getChildren,
  getCurrentSelectionRoot,
  getEditorUpdateRoot,
  getLiveSelection,
  getReadProjectionLane,
} from '../core/public-state';
import { withoutPlacement } from '../core/view-carets';
import {
  type Descendant,
  ElementApi,
  type ElementOrTextIn,
  type AnyEditor,
  type Editor,
  type Node,
  NodeApi,
  type Path,
  PathApi,
  type Point,
  type Range,
  SelectionApi,
  type Value,
} from '../interfaces';
import type { NodeReplaceChildrenOptions } from '../interfaces/transforms/node';
import { getNodeKeyForNode, setNodeKey } from '../utils/node-keys';

const mintMissingElementIds = (
  editor: AnyEditor,
  owner: AnyEditor,
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  const compiled = getCompiledEditorSchema(editor);
  const reservedIdKey =
    typeof compiled.reservedElementId?.key === 'string'
      ? compiled.reservedElementId.key
      : undefined;

  if (reservedIdKey === undefined) return nodes;

  const lane = getReadProjectionLane(owner);
  const fill = (node: Descendant): Descendant => {
    if (!NodeApi.isElement(node)) return node;

    const needsId = !Object.hasOwn(node, reservedIdKey);
    let nextChildren: Descendant[] | null = null;

    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i];
      const nextChild = fill(child);

      if (nextChild !== child) {
        if (!nextChildren) nextChildren = node.children.slice();
        nextChildren[i] = nextChild;
      }
    }

    if (!needsId && !nextChildren) return node;

    const nextNode: Descendant = {
      ...node,
      ...(needsId ? { [reservedIdKey]: compiled.elementIdMint.next() } : {}),
      ...(nextChildren ? { children: nextChildren } : {}),
    };
    const existingKey = getNodeKeyForNode(node, owner, lane);

    if (existingKey) {
      setNodeKey(nextNode, owner, existingKey, lane);
    }

    return nextNode;
  };

  let changed: Descendant[] | null = null;

  for (let i = 0; i < nodes.length; i += 1) {
    const next = fill(nodes[i]);

    if (next !== nodes[i]) {
      if (!changed) changed = nodes.slice();
      changed[i] = next;
    }
  }

  return changed ?? nodes;
};

const getParentChildren = <V extends Value>(
  editor: AnyEditor<V>,
  at: NodeReplaceChildrenOptions['at']
): readonly Node[] => {
  if (at.length === 0) {
    return getChildren(editor);
  }

  const parent = NodeApi.get(editor, at);

  if (!ElementApi.isElement(parent)) {
    throw new Error(
      `Cannot replace children at path [${at.join(
        ','
      )}] because it does not reference an ancestor node.`
    );
  }

  return parent.children;
};

const findNodeReferencePath = (
  nodes: readonly Node[],
  target: Node,
  parentPath: readonly number[] = []
): readonly number[] | null => {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    const path = [...parentPath, index];

    if (node === target) return path;
    if (ElementApi.isElement(node)) {
      const nested = findNodeReferencePath(node.children, target, path);

      if (nested) return nested;
    }
  }

  return null;
};

const findNewNodes = (
  owner: Editor,
  children: readonly Node[],
  at: Path,
  index: number
) => {
  const found: Array<{ path: Path; source: Descendant }> = [];
  let hasExistingKeys = false;
  const seen = new Set<Node>();
  const collect = (node: Node, path: Path) => {
    if (seen.has(node)) return;
    seen.add(node);
    if (getNodeKeyForNode(node, owner) === null) {
      found.push({ path, source: node as Descendant });
    } else {
      hasExistingKeys = true;
    }
    if (ElementApi.isElement(node)) {
      node.children.forEach((child, childIndex) =>
        collect(child, [...path, childIndex])
      );
    }
  };

  children.forEach((child, offset) => collect(child, [...at, index + offset]));

  return { found, hasExistingKeys };
};

const pathKeyOf = (path: readonly number[]) =>
  path.length === 0 ? '' : path.join(',');

const isDisjointSiblingParents = (
  runs: ReadonlyArray<Readonly<{ path: Path }>>
): boolean => {
  if (runs.length <= 1) return true;

  const firstPath = runs[0].path;
  const depth = firstPath.length;

  if (depth === 0) return false;

  const parentDepth = depth - 1;
  let prevIndex = firstPath[parentDepth];
  let seen: Set<number> | null = null;

  for (let i = 1; i < runs.length; i += 1) {
    const { path } = runs[i];

    if (path.length !== depth) return false;
    for (let d = 0; d < parentDepth; d += 1) {
      if (path[d] !== firstPath[d]) return false;
    }

    const childIndex = path[parentDepth];

    if (seen) {
      if (seen.has(childIndex)) return false;
      seen.add(childIndex);
    } else if (childIndex > prevIndex) {
      prevIndex = childIndex;
    } else if (childIndex === prevIndex) {
      return false;
    } else {
      seen = new Set<number>();
      for (let j = 0; j < i; j += 1) seen.add(runs[j].path[parentDepth]);
      if (seen.has(childIndex)) return false;
      seen.add(childIndex);
    }
  }

  return true;
};

type SpliceRunMeta = Readonly<{
  delta: number;
  index: number;
  order: number;
  parentKey: string;
  path: Path;
  removeCount: number;
}>;

const resolvePostEditSplicePlacement = (
  runsByParent: ReadonlyMap<string, readonly SpliceRunMeta[]>,
  target: SpliceRunMeta
): Readonly<{ index: number; path: Path }> => {
  let shiftedPath: number[] | null = null;

  for (let depth = 0; depth < target.path.length; depth += 1) {
    const ancestorRuns = runsByParent.get(
      depth === 0 ? '' : pathKeyOf(target.path.slice(0, depth))
    );

    if (!ancestorRuns) continue;

    const childIndex = target.path[depth];
    let shift = 0;

    for (const other of ancestorRuns) {
      if (other.index + other.removeCount <= childIndex) {
        shift += other.delta;
      }
    }

    if (shift !== 0) {
      shiftedPath ??= [...target.path];
      shiftedPath[depth] = childIndex + shift;
    }
  }

  const sameParentRuns = runsByParent.get(target.parentKey);
  let indexShift = 0;

  if (sameParentRuns && sameParentRuns.length > 1) {
    for (const other of sameParentRuns) {
      if (other.order === target.order) continue;
      if (
        other.index < target.index ||
        (other.index === target.index && other.order < target.order)
      ) {
        indexShift += other.delta;
      }
    }
  }

  return {
    index: target.index + indexShift,
    path: shiftedPath ?? target.path,
  };
};

const collectSubtreeNodes = (node: Node, into: Set<Node>) => {
  into.add(node);
  if (ElementApi.isElement(node)) {
    for (const child of node.children) collectSubtreeNodes(child, into);
  }
};

const cloneDetachedNode = (node: Descendant): Descendant => {
  if (!ElementApi.isElement(node)) {
    return { ...node };
  }

  return {
    ...node,
    children: node.children.map((child) => cloneDetachedNode(child)),
  };
};

const detachLiveOrDuplicateNodes = (
  owner: Editor,
  nodes: readonly Descendant[],
  removedNodes: ReadonlySet<Node>,
  seenInserted: Set<Node>,
  lane: ReturnType<typeof getReadProjectionLane>
): Readonly<{ hasExistingKeys: boolean; nodes: readonly Descendant[] }> => {
  let hasExistingKeys = false;
  const visit = (node: Descendant): Descendant => {
    const existingKey = getNodeKeyForNode(node, owner, lane);

    if (existingKey !== null) hasExistingKeys = true;
    if (
      seenInserted.has(node) ||
      (existingKey !== null && !removedNodes.has(node))
    ) {
      return cloneDetachedNode(node);
    }
    seenInserted.add(node);
    if (!ElementApi.isElement(node)) return node;

    let nextChildren: Descendant[] | null = null;

    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i];
      const nextChild = visit(child);

      if (nextChild !== child) {
        nextChildren ??= node.children.slice();
        nextChildren[i] = nextChild;
      }
    }

    return nextChildren ? { ...node, children: nextChildren } : node;
  };

  let changed: Descendant[] | null = null;

  for (let i = 0; i < nodes.length; i += 1) {
    const next = visit(nodes[i]);

    if (next !== nodes[i]) {
      changed ??= nodes.slice();
      changed[i] = next;
    }
  }

  return { hasExistingKeys, nodes: changed ?? nodes };
};

export const replaceChildSplices = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  splices: ReadonlyArray<
    Readonly<{
      at: Path;
      children: ReadonlyArray<ElementOrTextIn<NoInfer<V>>>;
      count?: number;
      index?: number;
    }>
  >,
  { newSelection }: Pick<NodeReplaceChildrenOptions, 'newSelection'> = {}
) => {
  const runs: Array<{
    children: readonly Descendant[];
    index: number;
    path: Path;
    removeCount: number;
    removed: readonly Descendant[];
  }> = [];
  const removedNodes = new Set<Node>();

  for (const s of splices) {
    const parent = getParentChildren(editor, s.at);
    const idx = s.index ?? 0;
    const rawRemove = s.count ?? parent.length - idx;
    const inBounds = idx >= 0 && idx <= parent.length;
    const removeCount = inBounds
      ? Math.max(0, Math.min(rawRemove, parent.length - idx))
      : Math.max(0, rawRemove);

    if (removeCount === 0 && s.children.length === 0) continue;
    const removed =
      removeCount > 0 && inBounds
        ? (parent.slice(idx, idx + removeCount) as Descendant[])
        : [];

    for (const node of removed) collectSubtreeNodes(node, removedNodes);
    runs.push({
      children: s.children,
      index: idx,
      path: s.at,
      removeCount,
      removed,
    });
  }

  const owner = getEditorRuntimeOwner(editor);
  const lane = getReadProjectionLane(owner);
  const seenInserted = new Set<Node>();
  let hasExistingKeys = false;
  const detachedRuns = runs.map((r) => {
    const detached = detachLiveOrDuplicateNodes(
      owner,
      r.children,
      removedNodes,
      seenInserted,
      lane
    );

    if (detached.hasExistingKeys) hasExistingKeys = true;

    return {
      ...r,
      detachedChildren: detached.nodes,
    };
  });
  const kept = keepElementIds(
    owner,
    detachedRuns.map(
      (r) =>
        [r.removed, r.detachedChildren] as [
          readonly Descendant[],
          readonly Descendant[],
        ]
    )
  );
  const candidateRuns = detachedRuns.map((r, i) => ({
    children: mintMissingElementIds(
      editor,
      owner,
      kept[i]
    ) as readonly JsonNode[],
    index: r.index,
    path: r.path,
    removeCount: r.removeCount,
    sources: r.children,
  }));
  const candidateDisjoint = isDisjointSiblingParents(candidateRuns);
  const normalizedRuns =
    candidateDisjoint &&
    candidateRuns.every((r) => r.removeCount !== r.children.length)
      ? candidateRuns
      : normalizeChildRuns(
          (path) => getParentChildren(editor, path) as readonly JsonNode[],
          candidateRuns,
          (left, right) => ({ sources: [...left.sources, ...right.sources] })
        );

  if (normalizedRuns.length === 0) {
    if (newSelection !== undefined) {
      applyBuiltDocumentChange(
        editor,
        (builder, root) => builder.replaceChildRuns(root, []),
        {
          selection: {
            root: getEditorUpdateRoot(editor),
            value: newSelection,
          },
        }
      );
    }
    return;
  }

  const finalRuns: ChildRun[] = normalizedRuns.map((r) => ({
    children: r.children,
    index: r.index,
    path: r.path,
    removeCount: r.removeCount,
  }));
  const storedCopies: Array<{ path: Path; source: Descendant }> = [];
  const disjointFinal =
    candidateDisjoint || isDisjointSiblingParents(normalizedRuns);

  if (disjointFinal) {
    for (let i = 0; i < normalizedRuns.length; i += 1) {
      if (finalRuns[i].children.length === 0) continue;
      const scanned = findNewNodes(
        owner,
        normalizedRuns[i].sources,
        normalizedRuns[i].path,
        normalizedRuns[i].index
      );

      if (scanned.hasExistingKeys) hasExistingKeys = true;
      storedCopies.push(...scanned.found);
    }
  } else {
    const runsByParent = new Map<string, SpliceRunMeta[]>();
    const runMeta: SpliceRunMeta[] = new Array(finalRuns.length);

    for (let order = 0; order < finalRuns.length; order += 1) {
      const r = finalRuns[order];
      const parentKey = pathKeyOf(r.path);
      const meta: SpliceRunMeta = {
        delta: r.children.length - r.removeCount,
        index: r.index,
        order,
        parentKey,
        path: r.path,
        removeCount: r.removeCount,
      };

      runMeta[order] = meta;
      const list = runsByParent.get(parentKey);

      if (list) list.push(meta);
      else runsByParent.set(parentKey, [meta]);
    }

    for (let i = 0; i < normalizedRuns.length; i += 1) {
      if (finalRuns[i].children.length === 0) continue;
      const placement = resolvePostEditSplicePlacement(
        runsByParent,
        runMeta[i]
      );
      const scanned = findNewNodes(
        owner,
        normalizedRuns[i].sources,
        placement.path,
        placement.index
      );

      if (scanned.hasExistingKeys) hasExistingKeys = true;
      storedCopies.push(...scanned.found);
    }
  }
  const apply = () =>
    applyBuiltDocumentChange(
      editor,
      (builder, root) => builder.replaceChildRuns(root, finalRuns),
      {
        hasKeyRebinds: hasExistingKeys || undefined,
        storedCopies: storedCopies.length > 0 ? storedCopies : undefined,
        ...(newSelection === undefined
          ? {}
          : {
              selection: {
                root: getEditorUpdateRoot(editor),
                value: newSelection,
              },
            }),
      }
    );

  if (newSelection === undefined) withoutPlacement(editor, apply);
  else apply();
};

export const replaceChildren = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  replacements: ReadonlyArray<ElementOrTextIn<NoInfer<V>>>,
  {
    at,
    count,
    index = 0,
    newSelection,
    preserveKeys = false,
  }: NodeReplaceChildrenOptions
) => {
  const parentChildren = getParentChildren(editor, at);
  const replacementCount = count ?? parentChildren.length - index;
  const replacedChildren = parentChildren.slice(
    index,
    index + replacementCount
  ) as Descendant[];
  const owner = getEditorRuntimeOwner(editor);
  const lane = getReadProjectionLane(owner);
  const removedNodes = new Set<Node>();

  for (const node of replacedChildren) collectSubtreeNodes(node, removedNodes);
  const detached = detachLiveOrDuplicateNodes(
    owner,
    replacements,
    removedNodes,
    new Set<Node>(),
    lane
  );

  const [keptChildren] = keepElementIds(owner, [
    [replacedChildren, detached.nodes],
  ]);
  const children = mintMissingElementIds(editor, owner, keptChildren);
  const updateRoot = getEditorUpdateRoot(editor);
  const liveSelection = getLiveSelection(editor);
  const selection =
    liveSelection &&
    (SelectionApi.root(liveSelection) ?? getCurrentSelectionRoot(editor)) ===
      updateRoot
      ? liveSelection
      : null;
  const pathIsReplaced = (path: readonly number[]) =>
    path.length > at.length &&
    at.every((part, depth) => path[depth] === part) &&
    path[at.length] >= index &&
    path[at.length] < index + replacedChildren.length;
  const mapPathByReference = (path: Path) => {
    const relativePath = findNodeReferencePath(
      replacements,
      NodeApi.get(editor, path)
    );

    return relativePath
      ? [...at, index + relativePath[0], ...relativePath.slice(1)]
      : null;
  };
  const pointIsReplaced = (point: Point) => pathIsReplaced(point.path);
  const mapPointByReference = (point: Point) => {
    const path = mapPathByReference(point.path);

    return path ? { ...point, path } : null;
  };
  const retainedSelection = (() => {
    if (!selection) return undefined;

    switch (selection.kind) {
      case 'node': {
        if (!selection.paths.every(pathIsReplaced)) return undefined;
        {
          const mapped = selection.paths.map((path) => ({
            path: mapPathByReference(path),
            source: path,
          }));
          const paths = mapped.flatMap(({ path }) => (path ? [path] : []));
          const first = paths[0];

          if (!first || paths.length !== selection.paths.length) return null;

          const endpoint = (source: Path) =>
            mapped.find(({ source: candidate }) =>
              PathApi.equals(candidate, source)
            )?.path ?? null;
          const anchorPath = endpoint(selection.anchorPath);
          const focusPath = endpoint(selection.focusPath);

          if (!anchorPath || !focusPath) return null;

          return SelectionApi.nodes([first, ...paths.slice(1)], {
            anchorPath,
            focusPath,
            mode: selection.mode,
            ...(selection.root === undefined ? {} : { root: selection.root }),
          });
        }
      }

      case 'grid': {
        if (
          !pathIsReplaced(selection.anchorCellPath) ||
          !pathIsReplaced(selection.focusCellPath)
        ) {
          return undefined;
        }
        const anchorCellPath = mapPathByReference(selection.anchorCellPath);
        const focusCellPath = mapPathByReference(selection.focusCellPath);

        if (
          !anchorCellPath ||
          !focusCellPath ||
          anchorCellPath.length < 3 ||
          focusCellPath.length !== anchorCellPath.length ||
          !PathApi.equals(
            anchorCellPath.slice(0, -2),
            focusCellPath.slice(0, -2)
          )
        ) {
          return null;
        }

        return SelectionApi.grid({
          anchorCellPath,
          focusCellPath,
          ...(selection.root === undefined ? {} : { root: selection.root }),
        });
      }

      case 'multi-range': {
        if (
          !selection.ranges.some(
            (range) =>
              pointIsReplaced(range.anchor) || pointIsReplaced(range.focus)
          )
        ) {
          return undefined;
        }
        const mappedRanges: Range[] = [];

        for (const range of selection.ranges) {
          const anchor = pointIsReplaced(range.anchor)
            ? mapPointByReference(range.anchor)
            : range.anchor;
          const focus = pointIsReplaced(range.focus)
            ? mapPointByReference(range.focus)
            : range.focus;

          if (!anchor || !focus) return null;
          mappedRanges.push({ anchor, focus });
        }

        if (mappedRanges.length === 0) return null;

        return SelectionApi.multiRange(mappedRanges as [Range, ...Range[]], {
          primaryIndex: Math.min(
            selection.primaryIndex,
            mappedRanges.length - 1
          ),
        });
      }

      case 'text': {
        if (
          !pointIsReplaced(selection.anchor) ||
          !pointIsReplaced(selection.focus)
        ) {
          return undefined;
        }
        {
          const anchor = mapPointByReference(selection.anchor);
          const focus = mapPointByReference(selection.focus);

          if (!anchor || !focus) return null;

          return { ...selection, anchor, focus };
        }
      }

      case 'record': {
        return undefined;
      }

      default: {
        const _exhaustive: never = selection;

        return _exhaustive;
      }
    }
  })();
  const selectionAfter =
    newSelection === undefined ? retainedSelection : newSelection;
  const { found: storedCopies, hasExistingKeys } = findNewNodes(
    owner,
    replacements,
    at,
    index
  );

  const apply = () =>
    applyBuiltDocumentChange(
      editor,
      (builder, root) =>
        builder.replaceChildren(root, at, index, replacedChildren.length, [
          ...children,
        ] as Descendant[]),
      {
        nodeKeyTransfers: preserveKeys
          ? children
              .slice(0, replacedChildren.length)
              .flatMap((child, childIndex) => {
                const source = replacedChildren[childIndex];

                if (
                  NodeApi.isElement(source) &&
                  Object.hasOwn(source, 'id') &&
                  NodeApi.isElement(child) &&
                  child.id !== source.id
                ) {
                  return [];
                }

                return [
                  {
                    path: [...at, index + childIndex],
                    source,
                  },
                ];
              })
          : undefined,
        hasKeyRebinds: hasExistingKeys || detached.hasExistingKeys || undefined,
        storedCopies,
        ...(selectionAfter === undefined
          ? {}
          : { selection: { root: updateRoot, value: selectionAfter } }),
      }
    );

  if (newSelection === undefined) withoutPlacement(editor, apply);
  else apply();
};
