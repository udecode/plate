import { type Descendant, isElementNode } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import { fromDocxCellBorders } from '../../internal/tableBorders';
import type { DocxDiagnostic } from '../../internal/types';
import type { StoryRevisionHelper } from './importDocxRevisionHelper.internal';
import type { ActiveWordRevision, WordBlockNode } from './readWordTypes';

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

export const applyTableReviewMarks = ({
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
