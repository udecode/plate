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
  EditorDocumentValue,
} from '../../internal/plateAdapter.internal';
import { toDocxCellBorders } from '../../internal/tableBorders';
import type { DocxDiagnostic } from '../../internal/types';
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
  createReviewReader,
  type ReviewProjectionInput,
  SUPPORTED_TABLE_FORMAT_KEYS,
} from './reviewTypes';

type GridRevisionTargets = Readonly<{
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

export const createGridReviewChecker = (
  schema: EditorStateSchemaApi,
  reviewOf: (node: Descendant) => AuthoredDocumentReview
) => {
  const marksOf = (node: Descendant) =>
    'authored' in node && node.authored ? reviewOf(node).marks : [];
  const isPlacement = ({ kind }: AuthoredDocumentReviewMark) =>
    kind === 'insert' || kind === 'delete';
  const placementOf = (mark: AuthoredDocumentReviewMark) => {
    const rec = mark as Record<string, unknown>;
    return JSON.stringify([
      mark.kind,
      mark.change,
      rec.inc ?? null,
      rec.droppedAt ?? null,
    ]);
  };
  const holdsGridChange = (table: EditorElement) => {
    const wholeTableChanges = new Set(
      marksOf(table).filter(isPlacement).map(placementOf)
    );
    const tableFormatMarks = marksOf(table).filter(
      (mark) => !isPlacement(mark) && mark.kind === 'format'
    );

    if (
      tableFormatMarks.some(
        (mark) =>
          mark.key === undefined || !SUPPORTED_TABLE_FORMAT_KEYS.has(mark.key)
      )
    ) {
      return true;
    }

    const rows = table.children.filter(
      (child): child is EditorElement =>
        isElementNode(child) && gridRoleOf(schema, child) === 'row'
    );
    const rowPlacementsByRow: ReadonlyArray<
      readonly AuthoredDocumentReviewMark[]
    > = rows.map((row) =>
      marksOf(row).filter(
        (mark) => isPlacement(mark) && !wholeTableChanges.has(placementOf(mark))
      )
    );
    let anyMerged = false;
    const columnChanges = new Set<string>();
    const cellIndicesByPlacement = new Map<string, Map<number, number[]>>();

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      const ownRowMarks = marksOf(row);
      const ownRowPlacements = rowPlacementsByRow[rowIndex];
      const rowFormatMarks = ownRowMarks.filter(
        (mark) => !isPlacement(mark) && mark.kind === 'format'
      );

      if (
        rowFormatMarks.some(
          (mark) =>
            mark.key === undefined || !SUPPORTED_ROW_FORMAT_KEYS.has(mark.key)
        )
      ) {
        return true;
      }
      if (new Set(rowFormatMarks.map((mark) => mark.change)).size > 1) {
        return true;
      }
      if (ownRowPlacements.length > 1) return true;
      if (wholeTableChanges.size > 0 && ownRowPlacements.length > 0) {
        return true;
      }
      const rowPlacementKey =
        ownRowPlacements.length === 1 ? placementOf(ownRowPlacements[0]) : null;
      const cells = row.children.filter(
        (child): child is EditorElement =>
          isElementNode(child) && gridRoleOf(schema, child) === 'cell'
      );

      for (let cellIndex = 0; cellIndex < cells.length; cellIndex += 1) {
        const cell = cells[cellIndex];
        const rawRowSpan = (cell as Record<string, unknown>).rowSpan;
        const rawColSpan = (cell as Record<string, unknown>).colSpan;
        const rs =
          typeof rawRowSpan === 'number' && rawRowSpan > 1 ? rawRowSpan : 1;
        const cs =
          typeof rawColSpan === 'number' && rawColSpan > 1 ? rawColSpan : 1;

        if (rs > 1 || cs > 1) anyMerged = true;
        if (rs > 1) {
          for (let k = 1; k < rs; k += 1) {
            const targetRowPlacements = rowPlacementsByRow[rowIndex + k];
            const targetKey =
              targetRowPlacements?.length === 1
                ? placementOf(targetRowPlacements[0])
                : null;

            if (targetKey !== rowPlacementKey) {
              return true;
            }
          }
        }
        const cellMarks = marksOf(cell);
        const cellFormatMarks = cellMarks.filter(
          (mark) => !isPlacement(mark) && mark.kind === 'format'
        );

        if (
          cellFormatMarks.some(
            (mark) =>
              mark.key === undefined ||
              !SUPPORTED_CELL_FORMAT_KEYS.has(mark.key)
          )
        ) {
          return true;
        }
        if (new Set(cellFormatMarks.map((mark) => mark.change)).size > 1) {
          return true;
        }
        const ownCellPlacements = cellMarks.filter((mark) => {
          if (!isPlacement(mark)) return false;
          const key = placementOf(mark);

          return !wholeTableChanges.has(key) && key !== rowPlacementKey;
        });

        if (ownCellPlacements.length > 1) return true;
        if (wholeTableChanges.size > 0 && ownCellPlacements.length > 0) {
          return true;
        }
        if (ownCellPlacements.length === 1) {
          const mark = ownCellPlacements[0];
          const key = placementOf(mark);

          columnChanges.add(mark.change);
          let byRow = cellIndicesByPlacement.get(key);

          if (!byRow) {
            byRow = new Map();
            cellIndicesByPlacement.set(key, byRow);
          }
          const list = byRow.get(rowIndex) ?? [];

          list.push(cellIndex);
          byRow.set(rowIndex, list);
        }
      }
    }

    if (cellIndicesByPlacement.size > 0) {
      if (anyMerged || rows.length === 0) return true;
      for (const byRow of cellIndicesByPlacement.values()) {
        if (byRow.size !== rows.length) return true;
        let expected: string | null = null;

        for (let r = 0; r < rows.length; r += 1) {
          const indices = byRow.get(r);

          if (!indices || indices.length === 0) return true;
          if (!indices.every((idx, pos) => idx === indices[0] + pos)) {
            return true;
          }
          const sig = indices.join(',');

          if (expected === null) expected = sig;
          else if (expected !== sig) return true;
        }
      }
    }

    // One <w:tblPrChange> can only hold one author/date, so distinct changes on
    // standalone table properties (marginLeft or non-column columnWidths) are lossy.
    const tablePropertyChanges = new Set(
      tableFormatMarks
        .filter(
          (mark) =>
            mark.key === 'marginLeft' ||
            (mark.key === 'columnWidths' && !columnChanges.has(mark.change))
        )
        .map((mark) => mark.change)
    );

    if (tablePropertyChanges.size > 1) {
      return true;
    }

    return false;
  };

  return {
    diagnosticForTable(
      node: EditorElement,
      path: Path,
      root: string
    ): DocxDiagnostic | null {
      if (gridRoleOf(schema, node) !== 'grid') return null;
      if (!holdsGridChange(node)) return null;

      return {
        code: 'lossy-content',
        feature: 'authored-review',
        impact: 'lossy',
        message: `The table at ${path.join('.')} holds a pending row, column or table format change that Word's revisions cannot carry, so deciding it in Word gives a different table.`,
        path,
        root,
        severity: 'warning',
      };
    },
  };
};

/**
 * Inspect document tables for pending row, column, or table format changes
 * without running a full review projection (shared by `createReviewProjection`
 * and `exportDocx`'s exact-reuse fast path).
 */
export const findTableReviewDiagnostics = (
  {
    reviewOf: readReview,
    schema,
  }: Pick<ReviewProjectionInput, 'reviewOf' | 'schema'>,
  stored: EditorDocumentValue
): readonly DocxDiagnostic[] => {
  const reviewOf = createReviewReader(readReview);
  const checker = createGridReviewChecker(schema, reviewOf);
  const diagnostics: DocxDiagnostic[] = [];
  const walk = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path
  ) => {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];

      if (!isElementNode(node)) continue;
      const path = [...parentPath, index];
      const diagnostic = checker.diagnosticForTable(node, path, root);

      if (diagnostic) diagnostics.push(diagnostic);
      walk(node.children, root, path);
    }
  };

  walk(stored.children, 'main', []);
  for (const [root, nodes] of Object.entries(stored.roots ?? {})) {
    walk(nodes, root, []);
  }

  return diagnostics;
};
