import { parseCssColorToHex } from '../../internal/colors';
import type {
  PageLineNumbersConfig,
  PageWatermarkConfig,
} from '../../internal/pageLayout';
import {
  el,
  escapeXml,
  raw,
  xmlDocument,
  type XmlChild,
  type XmlRaw,
} from '../../internal/xmlWriter';
import type { CompiledBlock, CompiledInline } from './compileAst';
import type { DocxRevision, ReviewRun } from './reviewProjection';
import { pointToTwip } from './wordStyles';

export const FOOTER_FILE_NAME = 'footerGenerated';

export const NS = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  cdr: 'http://schemas.openxmlformats.org/drawingml/2006/chartDrawing',
  contentTypes: 'http://schemas.openxmlformats.org/package/2006/content-types',
  coreProperties:
    'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  corePropertiesRelation:
    'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
  customXml: 'http://schemas.openxmlformats.org/officeDocument/2006/customXml',
  dc: 'http://purl.org/dc/elements/1.1/',
  dcmitype: 'http://purl.org/dc/dcmitype/',
  dcterms: 'http://purl.org/dc/terms/',
  fontTable:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable',
  footers:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
  footnotes:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes',
  headers:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
  hyperlinks:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
  images:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
  m: 'http://schemas.openxmlformats.org/officeDocument/2006/math',
  numbering:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering',
  o: 'urn:schemas-microsoft-com:office:office',
  officeDocumentRelation:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  relationship: 'http://schemas.openxmlformats.org/package/2006/relationships',
  settingsRelation:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings',
  sl: 'http://schemas.openxmlformats.org/schemaLibrary/2006/main',
  styles:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
  themes:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  v: 'urn:schemas-microsoft-com:vml',
  ve: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  vt: 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  w10: 'urn:schemas-microsoft-com:office:word',
  w14: 'http://schemas.microsoft.com/office/word/2010/wordml',
  w15: 'http://schemas.microsoft.com/office/word/2012/wordml',
  w16cex: 'http://schemas.microsoft.com/office/word/2018/wordml/cex',
  w16cid: 'http://schemas.microsoft.com/office/word/2016/wordml/cid',
  webSettingsRelation:
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/webSettings',
  wne: 'http://schemas.microsoft.com/office/word/2006/wordml',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
} as const;

export const REVIEW_ITEM_ID = '{3F8A7C52-1D6B-4E29-9C0B-5A4E7D2B9F61}';

export const LANDSCAPE_WIDTH = 15_840;
export const LANDSCAPE_HEIGHT = 12_240;
export const TABLE_CELL_MARGIN = 160;
export const MIN_NARROWED_WIDTH = 360;

/** Page margin dimensions in twips (twentieths of a point) or CSS unit strings. */
export type Margins = {
  bottom?: number | string;
  footer?: number | string;
  gutter?: number | string;
  header?: number | string;
  left?: number | string;
  right?: number | string;
  top?: number | string;
};

/** Page width and height in twips (twentieths of a point) or CSS unit strings. */
export type PageSize = {
  height?: number | string;
  width?: number | string;
};

export type ResolvedMargins = Readonly<{
  bottom: number;
  footer: number;
  gutter: number;
  header: number;
  left: number;
  right: number;
  top: number;
}>;

export const DEFAULT_MARGINS: ResolvedMargins = {
  bottom: 1440,
  footer: 720,
  gutter: 0,
  header: 720,
  left: 1440,
  right: 1440,
  top: 1440,
};

export const twipToEmu = (twip: number) => Math.round(twip * 635);
export const pixelToTwip = (px: number) => Math.round(px * 15);

// Word's built-in text-watermark shape type (`o:spt="136"`, WordArt plain text).
const WATERMARK_SHAPETYPE_XML =
  '<v:shapetype id="_x0000_t136" coordsize="21600,21600" o:spt="136" adj="10800" path="m@7,l@8,m@5,21600l@6,21600e">' +
  '<v:formulas><v:f eqn="sum #0 0 10800"/><v:f eqn="prod #0 2 1"/><v:f eqn="sum 21600 0 @1"/><v:f eqn="sum 0 0 @2"/>' +
  '<v:f eqn="sum 21600 0 @3"/><v:f eqn="if @0 @3 0"/><v:f eqn="if @0 21600 @1"/><v:f eqn="if @0 0 @2"/>' +
  '<v:f eqn="if @0 @4 21600"/><v:f eqn="mid @5 @6"/><v:f eqn="mid @8 @5"/><v:f eqn="mid @7 @8"/>' +
  '<v:f eqn="mid @6 @7"/><v:f eqn="sum @6 0 @5"/></v:formulas>' +
  '<v:path textpathok="t" o:connecttype="custom" o:connectlocs="@9,0;@10,10800;@11,21600;@12,10800" o:connectangles="270,180,90,0"/>' +
  '<v:textpath on="t" fitshape="t"/><v:handles><v:h position="#0,bottomRight" xrange="6629,14971"/></v:handles>' +
  '<o:lock v:ext="edit" text="t" shapetype="t"/></v:shapetype>';

/** Prefix Word gives text-watermark shapes; import keys on it. */
const DOCX_WATERMARK_SHAPE_PREFIX = 'PowerPlusWaterMarkObject';

export const isActiveWatermark = (
  watermark: PageWatermarkConfig | undefined
): watermark is PageWatermarkConfig =>
  Boolean(watermark?.enabled && watermark.text.trim());

export const buildWatermarkParagraphXml = (
  watermark: PageWatermarkConfig,
  shapeIndex: number
): XmlRaw => {
  const text = watermark.text.trim();
  const fill = parseCssColorToHex(watermark.color) ?? 'C0C0C0';
  const opacity = Number.isFinite(watermark.opacity)
    ? Math.min(1, Math.max(0.05, watermark.opacity))
    : 0.5;
  const rotation =
    watermark.layout === 'banner' || !Number.isFinite(watermark.angleDeg)
      ? 0
      : ((Math.round(watermark.angleDeg) % 360) + 360) % 360;
  const widthPt = 468;
  const heightPt = Math.round(
    Math.min(180, Math.max(48, (widthPt / Math.max(1, text.length)) * 1.8))
  );

  return el('w:p', undefined, [
    el('w:pPr', undefined, [
      el('w:spacing', { 'w:after': '0', 'w:before': '0' }),
    ]),
    el('w:r', undefined, [
      el('w:rPr', undefined, [el('w:noProof')]),
      el('w:pict', undefined, [
        raw(WATERMARK_SHAPETYPE_XML),
        el(
          'v:shape',
          {
            fillcolor: `#${fill}`,
            id: `${DOCX_WATERMARK_SHAPE_PREFIX}${shapeIndex}`,
            'o:allowincell': 'f',
            'o:spid': `_x0000_s${2048 + shapeIndex}`,
            stroked: 'f',
            style: `position:absolute;margin-left:0;margin-top:0;width:${widthPt}pt;height:${heightPt}pt;rotation:${rotation};z-index:-251657216;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin`,
            type: '#_x0000_t136',
          },
          [
            el('v:fill', {
              opacity: String(Math.round(opacity * 1000) / 1000),
            }),
            el('v:textpath', {
              string: text,
              style: 'font-family:"Calibri";font-size:1pt',
            }),
            el('w10:wrap', { anchorx: 'margin', anchory: 'margin' }),
          ]
        ),
      ]),
    ]),
  ]);
};

export const buildLineNumbersXml = (
  lineNumbers: PageLineNumbersConfig | undefined
): XmlRaw | null => {
  if (!lineNumbers?.enabled) return null;
  const step = Math.max(1, Math.min(100, Math.round(lineNumbers.step) || 1));
  const start = Math.max(1, Math.round(lineNumbers.start) || 1);

  // Word stores the starting line number zero-based (`w:start="0"` displays 1).
  return el('w:lnNumType', {
    'w:countBy': step,
    'w:restart': lineNumbers.restart,
    ...(start > 1 ? { 'w:start': start - 1 } : {}),
  });
};
export const pointToEighthPt = (pt: number) => Math.round(pt * 8);

export const narrowedWidth = (width: number, less: number) =>
  Math.max(MIN_NARROWED_WIDTH, width - less);

export const parseTwipUnit = (
  value: number | string | undefined,
  fallback: number,
  allowZero = false
): number => {
  const admit = (twips: number) => {
    if (!Number.isFinite(twips)) return fallback;
    const rounded = Math.round(twips);

    return rounded < 0 || (!allowZero && rounded === 0) ? fallback : rounded;
  };

  if (typeof value === 'number') {
    return admit(value);
  }
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();

  if (trimmed === '') return fallback;
  const px = /^(\d+(?:\.\d+)?)px$/i.exec(trimmed);

  if (px) return admit(pixelToTwip(Number.parseFloat(px[1])));
  const pt = /^(\d+(?:\.\d+)?)pt$/i.exec(trimmed);

  if (pt) return admit(pointToTwip(Number.parseFloat(pt[1])));
  const inch = /^(\d+(?:\.\d+)?)in$/i.exec(trimmed);

  if (inch) return admit(Number.parseFloat(inch[1]) * 1440);
  const cm = /^(\d+(?:\.\d+)?)cm$/i.exec(trimmed);

  if (cm) return admit((Number.parseFloat(cm[1]) * 1440) / 2.54);
  const mm = /^(\d+(?:\.\d+)?)mm$/i.exec(trimmed);

  if (mm) return admit((Number.parseFloat(mm[1]) * 1440) / 25.4);
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return admit(Number.parseFloat(trimmed));
  }

  return fallback;
};

export const stampCommentLastParagraphId = (
  blocks: readonly XmlRaw[],
  paraId: string
): XmlRaw[] => {
  const result = [...blocks];
  const last = result.at(-1);

  if (
    last &&
    (last.xml.startsWith('<w:p>') ||
      last.xml.startsWith('<w:p ') ||
      last.xml.startsWith('<w:p/>'))
  ) {
    result[result.length - 1] = raw(
      `<w:p w14:paraId="${escapeXml(paraId)}" w14:textId="77777777"${last.xml.slice(4)}`
    );

    return result;
  }
  result.push(el('w:p', { 'w14:paraId': paraId, 'w14:textId': '77777777' }));

  return result;
};

const collectReviewInfoFromBlocks = (
  blocks: readonly CompiledBlock[],
  authors: Set<string>,
  state: { maxRevisionId: number }
): void => {
  const addRev = (rev: DocxRevision | null | undefined) => {
    if (!rev) return;
    if (rev.author) authors.add(rev.author);
    if (rev.id > state.maxRevisionId) state.maxRevisionId = rev.id;
  };
  const addRun = (run: ReviewRun | undefined) => {
    if (!run) return;
    addRev(run.deletion);
    addRev(run.format);
    for (const ins of run.insertionsOuterFirst) addRev(ins);
  };
  const walkInlines = (inlines: readonly CompiledInline[]) => {
    for (const inline of inlines) {
      if (
        inline.kind === 'text' ||
        inline.kind === 'inlineImage' ||
        inline.kind === 'inlineEquation' ||
        inline.kind === 'lineBreak' ||
        inline.kind === 'footnoteReference' ||
        inline.kind === 'wordField' ||
        inline.kind === 'mention'
      ) {
        addRun(inline.reviewRun);
      } else if (inline.kind === 'link') {
        addRev(inline.linkRevision?.revision);
        walkInlines(inline.children);
      }
    }
  };
  for (const block of blocks) {
    if (block.kind === 'paragraph') {
      addRun(block.reviewRun);
      addRev(block.structureRevision);
      addRev(block.paragraphBreakRevision?.revision);
      walkInlines(block.children);
    } else if (block.kind === 'blockquote') {
      collectReviewInfoFromBlocks(block.children, authors, state);
    } else if (block.kind === 'toc') {
      addRun(block.reviewRun);
      collectReviewInfoFromBlocks(block.children, authors, state);
    } else if (block.kind === 'table') {
      addRev(block.gridRevision?.revision);
      addRev(block.propertyRevision?.revision);
      for (const row of block.rows) {
        addRev(row.rowRevision?.revision);
        addRev(row.propertyRevision?.revision);
        for (const cell of row.cells) {
          addRev(cell.cellRevision?.revision);
          addRev(cell.propertyRevision?.revision);
          collectReviewInfoFromBlocks(cell.children, authors, state);
        }
      }
    } else if (block.kind === 'blockImage') {
      addRun(block.reviewRun);
      addRev(block.structureRevision);
      if (block.caption) walkInlines(block.caption);
    } else if (block.kind === 'blockEquation') {
      addRun(block.reviewRun);
      addRev(block.structureRevision);
    } else if (block.kind === 'horizontalRule' || block.kind === 'pageBreak') {
      addRun(block.reviewRun);
    }
  }
};

export const collectReviewAuthorsFromBlocks = (
  blocks: readonly CompiledBlock[],
  authors: Set<string>
): void => {
  collectReviewInfoFromBlocks(blocks, authors, { maxRevisionId: 0 });
};

export const maxRevisionIdFromBlocks = (
  blocks: readonly CompiledBlock[]
): number => {
  const state = { maxRevisionId: 0 };

  collectReviewInfoFromBlocks(blocks, new Set<string>(), state);

  return state.maxRevisionId;
};

export type RelationshipEntry = Readonly<{
  id: string;
  target: string;
  targetMode?: 'External' | 'Internal';
  type: string;
}>;

export type FontEntry = Readonly<{
  fontName: string;
  genericFontName: string;
}>;

export const buildFontTableXml = (
  customFonts: readonly FontEntry[]
): string => {
  const builtinNames = new Set([
    'Arial',
    'Calibri',
    'Calibri Light',
    'Courier New',
    'Symbol',
    'Times New Roman',
  ]);
  const builtin = [
    el('w:font', { 'w:name': 'Arial' }, [
      el('w:panose1', { 'w:val': '020B0604020202020204' }),
      el('w:charset', { 'w:val': '00' }),
      el('w:family', { 'w:val': 'auto' }),
      el('w:pitch', { 'w:val': 'variable' }),
    ]),
    el('w:font', { 'w:name': 'Calibri' }, [
      el('w:panose1', { 'w:val': '020F0502020204030204' }),
      el('w:charset', { 'w:val': '00' }),
      el('w:family', { 'w:val': 'swiss' }),
      el('w:pitch', { 'w:val': 'variable' }),
    ]),
    el('w:font', { 'w:name': 'Calibri Light' }, [
      el('w:panose1', { 'w:val': '020F0302020204030204' }),
      el('w:charset', { 'w:val': '00' }),
      el('w:family', { 'w:val': 'swiss' }),
      el('w:pitch', { 'w:val': 'variable' }),
    ]),
    el('w:font', { 'w:name': 'Courier New' }, [
      el('w:panose1', { 'w:val': '02070309020205020404' }),
      el('w:charset', { 'w:val': '00' }),
      el('w:family', { 'w:val': 'auto' }),
      el('w:pitch', { 'w:val': 'variable' }),
    ]),
    el('w:font', { 'w:name': 'Symbol' }, [
      el('w:panose1', { 'w:val': '05050102010706020507' }),
      el('w:charset', { 'w:val': '02' }),
      el('w:family', { 'w:val': 'decorative' }),
      el('w:pitch', { 'w:val': 'variable' }),
    ]),
    el('w:font', { 'w:name': 'Times New Roman' }, [
      el('w:panose1', { 'w:val': '02020603050405020304' }),
      el('w:charset', { 'w:val': '00' }),
      el('w:family', { 'w:val': 'roman' }),
      el('w:pitch', { 'w:val': 'variable' }),
    ]),
  ];

  const extra: XmlRaw[] = [];

  for (const { fontName, genericFontName } of customFonts) {
    if (builtinNames.has(fontName)) continue;
    builtinNames.add(fontName);
    const children: XmlChild[] = [];

    if (genericFontName === 'serif') {
      children.push(
        el('w:altName', { 'w:val': 'Times New Roman' }),
        el('w:family', { 'w:val': 'roman' }),
        el('w:pitch', { 'w:val': 'variable' })
      );
    } else if (genericFontName === 'sans-serif') {
      children.push(
        el('w:altName', { 'w:val': 'Arial' }),
        el('w:family', { 'w:val': 'swiss' }),
        el('w:pitch', { 'w:val': 'variable' })
      );
    } else if (genericFontName === 'monospace') {
      children.push(
        el('w:altName', { 'w:val': 'Courier New' }),
        el('w:family', { 'w:val': 'modern' }),
        el('w:pitch', { 'w:val': 'fixed' })
      );
    }
    extra.push(el('w:font', { 'w:name': fontName }, children));
  }

  return xmlDocument(
    el('w:fonts', { 'xmlns:r': NS.r, 'xmlns:w': NS.w }, [...builtin, ...extra])
  );
};

export const buildThemeXml = (font: string): string =>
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
          el('a:dk2', undefined, [el('a:srgbClr', { val: '44546A' })]),
          el('a:lt2', undefined, [el('a:srgbClr', { val: 'E7E6E6' })]),
          el('a:accent1', undefined, [el('a:srgbClr', { val: '4472C4' })]),
          el('a:accent2', undefined, [el('a:srgbClr', { val: 'ED7D31' })]),
          el('a:accent3', undefined, [el('a:srgbClr', { val: 'A5A5A5' })]),
          el('a:accent4', undefined, [el('a:srgbClr', { val: 'FFC000' })]),
          el('a:accent5', undefined, [el('a:srgbClr', { val: '5B9BD5' })]),
          el('a:accent6', undefined, [el('a:srgbClr', { val: '70AD47' })]),
          el('a:hlink', undefined, [el('a:srgbClr', { val: '0563C1' })]),
          el('a:folHlink', undefined, [el('a:srgbClr', { val: '954F72' })]),
        ]),
        el('a:fontScheme', { name: 'Office' }, [
          el('a:majorFont', undefined, [
            el('a:latin', { typeface: font }),
            el('a:ea', { typeface: font }),
            el('a:cs', { typeface: '' }),
          ]),
          el('a:minorFont', undefined, [
            el('a:latin', { typeface: font }),
            el('a:ea', { typeface: font }),
            el('a:cs', { typeface: '' }),
          ]),
        ]),
        el('a:fmtScheme', { name: 'Office' }, [
          el('a:fillStyleLst', undefined, [
            el('a:solidFill', undefined, [el('a:schemeClr', { val: 'phClr' })]),
            el('a:solidFill', undefined, [el('a:schemeClr', { val: 'phClr' })]),
            el('a:solidFill', undefined, [el('a:schemeClr', { val: 'phClr' })]),
          ]),
          el('a:lnStyleLst', undefined, [
            el('a:ln', { algn: 'ctr', cap: 'flat', cmpd: 'sng', w: '6350' }, [
              el('a:solidFill', undefined, [
                el('a:schemeClr', { val: 'phClr' }),
              ]),
            ]),
            el('a:ln', { algn: 'ctr', cap: 'flat', cmpd: 'sng', w: '12700' }, [
              el('a:solidFill', undefined, [
                el('a:schemeClr', { val: 'phClr' }),
              ]),
            ]),
            el('a:ln', { algn: 'ctr', cap: 'flat', cmpd: 'sng', w: '19050' }, [
              el('a:solidFill', undefined, [
                el('a:schemeClr', { val: 'phClr' }),
              ]),
            ]),
          ]),
          el('a:effectStyleLst', undefined, [
            el('a:effectStyle', undefined, [el('a:effectLst')]),
            el('a:effectStyle', undefined, [el('a:effectLst')]),
            el('a:effectStyle', undefined, [el('a:effectLst')]),
          ]),
          el('a:bgFillStyleLst', undefined, [
            el('a:solidFill', undefined, [el('a:schemeClr', { val: 'phClr' })]),
            el('a:solidFill', undefined, [el('a:schemeClr', { val: 'phClr' })]),
            el('a:solidFill', undefined, [el('a:schemeClr', { val: 'phClr' })]),
          ]),
        ]),
      ]),
    ])
  );

export const buildSettingsXml = (evenAndOddHeaders = false): string =>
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
        el('w:defaultTabStop', { 'w:val': '720' }),
        el('w:compat', undefined, [
          el('w:doNotExpandShiftReturn'),
          el('w:compatSetting', {
            'w:name': 'compatibilityMode',
            'w:uri': 'http://schemas.microsoft.com/office/word',
            'w:val': '15',
          }),
        ]),
        el('w:decimalSymbol', { 'w:val': '.' }),
        el('w:listSeparator', { 'w:val': ',' }),
      ]
    )
  );

export const buildWebSettingsXml = (): string =>
  xmlDocument(el('w:webSettings', { 'xmlns:r': NS.r, 'xmlns:w': NS.w }));

export const buildCoreXml = (title: string, now: Date): string => {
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

export const buildRelationshipsXml = (
  rels: readonly RelationshipEntry[]
): string =>
  xmlDocument(
    el(
      'Relationships',
      { xmlns: NS.relationship },
      rels.map((rel) =>
        el('Relationship', {
          Id: rel.id,
          Target: rel.target,
          ...(rel.targetMode ? { TargetMode: rel.targetMode } : {}),
          Type: rel.type,
        })
      )
    )
  );

export const buildFooterPageNumberXml = (): string =>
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

export const xmlTextEncoder = new TextEncoder();

/**
 * Emit OOXML package entries plus top-level body block provenance indices for
 * source-aware envelope patching.
 */
