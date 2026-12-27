import {
  MAIN_ROOT_KEY,
  isElementNode,
  isNodeSelection,
  isRange,
  isTextNode,
  nodeAt,
  nodeText,
  pathEquals,
  pathIsAfter,
  pathIsAncestor,
  pathIsCommon,
  pointEquals,
  rangeEdges,
  rangeIsBackward,
  sameValue,
  selectionRoot,
  type Descendant,
  type DocumentValue,
  type Path,
  type Point,
  type Range,
  type Selection,
} from '../core';
import {
  buildCommentRootStream,
  encodeCommentAnchorFromStream,
  type CommentAnchor,
  type CommentRootStream,
} from '../interchange/comment-anchor.internal';
import {
  fingerprintEditorDocumentValue,
  isTextSelection,
  readDocumentRange,
  rootChildrenOf,
  snapshotEditorJsonValue,
  toTextSelection,
  type MigrationStepSelection,
} from './envelope.internal';
import {
  collectAncestorTypes,
  type MigrationSchema,
  validateProperty,
} from './schema-builtins.internal';

export const assertDetachedSelectionSupported = (
  schema: MigrationSchema,
  selection: Selection | null,
  document: DocumentValue,
  defaultRoot: string = MAIN_ROOT_KEY
): void => {
  if (!selection) return;
  const root = selectionRoot(selection) ?? defaultRoot;
  const children = rootChildrenOf(document, root);

  if (!children) {
    throw new Error(`Selection references missing root "${root}".`);
  }

  if (isRange(selection)) {
    for (const point of [selection.anchor, selection.focus]) {
      const node = nodeAt({ children, type: '' }, point.path);

      if (!node || !isTextNode(node)) {
        throw new Error(
          `Selection point [${point.path.join(',')}] does not target a text node.`
        );
      }
      if (
        !Number.isInteger(point.offset) ||
        point.offset < 0 ||
        point.offset > node.text.length
      ) {
        throw new Error(
          `Selection offset ${point.offset} is out of bounds for text length ${node.text.length}.`
        );
      }
    }
    const textSel = isTextSelection(selection) ? selection : null;

    if (textSel && textSel.marks !== undefined) {
      const [parentType, ...restAncestors] = collectAncestorTypes(
        children,
        textSel.focus.path
      );

      for (const [k, v] of Object.entries(textSel.marks)) {
        const prop = schema.property({
          ancestors: restAncestors,
          key: k,
          placement: 'text',
          root: root === MAIN_ROOT_KEY ? null : root,
          type: parentType,
        });

        if (prop) {
          validateProperty(prop, v, k, 'text');
        } else if (schema.unknownPolicy === 'reject') {
          throw new Error(
            `Unknown text property "${k}" in closed editor schema.`
          );
        }
      }
    }
  } else if (isNodeSelection(selection)) {
    for (const path of selection.paths) {
      const node = nodeAt({ children, type: '' }, path);

      if (!node || !isElementNode(node)) {
        throw new Error(
          `Node selection path [${path.join(',')}] does not target an element.`
        );
      }
    }
  }
};

export interface StructuralDocumentChange {
  readonly empty: boolean;
}

export const computeDocumentChange = (
  before: DocumentValue,
  after: DocumentValue
): StructuralDocumentChange => ({
  empty: sameValue(
    {
      children: before.children,
      ...(before.roots && Object.keys(before.roots).length > 0
        ? { roots: before.roots }
        : {}),
    },
    {
      children: after.children,
      ...(after.roots && Object.keys(after.roots).length > 0
        ? { roots: after.roots }
        : {}),
    }
  ),
});

interface TextRunEntry {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly text: string;
}

const collectTextRuns = (
  schema: MigrationSchema,
  nodes: readonly Descendant[],
  parentPath: Path = [],
  out: TextRunEntry[] = [],
  cursor = { pos: 0 }
): TextRunEntry[] => {
  let sawBlock = false;

  nodes.forEach((node, idx) => {
    const path = [...parentPath, idx];

    if (isTextNode(node)) {
      const start = cursor.pos;

      cursor.pos += node.text.length;
      out.push({ end: cursor.pos, path, start, text: node.text });
    } else if (isElementNode(node)) {
      if (!schema.isInline(node)) {
        if (sawBlock) cursor.pos += 1;
        sawBlock = true;
      }
      collectTextRuns(schema, node.children, path, out, cursor);
    }
  });

  return out;
};

const blockTextRuns = (
  schema: MigrationSchema,
  block: Descendant,
  topIndex: number
): TextRunEntry[] =>
  isElementNode(block)
    ? collectTextRuns(schema, block.children, [topIndex])
    : [
        {
          end: block.text.length,
          path: [topIndex],
          start: 0,
          text: block.text,
        },
      ];

const tryDirectTextPoint = (
  children: readonly Descendant[],
  candidatePath: Path,
  pt: Point
): Point | null => {
  const directNode = nodeAt({ children, type: '' }, candidatePath);

  if (!directNode || !isTextNode(directNode)) return null;

  return {
    ...(pt.root !== undefined ? { root: pt.root } : {}),
    offset: Math.min(pt.offset, directNode.text.length),
    path: candidatePath,
  };
};

const runsToStreamText = (runs: readonly TextRunEntry[]): string => {
  let text = '';

  for (const run of runs) {
    if (run.start > text.length) text += '\n'.repeat(run.start - text.length);

    text += run.text;
  }

  return text;
};

/**
 * Maps a detached text/node selection from `before` to `after` across structural
 * top-level insertions/deletions/replacements and text edits.
 */
export const mapDetachedSelectionThroughChange = (
  schema: MigrationSchema,
  selection: Exclude<Selection, null>,
  change: StructuralDocumentChange,
  before: DocumentValue,
  after: DocumentValue,
  defaultRoot: string = MAIN_ROOT_KEY,
  options?: Readonly<{
    association?: 'backward' | 'inward';
    preferPositionMapping?: boolean;
  }>
): Selection | null => {
  if (change.empty) return selection;
  const root = selectionRoot(selection) ?? defaultRoot;
  const beforeChildren = rootChildrenOf(before, root) ?? [];
  const afterChildren = rootChildrenOf(after, root) ?? [];

  const bLen = beforeChildren.length;
  const aLen = afterChildren.length;
  let prefix = 0;

  while (
    prefix < bLen &&
    prefix < aLen &&
    sameValue(beforeChildren[prefix], afterChildren[prefix])
  ) {
    prefix += 1;
  }
  let suffix = 0;

  while (
    suffix < bLen - prefix &&
    suffix < aLen - prefix &&
    sameValue(
      beforeChildren[bLen - 1 - suffix],
      afterChildren[aLen - 1 - suffix]
    )
  ) {
    suffix += 1;
  }

  const mapTopBlockIndex = (oldIdx: number): number | null => {
    if (oldIdx < prefix) return oldIdx;
    if (oldIdx >= bLen - suffix) return oldIdx + (aLen - bLen);
    const oldNode = beforeChildren[oldIdx];
    const oldId =
      isElementNode(oldNode) && typeof oldNode.id === 'string'
        ? oldNode.id
        : undefined;

    if (oldId) {
      for (let j = prefix; j < aLen - suffix; j += 1) {
        const cand = afterChildren[j];

        if (isElementNode(cand) && cand.id === oldId) return j;
      }
    }
    const oldText = nodeText(oldNode);
    const matches: number[] = [];

    for (let j = prefix; j < aLen - suffix; j += 1) {
      if (nodeText(afterChildren[j]) === oldText) matches.push(j);
    }
    if (matches.length === 1) return matches[0];

    return oldIdx < aLen ? oldIdx : aLen > 0 ? aLen - 1 : null;
  };

  if (isRange(selection)) {
    const association = options?.association ?? 'backward';
    const isCollapsed = pointEquals(selection.anchor, selection.focus);
    const backward = !isCollapsed && rangeIsBackward(selection);
    const mapPoint = (
      pt: Point,
      role: 'end' | 'point' | 'start'
    ): Point | null => {
      if (pt.path.length === 0) return null;
      const newTop = mapTopBlockIndex(pt.path[0]);

      if (newTop === null) return null;
      const oldBlock = beforeChildren[pt.path[0]];
      const newBlock = afterChildren[newTop];
      const candidatePath = [newTop, ...pt.path.slice(1)];

      if (oldBlock && newBlock && sameValue(oldBlock, newBlock)) {
        const direct = tryDirectTextPoint(afterChildren, candidatePath, pt);

        if (direct) return direct;
      }

      if (!oldBlock || !newBlock) return null;
      const oldRuns = blockTextRuns(schema, oldBlock, pt.path[0]);
      const oldRun = oldRuns.find((r) => pathEquals(r.path, pt.path));
      const newRuns = blockTextRuns(schema, newBlock, newTop);

      if (newRuns.length === 0) return null;
      if (!oldRun) {
        const direct = tryDirectTextPoint(afterChildren, candidatePath, pt);

        if (direct) return direct;
      }

      const oldText = runsToStreamText(oldRuns);
      const newText = runsToStreamText(newRuns);
      const rawOffset = oldRun ? oldRun.start + pt.offset : pt.offset;
      let targetOffset = rawOffset;

      if (oldText !== newText) {
        let commonPrefix = 0;
        const maxPrefix = Math.min(oldText.length, newText.length);

        while (
          commonPrefix < maxPrefix &&
          oldText.charCodeAt(commonPrefix) === newText.charCodeAt(commonPrefix)
        ) {
          commonPrefix += 1;
        }
        let commonSuffix = 0;
        const maxSuffix = Math.min(
          oldText.length - commonPrefix,
          newText.length - commonPrefix
        );

        while (
          commonSuffix < maxSuffix &&
          oldText.charCodeAt(oldText.length - 1 - commonSuffix) ===
            newText.charCodeAt(newText.length - 1 - commonSuffix)
        ) {
          commonSuffix += 1;
        }

        const oldSuffixStart = oldText.length - commonSuffix;
        const newSuffixStart = newText.length - commonSuffix;

        if (rawOffset <= commonPrefix) {
          targetOffset = rawOffset;
        } else if (rawOffset >= oldSuffixStart) {
          targetOffset = newSuffixStart + (rawOffset - oldSuffixStart);
        } else {
          targetOffset =
            role === 'start' && association === 'inward'
              ? commonPrefix
              : Math.min(rawOffset, newSuffixStart);
        }
      }

      const preferNextRun =
        role === 'start' ||
        (role === 'point' &&
          association === 'inward' &&
          oldRun !== undefined &&
          pt.offset === 0 &&
          oldRun.text.length > 0);

      for (const run of newRuns) {
        if (preferNextRun ? targetOffset < run.end : targetOffset <= run.end) {
          return {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: Math.max(0, targetOffset - run.start),
            path: run.path,
          };
        }
      }
      const last = newRuns.at(-1);

      return last
        ? {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: last.text.length,
            path: last.path,
          }
        : null;
    };

    const anchorRole: 'end' | 'point' | 'start' = isCollapsed
      ? 'point'
      : backward
        ? 'end'
        : 'start';
    const focusRole: 'end' | 'point' | 'start' = isCollapsed
      ? 'point'
      : backward
        ? 'start'
        : 'end';
    const anchor = mapPoint(selection.anchor, anchorRole);
    const focus = mapPoint(selection.focus, focusRole);

    if (!anchor || !focus) return null;
    if (
      pointEquals(anchor, selection.anchor) &&
      pointEquals(focus, selection.focus)
    ) {
      return selection;
    }

    return { ...selection, anchor, focus };
  }

  if (isNodeSelection(selection)) {
    const mappedPaths = selection.paths
      .map((p) => {
        if (p.length === 0) return null;
        const nextTop = mapTopBlockIndex(p[0]);

        return nextTop === null ? null : [nextTop, ...p.slice(1)];
      })
      .filter((p): p is number[] => p !== null);

    if (mappedPaths.length === 0) return null;

    const includeEndpoints =
      selection.anchorPath !== undefined || selection.focusPath !== undefined;

    return {
      ...selection,
      ...(includeEndpoints
        ? {
            anchorPath: mappedPaths[0],
            focusPath: mappedPaths.at(-1) ?? mappedPaths[0],
          }
        : {}),
      paths: mappedPaths,
    };
  }

  return selection;
};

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
  schema: MigrationSchema,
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
  schema: MigrationSchema,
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
  schema: MigrationSchema,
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
  schema?: Pick<MigrationSchema, 'isVoid'>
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

  if (!range) throw new Error(`${label} must be a document range or null.`);

  return range;
};

const rootHolding = (document: DocumentValue, range: Range) => {
  const children = rootChildrenOf(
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
  schema?: Pick<MigrationSchema, 'isVoid'>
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
  schema?: Pick<MigrationSchema, 'isVoid'>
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
  schema: MigrationSchema,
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
  schema?: Pick<MigrationSchema, 'isVoid'>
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
  schema: MigrationSchema,
  root: string | undefined,
  cache: Map<string, CommentRootStream | null>
): CommentRootStream | null => {
  const key = root ?? MAIN_ROOT_KEY;

  if (cache.has(key)) return cache.get(key) ?? null;
  const children = rootChildrenOf(document, key);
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
  schema: MigrationSchema,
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
