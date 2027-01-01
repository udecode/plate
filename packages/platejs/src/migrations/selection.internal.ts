import {
  buildCommentRootStream,
  encodeCommentAnchorFromStream,
  type CommentAnchor,
  type CommentRootStream,
} from './comment-anchor.internal';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isNodeSelection,
  isRange,
  findEdgeText,
  isTextNode,
  MAIN_ROOT_KEY,
  nodeAt,
  nodeText,
  type Path,
  pathEquals,
  pathIsAfter,
  pathIsCommon,
  type Point,
  pointEquals,
  type Range,
  rangeEdges,
  rangeIsBackward,
  sameValue,
  type Selection,
  selectionRoot,
} from './detached.internal';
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
} from './schema-plugins.internal';

export interface StructuralDocumentChange {
  readonly empty: boolean;
}

export const assertDetachedSelectionSupported = (
  schema: MigrationSchema,
  selection: Selection | null,
  document: DocumentValue
): void => {
  if (!selection) return;
  const root = selectionRoot(selection) ?? MAIN_ROOT_KEY;
  const children = rootChildrenOf(document, root);
  if (!children) {
    throw new Error(`Selection references missing root "${root}".`);
  }

  if (isRange(selection)) {
    for (const pt of [selection.anchor, selection.focus]) {
      const node = nodeAt(children, pt.path);
      if (!node || !isTextNode(node)) {
        throw new Error(
          `Selection point [${pt.path.join(',')}] does not target a text node.`
        );
      }

      if (
        !Number.isInteger(pt.offset) ||
        pt.offset < 0 ||
        pt.offset > node.text.length
      ) {
        throw new Error(
          `Selection offset ${pt.offset} is out of bounds for text length ${node.text.length}.`
        );
      }
    }
    const textSel = isTextSelection(selection) ? selection : null;
    if (textSel?.marks !== undefined) {
      schema.assertTextProperties(
        textSel.marks,
        collectAncestorTypes(children, textSel.focus.path),
        root === MAIN_ROOT_KEY ? null : root
      );
    }
  } else if (isNodeSelection(selection)) {
    for (const path of selection.paths) {
      const node = nodeAt(children, path);
      if (!node || !isElementNode(node)) {
        throw new Error(
          `Node selection path [${path.join(',')}] does not target an element.`
        );
      }
    }
  }
};

const structuralRoots = ({ children, roots }: DocumentValue) =>
  roots && Object.keys(roots).length ? { children, roots } : { children };

export const computeDocumentChange = (
  before: DocumentValue,
  after: DocumentValue
): StructuralDocumentChange => ({
  empty: sameValue(structuralRoots(before), structuralRoots(after)),
});

function commonEdges(
  before: number,
  after: number,
  equal: (i: number, j: number) => boolean
) {
  const size = Math.min(before, after);
  let prefix = 0;
  let suffix = 0;
  while (prefix < size && equal(prefix, prefix)) prefix += 1;
  while (
    suffix < size - prefix &&
    equal(before - suffix - 1, after - suffix - 1)
  ) {
    suffix += 1;
  }
  return { prefix, suffix };
}

interface TextRun {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly text: string;
}

function blockStream(
  schema: MigrationSchema,
  block: Descendant,
  index: number
) {
  const runs: TextRun[] = [];
  let text = '';
  let breaks = 0;
  const visit = (node: Descendant, path: Path) => {
    if (isTextNode(node)) {
      text += '\n'.repeat(breaks);
      breaks = 0;
      const start = text.length;
      text += node.text;
      runs.push({ end: text.length, path, start, text: node.text });
    } else if (isElementNode(node)) {
      let sawBlock = false;
      node.children.forEach((child, idx) => {
        if (isElementNode(child) && !schema.isInline(child)) {
          if (sawBlock) breaks += 1;
          sawBlock = true;
        }
        visit(child, [...path, idx]);
      });
    }
  };
  visit(block, [index]);
  return { runs, text };
}

const relocated = (pt: Point, path: Path, offset: number): Point =>
  pt.root === undefined ? { offset, path } : { offset, path, root: pt.root };

export const mapDetachedSelectionThroughChange = (
  schema: MigrationSchema,
  selection: Exclude<Selection, null>,
  change: StructuralDocumentChange,
  before: DocumentValue,
  after: DocumentValue,
  association: 'backward' | 'inward' = 'backward'
): Selection | null => {
  if (change.empty) return selection;
  const root = selectionRoot(selection) ?? MAIN_ROOT_KEY;
  const bKids = rootChildrenOf(before, root) ?? [];
  const aKids = rootChildrenOf(after, root) ?? [];
  const bLen = bKids.length;
  const aLen = aKids.length;
  const { prefix, suffix } = commonEdges(bLen, aLen, (i, j) =>
    sameValue(bKids[i], aKids[j])
  );
  const mapTop = (oldIdx: number): number | null => {
    if (oldIdx < prefix) return oldIdx;
    if (oldIdx >= bLen - suffix) return oldIdx + (aLen - bLen);
    const oldNode = bKids[oldIdx];
    const oldId =
      isElementNode(oldNode) && typeof oldNode.id === 'string'
        ? oldNode.id
        : undefined;
    if (oldId) {
      for (let j = prefix; j < aLen - suffix; j++) {
        const c = aKids[j];
        if (isElementNode(c) && c.id === oldId) return j;
      }
    }
    const oldText = nodeText(oldNode);
    const matches: number[] = [];
    for (let j = prefix; j < aLen - suffix; j++) {
      if (nodeText(aKids[j]) === oldText) matches.push(j);
    }
    if (matches.length === 1) return matches[0];
    return aLen ? Math.min(oldIdx, aLen - 1) : null;
  };

  if (isRange(selection)) {
    const collapsed = pointEquals(selection.anchor, selection.focus);
    const back = !collapsed && rangeIsBackward(selection);
    const mapPoint = (
      pt: Point,
      role: 'end' | 'point' | 'start'
    ): Point | null => {
      if (!pt.path.length) return null;
      const newTop = mapTop(pt.path[0]);
      if (newTop === null) return null;
      const oldBlock = bKids[pt.path[0]];
      const newBlock = aKids[newTop];
      if (!oldBlock || !newBlock) return null;
      const direct = () => {
        const path = [newTop, ...pt.path.slice(1)];
        const leaf = textAt(aKids, path);
        return (
          leaf && relocated(pt, path, Math.min(pt.offset, leaf.text.length))
        );
      };
      if (sameValue(oldBlock, newBlock)) {
        const hit = direct();
        if (hit) return hit;
      }
      const old = blockStream(schema, oldBlock, pt.path[0]);
      const next = blockStream(schema, newBlock, newTop);
      const oldRun = old.runs.find((r) => pathEquals(r.path, pt.path));
      const last = next.runs.at(-1);
      if (!last) return null;
      if (!oldRun) {
        const hit = direct();
        if (hit) return hit;
      }
      let target = (oldRun?.start ?? 0) + pt.offset;
      if (old.text !== next.text) {
        const { prefix: start, suffix: tail } = commonEdges(
          old.text.length,
          next.text.length,
          (i, j) => old.text.charCodeAt(i) === next.text.charCodeAt(j)
        );
        if (target > start) {
          if (target >= old.text.length - tail) {
            target += next.text.length - old.text.length;
          } else if (role === 'start' && association === 'inward') {
            target = start;
          } else target = Math.min(target, next.text.length - tail);
        }
      }
      const preferNext =
        role === 'start' ||
        (role === 'point' &&
          association === 'inward' &&
          oldRun !== undefined &&
          pt.offset === 0 &&
          oldRun.text.length > 0);
      const run = next.runs.find((r) =>
        preferNext ? target < r.end : target <= r.end
      );
      return run
        ? relocated(pt, run.path, Math.max(0, target - run.start))
        : relocated(pt, last.path, last.text.length);
    };
    const anchor = mapPoint(
      selection.anchor,
      collapsed ? 'point' : back ? 'end' : 'start'
    );
    const focus = mapPoint(
      selection.focus,
      collapsed ? 'point' : back ? 'start' : 'end'
    );
    if (!anchor || !focus) return null;
    return pointEquals(anchor, selection.anchor) &&
      pointEquals(focus, selection.focus)
      ? selection
      : { ...selection, anchor, focus };
  }

  if (isNodeSelection(selection)) {
    const paths = selection.paths
      .map((p) => {
        const nt = p.length ? mapTop(p[0]) : null;
        return nt === null ? null : [nt, ...p.slice(1)];
      })
      .filter((p): p is number[] => p !== null);
    if (!paths.length) return null;
    return {
      ...selection,
      ...(selection.anchorPath !== undefined ||
      selection.focusPath !== undefined
        ? { anchorPath: paths[0], focusPath: paths.at(-1) ?? paths[0] }
        : {}),
      paths,
    };
  }
  return selection;
};

export const textAt = (children: readonly Descendant[], path: Path) => {
  const node = nodeAt(children, path);
  return isTextNode(node) ? node : undefined;
};

export const historicalSelectionGeometry = (
  sel: Exclude<Selection, null>
): Exclude<Selection, null> => {
  if (!isTextSelection(sel) || sel.marks === undefined) return sel;
  const { marks: _m, ...geometry } = sel;
  return geometry;
};

export const landSelectionMarks = (
  schema: MigrationSchema,
  sel: Selection | null,
  marks: Readonly<Record<string, unknown>> | undefined,
  value: DocumentValue
): Selection | null =>
  marks === undefined || !sel || !isTextSelection(sel)
    ? sel
    : Object.freeze({
        ...sel,
        marks: schema.landTextPropertiesAt(marks, {
          path: sel.focus.path,
          root: selectionRoot(sel) ?? 'main',
          value,
        }),
      });

export const isConcreteSelection = (
  sel: MigrationStepSelection | undefined
): sel is Exclude<Selection, null> =>
  sel !== undefined && sel !== null && sel !== 'start' && sel !== 'end';

export const assertHistoricalSelection = (
  schema: MigrationSchema,
  sel: MigrationStepSelection | undefined,
  doc: DocumentValue
): void => {
  if (isConcreteSelection(sel)) {
    assertDetachedSelectionSupported(
      schema,
      historicalSelectionGeometry(sel),
      doc
    );
  }
};

export const mapDetachedStepSelection = (
  schema: MigrationSchema,
  sel: Exclude<Selection, null>,
  change: StructuralDocumentChange,
  before: DocumentValue,
  after: DocumentValue
): Selection | null => {
  const geom = historicalSelectionGeometry(sel);
  const mapped = mapDetachedSelectionThroughChange(
    schema,
    geom,
    change,
    before,
    after
  );
  return mapped === geom
    ? sel
    : landSelectionMarks(
        schema,
        mapped,
        isTextSelection(sel) ? sel.marks : undefined,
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
    const first = pathIsCommon(parent, start.path)
      ? (start.path[parent.length] ?? 0)
      : 0;
    for (let i = first; i < nodes.length && !covered; i++) {
      const n = nodes[i];
      const p = [...parent, i];
      if (pathIsAfter(p, end.path)) return;
      if (isElementNode(n)) {
        if (
          schema?.isVoid(n) &&
          !pathIsCommon(p, start.path) &&
          !pathIsCommon(p, end.path)
        ) {
          covered = true;
          return;
        }
        visit(n.children, p);
      } else if (isTextNode(n)) {
        const from = pathEquals(p, start.path) ? start.offset : 0;
        const to = pathEquals(p, end.path) ? end.offset : n.text.length;
        if (to > from) covered = true;
      }
    }
  };
  visit(children, []);
  return covered;
};

const rootHolding = (doc: DocumentValue, range: Range) => {
  const kids = rootChildrenOf(doc, selectionRoot(range) ?? MAIN_ROOT_KEY);
  const okPt = (pt: Point) => {
    const t = kids && textAt(kids, pt.path);
    return (
      t !== undefined &&
      Number.isInteger(pt.offset) &&
      pt.offset >= 0 &&
      pt.offset <= t.text.length
    );
  };
  return kids && okPt(range.anchor) && okPt(range.focus) ? kids : null;
};

export const savedRangeOrNull = (
  value: unknown,
  doc: DocumentValue,
  schema?: Pick<MigrationSchema, 'isVoid'>
): Range | null => {
  const r = readDocumentRange(value, 'saved');
  const kids = r && rootHolding(doc, r);
  return r && kids && rangeCoversContent(kids, r, schema) ? r : null;
};

export const readCoveringRange = (
  value: unknown,
  doc: DocumentValue,
  label: string,
  schema?: Pick<MigrationSchema, 'isVoid'>
): Range | null => {
  if (value === null) return null;
  const r = readDocumentRange(snapshotEditorJsonValue(value, label), 'saved');
  if (!r) throw new Error(`${label} must be a document range or null.`);
  const kids = rootHolding(doc, r);
  if (!kids) {
    throw new Error(
      `${label} ${JSON.stringify(r)} points outside the document.`
    );
  }

  return rangeCoversContent(kids, r, schema) ? r : null;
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
): ReadonlyArray<Range | null> =>
  change.empty
    ? ranges
    : ranges.map((range) => {
        if (!range) return null;
        const mapped = mapDetachedSelectionThroughChange(
          schema,
          toTextSelection(range),
          change,
          before,
          after
        );
        const unc = uncrossedRange(
          range,
          mapped && isTextSelection(mapped)
            ? { anchor: mapped.anchor, focus: mapped.focus }
            : null
        );
        const kids = unc && rootHolding(after, unc);
        return unc && kids && rangeCoversContent(kids, unc, schema)
          ? unc
          : null;
      });

export const mapLiveRanges = <T>(
  ranges: ReadonlyArray<Range | null>,
  values: readonly T[],
  map: (range: Range, value: T | undefined) => Range | null
) => {
  let i = 0;
  return ranges.map((r) => {
    if (!r) return null;
    const val = values[i];
    i += 1;
    return map(r, val);
  });
};

export const mapStepRanges = (
  to: number,
  ranges: ReadonlyArray<Range | null>,
  mapRanges:
    | ((ctx: {
        readonly ranges: readonly Range[];
      }) => ReadonlyArray<Range | null>)
    | undefined,
  change: () => StructuralDocumentChange,
  after: DocumentValue,
  schema?: Pick<MigrationSchema, 'isVoid'>
): ReadonlyArray<Range | null> => {
  const live = ranges.filter((r): r is Range => r !== null);
  if (!live.length) return ranges;
  if (!mapRanges) return change().empty ? ranges : ranges.map(() => null);
  const mapped: unknown = mapRanges(
    Object.freeze({ ranges: Object.freeze(live) })
  );
  if (!Array.isArray(mapped) || mapped.length !== live.length) {
    throw new Error(
      `Document migration step ${to} mapRanges must return one range or null per range.`
    );
  }

  return mapLiveRanges(ranges, mapped, (r, v) =>
    uncrossedRange(
      r,
      readCoveringRange(v, after, `Document migration step ${to} range`, schema)
    )
  );
};

export const resolveSelection = (
  sel: MigrationStepSelection | undefined,
  doc: DocumentValue
): Selection | null | undefined => {
  if (sel !== 'start' && sel !== 'end') return sel;
  const edge = findEdgeText(doc.children, [], sel === 'end');
  if (!edge) return null;
  const pt = Object.freeze({ ...edge, path: Object.freeze(edge.path) });
  return toTextSelection({ anchor: pt, focus: pt });
};

export const streamForDocumentRoot = (
  doc: DocumentValue,
  schema: MigrationSchema,
  root: string | undefined,
  cache: Map<string, CommentRootStream | null>
): CommentRootStream | null => {
  const key = root ?? MAIN_ROOT_KEY;
  if (cache.has(key)) return cache.get(key) ?? null;
  const kids = rootChildrenOf(doc, key);
  const stream = kids
    ? buildCommentRootStream(kids, {
        isInline: (el) => schema.isInline(el),
        isOpaqueUnknown: (el) => schema.isOpaqueUnknownElement(el),
        isVoid: (el) => schema.isVoid(el),
      })
    : null;
  cache.set(key, stream);
  return stream;
};

export const encodeMigratedAnchors = (
  doc: DocumentValue,
  schema: MigrationSchema,
  ids: readonly string[],
  mappedRanges: ReadonlyArray<Range | null> | undefined,
  preserved: ReadonlyMap<string, CommentAnchor>
): Readonly<Record<string, CommentAnchor | null>> => {
  const out: Record<string, CommentAnchor | null> = Object.create(null);
  const revision = fingerprintEditorDocumentValue(doc);
  const streams = new Map<string, CommentRootStream | null>();
  ids.forEach((id, i) => {
    const mapped = mappedRanges?.[i] ?? null;
    if (!mapped) {
      out[id] = preserved.get(id) ?? null;
      return;
    }
    const root = selectionRoot(mapped);
    const stream = streamForDocumentRoot(doc, schema, root, streams);
    out[id] = stream
      ? encodeCommentAnchorFromStream(stream, mapped, { revision, root })
      : null;
  });
  return Object.freeze(out);
};
