import {
  type Descendant,
  type ElementNode as EditorElement,
  isElementNode,
  type Path,
} from '../../../core';
import type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  EditorStateSchemaApi,
} from '../../internal/plateAdapter.internal';
import { toDocxCellBorders } from '../../internal/tableBorders';
import {
  type CellPropertyRevision,
  type CellRevision,
  type DocxRevision,
  gridRoleOf,
  reviewTargetKey,
  type RowPropertyRevision,
  type RowRevision,
  SUPPORTED_CELL_FORMAT_KEYS,
  SUPPORTED_ROW_FORMAT_KEYS,
  type TableGridRevision,
  type TablePropertyRevision,
} from './reviewTypes';

export {
  createGridReviewChecker,
  findTableReviewDiagnostics,
} from './reviewTableDiagnostics';

export type GridRevisionTargets = Readonly<{
  cellPropertyRevisionByTarget: Map<string, CellPropertyRevision>;
  cellRevisionsByTarget: Map<string, CellRevision>;
  rowPropertyRevisionByTarget: Map<string, RowPropertyRevision>;
  rowRevisionsByTarget: Map<string, RowRevision>;
  tableGridRevisionByTarget: Map<string, TableGridRevision>;
  tablePropertyRevisionByTarget: Map<string, TablePropertyRevision>;
}>;

export const recordGridElementRevisions = (
  options: Readonly<{
    ancestorDeletion: DocxRevision | null;
    ancestorInsertions: readonly DocxRevision[];
    marks: readonly AuthoredDocumentReviewMark[];
    node: EditorElement;
    ownDeletion: AuthoredDocumentReviewMark | undefined;
    ownInsertions: readonly DocxRevision[];
    path: Path;
    review: AuthoredDocumentReview | null;
    reviewOf: (node: Descendant) => AuthoredDocumentReview;
    revisionOf: (mark: AuthoredDocumentReviewMark) => DocxRevision;
    root: string;
    schema: EditorStateSchemaApi;
    targets: GridRevisionTargets;
  }>
): DocxRevision | null => {
  const {
    ancestorDeletion,
    ancestorInsertions,
    marks,
    node,
    ownDeletion,
    ownInsertions,
    path,
    review,
    reviewOf,
    revisionOf,
    root,
    schema,
    targets,
  } = options;
  const role = gridRoleOf(schema, node);
  let nextAncestorDeletion = ancestorDeletion;
  const targetKey = reviewTargetKey(root, 'element', path);

  if (role === 'row') {
    const ownRowDel = ownDeletion ? revisionOf(ownDeletion) : null;
    const ownRowIns = ownInsertions.find(
      (rev) => !ancestorInsertions.some((anc) => anc.id === rev.id)
    );

    if (
      ownRowDel &&
      (!ancestorDeletion || ancestorDeletion.id !== ownRowDel.id)
    ) {
      targets.rowRevisionsByTarget.set(targetKey, {
        kind: 'del',
        revision: ownRowDel,
      });
      nextAncestorDeletion = ownRowDel;
    } else if (ownRowIns) {
      targets.rowRevisionsByTarget.set(targetKey, {
        kind: 'ins',
        revision: ownRowIns,
      });
    }
    const rowPropMark = marks.find(
      (mark) =>
        mark.kind === 'format' &&
        mark.key !== undefined &&
        SUPPORTED_ROW_FORMAT_KEYS.has(mark.key)
    );

    if (rowPropMark && review) {
      const rawAcceptedHeight = review.accepted.height;
      const acceptedMinHeightPx =
        typeof rawAcceptedHeight === 'number' &&
        Number.isFinite(rawAcceptedHeight) &&
        rawAcceptedHeight > 0
          ? rawAcceptedHeight
          : undefined;

      targets.rowPropertyRevisionByTarget.set(targetKey, {
        ...(acceptedMinHeightPx === undefined ? {} : { acceptedMinHeightPx }),
        revision: revisionOf(rowPropMark),
      });
    }
  } else if (role === 'cell') {
    const ownCellDel = marks
      .filter(({ kind }) => kind === 'delete')
      .map(revisionOf)
      .find((rev) => !ancestorDeletion || rev.id !== ancestorDeletion.id);
    const ownCellIns = ownInsertions.find(
      (rev) => !ancestorInsertions.some((anc) => anc.id === rev.id)
    );

    if (ownCellDel) {
      targets.cellRevisionsByTarget.set(targetKey, {
        kind: 'del',
        revision: ownCellDel,
      });
      nextAncestorDeletion = ownCellDel;
    } else if (ownCellIns) {
      targets.cellRevisionsByTarget.set(targetKey, {
        kind: 'ins',
        revision: ownCellIns,
      });
    }
    const cellPropMark = marks.find(
      (mark) =>
        mark.kind === 'format' &&
        mark.key !== undefined &&
        SUPPORTED_CELL_FORMAT_KEYS.has(mark.key)
    );

    if (cellPropMark && review) {
      const rawBg = review.accepted.backgroundColor;
      const acceptedBackgroundColor =
        typeof rawBg === 'string' && rawBg.trim() ? rawBg.trim() : undefined;
      const acceptedBorders = toDocxCellBorders(review.accepted.borders);
      const rawVAlign = review.accepted.verticalAlign;
      const acceptedVerticalAlign =
        rawVAlign === 'middle'
          ? ('center' as const)
          : rawVAlign === 'bottom' || rawVAlign === 'top'
            ? rawVAlign
            : undefined;

      targets.cellPropertyRevisionByTarget.set(targetKey, {
        ...(acceptedBackgroundColor ? { acceptedBackgroundColor } : {}),
        ...(acceptedBorders ? { acceptedBorders } : {}),
        ...(acceptedVerticalAlign ? { acceptedVerticalAlign } : {}),
        revision: revisionOf(cellPropMark),
      });
    }
  } else if (role === 'grid') {
    const widthMark = marks.find(
      (mark) => mark.kind === 'format' && mark.key === 'columnWidths'
    );
    const marginMark = marks.find(
      (mark) => mark.kind === 'format' && mark.key === 'marginLeft'
    );
    const rawAcceptedWidths = review?.accepted?.columnWidths;
    const acceptedWidthsPx =
      Array.isArray(rawAcceptedWidths) &&
      rawAcceptedWidths.every(
        (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
      )
        ? rawAcceptedWidths
        : undefined;

    if (widthMark) {
      targets.tableGridRevisionByTarget.set(targetKey, {
        ...(acceptedWidthsPx ? { acceptedWidthsPx } : {}),
        revision: revisionOf(widthMark),
      });
    }

    const firstRow = node.children.find(
      (child): child is EditorElement =>
        isElementNode(child) && gridRoleOf(schema, child) === 'row'
    );
    const rowChangeIds = new Set(
      firstRow && 'authored' in firstRow && firstRow.authored
        ? reviewOf(firstRow)
            .marks.filter((m) => m.kind === 'insert' || m.kind === 'delete')
            .map((m) => m.change)
        : []
    );
    const columnChangeIds = new Set<string>();

    if (firstRow) {
      for (const cell of firstRow.children) {
        if (!isElementNode(cell) || gridRoleOf(schema, cell) !== 'cell') {
          continue;
        }
        if (!('authored' in cell) || !cell.authored) continue;
        for (const m of reviewOf(cell).marks) {
          if (
            (m.kind === 'insert' || m.kind === 'delete') &&
            !rowChangeIds.has(m.change)
          ) {
            columnChangeIds.add(m.change);
          }
        }
      }
    }
    const standaloneWidthMark =
      widthMark && !columnChangeIds.has(widthMark.change)
        ? widthMark
        : undefined;
    const tablePropMark = marginMark ?? standaloneWidthMark;

    if (tablePropMark && review) {
      const rawAcceptedMargin = review.accepted.marginLeft;
      const acceptedMarginLeftPx =
        typeof rawAcceptedMargin === 'number' &&
        Number.isFinite(rawAcceptedMargin) &&
        rawAcceptedMargin > 0
          ? rawAcceptedMargin
          : undefined;

      targets.tablePropertyRevisionByTarget.set(targetKey, {
        ...(acceptedMarginLeftPx === undefined ? {} : { acceptedMarginLeftPx }),
        ...(standaloneWidthMark && acceptedWidthsPx
          ? { acceptedWidthsPx }
          : {}),
        revision: revisionOf(tablePropMark),
      });
    }
  }

  return nextAncestorDeletion;
};
