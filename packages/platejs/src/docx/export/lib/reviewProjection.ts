import type { AuthoredMark } from '../../../authored/types';
import { type Descendant, type Path, isElementNode } from '../../../core';
import {
  getResolvedColumnWidthsForReview,
  type TableWidthState,
} from '../../internal/listAndTableHelpers.internal';
import type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  EditorDocumentValue,
  Value,
} from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import {
  createGridReviewChecker,
  findTableReviewDiagnostics,
  recordGridElementRevisions,
} from './reviewTableDiagnostics';
import {
  type CellPropertyRevision,
  type CellRevision,
  createReviewReader,
  type DocxRevision,
  type ParagraphBreakRevision,
  type PreparedDocxReviewBinding,
  type ReviewProjection,
  type ReviewProjectionInput,
  type ReviewRun,
  type ReviewRunEntry,
  type ReviewStructureEntry,
  reviewTargetKey,
  type RowPropertyRevision,
  type RowRevision,
  type TableGridRevision,
  type TablePropertyRevision,
} from './reviewTypes';

export {
  findTableReviewDiagnostics,
  reviewTargetKey,
  type CellPropertyRevision,
  type CellRevision,
  type DocxRevision,
  type ParagraphBreakRevision,
  type PreparedDocxReviewBinding,
  type ReviewProjection,
  type ReviewRun,
  type RowPropertyRevision,
  type RowRevision,
  type TableGridRevision,
  type TablePropertyRevision,
};

const holdsMarks = (node: Descendant): boolean =>
  'authored' in node || (isElementNode(node) && node.children.some(holdsMarks));

const DEFAULT_TABLE_WIDTH_STATE: TableWidthState = {
  defaultTableWidth: null,
  minColumnWidth: 48,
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
  }: ReviewProjectionInput,
  stored: EditorDocumentValue
): ReviewProjection => {
  const reviewOf = createReviewReader(readReview);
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

      const nextAncestorDeletion = recordGridElementRevisions({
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
        targets: gridTargets,
      });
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
