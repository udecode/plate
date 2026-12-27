import {
  MAIN_ROOT_KEY,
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
  type Descendant,
  type DocumentValue,
  type ElementNode,
  type NodeSelection,
  type Path,
  type Point,
  type Range,
  type Selection,
} from '../core';
import type {
  DocumentMigrationContext,
  DocumentMigrationTarget,
} from './document-migrations';
import { deriveDocumentValue, type Value } from './envelope.internal';
import type { PropertyRule, MigrationSchema } from './schema-builtins.internal';

export const V53_VOID_ELEMENT_TYPES = new Set(
  'audio code_drawing date emoji_input equation excalidraw file footnoteInput footnoteReference hr img inline_equation media_embed mention mention_input placeholder slash_input tag toc video'.split(
    ' '
  )
);
export const V53_RETIRED_TEXT_MARKS = ['ai', 'rawHtml'];
export const aliases = {
  a: 'link',
  code_block: 'codeBlock',
  code_drawing: 'codeBlock',
  code_line: 'codeLine',
  column_group: 'columnGroup',
  footnoteReference: 'footnote',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  hr: 'horizontalRule',
  img: 'image',
  inline_equation: 'inlineEquation',
  media_embed: 'mediaEmbed',
  p: 'paragraph',
  td: 'tableCell',
  th: 'tableCell',
  tr: 'tableRow',
} as const;
export const unchanged = [
  'aiChat',
  'audio',
  'blockquote',
  'callout',
  'column',
  'date',
  'equation',
  'excalidraw',
  'file',
  'footnoteDefinition',
  'mention',
  'table',
  'tag',
  'toc',
  'toggle',
  'video',
] as const;
type V53ElementOwner =
  | (typeof aliases)[keyof typeof aliases]
  | (typeof unchanged)[number];
const migrationSchemas = new WeakMap<object, MigrationSchema>();
export const registerMigrationBindings = (
  target: object,
  schema: MigrationSchema
) => {
  migrationSchemas.set(target, schema);
};
export const getMigrationSchema = (
  target: object
): MigrationSchema | undefined => migrationSchemas.get(target);

const requireSchema = (target: object) => {
  const schema = migrationSchemas.get(target);
  if (!schema) {
    throw new Error(
      'A document migration requires the migration target from defineDocumentMigrations.'
    );
  }
  return schema;
};
export const isDeclaredMigrationTextProperty = (target: object, key: string) =>
  requireSchema(target).declaresText(key);
const getMigrationBinding = (target: object, family: string) =>
  requireSchema(target).modelBindings.get(family);

const retiredOwners = new Set([
  'aiChat',
  'codeLine',
  'excalidraw',
  'tag',
  'toggle',
]);
const MEDIA_OWNERS = [
  'audio',
  'file',
  'image',
  'mediaEmbed',
  'video',
] as const satisfies readonly V53ElementOwner[];

export const builtinsFor = (target: DocumentMigrationTarget) => {
  const typeOf = (family: string) =>
    getMigrationBinding(target, family)?.elementType ?? undefined;
  const propertyIdsOf = (family: string) =>
    new Set(getMigrationBinding(target, family)?.propertyIds);
  const elementType = (owner: V53ElementOwner) =>
    retiredOwners.has(owner) ? undefined : typeOf(owner);
  const elementTypes = (owners: readonly V53ElementOwner[]) =>
    new Set(
      owners
        .map(elementType)
        .filter((type): type is string => type !== undefined)
    );

  return {
    board: {
      arrow: typeOf('boardArrow'),
      board: typeOf('board'),
      frame: typeOf('boardFrame'),
      geo: typeOf('boardGeo'),
      image: typeOf('boardImage'),
      stroke: typeOf('boardStroke'),
      text: typeOf('boardText'),
    },
    declared: {
      indent: propertyIdsOf('indent'),
      lineHeight: propertyIdsOf('lineHeight'),
      list: propertyIdsOf('list'),
      textAlign: propertyIdsOf('textAlign'),
    },
    detailsSummaryType: typeOf('detailsSummary'),
    detailsType: typeOf('details'),
    elementType,
    equationTypes: elementTypes(['equation', 'inlineEquation']),
    mediaTypes: elementTypes(MEDIA_OWNERS),
    scriptKey: getMigrationBinding(target, 'script')?.propertyKey ?? undefined,
  };
};

export type NodeContext = Readonly<{
  ancestors: readonly string[];
  root: string | null;
}>;

export const propertyOwnership = (target: DocumentMigrationTarget) => {
  const currentProperty = (
    type: string,
    key: string,
    context: NodeContext,
    placement: 'element' | 'text'
  ): PropertyRule | null =>
    target.schema.property({
      ancestors: context.ancestors,
      key,
      placement,
      root: context.root,
      type,
    });

  return {
    declares: (
      declared: ReadonlySet<string>,
      type: string,
      key: string,
      context: NodeContext
    ) => {
      const property = currentProperty(type, key, context, 'element');

      return property !== null && declared.has(property.id);
    },
    ownsProperty: (type: string, key: string, context: NodeContext) =>
      currentProperty(type, key, context, 'element') !== null,
    ownsTextProperty: (
      parentType: string,
      key: string,
      parentContext: NodeContext
    ) => currentProperty(parentType, key, parentContext, 'text') !== null,
    renameElementProperty: (
      element: ElementNode,
      from: string,
      to: string,
      location: string,
      context: NodeContext
    ): ElementNode => {
      if (
        !Object.hasOwn(element, from) ||
        currentProperty(element.type, from, context, 'element') !== null
      ) {
        return element;
      }
      if (Object.hasOwn(element, to)) {
        throw new Error(
          `Plate v53 migration collision at ${location}: properties "${from}" and "${to}" are both present.`
        );
      }

      const next: Record<string, unknown> = { ...element };
      const value = next[from];

      delete next[from];
      next[to] = value;

      return next as ElementNode;
    },
  };
};

export type PropertyOwnership = ReturnType<typeof propertyOwnership>;

export type PointEdge = 'caret' | 'end' | 'start';

export type ReplacementPoint = Readonly<{ offset: number; path: Path }>;

export type StageResult = Readonly<{
  document: DocumentValue;
  mapRange?: (range: Range) => Range | null;
  mapSelection?: (selection: Selection) => Selection | null;
}>;

export const pathKey = (root: string, path: readonly number[]) =>
  `${root}:${path.join('.')}`;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const hasText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export const describeValue = (value: unknown): string =>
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

export const mappedPath = (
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

  const first = edge === 'first';
  for (let i = 0; i < children.length; i++) {
    const index = first ? i : children.length - 1 - i;
    const found = findEdgeTextInNode(children[index], [...path, index], edge);
    if (found) return found;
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

    const back = direction === 'backward';
    for (
      let i = back ? currentIndex - 1 : currentIndex;
      back ? i >= 0 : i < siblings.length;
      i += back ? -1 : 1
    ) {
      const found = findEdgeTextInNode(
        siblings[i],
        [...currentParent, i],
        back ? 'last' : 'first'
      );
      if (found) return found;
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

export const mapStage = (
  mapPoint: (point: Point, edge: PointEdge) => Point | null,
  resolveNodePath?: (root: string, path: Path) => Path | null
): Pick<Required<StageResult>, 'mapRange' | 'mapSelection'> => ({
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

export type StageInput = Pick<DocumentMigrationContext, 'document' | 'target'>;
export const mapElements = (
  document: DocumentValue,
  visit: (
    node: ElementNode,
    path: Path,
    root: string,
    ancestors: readonly string[]
  ) => ElementNode | undefined
) => {
  const walk = (
    nodes: Value,
    parent: Path,
    root: string,
    ancestors: readonly string[]
  ): Value => {
    let changed = false;
    const next = nodes.map((node, i) => {
      if (!isElementNode(node)) return node;
      const path = [...parent, i];
      let result = visit(node, path, root, ancestors);
      if (!result) {
        const children = walk(node.children, path, root, [
          node.type,
          ...ancestors,
        ]);
        result = children === node.children ? node : { ...node, children };
      }
      if (result !== node) changed = true;
      return result;
    });
    return changed ? next : nodes;
  };
  return mapDocumentRoots(document, (nodes, root) => walk(nodes, [], root, []));
};
