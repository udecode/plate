import { throwIfDocxAborted } from '../../internal/abort';
import { writeDocxPackage } from '../../internal/docxPackage';
import { DocxParts, buildRelationshipsXml } from '../../internal/packageParts';
import {
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
  type ReviewPart,
} from '../../internal/reviewPart';
import {
  wordVal,
  el,
  xmlDocument,
  type XmlChild,
  type XmlRaw,
  parseXmlTree,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import {
  buildCommentsAndPeopleParts,
  buildFootnotesPart,
} from './ooxmlCommentsFootnotes.internal';
import {
  createOoxmlBuildContext,
  type BuildOoxmlOptions,
} from './ooxmlContext.internal';
import {
  NS,
  type FontEntry,
  FOOTER_FILE_NAME,
  REVIEW_ITEM_ID,
} from './ooxmlPageContext.internal';
import { buildDocumentAndSections } from './ooxmlSections.internal';
import { DEFAULT_LANG } from './wordStyles';

const BUILTIN_FONTS: ReadonlyArray<
  readonly [name: string, panose: string, charset: string, family: string]
> = [
  ['Arial', '020B0604020202020204', '00', 'auto'],
  ['Calibri', '020F0502020204030204', '00', 'swiss'],
  ['Calibri Light', '020F0302020204030204', '00', 'swiss'],
  ['Courier New', '02070309020205020404', '00', 'auto'],
  ['Symbol', '05050102010706020507', '02', 'decorative'],
  ['Times New Roman', '02020603050405020304', '00', 'roman'],
];

const GENERIC_FONT_MAP: Readonly<
  Record<string, readonly [alt: string, family: string, pitch: string]>
> = {
  monospace: ['Courier New', 'modern', 'fixed'],
  'sans-serif': ['Arial', 'swiss', 'variable'],
  serif: ['Times New Roman', 'roman', 'variable'],
};

const buildFontTableXml = (customFonts: readonly FontEntry[]): string => {
  const seen = new Set(BUILTIN_FONTS.map(([name]) => name));
  const builtin = BUILTIN_FONTS.map(([name, panose, charset, family]) =>
    el('w:font', { 'w:name': name }, [
      wordVal('panose1', panose),
      wordVal('charset', charset),
      wordVal('family', family),
      wordVal('pitch', 'variable'),
    ])
  );
  const extra: XmlRaw[] = [];

  for (const { fontName, genericFontName } of customFonts) {
    if (seen.has(fontName)) continue;
    seen.add(fontName);
    const meta = Object.hasOwn(GENERIC_FONT_MAP, genericFontName)
      ? GENERIC_FONT_MAP[genericFontName]
      : undefined;
    const children: XmlChild[] = meta
      ? [
          wordVal('altName', meta[0]),
          wordVal('family', meta[1]),
          wordVal('pitch', meta[2]),
        ]
      : [];

    extra.push(el('w:font', { 'w:name': fontName }, children));
  }

  return xmlDocument(
    el('w:fonts', { 'xmlns:r': NS.r, 'xmlns:w': NS.w }, [...builtin, ...extra])
  );
};

const THEME_SRGB_COLORS: ReadonlyArray<readonly [tag: string, hex: string]> = [
  ['a:dk2', '44546A'],
  ['a:lt2', 'E7E6E6'],
  ['a:accent1', '4472C4'],
  ['a:accent2', 'ED7D31'],
  ['a:accent3', 'A5A5A5'],
  ['a:accent4', 'FFC000'],
  ['a:accent5', '5B9BD5'],
  ['a:accent6', '70AD47'],
  ['a:hlink', '0563C1'],
  ['a:folHlink', '954F72'],
];

const phSolidFill = () =>
  el('a:solidFill', undefined, [el('a:schemeClr', { val: 'phClr' })]);

const themeFontSet = (tag: string, font: string) =>
  el(tag, undefined, [
    el('a:latin', { typeface: font }),
    el('a:ea', { typeface: font }),
    el('a:cs', { typeface: '' }),
  ]);

const buildThemeXml = (font: string): string =>
  xmlDocument(
    el('a:theme', { name: 'Office Theme', 'xmlns:a': NS.a }, [
      el('a:themeElements', undefined, [
        el('a:clrScheme', { name: 'Office' }, [
          el('a:dk1', undefined, [
            el('a:sysClr', { lastClr: '000000', val: 'windowText' }),
          ]),
          el('a:lt1', undefined, [
            el('a:sysClr', { lastClr: 'FFFFFF', val: 'window' }),
          ]),
          ...THEME_SRGB_COLORS.map(([tag, val]) =>
            el(tag, undefined, [el('a:srgbClr', { val })])
          ),
        ]),
        el('a:fontScheme', { name: 'Office' }, [
          themeFontSet('a:majorFont', font),
          themeFontSet('a:minorFont', font),
        ]),
        el('a:fmtScheme', { name: 'Office' }, [
          el('a:fillStyleLst', undefined, [
            phSolidFill(),
            phSolidFill(),
            phSolidFill(),
          ]),
          el(
            'a:lnStyleLst',
            undefined,
            ['6350', '12700', '19050'].map((w) =>
              el('a:ln', { algn: 'ctr', cap: 'flat', cmpd: 'sng', w }, [
                phSolidFill(),
              ])
            )
          ),
          el('a:effectStyleLst', undefined, [
            el('a:effectStyle', undefined, [el('a:effectLst')]),
            el('a:effectStyle', undefined, [el('a:effectLst')]),
            el('a:effectStyle', undefined, [el('a:effectLst')]),
          ]),
          el('a:bgFillStyleLst', undefined, [
            phSolidFill(),
            phSolidFill(),
            phSolidFill(),
          ]),
        ]),
      ]),
    ])
  );

const buildSettingsXml = (evenAndOddHeaders = false): string =>
  xmlDocument(
    el(
      'w:settings',
      {
        'xmlns:o': NS.o,
        'xmlns:r': NS.r,
        'xmlns:sl': NS.sl,
        'xmlns:v': NS.v,
        'xmlns:w': NS.w,
        'xmlns:w10': NS.w10,
      },
      [
        el('w:zoom', { 'w:percent': '100' }),
        evenAndOddHeaders ? el('w:evenAndOddHeaders') : null,
        wordVal('defaultTabStop', '720'),
        el('w:compat', undefined, [
          el('w:doNotExpandShiftReturn'),
          el('w:compatSetting', {
            'w:name': 'compatibilityMode',
            'w:uri': 'http://schemas.microsoft.com/office/word',
            'w:val': '15',
          }),
        ]),
        wordVal('decimalSymbol', '.'),
        el('w:listSeparator', { 'w:val': ',' }),
      ]
    )
  );

const buildWebSettingsXml = (): string =>
  xmlDocument(el('w:webSettings', { 'xmlns:r': NS.r, 'xmlns:w': NS.w }));

const buildCoreXml = (title: string, now: Date): string => {
  const iso = now.toISOString();

  return xmlDocument(
    el(
      'cp:coreProperties',
      {
        'xmlns:cp': NS.coreProperties,
        'xmlns:dc': NS.dc,
        'xmlns:dcmitype': NS.dcmitype,
        'xmlns:dcterms': NS.dcterms,
        'xmlns:xsi': NS.xsi,
      },
      [
        el('dc:title', undefined, title),
        el('dc:subject', undefined, ''),
        el('dc:creator', undefined, ''),
        el('cp:keywords', undefined, ''),
        el('dc:description', undefined, ''),
        el('cp:lastModifiedBy', undefined, ''),
        el('cp:revision', undefined, '1'),
        el('dcterms:created', { 'xsi:type': 'dcterms:W3CDTF' }, iso),
        el('dcterms:modified', { 'xsi:type': 'dcterms:W3CDTF' }, iso),
      ]
    )
  );
};

const buildFooterPageNumberXml = (): string =>
  xmlDocument(
    el(
      'w:ftr',
      {
        'xmlns:o': NS.o,
        'xmlns:r': NS.r,
        'xmlns:v': NS.v,
        'xmlns:ve': NS.ve,
        'xmlns:w': NS.w,
        'xmlns:w10': NS.w10,
        'xmlns:wp': NS.wp,
      },
      [
        el('w:p', undefined, [
          el('w:fldSimple', { 'w:instr': 'PAGE' }, [el('w:r')]),
        ]),
      ]
    )
  );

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

  if (footerXml) ctx.registerWordType('footer', `${FOOTER_FILE_NAME}.xml`);

  let reviewItemXml: string | undefined;
  let reviewItemPropsXml: string | undefined;
  let reviewItemRelsXml: string | undefined;

  if (
    !options.skipReviewPart &&
    (compiled.reviewBindings.length > 0 || compiled.reviewRecords !== undefined)
  ) {
    const previewEntries = new DocxParts(ctx.mediaFiles);
    previewEntries.addXml('word/document.xml', documentXml);
    previewEntries.addXml('word/styles.xml', stylesXml);
    previewEntries.addXml('word/numbering.xml', numberingXml);
    previewEntries.addRelationships('word/document.xml', ctx.documentRels);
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

  const entries = new DocxParts();
  entries.addPackageRoot(ctx.extraOverrides);
  entries.addXml('docProps/core.xml', coreXml);
  entries.addStory('word/document.xml', documentXml, ctx.documentRels);
  entries.addXml('word/styles.xml', stylesXml);
  entries.addXml('word/numbering.xml', numberingXml);
  entries.addXml('word/settings.xml', settingsXml);
  entries.addXml('word/webSettings.xml', webSettingsXml);
  entries.addXml('word/fontTable.xml', fontTableXml);
  entries.addXml('word/theme/theme1.xml', themeXml);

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
  entries.addXml('customXml/item1.xml', reviewItemXml);
  entries.addXml('customXml/itemProps1.xml', reviewItemPropsXml);
  entries.addXml('customXml/_rels/item1.xml.rels', reviewItemRelsXml);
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

export const buildOoxmlEntries = (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): Map<string, Uint8Array> => buildOoxmlPackage(compiled, options).entries;

export const buildOoxmlDocx = async (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): Promise<Blob> => {
  const entries = buildOoxmlEntries(compiled, options);

  return writeDocxPackage(entries, { signal: options.signal });
};
