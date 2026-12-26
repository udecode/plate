import {
  type Descendant,
  type DocumentValue,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  type Range,
  type Selection,
  isElementNode,
  isTextNode,
  pathEquals,
  pathIsAfter,
  pathIsAncestor,
  pathIsCommon,
  rangeEdges,
  rangeIsBackward,
  selectionRoot,
} from '../core';
import {
  buildCommentRootStream,
  type CommentAnchor,
  type CommentRootStream,
  encodeCommentAnchorFromStream,
} from '../interchange/comment-anchor.internal';
import {
  fingerprintEditorDocumentValue,
  isTextSelection,
  type MigrationStepSelection,
  readDocumentRange,
  readDocumentRootChildren,
  snapshotEditorJsonValue,
  toTextSelection,
} from './migration-envelope.internal';
import type { CompiledMigrationSchema } from './migration-schema-types.internal';
import {
  assertDetachedSelectionSupported,
  mapDetachedSelectionThroughChange,
  type StructuralDocumentChange,
} from './migration-selection-map.internal';

export const textAt = (children: readonly Descendant[], path: Path) => {
  let node: Descendant | undefined;
  let nodes = children;

  for (const index of path) {
    node = nodes[index];
    if (!node) return undefined;
    nodes = isElementNode(node) ? node.children : [];
  }

  return node && isTextNode(node) ? node : undefined;
};

export const historicalSelectionGeometry = (
  selection: Exclude<Selection, null>
): Exclude<Selection, null> => {
  if (!isTextSelection(selection) || selection.marks === undefined) {
    return selection;
  }
  const { marks: _marks, ...geometry } = selection;

  return geometry;
};

export const landSelectionMarks = (
  schema: CompiledMigrationSchema,
  selection: Selection | null,
  marks: Readonly<Record<string, unknown>> | undefined,
  value: DocumentValue
): Selection | null =>
  marks === undefined || !selection || !isTextSelection(selection)
    ? selection
    : Object.freeze({
        ...selection,
        marks: schema.landTextPropertiesAt(marks, {
          path: selection.focus.path,
          root: selectionRoot(selection) ?? 'main',
          value,
        }),
      });

export const isConcreteSelection = (
  selection: MigrationStepSelection | undefined
): selection is Exclude<Selection, null> =>
  selection !== undefined &&
  selection !== null &&
  selection !== 'start' &&
  selection !== 'end';

export const assertHistoricalSelection = (
  schema: CompiledMigrationSchema,
  selection: MigrationStepSelection | undefined,
  document: DocumentValue
): void => {
  if (selection === undefined || selection === null) return;
  if (selection === 'start' || selection === 'end') return;

  assertDetachedSelectionSupported(
    schema,
    historicalSelectionGeometry(selection),
    document,
    selectionRoot(selection) ?? 'main'
  );
};

export const mapDetachedStepSelection = (
  schema: CompiledMigrationSchema,
  selection: Exclude<Selection, null>,
  change: StructuralDocumentChange,
  before: DocumentValue,
  after: DocumentValue
): Selection | null => {
  const geometry = historicalSelectionGeometry(selection);
  const mapped = mapDetachedSelectionThroughChange(
    schema,
    geometry,
    change,
    before,
    after,
    selectionRoot(selection) ?? 'main',
    { association: 'backward', preferPositionMapping: true }
  );

  if (mapped === geometry) return selection;

  return landSelectionMarks(
    schema,
    mapped,
    isTextSelection(selection) ? selection.marks : undefined,
    after
  );
};

const rangeCoversContent = (
  children: readonly Descendant[],
  range: Range,
  schema?: Pick<CompiledMigrationSchema, 'isVoid'>
): boolean => {
  const [start, end] = rangeEdges(range);
  let covered = false;
  const visit = (nodes: readonly Descendant[], parent: readonly number[]) => {
    if (covered) return;
    const first = pathIsCommon(parent, start.path)
      ? (start.path[parent.length] ?? 0)
      : 0;

    for (let index = first; index < nodes.length; index += 1) {
      if (covered) return;
      const node = nodes[index];
      const path = [...parent, index];

      if (pathIsAfter(path, end.path)) return;
      if (isElementNode(node)) {
        if (
          schema?.isVoid(node) &&
          !pathIsAncestor(path, start.path) &&
          !pathIsAncestor(path, end.path) &&
          !pathEquals(path, start.path) &&
          !pathEquals(path, end.path)
        ) {
          covered = true;

          return;
        }
        visit(node.children, path);
      } else if (isTextNode(node)) {
        const from = pathEquals(path, start.path) ? start.offset : 0;
        const to = pathEquals(path, end.path) ? end.offset : node.text.length;

        if (to > from) {
          covered = true;

          return;
        }
      }
    }
  };

  visit(children, []);

  return covered;
};

const isTextPoint = (children: readonly Descendant[], point: Point) => {
  const text = textAt(children, point.path);

  return (
    text !== undefined &&
    Number.isInteger(point.offset) &&
    point.offset >= 0 &&
    point.offset <= text.text.length
  );
};

const readRange = (value: unknown, label: string): Range | null => {
  if (value === null) return null;
  const range = readDocumentRange(
    snapshotEditorJsonValue(value, label),
    'saved'
  );

  if (!range) {
    throw new Error(`${label} must be a document range or null.`);
  }

  return range;
};

const rootHolding = (document: DocumentValue, range: Range) => {
  const children = readDocumentRootChildren(
    document,
    selectionRoot(range) ?? MAIN_ROOT_KEY
  );

  return children &&
    isTextPoint(children, range.anchor) &&
    isTextPoint(children, range.focus)
    ? children
    : null;
};

export const savedRangeOrNull = (
  value: unknown,
  document: DocumentValue,
  schema?: Pick<CompiledMigrationSchema, 'isVoid'>
): Range | null => {
  const range = readDocumentRange(value, 'saved');
  const children = range && rootHolding(document, range);

  return range && children && rangeCoversContent(children, range, schema)
    ? range
    : null;
};

export const readCoveringRange = (
  value: unknown,
  document: DocumentValue,
  label: string,
  schema?: Pick<CompiledMigrationSchema, 'isVoid'>
): Range | null => {
  const range = readRange(value, label);

  if (!range) return null;
  const children = rootHolding(document, range);

  if (!children) {
    throw new Error(
      `${label} ${JSON.stringify(range)} points outside the document.`
    );
  }

  return rangeCoversContent(children, range, schema) ? range : null;
};

export const uncrossedRange = (source: Range, range: Range | null) =>
  range &&
  rangeIsBackward(range) === rangeIsBackward(source) &&
  selectionRoot(range) === selectionRoot(source)
    ? range
    : null;

export const mapRangesThroughChange = (
  schema: CompiledMigrationSchema,
  ranges: ReadonlyArray<Range | null>,
  change: StructuralDocumentChange,
  before: DocumentValue,
  after: DocumentValue
): ReadonlyArray<Range | null> => {
  if (change.empty) return ranges;

  return ranges.map((range) => {
    if (!range) return null;
    const mapped = mapDetachedSelectionThroughChange(
      schema,
      toTextSelection(range),
      change,
      before,
      after,
      selectionRoot(range) ?? 'main',
      { association: 'backward', preferPositionMapping: true }
    );
    const nextRange =
      mapped && isTextSelection(mapped)
        ? { anchor: mapped.anchor, focus: mapped.focus }
        : null;
    const uncrossed = uncrossedRange(range, nextRange);

    if (!uncrossed) return null;

    const children = rootHolding(after, uncrossed);

    return children && rangeCoversContent(children, uncrossed, schema)
      ? uncrossed
      : null;
  });
};

export const mapLiveRanges = <T>(
  ranges: ReadonlyArray<Range | null>,
  values: readonly T[],
  map: (range: Range, value: T | undefined) => Range | null
) => {
  let next = 0;

  return ranges.map((range) => {
    if (!range) return null;
    const value = values[next];

    next += 1;

    return map(range, value);
  });
};

export const mapStepRanges = (
  to: number,
  ranges: ReadonlyArray<Range | null>,
  mapRanges:
    | ((context: {
        readonly ranges: readonly Range[];
      }) => ReadonlyArray<Range | null>)
    | undefined,
  change: () => StructuralDocumentChange,
  after: DocumentValue,
  schema?: Pick<CompiledMigrationSchema, 'isVoid'>
): ReadonlyArray<Range | null> => {
  const live = ranges.flatMap((range) => (range ? [range] : []));

  if (live.length === 0) return ranges;
  if (!mapRanges) return change().empty ? ranges : ranges.map(() => null);

  const mapped: unknown = mapRanges(
    Object.freeze({ ranges: Object.freeze(live) })
  );

  if (!Array.isArray(mapped) || mapped.length !== live.length) {
    throw new Error(
      `Document migration step ${to} mapRanges must return one range or null per range.`
    );
  }

  return mapLiveRanges(ranges, mapped, (range, value) =>
    uncrossedRange(
      range,
      readCoveringRange(
        value,
        after,
        `Document migration step ${to} range`,
        schema
      )
    )
  );
};

const edgePoint = (
  children: readonly unknown[],
  edge: 'end' | 'start'
): Readonly<{ offset: number; path: readonly number[] }> | null => {
  const visit = (
    nodes: readonly unknown[],
    parent: readonly number[]
  ): Readonly<{ offset: number; path: readonly number[] }> | null => {
    const indexes =
      edge === 'start'
        ? nodes.map((_, index) => index)
        : nodes.map((_, index) => index).reverse();

    for (const index of indexes) {
      const node = nodes[index] as Record<string, unknown> | undefined;

      if (!node || typeof node !== 'object') continue;
      const path = [...parent, index];

      if (typeof node.text === 'string') {
        return Object.freeze({
          offset: edge === 'start' ? 0 : node.text.length,
          path: Object.freeze(path),
        });
      }
      if (isElementNode(node)) {
        const point = visit(node.children, path);

        if (point) return point;
      }
    }

    return null;
  };

  return visit(children, []);
};

export const resolveSelection = (
  selection: MigrationStepSelection | undefined,
  document: DocumentValue
): Selection | null | undefined => {
  if (selection !== 'start' && selection !== 'end') return selection;
  const point = edgePoint(document.children, selection);

  return point ? toTextSelection({ anchor: point, focus: point }) : null;
};

export const streamForDocumentRoot = (
  document: DocumentValue,
  schema: CompiledMigrationSchema,
  root: string | undefined,
  cache: Map<string, CommentRootStream | null>
): CommentRootStream | null => {
  const key = root ?? MAIN_ROOT_KEY;

  if (cache.has(key)) return cache.get(key) ?? null;
  const children = readDocumentRootChildren(document, key);
  const stream = children
    ? buildCommentRootStream(children, {
        isInline: (el) => schema.isInline(el),
        isOpaqueUnknown: (el) => schema.isOpaqueUnknownElement(el),
        isVoid: (el) => schema.isVoid(el),
      })
    : null;

  cache.set(key, stream);

  return stream;
};

export const encodeMigratedAnchors = (
  document: DocumentValue,
  schema: CompiledMigrationSchema,
  commentIds: readonly string[],
  mappedRanges: ReadonlyArray<Range | null> | undefined,
  preservedUnresolved: ReadonlyMap<string, CommentAnchor>
): Readonly<Record<string, CommentAnchor | null>> => {
  // Null prototype keeps thread ids such as "__proto__" as own keys.
  const out: Record<string, CommentAnchor | null> = Object.create(null);
  const revision = fingerprintEditorDocumentValue(document);
  const streams = new Map<string, CommentRootStream | null>();

  commentIds.forEach((id, index) => {
    const mapped = mappedRanges?.[index] ?? null;

    if (!mapped) {
      out[id] = preservedUnresolved.get(id) ?? null;

      return;
    }
    const root = selectionRoot(mapped);
    const stream = streamForDocumentRoot(document, schema, root, streams);

    out[id] = stream
      ? encodeCommentAnchorFromStream(stream, mapped, { revision, root })
      : null;
  });

  return Object.freeze(out);
};
