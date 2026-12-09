import type { ChildRun } from '../core/change/root-change';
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
  const seen = new Set<Node>();
  const collect = (node: Node, path: Path) => {
    if (seen.has(node)) return;
    seen.add(node);
    if (getNodeKeyForNode(node, owner) === null) {
      found.push({ path, source: node as Descendant });
    }
    if (ElementApi.isElement(node)) {
      node.children.forEach((child, childIndex) =>
        collect(child, [...path, childIndex])
      );
    }
  };

  children.forEach((child, offset) => collect(child, [...at, index + offset]));

  return found;
};

const sameElementPropsExcludingChildren = (
  left: Node,
  right: Node
): boolean => {
  if (!ElementApi.isElement(left) || !ElementApi.isElement(right)) return false;
  if (left.type !== right.type) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (key === 'children') continue;
    if (
      !Object.hasOwn(right, key) ||
      !Object.is(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key]
      )
    ) {
      return false;
    }
  }

  return true;
};

type ExtractedChildRun = Readonly<{
  children: readonly Descendant[];
  index: number;
  path: Path;
  removeCount: number;
  removed: readonly Descendant[];
}>;

const extractSingleSpliceChildRuns = (
  replacedChildren: readonly Descendant[],
  replacements: readonly Descendant[],
  at: Path,
  index: number
): ExtractedChildRun[] | null => {
  if (
    replacedChildren.length !== replacements.length ||
    replacements.length < 2
  ) {
    return null;
  }

  const runs: ExtractedChildRun[] = [];

  for (let i = 0; i < replacements.length; i += 1) {
    const before = replacedChildren[i];
    const after = replacements[i];

    if (before === after) continue;
    if (!sameElementPropsExcludingChildren(before, after)) return null;

    const beforeChildren = (before as { children: readonly Descendant[] })
      .children;
    const afterChildren = (after as { children: readonly Descendant[] })
      .children;
    const minLen = Math.min(beforeChildren.length, afterChildren.length);
    let prefix = 0;

    while (
      prefix < minLen &&
      beforeChildren[prefix] === afterChildren[prefix]
    ) {
      prefix += 1;
    }

    let suffix = 0;
    const maxSuffix = minLen - prefix;

    while (
      suffix < maxSuffix &&
      beforeChildren[beforeChildren.length - 1 - suffix] ===
        afterChildren[afterChildren.length - 1 - suffix]
    ) {
      suffix += 1;
    }

    const removeCount = beforeChildren.length - prefix - suffix;
    const insertedCount = afterChildren.length - prefix - suffix;

    if (removeCount === 0 && insertedCount === 0) continue;

    runs.push({
      children: afterChildren.slice(prefix, prefix + insertedCount),
      index: prefix,
      path: [...at, index + i],
      removeCount,
      removed: beforeChildren.slice(prefix, prefix + removeCount),
    });
  }

  return runs.length > 0 ? runs : null;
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
  const extractedRuns = extractSingleSpliceChildRuns(
    replacedChildren,
    replacements,
    at,
    index
  );

  if (extractedRuns) {
    const keptSlices = keepElementIds(
      owner,
      extractedRuns.map(
        (run) =>
          [run.removed, run.children] as [
            readonly Descendant[],
            readonly Descendant[],
          ]
      )
    );
    const finalRuns: ChildRun[] = [];
    const storedCopies: Array<{ path: Path; source: Descendant }> = [];
    const nodeKeyTransfers: Array<{ path: Path; source: Descendant }> = [];

    for (let i = 0; i < extractedRuns.length; i += 1) {
      const run = extractedRuns[i];
      const nextSlice = mintMissingElementIds(editor, owner, keptSlices[i]);

      finalRuns.push({
        children: nextSlice,
        index: run.index,
        path: run.path,
        removeCount: run.removeCount,
      });
      if (nextSlice.length > 0) {
        storedCopies.push(
          ...findNewNodes(owner, run.children, run.path, run.index)
        );
      }
      if (preserveKeys && run.removeCount > 0 && nextSlice.length > 0) {
        const pairCount = Math.min(run.removeCount, nextSlice.length);

        for (let j = 0; j < pairCount; j += 1) {
          const source = run.removed[j];
          const child = nextSlice[j];

          if (
            NodeApi.isElement(source) &&
            Object.hasOwn(source, 'id') &&
            NodeApi.isElement(child) &&
            child.id !== source.id
          ) {
            continue;
          }
          nodeKeyTransfers.push({
            path: [...run.path, run.index + j],
            source,
          });
        }
      }
    }

    const updateRoot = getEditorUpdateRoot(editor);
    const apply = () =>
      applyBuiltDocumentChange(
        editor,
        (builder, root) => builder.replaceChildRuns(root, finalRuns),
        {
          nodeKeyTransfers:
            nodeKeyTransfers.length > 0 ? nodeKeyTransfers : undefined,
          storedCopies: storedCopies.length > 0 ? storedCopies : undefined,
          ...(newSelection === undefined
            ? {}
            : { selection: { root: updateRoot, value: newSelection } }),
        }
      );

    if (newSelection === undefined) withoutPlacement(editor, apply);
    else apply();

    return;
  }

  const [keptChildren] = keepElementIds(owner, [
    [replacedChildren, replacements],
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
  const pointIsReplaced = (point: Point) =>
    point.path.length > at.length &&
    at.every((part, depth) => point.path[depth] === part) &&
    point.path[at.length] >= index &&
    point.path[at.length] < index + replacedChildren.length;
  const mapPointByReference = (point: Point) => {
    const target = NodeApi.get(editor, point.path);
    const relativePath = findNodeReferencePath(replacements, target);

    return relativePath
      ? {
          ...point,
          path: [...at, index + relativePath[0], ...relativePath.slice(1)],
        }
      : null;
  };
  const pathIsReplaced = (path: readonly number[]) =>
    path.length > at.length &&
    at.every((part, depth) => path[depth] === part) &&
    path[at.length] >= index &&
    path[at.length] < index + replacedChildren.length;
  const retainedSelection = (() => {
    if (!selection) return undefined;

    switch (selection.kind) {
      case 'node': {
        if (!selection.paths.every(pathIsReplaced)) return undefined;
        {
          const mapped = selection.paths.map((path) => {
            const target = NodeApi.get(editor, path);
            const relativePath = findNodeReferencePath(replacements, target);

            return {
              path: relativePath
                ? [...at, index + relativePath[0], ...relativePath.slice(1)]
                : null,
              source: path,
            };
          });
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
        const mapCell = (cellPath: Path) => {
          const target = NodeApi.get(editor, cellPath);
          const relativePath = findNodeReferencePath(replacements, target);

          return relativePath
            ? [...at, index + relativePath[0], ...relativePath.slice(1)]
            : null;
        };
        const anchorCellPath = mapCell(selection.anchorCellPath);
        const focusCellPath = mapCell(selection.focusCellPath);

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
  const storedCopies = findNewNodes(owner, replacements, at, index);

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
        storedCopies,
        ...(selectionAfter === undefined
          ? {}
          : { selection: { root: updateRoot, value: selectionAfter } }),
      }
    );

  if (newSelection === undefined) withoutPlacement(editor, apply);
  else apply();
};
