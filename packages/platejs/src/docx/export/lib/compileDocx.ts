import {
  type DocumentJSON,
  type Editor,
  type ElementNode,
  getPluginStore,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type TextNode,
} from '../../../core';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import {
  type DocxBlock,
  type DocxBlockProps,
  type DocxDoc,
  type DocxFootnote,
  type DocxInline,
  type DocxParagraph,
  type DocxReviewRun,
  type DocxRunMarks,
  type DocxTable,
  type DocxTableCell,
  type DocxTableRow,
  type DocxTarget,
  nodeWidth,
  plainTextOfNodes,
} from '../../internal/docxCodec';
import {
  collectPageLayoutStoryRoots,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  type PageSettings,
} from '../../internal/pageLayout';
import { computeReviewLayoutMap } from '../../internal/reviewPart';
import { toDocxCellBorders } from '../../internal/tableBorders';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import { defined, isRecord } from '../../internal/units';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import type { DocxExportStyles } from '../../internal/wordStyles';
import {
  attachListItem,
  coalesceTextInlines,
  collectListDiagnostics,
  collectQuoteDiagnostics,
  compileDocxComments,
  compileTocBlock,
  createListOrdinalTracker,
  emitBlockReviewDeletionsAt,
  emitDroppedPropDiagnostics,
  extractBlockProps,
  HEADING_STYLE,
  headingLevelOf,
  KNOWN_BLOCK_TYPES,
  type ListOrdinalTracker,
  lowerCustomBlock,
  lowerCustomInline,
  scanDocumentMetadata,
} from './compileCustom.internal';
import type { DocxBlobSource } from './exportDocx';
import { renderLatexToOmml } from './mathOmml';
import { resolveDocxImage, resolveDocxLinkUrl } from './outputSafety';
import {
  blockReviewRunForRange,
  type ExportReviewPlan,
  formatDeletedInlineElement,
  posKey,
  reviewRunForRange,
  tableCellKey,
} from './reviewExport';
import { extractRunMarks } from './reviewProjection.internal';

const ROW_TYPES = new Set(['tableRow', 'table-row', 'tr']);
const CELL_TYPES = new Set(['tableCell', 'table-cell', 'td', 'th']);

const isPosNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;

const extractMarks = (
  node: TextNode | ElementNode
): DocxRunMarks | undefined => {
  const m = extractRunMarks(node);
  return Object.keys(m).length > 0 ? m : undefined;
};

type CommentAnchor = Readonly<{
  endPos: number;
  id: number;
  root: string;
  startPos: number;
}>;

export type CompileDocxOptions = Readonly<{
  allowRemoteImages?: boolean;
  blobs?: DocxBlobSource;
  comments: readonly DocxComment[];
  document: DocumentJSON;
  editor?: Editor;
  pageSettings: PageSettings | null;
  renderMathML?: (
    latex: string,
    options?: Readonly<{
      displayMode?: boolean;
      output?: 'mathml';
      strict?: boolean;
      throwOnError?: boolean;
    }>
  ) => Promise<string> | string;
  reviewPlan: ExportReviewPlan;
  signal?: AbortSignal;
  styles?: DocxExportStyles;
  target: DocxTarget;
}>;

/** Single-pass lowering from DocumentJSON directly into resolved DocxDoc (no PendingBlock dual AST). */
export const compileDocxDocument = async (
  opts: CompileDocxOptions
): Promise<DocxDoc> => {
  const {
    allowRemoteImages = true,
    blobs,
    comments,
    document,
    editor,
    pageSettings,
    renderMathML,
    reviewPlan,
    signal,
    target,
  } = opts;
  const diagnostics: DocxDiagnostic[] = [...reviewPlan.diagnostics];
  const renderedRoots = new Set<string>();
  const { footnoteDefs, headingBookmarkByNode, tocHeadings } =
    scanDocumentMetadata(document);
  const footnoteIdByRef = new Map<string, number>();
  const footnotes: DocxFootnote[] = [];
  let nextFootnoteId = 1;

  // Map string comment IDs to numeric OOXML comment IDs
  const commentNumericId = new Map<string, number>();
  const commentAnchors: CommentAnchor[] = [];
  comments.forEach((c, i) => {
    const numId = i + 1;
    commentNumericId.set(c.id, numId);
    if (c.target?.range) {
      const a = c.target.range.anchor;
      const f = c.target.range.focus;
      const root = a.root ?? 'main';
      commentAnchors.push({
        endPos: Math.max(a.pos, f.pos),
        id: numId,
        root,
        startPos: Math.min(a.pos, f.pos),
      });
    }
  });

  const resolveImg = async (url: string, alt?: string) => {
    throwIfDocxAborted(signal);
    const res = await resolveDocxImage(url, {
      allowRemoteImages,
      blobs,
      signal,
    });
    if (!res.ok) {
      diagnostics.push(
        docxResourceOmitted({
          feature: 'image',
          impact: alt ? 'lossless' : 'lossy',
          message: res.reason,
        })
      );
      return null;
    }
    return res.image;
  };

  const resolveOmml = async (
    latex: string,
    displayMode: boolean
  ): Promise<string> => {
    const rendered = await renderLatexToOmml(
      latex,
      displayMode ? 'block' : 'inline',
      renderMathML
    );
    return rendered.omml;
  };

  const emitReviewDeletionsAt = (
    root: string,
    pos: number,
    out: DocxInline[]
  ) => {
    const dels = reviewPlan.deletionsByKey.get(posKey(root, pos));
    if (!dels?.length) return;
    for (const del of dels) {
      const revRun: DocxReviewRun = {
        deletion: del.revision,
        format: null,
        insertionsOuterFirst: [],
      };
      for (const n of del.nodes) {
        if (isTextNode(n)) {
          out.push({
            kind: 'text',
            marks: extractMarks(n),
            reviewRun: revRun,
            text: n.text,
          });
        } else {
          out.push(formatDeletedInlineElement(n, target, revRun));
        }
      }
    }
  };

  const customCtx = { diagnostics, resolveImg, resolveOmml };

  const compileInlines = async (
    nodes: readonly NodeJSON[],
    root: string,
    baseOffset: number
  ): Promise<DocxInline[]> => {
    const out: DocxInline[] = [];
    let cursor = baseOffset;
    const rootAnchors = commentAnchors.filter((a) => a.root === root);
    const rangedAnchors = rootAnchors.filter((a) => a.startPos < a.endPos);
    const collapsedAnchors = rootAnchors.filter((a) => a.startPos === a.endPos);
    const emittedDelPositions = new Set<number>();
    const emittedCollapsedIds = new Set<number>();
    const rootDeletions = reviewPlan.deletionsByRoot.get(root) ?? [];

    const emitDeletionsOnce = (pos: number) => {
      if (emittedDelPositions.has(pos)) return;
      emittedDelPositions.add(pos);
      emitReviewDeletionsAt(root, pos, out);
    };

    const emitCollapsedAt = (pos: number) => {
      for (const a of collapsedAnchors) {
        if (a.startPos === pos && !emittedCollapsedIds.has(a.id)) {
          emittedCollapsedIds.add(a.id);
          out.push(
            { id: a.id, kind: 'commentRangeStart' },
            { id: a.id, kind: 'commentRangeEnd' }
          );
        }
      }
    };

    const pushCommentBoundaries = (pos: number, kind: 'end' | 'start') => {
      for (const a of rangedAnchors) {
        if (kind === 'start' && a.startPos === pos) {
          out.push({ id: a.id, kind: 'commentRangeStart' });
        } else if (kind === 'end' && a.endPos === pos) {
          out.push({ id: a.id, kind: 'commentRangeEnd' });
        }
      }
    };

    for (const node of nodes) {
      const w = nodeWidth(target.schema, node);
      const end = cursor + w;
      emitCollapsedAt(cursor);
      emitDeletionsOnce(cursor);

      if (isTextNode(node)) {
        const { text } = node;
        const marks = extractMarks(node);
        // Split text at any comment, insertion, format, or deletion boundary inside [cursor, end]
        const cuts = new Set<number>([cursor, end]);
        for (const a of rootAnchors) {
          if (a.startPos > cursor && a.startPos < end) cuts.add(a.startPos);
          if (a.endPos > cursor && a.endPos < end) cuts.add(a.endPos);
        }
        for (const s of reviewPlan.insertionsByRoot.get(root) ?? []) {
          if (s.from > cursor && s.from < end) cuts.add(s.from);
          if (s.to > cursor && s.to < end) cuts.add(s.to);
        }
        for (const s of reviewPlan.formatsByRoot.get(root) ?? []) {
          if (s.from > cursor && s.from < end) cuts.add(s.from);
          if (s.to > cursor && s.to < end) cuts.add(s.to);
        }
        for (const d of rootDeletions) {
          if (d.at > cursor && d.at < end) cuts.add(d.at);
        }
        const sorted = [...cuts].sort((a, b) => a - b);

        if (text.length === 0) {
          pushCommentBoundaries(cursor, 'start');
          emitCollapsedAt(cursor);
          pushCommentBoundaries(cursor, 'end');
        } else {
          for (let i = 0; i < sorted.length - 1; i += 1) {
            const s = sorted[i];
            const e = sorted[i + 1];
            pushCommentBoundaries(s, 'start');
            emitCollapsedAt(s);
            emitDeletionsOnce(s);
            const seg = text.slice(s - cursor, e - cursor);
            const reviewRun = reviewRunForRange(reviewPlan, root, s, e);
            const lines = seg.split('\n');
            lines.forEach((line, li) => {
              if (li > 0) {
                out.push({
                  kind: 'lineBreak',
                  ...(reviewRun ? { reviewRun } : {}),
                });
              }
              if (line.length > 0) {
                out.push({
                  kind: 'text',
                  ...(marks ? { marks } : {}),
                  ...(reviewRun?.format
                    ? { previousMarks: reviewRun.format.previous }
                    : {}),
                  ...(reviewRun ? { reviewRun } : {}),
                  text: line,
                });
              }
            });
            pushCommentBoundaries(e, 'end');
          }
          emitCollapsedAt(end);
        }
        cursor = end;
        continue;
      }

      if (!isElementNode(node)) {
        cursor = end;
        continue;
      }

      pushCommentBoundaries(cursor, 'start');
      const revRun = reviewRunForRange(reviewPlan, root, cursor, end);

      if (node.type === 'a' || node.type === 'link') {
        const rawUrl = typeof node.url === 'string' ? node.url : '';
        const resolved = resolveDocxLinkUrl(rawUrl);
        const linkChildrenRaw = await compileInlines(
          node.children,
          root,
          cursor + 1
        );
        const linkChildren = revRun
          ? linkChildrenRaw.map((c) =>
              c.kind === 'text' && !c.reviewRun
                ? { ...c, reviewRun: revRun }
                : c
            )
          : linkChildrenRaw;
        if (resolved.kind === 'unwrapped') {
          if (resolved.diagnostic) diagnostics.push(resolved.diagnostic);
          out.push(...linkChildren);
        } else {
          out.push({
            children: linkChildren,
            kind: 'link',
            target: resolved.target,
            targetKind: resolved.kind,
          });
        }
      } else if (
        node.type === 'inlineEquation' ||
        node.type === 'inline_equation'
      ) {
        const latex = typeof node.latex === 'string' ? node.latex : '';
        out.push({
          kind: 'inlineEquation',
          latex,
          omml: await resolveOmml(latex, false),
          ...(revRun ? { reviewRun: revRun } : {}),
        });
      } else if (
        node.type === 'footnoteReference' ||
        node.type === 'footnote_reference'
      ) {
        const ref = typeof node.ref === 'string' ? node.ref : '';
        let fid = footnoteIdByRef.get(ref);
        if (fid === undefined) {
          fid = nextFootnoteId;
          nextFootnoteId += 1;
          footnoteIdByRef.set(ref, fid);
          const defNodes = footnoteDefs.get(ref);
          if (defNodes) {
            footnotes.push({
              blocks: await compileBlocks(defNodes, `footnote:${ref}`, 0),
              id: fid,
              ref,
            });
          }
        }
        out.push({
          id: fid,
          kind: 'footnoteReference',
          ref,
          ...(revRun ? { reviewRun: revRun } : {}),
        });
      } else if (node.type === 'mention') {
        const ref =
          typeof node.value === 'string'
            ? node.value
            : typeof node.name === 'string'
              ? node.name
              : typeof node.ref === 'string'
                ? node.ref
                : '';
        out.push({
          kind: 'mention',
          ...(typeof node.label === 'string' ? { label: node.label } : {}),
          ref,
          ...(revRun ? { reviewRun: revRun } : {}),
        });
      } else if (node.type === 'date') {
        out.push({
          kind: 'text',
          ...(revRun ? { reviewRun: revRun } : {}),
          text: typeof node.value === 'string' ? node.value : '',
        });
      } else if (
        node.type === 'field' ||
        (node.type === 'crossRef' && !target.docxRules.has('crossRef'))
      ) {
        const instr =
          typeof node.wordInstruction === 'string'
            ? node.wordInstruction
            : typeof node.instruction === 'string'
              ? node.instruction
              : typeof node.targetId === 'string'
                ? `${node.format === 'page-number' ? 'PAGEREF' : 'REF'} ${node.targetId} \\h`
                : '';
        const text =
          typeof node.value === 'string'
            ? node.value
            : typeof node.label === 'string'
              ? node.label
              : plainTextOfNodes(node.children);
        if (isAllowedDynamicWordFieldInstruction(instr)) {
          out.push({
            instruction: instr,
            kind: 'wordField',
            ...(revRun ? { reviewRun: revRun } : {}),
            text,
          });
        } else {
          out.push({
            kind: 'text',
            ...(revRun ? { reviewRun: revRun } : {}),
            text,
          });
        }
      } else if (node.type === 'img' || node.type === 'image') {
        const url = typeof node.url === 'string' ? node.url : '';
        const alt = typeof node.alt === 'string' ? node.alt : undefined;
        const img = url ? await resolveImg(url, alt) : null;
        if (img) {
          out.push({
            ...(alt ? { alt } : {}),
            ...(isPosNum(node.height)
              ? { heightPx: node.height }
              : isPosNum(node.naturalHeight)
                ? { heightPx: node.naturalHeight }
                : {}),
            image: img,
            kind: 'inlineImage',
            ...(revRun ? { reviewRun: revRun } : {}),
            ...(isPosNum(node.width) ? { widthPx: node.width } : {}),
          });
        } else if (alt) {
          out.push({ kind: 'text', text: alt });
        }
      } else {
        const entries = target.docxRules.get(node.type);
        const enc = entries?.find(
          (e) =>
            typeof e.rule.encode === 'function' ||
            typeof e.rule.text === 'function'
        );
        if (enc && typeof enc.rule.encode === 'function') {
          const preInlines = await compileInlines(
            node.children,
            root,
            cursor + 1
          );
          const fn = enc.rule.encode as (ctx: {
            document: DocumentJSON;
            encodeInlines: () => readonly DocxInline[];
            node: ElementNode;
            report: (diag: DocxDiagnostic) => void;
            root: string;
          }) => unknown;
          const res = fn({
            document,
            encodeInlines: () => preInlines,
            node,
            report: (d) => diagnostics.push(d),
            root,
          });
          if (res === null) {
            // explicitly omitted by custom rule
          } else if (res !== undefined) {
            out.push(...(await lowerCustomInline(res, customCtx)));
          } else {
            out.push(...preInlines);
          }
        } else if (enc && typeof enc.rule.text === 'function') {
          const txtFn = enc.rule.text as (ctx: {
            document: DocumentJSON;
            node: ElementNode;
            root: string;
          }) => unknown;
          const txt = txtFn({ document, node, root });
          const firstLeaf = node.children.find(isTextNode);
          const mergedMarks: DocxRunMarks = {
            ...(firstLeaf ? extractRunMarks(firstLeaf) : {}),
            ...extractRunMarks(node),
          };
          const marks =
            Object.keys(mergedMarks).length > 0 ? mergedMarks : undefined;
          if (typeof txt === 'string' && txt.length > 0) {
            out.push({
              kind: 'text',
              ...(marks ? { marks } : {}),
              ...(revRun ? { reviewRun: revRun } : {}),
              text: txt,
            });
          }
          if (typeof enc.rule.dropped === 'string') {
            diagnostics.push(
              docxUnsupportedContent({
                action: 'replaced',
                feature: node.type,
                impact: 'lossless',
                message: enc.rule.dropped,
                pos: cursor,
                root,
              })
            );
          }
        } else {
          out.push(...(await compileInlines(node.children, root, cursor + 1)));
        }
      }

      pushCommentBoundaries(end, 'end');
      cursor = end;
    }

    emitCollapsedAt(cursor);
    emitDeletionsOnce(cursor);
    return coalesceTextInlines(out);
  };

  const compileTable = async (
    node: ElementNode,
    root: string,
    tablePos: number,
    mainBlockIndex: number | undefined,
    listTracker: ListOrdinalTracker
  ): Promise<DocxTable> => {
    const rows: DocxTableRow[] = [];
    let rowCursor = tablePos + 1;
    let rIdx = 0;
    for (const rowNode of node.children) {
      const rw = nodeWidth(target.schema, rowNode);
      if (isElementNode(rowNode) && ROW_TYPES.has(rowNode.type)) {
        const cells: DocxTableCell[] = [];
        let cellCursor = rowCursor + 1;
        let cIdx = 0;
        for (const cellNode of rowNode.children) {
          const cw = nodeWidth(target.schema, cellNode);
          if (isElementNode(cellNode) && CELL_TYPES.has(cellNode.type)) {
            const cellBlocks = await compileBlocks(
              cellNode.children,
              root,
              cellCursor + 1,
              false,
              listTracker
            );
            const borders = isRecord(cellNode.borders)
              ? toDocxCellBorders(cellNode.borders)
              : undefined;
            const cellRev = reviewPlan.cellRevByKey.get(
              tableCellKey(root, tablePos, rIdx, cIdx)
            );
            const cellPropRev = reviewPlan.cellPropByKey.get(
              tableCellKey(root, tablePos, rIdx, cIdx)
            );
            cells.push(
              defined({
                backgroundColor:
                  typeof cellNode.background === 'string'
                    ? cellNode.background
                    : typeof cellNode.backgroundColor === 'string'
                      ? cellNode.backgroundColor
                      : undefined,
                borders,
                cellRevision: cellRev,
                children:
                  cellBlocks.length > 0
                    ? cellBlocks
                    : [{ children: [], kind: 'paragraph' }],
                colSpan:
                  typeof cellNode.colSpan === 'number' && cellNode.colSpan > 1
                    ? cellNode.colSpan
                    : undefined,
                header:
                  cellNode.type === 'th' || cellNode.header === true
                    ? true
                    : undefined,
                propertyRevision: cellPropRev,
                rowSpan:
                  typeof cellNode.rowSpan === 'number' && cellNode.rowSpan > 1
                    ? cellNode.rowSpan
                    : undefined,
                verticalAlign:
                  cellNode.verticalAlign === 'top' ||
                  cellNode.verticalAlign === 'bottom'
                    ? cellNode.verticalAlign
                    : cellNode.verticalAlign === 'center' ||
                        cellNode.verticalAlign === 'middle'
                      ? 'center'
                      : undefined,
                widthPx: isPosNum(cellNode.width) ? cellNode.width : undefined,
              }) as DocxTableCell
            );
            cIdx += 1;
          }
          cellCursor += cw;
        }
        const rowRev = reviewPlan.rowRevByKey.get(
          tableCellKey(root, tablePos, rIdx)
        );
        const rowPropRev = reviewPlan.rowPropByKey.get(
          tableCellKey(root, tablePos, rIdx)
        );
        rows.push(
          defined({
            cantSplit:
              rowNode.cantSplit === true || rowNode.keepLinesTogether === true
                ? true
                : undefined,
            cells,
            header:
              rowNode.header === true ||
              (cells.length > 0 && cells.every((c) => c.header === true))
                ? true
                : undefined,
            minHeightPx: isPosNum(rowNode.size)
              ? rowNode.size
              : isPosNum(rowNode.height)
                ? rowNode.height
                : undefined,
            propertyRevision: rowPropRev,
            rowRevision: rowRev,
          })
        );
        rIdx += 1;
      }
      rowCursor += rw;
    }

    const colWidths = Array.isArray(node.colSizes)
      ? (node.colSizes as unknown[]).filter(isPosNum)
      : Array.isArray(node.columnWidths)
        ? (node.columnWidths as unknown[]).filter(isPosNum)
        : undefined;
    const gridRev = reviewPlan.tableGridByKey.get(posKey(root, tablePos));
    const propRev = reviewPlan.tablePropByKey.get(posKey(root, tablePos));

    return defined({
      columnWidthsPx: colWidths?.length ? colWidths : undefined,
      gridRevision: gridRev,
      kind: 'table',
      mainBlockIndex,
      marginLeftPx: isPosNum(node.marginLeft) ? node.marginLeft : undefined,
      propertyRevision: propRev,
      rows,
    }) as DocxTable;
  };

  const compileBlocks = async (
    nodes: readonly NodeJSON[],
    root: string,
    baseOffset: number,
    isMainTop = false,
    listTracker: ListOrdinalTracker = createListOrdinalTracker()
  ): Promise<DocxBlock[]> => {
    const out: DocxBlock[] = [];
    let cursor = baseOffset;
    const emittedDelPositions = new Set<number>();
    const emitBlockDelOnce = async (pos: number) => {
      if (emittedDelPositions.has(pos)) return;
      emittedDelPositions.add(pos);
      await emitBlockReviewDeletionsAt(
        reviewPlan,
        target,
        extractMarks,
        HEADING_STYLE,
        customCtx,
        root,
        pos,
        out
      );
    };

    for (let idx = 0; idx < nodes.length; idx += 1) {
      await emitBlockDelOnce(cursor);
      const node = nodes[idx];
      const w = nodeWidth(target.schema, node);
      const end = cursor + w;
      const mainBlockIndex = isMainTop ? idx : undefined;

      if (isTextNode(node)) {
        listTracker.resetImplicit();
        out.push({
          children: [
            { kind: 'text', marks: extractMarks(node), text: node.text },
          ],
          kind: 'paragraph',
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
        });
        cursor = end;
        continue;
      }
      if (!isElementNode(node)) {
        cursor = end;
        continue;
      }

      if (
        node.type === 'footnoteDefinition' ||
        node.type === 'footnote_definition' ||
        node.type === PAGE_CHROME_SECTION_BREAK_TYPE
      ) {
        if (
          node.type === PAGE_CHROME_SECTION_BREAK_TYPE &&
          blockReviewRunForRange(reviewPlan, root, cursor, end)
        ) {
          diagnostics.push(
            docxLossyContent({
              feature: 'section-properties-change',
              message:
                'Tracked section break changes cannot be represented as Word revisions.',
              pos: cursor,
              root,
            })
          );
        }
        cursor = end;
        continue;
      }

      const blockRevRun = blockReviewRunForRange(reviewPlan, root, cursor, end);
      emitDroppedPropDiagnostics(
        node,
        root,
        cursor,
        target.docxRules,
        diagnostics
      );
      const breakRev = reviewPlan.paragraphBreakByKey.get(posKey(root, cursor));
      const blockPropRev = reviewPlan.blockPropsByKey.get(posKey(root, cursor));
      const listItem = listTracker.next(node, root);

      const customEntries = target.docxRules.get(node.type);
      const customEnc = customEntries?.findLast(
        (e) => !e.isMark && typeof e.rule.encode === 'function'
      );
      if (customEnc) {
        const isContainer = node.children.some(
          (c) => isElementNode(c) && !target.schema.nodes.get(c.type)?.inline
        );
        const preInlines = isContainer
          ? []
          : await compileInlines(node.children, root, cursor + 1);
        const preBlocks = isContainer
          ? await compileBlocks(
              node.children,
              root,
              cursor + 1,
              false,
              listTracker
            )
          : [];
        const fn = customEnc.rule.encode as (ctx: {
          document: DocumentJSON;
          encodeBlocks: () => readonly DocxBlock[];
          encodeInlines: () => readonly DocxInline[];
          node: ElementNode;
          path: readonly number[];
          pluginState?: unknown;
          report: (diag: DocxDiagnostic) => void;
          root: string;
        }) => unknown;
        const pluginState =
          editor && hasPlugin(editor, node.type)
            ? getPluginStore(editor, node.type).get()
            : undefined;
        const encoded = fn({
          document,
          encodeBlocks: () => preBlocks,
          encodeInlines: () => preInlines,
          node,
          path: [idx],
          ...(pluginState !== undefined ? { pluginState } : {}),
          report: (d) => diagnostics.push(d),
          root,
        });
        if (encoded === null) {
          cursor = end;
          continue;
        }
        if (encoded !== undefined) {
          const lowered = attachListItem(
            await lowerCustomBlock(encoded, customCtx, mainBlockIndex),
            listItem
          );
          out.push(
            ...(blockRevRun
              ? lowered.map((b) =>
                  b.kind === 'blockEquation' ||
                  b.kind === 'blockImage' ||
                  b.kind === 'horizontalRule' ||
                  b.kind === 'pageBreak'
                    ? { ...b, reviewRun: b.reviewRun ?? blockRevRun }
                    : b
                )
              : lowered)
          );
          cursor = end;
          continue;
        }
      }

      if (node.type === 'blockquote') {
        const innerBlocks = await compileBlocks(
          node.children,
          root,
          cursor + 1
        );
        const bqRev =
          blockRevRun ?? reviewRunForRange(reviewPlan, root, cursor, end);
        const bqStructRev = bqRev?.insertionsOuterFirst[0];
        out.push({
          children: innerBlocks.map((b, i) =>
            b.kind === 'paragraph' &&
            i === 0 &&
            bqStructRev &&
            !b.structureRevision
              ? { ...b, structureRevision: bqStructRev }
              : b
          ),
          kind: 'blockquote',
          ...(listItem ? { listItem } : {}),
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
        });
      } else if (node.type === 'table') {
        const tbl = await compileTable(
          node,
          root,
          cursor,
          mainBlockIndex,
          listTracker
        );
        out.push(listItem ? { ...tbl, listItem } : tbl);
      } else if (
        node.type === 'hr' ||
        node.type === 'divider' ||
        node.type === 'horizontalRule'
      ) {
        out.push({
          kind: 'horizontalRule',
          ...(listItem ? { listItem } : {}),
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
          ...(blockRevRun ? { reviewRun: blockRevRun } : {}),
        });
      } else if (node.type === 'pageBreak' || node.type === 'page_break') {
        out.push({
          kind: 'pageBreak',
          ...(listItem ? { listItem } : {}),
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
          ...(blockRevRun ? { reviewRun: blockRevRun } : {}),
        });
      } else if (node.type === 'equation') {
        const latex = typeof node.latex === 'string' ? node.latex : '';
        out.push({
          kind: 'blockEquation',
          latex,
          ...(listItem ? { listItem } : {}),
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
          omml: await resolveOmml(latex, true),
          ...(blockRevRun ? { reviewRun: blockRevRun } : {}),
        });
      } else if (node.type === 'img' || node.type === 'image') {
        const url = typeof node.url === 'string' ? node.url : '';
        const alt = typeof node.alt === 'string' ? node.alt : undefined;
        const img = url ? await resolveImg(url, alt) : null;
        if (img) {
          const captionNodes = Array.isArray(node.caption)
            ? (node.caption as readonly NodeJSON[])
            : plainTextOfNodes(node.children).length > 0 ||
                node.children.some(isElementNode)
              ? node.children
              : undefined;
          const caption = captionNodes
            ? await compileInlines(captionNodes, root, cursor + 1)
            : undefined;
          out.push(
            defined({
              alt,
              caption: caption?.length ? caption : undefined,
              heightPx: isPosNum(node.height)
                ? node.height
                : isPosNum(node.naturalHeight)
                  ? node.naturalHeight
                  : undefined,
              image: img,
              kind: 'blockImage',
              listItem,
              mainBlockIndex,
              reviewRun: blockRevRun,
              widthPx: isPosNum(node.width) ? node.width : undefined,
            }) as DocxBlock
          );
        } else if (alt || listItem) {
          out.push({
            children: alt ? [{ kind: 'text', text: alt }] : [],
            kind: 'paragraph',
            ...(listItem ? { listItem } : {}),
            ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
          });
        }
      } else if (
        node.type === 'codeBlock' ||
        node.type === 'code_block' ||
        node.type === 'code'
      ) {
        const lang = typeof node.lang === 'string' ? node.lang : undefined;
        const hasLineChildren = node.children.some(
          (c) =>
            isElementNode(c) &&
            (c.type === 'codeLine' || c.type === 'code_line')
        );
        if (hasLineChildren) {
          let lc = cursor + 1;
          const codeBlocks: DocxBlock[] = [];
          for (const line of node.children) {
            const lw = nodeWidth(target.schema, line);
            if (isElementNode(line)) {
              const inlines = await compileInlines(line.children, root, lc + 1);
              codeBlocks.push({
                children: inlines,
                ...(lang ? { codeLanguage: lang } : {}),
                isCodeBlock: true,
                kind: 'paragraph',
                ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
              });
            }
            lc += lw;
          }
          out.push(...attachListItem(codeBlocks, listItem));
        } else {
          const inlines = await compileInlines(node.children, root, cursor + 1);
          out.push({
            children: inlines,
            ...(lang ? { codeLanguage: lang } : {}),
            isCodeBlock: true,
            kind: 'paragraph',
            ...(listItem ? { listItem } : {}),
            ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
          });
        }
      } else if (node.type === 'callout') {
        const icon = typeof node.icon === 'string' ? node.icon : undefined;
        const variant =
          typeof node.variant === 'string' ? node.variant : undefined;
        const bodyBlocks = await compileBlocks(node.children, root, cursor + 1);
        const cells: DocxTableCell[] = [];
        if (icon) {
          cells.push({
            children: [
              { children: [{ kind: 'text', text: icon }], kind: 'paragraph' },
            ],
            isCalloutIcon: true,
            widthPx: 36,
          });
        }
        cells.push({
          children:
            bodyBlocks.length > 0
              ? bodyBlocks
              : [{ children: [], kind: 'paragraph' }],
        });
        out.push(
          defined({
            borders: 'none',
            calloutVariant: variant,
            isCallout: true,
            kind: 'table',
            listItem,
            mainBlockIndex,
            rows: [{ cells }],
          }) as DocxTable
        );
      } else if (node.type === 'columnGroup' || node.type === 'column_group') {
        const cells: DocxTableCell[] = [];
        let cc = cursor + 1;
        for (const col of node.children) {
          const cw = nodeWidth(target.schema, col);
          if (isElementNode(col)) {
            const colBlocks = await compileBlocks(col.children, root, cc + 1);
            cells.push({
              children:
                colBlocks.length > 0
                  ? colBlocks
                  : [{ children: [], kind: 'paragraph' }],
            });
          }
          cc += cw;
        }
        out.push({
          borders: 'none',
          kind: 'table',
          ...(listItem ? { listItem } : {}),
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
          rows: [{ cells }],
        });
      } else if (node.type === 'toc') {
        out.push(
          compileTocBlock(
            node,
            tocHeadings,
            listItem,
            mainBlockIndex,
            blockRevRun
          )
        );
      } else if (node.type === 'details') {
        const inner = await compileBlocks(
          node.children,
          root,
          cursor + 1,
          false,
          listTracker
        );
        out.push(...attachListItem(inner, listItem, true));
      } else {
        // Paragraph, heading, list item, caption, or custom element
        const hLevel = headingLevelOf(node);
        if (hLevel === undefined && !KNOWN_BLOCK_TYPES.has(node.type)) {
          diagnostics.push(
            docxUnsupportedContent({
              action: 'replaced',
              feature: node.type,
              impact: 'lossy',
              message: `Block element "${node.type}" has no DOCX export mapping.`,
              pos: cursor,
              root,
            })
          );
        }
        const bp = extractBlockProps(node, target, listItem);
        const isContainer = node.children.some(
          (c) =>
            isElementNode(c) &&
            !target.schema.nodes.get(c.type)?.inline &&
            c.type !== 'a' &&
            c.type !== 'link' &&
            c.type !== 'mention' &&
            c.type !== 'inlineEquation' &&
            c.type !== 'footnoteReference' &&
            c.type !== 'date' &&
            c.type !== 'field' &&
            c.type !== 'crossRef'
        );
        if (isContainer) {
          out.push(
            ...(await compileBlocks(
              node.children,
              root,
              cursor + 1,
              false,
              listTracker
            ))
          );
        } else {
          const inlines = await compileInlines(node.children, root, cursor + 1);
          const headingBookmark =
            hLevel !== undefined ? headingBookmarkByNode.get(node) : undefined;
          const para: DocxParagraph = defined({
            ...bp,
            bookmark: bp.bookmark ?? headingBookmark,
            children: inlines,
            kind: 'paragraph',
            mainBlockIndex,
            namedBookmark: bp.bookmark,
            paragraphBreakRevision: breakRev,
            previousAlign:
              blockPropRev &&
              typeof blockPropRev.previous.textAlign === 'string'
                ? (blockPropRev.previous.textAlign as DocxBlockProps['align'])
                : undefined,
            previousStyle:
              blockPropRev && typeof blockPropRev.previous.style === 'string'
                ? (blockPropRev.previous
                    .style as DocxParagraph['previousStyle'])
                : undefined,
            structureRevision: blockPropRev?.revision,
            style: hLevel !== undefined ? HEADING_STYLE[hLevel - 1] : undefined,
          }) as DocxParagraph;
          out.push(para);
        }
      }

      if (node.locked === true) {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'lock',
            impact: 'lossless',
            message: 'Block lock settings are not exported to Word documents.',
            pos: cursor,
            root,
          })
        );
      }

      cursor = end;
    }

    await emitBlockDelOnce(cursor);
    return out;
  };

  const blocks = await compileBlocks(document.children, 'main', 0, true);

  // Compile header/footer named roots referenced by page settings
  const storyBlocks = new Map<string, readonly DocxBlock[]>();
  const storyRoots = collectPageLayoutStoryRoots(pageSettings);
  for (const rootName of storyRoots) {
    const rootNodes =
      document.roots && Object.hasOwn(document.roots, rootName)
        ? document.roots[rootName]
        : undefined;
    if (!rootNodes) continue;
    renderedRoots.add(rootName);
    storyBlocks.set(
      rootName,
      await compileBlocks(rootNodes, rootName, 0, true)
    );
  }

  const compiledComments = await compileDocxComments({
    commentNumericId,
    comments,
    compileBlocks,
    diagnostics,
    target,
  });

  diagnostics.push(
    ...collectListDiagnostics(document, target, renderedRoots),
    ...collectQuoteDiagnostics(document.children, target)
  );

  return {
    blocks,
    comments: compiledComments,
    diagnostics,
    footnotes,
    renderedRoots,
    ...(reviewPlan.reviewRecords
      ? {
          reviewLayout: computeReviewLayoutMap(document, target.schema),
          reviewRecords: reviewPlan.reviewRecords,
        }
      : {}),
    storyBlocks,
  };
};
