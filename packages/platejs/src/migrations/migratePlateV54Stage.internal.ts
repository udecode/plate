import {
  type Descendant,
  type DocumentValue,
  MAIN_ROOT_KEY,
  type NodeSelection,
  type Path,
  type Point,
  type Range,
  type Selection,
  isElementNode,
  isNodeSelection,
  isRange,
  isTextNode,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  rangeIsBackward,
  selectionNodes,
  selectionRoot as plateSelectionRoot,
} from '../core';
import { deriveDocumentValue, type Value } from './migration-schema.internal';

export type PointEdge = 'caret' | 'end' | 'start';

export type ReplacementPoint = Readonly<{ offset: number; path: Path }>;

export type PlateV54StageResult = Readonly<{
  document: DocumentValue;
  mapRange?: (range: Range) => Range | null;
  mapSelection?: (selection: Selection) => Selection | null;
}>;

export const pathKey = (root: string, path: readonly number[]) =>
  `${root}:${path.join('.')}`;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export const formatMigrationValue = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? 'unknown');

export const withoutKeys = <T extends Readonly<Record<string, unknown>>>(
  properties: T,
  keys: readonly string[]
): T => {
  if (!keys.some((key) => Object.hasOwn(properties, key))) return properties;
  const next: Record<string, unknown> = { ...properties };

  for (const key of keys) delete next[key];

  return next as T;
};

export const forEachDocumentRoot = (
  document: DocumentValue,
  visit: (children: Value, root: string) => void
): void => {
  visit(document.children, MAIN_ROOT_KEY);
  for (const [root, children] of Object.entries(document.roots ?? {})) {
    visit(children, root);
  }
};

export const resolveTargetMapPath = (
  targets: ReadonlyMap<string, Path | null>,
  root: string,
  source: Path
): Path | null => {
  const key = pathKey(root, source);

  return targets.has(key) ? (targets.get(key) ?? null) : source;
};

export const edgeTextPoint = (
  children: readonly Descendant[],
  parentPath: Path,
  edge: 'first' | 'last'
): ReplacementPoint => {
  const path = [...parentPath];
  let current = children;

  while (current.length > 0) {
    const index = edge === 'first' ? 0 : current.length - 1;
    const node = current[index];

    path.push(index);
    if (isTextNode(node)) {
      return { offset: edge === 'first' ? 0 : node.text.length, path };
    }
    if (!isElementNode(node)) break;
    current = node.children;
  }

  return { offset: 0, path };
};

const findEdgeTextInNode = (
  node: Descendant | undefined,
  path: Path,
  edge: 'first' | 'last'
): ReplacementPoint | null => {
  if (!node) return null;
  if (isTextNode(node)) {
    return { offset: edge === 'first' ? 0 : node.text.length, path };
  }
  if (!isElementNode(node)) return null;

  const { children } = node;

  if (edge === 'first') {
    for (let index = 0; index < children.length; index += 1) {
      const found = findEdgeTextInNode(
        children[index],
        [...path, index],
        'first'
      );

      if (found) return found;
    }
  } else {
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const found = findEdgeTextInNode(
        children[index],
        [...path, index],
        'last'
      );

      if (found) return found;
    }
  }

  return null;
};

const childrenAtPath = (
  rootChildren: readonly Descendant[],
  parentPath: readonly number[]
): readonly Descendant[] => {
  let current = rootChildren;

  for (const index of parentPath) {
    const node = current[index];

    if (!node || !isElementNode(node)) return [];
    current = node.children;
  }

  return current;
};

export const adjacentTextPoint = (
  rootChildren: readonly Descendant[],
  parentPath: readonly number[],
  index: number,
  direction: 'backward' | 'forward'
): ReplacementPoint | null => {
  let currentParent = parentPath;
  let currentIndex = index;

  for (;;) {
    const siblings = childrenAtPath(rootChildren, currentParent);

    if (direction === 'backward') {
      for (let sibling = currentIndex - 1; sibling >= 0; sibling -= 1) {
        const found = findEdgeTextInNode(
          siblings[sibling],
          [...currentParent, sibling],
          'last'
        );

        if (found) return found;
      }
    } else {
      for (
        let sibling = currentIndex;
        sibling < siblings.length;
        sibling += 1
      ) {
        const found = findEdgeTextInNode(
          siblings[sibling],
          [...currentParent, sibling],
          'first'
        );

        if (found) return found;
      }
    }

    const parentIndex = currentParent.at(-1);

    if (parentIndex === undefined) return null;

    currentParent = currentParent.slice(0, -1);
    currentIndex = direction === 'backward' ? parentIndex : parentIndex + 1;
  }
};

export const mapDocumentRoots = (
  document: DocumentValue,
  migrateRoot: (children: Value, root: string) => Value
): DocumentValue => {
  const children = migrateRoot(document.children, MAIN_ROOT_KEY);
  let { roots } = document;

  if (roots) {
    let changed = false;
    const next = Object.fromEntries(
      Object.entries(roots).map(([root, rootChildren]) => {
        const migrated = migrateRoot(rootChildren, root);

        if (migrated !== rootChildren) changed = true;

        return [root, migrated];
      })
    );

    if (changed) roots = next;
  }

  return children === document.children && roots === document.roots
    ? document
    : deriveDocumentValue(document, { children, ...(roots ? { roots } : {}) });
};

const createRangeMapper =
  (mapPoint: (point: Point, edge: PointEdge) => Point | null) =>
  (range: Range): Range | null => {
    const backward = rangeIsBackward(range);
    const anchor = mapPoint(range.anchor, backward ? 'end' : 'start');
    const focus = mapPoint(range.focus, backward ? 'start' : 'end');

    return anchor && focus ? { anchor, focus } : null;
  };

const mapNodeSelectionPaths = (
  selection: NodeSelection,
  resolvePath: (root: string, path: Path) => Path | null
): Selection | null => {
  const selectionRoot = plateSelectionRoot(selection);
  const root = selectionRoot ?? MAIN_ROOT_KEY;
  const mappedEntries = selection.paths.map((source) => ({
    mapped: resolvePath(root, source),
    source,
  }));
  const paths = mappedEntries.flatMap(({ mapped }) =>
    mapped ? [[...mapped]] : []
  );
  const first = paths[0];

  if (!first) return null;

  const rootOptions =
    selectionRoot === undefined ? ({} as const) : { root: selectionRoot };
  const canonical = selectionNodes([first, ...paths.slice(1)], {
    mode: 'block',
    ...rootOptions,
  });
  const anchorSource = selection.anchorPath ?? selection.paths[0];
  const focusSource =
    selection.focusPath ?? selection.paths.at(-1) ?? anchorSource;
  const backward = pathCompare(anchorSource, focusSource) > 0;
  const firstPath = canonical.paths[0];
  const lastPath = canonical.paths.at(-1) ?? firstPath;
  const resolveEndpoint = (source: Path, fallback: Path) => {
    const mapped = mappedEntries.find(({ source: candidate }) =>
      pathEquals(candidate, source)
    )?.mapped;

    if (!mapped) return fallback;

    return (
      canonical.paths.find(
        (path) => pathEquals(path, mapped) || pathIsAncestor(path, mapped)
      ) ?? fallback
    );
  };

  const anchorPath = resolveEndpoint(
    anchorSource,
    backward ? lastPath : firstPath
  );
  const focusPath = resolveEndpoint(
    focusSource,
    backward ? firstPath : lastPath
  );

  const includeEndpoints =
    selection.anchorPath !== undefined || selection.focusPath !== undefined;

  return {
    ...(includeEndpoints ? { anchorPath, focusPath } : {}),
    kind: 'node',
    ...(selection.mode !== undefined ? { mode: selection.mode } : {}),
    paths: canonical.paths,
    ...rootOptions,
  };
};

export const createStageMapping = (
  mapPoint: (point: Point, edge: PointEdge) => Point | null,
  resolveNodePath?: (root: string, path: Path) => Path | null
): Pick<Required<PlateV54StageResult>, 'mapRange' | 'mapSelection'> => ({
  mapRange: createRangeMapper(mapPoint),
  mapSelection: (selection) => {
    if (!selection) return selection;
    if (isRange(selection)) {
      const anchor = mapPoint(selection.anchor, 'caret');
      const focus = mapPoint(selection.focus, 'caret');

      if (!anchor || !focus) return null;
      if (
        anchor.root === selection.anchor.root &&
        focus.root === selection.focus.root &&
        pathEquals(anchor.path, selection.anchor.path) &&
        anchor.offset === selection.anchor.offset &&
        pathEquals(focus.path, selection.focus.path) &&
        focus.offset === selection.focus.offset
      ) {
        return selection;
      }

      return { ...selection, anchor, focus };
    }
    if (resolveNodePath && isNodeSelection(selection)) {
      return mapNodeSelectionPaths(selection, resolveNodePath);
    }

    return selection;
  },
});
