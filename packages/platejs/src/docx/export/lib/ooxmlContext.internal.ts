import type { PageSettings } from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import type {
  PageLineNumbersConfig,
  PageWatermarkConfig,
  ResolvedDocxSection,
} from '../../internal/pageLayout';
import { pointToHalfPt } from '../../internal/units';
import type { CompiledDocxDocument, CompiledParagraph } from './compileAst';
import { DocxNumberingRegistry } from './ooxmlNumbering';
import {
  createBookmarkRegistry,
  FOOTER_FILE_NAME,
  NS,
  resolvePageLayoutContext,
  type FontEntry,
  type Margins,
  type OoxmlBookmarkEntry,
  type PageSize,
  type RelationshipEntry,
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

type ContentTypeOverride = Readonly<{
  contentType: string;
  partName: string;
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

export interface OoxmlBuildContext {
  readonly addRel: (
    relTarget: StoryRelTarget,
    type: string,
    target: string,
    targetMode?: 'External' | 'Internal'
  ) => string;
  readonly allocateBookmarkId: () => number;
  readonly availableDocumentSpace: number;
  readonly bodyFont: string;
  readonly bodyFontSizeHalfPt: number;
  readonly commentRels: RelationshipEntry[];
  readonly customFonts: FontEntry[];
  readonly documentRels: RelationshipEntry[];
  readonly embedImage: (
    image: ResolvedDocxImage,
    relTarget: StoryRelTarget
  ) => Readonly<{ fileName: string; id: number; relId: string }>;
  readonly emittedBookmarkIds: Set<number>;
  readonly ensureGeneratedFooterRelId: () => string | undefined;
  readonly extraOverrides: ContentTypeOverride[];
  readonly footnoteIdOffset: number;
  readonly footnoteRels: RelationshipEntry[];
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
  readonly partRels: Map<string, RelationshipEntry[]>;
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

  const documentRels: RelationshipEntry[] = [
    { id: 'rId1', target: 'numbering.xml', type: NS.numbering },
    { id: 'rId2', target: 'styles.xml', type: NS.styles },
    { id: 'rId3', target: 'settings.xml', type: NS.settingsRelation },
    { id: 'rId4', target: 'webSettings.xml', type: NS.webSettingsRelation },
    { id: 'rId5', target: 'fontTable.xml', type: NS.fontTable },
    { id: 'rId6', target: 'theme/theme1.xml', type: NS.themes },
  ];
  let nextDocRelId = Math.max(7, (idSeeds?.relIdOffset ?? 6) + 1);
  const commentRels: RelationshipEntry[] = [];
  let nextCommentRelId = Math.max(1, (idSeeds?.commentRelIdOffset ?? 0) + 1);
  const footnoteRels: RelationshipEntry[] = [];
  let nextFootnoteRelId = Math.max(1, (idSeeds?.footnoteRelIdOffset ?? 0) + 1);
  const partRels = new Map<string, RelationshipEntry[]>();
  const nextPartRelIds = new Map<string, number>();

  const addRel = (
    relTarget: StoryRelTarget,
    type: string,
    target: string,
    targetMode?: 'External' | 'Internal'
  ): string => {
    if (relTarget === 'comments') {
      const id = `rId${nextCommentRelId}`;

      nextCommentRelId += 1;
      commentRels.push({ id, target, targetMode, type });

      return id;
    }
    if (relTarget === 'footnotes') {
      const id = `rId${nextFootnoteRelId}`;

      nextFootnoteRelId += 1;
      footnoteRels.push({ id, target, targetMode, type });

      return id;
    }
    if (relTarget !== 'document') {
      let list = partRels.get(relTarget);

      if (!list) {
        list = [];
        partRels.set(relTarget, list);
      }
      const nextId =
        nextPartRelIds.get(relTarget) ??
        Math.max(
          1,
          (idSeeds?.partRelIdOffsets?.get(relTarget.toLowerCase()) ?? 0) + 1
        );

      nextPartRelIds.set(relTarget, nextId + 1);
      const id = `rId${nextId}`;

      list.push({ id, target, targetMode, type });

      return id;
    }
    const id = `rId${nextDocRelId}`;

    nextDocRelId += 1;
    documentRels.push({ id, target, targetMode, type });

    return id;
  };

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

  const extraOverrides: ContentTypeOverride[] = [];
  const hasEvenHeaderOrFooter = Boolean(options.pageSettings?.differentOddEven);

  return {
    addRel,
    bodyFont,
    bodyFontSizeHalfPt,
    commentRels,
    customFonts,
    documentRels,
    embedImage,
    ensureGeneratedFooterRelId,
    extraOverrides,
    footnoteIdOffset,
    footnoteRels,
    getFooterRelId: () => footerRelId,
    hasEvenHeaderOrFooter,
    mediaFiles,
    numbering,
    partRels,
    registerFont,
    revisionAttrs,
    revisionIdOffset,
    styles,
    wordStyles,
    ...pageLayout,
    ...bookmarks,
  };
};
