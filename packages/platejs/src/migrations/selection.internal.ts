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
  validateProperty,
  type MigrationSchema,
} from './schema-plugins.internal';

export interface StructuralDocumentChange {
  readonly empty: boolean;
}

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
    for (const pt of [selection.anchor, selection.focus]) {
      const node = nodeAt({ children, type: '' }, pt.path);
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
      const [parentType, ...rest] = collectAncestorTypes(
        children,
        textSel.focus.path
      );
      for (const [k, v] of Object.entries(textSel.marks)) {
        const p = schema.property({
          ancestors: rest,
          key: k,
          placement: 'text',
          root: root === MAIN_ROOT_KEY ? null : root,
          type: parentType,
        });
        if (p) validateProperty(p, v, k, 'text');
        else if (schema.unknownPolicy === 'reject') {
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

export const computeDocumentChange = (
  before: DocumentValue,
  after: DocumentValue
): StructuralDocumentChange => ({
  empty: sameValue(
    {
      children: before.children,
      ...(before.roots && Object.keys(before.roots).length
        ? { roots: before.roots }
        : {}),
    },
    {
      children: after.children,
      ...(after.roots && Object.keys(after.roots).length
        ? { roots: after.roots }
        : {}),
    }
  ),
});

interface TextRun {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly text: string;
}

const collectRuns = (
  schema: MigrationSchema,
  nodes: readonly Descendant[],
  parent: Path = [],
  out: TextRun[] = [],
  cursor = { pos: 0 }
): TextRun[] => {
  let sawBlock = false;
  nodes.forEach((n, idx) => {
    const path = [...parent, idx];
    if (isTextNode(n)) {
      const start = cursor.pos;
      cursor.pos += n.text.length;
      out.push({ end: cursor.pos, path, start, text: n.text });
    } else if (isElementNode(n)) {
      if (!schema.isInline(n)) {
        if (sawBlock) cursor.pos += 1;
        sawBlock = true;
      }
      collectRuns(schema, n.children, path, out, cursor);
    }
  });
  return out;
};

const tryDirectPoint = (
  children: readonly Descendant[],
  path: Path,
  pt: Point
): Point | null => {
  const n = nodeAt({ children, type: '' }, path);
  return n && isTextNode(n)
    ? {
        ...(pt.root !== undefined ? { root: pt.root } : {}),
        offset: Math.min(pt.offset, n.text.length),
        path,
      }
    : null;
};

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
  const bKids = rootChildrenOf(before, root) ?? [];
  const aKids = rootChildrenOf(after, root) ?? [];
  const bLen = bKids.length;
  const aLen = aKids.length;
  let prefix = 0;
  while (
    prefix < bLen &&
    prefix < aLen &&
    sameValue(bKids[prefix], aKids[prefix])
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < bLen - prefix &&
    suffix < aLen - prefix &&
    sameValue(bKids[bLen - 1 - suffix], aKids[aLen - 1 - suffix])
  ) {
    suffix += 1;
  }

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
    return matches.length === 1
      ? matches[0]
      : oldIdx < aLen
        ? oldIdx
        : aLen > 0
          ? aLen - 1
          : null;
  };

  if (isRange(selection)) {
    const assoc = options?.association ?? 'backward';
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
      const candPath = [newTop, ...pt.path.slice(1)];
      if (oldBlock && newBlock && sameValue(oldBlock, newBlock)) {
        const direct = tryDirectPoint(aKids, candPath, pt);
        if (direct) return direct;
      }
      if (!oldBlock || !newBlock) return null;
      const runsOf = (blk: Descendant, idx: number): TextRun[] =>
        isElementNode(blk)
          ? collectRuns(schema, blk.children, [idx])
          : [{ end: blk.text.length, path: [idx], start: 0, text: blk.text }];
      const oldRuns = runsOf(oldBlock, pt.path[0]);
      const oldRun = oldRuns.find((r) => pathEquals(r.path, pt.path));
      const newRuns = runsOf(newBlock, newTop);
      if (!newRuns.length) return null;
      if (!oldRun) {
        const direct = tryDirectPoint(aKids, candPath, pt);
        if (direct) return direct;
      }
      const stream = (runs: readonly TextRun[]) => {
        let t = '';
        for (const r of runs) {
          if (r.start > t.length) t += '\n'.repeat(r.start - t.length);
          t += r.text;
        }
        return t;
      };
      const oldText = stream(oldRuns);
      const newText = stream(newRuns);
      const rawOff = oldRun ? oldRun.start + pt.offset : pt.offset;
      let target = rawOff;
      if (oldText !== newText) {
        let cp = 0;
        const maxP = Math.min(oldText.length, newText.length);
        while (cp < maxP && oldText.charCodeAt(cp) === newText.charCodeAt(cp)) {
          cp += 1;
        }
        let cs = 0;
        const maxS = Math.min(oldText.length - cp, newText.length - cp);
        while (
          cs < maxS &&
          oldText.charCodeAt(oldText.length - 1 - cs) ===
            newText.charCodeAt(newText.length - 1 - cs)
        ) {
          cs += 1;
        }
        const oldS = oldText.length - cs;
        const newS = newText.length - cs;
        target =
          rawOff <= cp
            ? rawOff
            : rawOff >= oldS
              ? newS + (rawOff - oldS)
              : role === 'start' && assoc === 'inward'
                ? cp
                : Math.min(rawOff, newS);
      }
      const preferNext =
        role === 'start' ||
        (role === 'point' &&
          assoc === 'inward' &&
          oldRun !== undefined &&
          pt.offset === 0 &&
          oldRun.text.length > 0);
      for (const r of newRuns) {
        if (preferNext ? target < r.end : target <= r.end) {
          return {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: Math.max(0, target - r.start),
            path: r.path,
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
  let node: Descendant | undefined;
  let nodes = children;
  for (const idx of path) {
    node = nodes[idx];
    if (!node) return undefined;
    nodes = isElementNode(node) ? node.children : [];
  }
  return node && isTextNode(node) ? node : undefined;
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
      doc,
      selectionRoot(sel) ?? 'main'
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
    after,
    selectionRoot(sel) ?? 'main',
    { association: 'backward', preferPositionMapping: true }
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
          !pathIsAncestor(p, start.path) &&
          !pathIsAncestor(p, end.path) &&
          !pathEquals(p, start.path) &&
          !pathEquals(p, end.path)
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
          after,
          selectionRoot(range) ?? 'main',
          { association: 'backward', preferPositionMapping: true }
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
  const visit = (
    nodes: readonly unknown[],
    parent: readonly number[]
  ): Point | null => {
    for (let k = 0; k < nodes.length; k++) {
      const idx = sel === 'start' ? k : nodes.length - 1 - k;
      const n = nodes[idx] as Record<string, unknown> | undefined;
      if (!n || typeof n !== 'object') continue;
      const path = [...parent, idx];
      if (typeof n.text === 'string') {
        return Object.freeze({
          offset: sel === 'start' ? 0 : n.text.length,
          path: Object.freeze(path),
        });
      }
      if (isElementNode(n)) {
        const pt = visit(n.children, path);
        if (pt) return pt;
      }
    }
    return null;
  };
  const pt = visit(doc.children, []);
  return pt ? toTextSelection({ anchor: pt, focus: pt }) : null;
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
