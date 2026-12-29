import type { PageSettings } from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import { writeDocxPackage } from '../../internal/docxPackage';
import { DocxNumberingRegistry } from '../../internal/numbering';
import {
  buildRelationshipsXml,
  createPartRelationships,
  DocxParts,
} from '../../internal/packageParts';
import {
  type Margins,
  MIN_NARROWED_WIDTH,
  type PageLineNumbersConfig,
  type PageSize,
  type PageWatermarkConfig,
  resolvePageLayoutContext,
} from '../../internal/pageLayout';
import {
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
  type ReviewPart,
} from '../../internal/reviewPart';
import { pointToHalfPt } from '../../internal/units';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import { escapeXml, NS, parseXmlTree } from '../../internal/xmlTree';
import type {
  CompiledBlock,
  CompiledDocxDocument,
  CompiledParagraph,
} from './compileAst';
import {
  buildCommentsAndPeopleParts,
  buildCoreXml,
  buildDocumentAndSections,
  buildFontTableXml,
  buildFooterPageNumberXml,
  buildFootnotesPart,
  buildSettingsXml,
  buildThemeXml,
  collectReviewInfoFromBlocks,
} from './ooxmlParts.internal';
import type { ResolvedDocxImage } from './outputSafety';
import type { DocxRevision } from './reviewProjection';
import {
  DEFAULT_BODY_FONT,
  DEFAULT_BODY_FONT_SIZE_HALF_PT,
  DEFAULT_LANG,
  type DocxExportStyles,
  type DocxParagraphStyle,
  type DocxRunStyle,
  parseFontFamily,
  WordStyles,
} from './wordStyles';

export const FOOTER_FILE_NAME = 'footerGenerated';
const REVIEW_ITEM_ID = '{3F8A7C52-1D6B-4E29-9C0B-5A4E7D2B9F61}';
export const TABLE_CELL_MARGIN = 160;
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export type FontEntry = Readonly<{ fontName: string; genericFontName: string }>;
type OoxmlBookmarkEntry = Readonly<{ id: number; name: string }>;
export type StoryRelTarget =
  | 'comments'
  | 'document'
  | 'footnotes'
  | (string & {});
export type ListPlacement = Readonly<{ level: number; numberingId: number }>;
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

export const narrowedWidth = (width: number, less: number) =>
  Math.max(MIN_NARROWED_WIDTH, width - less);
export const mergeRunStyles = (
  a?: DocxRunStyle,
  b?: DocxRunStyle
): DocxRunStyle | undefined => (!a ? b : !b ? a : { ...a, ...b });

const createBookmarkRegistry = (
  compiled: CompiledDocxDocument,
  initialBookmarkId: number
) => {
  let nextBookmarkId = initialBookmarkId;
  const allocateBookmarkId = () => {
    const id = nextBookmarkId;
    nextBookmarkId += 1;
    return id;
  };
  const namedBookmarksByLower = new Map<string, OoxmlBookmarkEntry>();
  const opaqueBookmarks = new Map<string, OoxmlBookmarkEntry>();

  const register = (blocks: readonly CompiledBlock[]) => {
    for (const b of blocks) {
      if (b.kind === 'paragraph') {
        let sameAsNamed = false;
        if (b.namedBookmark && isValidUserBookmarkSlug(b.namedBookmark)) {
          const lower = b.namedBookmark.toLowerCase();
          if (!namedBookmarksByLower.has(lower)) {
            namedBookmarksByLower.set(lower, {
              id: allocateBookmarkId(),
              name: b.namedBookmark,
            });
          }
          sameAsNamed = b.bookmark === b.namedBookmark;
        }
        const keys: string[] = [];
        if (b.bookmark && !sameAsNamed) keys.push(b.bookmark);
        for (const a of b.bookmarkAliases ?? []) {
          if (a && a !== b.namedBookmark) keys.push(a);
        }
        if (keys.length > 0) {
          let entry =
            b.bookmark && !sameAsNamed
              ? opaqueBookmarks.get(b.bookmark)
              : undefined;
          if (!entry) {
            const id = allocateBookmarkId();
            entry = { id, name: `bookmark_${id}` };
          }
          for (const k of keys) {
            if (!opaqueBookmarks.has(k)) opaqueBookmarks.set(k, entry);
          }
        }
      } else if (b.kind === 'blockquote' || b.kind === 'toc') {
        register(b.children);
      } else if (b.kind === 'table') {
        for (const r of b.rows) for (const c of r.cells) register(c.children);
      }
    }
  };
  register(compiled.blocks);
  for (const fn of compiled.footnotes) register(fn.blocks);
  for (const sb of compiled.storyBlocks?.values() ?? []) register(sb);

  const decode = (t: string) => {
    try {
      return decodeURIComponent(t);
    } catch {
      try {
        return decodeURI(t);
      } catch {
        return t;
      }
    }
  };
  const resolveBookmarkTarget = (t: string) => {
    const direct =
      namedBookmarksByLower.get(t.toLowerCase()) ?? opaqueBookmarks.get(t);
    if (direct) return direct;
    const dec = decode(t);
    return dec === t
      ? undefined
      : (namedBookmarksByLower.get(dec.toLowerCase()) ??
          opaqueBookmarks.get(dec));
  };
  const reviewBmIds = new Map<string, number>();

  return {
    allocateBookmarkId,
    emittedBookmarkIds: new Set<number>(),
    getNextBookmarkId: () => nextBookmarkId,
    getReviewBookmarkId: (name: string) => {
      let id = reviewBmIds.get(name);
      if (id === undefined) reviewBmIds.set(name, (id = allocateBookmarkId()));
      return id;
    },
    namedBookmarksByLower,
    opaqueBookmarks,
    resolveBookmarkTarget,
    resolveWordFieldInstruction: (instr: string) => {
      const m = /^(\s*(?:PAGE)?REF\s+)(?:"([^"]+)"|([^\s\\]+))([\s\S]*)$/i.exec(
        instr
      );
      const target = m ? (m[2] ?? m[3]) : undefined;
      const res = target ? resolveBookmarkTarget(target) : undefined;
      return m && res ? `${m[1]}${res.name}${m[4]}` : instr;
    },
  };
};

const createOoxmlBuildContext = (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
) => {
  const { idSeeds, signal, styles } = options;
  const revState = { maxRevisionId: 0 };
  const dummy = new Set<string>();
  collectReviewInfoFromBlocks(compiled.blocks, dummy, revState);
  for (const fn of compiled.footnotes) {
    collectReviewInfoFromBlocks(fn.blocks, dummy, revState);
  }
  for (const sb of compiled.storyBlocks?.values() ?? []) {
    collectReviewInfoFromBlocks(sb, dummy, revState);
  }
  const maxCompiledRev = revState.maxRevisionId;
  const revisionIdOffset = Math.max(
    idSeeds?.revisionId ?? 0,
    idSeeds?.bookmarkId ?? 0
  );
  const maxRevUsed =
    maxCompiledRev > 0 ? revisionIdOffset + maxCompiledRev : revisionIdOffset;

  throwIfDocxAborted(signal);
  const pageLayout = resolvePageLayoutContext(options);
  const customFonts: FontEntry[] = [];
  const registerFont = (family: string) => {
    const parsed = parseFontFamily(family);
    customFonts.push(parsed);
    return parsed.fontName;
  };
  const bodyFont = registerFont(
    styles?.body?.run?.fontFamily ?? options.fontFamily ?? DEFAULT_BODY_FONT
  );
  const rawSz = styles?.body?.run?.fontSizePt;
  const bodyFontSizeHalfPt =
    typeof rawSz === 'number' && Number.isFinite(rawSz) && rawSz > 0
      ? pointToHalfPt(rawSz)
      : DEFAULT_BODY_FONT_SIZE_HALF_PT;

  const relationships = createPartRelationships(idSeeds);
  let footerRelId: string | undefined;
  const mediaFiles = new Map<string, Uint8Array>();
  let nextMediaId = idSeeds?.docPrId ?? 0;
  let nextMediaFileSeq = 0;

  return {
    ...relationships,
    ...pageLayout,
    ...createBookmarkRegistry(
      compiled,
      Math.max(
        idSeeds?.bookmarkId !== undefined ? idSeeds.bookmarkId + 1 : 0,
        idSeeds?.revisionId !== undefined ? idSeeds.revisionId + 1 : 0,
        maxCompiledRev > 0 ? maxRevUsed + 1 : 0
      )
    ),
    bodyFont,
    bodyFontSizeHalfPt,
    customFonts,
    embedImage: (image: ResolvedDocxImage, relTarget: StoryRelTarget) => {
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
      return {
        fileName,
        id: nextMediaId,
        relId: relationships.addRel(
          relTarget,
          NS.images,
          `media/${fileName}`,
          'Internal'
        ),
      };
    },
    ensureGeneratedFooterRelId: () =>
      options.pageNumber
        ? (footerRelId ??= relationships.addRel(
            'document',
            NS.footers,
            `${FOOTER_FILE_NAME}.xml`,
            'Internal'
          ))
        : undefined,
    footnoteIdOffset: idSeeds?.footnoteId ?? 0,
    getFooterRelId: () => footerRelId,
    hasEvenHeaderOrFooter: Boolean(options.pageSettings?.differentOddEven),
    mediaFiles,
    numbering: new DocxNumberingRegistry(
      Math.max(0, idSeeds?.abstractNumId ?? 0, idSeeds?.numId ?? 0)
    ),
    registerFont,
    revisionAttrs: ({ at, author, id }: DocxRevision) => ({
      'w:author': author,
      ...(at > 0 ? { 'w:date': new Date(at).toISOString() } : {}),
      'w:id': id + revisionIdOffset,
    }),
    revisionIdOffset,
    styles,
    wordStyles: new WordStyles(styles, registerFont),
  };
};

export type OoxmlBuildContext = ReturnType<typeof createOoxmlBuildContext>;
export type BuiltOoxmlPackage = Readonly<{
  bodyChildMainBlockIndices: ReadonlyArray<number | null>;
  entries: Map<string, Uint8Array>;
  nextBookmarkId: number;
}>;

export const buildFinalReviewPartEntries = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDocumentPart: string,
  reviewBindings: CompiledDocxDocument['reviewBindings'],
  reviewRecords: CompiledDocxDocument['reviewRecords']
) => {
  if (reviewBindings.length === 0 && reviewRecords === undefined) return null;
  const docBytes = entries.get(mainDocumentPart);
  if (!docBytes) return null;
  const dec = new TextDecoder();
  const parseOpt = (p: string) => {
    const b = entries.get(p);
    return b ? parseXmlTree(dec.decode(b)) : undefined;
  };
  const xmlDoc = parseXmlTree(dec.decode(docBytes));
  const fps = reviewBindingFingerprints(
    reviewBindingBookmarks(xmlDoc, new Set(reviewBindings.map((b) => b.name))),
    reviewPackageKeys(
      xmlDoc,
      {
        numbering: parseOpt('word/numbering.xml'),
        relationships: parseOpt('word/_rels/document.xml.rels'),
        styles: parseOpt('word/styles.xml'),
      },
      (p) => entries.get(p)
    )
  );
  const bindings = reviewBindings.flatMap(({ name, nodes }) => {
    const fp = fps.get(name);
    return fp === undefined ? [] : [{ fingerprint: fp, name, nodes }];
  });
  if (bindings.length === 0 && reviewRecords === undefined) return null;

  const reviewPart: ReviewPart = {
    bindings,
    ...(reviewRecords === undefined ? {} : { records: reviewRecords }),
    version: 1,
  };
  return Object.freeze({
    itemPropsXml: `${XML_DECL}<ds:datastoreItem ds:itemID="${REVIEW_ITEM_ID}" xmlns:ds="${NS.customXml}"><ds:schemaRefs><ds:schemaRef ds:uri="${REVIEW_PART_NAMESPACE}"/></ds:schemaRefs></ds:datastoreItem>`,
    itemRelsXml: buildRelationshipsXml([
      { id: 'rId1', target: 'itemProps1.xml', type: `${NS.r}/customXmlProps` },
    ]),
    itemXml: `${XML_DECL}<review xmlns="${REVIEW_PART_NAMESPACE}">${escapeXml(JSON.stringify(reviewPart))}</review>`,
  });
};

export const buildOoxmlPackage = (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): BuiltOoxmlPackage => {
  const ctx = createOoxmlBuildContext(compiled, options);
  const { bodyChildMainBlockIndices, documentXml, headerFooterParts } =
    buildDocumentAndSections(ctx, compiled, options);
  const {
    commentsExtendedXml,
    commentsExtensibleXml,
    commentsIdsXml,
    commentsXml,
    peopleXml,
  } = buildCommentsAndPeopleParts(ctx, compiled);
  const footnotesXml = buildFootnotesPart(ctx, compiled);
  const stylesXml = ctx.wordStyles.buildStylesXml({
    bodyFont: ctx.bodyFont,
    bodyFontSizeHalfPt: ctx.bodyFontSizeHalfPt,
    bodyLineHeight: options.styles?.body?.lineHeight,
    bodyMarginBottomPt: options.styles?.body?.marginBottomPt,
    bodyMarginTopPt: options.styles?.body?.marginTopPt,
    includeCommentStyles: compiled.comments.length > 0,
    includeFootnoteStyles: compiled.footnotes.length > 0,
    lang: DEFAULT_LANG,
  });
  const numberingXml = ctx.numbering.toXml();
  const footerXml = ctx.getFooterRelId()
    ? buildFooterPageNumberXml()
    : undefined;
  if (footerXml) ctx.registerWordType('footer', `${FOOTER_FILE_NAME}.xml`);

  let rev: ReturnType<typeof buildFinalReviewPartEntries> = null;
  if (
    !options.skipReviewPart &&
    (compiled.reviewBindings.length > 0 || compiled.reviewRecords !== undefined)
  ) {
    const preview = new DocxParts(ctx.mediaFiles);
    preview.addXml('word/document.xml', documentXml);
    preview.addXml('word/styles.xml', stylesXml);
    preview.addXml('word/numbering.xml', numberingXml);
    preview.addRelationships('word/document.xml', ctx.documentRels);
    rev = buildFinalReviewPartEntries(
      preview,
      'word/document.xml',
      compiled.reviewBindings,
      compiled.reviewRecords
    );
    if (rev) {
      ctx.documentRels.push({
        id: 'rIdReview',
        target: '../customXml/item1.xml',
        type: `${NS.r}/customXml`,
      });
      ctx.extraOverrides.push({
        contentType:
          'application/vnd.openxmlformats-officedocument.customXmlProperties+xml',
        partName: '/customXml/itemProps1.xml',
      });
    }
  }

  const entries = new DocxParts();
  entries.addPackageRoot(ctx.extraOverrides);
  entries.addXml(
    'docProps/core.xml',
    buildCoreXml(options.title ?? '', new Date())
  );
  entries.addStory('word/document.xml', documentXml, ctx.documentRels);
  entries.addXml('word/styles.xml', stylesXml);
  entries.addXml('word/numbering.xml', numberingXml);
  entries.addXml(
    'word/settings.xml',
    buildSettingsXml(ctx.hasEvenHeaderOrFooter)
  );
  entries.addXml(
    'word/webSettings.xml',
    `${XML_DECL}<w:webSettings xmlns:r="${NS.r}" xmlns:w="${NS.w}"/>`
  );
  entries.addXml('word/fontTable.xml', buildFontTableXml(ctx.customFonts));
  entries.addXml('word/theme/theme1.xml', buildThemeXml(ctx.bodyFont));
  entries.addXml(`word/${FOOTER_FILE_NAME}.xml`, footerXml);
  for (const [path, xml] of headerFooterParts) entries.addXml(path, xml);
  for (const [name, rels] of ctx.partRels) {
    entries.addRelationships(`word/${name}`, rels);
  }
  entries.addStory('word/footnotes.xml', footnotesXml, ctx.footnoteRels);
  entries.addStory('word/comments.xml', commentsXml, ctx.commentRels);
  entries.addXml('word/commentsExtended.xml', commentsExtendedXml);
  entries.addXml('word/commentsIds.xml', commentsIdsXml);
  entries.addXml('word/commentsExtensible.xml', commentsExtensibleXml);
  entries.addXml('word/people.xml', peopleXml);
  entries.addXml('customXml/item1.xml', rev?.itemXml);
  entries.addXml('customXml/itemProps1.xml', rev?.itemPropsXml);
  entries.addXml('customXml/_rels/item1.xml.rels', rev?.itemRelsXml);
  for (const [path, bytes] of ctx.mediaFiles) entries.set(path, bytes);

  throwIfDocxAborted(options.signal);
  return Object.freeze({
    bodyChildMainBlockIndices: Object.freeze(bodyChildMainBlockIndices),
    entries,
    nextBookmarkId: ctx.getNextBookmarkId(),
  });
};

export const buildOoxmlEntries = (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): Map<string, Uint8Array> => buildOoxmlPackage(compiled, options).entries;

export const buildOoxmlDocx = async (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): Promise<Blob> =>
  writeDocxPackage(buildOoxmlEntries(compiled, options), {
    signal: options.signal,
  });
