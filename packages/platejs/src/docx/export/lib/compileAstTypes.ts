import type { ElementNode, Path } from '../../../core';
import type {
  DocxBlockProps,
  DocxBorder,
  DocxEncodeContext,
  DocxEncodedFragment,
  DocxMarkEncodeContext,
  DocxPropertyEncodeContext,
  DocxRunMarks,
  DocxTabStop,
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
  RowPropertyRevision,
  RowRevision,
  ReviewRun,
  TableGridRevision,
  TablePropertyRevision,
} from './reviewProjection';
import type { DocxRunStyle } from './styles';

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
    | Readonly<{ kind: 'task'; checked: boolean; strikethrough: boolean }>;
}>;

export type CompiledLinkRevision =
  | Readonly<{
      kind: 'unwrap' | 'wrap';
      revision: DocxRevision;
    }>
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
  | Readonly<{
      kind: 'lineBreak';
      reviewRun?: ReviewRun;
    }>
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
  | Readonly<{
      id: number;
      kind: 'commentRangeStart';
    }>
  | Readonly<{
      id: number;
      kind: 'commentRangeEnd';
    }>
  | Readonly<{
      kind: 'bookmarkStart';
      name: string;
    }>
  | Readonly<{
      kind: 'bookmarkEnd';
      name: string;
    }>;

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

export type CompiledTableCell = Readonly<
  TableCellProps & { children: readonly CompiledBlock[] }
>;

type TableRowProps = {
  cantSplit?: boolean;
  header?: boolean;
  minHeightPx?: number;
  propertyRevision?: RowPropertyRevision;
  rowRevision?: RowRevision;
};

export type CompiledTableRow = Readonly<
  TableRowProps & { cells: readonly CompiledTableCell[] }
>;

export type CompiledCommentMarker = Extract<
  CompiledInline,
  { kind: 'commentRangeEnd' | 'commentRangeStart' }
>;

type BlockSharedMeta = {
  isCheckedTaskContinuation?: boolean;
  listItem?: DocxListItem;
  mainBlockIndex?: number;
  reviewBlockEnd?: readonly string[];
  reviewBlockStart?: readonly string[];
};

export type CompiledBlockCommon = Readonly<
  BlockSharedMeta & {
    commentMarkers?: readonly CompiledCommentMarker[];
  }
>;

type ParagraphStyleName =
  | 'Heading1'
  | 'Heading2'
  | 'Heading3'
  | 'Heading4'
  | 'Heading5'
  | 'Heading6'
  | 'Normal'
  | 'Quote';

type ParagraphProps = {
  align?: DocxBlockProps['align'];
  bookmark?: string;
  bookmarkAliases?: readonly string[];
  codeLanguage?: string;
  firstLineIndentPx?: number;
  indentEndPx?: number;
  indentPx?: number;
  isCodeBlock?: boolean;
  keepLines?: boolean;
  keepNext?: boolean;
  kind: 'paragraph';
  lineHeight?: number;
  namedBookmark?: string;
  pageBreakAfter?: boolean;
  pageBreakBefore?: boolean;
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
  spaceAfterPx?: number;
  spaceBeforePx?: number;
  structureRevision?: DocxRevision;
  style?: ParagraphStyleName;
  tabStops?: readonly DocxTabStop[];
  widowControl?: boolean;
};

export type CompiledParagraph = CompiledBlockCommon &
  Readonly<ParagraphProps & { children: readonly CompiledInline[] }>;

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

export type CompiledTable = CompiledBlockCommon &
  Readonly<TableProps & { rows: readonly CompiledTableRow[] }>;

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

type CompiledBlockImage = CompiledBlockCommon &
  Readonly<
    BlockImageProps & {
      caption?: readonly CompiledInline[];
      image: ResolvedDocxImage;
      previousImage?: ResolvedDocxImage;
    }
  >;

type CompiledBlockEquation = CompiledBlockCommon &
  Readonly<{
    kind: 'blockEquation';
    latex: string;
    omml: string;
    previousOmml?: string;
    reviewRun?: ReviewRun;
    structureRevision?: DocxRevision;
  }>;

type CompiledHorizontalRule = CompiledBlockCommon &
  Readonly<{
    kind: 'horizontalRule';
    reviewRun?: ReviewRun;
  }>;

type CompiledPageBreak = CompiledBlockCommon &
  Readonly<{
    kind: 'pageBreak';
    reviewRun?: ReviewRun;
  }>;

type CompiledBlockquote = CompiledBlockCommon &
  Readonly<{
    children: readonly CompiledBlock[];
    kind: 'blockquote';
  }>;

type CompiledToc = CompiledBlockCommon &
  Readonly<{
    captionCategory?: string;
    children: readonly CompiledBlock[];
    kind: 'toc';
    reviewRun?: ReviewRun;
  }>;

export type CompiledBlock =
  | CompiledBlockEquation
  | CompiledBlockImage
  | CompiledBlockquote
  | CompiledHorizontalRule
  | CompiledPageBreak
  | CompiledParagraph
  | CompiledTable
  | CompiledToc;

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

export type TextProvenance = Readonly<{
  length: number;
  occurrence: number;
  order: number;
  path: Path;
  pathKey: string;
  root: string;
}>;

export type PendingInline =
  | ({
      -readonly [K in keyof TextSharedProps]: TextSharedProps[K];
    } & {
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
  | ({
      -readonly [K in keyof InlineImageSharedProps]: InlineImageSharedProps[K];
    } & { url: string })
  | {
      id?: number;
      kind: 'footnoteReference';
      ref: string;
      reviewRun?: ReviewRun;
    }
  | {
      kind: 'voidAnchor';
      provenance: TextProvenance;
    };

type PendingTableCell = TableCellProps & { children: PendingBlock[] };

export type PendingTableRow = TableRowProps & { cells: PendingTableCell[] };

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

export type PendingBlock =
  | (PendingBlockBase & ParagraphProps & { children: PendingInline[] })
  | (PendingBlockBase & TableProps & { rows: PendingTableRow[] })
  | (PendingBlockBase &
      BlockImageProps & {
        caption?: PendingInline[];
        previousUrl?: string;
        url: string;
      })
  | (PendingBlockBase & {
      kind: 'blockEquation';
      latex: string;
      previousLatex?: string;
      reviewRun?: ReviewRun;
      structureRevision?: DocxRevision;
    })
  | (PendingBlockBase & {
      kind: 'horizontalRule';
      reviewRun?: ReviewRun;
    })
  | (PendingBlockBase & {
      kind: 'pageBreak';
      reviewRun?: ReviewRun;
    })
  | (PendingBlockBase & {
      children: PendingBlock[];
      kind: 'blockquote';
    })
  | (PendingBlockBase & {
      children: PendingBlock[];
      kind: 'footnoteDefinition';
      ref: string;
    })
  | (PendingBlockBase & {
      captionCategory?: string;
      children: PendingBlock[];
      kind: 'toc';
      reviewRun?: ReviewRun;
    });

export type FragmentPayload =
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

export type ElementEncoderEntry = Readonly<{
  encode: (context: DocxEncodeContext) => unknown;
  owner: string;
  plugin: string;
  schema: unknown;
}>;

export type ElementTextFormatEntry = Readonly<{
  dropped: string;
  plugin: string;
  text: (context: Readonly<{ node: ElementNode }>) => string;
  type: string;
}>;

export type MarkEncoderEntry = Readonly<{
  encode: (context: DocxMarkEncodeContext) => DocxRunMarks | null;
  key: string;
  owner: string;
  plugin: string;
  schema: unknown;
}>;

export type MarkDroppedEntry = Readonly<{
  dropped: string;
  key: string;
  plugin: string;
}>;

export type PropertyEncoderEntry = Readonly<{
  encode: (context: DocxPropertyEncodeContext) => DocxBlockProps | null;
  owner: string;
  plugin: string;
  property: string;
  schema: unknown;
}>;

export type PropertyDroppedEntry = Readonly<{
  dropped: string;
  plugin: string;
  property: string;
}>;

export type CollectedDocxFormats = Readonly<{
  elementEncoders: ReadonlyMap<string, ElementEncoderEntry>;
  elementTextFormats: ReadonlyMap<string, ElementTextFormatEntry>;
  markDropped: ReadonlyMap<string, MarkDroppedEntry>;
  markEncoders: ReadonlyMap<string, MarkEncoderEntry>;
  propertyDropped: readonly PropertyDroppedEntry[];
  propertyEncoders: ReadonlyMap<string, readonly PropertyEncoderEntry[]>;
  schemaMarks: ReadonlyMap<string, string>;
}>;

export type NodeLocation = Readonly<{
  path: Path;
  root: string;
}>;

export type ChildrenLocation = Readonly<{
  parentPath: Path;
  root: string;
}>;

export type TextSpanRecord = Readonly<{
  containerRoots: ReadonlySet<string>;
  length: number;
  occurrence: number;
  order: number;
  path: Path;
  pathKey: string;
  root: string;
}>;

export type MainBlockRenderRecord = {
  count: number;
  firstBlock?: PendingBlock;
  hasForeignRoot: boolean;
  hasSiblingMainBlock: boolean;
  lastBlock?: PendingBlock;
  seenTextPaths: Set<string>;
  duplicateTextPath: boolean;
};

export type StoryCompileResult = Readonly<{
  blocks: PendingBlock[];
  diagnostics: DocxDiagnostic[];
  footnotes: readonly PendingFootnote[];
  mainBlockRecords: ReadonlyMap<number, MainBlockRenderRecord>;
  renderedRoots: ReadonlySet<string>;
  textSpans: readonly TextSpanRecord[];
}>;

export type PendingFootnote = Readonly<{
  blocks: readonly PendingBlock[];
  id: number;
  ref: string;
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
