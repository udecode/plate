import {
  type AuthoredMark,
  AuthoredPlugin,
  type AuthoredReview,
} from '../../../authored';
import {
  type Descendant,
  type Editor,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type Element as EditorElement,
  ElementApi,
  type Path,
  type Value,
} from '../../../core';
import { BaseTablePlugin, type TableElement } from '../../../features/table';
import type { DocxDiagnostic } from '../../internal/types';

/** A change as Word stores it; `id` numbers the change across the file. */
export type DocxRevision = Readonly<{ at: number; author: string; id: number }>;

export type ReviewRun = Readonly<{
  deletion: DocxRevision | null;
  format:
    | (DocxRevision & Readonly<{ previous: AuthoredReview['accepted'] }>)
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

export type ReviewProjection = Readonly<{
  /** Top-level blocks of the main root that hold review marks. */
  bound: readonly number[];
  diagnostics: readonly DocxDiagnostic[];
  document: EditorDocumentValue;
  runs: readonly ReviewRunEntry[];
  runsByTarget: ReadonlyMap<string, ReviewRun>;
  stored: EditorDocumentValue;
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

/**
 * Read the review marks of a stored document as Word revisions. Paths are the
 * stored document's, so ranges into it need no mapping.
 */
export const createReviewProjection = (
  editor: Editor,
  stored: EditorDocumentValue
): ReviewProjection => {
  const reviewOf = (node: Descendant) =>
    editor.plugin(AuthoredPlugin).read.reviewOf(node);
  const tablePlugin = editor.plugin(BaseTablePlugin);
  const { schema } = editor.read;
  const isInlineVoid = (node: Descendant) =>
    schema.isVoid(node) && schema.isInline(node);
  const gridRoleOf = (node: EditorElement) => {
    const structure = schema.element(node.type)?.structure;

    return structure?.kind === 'grid' ? structure.role : null;
  };
  const marksOf = (node: Descendant) =>
    'authored' in node && node.authored ? reviewOf(node).marks : [];
  const isPlacement = ({ kind }: AuthoredMark) =>
    kind === 'insert' || kind === 'delete';
  const placementOf = ({ at, change, inc, kind }: AuthoredMark) =>
    JSON.stringify([kind, change, inc ?? at]);
  const partsOf = (node: EditorElement): EditorElement[] =>
    node.children.flatMap((child) => {
      if (!ElementApi.isElement(child)) return [];
      const role = gridRoleOf(child);

      if (role === 'cell') return [child];
      if (role === 'row') return [child, ...partsOf(child)];

      return role === null ? partsOf(child) : [];
    });
  const holdsGridChange = (table: EditorElement) => {
    const wholeTableChanges = new Set(
      marksOf(table).filter(isPlacement).map(placementOf)
    );

    return [table, ...partsOf(table)].some((element) =>
      marksOf(element).some((mark) =>
        isPlacement(mark)
          ? !wholeTableChanges.has(placementOf(mark))
          : mark.kind === 'format'
      )
    );
  };
  const diagnostics: DocxDiagnostic[] = [];
  const revisionIds = new Map<string, number>();
  const runs: ReviewRunEntry[] = [];
  const runsByTarget = new Map<string, ReviewRun>();
  const structures: ReviewStructureEntry[] = [];
  const structuresByTarget = new Map<string, DocxRevision>();
  const revisionOf = ({ at, author, change }: AuthoredMark): DocxRevision => {
    let id = revisionIds.get(change);

    if (id === undefined) {
      id = revisionIds.size + 1;
      revisionIds.set(change, id);
    }

    return { at, author, id };
  };
  const build = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path
  ): Descendant[] =>
    nodes.map((node, index) => {
      const path = [...parentPath, index];
      const { authored, ...plain } = node as Descendant & {
        authored?: readonly AuthoredMark[];
      };
      const review = authored ? reviewOf(node) : null;
      const marks = review?.marks ?? [];
      const isText = !ElementApi.isElement(node);

      if (isText || isInlineVoid(node)) {
        const insertions = marks.filter(({ kind }) => kind === 'insert');
        const deletion = marks.find(({ kind }) => kind === 'delete');
        const format = isText
          ? marks.find(({ kind }) => kind === 'format')
          : undefined;

        if (insertions.length > 0 || deletion || format) {
          const run: ReviewRun = {
            deletion: deletion ? revisionOf(deletion) : null,
            format:
              format && review
                ? { ...revisionOf(format), previous: review.accepted }
                : null,
            insertionsOuterFirst: insertions.map(revisionOf),
          };
          const nodeKind = isText ? 'text' : 'element';

          runs.push({ node: nodeKind, path, root, run });
          runsByTarget.set(reviewTargetKey(root, nodeKind, path), run);
        }
      }
      if (!ElementApi.isElement(node)) return plain;
      if (
        root === 'main' &&
        gridRoleOf(node) === 'grid' &&
        holdsGridChange(node)
      ) {
        diagnostics.push({
          code: 'lossy-content',
          feature: 'authored-review',
          impact: 'lossy',
          message: `The table at ${path.join('.')} holds a pending row, column or table format change that Word's revisions cannot carry, so deciding it in Word gives a different table.`,
          path,
          root,
          severity: 'warning',
        });
      }
      const structure = marks.find(
        (mark) =>
          mark.kind !== 'insert' &&
          mark.kind !== 'delete' &&
          mark.kind !== 'joined'
      );

      if (structure) {
        const revision = revisionOf(structure);

        structures.push({
          node: 'element',
          path,
          revision,
          root,
        });
        structuresByTarget.set(
          reviewTargetKey(root, 'element', path),
          revision
        );
      }

      // The projection drops the marks the table plugin reads, so a table whose
      // column change waits keeps the widths the editor shows.
      const shownWidths =
        tablePlugin.installed &&
        node.type === tablePlugin.schema.type &&
        marks.some(
          (mark) => mark.kind === 'format' && mark.key === 'columnWidths'
        )
          ? { columnWidths: tablePlugin.api.columnWidths(node as TableElement) }
          : {};

      return {
        ...plain,
        ...shownWidths,
        children: build(node.children, root, path),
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
    runs,
    runsByTarget,
    stored,
    structures,
    structuresByTarget,
  });
};
