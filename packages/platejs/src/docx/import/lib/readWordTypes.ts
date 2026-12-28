import type {
  DocxImportBlockProps,
  DocxRunMarks,
  DocxTableCell,
} from '../../internal/docxMappingTypes.internal';
import type { DocxListItem } from '../../internal/numbering';
import type {
  DocxContentTypeIndex,
  PartImageRelationship,
} from '../../internal/packageParts';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic, DocxImportLimits } from '../../internal/types';
import type { XmlElement } from '../../internal/xmlTree';
import type { WordDroppedFeature, WordStyleIndex } from './wordStyles';

export type DocxImportBlobOffload = {
  inlineThresholdBytes: number;
  inlineTotalBytes: number;
  maxInlineTotalBytes: number;
  nonce: string;
  offloadedParts: Map<
    string,
    Readonly<{ bytes: Uint8Array; mimeType: string; placeholder: string }>
  >;
};

export type DocxImportImageBudget = {
  blobOffload?: DocxImportBlobOffload;
  chargedParts: Set<string>;
  dataUrls: Map<string, string>;
  totalBytes: number;
};

export const createDocxImportImageBudget = (
  blobOffload?: DocxImportBlobOffload
): DocxImportImageBudget => ({
  ...(blobOffload ? { blobOffload } : {}),
  chargedParts: new Set(),
  dataUrls: new Map(),
  totalBytes: 0,
});

type DocxRevisionMode = 'delete' | 'insert';

export type ActiveWordRevision = Readonly<{
  id: string;
  mode: DocxRevisionMode;
}>;

export type CollectedWordRevision = Readonly<{
  authorId: string;
  createdAt: number;
  id: string;
  kind:
    | 'del'
    | 'ins'
    | 'moveFrom'
    | 'moveTo'
    | 'pPrChange'
    | 'rPrChange'
    | 'tblGridChange'
    | 'tblPrChange'
    | 'tcPrChange'
    | 'trPrChange';
  moveName?: string;
}>;

/** Inline node in the internal Word story tree, carrying revision & comment markers. */
export type WordInlineNode =
  | Readonly<{
      formatRevision?: Readonly<{
        id: string;
        previousMarks: DocxRunMarks;
      }>;
      kind: 'text';
      marks: DocxRunMarks;
      revisions: readonly ActiveWordRevision[];
      text: string;
    }>
  | Readonly<{
      children: readonly WordInlineNode[];
      kind: 'link';
      revisions: readonly ActiveWordRevision[];
      url: string;
    }>
  | Readonly<{
      kind: 'inlineEquation';
      latex: string;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      kind: 'footnoteReference';
      ref: string;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      checked: boolean;
      kind: 'checkbox';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      instruction: string;
      inventoryStarts?: readonly number[];
      kind: 'wordField';
      revisions: readonly ActiveWordRevision[];
      text: string;
    }>
  | Readonly<{
      kind: 'mention';
      label?: string;
      ref: string;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      kind: 'pageBreak';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      id: string;
      kind: 'commentStart';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      id: string;
      kind: 'commentEnd';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      id: string;
      kind: 'commentRef';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      alt?: string;
      heightPx?: number;
      kind: 'inlineImageBlock';
      revisions: readonly ActiveWordRevision[];
      url: string;
      widthPx?: number;
    }>;

export type WordCellPropertyRevision = Readonly<{
  id: string;
  previousBackgroundColor?: string;
  previousBorders?: DocxTableCell['borders'];
  previousVerticalAlign?: 'bottom' | 'center' | 'top';
}>;

export type WordRowPropertyRevision = Readonly<{
  id: string;
  previousMinHeightPx?: number;
}>;

export type WordTablePropertyRevision = Readonly<{
  hasColumnWidthsChange?: boolean;
  hasMarginLeftChange?: boolean;
  id: string;
  previousColumnWidthsPx?: readonly number[];
  previousMarginLeftPx?: number;
}>;

export type WordTableCell = Readonly<{
  backgroundColor?: string;
  borders?: DocxTableCell['borders'];
  children: readonly WordBlockNode[];
  colSpan?: number;
  header?: boolean;
  propertyRevision?: WordCellPropertyRevision;
  revision?: ActiveWordRevision;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
}>;

export type WordTableRow = Readonly<{
  cantSplit?: boolean;
  cells: readonly WordTableCell[];
  header?: boolean;
  minHeightPx?: number;
  propertyRevision?: WordRowPropertyRevision;
  revision?: ActiveWordRevision;
}>;

type WordBlockFormatRevision = Readonly<{
  id: string;
  previousKind: 'heading' | 'paragraph';
  previousLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  previousProps?: DocxImportBlockProps;
}>;

/** Block node in the internal Word story tree, carrying revision & binding metadata. */
export type WordBlockNode =
  | Readonly<{
      bindingIds?: readonly string[];
      children: readonly WordInlineNode[];
      formatRevision?: WordBlockFormatRevision;
      kind: 'paragraph';
      paragraphBreak?: Readonly<{
        mode: 'delete' | 'insert';
        revision: ActiveWordRevision;
      }>;
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      children: readonly WordInlineNode[];
      formatRevision?: WordBlockFormatRevision;
      kind: 'heading';
      level: 1 | 2 | 3 | 4 | 5 | 6;
      paragraphBreak?: Readonly<{
        mode: 'delete' | 'insert';
        revision: ActiveWordRevision;
      }>;
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      children: readonly WordBlockNode[];
      kind: 'blockquote';
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      commentEnds?: readonly string[];
      commentStarts?: readonly string[];
      kind: 'horizontalRule';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      commentEnds?: readonly string[];
      commentStarts?: readonly string[];
      kind: 'pageBreak';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      columnWidthsPx?: readonly number[];
      kind: 'table';
      marginLeftPx?: number;
      propertyRevision?: WordTablePropertyRevision;
      revisions: readonly ActiveWordRevision[];
      rows: readonly WordTableRow[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      commentEnds?: readonly string[];
      commentStarts?: readonly string[];
      kind: 'blockEquation';
      latex: string;
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      captionCategory?: string;
      children: readonly WordBlockNode[];
      kind: 'toc';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      alt?: string;
      bindingIds?: readonly string[];
      commentEnds?: readonly string[];
      commentStarts?: readonly string[];
      heightPx?: number;
      kind: 'blockImage';
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
      url: string;
      widthPx?: number;
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      children: readonly WordInlineNode[];
      kind: 'codeBlock';
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
    }>;

export type ReadWordStoryOptions = Readonly<{
  /** Whether to decode embedded raster images into `blockImage` nodes (disabled in comments). */
  allowImages?: boolean;
  /** Verified review-part bookmark names (`_ReviewBlock*`) to bind to blocks. */
  bindingBookmarks?: ReadonlyMap<string, string>;
  /** Package `[Content_Types].xml` index for raster MIME checks. */
  contentTypes?: DocxContentTypeIndex;
  /** Package entries for resolving embedded raster image parts. */
  entries?: ReadonlyMap<string, Uint8Array>;
  /** Footnote IDs present in the footnotes part that may be emitted as references. */
  footnoteIds?: ReadonlySet<string>;
  /** Hyperlink `r:id -> target` map for this story part. */
  hyperlinks: ReadonlyMap<string, string>;
  /** Shared import-wide raster image byte budget. */
  imageBudget?: DocxImportImageBudget;
  /** Image `r:id -> target` relationship map for this story part. */
  images?: ReadonlyMap<string, PartImageRelationship>;
  limits: DocxImportLimits;
  /** List items precomputed by `readDocxNumbering` for this story's XML document. */
  numbering: ReadonlyMap<XmlElement, DocxListItem>;
  /** Package part name for diagnostics (e.g. `word/document.xml`). */
  part: string;
  /** Whether a mention plugin will decode recognized Word mention tags into editable nodes. */
  preserveMentions?: boolean;
  /** Whether a page-break plugin will decode manual `<w:br w:type="page"/>` breaks into void blocks. */
  preservePageBreaks?: boolean;
  /** Whether a table plugin will keep cell backgrounds (enables contrast against cell fill). */
  preserveTableStyles?: boolean;
  /** Whether a TOC plugin will collapse recognized TOC blocks (suppresses cached-entry property-dropped warnings). */
  preserveToc?: boolean;
  /** Whether a field plugin will decode recognized Word dynamic fields into editable nodes. */
  preserveWordFields?: boolean;
  /** Resolve a paragraph's prior list membership from `w:pPrChange/w:pPr`. */
  resolveListItem?: (
    properties: XmlElement | undefined
  ) => DocxListItem | undefined;
  /** Shared package-wide revision counter enforcing `limits.maxRevisions` across stories. */
  revisionBudget?: { count: number; limitHit: boolean };
  /** Whether to inspect `w:document/w:background` on this story's document root. */
  rootDocument?: XmlElement;
  styles: WordStyleIndex;
  /** Suppress per-reference unresolved endnote diagnostics when the endnotes part was already reported. */
  suppressMissingEndnoteRefDiagnostic?: boolean;
  /** Suppress per-reference unresolved footnote diagnostics when the footnotes part was already reported missing-plugin. */
  suppressMissingFootnoteRefDiagnostic?: boolean;
}>;

export type ReadWordStoryResult = Readonly<{
  blocks: readonly WordBlockNode[];
  bodySpans: readonly DocxRawBodySpan[];
  consumedInventoryStarts: ReadonlySet<number>;
  diagnostics: readonly DocxDiagnostic[];
  droppedProperties: ReadonlyMap<WordDroppedFeature, number>;
  referencedComments: ReadonlySet<string>;
  referencedFootnotes: ReadonlySet<string>;
  revisions: readonly CollectedWordRevision[];
}>;
