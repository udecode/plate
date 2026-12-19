import {
  type Descendant,
  ElementApi,
  type Path,
  PathApi,
  type Point,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
  TextApi,
} from '../core';
import {
  assertDetachedSelectionSupported,
  type CompiledMigrationSchema,
  type EditorDocumentValue,
  isTextSelection,
  mapDetachedSelectionThroughChange,
  type PersistedSelection,
  readDocumentRange,
  snapshotEditorJsonValue,
  type StructuralDocumentChange,
  toTextSelection,
} from './migration-schema.internal';

export const textAt = (children: readonly Descendant[], path: Path) => {
  let node: Descendant | undefined;
  let nodes = children;

  for (const index of path) {
    node = nodes[index];
    if (!node) return undefined;
    nodes = ElementApi.isElement(node) ? node.children : [];
  }

  return node && TextApi.isText(node) ? node : undefined;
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
  value: EditorDocumentValue
): Selection | null =>
  marks === undefined || !selection || !isTextSelection(selection)
    ? selection
    : Object.freeze({
        ...selection,
        marks: schema.landTextPropertiesAt(marks, {
          path: selection.focus.path,
          root: SelectionApi.root(selection) ?? 'main',
          value,
        }),
      });

export const isConcreteSelection = (
  selection: PersistedSelection | undefined
): selection is Exclude<Selection, null> =>
  selection !== undefined &&
  selection !== null &&
  selection !== 'start' &&
  selection !== 'end';

export const assertHistoricalSelection = (
  schema: CompiledMigrationSchema,
  selection: PersistedSelection | undefined,
  document: EditorDocumentValue
): void => {
  if (selection === undefined || selection === null) return;
  if (selection === 'start' || selection === 'end') return;

  assertDetachedSelectionSupported(
    schema,
    historicalSelectionGeometry(selection),
    document,
    SelectionApi.root(selection) ?? 'main'
  );
};

export const mapDetachedStepSelection = (
  schema: CompiledMigrationSchema,
  selection: Exclude<Selection, null>,
  change: StructuralDocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue
): Selection | null => {
  const geometry = historicalSelectionGeometry(selection);
  const mapped = mapDetachedSelectionThroughChange(
    schema,
    geometry,
    change,
    before,
    after,
    SelectionApi.root(selection) ?? 'main',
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
  const [start, end] = RangeApi.edges(range);
  let covered = false;
  const visit = (nodes: readonly Descendant[], parent: readonly number[]) => {
    if (covered) return;
    const first = PathApi.isCommon(parent, start.path)
      ? (start.path[parent.length] ?? 0)
      : 0;

    for (let index = first; index < nodes.length; index += 1) {
      if (covered) return;
      const node = nodes[index];
      const path = [...parent, index];

      if (PathApi.isAfter(path, end.path)) return;
      if (ElementApi.isElement(node)) {
        if (
          schema?.isVoid(node) &&
          !PathApi.isAncestor(path, start.path) &&
          !PathApi.isAncestor(path, end.path) &&
          !PathApi.equals(path, start.path) &&
          !PathApi.equals(path, end.path)
        ) {
          covered = true;

          return;
        }
        visit(node.children, path);
      } else if (TextApi.isText(node)) {
        const from = PathApi.equals(path, start.path) ? start.offset : 0;
        const to = PathApi.equals(path, end.path)
          ? end.offset
          : node.text.length;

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

const rootHolding = (document: EditorDocumentValue, range: Range) => {
  const root = SelectionApi.root(range);
  const roots = document.roots ?? {};
  const children =
    root === undefined
      ? document.children
      : Object.hasOwn(roots, root)
        ? roots[root]
        : undefined;

  return children &&
    isTextPoint(children, range.anchor) &&
    isTextPoint(children, range.focus)
    ? children
    : null;
};

export const savedRangeOrNull = (
  value: unknown,
  document: EditorDocumentValue,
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
  document: EditorDocumentValue,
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
  RangeApi.isBackward(range) === RangeApi.isBackward(source) &&
  SelectionApi.root(range) === SelectionApi.root(source)
    ? range
    : null;

export const mapRangesThroughChange = (
  schema: CompiledMigrationSchema,
  ranges: ReadonlyArray<Range | null>,
  change: StructuralDocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue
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
      SelectionApi.root(range) ?? 'main',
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
  after: EditorDocumentValue,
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
      if (ElementApi.isElement(node)) {
        const point = visit(node.children, path);

        if (point) return point;
      }
    }

    return null;
  };

  return visit(children, []);
};

export const resolveSelection = (
  selection: PersistedSelection | undefined,
  document: EditorDocumentValue
): Selection | null | undefined => {
  if (selection !== 'start' && selection !== 'end') return selection;
  const point = edgePoint(document.children, selection);

  return point ? toTextSelection({ anchor: point, focus: point }) : null;
};
