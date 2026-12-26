import type { Descendant, Range } from '../../../core';
import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxFormatDiagnosticInput,
  DocxImportBlock,
  DocxImportInline,
} from '../../internal/docxMappingTypes.internal';
import type {
  EditorDocumentValue,
  Value,
} from '../../internal/plateAdapter.internal';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import { rootValue } from './importDocxHelpers.internal';
import type { StoryRevisionHelper } from './importDocxRevisionHelper.internal';
import { applyTableReviewMarks } from './importDocxTableReview.internal';
import type {
  DocxImportTarget,
  DocxSchemaRepairDiagnostic,
  DocxStoryTargetContext,
} from './importDocxTypes.internal';
import type { ReadWordStoryResult, WordBlockNode } from './readWordTypes';
import { reviewLoss, type VerifiedReviewBindings } from './reviewRestore';
import {
  mapBodySpansThroughDecoded,
  substituteReviewBindings,
} from './substituteReviewBindings';

export type TableBlockDecodeContext = Readonly<{
  decodeIrBlocks: (items: readonly DocxImportBlock[]) => Descendant[];
  decodeIrInlines: (items: readonly DocxImportInline[]) => Descendant[];
  decodeWordBlocks: (
    blocks: readonly WordBlockNode[],
    topLevel: boolean
  ) => Descendant[];
  diagnostics: DocxDiagnostic[];
  makeReport: () => (input: DocxFormatDiagnosticInput) => void;
  mode: 'proposed' | 'review';
  part: string;
  revisionHelper: StoryRevisionHelper;
  selectedRevisionIds: ReadonlySet<string>;
  target: DocxStoryTargetContext;
}>;

export const decodeWordTableBlock = (
  ctx: TableBlockDecodeContext,
  block: Extract<WordBlockNode, { kind: 'table' }>
): Descendant | readonly Descendant[] | null => {
  const {
    decodeIrBlocks,
    decodeIrInlines,
    decodeWordBlocks,
    diagnostics,
    makeReport,
    mode,
    part,
    revisionHelper,
    selectedRevisionIds,
    target,
  } = ctx;
  const { isVisible } = revisionHelper;
  const cachedCells = new Map<object, Descendant[]>();
  const getCellChildren = (cell: { children: readonly WordBlockNode[] }) => {
    let decodedCell = cachedCells.get(cell);

    if (!decodedCell) {
      decodedCell = decodeWordBlocks(cell.children, false);
      cachedCells.set(cell, decodedCell);
    }

    return decodedCell;
  };
  const shouldUsePrevProps = (
    rev: Readonly<{ id: string }> | undefined
  ): boolean =>
    mode !== 'review' && rev !== undefined && !selectedRevisionIds.has(rev.id);

  const visibleRows = block.rows
    .filter((row) => !row.revision || isVisible([row.revision]))
    .map((row) => ({
      ...row,
      cells: row.cells.filter(
        (cell) => !cell.revision || isVisible([cell.revision])
      ),
    }))
    .filter((row) => row.cells.length > 0);

  if (visibleRows.length === 0) return null;

  const visibleColumnWidthsPx =
    block.columnWidthsPx &&
    block.rows[0]?.cells.length === block.columnWidthsPx.length
      ? block.columnWidthsPx.filter((_, colIdx) => {
          const cell = block.rows[0]?.cells[colIdx];

          return !cell?.revision || isVisible([cell.revision]);
        })
      : block.columnWidthsPx;

  const tablePropRev = block.propertyRevision;
  const usePrevTable = shouldUsePrevProps(tablePropRev);
  const effectiveColumnWidthsPx =
    usePrevTable && tablePropRev?.hasColumnWidthsChange
      ? tablePropRev.previousColumnWidthsPx
      : visibleColumnWidthsPx;
  const effectiveMarginLeftPx =
    usePrevTable && tablePropRev?.hasMarginLeftChange
      ? tablePropRev.previousMarginLeftPx
      : block.marginLeftPx;

  if (target.elementDecoders.has('table')) {
    const cellDecoded = new Map<DocxImportBlock[], Descendant[]>();
    const irRows = visibleRows.map((row) => {
      const rowMinHeightPx = shouldUsePrevProps(row.propertyRevision)
        ? row.propertyRevision?.previousMinHeightPx
        : row.minHeightPx;

      return {
        cells: row.cells.map((cell) => {
          const marker: DocxImportBlock[] = [];
          const usePrevCell = shouldUsePrevProps(cell.propertyRevision);
          const bgColor = usePrevCell
            ? cell.propertyRevision?.previousBackgroundColor
            : cell.backgroundColor;
          const cellBorders = usePrevCell
            ? cell.propertyRevision?.previousBorders
            : cell.borders;
          const cellVAlign = usePrevCell
            ? cell.propertyRevision?.previousVerticalAlign
            : cell.verticalAlign;

          cellDecoded.set(marker, getCellChildren(cell));

          return {
            ...(bgColor === undefined ? {} : { backgroundColor: bgColor }),
            ...(cellBorders === undefined ? {} : { borders: cellBorders }),
            children: marker,
            ...(cell.colSpan ? { colSpan: cell.colSpan } : {}),
            ...(cell.header ? { header: cell.header } : {}),
            ...(cell.rowSpan ? { rowSpan: cell.rowSpan } : {}),
            ...(cellVAlign === undefined ? {} : { verticalAlign: cellVAlign }),
          };
        }),
        ...(row.cantSplit ? { cantSplit: row.cantSplit } : {}),
        ...(row.header ? { header: row.header } : {}),
        ...(rowMinHeightPx === undefined
          ? {}
          : { minHeightPx: rowMinHeightPx }),
      };
    });
    const decoded = target.tryDecodeElement('table', (decoder) =>
      decoder.decode({
        ...target.readFormatContext(decoder.owner),
        decodeBlocks: (b) =>
          cellDecoded.get(b as DocxImportBlock[]) ?? decodeIrBlocks(b),
        decodeInlines: (i) => decodeIrInlines(i),
        node: {
          ...(effectiveColumnWidthsPx === undefined
            ? {}
            : { columnWidthsPx: effectiveColumnWidthsPx }),
          kind: 'table',
          ...(effectiveMarginLeftPx === undefined
            ? {}
            : { marginLeftPx: effectiveMarginLeftPx }),
          rows: irRows,
        },
        report: makeReport(),
      })
    )?.decoded;

    if (decoded) {
      return mode === 'review' && !Array.isArray(decoded)
        ? applyTableReviewMarks({
            decoded: decoded as Descendant,
            diagnostics,
            part,
            revisionHelper,
            tablePropRev,
            visibleColumnWidthsPx,
            visibleRows,
          })
        : decoded;
    }
  }

  diagnostics.push(
    docxUnsupportedContent({
      action: 'unwrapped',
      feature: 'table',
      impact: 'lossy',
      message: 'DOCX table was unwrapped because no table plugin is installed.',
      part,
    })
  );

  return visibleRows.flatMap((row) =>
    row.cells.flatMap((cell) => getCellChildren(cell))
  );
};

export type ReviewPipelineInput<V extends Value> = Readonly<{
  activeBodyNodeCount: number;
  activeBodySpans: readonly DocxRawBodySpan[];
  diagnostics: DocxDiagnostic[];
  footnoteDefNodes: readonly Descendant[];
  mainDocumentPart: string;
  mainStory: ReadWordStoryResult;
  proposed: EditorDocumentValue<V>;
  repairs: readonly DocxSchemaRepairDiagnostic[];
  resolveAuthorName: (userId: string) => string;
  resultCommentRanges: ReadonlyMap<string, Range>;
  resultDocument: EditorDocumentValue<V>;
  retainSource: boolean;
  review: VerifiedReviewBindings | null;
  revisionIds: ReadonlySet<string>;
  target: DocxImportTarget<V>;
}>;

export type ReviewPipelineResult<V extends Value> = Readonly<{
  activeBodyNodeCount: number;
  activeBodySpans: readonly DocxRawBodySpan[];
  repairs: readonly DocxSchemaRepairDiagnostic[];
  resultCommentRanges: ReadonlyMap<string, Range>;
  resultDocument: EditorDocumentValue<V>;
  reviewPartRestored: boolean;
}>;

export const applyMainStoryReviewPipeline = <V extends Value>(
  input: ReviewPipelineInput<V>
): ReviewPipelineResult<V> => {
  const {
    diagnostics,
    footnoteDefNodes,
    mainDocumentPart,
    mainStory,
    proposed,
    resolveAuthorName,
    retainSource,
    review,
    revisionIds,
    target,
  } = input;

  let {
    activeBodyNodeCount,
    activeBodySpans,
    repairs,
    resultCommentRanges,
    resultDocument,
  } = input;
  let reviewPartRestored = false;

  if (mainStory.revisions.length === 0 && !review) {
    return {
      activeBodyNodeCount,
      activeBodySpans,
      repairs,
      resultCommentRanges,
      resultDocument,
      reviewPartRestored,
    };
  }

  const reviewDecodeDiagnostics: DocxDiagnostic[] = [];
  const decodedReview = target.decodeStory(mainStory.blocks, {
    diagnostics: reviewDecodeDiagnostics,
    droppedProperties: new Map(),
    mode: 'review',
    part: mainDocumentPart,
    revisions: mainStory.revisions,
    selectedRevisionIds: revisionIds,
  });

  for (const diag of reviewDecodeDiagnostics) {
    if (
      diag.code === 'lossy-content' &&
      diag.feature === 'table-column-revision'
    ) {
      diagnostics.push(diag);
    }
  }
  const reviewBodySpans = mapBodySpansThroughDecoded(
    mainStory.bodySpans,
    decodedReview.nodeRangeByBlock
  );

  try {
    const native = target.fitReportedDocument(
      {
        children: rootValue(
          [...decodedReview.nodes, ...footnoteDefNodes],
          target.defaultBlockType
        ),
      },
      decodedReview.endpoints,
      retainSource
    );
    const nativeRepaired = target.repairDocument(
      native.document,
      native.commentRanges
    );

    if (!target.decidesTo(nativeRepaired.document, proposed)) {
      throw new Error('Tracked revisions do not decide to the document.');
    }
    resultDocument = nativeRepaired.document;
    resultCommentRanges = nativeRepaired.commentRanges;
    activeBodySpans = reviewBodySpans;
    activeBodyNodeCount = decodedReview.nodes.length;
    ({ repairs } = native);

    if (review && (review.bindings.size > 0 || review.records !== undefined)) {
      try {
        const substituted = substituteReviewBindings(
          decodedReview,
          review,
          mainDocumentPart,
          diagnostics,
          reviewBodySpans
        );
        const fitted = target.fitReportedDocument(
          {
            children: rootValue(
              [...substituted.nodes, ...footnoteDefNodes],
              target.defaultBlockType
            ),
            ...(review.records === undefined
              ? {}
              : { records: review.records }),
          },
          substituted.endpoints,
          retainSource
        );
        const restoredRepaired = target.repairDocument(
          fitted.document,
          fitted.commentRanges
        );

        if (
          target.verifyRestoredReview(
            restoredRepaired.document,
            proposed,
            nativeRepaired.document,
            native.document,
            new Set(mainStory.revisions.map((rev) => rev.authorId)),
            substituted.hasUnbackedPendingMarks,
            review.bindings.size > 0,
            resolveAuthorName
          )
        ) {
          resultDocument = restoredRepaired.document;
          reviewPartRestored = true;
          resultCommentRanges = restoredRepaired.commentRanges;
          activeBodySpans = substituted.spans;
          activeBodyNodeCount = substituted.nodes.length;
          ({ repairs } = fitted);
        } else {
          diagnostics.push(
            reviewLoss(
              'The DOCX review part did not match the visible Word document, so tracked revisions were read from Word markup instead.',
              mainDocumentPart
            )
          );
        }
      } catch {
        diagnostics.push(
          reviewLoss(
            'The DOCX review part could not be restored, so tracked revisions were read from Word markup instead.',
            mainDocumentPart
          )
        );
      }
    }
  } catch {
    diagnostics.push(
      docxLossyContent({
        feature: 'tracked-revision',
        message: 'Tracked revisions were flattened into the proposed document.',
        part: mainDocumentPart,
      })
    );
  }

  return {
    activeBodyNodeCount,
    activeBodySpans,
    repairs,
    resultCommentRanges,
    resultDocument,
    reviewPartRestored,
  };
};
