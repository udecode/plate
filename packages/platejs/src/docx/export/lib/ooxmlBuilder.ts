import { throwIfDocxAborted } from '../../internal/abort';
import { writeDocxPackage } from '../../internal/docxPackage';
import {
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
  type ReviewPart,
} from '../../internal/reviewPart';
import { parseXmlTree } from '../../internal/xmlTree';
import { el, xmlDocument } from '../../internal/xmlWriter';
import type { CompiledDocxDocument } from './compileAst';
import {
  buildCommentsAndPeopleParts,
  buildFootnotesPart,
} from './ooxmlCommentsFootnotes.internal';
import {
  createOoxmlBuildContext,
  type BuildOoxmlOptions,
} from './ooxmlContext.internal';
import { buildDocumentAndSections } from './ooxmlSections.internal';
import {
  buildCoreXml,
  buildFontTableXml,
  buildFooterPageNumberXml,
  buildRelationshipsXml,
  buildSettingsXml,
  buildThemeXml,
  buildWebSettingsXml,
  FOOTER_FILE_NAME,
  NS,
  REVIEW_ITEM_ID,
  xmlTextEncoder,
} from './ooxmlStaticParts';
import { DEFAULT_LANG } from './wordStyles';

export type {
  BuildOoxmlIdSeeds,
  BuildOoxmlOptions,
} from './ooxmlContext.internal';
export { toWordLevelRules, toWordLvlText } from './ooxmlNumbering';
export {
  FOOTER_FILE_NAME,
  type Margins,
  type PageSize,
} from './ooxmlStaticParts';

export type BuiltOoxmlPackage = Readonly<{
  bodyChildMainBlockIndices: ReadonlyArray<number | null>;
  entries: Map<string, Uint8Array>;
  nextBookmarkId: number;
}>;

export const buildOoxmlPackage = (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): BuiltOoxmlPackage => {
  const { signal, styles } = options;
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
    bodyLineHeight: styles?.body?.lineHeight,
    bodyMarginBottomPt: styles?.body?.marginBottomPt,
    bodyMarginTopPt: styles?.body?.marginTopPt,
    includeCommentStyles: compiled.comments.length > 0,
    includeFootnoteStyles: compiled.footnotes.length > 0,
    lang: DEFAULT_LANG,
  });
  const numberingXml = ctx.numbering.toXml();
  const settingsXml = buildSettingsXml(ctx.hasEvenHeaderOrFooter);
  const webSettingsXml = buildWebSettingsXml();
  const fontTableXml = buildFontTableXml(ctx.customFonts);
  const themeXml = buildThemeXml(ctx.bodyFont);
  const now = new Date();
  const coreXml = buildCoreXml(options.title ?? '', now);
  const footerXml = ctx.getFooterRelId()
    ? buildFooterPageNumberXml()
    : undefined;

  if (footerXml) {
    ctx.extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
      partName: `/word/${FOOTER_FILE_NAME}.xml`,
    });
  }

  let reviewItemXml: string | undefined;
  let reviewItemPropsXml: string | undefined;
  let reviewItemRelsXml: string | undefined;

  if (
    !options.skipReviewPart &&
    (compiled.reviewBindings.length > 0 || compiled.reviewRecords !== undefined)
  ) {
    const previewEntries = new Map<string, Uint8Array>(ctx.mediaFiles);

    previewEntries.set('word/document.xml', xmlTextEncoder.encode(documentXml));
    previewEntries.set('word/styles.xml', xmlTextEncoder.encode(stylesXml));
    previewEntries.set(
      'word/numbering.xml',
      xmlTextEncoder.encode(numberingXml)
    );
    previewEntries.set(
      'word/_rels/document.xml.rels',
      xmlTextEncoder.encode(buildRelationshipsXml(ctx.documentRels))
    );
    const reviewEntries = buildFinalReviewPartEntries(
      previewEntries,
      'word/document.xml',
      compiled.reviewBindings,
      compiled.reviewRecords
    );

    if (reviewEntries) {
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
      reviewItemXml = reviewEntries.itemXml;
      reviewItemPropsXml = reviewEntries.itemPropsXml;
      reviewItemRelsXml = reviewEntries.itemRelsXml;
    }
  }

  const documentRelsXml = buildRelationshipsXml(ctx.documentRels);
  const rootRelsXml = buildRelationshipsXml([
    {
      id: 'rId1',
      target: 'word/document.xml',
      type: NS.officeDocumentRelation,
    },
    {
      id: 'rId2',
      target: 'docProps/core.xml',
      type: NS.corePropertiesRelation,
    },
  ]);

  const contentTypesXml = xmlDocument(
    el('Types', { xmlns: NS.contentTypes }, [
      el('Default', {
        ContentType: 'application/vnd.openxmlformats-package.relationships+xml',
        Extension: 'rels',
      }),
      el('Default', { ContentType: 'image/bmp', Extension: 'bmp' }),
      el('Default', { ContentType: 'image/gif', Extension: 'gif' }),
      el('Default', { ContentType: 'image/jpeg', Extension: 'jpeg' }),
      el('Default', { ContentType: 'image/png', Extension: 'png' }),
      el('Default', { ContentType: 'application/xml', Extension: 'xml' }),
      el('Override', {
        ContentType: 'application/vnd.openxmlformats-package.relationships+xml',
        PartName: '/_rels/.rels',
      }),
      el('Override', {
        ContentType: 'application/vnd.openxmlformats-package.relationships+xml',
        PartName: '/word/_rels/document.xml.rels',
      }),
      el('Override', {
        ContentType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
        PartName: '/word/document.xml',
      }),
      el('Override', {
        ContentType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
        PartName: '/word/styles.xml',
      }),
      el('Override', {
        ContentType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
        PartName: '/word/numbering.xml',
      }),
      el('Override', {
        ContentType: 'application/vnd.openxmlformats-officedocument.theme+xml',
        PartName: '/word/theme/theme1.xml',
      }),
      el('Override', {
        ContentType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml',
        PartName: '/word/fontTable.xml',
      }),
      el('Override', {
        ContentType:
          'application/vnd.openxmlformats-package.core-properties+xml',
        PartName: '/docProps/core.xml',
      }),
      el('Override', {
        ContentType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml',
        PartName: '/word/settings.xml',
      }),
      el('Override', {
        ContentType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.webSettings+xml',
        PartName: '/word/webSettings.xml',
      }),
      ...ctx.extraOverrides.map(({ contentType, partName }) =>
        el('Override', { PartName: partName, ContentType: contentType })
      ),
    ])
  );

  const entries = new Map<string, Uint8Array>();
  const addXml = (path: string, xml: string) => {
    entries.set(path, xmlTextEncoder.encode(xml));
  };

  addXml('[Content_Types].xml', contentTypesXml);
  addXml('_rels/.rels', rootRelsXml);
  addXml('docProps/core.xml', coreXml);
  addXml('word/document.xml', documentXml);
  addXml('word/_rels/document.xml.rels', documentRelsXml);
  addXml('word/styles.xml', stylesXml);
  addXml('word/numbering.xml', numberingXml);
  addXml('word/settings.xml', settingsXml);
  addXml('word/webSettings.xml', webSettingsXml);
  addXml('word/fontTable.xml', fontTableXml);
  addXml('word/theme/theme1.xml', themeXml);

  if (footerXml) {
    addXml(`word/${FOOTER_FILE_NAME}.xml`, footerXml);
  }
  for (const [partPath, xml] of headerFooterParts) {
    addXml(partPath, xml);
  }
  for (const [partFileName, rels] of ctx.partRels) {
    if (rels.length > 0) {
      addXml(`word/_rels/${partFileName}.rels`, buildRelationshipsXml(rels));
    }
  }
  if (footnotesXml) {
    addXml('word/footnotes.xml', footnotesXml);
    if (ctx.footnoteRels.length > 0) {
      addXml(
        'word/_rels/footnotes.xml.rels',
        buildRelationshipsXml(ctx.footnoteRels)
      );
    }
  }
  if (commentsXml) {
    addXml('word/comments.xml', commentsXml);
    if (ctx.commentRels.length > 0) {
      addXml(
        'word/_rels/comments.xml.rels',
        buildRelationshipsXml(ctx.commentRels)
      );
    }
  }
  if (commentsExtendedXml) {
    addXml('word/commentsExtended.xml', commentsExtendedXml);
  }
  if (commentsIdsXml) {
    addXml('word/commentsIds.xml', commentsIdsXml);
  }
  if (commentsExtensibleXml) {
    addXml('word/commentsExtensible.xml', commentsExtensibleXml);
  }
  if (peopleXml) {
    addXml('word/people.xml', peopleXml);
  }
  if (reviewItemXml && reviewItemPropsXml && reviewItemRelsXml) {
    addXml('customXml/item1.xml', reviewItemXml);
    addXml('customXml/itemProps1.xml', reviewItemPropsXml);
    addXml('customXml/_rels/item1.xml.rels', reviewItemRelsXml);
  }
  for (const [path, bytes] of ctx.mediaFiles) {
    entries.set(path, bytes);
  }

  throwIfDocxAborted(signal);

  return Object.freeze({
    bodyChildMainBlockIndices: Object.freeze(bodyChildMainBlockIndices),
    entries,
    nextBookmarkId: ctx.getNextBookmarkId(),
  });
};

/**
 * Compute and write `customXml/item1.xml` review fingerprints over the final
 * merged OOXML package entries.
 */
export const buildFinalReviewPartEntries = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDocumentPart: string,
  reviewBindings: CompiledDocxDocument['reviewBindings'],
  reviewRecords: CompiledDocxDocument['reviewRecords']
): Readonly<{
  itemPropsXml: string;
  itemRelsXml: string;
  itemXml: string;
}> | null => {
  if (reviewBindings.length === 0 && reviewRecords === undefined) return null;

  const decoder = new TextDecoder();
  const docBytes = entries.get(mainDocumentPart);

  if (!docBytes) return null;

  const xmlDoc = parseXmlTree(decoder.decode(docBytes));
  const stylesBytes = entries.get('word/styles.xml');
  const numberingBytes = entries.get('word/numbering.xml');
  const relsBytes = entries.get('word/_rels/document.xml.rels');
  const xmlStyles = stylesBytes
    ? parseXmlTree(decoder.decode(stylesBytes))
    : undefined;
  const xmlNumbering = numberingBytes
    ? parseXmlTree(decoder.decode(numberingBytes))
    : undefined;
  const xmlRels = relsBytes
    ? parseXmlTree(decoder.decode(relsBytes))
    : undefined;
  const fingerprints = reviewBindingFingerprints(
    reviewBindingBookmarks(
      xmlDoc,
      new Set(reviewBindings.map(({ name }) => name))
    ),
    reviewPackageKeys(
      xmlDoc,
      {
        ...(xmlNumbering ? { numbering: xmlNumbering } : {}),
        ...(xmlRels ? { relationships: xmlRels } : {}),
        ...(xmlStyles ? { styles: xmlStyles } : {}),
      },
      (path) => entries.get(path)
    )
  );
  const filteredBindings = reviewBindings.flatMap(({ name, nodes }) => {
    const fingerprint = fingerprints.get(name);

    return fingerprint === undefined ? [] : [{ fingerprint, name, nodes }];
  });

  if (filteredBindings.length === 0 && reviewRecords === undefined) {
    return null;
  }

  const reviewPart: ReviewPart = {
    bindings: filteredBindings,
    ...(reviewRecords === undefined ? {} : { records: reviewRecords }),
    version: 1,
  };

  return Object.freeze({
    itemPropsXml: xmlDocument(
      el(
        'ds:datastoreItem',
        { 'ds:itemID': REVIEW_ITEM_ID, 'xmlns:ds': NS.customXml },
        [
          el('ds:schemaRefs', undefined, [
            el('ds:schemaRef', { 'ds:uri': REVIEW_PART_NAMESPACE }),
          ]),
        ]
      )
    ),
    itemRelsXml: buildRelationshipsXml([
      {
        id: 'rId1',
        target: 'itemProps1.xml',
        type: `${NS.r}/customXmlProps`,
      },
    ]),
    itemXml: xmlDocument(
      el('review', { xmlns: REVIEW_PART_NAMESPACE }, JSON.stringify(reviewPart))
    ),
  });
};

/**
 * Emit a complete map of OOXML package entries directly from a
 * `CompiledDocxDocument` using `xmlWriter.ts`.
 */
export const buildOoxmlEntries = (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): Map<string, Uint8Array> => buildOoxmlPackage(compiled, options).entries;

/**
 * Emit a complete OOXML `.docx` Blob directly from a `CompiledDocxDocument`
 * using `xmlWriter.ts` and a single `DEFLATE`-compressed `@zip.js/zip.js` write.
 */
export const buildOoxmlDocx = async (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): Promise<Blob> => {
  const entries = buildOoxmlEntries(compiled, options);

  return writeDocxPackage(entries, { signal: options.signal });
};
