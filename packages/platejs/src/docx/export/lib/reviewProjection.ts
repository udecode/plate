import type { AuthoredMark } from '../../../authored';
import {
  type Descendant,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type Element as EditorElement,
  type EditorStateSchemaApi,
  ElementApi,
  type Path,
  type Value,
} from '../../../core';
import type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
} from '../../../facade';
import {
  getResolvedColumnWidthsForReview,
  type TableWidthState,
} from '../../../features/table/lib/internal/widths';
import type { DocxDiagnostic } from '../../internal/types';

/** A change as Word stores it; `id` numbers the change across the file. */
export type DocxRevision = Readonly<{ at: number; author: string; id: number }>;

export type ReviewRun = Readonly<{
  deletion: DocxRevision | null;
  format:
    | (DocxRevision &
        Readonly<{ previous: AuthoredDocumentReview['accepted'] }>)
    | null;
  insertionsOuterFirst: readonly DocxRevision[];
}>;

export type ReviewHostTarget = Readonly<{
  node: 'element' | 'text';
  path: Path;
  root: string;
}>;

export type ReviewRunEntry = ReviewHostTarget &
  Readonly<{
    run: ReviewRun;
  }>;

export type ReviewStructureEntry = ReviewHostTarget &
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

export type ReviewProjection = Readonly<{
  /** Top-level blocks of the main root that hold review marks. */
  bound: readonly number[];
  diagnostics: readonly DocxDiagnostic[];
  document: EditorDocumentValue;
  paragraphBreakByTarget: ReadonlyMap<string, ParagraphBreakRevision>;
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
}>;

/** A review export's stored blocks and records bound to Word bookmarks. */
export type PreparedDocxReviewBinding = Readonly<{
  name: string;
  nodes: Value;
}>;

export type PreparedDocxReviewPart = Readonly<{
  bindings: readonly PreparedDocxReviewBinding[];
  records: EditorDocumentRecords | undefined;
}>;

export const reviewTargetKey = (
  root: string,
  node: 'element' | 'text',
  path: Path
): string => `${root}\0${node}\0${path.join(',')}`;

const holdsMarks = (node: Descendant): boolean =>
  'authored' in node ||
  (ElementApi.isElement(node) && node.children.some(holdsMarks));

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
  const placementOf = ({ at, change, inc, kind }: AuthoredDocumentReviewMark) =>
    JSON.stringify([kind, change, inc ?? at]);
  const holdsGridChange = (table: EditorElement) => {
    const wholeTableChanges = new Set(
      marksOf(table).filter(isPlacement).map(placementOf)
    );

    if (
      marksOf(table).some(
        (mark) => !isPlacement(mark) && mark.kind === 'format'
      )
    ) {
      return true;
    }

    const rowHasSpan = (row: EditorElement): boolean =>
      row.children.some((cell) => {
        if (!ElementApi.isElement(cell) || gridRoleOf(cell) !== 'cell') {
          return false;
        }
        const rawRowSpan = (cell as Record<string, unknown>).rowSpan;

        return typeof rawRowSpan === 'number' && rawRowSpan > 1;
      });
    const tableHasRowSpan = table.children.some(
      (child) =>
        ElementApi.isElement(child) &&
        gridRoleOf(child) === 'row' &&
        rowHasSpan(child)
    );

    const checkElement = (
      element: EditorElement,
      rowPlacementKeys: ReadonlySet<string> | null
    ): boolean => {
      const role = gridRoleOf(element);

      if (role === 'row') {
        const ownRowMarks = marksOf(element);
        const ownRowPlacements = ownRowMarks.filter(
          (mark) =>
            isPlacement(mark) && !wholeTableChanges.has(placementOf(mark))
        );

        if (
          ownRowMarks.some(
            (mark) => !isPlacement(mark) && mark.kind === 'format'
          )
        ) {
          return true;
        }
        if (ownRowPlacements.length > 1) return true;
        if (wholeTableChanges.size > 0 && ownRowPlacements.length > 0) {
          return true;
        }
        if (ownRowPlacements.length === 1 && tableHasRowSpan) return true;
        const nextRowKeys = new Set(ownRowPlacements.map(placementOf));

        return element.children.some(
          (child) =>
            ElementApi.isElement(child) && checkElement(child, nextRowKeys)
        );
      }
      if (role === 'cell') {
        const cellMarks = marksOf(element);

        if (
          cellMarks.some((mark) => !isPlacement(mark) && mark.kind === 'format')
        ) {
          return true;
        }

        return cellMarks.some((mark) => {
          if (!isPlacement(mark)) return false;
          const key = placementOf(mark);

          return !wholeTableChanges.has(key) && !rowPlacementKeys?.has(key);
        });
      }

      return element.children.some(
        (child) =>
          ElementApi.isElement(child) && checkElement(child, rowPlacementKeys)
      );
    };

    return table.children.some(
      (child) => ElementApi.isElement(child) && checkElement(child, null)
    );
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

      if (!ElementApi.isElement(node)) continue;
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
  const gridRoleOf = (node: EditorElement) => {
    const structure = schema.element(node.type)?.structure;

    return structure?.kind === 'grid' ? structure.role : null;
  };
  const revisionOf = ({
    at,
    author,
    change,
  }: AuthoredDocumentReviewMark): DocxRevision => {
    let id = revisionIds.get(change);

    if (id === undefined) {
      id = revisionIds.size + 1;
      revisionIds.set(change, id);
    }

    return { at, author: resolveAuthor(author), id };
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
      const isText = !ElementApi.isElement(node);

      const ownInsertions = marks
        .filter(({ kind }) => kind === 'insert')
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
      if (!ElementApi.isElement(node)) return plain;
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
      }
      const gridDiagnostic = gridChecker.diagnosticForTable(node, path, root);

      if (gridDiagnostic) {
        diagnostics.push(gridDiagnostic);
      }
      if (index > 0 && ElementApi.isElement(nodes[index - 1])) {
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
    nodes.filter((node) => ElementApi.isElement(node));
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
    diagnostics: Object.freeze(diagnostics),
    document: Object.freeze({
      children,
      ...(Object.keys(roots).length > 0 ? { roots } : {}),
    }),
    paragraphBreakByTarget,
    rowRevisionsByTarget,
    runs,
    runsByTarget,
    stored,
    structureKindByTarget,
    structurePreviousByTarget,
    structures,
    structuresByTarget,
  });
};
