import type { AuthoredMark } from '../../../authored/types';
import {
  type Descendant,
  type ElementNode as EditorElement,
  isElementNode,
  type Path,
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
type ReviewRunEntry = ReviewHostTarget & Readonly<{ run: ReviewRun }>;
type ReviewStructureEntry = ReviewHostTarget &
  Readonly<{ revision: DocxRevision }>;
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
export type PreparedDocxReviewBinding = Readonly<{
  name: string;
  nodes: Value;
}>;

export type ReviewProjection = Readonly<{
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

export type ReviewProjectionInput = Readonly<{
  readColumnWidths?: (table: EditorElement) => readonly number[] | undefined;
  resolveAuthor?: (userId: string) => string;
  reviewOf?: (node: unknown) => AuthoredDocumentReview;
  schema: EditorStateSchemaApi;
  tableType?: string;
  tableWidthState?: TableWidthState;
}>;

const SUPPORTED_TABLE_KEYS = new Set(['columnWidths', 'marginLeft']);
const SUPPORTED_ROW_KEYS = new Set(['height']);
const SUPPORTED_CELL_KEYS = new Set([
  'backgroundColor',
  'borders',
  'verticalAlign',
]);
const DEFAULT_TABLE_WIDTH_STATE: TableWidthState = {
  defaultTableWidth: null,
  minColumnWidth: 48,
};

export const reviewTargetKey = (
  root: string,
  node: 'element' | 'text',
  path: Path
): string => `${root}\0${node}\0${path.join(',')}`;

const gridRoleOf = (schema: EditorStateSchemaApi, node: EditorElement) => {
  const s = schema.element(node.type)?.structure;
  return s?.kind === 'grid' ? s.role : null;
};

const createReviewReader =
  (readReview?: (node: unknown) => AuthoredDocumentReview) =>
  (node: Descendant): AuthoredDocumentReview => {
    if (!readReview) {
      throw new TypeError(
        'Exporting a document with suggestions requires AuthoredPlugin.'
      );
    }
    return readReview(node);
  };

const holdsMarks = (node: Descendant): boolean =>
  'authored' in node || (isElementNode(node) && node.children.some(holdsMarks));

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

const createGridReviewChecker = (
  schema: EditorStateSchemaApi,
  reviewOf: (node: Descendant) => AuthoredDocumentReview
) => {
  const marksOf = (node: Descendant) =>
    'authored' in node && node.authored ? reviewOf(node).marks : [];

  const holdsGridChange = (table: EditorElement): boolean => {
    const wholeTable = new Set(
      marksOf(table).filter(isPlacement).map(placementOf)
    );
    const tableFmts = marksOf(table).filter(
      (m) => !isPlacement(m) && m.kind === 'format'
    );
    if (tableFmts.some((m) => !m.key || !SUPPORTED_TABLE_KEYS.has(m.key))) {
      return true;
    }

    const rows = table.children.filter(
      (c): c is EditorElement =>
        isElementNode(c) && gridRoleOf(schema, c) === 'row'
    );
    const rowPlacements = rows.map((r) =>
      marksOf(r).filter(
        (m) => isPlacement(m) && !wholeTable.has(placementOf(m))
      )
    );
    let anyMerged = false;
    const colChanges = new Set<string>();
    const cellIdxByPlacement = new Map<string, Map<number, number[]>>();

    for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
      const row = rows[rIdx];
      const ownRowFmts = marksOf(row).filter(
        (m) => !isPlacement(m) && m.kind === 'format'
      );
      const ownRowPl = rowPlacements[rIdx];
      if (
        ownRowFmts.some((m) => !m.key || !SUPPORTED_ROW_KEYS.has(m.key)) ||
        new Set(ownRowFmts.map((m) => m.change)).size > 1 ||
        ownRowPl.length > 1 ||
        (wholeTable.size > 0 && ownRowPl.length > 0)
      ) {
        return true;
      }
      const rowPlKey = ownRowPl.length === 1 ? placementOf(ownRowPl[0]) : null;
      const cells = row.children.filter(
        (c): c is EditorElement =>
          isElementNode(c) && gridRoleOf(schema, c) === 'cell'
      );

      for (let cIdx = 0; cIdx < cells.length; cIdx += 1) {
        const cell = cells[cIdx];
        const rs =
          typeof cell.rowSpan === 'number' && cell.rowSpan > 1
            ? cell.rowSpan
            : 1;
        const cs =
          typeof cell.colSpan === 'number' && cell.colSpan > 1
            ? cell.colSpan
            : 1;
        if (rs > 1 || cs > 1) anyMerged = true;
        if (rs > 1) {
          for (let k = 1; k < rs; k += 1) {
            const target = rowPlacements[rIdx + k];
            if (
              (target?.length === 1 ? placementOf(target[0]) : null) !==
              rowPlKey
            ) {
              return true;
            }
          }
        }
        const cellMarks = marksOf(cell);
        const cellFmts = cellMarks.filter(
          (m) => !isPlacement(m) && m.kind === 'format'
        );
        if (
          cellFmts.some((m) => !m.key || !SUPPORTED_CELL_KEYS.has(m.key)) ||
          new Set(cellFmts.map((m) => m.change)).size > 1
        ) {
          return true;
        }
        const ownCellPl = cellMarks.filter((m) => {
          if (!isPlacement(m)) return false;
          const k = placementOf(m);
          return !wholeTable.has(k) && k !== rowPlKey;
        });
        if (
          ownCellPl.length > 1 ||
          (wholeTable.size > 0 && ownCellPl.length > 0)
        ) {
          return true;
        }
        if (ownCellPl.length === 1) {
          const k = placementOf(ownCellPl[0]);
          colChanges.add(ownCellPl[0].change);
          let byRow = cellIdxByPlacement.get(k);
          if (!byRow) {
            byRow = new Map();
            cellIdxByPlacement.set(k, byRow);
          }
          const list = byRow.get(rIdx) ?? [];
          list.push(cIdx);
          byRow.set(rIdx, list);
        }
      }
    }

    if (cellIdxByPlacement.size > 0) {
      if (anyMerged || rows.length === 0) return true;
      for (const byRow of cellIdxByPlacement.values()) {
        if (byRow.size !== rows.length) return true;
        let expected: string | null = null;
        for (let r = 0; r < rows.length; r += 1) {
          const indices = byRow.get(r);
          if (
            !indices?.length ||
            !indices.every((idx, pos) => idx === indices[0] + pos)
          ) {
            return true;
          }
          const sig = indices.join(',');
          if (expected === null) expected = sig;
          else if (expected !== sig) return true;
        }
      }
    }

    const tablePropChanges = new Set(
      tableFmts
        .filter(
          (m) =>
            m.key === 'marginLeft' ||
            (m.key === 'columnWidths' && !colChanges.has(m.change))
        )
        .map((m) => m.change)
    );
    return tablePropChanges.size > 1;
  };

  return (
    node: EditorElement,
    path: Path,
    root: string
  ): DocxDiagnostic | null =>
    gridRoleOf(schema, node) === 'grid' && holdsGridChange(node)
      ? {
          code: 'lossy-content',
          feature: 'authored-review',
          impact: 'lossy',
          message: `The table at ${path.join('.')} holds a pending row, column or table format change that Word's revisions cannot carry, so deciding it in Word gives a different table.`,
          path,
          root,
          severity: 'warning',
        }
      : null;
};

export const findTableReviewDiagnostics = (
  {
    reviewOf: readReview,
    schema,
  }: Pick<ReviewProjectionInput, 'reviewOf' | 'schema'>,
  stored: EditorDocumentValue
): readonly DocxDiagnostic[] => {
  const diagnosticForTable = createGridReviewChecker(
    schema,
    createReviewReader(readReview)
  );
  const diagnostics: DocxDiagnostic[] = [];
  const walk = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path
  ) => {
    nodes.forEach((node, index) => {
      if (!isElementNode(node)) return;
      const path = [...parentPath, index];
      const diag = diagnosticForTable(node, path, root);
      if (diag) diagnostics.push(diag);
      walk(node.children, root, path);
    });
  };
  walk(stored.children, 'main', []);
  for (const [root, nodes] of Object.entries(stored.roots ?? {})) {
    walk(nodes, root, []);
  }
  return diagnostics;
};

export const createReviewProjection = (
  {
    readColumnWidths,
    resolveAuthor = (id: string) => id,
    reviewOf: readReview,
    schema,
    tableType,
    tableWidthState = DEFAULT_TABLE_WIDTH_STATE,
  }: ReviewProjectionInput,
  stored: EditorDocumentValue
): ReviewProjection => {
  const reviewOf = createReviewReader(readReview);
  const diagnosticForTable = createGridReviewChecker(schema, reviewOf);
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
  const gridTargets = {
    cellPropertyRevisionByTarget: new Map<string, CellPropertyRevision>(),
    cellRevisionsByTarget: new Map<string, CellRevision>(),
    rowPropertyRevisionByTarget: new Map<string, RowPropertyRevision>(),
    rowRevisionsByTarget: new Map<string, RowRevision>(),
    tableGridRevisionByTarget: new Map<string, TableGridRevision>(),
    tablePropertyRevisionByTarget: new Map<string, TablePropertyRevision>(),
  };

  const revisionOf = ({
    at,
    author,
    change,
    kind,
    move,
  }: AuthoredDocumentReviewMark): DocxRevision => {
    const key =
      move !== undefined && (kind === 'delete' || kind === 'insert')
        ? `${change}\0${kind}\0${move}`
        : change;
    let id = revisionIds.get(key);
    if (id === undefined) {
      id = revisionIds.size + 1;
      revisionIds.set(key, id);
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
    ancestorIns: readonly DocxRevision[] = [],
    ancestorDel: DocxRevision | null = null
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
          ? authored.flatMap((m) =>
              m &&
              typeof m === 'object' &&
              'kind' in m &&
              m.kind === 'moved' &&
              'of' in m &&
              typeof m.of === 'string'
                ? [m.of]
                : []
            )
          : []
      );
      const isText = !isElementNode(node);
      const ownIns = marks
        .filter(
          (m) =>
            m.kind === 'insert' &&
            !movedStandingOf.has(JSON.stringify([m.change, m.at]))
        )
        .map(revisionOf);
      const seenIns = new Set<number>();
      const insertionsOuterFirst: DocxRevision[] = [];
      for (const rev of [...ancestorIns, ...ownIns]) {
        if (!seenIns.has(rev.id)) {
          seenIns.add(rev.id);
          insertionsOuterFirst.push(rev);
        }
      }
      const ownDel = marks.find(({ kind }) => kind === 'delete');
      const effDel = ownDel ? revisionOf(ownDel) : ancestorDel;

      if (isText || (schema.isVoid(node) && schema.isInline(node))) {
        const format = marks.find(({ kind }) => kind === 'format');
        if (insertionsOuterFirst.length > 0 || effDel || format) {
          const run: ReviewRun = {
            deletion: effDel,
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
      } else if (insertionsOuterFirst.length > 0 || effDel) {
        runsByTarget.set(reviewTargetKey(root, 'element', path), {
          deletion: effDel,
          format: null,
          insertionsOuterFirst,
        });
      }
      if (!isElementNode(node)) return plain;

      let nextAncDel = ancestorDel;
      const role = gridRoleOf(schema, node);
      const tKey = reviewTargetKey(root, 'element', path);
      if (role === 'row') {
        const rDel = ownDel ? revisionOf(ownDel) : null;
        const rIns = ownIns.find(
          (r) => !ancestorIns.some((a) => a.id === r.id)
        );
        if (rDel && (!ancestorDel || ancestorDel.id !== rDel.id)) {
          gridTargets.rowRevisionsByTarget.set(tKey, {
            kind: 'del',
            revision: rDel,
          });
          nextAncDel = rDel;
        } else if (rIns) {
          gridTargets.rowRevisionsByTarget.set(tKey, {
            kind: 'ins',
            revision: rIns,
          });
        }
        const rpMark = marks.find(
          (m) => m.kind === 'format' && m.key && SUPPORTED_ROW_KEYS.has(m.key)
        );
        if (rpMark && review) {
          const h = review.accepted.height;
          gridTargets.rowPropertyRevisionByTarget.set(tKey, {
            ...(typeof h === 'number' && Number.isFinite(h) && h > 0
              ? { acceptedMinHeightPx: h }
              : {}),
            revision: revisionOf(rpMark),
          });
        }
      } else if (role === 'cell') {
        const cDel = marks
          .filter(({ kind }) => kind === 'delete')
          .map(revisionOf)
          .find((r) => !ancestorDel || r.id !== ancestorDel.id);
        const cIns = ownIns.find(
          (r) => !ancestorIns.some((a) => a.id === r.id)
        );
        if (cDel) {
          gridTargets.cellRevisionsByTarget.set(tKey, {
            kind: 'del',
            revision: cDel,
          });
          nextAncDel = cDel;
        } else if (cIns) {
          gridTargets.cellRevisionsByTarget.set(tKey, {
            kind: 'ins',
            revision: cIns,
          });
        }
        const cpMark = marks.find(
          (m) => m.kind === 'format' && m.key && SUPPORTED_CELL_KEYS.has(m.key)
        );
        if (cpMark && review) {
          const bg =
            typeof review.accepted.backgroundColor === 'string' &&
            review.accepted.backgroundColor.trim()
              ? review.accepted.backgroundColor.trim()
              : undefined;
          const borders = toDocxCellBorders(review.accepted.borders);
          const v = review.accepted.verticalAlign;
          const vAlign =
            v === 'middle'
              ? ('center' as const)
              : v === 'bottom' || v === 'top'
                ? v
                : undefined;
          gridTargets.cellPropertyRevisionByTarget.set(tKey, {
            ...(bg ? { acceptedBackgroundColor: bg } : {}),
            ...(borders ? { acceptedBorders: borders } : {}),
            ...(vAlign ? { acceptedVerticalAlign: vAlign } : {}),
            revision: revisionOf(cpMark),
          });
        }
      } else if (role === 'grid') {
        const wMark = marks.find(
          (m) => m.kind === 'format' && m.key === 'columnWidths'
        );
        const mMark = marks.find(
          (m) => m.kind === 'format' && m.key === 'marginLeft'
        );
        const rawW = review?.accepted?.columnWidths;
        const accW =
          Array.isArray(rawW) &&
          rawW.every(
            (v): v is number =>
              typeof v === 'number' && Number.isFinite(v) && v > 0
          )
            ? rawW
            : undefined;
        if (wMark) {
          gridTargets.tableGridRevisionByTarget.set(tKey, {
            ...(accW ? { acceptedWidthsPx: accW } : {}),
            revision: revisionOf(wMark),
          });
        }
        const firstRow = node.children.find(
          (c): c is EditorElement =>
            isElementNode(c) && gridRoleOf(schema, c) === 'row'
        );
        const rowChIds = new Set(
          firstRow && 'authored' in firstRow && firstRow.authored
            ? reviewOf(firstRow)
                .marks.filter(isPlacement)
                .map((m) => m.change)
            : []
        );
        const colChIds = new Set<string>();
        for (const c of firstRow?.children ?? []) {
          if (
            isElementNode(c) &&
            gridRoleOf(schema, c) === 'cell' &&
            'authored' in c &&
            c.authored
          ) {
            for (const m of reviewOf(c).marks) {
              if (isPlacement(m) && !rowChIds.has(m.change)) {
                colChIds.add(m.change);
              }
            }
          }
        }
        const standaloneW =
          wMark && !colChIds.has(wMark.change) ? wMark : undefined;
        const tpMark = mMark ?? standaloneW;
        if (tpMark && review) {
          const ml = review.accepted.marginLeft;
          gridTargets.tablePropertyRevisionByTarget.set(tKey, {
            ...(typeof ml === 'number' && Number.isFinite(ml) && ml > 0
              ? { acceptedMarginLeftPx: ml }
              : {}),
            ...(standaloneW && accW ? { acceptedWidthsPx: accW } : {}),
            revision: revisionOf(tpMark),
          });
        }
      }

      const gridDiag = diagnosticForTable(node, path, root);
      if (gridDiag) diagnostics.push(gridDiag);

      if (index > 0 && isElementNode(nodes[index - 1])) {
        const joinMark = marks.find(({ kind }) => kind === 'join');
        const breakMark =
          joinMark ?? marks.find(({ kind }) => kind === 'split');
        if (breakMark) {
          paragraphBreakByTarget.set(
            reviewTargetKey(root, 'element', [...parentPath, index - 1]),
            {
              kind: joinMark ? 'del' : 'ins',
              revision: revisionOf(breakMark),
            }
          );
        }
      }

      const structure = marks.find(
        (m) =>
          m.kind !== 'insert' &&
          m.kind !== 'delete' &&
          m.kind !== 'joined' &&
          m.kind !== 'join' &&
          m.kind !== 'split'
      );
      if (structure) {
        const revision = revisionOf(structure);
        structures.push({ node: 'element', path, revision, root });
        structuresByTarget.set(tKey, revision);
        structureKindByTarget.set(tKey, structure.kind);
        if (review) structurePreviousByTarget.set(tKey, review.accepted);
      }

      const shownWidths =
        tableType !== undefined &&
        node.type === tableType &&
        marks.some((m) => m.kind === 'format' && m.key === 'columnWidths')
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
          nextAncDel
        ),
      };
    });

  const rootValue = (nodes: Descendant[]): Value => nodes.filter(isElementNode);
  const roots = Object.fromEntries(
    Object.entries(stored.roots ?? {}).map(([root, nodes]) => [
      root,
      rootValue(build(nodes, root, [])),
    ])
  );
  const children = rootValue(build(stored.children, 'main', []));

  return Object.freeze({
    bound: stored.children.flatMap((n, i) => (holdsMarks(n) ? [i] : [])),
    ...gridTargets,
    diagnostics: Object.freeze(diagnostics),
    document: Object.freeze({
      children,
      ...(Object.keys(roots).length > 0 ? { roots } : {}),
    }),
    paragraphBreakByTarget,
    runs,
    runsByTarget,
    stored,
    structureKindByTarget,
    structurePreviousByTarget,
    structures,
    structuresByTarget,
  });
};
