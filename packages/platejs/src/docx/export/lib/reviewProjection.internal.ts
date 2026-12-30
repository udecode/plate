import {
  type DocumentJSON,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  type Point,
  type Span,
  type TextNode,
} from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import {
  coalesceTextRuns,
  type DocxRunMarks,
  type DocxTarget,
  hasMarkOrPlugin,
  nodeWidth,
} from '../../internal/docxCodec';
import {
  DOCX_REVIEW_RECORD_COLLECTION,
  type DocxComment,
  type DocxReviewOp,
  type DocxReviewProposalRecord,
} from '../../internal/types';
import { cloneJson } from '../../internal/units';

const FONT_SCALE: Record<string, number> = { em: 12, pt: 1, px: 0.75, rem: 12 };
const BOOL_MARK_KEYS = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
  'kbd',
] as const;

const parseFontSizePt = (raw: string): number | undefined => {
  const m = /^(\d+(?:\.\d+)?)\s*(pt|px|rem|em)?$/.exec(
    raw.trim().toLowerCase()
  );
  const num = m ? Number.parseFloat(m[1]) : Number.NaN;
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const scale = m?.[2] ? FONT_SCALE[m[2]] : 1;
  return scale === 1 ? num : Math.round(num * scale * 100) / 100;
};

export const extractRunMarks = (node: TextNode | ElementNode): DocxRunMarks => {
  const m: { -readonly [K in keyof DocxRunMarks]?: DocxRunMarks[K] } = {};
  for (const k of BOOL_MARK_KEYS) if (node[k] === true) m[k] = true;
  if (node.highlight === true || typeof node.highlight === 'string') {
    m.highlight = node.highlight;
  }
  for (const k of ['color', 'backgroundColor', 'fontFamily'] as const) {
    const v = node[k];
    if (typeof v === 'string' && v.trim()) m[k] = v;
  }
  const pt =
    typeof node.fontSize === 'string'
      ? parseFontSizePt(node.fontSize)
      : typeof node.fontSize === 'number' &&
          Number.isFinite(node.fontSize) &&
          node.fontSize > 0
        ? node.fontSize
        : undefined;
  if (pt !== undefined) m.fontSizePt = pt;
  if (node.script === 'sub' || node.script === 'sup') m.script = node.script;
  else if (node.sub === true || node.subscript === true) m.script = 'sub';
  else if (node.sup === true || node.superscript === true) m.script = 'sup';
  return m;
};

export const stripReviewRecords = (doc: DocumentJSON): DocumentJSON => {
  if (!doc.records?.[DOCX_REVIEW_RECORD_COLLECTION]) return doc;
  const next = Object.fromEntries(
    Object.entries(doc.records).filter(
      ([k]) => k !== DOCX_REVIEW_RECORD_COLLECTION
    )
  );
  return {
    children: doc.children,
    ...(doc.roots ? { roots: doc.roots } : {}),
    ...(doc.meta ? { meta: doc.meta } : {}),
    ...(Object.keys(next).length > 0 ? { records: next } : {}),
  };
};

export const makePoint = (
  pos: number,
  rootName: string,
  assoc: -1 | 1
): Point =>
  rootName === 'main' ? { assoc, pos } : { assoc, pos, root: rootName };

const textWithPreviousMarks = (
  text: string,
  previous: Readonly<Record<string, Json>>,
  target: DocxTarget
): TextNode => {
  const out: Record<string, Json> = { text };
  for (const k of [...BOOL_MARK_KEYS, 'highlight'] as const) {
    const v = previous[k];
    if (
      (v === true || (k === 'highlight' && typeof v === 'string')) &&
      hasMarkOrPlugin(target, k)
    ) {
      out[k] = v;
    }
  }
  if (
    typeof previous.color === 'string' &&
    hasMarkOrPlugin(target, 'color', 'fontColor')
  ) {
    out.color = previous.color;
  }
  if (
    typeof previous.backgroundColor === 'string' &&
    hasMarkOrPlugin(target, 'backgroundColor', 'fontBackgroundColor')
  ) {
    out.backgroundColor = previous.backgroundColor;
  }
  if (
    typeof previous.fontFamily === 'string' &&
    hasMarkOrPlugin(target, 'fontFamily')
  ) {
    out.fontFamily = previous.fontFamily;
  }
  if (hasMarkOrPlugin(target, 'fontSize')) {
    if (typeof previous.fontSize === 'string') out.fontSize = previous.fontSize;
    else if (
      typeof previous.fontSizePt === 'number' &&
      Number.isFinite(previous.fontSizePt) &&
      previous.fontSizePt > 0
    ) {
      out.fontSize = `${previous.fontSizePt}pt`;
    }
  }
  const script =
    previous.script === 'sub' || previous.script === 'sup'
      ? previous.script
      : previous.sub === true || previous.subscript === true
        ? 'sub'
        : previous.sup === true || previous.superscript === true
          ? 'sup'
          : undefined;
  if (script) {
    if (hasMarkOrPlugin(target, 'script')) out.script = script;
    else if (script === 'sub' && hasMarkOrPlugin(target, 'sub', 'subscript')) {
      out.sub = true;
    } else if (
      script === 'sup' &&
      hasMarkOrPlugin(target, 'sup', 'superscript')
    ) {
      out.sup = true;
    }
  }
  return out as TextNode;
};

const applyFormatToRange = (
  nodes: readonly NodeJSON[],
  target: DocxTarget,
  from: number,
  to: number,
  previous: Readonly<Record<string, Json>>,
  baseOffset: number
): NodeJSON[] => {
  const out: NodeJSON[] = [];
  let cursor = baseOffset;
  for (const node of nodes) {
    const w = nodeWidth(target.schema, node);
    const end = cursor + w;
    if (end <= from || cursor >= to) {
      out.push(node);
    } else if (isTextNode(node)) {
      const s = Math.max(0, from - cursor);
      const e = Math.min(node.text.length, to - cursor);
      if (s > 0) out.push({ ...node, text: node.text.slice(0, s) });
      if (e > s) {
        out.push(
          textWithPreviousMarks(node.text.slice(s, e), previous, target)
        );
      }
      if (e < node.text.length) out.push({ ...node, text: node.text.slice(e) });
    } else if (isElementNode(node)) {
      out.push({
        ...node,
        children: applyFormatToRange(
          node.children,
          target,
          from,
          to,
          previous,
          cursor + 1
        ),
      });
    }
    cursor = end;
  }
  return out;
};

const applyBlockPropsAt = (
  nodes: readonly NodeJSON[],
  target: DocxTarget,
  atPos: number,
  previous: Readonly<Record<string, Json>>,
  baseOffset: number
): NodeJSON[] => {
  let cursor = baseOffset;
  return nodes.map((node) => {
    const w = nodeWidth(target.schema, node);
    const start = cursor;
    cursor += w;
    if (!isElementNode(node)) return node;
    if (start === atPos) {
      const next: Record<string, Json | undefined> = { ...node };
      if (typeof previous.textAlign === 'string') {
        next.textAlign = previous.textAlign;
      } else if (Object.hasOwn(previous, 'textAlign')) {
        delete next.textAlign;
      }
      if (typeof previous.style === 'string') {
        const m = /^Heading([1-6])$/.exec(previous.style);
        if (m) {
          next.type = target.schema.nodes.has(`h${m[1]}`)
            ? `h${m[1]}`
            : target.schema.nodes.has('heading')
              ? 'heading'
              : node.type;
          if (next.type === 'heading') next.level = Number(m[1]);
        } else if (previous.style === 'Normal') {
          next.type = target.defaultBlockType;
          delete next.level;
        }
      }
      return next as NodeJSON;
    }
    if (atPos > start && atPos < start + w) {
      return {
        ...node,
        children: applyBlockPropsAt(
          node.children,
          target,
          atPos,
          previous,
          start + 1
        ),
      };
    }
    return node;
  });
};

const sliceTextNodeRange = (
  nodes: readonly NodeJSON[],
  target: DocxTarget,
  from: number,
  to: number,
  baseOffset: number,
  replaceWith: readonly NodeJSON[] | null
): NodeJSON[] => {
  const out: NodeJSON[] = [];
  let cursor = baseOffset;
  let inserted = false;
  for (const node of nodes) {
    const w = nodeWidth(target.schema, node);
    const end = cursor + w;
    if (end <= from || cursor >= to) {
      if (replaceWith && !inserted && from === to && from === cursor) {
        out.push(...replaceWith);
        inserted = true;
      }
      out.push(node);
    } else if (isTextNode(node)) {
      const s = Math.max(0, from - cursor);
      const e = Math.min(node.text.length, to - cursor);
      if (s > 0) out.push({ ...node, text: node.text.slice(0, s) });
      if (replaceWith && !inserted) {
        out.push(...replaceWith);
        inserted = true;
      }
      if (e < node.text.length) out.push({ ...node, text: node.text.slice(e) });
    } else if (isElementNode(node)) {
      if (from <= cursor && to >= end) {
        if (replaceWith && !inserted) {
          out.push(...replaceWith);
          inserted = true;
        }
      } else {
        const nextChildren = sliceTextNodeRange(
          node.children,
          target,
          from,
          to,
          cursor + 1,
          replaceWith
        );
        out.push({
          ...node,
          children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
        });
      }
    }
    cursor = end;
  }
  if (replaceWith && !inserted && from === to && from === cursor) {
    out.push(...replaceWith);
  }
  return out;
};

const findElementPathAndEnd = (
  nodes: readonly NodeJSON[],
  target: DocxTarget,
  atPos: number,
  baseOffset: number,
  prefix: readonly number[] = []
): Readonly<{ end: number; path: readonly number[] }> | null => {
  let cursor = baseOffset;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const w = nodeWidth(target.schema, node);
    if (isElementNode(node)) {
      if (cursor === atPos) return { end: cursor + w, path: [...prefix, i] };
      if (atPos > cursor && atPos < cursor + w) {
        const inner = findElementPathAndEnd(
          node.children,
          target,
          atPos,
          cursor + 1,
          [...prefix, i]
        );
        if (inner) return inner;
      }
    }
    cursor += w;
  }
  return null;
};

const mergeSiblingAtPath = (
  nodes: readonly NodeJSON[],
  path: readonly number[]
): NodeJSON[] => {
  if (path.length === 0) return [...nodes];
  const [idx, ...rest] = path;
  if (rest.length === 0) {
    if (
      idx < 0 ||
      idx + 1 >= nodes.length ||
      !isElementNode(nodes[idx]) ||
      !isElementNode(nodes[idx + 1])
    ) {
      return [...nodes];
    }
    const first = nodes[idx];
    const second = nodes[idx + 1] as ElementNode;
    return [
      ...nodes.slice(0, idx),
      {
        ...first,
        children: coalesceTextRuns([...first.children, ...second.children]),
      },
      ...nodes.slice(idx + 2),
    ];
  }
  return nodes.map((n, i) =>
    i === idx && isElementNode(n)
      ? { ...n, children: mergeSiblingAtPath(n.children, rest) }
      : n
  );
};

export const mergeIntervals = (
  spans: ReadonlyArray<readonly [number, number]>,
  splitAt?: ReadonlySet<number>
): Array<readonly [number, number]> => {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Array<readonly [number, number]> = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = out.at(-1);
    const cur = sorted[i];
    if (
      prev &&
      (cur[0] < prev[1] || (cur[0] === prev[1] && !splitAt?.has(prev[1])))
    ) {
      out[out.length - 1] = [prev[0], Math.max(prev[1], cur[1])];
    } else {
      out.push(cur);
    }
  }
  return out;
};

export const subtractIntervals = (
  start: number,
  end: number,
  excluded: ReadonlyArray<readonly [number, number]>
): Array<readonly [number, number]> => {
  let segments: Array<readonly [number, number]> = [[start, end]];
  for (const [exFrom, exTo] of excluded) {
    const next: Array<readonly [number, number]> = [];
    for (const [s, e] of segments) {
      if (exTo <= s || exFrom >= e) {
        next.push([s, e]);
      } else {
        if (exFrom > s) next.push([s, exFrom]);
        if (exTo < e) next.push([exTo, e]);
      }
    }
    segments = next;
    if (segments.length === 0) break;
  }
  return segments;
};

export type RootProjectionMap = Readonly<{
  deletedWidths: ReadonlyArray<readonly [number, number]>;
  mergeBoundaries: readonly number[];
  removedInserts: ReadonlyArray<readonly [number, number]>;
}>;

const projectRootNodes = (
  rawNodes: readonly NodeJSON[],
  target: DocxTarget,
  projection: 'accepted' | 'proposed',
  ops: readonly DocxReviewOp[]
): Readonly<{ map: RootProjectionMap; nodes: NodeJSON[] }> => {
  let nodes = cloneJson(rawNodes) as NodeJSON[];
  const mergeTargets: Array<
    Readonly<{ end: number; path: readonly number[] }>
  > = [];
  const targetMode = projection === 'accepted' ? 'split' : 'join';
  for (const op of ops) {
    if (op.kind === 'paragraphBreak' && op.mode === targetMode) {
      const found = findElementPathAndEnd(nodes, target, op.at, 0);
      if (found) mergeTargets.push(found);
    }
  }

  let removedInserts: Array<readonly [number, number]> = [];
  const deletedWidths: Array<readonly [number, number]> = [];

  if (projection === 'accepted') {
    for (const op of ops) {
      if (op.kind === 'format' && op.to > op.from) {
        nodes = applyFormatToRange(
          nodes,
          target,
          op.from,
          op.to,
          op.previous,
          0
        );
      }
    }
    for (const op of ops) {
      if (op.kind === 'blockProps') {
        nodes = applyBlockPropsAt(nodes, target, op.at, op.previous, 0);
      }
    }

    const rawInserts = ops
      .filter(
        (op): op is Extract<DocxReviewOp, { kind: 'insert' }> =>
          op.kind === 'insert' && op.to > op.from
      )
      .map((op) => [op.from, op.to] as const);

    const deletesByPos = new Map<number, NodeJSON[]>();
    for (const op of ops) {
      if (op.kind !== 'delete' || op.nodes.length === 0) continue;
      if (rawInserts.some(([s, e]) => s < op.at && op.at < e)) continue;
      const existing = deletesByPos.get(op.at);
      if (existing) existing.push(...(cloneJson(op.nodes) as NodeJSON[]));
      else deletesByPos.set(op.at, cloneJson(op.nodes) as NodeJSON[]);
    }

    removedInserts = mergeIntervals(rawInserts, new Set(deletesByPos.keys()));

    const insertByStart = new Map<number, number>();
    for (const [s, e] of removedInserts) insertByStart.set(s, e);
    for (const [at, delNodes] of deletesByPos) {
      const w = delNodes.reduce(
        (sum, n) => sum + nodeWidth(target.schema, n),
        0
      );
      if (w > 0) deletedWidths.push([at, w]);
    }

    const positions = [
      ...new Set([...insertByStart.keys(), ...deletesByPos.keys()]),
    ].sort((a, b) => b - a);
    for (const pos of positions) {
      const insEnd = insertByStart.get(pos);
      if (insEnd !== undefined) {
        nodes = sliceTextNodeRange(nodes, target, pos, insEnd, 0, []);
      }
      const delNodes = deletesByPos.get(pos);
      if (delNodes?.length) {
        nodes = sliceTextNodeRange(nodes, target, pos, pos, 0, delNodes);
      }
    }
    nodes = coalesceTextRuns(nodes);
  }

  mergeTargets.sort((a, b) => {
    const len = Math.min(a.path.length, b.path.length);
    for (let i = 0; i < len; i += 1) {
      if (a.path[i] !== b.path[i]) return b.path[i] - a.path[i];
    }
    return b.path.length - a.path.length;
  });
  for (const m of mergeTargets) {
    nodes = mergeSiblingAtPath(nodes, m.path);
  }

  return {
    map: {
      deletedWidths,
      mergeBoundaries: mergeTargets.map((m) => m.end),
      removedInserts,
    },
    nodes: nodes.length > 0 ? nodes : (cloneJson(rawNodes) as NodeJSON[]),
  };
};

export const remapSpanWithMap = (
  range: Span,
  map: RootProjectionMap,
  rootName: string
): Span | null => {
  const cStart = Math.min(range.anchor.pos, range.focus.pos);
  const cEnd = Math.max(range.anchor.pos, range.focus.pos);

  const shiftPos = (p: number, side: 'end' | 'start'): number => {
    let delta = 0;
    for (const [s, e] of map.removedInserts) {
      if (e <= p) delta -= e - s;
      else if (s < p) delta -= p - s;
    }
    for (const [delAt, delW] of map.deletedWidths) {
      if (delAt < p || (delAt === p && side === 'start')) delta += delW;
    }
    for (const boundaryEnd of map.mergeBoundaries) {
      if (p >= boundaryEnd + 1) delta -= 2;
      else if (p === boundaryEnd) delta -= 1;
    }
    return Math.max(0, p + delta);
  };

  if (cStart === cEnd) {
    if (map.removedInserts.some(([s, e]) => s < cStart && cStart < e)) {
      return null;
    }
    const mapped = shiftPos(cStart, 'start');
    return {
      anchor: makePoint(mapped, rootName, 1),
      focus: makePoint(mapped, rootName, 1),
    };
  }

  const surviving = subtractIntervals(cStart, cEnd, map.removedInserts);
  const lastSurviving = surviving.at(-1);
  if (!lastSurviving) return null;
  const s = shiftPos(surviving[0][0], 'start');
  const e = shiftPos(lastSurviving[1], 'end');
  return {
    anchor: makePoint(s, rootName, 1),
    focus: makePoint(Math.max(s, e), rootName, e > s ? -1 : 1),
  };
};

export const filterAndRemapComments = (
  comments: readonly DocxComment[],
  remap: (range: Span, rootName: string) => Span | null
): readonly DocxComment[] => {
  if (comments.length === 0) return comments;
  const omittedIds = new Set<string>();
  const prelim: Array<Readonly<{ comment: DocxComment; omitted: boolean }>> =
    [];

  for (const c of comments) {
    if (!c.target?.range) {
      prelim.push({ comment: c, omitted: false });
      continue;
    }
    const rootName = selectionRoot(c.target.range) ?? 'main';
    const nextRange = remap(c.target.range, rootName);
    if (!nextRange) {
      omittedIds.add(c.id);
      prelim.push({ comment: c, omitted: true });
    } else {
      prelim.push({
        comment: Object.freeze({
          ...c,
          target: Object.freeze({ range: nextRange }),
        }),
        omitted: false,
      });
    }
  }

  const parentById = new Map(comments.map((c) => [c.id, c.parentId]));
  const isOmitted = (id: string): boolean => {
    let cur: string | null | undefined = id;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (omittedIds.has(cur)) return true;
      seen.add(cur);
      cur = parentById.get(cur);
    }
    return false;
  };

  return Object.freeze(
    prelim
      .filter((entry) => !entry.omitted && !isOmitted(entry.comment.id))
      .map((entry) => entry.comment)
  );
};

export const applyProposalProjection = (
  doc: DocumentJSON,
  target: DocxTarget,
  projection: 'accepted' | 'proposed',
  proposals: readonly DocxReviewProposalRecord[]
): Readonly<{
  document: DocumentJSON;
  mapsByRoot: ReadonlyMap<string, RootProjectionMap>;
}> => {
  if (proposals.length === 0) {
    return { document: stripReviewRecords(doc), mapsByRoot: new Map() };
  }
  const opsByRoot = new Map<string, DocxReviewOp[]>();
  for (const p of proposals) {
    for (const op of p.ops) {
      const r = op.root ?? 'main';
      const list = opsByRoot.get(r);
      if (list) list.push(op);
      else opsByRoot.set(r, [op]);
    }
  }

  const mapsByRoot = new Map<string, RootProjectionMap>();
  const mainOps = opsByRoot.get('main') ?? [];
  const mainRes =
    mainOps.length > 0
      ? projectRootNodes(doc.children, target, projection, mainOps)
      : {
          map: { deletedWidths: [], mergeBoundaries: [], removedInserts: [] },
          nodes: doc.children as NodeJSON[],
        };
  mapsByRoot.set('main', mainRes.map);

  let nextRoots = doc.roots;
  if (doc.roots) {
    const outRoots: Record<string, readonly NodeJSON[]> = {};
    let changed = false;
    for (const [k, v] of Object.entries(doc.roots)) {
      const rOps = opsByRoot.get(k);
      if (rOps?.length) {
        const res = projectRootNodes(v, target, projection, rOps);
        mapsByRoot.set(k, res.map);
        outRoots[k] = res.nodes;
        changed = true;
      } else {
        outRoots[k] = v;
      }
    }
    if (changed) nextRoots = outRoots;
  }

  return {
    document: stripReviewRecords({
      ...doc,
      children: mainRes.nodes,
      ...(nextRoots ? { roots: nextRoots } : {}),
    }),
    mapsByRoot,
  };
};
