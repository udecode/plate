import {
  type Doc,
  type DocumentJSON,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Json,
  type Mapping,
  type NodeJSON,
  type Slice,
  type Span,
  type TextNode,
  valueOf,
} from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import type {
  DocxCellPropertyRevision,
  DocxCellRevision,
  DocxInline,
  DocxParagraphBreakRevision,
  DocxReviewRun,
  DocxRevision,
  DocxRowPropertyRevision,
  DocxRowRevision,
  DocxRunMarks,
  DocxTableGridRevision,
  DocxTablePropertyRevision,
  DocxTarget,
} from '../../internal/docxCodec';
import { reviewOf } from '../../internal/review';
import { filterAuthoredReviewRecords } from '../../internal/reviewPart';
import { toDocxCellBorders } from '../../internal/tableBorders';
import {
  DOCX_REVIEW_RECORD_COLLECTION,
  type DocxComment,
  type DocxDiagnostic,
  type DocxReviewOp,
  type DocxReviewProposalRecord,
} from '../../internal/types';
import { deepEqual, isRecord } from '../../internal/units';
import {
  applyProposalProjection,
  extractRunMarks,
  filterAndRemapComments,
  makePoint,
  mergeIntervals,
  remapSpanWithMap,
  stripReviewRecords,
  subtractIntervals,
} from './reviewProjection.internal';

type ReviewInsertionSpan = Readonly<{
  from: number;
  revision: DocxRevision;
  to: number;
}>;
type ReviewFormatSpan = Readonly<{
  from: number;
  previous: DocxRunMarks;
  revision: DocxRevision;
  to: number;
}>;
type ReviewDeletionPoint = Readonly<{
  at: number;
  nodes: readonly NodeJSON[];
  revision: DocxRevision;
}>;
type ReviewBlockPropsChange = Readonly<{
  at: number;
  previous: Readonly<Record<string, Json>>;
  revision: DocxRevision;
}>;

export type ExportReviewPlan = Readonly<{
  blockPropsByKey: ReadonlyMap<string, ReviewBlockPropsChange>;
  cellPropByKey: ReadonlyMap<string, DocxCellPropertyRevision>;
  cellRevByKey: ReadonlyMap<string, DocxCellRevision>;
  deletionsByKey: ReadonlyMap<string, readonly ReviewDeletionPoint[]>;
  deletionsByRoot: ReadonlyMap<string, readonly ReviewDeletionPoint[]>;
  diagnostics: readonly DocxDiagnostic[];
  formatsByRoot: ReadonlyMap<string, readonly ReviewFormatSpan[]>;
  insertionsByRoot: ReadonlyMap<string, readonly ReviewInsertionSpan[]>;
  paragraphBreakByKey: ReadonlyMap<string, DocxParagraphBreakRevision>;
  proposals: readonly DocxReviewProposalRecord[];
  reviewRecords?: NonNullable<DocumentJSON['records']>;
  rowPropByKey: ReadonlyMap<string, DocxRowPropertyRevision>;
  rowRevByKey: ReadonlyMap<string, DocxRowRevision>;
  tableGridByKey: ReadonlyMap<string, DocxTableGridRevision>;
  tablePropByKey: ReadonlyMap<string, DocxTablePropertyRevision>;
}>;

const LOSSY_PROJECTION_DIAGS: readonly DocxDiagnostic[] = Object.freeze([
  Object.freeze({
    code: 'authored-lossy-projection',
    message:
      'Pending review changes were resolved by the requested projection.',
    severity: 'warning',
  }),
]);

export const posKey = (root: string | undefined, pos: number): string =>
  `${root ?? 'main'}\0${pos}`;

export const tableCellKey = (
  root: string | undefined,
  tablePos: number,
  rowIndex: number,
  cellIndex?: number
): string =>
  cellIndex === undefined
    ? `${root ?? 'main'}\0${tablePos}\0${rowIndex}`
    : `${root ?? 'main'}\0${tablePos}\0${rowIndex}\0${cellIndex}`;

const readReviewProposalRecords = (
  doc: DocumentJSON
): readonly DocxReviewProposalRecord[] => {
  const raw = doc.records?.[DOCX_REVIEW_RECORD_COLLECTION];
  if (!isRecord(raw)) return [];
  const entries = Object.entries(raw).flatMap(([id, entry], index) =>
    isRecord(entry) && Array.isArray(entry.ops)
      ? [
          {
            index,
            order:
              typeof entry.order === 'number'
                ? entry.order
                : Number.MAX_SAFE_INTEGER,
            record: {
              author:
                typeof entry.author === 'string' ? entry.author : 'Unknown',
              createdAt:
                typeof entry.createdAt === 'number' ? entry.createdAt : 0,
              id: typeof entry.id === 'string' ? entry.id : id,
              ops: entry.ops as readonly DocxReviewOp[],
              ...(typeof entry.order === 'number'
                ? { order: entry.order }
                : {}),
            } satisfies DocxReviewProposalRecord,
          },
        ]
      : []
  );
  entries.sort((a, b) => a.order - b.order || a.index - b.index);
  return entries.map((e) => e.record);
};

const unwrapSliceNodes = (slice: Slice): readonly NodeJSON[] => {
  let depth = Math.min(slice.openStart, slice.openEnd);
  let cur: readonly NodeJSON[] = slice.value.children;
  while (depth > 0 && cur.length === 1 && isElementNode(cur[0])) {
    cur = cur[0].children;
    depth -= 1;
  }
  return cur;
};

const collectTextLeaves = (nodes: readonly NodeJSON[]): TextNode[] => {
  const out: TextNode[] = [];
  for (const n of nodes) {
    if (isTextNode(n)) out.push(n);
    else if (isElementNode(n)) out.push(...collectTextLeaves(n.children));
  }
  return out;
};

const diffTextRunFormats = (
  baseDoc: Doc,
  proposedDoc: Doc,
  baseSpan: Span,
  propSpan: Span,
  root: string | undefined
): DocxReviewOp[] => {
  const bLeaves = collectTextLeaves(baseDoc.slice(baseSpan).value.children);
  const pLeaves = collectTextLeaves(proposedDoc.slice(propSpan).value.children);
  const pStart = Math.min(propSpan.anchor.pos, propSpan.focus.pos);
  const ops: DocxReviewOp[] = [];
  let bi = 0;
  let bo = 0;
  let pi = 0;
  let po = 0;
  let offset = 0;

  while (bi < bLeaves.length && pi < pLeaves.length) {
    const bLeaf = bLeaves[bi];
    const pLeaf = pLeaves[pi];
    const take = Math.min(bLeaf.text.length - bo, pLeaf.text.length - po);
    if (take > 0) {
      const bMarks = extractRunMarks(bLeaf);
      const pMarks = extractRunMarks(pLeaf);
      if (!deepEqual(bMarks, pMarks)) {
        ops.push({
          from: pStart + offset,
          kind: 'format',
          previous: bMarks,
          ...(root ? { root } : {}),
          to: pStart + offset + take,
        });
      }
      offset += take;
    }
    bo += take;
    po += take;
    if (bo >= bLeaf.text.length) {
      bi += 1;
      bo = 0;
    }
    if (po >= pLeaf.text.length) {
      pi += 1;
      po = 0;
    }
  }
  return ops;
};

const isParagraphJoinSlice = (slice: Slice): boolean =>
  slice.openStart >= 1 &&
  slice.openEnd >= 1 &&
  slice.value.children.length === 2 &&
  slice.value.children.every(
    (c) =>
      isElementNode(c) &&
      c.children.every((k) => isTextNode(k) && k.text.length === 0)
  );

const isPureParagraphSplitSpan = (
  doc: Doc,
  from: number,
  to: number,
  root: string | undefined
): number | undefined => {
  if (to - from !== 2) return undefined;
  const b0 = doc.resolve(
    root ? { assoc: -1, pos: from, root } : { assoc: -1, pos: from }
  )[0];
  const a0 = doc.resolve(
    root ? { assoc: 1, pos: to, root } : { assoc: 1, pos: to }
  )[0];
  return b0 && a0 && b0.key !== a0.key && a0.start === to
    ? b0.start - 1
    : undefined;
};

const TABLE_TYPES_RE = /^(?:table)$/i;
const ROW_TYPES_RE = /^(?:tableRow|tr)$/i;
const CELL_TYPES_RE = /^(?:tableCell|td|th|tableHeader)$/i;

const numArr = (v: unknown): readonly number[] | undefined =>
  Array.isArray(v) && v.every((n) => typeof n === 'number' && n > 0)
    ? (v as readonly number[])
    : undefined;

const posNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;

const docHasTable = (doc: DocumentJSON): boolean => {
  const walk = (nodes: readonly NodeJSON[]): boolean =>
    nodes.some(
      (n) =>
        isElementNode(n) && (TABLE_TYPES_RE.test(n.type) || walk(n.children))
    );
  if (walk(doc.children)) return true;
  if (doc.roots) {
    for (const nodes of Object.values(doc.roots)) {
      if (walk(nodes)) return true;
    }
  }
  return false;
};

const diffTablePropsBetweenDocs = (
  beforeDoc: Doc,
  afterDoc: Doc,
  proposedDoc: Doc,
  isVoid: (type: string) => boolean
): DocxReviewOp[] => {
  const ops: DocxReviewOp[] = [];
  const beforeJson = beforeDoc.toJSON();
  const afterJson = afterDoc.toJSON();
  const propJson = proposedDoc.toJSON();

  const widthOfJson = (n: NodeJSON): number =>
    isElementNode(n)
      ? isVoid(n.type)
        ? 1
        : n.children.reduce((s, c) => s + widthOfJson(c), 2)
      : n.text.length;

  const diffRoot = (
    bNodes: readonly NodeJSON[],
    aNodes: readonly NodeJSON[],
    pNodes: readonly NodeJSON[],
    root: string | undefined
  ) => {
    const rootProp = root && root !== 'main' ? { root } : {};
    const collectTables = (nodes: readonly NodeJSON[]) => {
      const out: Array<{ node: ElementNode; pos: number }> = [];
      let cursor = 0;
      for (const n of nodes) {
        if (isElementNode(n) && TABLE_TYPES_RE.test(n.type)) {
          out.push({ node: n, pos: cursor });
        }
        cursor += widthOfJson(n);
      }
      return out;
    };
    const bTables = collectTables(bNodes);
    const aTables = collectTables(aNodes);
    const pTables = collectTables(pNodes);
    const count = Math.min(bTables.length, aTables.length, pTables.length);

    for (let t = 0; t < count; t += 1) {
      const bRec = bTables[t].node as Record<string, unknown>;
      const aRec = aTables[t].node as Record<string, unknown>;
      const tablePos = pTables[t].pos;

      const bWidths = numArr(bRec.columnWidths) ?? numArr(bRec.colSizes);
      const aWidths = numArr(aRec.columnWidths) ?? numArr(aRec.colSizes);
      const widthsChanged = !deepEqual(bWidths, aWidths);
      const bMargin = posNum(bRec.marginLeft);
      const aMargin = posNum(aRec.marginLeft);
      const marginChanged = bMargin !== aMargin;
      if (widthsChanged) {
        ops.push({
          at: tablePos,
          change: 'grid',
          kind: 'table',
          ...(bWidths ? { previous: { columnWidthsPx: [...bWidths] } } : {}),
          ...rootProp,
        });
      }
      if (marginChanged || widthsChanged) {
        const prev: Record<string, Json> = {};
        if (bMargin !== undefined) prev.marginLeftPx = bMargin;
        if (bWidths) prev.columnWidthsPx = [...bWidths];
        ops.push({
          at: tablePos,
          change: 'table-props',
          kind: 'table',
          ...(Object.keys(prev).length > 0 ? { previous: prev } : {}),
          ...rootProp,
        });
      }

      const bRows = bTables[t].node.children.filter(
        (c): c is ElementNode => isElementNode(c) && ROW_TYPES_RE.test(c.type)
      );
      const aRows = aTables[t].node.children.filter(
        (c): c is ElementNode => isElementNode(c) && ROW_TYPES_RE.test(c.type)
      );
      const rowCount = Math.min(bRows.length, aRows.length);
      for (let r = 0; r < rowCount; r += 1) {
        const br = bRows[r] as Record<string, unknown>;
        const ar = aRows[r] as Record<string, unknown>;
        const bH = posNum(br.height) ?? posNum(br.size);
        const aH = posNum(ar.height) ?? posNum(ar.size);
        if (bH !== aH) {
          ops.push({
            at: tablePos,
            change: 'row-props',
            kind: 'table',
            ...(bH !== undefined ? { previous: { minHeightPx: bH } } : {}),
            ...rootProp,
            rowIndex: r,
          });
        }

        const bCells = bRows[r].children.filter(
          (c): c is ElementNode =>
            isElementNode(c) && CELL_TYPES_RE.test(c.type)
        );
        const aCells = aRows[r].children.filter(
          (c): c is ElementNode =>
            isElementNode(c) && CELL_TYPES_RE.test(c.type)
        );
        const cellCount = Math.min(bCells.length, aCells.length);
        for (let c = 0; c < cellCount; c += 1) {
          const bc = bCells[c] as Record<string, unknown>;
          const ac = aCells[c] as Record<string, unknown>;
          const bBg =
            typeof bc.backgroundColor === 'string'
              ? bc.backgroundColor
              : typeof bc.background === 'string'
                ? bc.background
                : undefined;
          const aBg =
            typeof ac.backgroundColor === 'string'
              ? ac.backgroundColor
              : typeof ac.background === 'string'
                ? ac.background
                : undefined;
          const bVa =
            typeof bc.verticalAlign === 'string' ? bc.verticalAlign : undefined;
          const aVa =
            typeof ac.verticalAlign === 'string' ? ac.verticalAlign : undefined;
          const bBdr = isRecord(bc.borders) ? bc.borders : undefined;
          const aBdr = isRecord(ac.borders) ? ac.borders : undefined;
          if (bBg !== aBg || bVa !== aVa || !deepEqual(bBdr, aBdr)) {
            const prev: Record<string, Json> = {};
            if (bBg) prev.backgroundColor = bBg;
            if (bBdr) prev.borders = bBdr as Json;
            if (bVa) prev.verticalAlign = bVa;
            ops.push({
              at: tablePos,
              cellIndex: c,
              change: 'cell-props',
              kind: 'table',
              ...(Object.keys(prev).length > 0 ? { previous: prev } : {}),
              ...rootProp,
              rowIndex: r,
            });
          }
        }
      }
    }
  };

  diffRoot(
    beforeJson.children,
    afterJson.children,
    propJson.children,
    undefined
  );
  const readRoot = (
    roots: DocumentJSON['roots'],
    name: string
  ): readonly NodeJSON[] =>
    roots && Object.hasOwn(roots, name) ? roots[name] : [];
  for (const root of Object.keys(propJson.roots ?? {})) {
    diffRoot(
      readRoot(beforeJson.roots, root),
      readRoot(afterJson.roots, root),
      readRoot(propJson.roots, root),
      root
    );
  }
  return ops;
};

const extractLedgerProposals = (editor: Editor) => {
  const review = reviewOf(editor);
  const stored = valueOf(editor);
  const storedProposals = readReviewProposalRecords(stored);
  if (!review) {
    return {
      document: stored,
      hasLiveProposals: false,
      proposals: storedProposals,
      proposedProj: null,
    };
  }
  const pending = [...review.ledger.proposals()].filter(
    (p) => p.status === 'pending'
  );
  if (pending.length === 0) {
    return {
      document: stored,
      hasLiveProposals: false,
      proposals: storedProposals,
      proposedProj: null,
    };
  }
  const baseProj = review.ledger.project({ kind: 'base' });
  const proposedProj = review.ledger.project({ kind: 'proposed' });
  const proposedDoc = proposedProj.doc.toJSON();
  const rangesByProposal = new Map(proposedProj.ranges);
  const derived: DocxReviewProposalRecord[] = [...storedProposals];
  const seenIds = new Set(derived.map((p) => p.id));

  const hasTable = docHasTable(proposedDoc);
  const appliedIds: string[] = [];
  let prevStepDoc: Doc = baseProj.doc;

  for (const p of pending) {
    if (seenIds.has(p.id)) continue;
    const mapping = rangesByProposal.get(p.id);
    const ops: DocxReviewOp[] = [];
    if (hasTable) {
      appliedIds.push(p.id);
      const nextStepDoc =
        appliedIds.length === pending.length
          ? proposedProj.doc
          : review.ledger.project({ ids: [...appliedIds], kind: 'proposed' })
              .doc;
      ops.push(
        ...diffTablePropsBetweenDocs(
          prevStepDoc,
          nextStepDoc,
          proposedProj.doc,
          (t) => Boolean(editor.state.schema.nodes[t]?.void)
        )
      );
      prevStepDoc = nextStepDoc;
    }
    if (mapping) {
      for (const piece of mapping.pieces) {
        const from = Math.min(piece.anchor.pos, piece.focus.pos);
        const to = Math.max(piece.anchor.pos, piece.focus.pos);
        const pieceRoot = selectionRoot(piece);
        if (to <= from) continue;

        const baseMapping = proposedProj.toBase(piece);
        const existingIntervals: Array<readonly [number, number]> = [];
        for (const basePiece of baseMapping.pieces) {
          const bFrom = Math.min(basePiece.anchor.pos, basePiece.focus.pos);
          const bTo = Math.max(basePiece.anchor.pos, basePiece.focus.pos);
          if (bTo <= bFrom) continue;
          const back = proposedProj.fromBase(basePiece);
          for (const backPiece of back.pieces) {
            const pFrom = Math.max(
              from,
              Math.min(backPiece.anchor.pos, backPiece.focus.pos)
            );
            const pTo = Math.min(
              to,
              Math.max(backPiece.anchor.pos, backPiece.focus.pos)
            );
            if (pTo <= pFrom) continue;
            const propSub: Span = {
              anchor: makePoint(pFrom, pieceRoot ?? 'main', 1),
              focus: makePoint(pTo, pieceRoot ?? 'main', -1),
            };
            const exactBase =
              proposedProj.toBase(propSub).pieces[0] ?? basePiece;
            if (pTo - pFrom === 1 && bTo - bFrom === 1) {
              const baseNodes = unwrapSliceNodes(baseProj.doc.slice(exactBase));
              const propNodes = unwrapSliceNodes(
                proposedProj.doc.slice(propSub)
              );
              if (
                baseNodes.length === 1 &&
                propNodes.length === 1 &&
                isElementNode(baseNodes[0]) &&
                isElementNode(propNodes[0]) &&
                baseNodes[0].type !== propNodes[0].type
              ) {
                ops.push({
                  at: pFrom,
                  kind: 'delete',
                  nodes: baseNodes,
                  ...(pieceRoot ? { root: pieceRoot } : {}),
                });
                continue;
              }
            }
            existingIntervals.push([pFrom, pTo]);
            ops.push(
              ...diffTextRunFormats(
                baseProj.doc,
                proposedProj.doc,
                exactBase,
                propSub,
                pieceRoot
              )
            );
          }
        }

        for (const [insFrom, insTo] of subtractIntervals(
          from,
          to,
          mergeIntervals(existingIntervals)
        )) {
          const splitStart = isPureParagraphSplitSpan(
            proposedProj.doc,
            insFrom,
            insTo,
            pieceRoot
          );
          if (splitStart !== undefined) {
            ops.push({
              at: splitStart,
              kind: 'paragraphBreak',
              mode: 'split',
              ...(pieceRoot ? { root: pieceRoot } : {}),
            });
          } else {
            ops.push({
              from: insFrom,
              kind: 'insert',
              ...(pieceRoot ? { root: pieceRoot } : {}),
              to: insTo,
            });
          }
        }
      }

      for (const del of mapping.deleted) {
        if (!del.at || del.slice.value.children.length === 0) continue;
        if (isParagraphJoinSlice(del.slice)) {
          const blockStart = proposedProj.doc.resolve(del.at)[0]?.start;
          if (blockStart !== undefined) {
            ops.push({
              at: blockStart - 1,
              kind: 'paragraphBreak',
              mode: 'join',
              ...(del.at.root ? { root: del.at.root } : {}),
            });
          }
          continue;
        }
        const nodes = unwrapSliceNodes(del.slice);
        if (nodes.length > 0) {
          ops.push({
            at: del.at.pos,
            kind: 'delete',
            nodes,
            ...(del.at.root ? { root: del.at.root } : {}),
          });
        }
      }
    }
    if (ops.length > 0) {
      const authoredRec = proposedDoc.records?.authored?.[p.id];
      const importedAuthor =
        isRecord(authoredRec) &&
        typeof authoredRec.__importedAuthor === 'string' &&
        authoredRec.__importedAuthor.length > 0
          ? authoredRec.__importedAuthor
          : undefined;
      derived.push({
        author: importedAuthor ?? (p.author || editor.userId || 'Unknown'),
        createdAt: Date.now(),
        id: p.id,
        ops,
      });
    }
  }
  return {
    document:
      !deepEqual(proposedDoc.children, stored.children) ||
      !deepEqual(proposedDoc.roots, stored.roots)
        ? {
            ...stored,
            children: proposedDoc.children,
            ...(proposedDoc.roots ? { roots: proposedDoc.roots } : {}),
          }
        : proposedDoc,
    hasLiveProposals: true,
    proposals: derived,
    proposedProj,
  };
};

export const projectExportDocument = (
  source: Editor | DocumentJSON,
  target: DocxTarget,
  projection: 'accepted' | 'proposed' | 'review',
  isEditor: boolean,
  comments: readonly DocxComment[] = []
): Readonly<{
  comments: readonly DocxComment[];
  diagnostics: readonly DocxDiagnostic[];
  document: DocumentJSON;
  /** Where the text of the editor is in the document that its suggestions change. */
  fromBase?: (target: Span) => Mapping;
  hasLiveProposals: boolean;
  proposals: readonly DocxReviewProposalRecord[];
  stored: DocumentJSON;
}> => {
  const editor = isEditor ? (source as Editor) : null;
  const review = editor ? reviewOf(editor) : undefined;
  const stored = editor ? valueOf(editor) : (source as DocumentJSON);
  const storedProps = readReviewProposalRecords(stored);

  if (projection === 'review') {
    if (editor && review) {
      const { document, hasLiveProposals, proposals, proposedProj } =
        extractLedgerProposals(editor);
      const projectedComments =
        hasLiveProposals && proposedProj && review.lens.kind === 'base'
          ? filterAndRemapComments(comments, (range, rootName) => {
              let mapped: ReturnType<typeof proposedProj.fromBase>;
              try {
                mapped = proposedProj.fromBase(range);
              } catch {
                const pSize = proposedProj.doc.size(
                  rootName === 'main' ? undefined : rootName
                );
                const s = Math.min(range.anchor.pos, range.focus.pos);
                const e = Math.max(range.anchor.pos, range.focus.pos);
                return s >= 0 && e <= pSize ? range : null;
              }
              const first = mapped.pieces[0];
              const last = mapped.pieces.at(-1);
              if (!first || !last) return null;
              const s = Math.min(first.anchor.pos, first.focus.pos);
              const e = Math.max(last.anchor.pos, last.focus.pos);
              return {
                anchor: makePoint(s, rootName, 1),
                focus: makePoint(e, rootName, e > s ? -1 : 1),
              };
            })
          : comments;
      return {
        comments: projectedComments,
        diagnostics: [],
        document,
        ...(proposedProj && { fromBase: proposedProj.fromBase }),
        hasLiveProposals,
        proposals,
        stored,
      };
    }
    return {
      comments,
      diagnostics: [],
      document: stored,
      hasLiveProposals: false,
      proposals: storedProps,
      stored,
    };
  }

  const pendingLedger = review
    ? [...review.ledger.proposals()].some((p) => p.status === 'pending')
    : false;
  const proposedProj =
    review && pendingLedger
      ? review.ledger.project({ kind: 'proposed' })
      : null;
  const baseOrProp = review
    ? review.ledger
        .project({ kind: projection === 'accepted' ? 'base' : 'proposed' })
        .doc.toJSON()
    : stored;

  let projectedComments = comments;
  if (pendingLedger && proposedProj && review) {
    if (projection === 'accepted' && review.lens.kind !== 'base') {
      projectedComments = filterAndRemapComments(
        comments,
        (range, rootName) => {
          const cStart = Math.min(range.anchor.pos, range.focus.pos);
          const cEnd = Math.max(range.anchor.pos, range.focus.pos);
          let mapped: ReturnType<typeof proposedProj.toBase>;
          try {
            mapped = proposedProj.toBase(range);
          } catch {
            return null;
          }
          if (cStart < cEnd) {
            const nonEmpty = mapped.pieces.filter(
              (p) =>
                Math.max(p.anchor.pos, p.focus.pos) >
                Math.min(p.anchor.pos, p.focus.pos)
            );
            const first = nonEmpty[0];
            const last = nonEmpty.at(-1);
            if (!first || !last) return null;
            const s = Math.min(first.anchor.pos, first.focus.pos);
            const e = Math.max(last.anchor.pos, last.focus.pos);
            return {
              anchor: makePoint(s, rootName, 1),
              focus: makePoint(e, rootName, -1),
            };
          }
          if (mapped.pieces.length === 0) return null;
          const { pos } = mapped.pieces[0].anchor;
          return {
            anchor: makePoint(pos, rootName, 1),
            focus: makePoint(pos, rootName, 1),
          };
        }
      );
    } else if (projection === 'proposed' && review.lens.kind === 'base') {
      projectedComments = filterAndRemapComments(
        comments,
        (range, rootName) => {
          let mapped: ReturnType<typeof proposedProj.fromBase>;
          try {
            mapped = proposedProj.fromBase(range);
          } catch {
            const pSize = proposedProj.doc.size(
              rootName === 'main' ? undefined : rootName
            );
            const s = Math.min(range.anchor.pos, range.focus.pos);
            const e = Math.max(range.anchor.pos, range.focus.pos);
            return s >= 0 && e <= pSize ? range : null;
          }
          const first = mapped.pieces[0];
          const last = mapped.pieces.at(-1);
          if (!first || !last) return null;
          const s = Math.min(first.anchor.pos, first.focus.pos);
          const e = Math.max(last.anchor.pos, last.focus.pos);
          return {
            anchor: makePoint(s, rootName, 1),
            focus: makePoint(e, rootName, e > s ? -1 : 1),
          };
        }
      );
    }
  }

  let document: DocumentJSON;
  if (storedProps.length > 0) {
    const res = applyProposalProjection(
      baseOrProp,
      target,
      projection,
      storedProps
    );
    ({ document } = res);
    projectedComments = filterAndRemapComments(
      projectedComments,
      (range, rootName) => {
        const map = res.mapsByRoot.get(rootName);
        return map ? remapSpanWithMap(range, map, rootName) : range;
      }
    );
  } else {
    document = stripReviewRecords(baseOrProp);
  }

  return {
    comments: projectedComments,
    diagnostics:
      pendingLedger || storedProps.length > 0 ? LOSSY_PROJECTION_DIAGS : [],
    document,
    ...(projection === 'proposed' &&
      proposedProj &&
      storedProps.length === 0 && { fromBase: proposedProj.fromBase }),
    hasLiveProposals: pendingLedger,
    proposals: [],
    stored,
  };
};

export const buildExportReviewPlan = (
  document: DocumentJSON,
  proposals: readonly DocxReviewProposalRecord[],
  resolveAuthor?: (userId: string) => string
): ExportReviewPlan => {
  const insertionsByRoot = new Map<string, ReviewInsertionSpan[]>();
  const formatsByRoot = new Map<string, ReviewFormatSpan[]>();
  const deletionsByKey = new Map<string, ReviewDeletionPoint[]>();
  const deletionsByRoot = new Map<string, ReviewDeletionPoint[]>();
  const blockPropsByKey = new Map<string, ReviewBlockPropsChange>();
  const paragraphBreakByKey = new Map<string, DocxParagraphBreakRevision>();
  const rowRevByKey = new Map<string, DocxRowRevision>();
  const cellRevByKey = new Map<string, DocxCellRevision>();
  const tableGridByKey = new Map<string, DocxTableGridRevision>();
  const tablePropByKey = new Map<string, DocxTablePropertyRevision>();
  const rowPropByKey = new Map<string, DocxRowPropertyRevision>();
  const cellPropByKey = new Map<string, DocxCellPropertyRevision>();

  let nextId = 1;
  const makeRev = (
    p: DocxReviewProposalRecord,
    move?: string
  ): DocxRevision => {
    const id = nextId;
    nextId += 1;
    return {
      at: p.createdAt,
      author: resolveAuthor ? resolveAuthor(p.author) : p.author,
      id,
      ...(move ? { move } : {}),
    };
  };
  const pushMap = <T>(m: Map<string, T[]>, k: string, v: T) => {
    const l = m.get(k);
    if (l) l.push(v);
    else m.set(k, [v]);
  };

  for (const p of proposals) {
    for (const op of p.ops) {
      const root = op.root ?? 'main';
      if (op.kind === 'insert') {
        pushMap(insertionsByRoot, root, {
          from: op.from,
          revision: makeRev(p, op.move),
          to: op.to,
        });
      } else if (op.kind === 'delete') {
        const entry: ReviewDeletionPoint = {
          at: op.at,
          nodes: op.nodes,
          revision: makeRev(p, op.move),
        };
        pushMap(deletionsByKey, posKey(root, op.at), entry);
        pushMap(deletionsByRoot, root, entry);
      } else if (op.kind === 'format') {
        pushMap(formatsByRoot, root, {
          from: op.from,
          previous: op.previous,
          revision: makeRev(p),
          to: op.to,
        });
      } else if (op.kind === 'blockProps') {
        blockPropsByKey.set(posKey(root, op.at), {
          at: op.at,
          previous: op.previous,
          revision: makeRev(p),
        });
      } else if (op.kind === 'paragraphBreak') {
        paragraphBreakByKey.set(posKey(root, op.at), {
          kind: op.mode === 'join' ? 'del' : 'ins',
          revision: makeRev(p),
        });
      } else if (op.kind === 'table') {
        const rev = makeRev(p);
        const prev = op.previous ?? {};
        const { change, cellIndex, rowIndex } = op;
        const widths = Array.isArray(prev.columnWidthsPx)
          ? { acceptedWidthsPx: prev.columnWidthsPx as readonly number[] }
          : {};
        if (
          (change === 'row-ins' || change === 'row-del') &&
          rowIndex !== undefined
        ) {
          rowRevByKey.set(tableCellKey(root, op.at, rowIndex), {
            kind: change === 'row-ins' ? 'ins' : 'del',
            revision: rev,
          });
        } else if (
          (change === 'cell-ins' || change === 'cell-del') &&
          rowIndex !== undefined &&
          cellIndex !== undefined
        ) {
          cellRevByKey.set(tableCellKey(root, op.at, rowIndex, cellIndex), {
            kind: change === 'cell-ins' ? 'ins' : 'del',
            revision: rev,
          });
        } else if (change === 'grid') {
          tableGridByKey.set(posKey(root, op.at), { ...widths, revision: rev });
        } else if (change === 'table-props') {
          tablePropByKey.set(posKey(root, op.at), {
            ...(typeof prev.marginLeftPx === 'number'
              ? { acceptedMarginLeftPx: prev.marginLeftPx }
              : {}),
            ...widths,
            revision: rev,
          });
        } else if (change === 'row-props' && rowIndex !== undefined) {
          rowPropByKey.set(tableCellKey(root, op.at, rowIndex), {
            ...(typeof prev.minHeightPx === 'number'
              ? { acceptedMinHeightPx: prev.minHeightPx }
              : {}),
            revision: rev,
          });
        } else if (
          change === 'cell-props' &&
          rowIndex !== undefined &&
          cellIndex !== undefined
        ) {
          const va = prev.verticalAlign;
          const mappedVa =
            va === 'top' || va === 'bottom'
              ? va
              : va === 'center' || va === 'middle'
                ? 'center'
                : undefined;
          const mappedBorders = isRecord(prev.borders)
            ? toDocxCellBorders(prev.borders)
            : undefined;
          cellPropByKey.set(tableCellKey(root, op.at, rowIndex, cellIndex), {
            ...(typeof prev.backgroundColor === 'string'
              ? { acceptedBackgroundColor: prev.backgroundColor }
              : {}),
            ...(mappedBorders ? { acceptedBorders: mappedBorders } : {}),
            ...(mappedVa ? { acceptedVerticalAlign: mappedVa } : {}),
            revision: rev,
          });
        }
      }
    }
  }

  const reviewRecords =
    proposals.length > 0
      ? filterAuthoredReviewRecords({
          ...document.records,
          [DOCX_REVIEW_RECORD_COLLECTION]: Object.fromEntries(
            proposals.map((p) => [
              p.id,
              {
                author: p.author,
                createdAt: p.createdAt,
                id: p.id,
                ops: p.ops,
              },
            ])
          ),
        })
      : undefined;

  return {
    blockPropsByKey,
    cellPropByKey,
    cellRevByKey,
    deletionsByKey,
    deletionsByRoot,
    diagnostics: [],
    formatsByRoot,
    insertionsByRoot,
    paragraphBreakByKey,
    proposals,
    reviewRecords,
    rowPropByKey,
    rowRevByKey,
    tableGridByKey,
    tablePropByKey,
  };
};

export const reviewRunForRange = (
  plan: ExportReviewPlan,
  root: string,
  from: number,
  to: number
): DocxReviewRun | undefined => {
  const insertions = (plan.insertionsByRoot.get(root) ?? [])
    .filter((s) => s.from < to && s.to > from)
    .map((s) => s.revision);
  const fmt = (plan.formatsByRoot.get(root) ?? []).find(
    (s) => s.from < to && s.to > from
  );
  if (insertions.length === 0 && !fmt) return undefined;
  return {
    deletion: null,
    format: fmt ? { ...fmt.revision, previous: fmt.previous } : null,
    insertionsOuterFirst: insertions,
  };
};

export const formatDeletedInlineElement = (
  n: ElementNode,
  target: DocxTarget,
  reviewRun: DocxReviewRun
): DocxInline => {
  const entries = target.docxRules.get(n.type);
  const enc = entries?.find((e) => typeof e.rule.text === 'function');
  if (enc && typeof enc.rule.text === 'function') {
    const customText = enc.rule.text({ node: n });
    if (typeof customText === 'string') {
      return { kind: 'text', reviewRun, text: customText };
    }
  }
  if (n.type === 'mention') {
    const ref =
      typeof n.value === 'string'
        ? n.value
        : typeof n.name === 'string'
          ? n.name
          : typeof n.ref === 'string'
            ? n.ref
            : '';
    return {
      kind: 'mention',
      ...(typeof n.label === 'string' ? { label: n.label } : {}),
      ref,
      reviewRun,
    };
  }
  if (n.type === 'field') {
    const opts = Array.isArray(n.options)
      ? (n.options as ReadonlyArray<{ label?: string; value?: unknown }>)
      : undefined;
    const optLabel = (v: unknown) => {
      const lbl = opts?.find((o) => o.value === v)?.label;
      return typeof lbl === 'string' && lbl.trim() ? lbl : undefined;
    };
    const scalar = (v: unknown) =>
      typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
        ? String(v)
        : '';
    const val = n.value;
    const answer = Array.isArray(val)
      ? val.map((entry) => optLabel(entry) ?? scalar(entry)).join(', ')
      : (optLabel(val) ?? scalar(val));
    const label = typeof n.label === 'string' ? n.label : '';
    return {
      kind: 'text',
      reviewRun,
      text: answer || `[${label}]`,
    };
  }
  return {
    kind: 'text',
    reviewRun,
    text: collectTextLeaves([n])
      .map((leaf) => leaf.text)
      .join(''),
  };
};

export const blockReviewRunForRange = (
  plan: ExportReviewPlan,
  root: string,
  from: number,
  to: number
): DocxReviewRun | undefined => {
  const insertions = (plan.insertionsByRoot.get(root) ?? [])
    .filter((s) => s.from <= from && s.to >= to)
    .map((s) => s.revision);
  if (insertions.length === 0) return undefined;
  return {
    deletion: null,
    format: null,
    insertionsOuterFirst: insertions,
  };
};
