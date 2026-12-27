import type { PageSettings } from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import { DocxNumberingRegistry } from '../../internal/numbering';
import { createPartRelationships } from '../../internal/packageParts';
import type {
  PageLineNumbersConfig,
  PageWatermarkConfig,
  ResolvedDocxSection,
} from '../../internal/pageLayout';
import { pointToHalfPt } from '../../internal/units';
import type { CompiledDocxDocument, CompiledParagraph } from './compileAst';
import {
  createBookmarkRegistry,
  FOOTER_FILE_NAME,
  NS,
  resolvePageLayoutContext,
  type FontEntry,
  type Margins,
  type OoxmlBookmarkEntry,
  type PageSize,
  type ResolvedMargins,
} from './ooxmlPageContext.internal';
import { maxRevisionIdFromBlocks } from './ooxmlReviewWalkers.internal';
import type { ResolvedDocxImage } from './outputSafety';
import type { DocxRevision } from './reviewProjection';
import type {
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './styles';
import {
  DEFAULT_BODY_FONT,
  DEFAULT_BODY_FONT_SIZE_HALF_PT,
  parseFontFamily,
  WordStyles,
} from './wordStyles';

export type StoryRelTarget =
  | 'comments'
  | 'document'
  | 'footnotes'
  | (string & {});

export type ScopeContext = Readonly<{
  align?: DocxParagraphStyle['align'];
  continuationIndentTwips?: number;
  inQuote: boolean;
  lineHeight?: number;
  maximumWidth: number;
  outsideListWidth?: number;
  paragraphStyle?: CompiledParagraph['style'] | 'CommentText' | 'FootnoteText';
  relTarget: StoryRelTarget;
  runLook?: DocxRunStyle;
}>;

export type ListPlacement = Readonly<{
  level: number;
  numberingId: number;
}>;

type RevisionAttrs = Readonly<{
  'w:author': string;
  'w:date'?: string;
  'w:id': number;
}>;

export type BuildOoxmlIdSeeds = Readonly<{
  abstractNumId?: number;
  bookmarkId?: number;
  commentRelIdOffset?: number;
  docPrId?: number;
  footnoteId?: number;
  footnoteRelIdOffset?: number;
  mediaPaths?: ReadonlySet<string>;
  numId?: number;
  partRelIdOffsets?: ReadonlyMap<string, number>;
  relIdOffset?: number;
  revisionId?: number;
}>;

export type BuildOoxmlOptions = Readonly<{
  fontFamily?: string;
  idSeeds?: BuildOoxmlIdSeeds;
  lineNumbers?: PageLineNumbersConfig;
  margins?: Margins;
  orientation?: 'landscape' | 'portrait';
  pageNumber?: boolean;
  pageSettings?: PageSettings;
  pageSize?: PageSize;
  signal?: AbortSignal;
  skipReviewPart?: boolean;
  styles?: DocxExportStyles;
  title?: string;
  watermark?: PageWatermarkConfig;
}>;

export interface OoxmlBuildContext extends ReturnType<
  typeof createPartRelationships
> {
  readonly allocateBookmarkId: () => number;
  readonly availableDocumentSpace: number;
  readonly bodyFont: string;
  readonly bodyFontSizeHalfPt: number;
  readonly customFonts: FontEntry[];
  readonly embedImage: (
    image: ResolvedDocxImage,
    relTarget: StoryRelTarget
  ) => Readonly<{ fileName: string; id: number; relId: string }>;
  readonly emittedBookmarkIds: Set<number>;
  readonly ensureGeneratedFooterRelId: () => string | undefined;
  readonly footnoteIdOffset: number;
  readonly getFooterRelId: () => string | undefined;
  readonly getNextBookmarkId: () => number;
  readonly getReviewBookmarkId: (name: string) => number;
  readonly hasEvenHeaderOrFooter: boolean;
  readonly margins: ResolvedMargins;
  readonly mediaFiles: Map<string, Uint8Array>;
  readonly namedBookmarksByLower: ReadonlyMap<string, OoxmlBookmarkEntry>;
  readonly numbering: DocxNumberingRegistry;
  readonly opaqueBookmarks: ReadonlyMap<string, OoxmlBookmarkEntry>;
  readonly orientation: 'landscape' | 'portrait';
  readonly pageHeight: number;
  readonly pageWidth: number;
  readonly registerFont: (family: string) => string;
  readonly resolvedSections: readonly ResolvedDocxSection[] | undefined;
  readonly resolveBookmarkTarget: (
    target: string
  ) => OoxmlBookmarkEntry | undefined;
  readonly resolveWordFieldInstruction: (instruction: string) => string;
  readonly revisionAttrs: (revision: DocxRevision) => RevisionAttrs;
  readonly revisionIdOffset: number;
  readonly styles: DocxExportStyles | undefined;
  readonly wordStyles: WordStyles;
}

export const mergeRunStyles = (
  a: DocxRunStyle | undefined,
  b: DocxRunStyle | undefined
): DocxRunStyle | undefined => {
  if (!a) return b;
  if (!b) return a;

  return { ...a, ...b };
};

export const createOoxmlBuildContext = (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): OoxmlBuildContext => {
  const { idSeeds, signal, styles } = options;
  const maxCompiledRevisionId = Math.max(
    maxRevisionIdFromBlocks(compiled.blocks),
    ...compiled.footnotes.map((fn) => maxRevisionIdFromBlocks(fn.blocks)),
    ...(compiled.storyBlocks
      ? [...compiled.storyBlocks.values()].map(maxRevisionIdFromBlocks)
      : [])
  );
  // Word shares one annotation w:id namespace across revisions and bookmarks.
  const revisionIdOffset = Math.max(
    idSeeds?.revisionId ?? 0,
    idSeeds?.bookmarkId ?? 0
  );
  const maxRevisionIdUsed =
    maxCompiledRevisionId > 0
      ? revisionIdOffset + maxCompiledRevisionId
      : revisionIdOffset;
  const revisionAttrs = ({ at, author, id }: DocxRevision): RevisionAttrs => ({
    'w:author': author,
    ...(at > 0 ? { 'w:date': new Date(at).toISOString() } : {}),
    'w:id': id + revisionIdOffset,
  });

  throwIfDocxAborted(signal);

  const pageLayout = resolvePageLayoutContext(options);

  const rawBodyFont =
    styles?.body?.run?.fontFamily ?? options.fontFamily ?? DEFAULT_BODY_FONT;
  const customFonts: FontEntry[] = [];
  const registerFont = (family: string): string => {
    const parsed = parseFontFamily(family);

    customFonts.push(parsed);

    return parsed.fontName;
  };
  const bodyFont = registerFont(rawBodyFont);
  const bodyFontSizeHalfPt =
    typeof styles?.body?.run?.fontSizePt === 'number' &&
    Number.isFinite(styles.body.run.fontSizePt) &&
    styles.body.run.fontSizePt > 0
      ? pointToHalfPt(styles.body.run.fontSizePt)
      : DEFAULT_BODY_FONT_SIZE_HALF_PT;

  const wordStyles = new WordStyles(styles, registerFont);
  const numbering = new DocxNumberingRegistry(
    Math.max(0, idSeeds?.abstractNumId ?? 0, idSeeds?.numId ?? 0)
  );

  const footnoteIdOffset = idSeeds?.footnoteId ?? 0;
  const initialBookmarkId = Math.max(
    idSeeds?.bookmarkId !== undefined ? idSeeds.bookmarkId + 1 : 0,
    idSeeds?.revisionId !== undefined ? idSeeds.revisionId + 1 : 0,
    maxCompiledRevisionId > 0 ? maxRevisionIdUsed + 1 : 0
  );
  const bookmarks = createBookmarkRegistry(compiled, initialBookmarkId);

  const relationships = createPartRelationships(idSeeds);
  const { addRel } = relationships;
  let footerRelId: string | undefined;
  const ensureGeneratedFooterRelId = (): string | undefined => {
    if (!options.pageNumber) return undefined;
    if (!footerRelId) {
      footerRelId = addRel(
        'document',
        NS.footers,
        `${FOOTER_FILE_NAME}.xml`,
        'Internal'
      );
    }

    return footerRelId;
  };

  const mediaFiles = new Map<string, Uint8Array>();
  let nextMediaId = idSeeds?.docPrId ?? 0;
  let nextMediaFileSeq = 0;
  const embedImage = (
    image: ResolvedDocxImage,
    relTarget: StoryRelTarget
  ): Readonly<{ fileName: string; id: number; relId: string }> => {
    nextMediaId += 1;
    let fileName = '';

    do {
      nextMediaFileSeq += 1;
      fileName = `image-${nextMediaFileSeq}.${image.extension}`;
    } while (
      idSeeds?.mediaPaths?.has(`word/media/${fileName}`.toLowerCase()) ||
      mediaFiles.has(`word/media/${fileName}`)
    );

    mediaFiles.set(`word/media/${fileName}`, image.bytes);
    const relId = addRel(relTarget, NS.images, `media/${fileName}`, 'Internal');

    return { fileName, id: nextMediaId, relId };
  };

  const hasEvenHeaderOrFooter = Boolean(options.pageSettings?.differentOddEven);

  return {
    ...relationships,
    bodyFont,
    bodyFontSizeHalfPt,
    customFonts,
    embedImage,
    ensureGeneratedFooterRelId,
    footnoteIdOffset,
    getFooterRelId: () => footerRelId,
    hasEvenHeaderOrFooter,
    mediaFiles,
    numbering,
    registerFont,
    revisionAttrs,
    revisionIdOffset,
    styles,
    wordStyles,
    ...pageLayout,
    ...bookmarks,
  };
};
