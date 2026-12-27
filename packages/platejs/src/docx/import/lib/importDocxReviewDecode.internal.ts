import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Range,
} from '../../../core';
import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxImportBlockProps,
  DocxFormatDiagnosticInput,
  DocxImportBlock,
  DocxImportInline,
} from '../../internal/docxMappingTypes.internal';
import {
  type AuthoredMark,
  dequal,
  type EditorDocumentValue,
  type Value,
} from '../../internal/plateAdapter.internal';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import { fromDocxCellBorders } from '../../internal/tableBorders';
import type { DocxDiagnostic } from '../../internal/types';
import { rootValue } from './importDocxHelpers.internal';
import type {
  DecodeDocxNode,
  DocxImportTarget,
  DocxSchemaRepairDiagnostic,
  DocxStoryTargetContext,
} from './importDocxTypes.internal';
import type {
  ActiveWordRevision,
  CollectedWordRevision,
  WordBlockNode,
  ReadWordStoryResult,
} from './readWordTypes';
import {
  reviewLoss,
  type VerifiedReviewBindings,
  mapBodySpansThroughDecoded,
  substituteReviewBindings,
} from './reviewRestore';
import { canonicalizeValue } from './verifyReviewMatcher.internal';

const normalizeAuthoredMarks = (
  marks: readonly AuthoredMark[]
): readonly AuthoredMark[] => {
  const byKey = new Map<string, AuthoredMark>();

  for (const mark of marks) {
    const key = JSON.stringify(canonicalizeValue(mark));

    if (!byKey.has(key)) byKey.set(key, Object.freeze({ ...mark }));
  }

  return Object.freeze(
    [...byKey.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([, mark]) => mark)
  );
};

type FormatMarkValue = NonNullable<
  Extract<AuthoredMark, { kind: 'format' }>['before']
>;

export type StoryRevisionHelper = Readonly<{
  addAuthoredMarksDeep: <T extends Descendant>(
    node: T,
    extra: readonly AuthoredMark[]
  ) => T;
  buildFormatTags: (
    revId: string,
    oldProps: Readonly<Record<string, unknown>>,
    newProps: Readonly<Record<string, unknown>>,
    skipKeys?: ReadonlySet<string>
  ) => readonly AuthoredMark[];
  isVisible: (active: readonly ActiveWordRevision[]) => boolean;
  mergeAuthoredMarks: <T extends Descendant>(
    node: T,
    extra: readonly AuthoredMark[]
  ) => T;
  revisionsById: ReadonlyMap<string, CollectedWordRevision>;
  toAuthoredMarks: (
    active: readonly ActiveWordRevision[]
  ) => readonly AuthoredMark[];
  withAuthored: <T extends Descendant>(
    node: T,
    active: readonly ActiveWordRevision[]
  ) => T;
}>;

export const createStoryRevisionHelper = (
  mode: 'proposed' | 'review',
  revisions: readonly CollectedWordRevision[],
  selectedRevisionIds: ReadonlySet<string>
): StoryRevisionHelper => {
  const revisionsById = new Map(revisions.map((r) => [r.id, r]));

  const isVisible = (active: readonly ActiveWordRevision[]) =>
    mode === 'review' ||
    active.every(({ id, mode: revMode }) =>
      revMode === 'insert'
        ? selectedRevisionIds.has(id)
        : !selectedRevisionIds.has(id)
    );

  const pairedMoveNames = new Set<string>();
  const moveFromAuthorByName = new Map<string, string>();
  const moveToAuthorByName = new Map<string, string>();

  for (const rev of revisions) {
    if (!rev.moveName) continue;
    if (rev.kind === 'moveFrom') {
      moveFromAuthorByName.set(rev.moveName, rev.authorId);
    } else if (rev.kind === 'moveTo') {
      moveToAuthorByName.set(rev.moveName, rev.authorId);
    }
  }
  for (const [moveName, fromAuthor] of moveFromAuthorByName) {
    if (moveToAuthorByName.get(moveName) === fromAuthor) {
      pairedMoveNames.add(moveName);
    }
  }

  const changeIdFor = (rev: CollectedWordRevision) =>
    rev.moveName && pairedMoveNames.has(rev.moveName)
      ? `docx-move-${rev.moveName}`
      : `docx-${rev.id}`;

  const toAuthoredMarks = (
    active: readonly ActiveWordRevision[]
  ): readonly AuthoredMark[] => {
    if (mode !== 'review' || active.length === 0) return [];
    const marks: AuthoredMark[] = [];

    for (const { id, mode: revMode } of active) {
      const rev = revisionsById.get(id);

      if (!rev) continue;
      const isPairedMove = Boolean(
        rev.moveName && pairedMoveNames.has(rev.moveName)
      );

      marks.push({
        at: rev.createdAt,
        author: rev.authorId,
        change: changeIdFor(rev),
        ...(isPairedMove && rev.moveName
          ? { inc: `docx-move:${rev.moveName}`, move: rev.moveName }
          : {}),
        kind: revMode,
      });
    }

    return marks.length > 0 ? normalizeAuthoredMarks(marks) : [];
  };

  const mergeAuthoredMarks = <T extends Descendant>(
    node: T,
    extra: readonly AuthoredMark[]
  ): T => {
    if (extra.length === 0) return node;
    const existing = Array.isArray((node as Record<string, unknown>).authored)
      ? ((node as Record<string, unknown>).authored as AuthoredMark[])
      : [];

    return {
      ...node,
      authored: normalizeAuthoredMarks([...existing, ...extra]),
    };
  };

  const addAuthoredMarksDeep = <T extends Descendant>(
    node: T,
    extra: readonly AuthoredMark[]
  ): T => {
    if (extra.length === 0) return node;
    const marked = mergeAuthoredMarks(node, extra);

    if (!isElementNode(marked)) return marked;

    return {
      ...marked,
      children: marked.children.map((child) =>
        addAuthoredMarksDeep(child, extra)
      ),
    };
  };

  const buildFormatTags = (
    revId: string,
    oldProps: Readonly<Record<string, unknown>>,
    newProps: Readonly<Record<string, unknown>>,
    skipKeys?: ReadonlySet<string>
  ): readonly AuthoredMark[] => {
    const rev = revisionsById.get(revId);

    if (!rev) return [];
    const keys = new Set([...Object.keys(oldProps), ...Object.keys(newProps)]);
    const tags: AuthoredMark[] = [];
    const change = changeIdFor(rev);

    for (const key of keys) {
      if (skipKeys?.has(key)) continue;
      const oldVal = oldProps[key];
      const newVal = newProps[key];

      if (dequal(oldVal, newVal)) continue;
      tags.push({
        at: rev.createdAt,
        author: rev.authorId,
        ...(oldVal !== undefined ? { before: oldVal } : {}),
        change,
        id: `${change}:${key}`,
        key,
        kind: 'format',
        write:
          newVal === undefined
            ? { kind: 'remove' }
            : { kind: 'set', value: newVal as FormatMarkValue },
      });
    }

    return tags;
  };

  const withAuthored = <T extends Descendant>(
    node: T,
    active: readonly ActiveWordRevision[]
  ): T => mergeAuthoredMarks(node, toAuthoredMarks(active));

  return {
    addAuthoredMarksDeep,
    buildFormatTags,
    isVisible,
    mergeAuthoredMarks,
    revisionsById,
    toAuthoredMarks,
    withAuthored,
  };
};

const BLOCK_FORMAT_SKIP_KEYS = new Set(['authored', 'children', 'id']);

export type BlockFormatRevisionContext = Readonly<{
  applyBlockProps: (
    node: Descendant,
    props: DocxImportBlockProps | undefined
  ) => Descendant;
  decodeNode: DecodeDocxNode;
  defaultBlockType: string;
  mode: 'proposed' | 'review';
  revisionHelper: StoryRevisionHelper;
  selectedRevisionIds: ReadonlySet<string>;
}>;

export const applyBlockFormatRevision = (
  ctx: BlockFormatRevisionContext,
  decoded: Descendant | readonly Descendant[],
  block: Extract<WordBlockNode, { kind: 'heading' | 'paragraph' }>
): Descendant | readonly Descendant[] => {
  const fmt = block.formatRevision;

  if (!fmt || Array.isArray(decoded) || !isElementNode(decoded)) {
    return decoded;
  }
  const dummyChildren: Descendant[] = [{ text: '' }];
  let prevNode: Descendant | null = null;
  const prevMatch = ctx.decodeNode(
    fmt.previousKind === 'heading'
      ? {
          children: [],
          kind: 'heading',
          level: fmt.previousLevel ?? 1,
          ...(fmt.previousProps ? { props: fmt.previousProps } : {}),
        }
      : {
          children: [],
          kind: 'paragraph',
          ...(fmt.previousProps ? { props: fmt.previousProps } : {}),
        },
    { decodeInlines: () => dummyChildren, report: () => {} }
  );

  if (
    prevMatch?.decoded &&
    (isElementNode(prevMatch.decoded) || isTextNode(prevMatch.decoded))
  ) {
    prevNode = prevMatch.decoded;
  }
  if (!prevNode) {
    prevNode = { children: dummyChildren, type: ctx.defaultBlockType };
  }
  if (fmt.previousProps) {
    prevNode = ctx.applyBlockProps(prevNode, fmt.previousProps);
  }
  const newWithProps = block.props
    ? ctx.applyBlockProps(decoded, block.props)
    : decoded;

  if (!isElementNode(prevNode) || !isElementNode(newWithProps)) {
    return decoded;
  }
  if (ctx.mode === 'review') {
    const tags = ctx.revisionHelper.buildFormatTags(
      fmt.id,
      prevNode,
      newWithProps,
      BLOCK_FORMAT_SKIP_KEYS
    );

    return ctx.revisionHelper.mergeAuthoredMarks(newWithProps, tags);
  }
  if (!ctx.selectedRevisionIds.has(fmt.id)) {
    const { children } = newWithProps;
    const { children: _oldChildren, ...oldRest } = prevNode as Record<
      string,
      unknown
    >;

    return { ...oldRest, children } as Descendant;
  }

  return newWithProps;
};

type WordTableBlock = Extract<WordBlockNode, { kind: 'table' }>;
type WordTableRow = WordTableBlock['rows'][number];

const toPlateVAlign = (
  val: 'bottom' | 'center' | 'top' | undefined
): 'bottom' | 'middle' | undefined =>
  val === 'center' ? 'middle' : val === 'bottom' ? 'bottom' : undefined;

const pickDefined = (
  source: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};

  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }

  return out;
};

const CELL_FORMAT_KEYS = ['backgroundColor', 'borders', 'verticalAlign'];

const applyTableReviewMarks = ({
  decoded,
  diagnostics,
  part,
  revisionHelper,
  tablePropRev,
  visibleColumnWidthsPx,
  visibleRows,
}: Readonly<{
  decoded: Descendant;
  diagnostics: DocxDiagnostic[];
  part: string;
  revisionHelper: StoryRevisionHelper;
  tablePropRev: WordTableBlock['propertyRevision'];
  visibleColumnWidthsPx: readonly number[] | undefined;
  visibleRows: readonly WordTableRow[];
}>): Descendant => {
  if (
    !isElementNode(decoded) ||
    decoded.children.length !== visibleRows.length
  ) {
    return decoded;
  }

  const {
    addAuthoredMarksDeep,
    buildFormatTags,
    mergeAuthoredMarks,
    toAuthoredMarks,
  } = revisionHelper;

  const applyPropFormatRevision = (
    node: Descendant,
    revId: string,
    oldProps: Record<string, unknown>,
    newProps: Record<string, unknown>
  ): Descendant => {
    const tags = buildFormatTags(revId, oldProps, newProps);

    return tags.length > 0 ? mergeAuthoredMarks(node, tags) : node;
  };

  const firstRowRev = visibleRows[0]?.revision;
  const allRowsSameInsert =
    firstRowRev?.mode === 'insert' &&
    visibleRows.every(
      (r) => r.revision?.mode === 'insert' && r.revision.id === firstRowRev.id
    );

  const firstRowCells = visibleRows[0]?.cells ?? [];
  const colRevMap = new Map<string, ActiveWordRevision>();

  for (const c of firstRowCells) {
    if (c.revision) {
      colRevMap.set(`${c.revision.mode}:${c.revision.id}`, c.revision);
    }
  }
  const hasConflictingColumnRevisions = colRevMap.size > 1;

  if (hasConflictingColumnRevisions) {
    diagnostics.push(
      docxLossyContent({
        feature: 'table-column-revision',
        message:
          'A Word table with multiple pending column revisions cannot be represented as one grid change and was flattened.',
        part,
      })
    );
  }

  const markedChildren = decoded.children.map((rowChild, idx) => {
    const visibleRow = visibleRows[idx];
    let markedRow: Descendant = rowChild;

    if (
      visibleRow &&
      isElementNode(markedRow) &&
      markedRow.children.length === visibleRow.cells.length &&
      visibleRow.cells.some(
        (c) => c.revision !== undefined || c.propertyRevision !== undefined
      )
    ) {
      markedRow = {
        ...markedRow,
        children: markedRow.children.flatMap((cellChild, cellIdx) => {
          const visibleCell = visibleRow.cells[cellIdx];

          if (
            hasConflictingColumnRevisions &&
            visibleCell?.revision?.mode === 'delete'
          ) {
            return [];
          }
          let markedCell: Descendant = cellChild;

          if (visibleCell?.propertyRevision && isElementNode(markedCell)) {
            const prevProp = visibleCell.propertyRevision;
            const prevBg =
              prevProp.previousBackgroundColor?.trim() || undefined;
            const prevBorders = fromDocxCellBorders(prevProp.previousBorders);
            const prevVAlign = toPlateVAlign(prevProp.previousVerticalAlign);

            markedCell = applyPropFormatRevision(
              markedCell,
              prevProp.id,
              pickDefined(
                {
                  backgroundColor: prevBg,
                  borders: prevBorders,
                  verticalAlign: prevVAlign,
                },
                CELL_FORMAT_KEYS
              ),
              pickDefined(markedCell, CELL_FORMAT_KEYS)
            );
          }

          const cellRev = hasConflictingColumnRevisions
            ? undefined
            : visibleCell?.revision;

          return [
            cellRev
              ? addAuthoredMarksDeep(markedCell, toAuthoredMarks([cellRev]))
              : markedCell,
          ];
        }),
      };
    }

    if (visibleRow?.propertyRevision && isElementNode(markedRow)) {
      const prevH = visibleRow.propertyRevision.previousMinHeightPx;

      markedRow = applyPropFormatRevision(
        markedRow,
        visibleRow.propertyRevision.id,
        prevH !== undefined && prevH > 0 ? { height: prevH } : {},
        pickDefined(markedRow, ['height'])
      );
    }
    const rowRev = visibleRow?.revision;

    return rowRev
      ? addAuthoredMarksDeep(markedRow, toAuthoredMarks([rowRev]))
      : markedRow;
  });

  let tableWithRows: Descendant = {
    ...decoded,
    ...(hasConflictingColumnRevisions &&
    visibleColumnWidthsPx &&
    visibleColumnWidthsPx.length === firstRowCells.length &&
    'columnWidths' in decoded
      ? {
          columnWidths: visibleColumnWidthsPx.filter(
            (_w, idx) => firstRowCells[idx]?.revision?.mode !== 'delete'
          ),
        }
      : {}),
    children: markedChildren,
  };

  // Align table.columnWidths with proposed widths and record accepted widths
  // as a format mark when a single column insertion/deletion is present.
  if (
    colRevMap.size === 1 &&
    visibleColumnWidthsPx &&
    visibleColumnWidthsPx.length === firstRowCells.length &&
    'columnWidths' in tableWithRows
  ) {
    const [onlyColRev] = colRevMap.values();
    const proposedWidths = visibleColumnWidthsPx.filter(
      (_w, idx) => firstRowCells[idx]?.revision?.mode !== 'delete'
    );
    const acceptedWidths = visibleColumnWidthsPx.filter(
      (_w, idx) => firstRowCells[idx]?.revision?.mode !== 'insert'
    );
    const colMark = toAuthoredMarks([onlyColRev])[0];

    if (
      colMark &&
      proposedWidths.length > 0 &&
      acceptedWidths.length > 0 &&
      JSON.stringify(proposedWidths) !== JSON.stringify(acceptedWidths)
    ) {
      tableWithRows = mergeAuthoredMarks(
        { ...tableWithRows, columnWidths: proposedWidths },
        [
          {
            at: colMark.at,
            author: colMark.author,
            before: acceptedWidths,
            change: colMark.change,
            id: `${colMark.change}:columnWidths`,
            key: 'columnWidths',
            kind: 'format',
            write: { kind: 'set', value: proposedWidths },
          },
        ]
      );
    }
  }

  if (tablePropRev && isElementNode(tableWithRows)) {
    const tblRec = tableWithRows as Record<string, unknown>;
    const oldTblProps: Record<string, unknown> = {};
    const newTblProps: Record<string, unknown> = {};

    if (tablePropRev.hasMarginLeftChange) {
      if (
        tablePropRev.previousMarginLeftPx !== undefined &&
        tablePropRev.previousMarginLeftPx > 0
      ) {
        oldTblProps.marginLeft = tablePropRev.previousMarginLeftPx;
      }
      if (tblRec.marginLeft !== undefined) {
        newTblProps.marginLeft = tblRec.marginLeft;
      }
    }
    if (tablePropRev.hasColumnWidthsChange && colRevMap.size === 0) {
      if (tablePropRev.previousColumnWidthsPx) {
        oldTblProps.columnWidths = [...tablePropRev.previousColumnWidthsPx];
      }
      if (tblRec.columnWidths !== undefined) {
        newTblProps.columnWidths = tblRec.columnWidths;
      }
    }
    tableWithRows = applyPropFormatRevision(
      tableWithRows,
      tablePropRev.id,
      oldTblProps,
      newTblProps
    );
  }

  return allRowsSameInsert
    ? mergeAuthoredMarks(tableWithRows, toAuthoredMarks([firstRowRev]))
    : tableWithRows;
};

type TableBlockDecodeContext = Readonly<{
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

type ReviewPipelineInput<V extends Value> = Readonly<{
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

type ReviewPipelineResult<V extends Value> = Readonly<{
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
