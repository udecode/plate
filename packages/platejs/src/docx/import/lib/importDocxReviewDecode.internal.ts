import { type Descendant, isElementNode, isTextNode } from '../../../core';
import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxFormatDiagnosticInput,
  DocxImportBlock,
  DocxImportBlockProps,
  DocxImportInline,
} from '../../internal/docxMappingTypes.internal';
import {
  type AuthoredMark,
  dequal,
} from '../../internal/plateAdapter.internal';
import { fromDocxCellBorders } from '../../internal/tableBorders';
import type { DocxDiagnostic } from '../../internal/types';
import type {
  DecodeDocxNode,
  DocxStoryTargetContext,
} from './importDocxTypes.internal';
import type {
  ActiveWordRevision,
  CollectedWordRevision,
  WordBlockNode,
} from './readWordDocument';

const canonicalAuthoredMarkKey = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalAuthoredMarkKey(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;

    return `{${Object.keys(record)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalAuthoredMarkKey(record[key])}`
      )
      .join(',')}}`;
  }

  return `${typeof value}:${JSON.stringify(value)}`;
};

const normalizeAuthoredMarks = (
  marks: readonly AuthoredMark[]
): readonly AuthoredMark[] => {
  const byKey = new Map<string, AuthoredMark>();

  for (const mark of marks) {
    const key = canonicalAuthoredMarkKey(mark);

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
  const {
    addAuthoredMarksDeep,
    buildFormatTags,
    isVisible,
    mergeAuthoredMarks,
    toAuthoredMarks,
  } = revisionHelper;
  const hasTableDecoders = target.elementDecoders.has('table');
  const cachedCells = new Map<object, Descendant[]>();
  const getCellChildren = (cell: { children: readonly WordBlockNode[] }) => {
    let decodedCell = cachedCells.get(cell);

    if (!decodedCell) {
      decodedCell = decodeWordBlocks(cell.children, false);
      cachedCells.set(cell, decodedCell);
    }

    return decodedCell;
  };

  const visibleRows = block.rows
    .filter((row) => !row.revision || isVisible([row.revision]))
    .map((row) => ({
      ...row,
      cells: row.cells.filter(
        (cell) => !cell.revision || isVisible([cell.revision])
      ),
    }))
    .filter((row) => row.cells.length > 0);

  if (visibleRows.length === 0) {
    return null;
  }

  const visibleColumnWidthsPx =
    block.columnWidthsPx && block.rows[0]
      ? block.rows[0].cells.length === block.columnWidthsPx.length
        ? block.columnWidthsPx.filter((_, colIdx) => {
            const cell = block.rows[0]?.cells[colIdx];

            return !cell?.revision || isVisible([cell.revision]);
          })
        : block.columnWidthsPx
      : block.columnWidthsPx;

  const tablePropRev = block.propertyRevision;
  const usePrevTableProps =
    mode !== 'review' &&
    tablePropRev !== undefined &&
    !selectedRevisionIds.has(tablePropRev.id);
  const effectiveColumnWidthsPx =
    usePrevTableProps && tablePropRev.hasColumnWidthsChange
      ? tablePropRev.previousColumnWidthsPx
      : visibleColumnWidthsPx;
  const effectiveMarginLeftPx =
    usePrevTableProps && tablePropRev.hasMarginLeftChange
      ? tablePropRev.previousMarginLeftPx
      : block.marginLeftPx;

  if (hasTableDecoders) {
    const cellDecoded = new Map<DocxImportBlock[], Descendant[]>();
    const irRows = visibleRows.map((row) => {
      const rowPropRev = row.propertyRevision;
      const usePrevRowProps =
        mode !== 'review' &&
        rowPropRev !== undefined &&
        !selectedRevisionIds.has(rowPropRev.id);
      const rowMinHeightPx = usePrevRowProps
        ? rowPropRev.previousMinHeightPx
        : row.minHeightPx;

      return {
        cells: row.cells.map((cell) => {
          const marker: DocxImportBlock[] = [];
          const cellPropRev = cell.propertyRevision;
          const usePrevCellProps =
            mode !== 'review' &&
            cellPropRev !== undefined &&
            !selectedRevisionIds.has(cellPropRev.id);
          const bgColor = usePrevCellProps
            ? cellPropRev.previousBackgroundColor
            : cell.backgroundColor;
          const cellBorders = usePrevCellProps
            ? cellPropRev.previousBorders
            : cell.borders;
          const cellVAlign = usePrevCellProps
            ? cellPropRev.previousVerticalAlign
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
    const tableMatch = target.tryDecodeElement('table', (decoder) =>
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
    );
    const decoded = tableMatch?.decoded;

    if (decoded) {
      let finalTable: Descendant | readonly Descendant[] = decoded;

      if (
        mode === 'review' &&
        !Array.isArray(decoded) &&
        isElementNode(decoded) &&
        decoded.children.length === visibleRows.length
      ) {
        const firstRowRev = visibleRows[0]?.revision;
        const allRowsSameInsert =
          firstRowRev?.mode === 'insert' &&
          visibleRows.every(
            (r) =>
              r.revision?.mode === 'insert' && r.revision.id === firstRowRev.id
          );
        const toPlateVAlign = (
          val: 'bottom' | 'center' | 'top' | undefined
        ): 'bottom' | 'middle' | undefined =>
          val === 'center' ? 'middle' : val === 'bottom' ? 'bottom' : undefined;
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
            markedRow.children.length === visibleRow.cells.length
          ) {
            const hasCellRevs = visibleRow.cells.some(
              (c) =>
                c.revision !== undefined || c.propertyRevision !== undefined
            );

            if (hasCellRevs) {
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

                  if (
                    visibleCell?.propertyRevision &&
                    isElementNode(markedCell)
                  ) {
                    const cellRec = markedCell as Record<string, unknown>;
                    const prevProp = visibleCell.propertyRevision;
                    const prevBg =
                      prevProp.previousBackgroundColor?.trim() || undefined;
                    const prevBorders = fromDocxCellBorders(
                      prevProp.previousBorders
                    );
                    const prevVAlign = toPlateVAlign(
                      prevProp.previousVerticalAlign
                    );
                    const oldCellProps: Record<string, unknown> = {
                      ...(prevBg ? { backgroundColor: prevBg } : {}),
                      ...(prevBorders ? { borders: prevBorders } : {}),
                      ...(prevVAlign ? { verticalAlign: prevVAlign } : {}),
                    };
                    const newCellProps: Record<string, unknown> = {
                      ...(cellRec.backgroundColor !== undefined
                        ? { backgroundColor: cellRec.backgroundColor }
                        : {}),
                      ...(cellRec.borders !== undefined
                        ? { borders: cellRec.borders }
                        : {}),
                      ...(cellRec.verticalAlign !== undefined
                        ? { verticalAlign: cellRec.verticalAlign }
                        : {}),
                    };
                    const cellFmtTags = buildFormatTags(
                      prevProp.id,
                      oldCellProps,
                      newCellProps
                    );

                    if (cellFmtTags.length > 0) {
                      markedCell = mergeAuthoredMarks(markedCell, cellFmtTags);
                    }
                  }

                  const cellRev = hasConflictingColumnRevisions
                    ? undefined
                    : visibleCell?.revision;

                  return [
                    cellRev
                      ? addAuthoredMarksDeep(
                          markedCell,
                          toAuthoredMarks([cellRev])
                        )
                      : markedCell,
                  ];
                }),
              };
            }
          }
          if (visibleRow?.propertyRevision && isElementNode(markedRow)) {
            const rowRec = markedRow as Record<string, unknown>;
            const prevH = visibleRow.propertyRevision.previousMinHeightPx;
            const rowFmtTags = buildFormatTags(
              visibleRow.propertyRevision.id,
              prevH !== undefined && prevH > 0 ? { height: prevH } : {},
              rowRec.height !== undefined ? { height: rowRec.height } : {}
            );

            if (rowFmtTags.length > 0) {
              markedRow = mergeAuthoredMarks(markedRow, rowFmtTags);
            }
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
              {
                ...tableWithRows,
                columnWidths: proposedWidths,
              },
              [
                {
                  at: colMark.at,
                  author: colMark.author,
                  before: acceptedWidths,
                  change: colMark.change,
                  id: `${colMark.change}:columnWidths`,
                  key: 'columnWidths',
                  kind: 'format',
                  write: {
                    kind: 'set',
                    value: proposedWidths,
                  },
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
              oldTblProps.columnWidths = [
                ...tablePropRev.previousColumnWidthsPx,
              ];
            }
            if (tblRec.columnWidths !== undefined) {
              newTblProps.columnWidths = tblRec.columnWidths;
            }
          }
          const tblFmtTags = buildFormatTags(
            tablePropRev.id,
            oldTblProps,
            newTblProps
          );

          if (tblFmtTags.length > 0) {
            tableWithRows = mergeAuthoredMarks(tableWithRows, tblFmtTags);
          }
        }

        finalTable = allRowsSameInsert
          ? mergeAuthoredMarks(tableWithRows, toAuthoredMarks([firstRowRev]))
          : tableWithRows;
      }

      return finalTable;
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
