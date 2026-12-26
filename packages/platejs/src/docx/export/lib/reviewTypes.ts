import type {
  Descendant,
  ElementNode as EditorElement,
  Path,
} from '../../../core';
import type { DocxTableCell } from '../../internal/docxMappingTypes.internal';
import type { TableWidthState } from '../../internal/listAndTableHelpers.internal';
import type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  EditorDocumentValue,
  EditorStateSchemaApi,
  Value,
} from '../../internal/plateAdapter.internal';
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

export type ReviewProjectionInput = Readonly<{
  readColumnWidths?: (table: EditorElement) => readonly number[] | undefined;
  resolveAuthor?: (userId: string) => string;
  reviewOf?: (node: unknown) => AuthoredDocumentReview;
  schema: EditorStateSchemaApi;
  tableType?: string;
  tableWidthState?: TableWidthState;
}>;

export const SUPPORTED_TABLE_FORMAT_KEYS = new Set([
  'columnWidths',
  'marginLeft',
]);
export const SUPPORTED_ROW_FORMAT_KEYS = new Set(['height']);
export const SUPPORTED_CELL_FORMAT_KEYS = new Set([
  'backgroundColor',
  'borders',
  'verticalAlign',
]);

export const reviewTargetKey = (
  root: string,
  node: 'element' | 'text',
  path: Path
): string => `${root}\0${node}\0${path.join(',')}`;

export const gridRoleOf = (
  schema: EditorStateSchemaApi,
  node: EditorElement
) => {
  const structure = schema.element(node.type)?.structure;

  return structure?.kind === 'grid' ? structure.role : null;
};

export const createReviewReader =
  (readReview?: (node: unknown) => AuthoredDocumentReview) =>
  (node: Descendant): AuthoredDocumentReview => {
    if (!readReview) {
      throw new TypeError(
        'Exporting a document with suggestions requires AuthoredPlugin.'
      );
    }

    return readReview(node);
  };
