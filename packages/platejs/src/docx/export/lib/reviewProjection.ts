import type { AuthoredMark } from '../../../authored/types';
import {
  type Descendant,
  type ElementNode as EditorElement,
  type Path,
  isElementNode,
} from '../../../core';
import type { DocxTableCell } from '../../internal/docxMappingTypes.internal';
import {
  getResolvedColumnWidthsForReview,
  type TableWidthState,
} from '../../internal/listAndTableHelpers.internal';
import type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  EditorDocumentValue,
  EditorStateSchemaApi,
  Value,
} from '../../internal/plateAdapter.internal';
import { toDocxCellBorders } from '../../internal/tableBorders';
import type { DocxDiagnostic } from '../../internal/types';

/** A change as Word stores it; `id` numbers the change across the file. */
export type DocxRevision = Readonly<{
  at: number;
  author: string;
  id: number;
  move?: string;
}>;

export type ReviewRun = Readonly<{
  deletion: DocxRevision | null;
  format:
    | (DocxRevision &
        Readonly<{ previous: AuthoredDocumentReview['accepted'] }>)
    | null;
  insertionsOuterFirst: readonly DocxRevision[];
}>;

type ReviewHostTarget = Readonly<{
  node: 'element' | 'text';
  path: Path;
  root: string;
}>;

type ReviewRunEntry = ReviewHostTarget &
  Readonly<{
    run: ReviewRun;
  }>;

type ReviewStructureEntry = ReviewHostTarget &
  Readonly<{
    revision: DocxRevision;
  }>;

export type ParagraphBreakRevision = Readonly<{
  kind: 'del' | 'ins';
  revision: DocxRevision;
}>;

export type RowRevision = Readonly<{
  kind: 'del' | 'ins';
  revision: DocxRevision;
}>;

export type CellRevision = Readonly<{
  kind: 'del' | 'ins';
  revision: DocxRevision;
}>;

export type TableGridRevision = Readonly<{
  acceptedWidthsPx?: readonly number[];
  revision: DocxRevision;
}>;

export type TablePropertyRevision = Readonly<{
  acceptedMarginLeftPx?: number;
  acceptedWidthsPx?: readonly number[];
  revision: DocxRevision;
}>;

export type RowPropertyRevision = Readonly<{
  acceptedMinHeightPx?: number;
  revision: DocxRevision;
}>;

export type CellPropertyRevision = Readonly<{
  acceptedBackgroundColor?: string;
  acceptedBorders?: DocxTableCell['borders'];
  acceptedVerticalAlign?: 'bottom' | 'center' | 'top';
  revision: DocxRevision;
}>;

export type ReviewProjection = Readonly<{
  /** Top-level blocks of the main root that hold review marks. */
  bound: readonly number[];
  cellPropertyRevisionByTarget: ReadonlyMap<string, CellPropertyRevision>;
  cellRevisionsByTarget: ReadonlyMap<string, CellRevision>;
  diagnostics: readonly DocxDiagnostic[];
  document: EditorDocumentValue;
  paragraphBreakByTarget: ReadonlyMap<string, ParagraphBreakRevision>;
  rowPropertyRevisionByTarget: ReadonlyMap<string, RowPropertyRevision>;
  rowRevisionsByTarget: ReadonlyMap<string, RowRevision>;
  runs: readonly ReviewRunEntry[];
  runsByTarget: ReadonlyMap<string, ReviewRun>;
  stored: EditorDocumentValue;
  structureKindByTarget: ReadonlyMap<
    string,
    AuthoredDocumentReviewMark['kind']
  >;
  structurePreviousByTarget: ReadonlyMap<
    string,
    AuthoredDocumentReview['accepted']
  >;
  structures: readonly ReviewStructureEntry[];
  structuresByTarget: ReadonlyMap<string, DocxRevision>;
  tableGridRevisionByTarget: ReadonlyMap<string, TableGridRevision>;
  tablePropertyRevisionByTarget: ReadonlyMap<string, TablePropertyRevision>;
}>;

/** A review export's stored blocks and records bound to Word bookmarks. */
export type PreparedDocxReviewBinding = Readonly<{
  name: string;
  nodes: Value;
}>;

export const reviewTargetKey = (
  root: string,
  node: 'element' | 'text',
  path: Path
): string => `${root}\0${node}\0${path.join(',')}`;

const holdsMarks = (node: Descendant): boolean =>
  'authored' in node || (isElementNode(node) && node.children.some(holdsMarks));

export type ReviewProjectionContext = Readonly<{
  readColumnWidths?: (table: EditorElement) => readonly number[] | undefined;
  resolveAuthor?: (userId: string) => string;
  reviewOf?: (node: unknown) => AuthoredDocumentReview;
  schema: EditorStateSchemaApi;
  tableType?: string;
  tableWidthState?: TableWidthState;
}>;

const DEFAULT_TABLE_WIDTH_STATE: TableWidthState = {
  defaultTableWidth: null,
  minColumnWidth: 48,
};

const SUPPORTED_TABLE_FORMAT_KEYS = new Set(['columnWidths', 'marginLeft']);
const SUPPORTED_ROW_FORMAT_KEYS = new Set(['height']);
const SUPPORTED_CELL_FORMAT_KEYS = new Set([
  'backgroundColor',
  'borders',
  'verticalAlign',
]);

const createGridReviewChecker = (
  schema: EditorStateSchemaApi,
  reviewOf: (node: Descendant) => AuthoredDocumentReview
) => {
  const gridRoleOf = (node: EditorElement) => {
    const structure = schema.element(node.type)?.structure;

    return structure?.kind === 'grid' ? structure.role : null;
  };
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
        isElementNode(child) && gridRoleOf(child) === 'row'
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
          isElementNode(child) && gridRoleOf(child) === 'cell'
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
      if (gridRoleOf(node) !== 'grid') return null;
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
  }: Pick<ReviewProjectionContext, 'reviewOf' | 'schema'>,
  stored: EditorDocumentValue
): readonly DocxDiagnostic[] => {
  const reviewOf = (node: Descendant) => {
    if (!readReview) {
      throw new TypeError(
        'Exporting a document with suggestions requires AuthoredPlugin.'
      );
    }

    return readReview(node);
  };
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

/**
 * Read the review marks of a stored document as Word revisions. Paths are the
 * stored document's, so ranges into it need no mapping.
 */
export const createReviewProjection = (
  {
    readColumnWidths,
    resolveAuthor = (userId: string) => userId,
    reviewOf: readReview,
    schema,
    tableType,
    tableWidthState = DEFAULT_TABLE_WIDTH_STATE,
  }: ReviewProjectionContext,
  stored: EditorDocumentValue
): ReviewProjection => {
  const reviewOf = (node: Descendant) => {
    if (!readReview) {
      throw new TypeError(
        'Exporting a document with suggestions requires AuthoredPlugin.'
      );
    }

    return readReview(node);
  };
  const isInlineVoid = (node: Descendant) =>
    schema.isVoid(node) && schema.isInline(node);
  const gridChecker = createGridReviewChecker(schema, reviewOf);
  const diagnostics: DocxDiagnostic[] = [];
  const revisionIds = new Map<string, number>();
  const runs: ReviewRunEntry[] = [];
  const runsByTarget = new Map<string, ReviewRun>();
  const structures: ReviewStructureEntry[] = [];
  const structuresByTarget = new Map<string, DocxRevision>();
  const structureKindByTarget = new Map<
    string,
    AuthoredDocumentReviewMark['kind']
  >();
  const structurePreviousByTarget = new Map<
    string,
    AuthoredDocumentReview['accepted']
  >();
  const paragraphBreakByTarget = new Map<string, ParagraphBreakRevision>();
  const rowRevisionsByTarget = new Map<string, RowRevision>();
  const rowPropertyRevisionByTarget = new Map<string, RowPropertyRevision>();
  const cellRevisionsByTarget = new Map<string, CellRevision>();
  const cellPropertyRevisionByTarget = new Map<string, CellPropertyRevision>();
  const tableGridRevisionByTarget = new Map<string, TableGridRevision>();
  const tablePropertyRevisionByTarget = new Map<
    string,
    TablePropertyRevision
  >();
  const gridRoleOf = (node: EditorElement) => {
    const structure = schema.element(node.type)?.structure;

    return structure?.kind === 'grid' ? structure.role : null;
  };
  const revisionOf = ({
    at,
    author,
    change,
    kind,
    move,
  }: AuthoredDocumentReviewMark): DocxRevision => {
    const revKey =
      move !== undefined && (kind === 'delete' || kind === 'insert')
        ? `${change}\0${kind}\0${move}`
        : change;
    let id = revisionIds.get(revKey);

    if (id === undefined) {
      id = revisionIds.size + 1;
      revisionIds.set(revKey, id);
    }

    return {
      at,
      author: resolveAuthor(author),
      id,
      ...(move !== undefined ? { move } : {}),
    };
  };
  const build = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path,
    ancestorInsertions: readonly DocxRevision[] = [],
    ancestorDeletion: DocxRevision | null = null
  ): Descendant[] =>
    nodes.map((node, index) => {
      const path = [...parentPath, index];
      const { authored, ...plain } = node as Descendant & {
        authored?: readonly AuthoredMark[];
      };
      const review = authored ? reviewOf(node) : null;
      const marks = review?.marks ?? [];
      const movedStandingOf = new Set<string>(
        Array.isArray(authored)
          ? authored.flatMap((member) =>
              member &&
              typeof member === 'object' &&
              'kind' in member &&
              member.kind === 'moved' &&
              'of' in member &&
              typeof member.of === 'string'
                ? [member.of]
                : []
            )
          : []
      );
      const isText = !isElementNode(node);

      // A moved-standing insertion already stands in the accepted document (Law 4);
      // omit its Word <w:ins> wrapper so Word's accepted view matches Plate's while
      // the embedded DOCX review part preserves the pending insert + moved marks.
      const ownInsertions = marks
        .filter(
          (mark) =>
            mark.kind === 'insert' &&
            !movedStandingOf.has(JSON.stringify([mark.change, mark.at]))
        )
        .map(revisionOf);
      const seenInsertionIds = new Set<number>();
      const insertionsOuterFirst: DocxRevision[] = [];

      for (const rev of [...ancestorInsertions, ...ownInsertions]) {
        if (seenInsertionIds.has(rev.id)) continue;
        seenInsertionIds.add(rev.id);
        insertionsOuterFirst.push(rev);
      }
      const ownDeletion = marks.find(({ kind }) => kind === 'delete');
      const effectiveDeletion = ownDeletion
        ? revisionOf(ownDeletion)
        : ancestorDeletion;

      if (isText || isInlineVoid(node)) {
        const format = marks.find(({ kind }) => kind === 'format');

        if (insertionsOuterFirst.length > 0 || effectiveDeletion || format) {
          const run: ReviewRun = {
            deletion: effectiveDeletion,
            format:
              format && review
                ? { ...revisionOf(format), previous: review.accepted }
                : null,
            insertionsOuterFirst,
          };
          const nodeKind = isText ? 'text' : 'element';

          runs.push({ node: nodeKind, path, root, run });
          runsByTarget.set(reviewTargetKey(root, nodeKind, path), run);
        }
      } else if (insertionsOuterFirst.length > 0 || effectiveDeletion) {
        const run: ReviewRun = {
          deletion: effectiveDeletion,
          format: null,
          insertionsOuterFirst,
        };

        runsByTarget.set(reviewTargetKey(root, 'element', path), run);
      }
      if (!isElementNode(node)) return plain;
      const role = gridRoleOf(node);
      let nextAncestorDeletion = ancestorDeletion;

      if (role === 'row') {
        const ownRowDel = ownDeletion ? revisionOf(ownDeletion) : null;
        const ownRowIns = ownInsertions.find(
          (rev) => !ancestorInsertions.some((anc) => anc.id === rev.id)
        );

        if (
          ownRowDel &&
          (!ancestorDeletion || ancestorDeletion.id !== ownRowDel.id)
        ) {
          rowRevisionsByTarget.set(reviewTargetKey(root, 'element', path), {
            kind: 'del',
            revision: ownRowDel,
          });
          nextAncestorDeletion = ownRowDel;
        } else if (ownRowIns) {
          rowRevisionsByTarget.set(reviewTargetKey(root, 'element', path), {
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

          rowPropertyRevisionByTarget.set(
            reviewTargetKey(root, 'element', path),
            {
              ...(acceptedMinHeightPx === undefined
                ? {}
                : { acceptedMinHeightPx }),
              revision: revisionOf(rowPropMark),
            }
          );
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
          cellRevisionsByTarget.set(reviewTargetKey(root, 'element', path), {
            kind: 'del',
            revision: ownCellDel,
          });
          nextAncestorDeletion = ownCellDel;
        } else if (ownCellIns) {
          cellRevisionsByTarget.set(reviewTargetKey(root, 'element', path), {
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
            typeof rawBg === 'string' && rawBg.trim()
              ? rawBg.trim()
              : undefined;
          const acceptedBorders = toDocxCellBorders(review.accepted.borders);
          const rawVAlign = review.accepted.verticalAlign;
          const acceptedVerticalAlign =
            rawVAlign === 'middle'
              ? ('center' as const)
              : rawVAlign === 'bottom' || rawVAlign === 'top'
                ? rawVAlign
                : undefined;

          cellPropertyRevisionByTarget.set(
            reviewTargetKey(root, 'element', path),
            {
              ...(acceptedBackgroundColor ? { acceptedBackgroundColor } : {}),
              ...(acceptedBorders ? { acceptedBorders } : {}),
              ...(acceptedVerticalAlign ? { acceptedVerticalAlign } : {}),
              revision: revisionOf(cellPropMark),
            }
          );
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
            (v): v is number =>
              typeof v === 'number' && Number.isFinite(v) && v > 0
          )
            ? rawAcceptedWidths
            : undefined;

        if (widthMark) {
          tableGridRevisionByTarget.set(
            reviewTargetKey(root, 'element', path),
            {
              ...(acceptedWidthsPx ? { acceptedWidthsPx } : {}),
              revision: revisionOf(widthMark),
            }
          );
        }

        const firstRow = node.children.find(
          (child): child is EditorElement =>
            isElementNode(child) && gridRoleOf(child) === 'row'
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
            if (!isElementNode(cell) || gridRoleOf(cell) !== 'cell') {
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

          tablePropertyRevisionByTarget.set(
            reviewTargetKey(root, 'element', path),
            {
              ...(acceptedMarginLeftPx === undefined
                ? {}
                : { acceptedMarginLeftPx }),
              ...(standaloneWidthMark && acceptedWidthsPx
                ? { acceptedWidthsPx }
                : {}),
              revision: revisionOf(tablePropMark),
            }
          );
        }
      }
      const gridDiagnostic = gridChecker.diagnosticForTable(node, path, root);

      if (gridDiagnostic) {
        diagnostics.push(gridDiagnostic);
      }
      if (index > 0 && isElementNode(nodes[index - 1])) {
        const joinMark = marks.find(({ kind }) => kind === 'join');
        const splitMark = marks.find(({ kind }) => kind === 'split');
        const breakMark = joinMark ?? splitMark;

        if (breakMark) {
          const prevKey = reviewTargetKey(root, 'element', [
            ...parentPath,
            index - 1,
          ]);

          paragraphBreakByTarget.set(prevKey, {
            kind: joinMark ? 'del' : 'ins',
            revision: revisionOf(breakMark),
          });
        }
      }
      const structure = marks.find(
        (mark) =>
          mark.kind !== 'insert' &&
          mark.kind !== 'delete' &&
          mark.kind !== 'joined' &&
          mark.kind !== 'join' &&
          mark.kind !== 'split'
      );

      if (structure) {
        const revision = revisionOf(structure);
        const key = reviewTargetKey(root, 'element', path);

        structures.push({
          node: 'element',
          path,
          revision,
          root,
        });
        structuresByTarget.set(key, revision);
        structureKindByTarget.set(key, structure.kind);
        if (review) {
          structurePreviousByTarget.set(key, review.accepted);
        }
      }

      // The projection drops the marks the table plugin reads, so a table whose
      // column change waits keeps the widths the editor shows.
      const shownWidths =
        tableType !== undefined &&
        node.type === tableType &&
        marks.some(
          (mark) => mark.kind === 'format' && mark.key === 'columnWidths'
        )
          ? {
              columnWidths:
                readColumnWidths?.(node) ??
                getResolvedColumnWidthsForReview(
                  node,
                  readReview,
                  tableWidthState
                ),
            }
          : {};

      return {
        ...plain,
        ...shownWidths,
        children: build(
          node.children,
          root,
          path,
          insertionsOuterFirst,
          nextAncestorDeletion
        ),
      };
    });
  const rootValue = (nodes: Descendant[]): Value =>
    nodes.filter((node) => isElementNode(node));
  const roots = Object.fromEntries(
    Object.entries(stored.roots ?? {}).map(([root, nodes]) => [
      root,
      rootValue(build(nodes, root, [])),
    ])
  );
  const children = rootValue(build(stored.children, 'main', []));

  return Object.freeze({
    bound: stored.children.flatMap((node, index) =>
      holdsMarks(node) ? [index] : []
    ),
    cellPropertyRevisionByTarget,
    cellRevisionsByTarget,
    diagnostics: Object.freeze(diagnostics),
    document: Object.freeze({
      children,
      ...(Object.keys(roots).length > 0 ? { roots } : {}),
    }),
    paragraphBreakByTarget,
    rowPropertyRevisionByTarget,
    rowRevisionsByTarget,
    runs,
    runsByTarget,
    stored,
    structureKindByTarget,
    structurePreviousByTarget,
    structures,
    structuresByTarget,
    tableGridRevisionByTarget,
    tablePropertyRevisionByTarget,
  });
};
