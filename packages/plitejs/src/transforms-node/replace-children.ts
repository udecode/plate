import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { keepElementIds } from '../core/element-id';
import {
  applyBuiltDocumentChange,
  getChildren,
  getCurrentSelectionRoot,
  getEditorUpdateRoot,
  getLiveSelection,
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
import { getNodeKeyForNode } from '../utils/node-keys';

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
  const [children] = keepElementIds(owner, [[replacedChildren, replacements]]);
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
    const relativePath = findNodeReferencePath(children, target);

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
            const relativePath = findNodeReferencePath(children, target);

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
          const relativePath = findNodeReferencePath(children, target);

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

      default: {
        const _exhaustive: never = selection;

        return _exhaustive;
      }
    }
  })();
  const selectionAfter =
    newSelection === undefined ? retainedSelection : newSelection;
  const storedCopies = findNewNodes(owner, children, at, index);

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
