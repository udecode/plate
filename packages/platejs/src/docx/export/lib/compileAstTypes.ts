import type { Path } from '../../../core';
import type {
  DocxBlockProps,
  DocxBorder,
  DocxEncodedFragment,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import type { ListElement } from '../../internal/listAndTableHelpers.internal';
import type { EditorDocumentRecords } from '../../internal/plateAdapter.internal';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import type { ResolvedDocxImage } from './outputSafety';
import type {
  CellPropertyRevision,
  CellRevision,
  DocxRevision,
  ParagraphBreakRevision,
  PreparedDocxReviewBinding,
  ReviewRun,
  RowPropertyRevision,
  RowRevision,
  TableGridRevision,
  TablePropertyRevision,
} from './reviewProjection';
import type { DocxRunStyle } from './styles';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export type DocxListItem = Readonly<{
  level: number;
  levels?: ListElement['listLevels'];
  list: Readonly<{ id: string; root: string; story: string }>;
  marker:
    | Readonly<{ explicitStyle?: string; kind: 'bulleted'; style: string }>
    | Readonly<{
        explicitStyle?: string;
        kind: 'numbered';
        number: number;
        restart: boolean;
        style: string;
      }>
    | Readonly<{ checked: boolean; kind: 'task'; strikethrough: boolean }>;
}>;

export type CompiledLinkRevision =
  | Readonly<{ kind: 'unwrap' | 'wrap'; revision: DocxRevision }>
  | Readonly<{
      kind: 'urlChange';
      previousTarget: string;
      previousTargetKind: 'bookmark' | 'external';
      revision: DocxRevision;
    }>;

type TextSharedProps = Readonly<{
  kind: 'text';
  lookMarks?: DocxRunStyle;
  marks?: DocxRunMarks;
  placeholder?: 'equation' | 'toc' | true;
  previousMarks?: DocxRunMarks;
  reviewRun?: ReviewRun;
  text: string;
}>;

type InlineImageSharedProps = Readonly<{
  alt?: string;
  heightPx?: number;
  kind: 'inlineImage';
  reviewRun?: ReviewRun;
  widthPx?: number;
}>;

type SharedLeafInline =
  | Readonly<{ kind: 'lineBreak'; reviewRun?: ReviewRun }>
  | Readonly<{
      instruction: string;
      kind: 'wordField';
      reviewRun?: ReviewRun;
      text: string;
    }>
  | Readonly<{
      kind: 'mention';
      label?: string;
      ref: string;
      reviewRun?: ReviewRun;
    }>
  | Readonly<{ id: number; kind: 'commentRangeEnd' | 'commentRangeStart' }>
  | Readonly<{ kind: 'bookmarkEnd' | 'bookmarkStart'; name: string }>;

type TableCellProps = {
  backgroundColor?: string;
  borders?: Readonly<{
    bottom?: DocxBorder;
    left?: DocxBorder;
    right?: DocxBorder;
    top?: DocxBorder;
  }>;
  cellRevision?: CellRevision;
  colSpan?: number;
  header?: boolean;
  isCalloutIcon?: boolean;
  propertyRevision?: CellPropertyRevision;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
  widthPct?: number;
  widthPx?: number;
};

type TableRowProps = {
  cantSplit?: boolean;
  header?: boolean;
  minHeightPx?: number;
  propertyRevision?: RowPropertyRevision;
  rowRevision?: RowRevision;
};

type BlockSharedMeta = {
  isCheckedTaskContinuation?: boolean;
  listItem?: DocxListItem;
  mainBlockIndex?: number;
  reviewBlockEnd?: readonly string[];
  reviewBlockStart?: readonly string[];
};

type ParagraphStyleName =
  | 'Heading1'
  | 'Heading2'
  | 'Heading3'
  | 'Heading4'
  | 'Heading5'
  | 'Heading6'
  | 'Normal'
  | 'Quote';

type ParagraphProps = Mutable<DocxBlockProps> & {
  bookmarkAliases?: readonly string[];
  codeLanguage?: string;
  isCodeBlock?: boolean;
  kind: 'paragraph';
  namedBookmark?: string;
  paragraphBreakRevision?: ParagraphBreakRevision;
  previousAlign?: DocxBlockProps['align'];
  previousFirstLineIndentPx?: number;
  previousIndentEndPx?: number;
  previousIndentPx?: number;
  previousLineHeight?: number;
  previousListItem?: DocxListItem;
  previousSpaceAfterPx?: number;
  previousSpaceBeforePx?: number;
  previousStyle?: 'HTMLPreformatted' | ParagraphStyleName;
  reviewRun?: ReviewRun;
  structureRevision?: DocxRevision;
  style?: ParagraphStyleName;
};

type TableProps = {
  borders?: 'default' | 'none';
  calloutVariant?: string;
  columnWidthsPx?: readonly number[];
  gridRevision?: TableGridRevision;
  isCallout?: boolean;
  kind: 'table';
  marginLeftPx?: number;
  propertyRevision?: TablePropertyRevision;
};

type BlockImageProps = {
  alt?: string;
  heightPx?: number;
  kind: 'blockImage';
  previousHeightPx?: number;
  previousWidthPx?: number;
  reviewRun?: ReviewRun;
  structureRevision?: DocxRevision;
  widthPx?: number;
};

type BlockNodeUnion<
  TBase,
  TBlock,
  TInline,
  TRow,
  TImageExtra,
  TEquationExtra,
> =
  | (TBase & ParagraphProps & { children: TInline })
  | (TBase & TableProps & { rows: TRow })
  | (TBase & BlockImageProps & TImageExtra)
  | (TBase & {
      kind: 'blockEquation';
      latex: string;
      reviewRun?: ReviewRun;
      structureRevision?: DocxRevision;
    } & TEquationExtra)
  | (TBase & { kind: 'horizontalRule'; reviewRun?: ReviewRun })
  | (TBase & { kind: 'pageBreak'; reviewRun?: ReviewRun })
  | (TBase & { children: TBlock; kind: 'blockquote' })
  | (TBase & {
      captionCategory?: string;
      children: TBlock;
      kind: 'toc';
      reviewRun?: ReviewRun;
    });

export type TextProvenance = Readonly<{
  length: number;
  occurrence: number;
  order: number;
  path: Path;
  pathKey: string;
  root: string;
}>;

export type PendingInline =
  | (Mutable<TextSharedProps> & {
      provenance?: TextProvenance;
      sliceEnd?: number;
      sliceStart?: number;
    })
  | SharedLeafInline
  | {
      children: PendingInline[];
      kind: 'link';
      linkRevision?:
        | Readonly<{ kind: 'unwrap' | 'wrap'; revision: DocxRevision }>
        | Readonly<{
            kind: 'urlChange';
            previousUrl: string;
            revision: DocxRevision;
          }>;
      url: string;
    }
  | {
      kind: 'inlineEquation';
      latex: string;
      previousLatex?: string;
      reviewRun?: ReviewRun;
    }
  | (Mutable<InlineImageSharedProps> & { url: string })
  | {
      id?: number;
      kind: 'footnoteReference';
      ref: string;
      reviewRun?: ReviewRun;
    }
  | { kind: 'voidAnchor'; provenance: TextProvenance };

export type PendingTableRow = TableRowProps & {
  cells: Array<TableCellProps & { children: PendingBlock[] }>;
};

export type PendingBlockBase = Omit<
  BlockSharedMeta,
  'reviewBlockEnd' | 'reviewBlockStart'
> & {
  reviewBlockEnd?: string[];
  reviewBlockStart?: string[];
  roots: Set<string>;
  sourcePath?: Path;
  sourceRoot?: string;
  voidAnchors?: PendingInline[];
};

export type PendingBlock =
  | BlockNodeUnion<
      PendingBlockBase,
      PendingBlock[],
      PendingInline[],
      PendingTableRow[],
      { caption?: PendingInline[]; previousUrl?: string; url: string },
      { previousLatex?: string }
    >
  | (PendingBlockBase & {
      children: PendingBlock[];
      kind: 'footnoteDefinition';
      ref: string;
    });

export type CompiledInline =
  | TextSharedProps
  | SharedLeafInline
  | Readonly<{
      children: readonly CompiledInline[];
      kind: 'link';
      linkRevision?: CompiledLinkRevision;
      target: string;
      targetKind: 'bookmark' | 'external';
    }>
  | Readonly<{
      kind: 'inlineEquation';
      latex: string;
      omml: string;
      previousOmml?: string;
      reviewRun?: ReviewRun;
    }>
  | (InlineImageSharedProps & Readonly<{ image: ResolvedDocxImage }>)
  | Readonly<{
      id: number;
      kind: 'footnoteReference';
      ref: string;
      reviewRun?: ReviewRun;
    }>;

export type CompiledTableCell = Readonly<
  TableCellProps & { children: readonly CompiledBlock[] }
>;

export type CompiledTableRow = Readonly<
  TableRowProps & { cells: readonly CompiledTableCell[] }
>;

export type CompiledCommentMarker = Extract<
  CompiledInline,
  { kind: 'commentRangeEnd' | 'commentRangeStart' }
>;

export type CompiledBlockCommon = Readonly<
  BlockSharedMeta & { commentMarkers?: readonly CompiledCommentMarker[] }
>;

export type CompiledBlock = Readonly<
  BlockNodeUnion<
    CompiledBlockCommon,
    readonly CompiledBlock[],
    readonly CompiledInline[],
    readonly CompiledTableRow[],
    {
      caption?: readonly CompiledInline[];
      image: ResolvedDocxImage;
      previousImage?: ResolvedDocxImage;
    },
    { omml: string; previousOmml?: string }
  >
>;

export type CompiledParagraph = Extract<CompiledBlock, { kind: 'paragraph' }>;
export type CompiledTable = Extract<CompiledBlock, { kind: 'table' }>;

export type CompiledComment = Readonly<{
  blocks: readonly CompiledBlock[];
  comment: DocxComment;
  id: number;
  paragraphId: string;
}>;

export type CompiledFootnote = Readonly<{
  blocks: readonly CompiledBlock[];
  id: number;
  ref: string;
}>;

export type CompiledDocxDocument = Readonly<{
  blocks: readonly CompiledBlock[];
  comments: readonly CompiledComment[];
  diagnostics: readonly DocxDiagnostic[];
  footnotes: readonly CompiledFootnote[];
  renderedRoots: ReadonlySet<string>;
  reviewBindings: readonly PreparedDocxReviewBinding[];
  reviewRecords: EditorDocumentRecords | undefined;
  storyBlocks?: ReadonlyMap<string, readonly CompiledBlock[]>;
}>;

type FragmentPayload =
  | Readonly<{
      blocks: PendingBlock[];
      kind: 'blocks';
      rootsUsed: ReadonlySet<string>;
    }>
  | Readonly<{
      inlines: PendingInline[];
      kind: 'inlines';
      rootsUsed: ReadonlySet<string>;
    }>;

const FRAGMENT_PAYLOADS = new WeakMap<object, FragmentPayload>();

export const createFragment = (
  payload: FragmentPayload
): DocxEncodedFragment => {
  const handle = Object.freeze({}) as DocxEncodedFragment;

  FRAGMENT_PAYLOADS.set(handle, payload);

  return handle;
};

export const readFragment = (value: unknown): FragmentPayload | undefined =>
  typeof value === 'object' && value !== null
    ? FRAGMENT_PAYLOADS.get(value)
    : undefined;

export type NodeLocation = Readonly<{ path: Path; root: string }>;
export type ChildrenLocation = Readonly<{ parentPath: Path; root: string }>;

export type TextSpanRecord = TextProvenance &
  Readonly<{ containerRoots: ReadonlySet<string> }>;

export type MainBlockRenderRecord = {
  count: number;
  duplicateTextPath: boolean;
  firstBlock?: PendingBlock;
  hasForeignRoot: boolean;
  hasSiblingMainBlock: boolean;
  lastBlock?: PendingBlock;
  seenTextPaths: Set<string>;
};

export type PendingFootnote = Readonly<{
  blocks: readonly PendingBlock[];
  id: number;
  ref: string;
}>;

export type StoryCompileResult = Readonly<{
  blocks: PendingBlock[];
  diagnostics: DocxDiagnostic[];
  footnotes: readonly PendingFootnote[];
  mainBlockRecords: ReadonlyMap<number, MainBlockRenderRecord>;
  renderedRoots: ReadonlySet<string>;
  textSpans: readonly TextSpanRecord[];
}>;

export type PendingCompiledDocx = Readonly<{
  diagnostics: DocxDiagnostic[];
  mainStory: StoryCompileResult;
  pendingCommentStories: ReadonlyArray<
    Readonly<{
      comment: DocxComment;
      id: number;
      paragraphId: string;
      story: StoryCompileResult;
    }>
  >;
  pendingStoryRoots: ReadonlyMap<string, StoryCompileResult>;
  quoteDiagnostics: readonly DocxDiagnostic[];
  renderedRoots: ReadonlySet<string>;
  reviewBindings: readonly PreparedDocxReviewBinding[];
  reviewRecords: EditorDocumentRecords | undefined;
}>;

/**
 * Shared predicate deciding whether a block stays inside Word's flat `Quote`
 * paragraph style or leaves the quote. Used by both OOXML emission and
 * `quote-structure` diagnostics so warnings always match the emitted file.
 */
export const isQuoteParagraphBlock = <
  T extends Readonly<{
    isCodeBlock?: boolean;
    kind: string;
    listItem?: unknown;
    style?: string;
  }>,
>(
  block: T
): block is Extract<T, Readonly<{ kind: 'paragraph' }>> =>
  block.kind === 'paragraph' &&
  !block.listItem &&
  !block.isCodeBlock &&
  (!block.style || block.style === 'Normal' || block.style === 'Quote');
