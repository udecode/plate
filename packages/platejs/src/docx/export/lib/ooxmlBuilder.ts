import { dequal } from 'dequal';
import { nanoid } from 'nanoid';

import {
  isCompatibleLevelLabel,
  isCompatibleLevelStyle,
} from '../../../features/list/lib/listIndex.internal';
import type {
  DocxBorder,
  DocxRunMarks,
} from '../../../lib/plugin/DocxNodeMapping';
import type { PageSettings } from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import { writeDocxPackage } from '../../internal/docxPackage';
import {
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
  PX_TO_TWIPS,
  resolveDocxSectionsFromPageSettings,
  type ResolvedDocxSection,
} from '../../internal/pageLayout';
import {
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
  type ReviewPart,
} from '../../internal/reviewPart';
import {
  isAllowedDynamicWordFieldInstruction,
  isValidCaptionCategory,
  isValidUserBookmarkSlug,
} from '../../internal/wordFields';
import { parseXmlTree } from '../../internal/xmlTree';
import {
  el,
  escapeXml,
  raw,
  xmlDocument,
  type XmlChild,
  type XmlRaw,
} from '../../internal/xmlWriter';
import { parseCssColorToHex } from './colors';
import {
  isQuoteParagraphBlock,
  type CompiledBlock,
  type CompiledComment,
  type CompiledDocxDocument,
  type CompiledFootnote,
  type CompiledInline,
  type CompiledParagraph,
  type CompiledTable,
  type CompiledTableRow,
  type DocxListItem,
} from './compileAst';
import type { ResolvedDocxImage } from './outputSafety';
import type { DocxRevision, ReviewRun } from './reviewProjection';
import type {
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './styles';
import {
  DEFAULT_BODY_FONT,
  DEFAULT_BODY_FONT_SIZE_HALF_PT,
  DEFAULT_LANG,
  parseFontFamily,
  pointToHalfPt,
  pointToTwip,
  runStyleToStyleRun,
  WordStyles,
} from './wordStyles';

export const FOOTER_FILE_NAME = 'footerGenerated';

const NS = {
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

const REVIEW_ITEM_ID = '{3F8A7C52-1D6B-4E29-9C0B-5A4E7D2B9F61}';

const LANDSCAPE_WIDTH = 15_840;
const LANDSCAPE_HEIGHT = 12_240;
const TABLE_CELL_MARGIN = 160;
const MIN_NARROWED_WIDTH = 360;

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

type ResolvedMargins = Readonly<{
  bottom: number;
  footer: number;
  gutter: number;
  header: number;
  left: number;
  right: number;
  top: number;
}>;

const DEFAULT_MARGINS: ResolvedMargins = {
  bottom: 1440,
  footer: 720,
  gutter: 0,
  header: 720,
  left: 1440,
  right: 1440,
  top: 1440,
};

const pixelToEmu = (px: number) => Math.round(px * 9525);
const twipToEmu = (twip: number) => Math.round(twip * 635);
const pixelToTwip = (px: number) => Math.round(px * 15);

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

const isActiveWatermark = (
  watermark: PageWatermarkConfig | undefined
): watermark is PageWatermarkConfig =>
  Boolean(watermark?.enabled && watermark.text.trim());

const buildWatermarkParagraphXml = (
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

const buildLineNumbersXml = (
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
const pointToEighthPt = (pt: number) => Math.round(pt * 8);

const narrowedWidth = (width: number, less: number) =>
  Math.max(MIN_NARROWED_WIDTH, width - less);

const parseTwipUnit = (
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

const stampCommentLastParagraphId = (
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

const collectReviewAuthorsFromBlocks = (
  blocks: readonly CompiledBlock[],
  authors: Set<string>
): void => {
  collectReviewInfoFromBlocks(blocks, authors, { maxRevisionId: 0 });
};

const maxRevisionIdFromBlocks = (blocks: readonly CompiledBlock[]): number => {
  const state = { maxRevisionId: 0 };

  collectReviewInfoFromBlocks(blocks, new Set<string>(), state);

  return state.maxRevisionId;
};

type LevelRules = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;

/** Convert Plate 1-based `listLevels` record into a 0-based Word level rule map. */
export const toWordLevelRules = (
  listLevels: unknown
): Map<number, LevelRules> => {
  const rules = new Map<number, LevelRules>();

  if (typeof listLevels !== 'object' || listLevels === null) return rules;
  for (const [level, rule] of Object.entries(listLevels)) {
    if (/^[1-9]\d*$/.test(level) && typeof rule === 'object' && rule) {
      rules.set(Number(level) - 1, rule as LevelRules);
    }
  }

  return rules;
};

const listTextIndent = (level: number) => level * 360 + 360;

const getBulletChar = (level: number): string => {
  const bullets = ['\uF0B7', 'o', '\uF0A7'];

  return bullets[level % bullets.length];
};

const toWordBullet = (
  style: string | undefined,
  label: string | undefined,
  level: number
): Readonly<{ font: string; text: string }> => {
  if (typeof label === 'string' && label.length > 0) {
    return { font: 'Segoe UI Symbol', text: label };
  }
  switch (style) {
    case 'disc': {
      return { font: 'Symbol', text: '\uF0B7' };
    }
    case 'circle': {
      return { font: 'Symbol', text: 'o' };
    }
    case 'square': {
      return { font: 'Symbol', text: '\uF0A7' };
    }
    default: {
      return { font: 'Symbol', text: getBulletChar(level) };
    }
  }
};

const toWordNumFmt = (style: string | undefined): string => {
  switch (style) {
    case 'upper-roman': {
      return 'upperRoman';
    }
    case 'lower-roman': {
      return 'lowerRoman';
    }
    case 'upper-alpha':
    case 'upper-alpha-bracket-end': {
      return 'upperLetter';
    }
    case 'lower-alpha':
    case 'lower-alpha-bracket-end': {
      return 'lowerLetter';
    }
    case 'decimal-leading-zero': {
      return 'decimalZero';
    }
    default: {
      return 'decimal';
    }
  }
};

export const toWordLvlText = (
  style: string | undefined,
  level: number
): string => {
  switch (style) {
    case 'upper-alpha-bracket-end':
    case 'lower-alpha-bracket-end':
    case 'decimal-bracket-end': {
      return `%${level + 1})`;
    }
    case 'decimal-bracket': {
      return `(%${level + 1})`;
    }
    default: {
      return `%${level + 1}.`;
    }
  }
};

type PlateListDefinition = Readonly<{
  explicitStyles: Map<number, string>;
  firstKindByLevel: Map<number, 'ol' | 'ul'>;
  rules: ReadonlyMap<number, LevelRules>;
  styles: Map<number, string | undefined>;
}>;

type OpenCounter = {
  next: number;
  readonly numberingId: number;
};

type PlateListNumbering = {
  counters: Array<OpenCounter | undefined>;
  readonly definition: PlateListDefinition;
  readonly definitionId: number;
};

type NumberingObject = Readonly<{
  marker?: Readonly<{ font: string; text: string }>;
  numberingId: number;
  plateList?: PlateListDefinition;
  type: 'ol' | 'ul';
}>;

type NumberingOverride = Readonly<{
  abstractId: number;
  level: number;
  numberingId: number;
  start: number;
}>;

class DocxNumberingRegistry {
  private lastId: number;
  private readonly objects: NumberingObject[] = [];
  private readonly overrides: NumberingOverride[] = [];
  private readonly plateLists = new Map<string, PlateListNumbering>();
  private readonly plateListsOfOtherKind = new Map<
    string,
    PlateListNumbering
  >();
  private readonly taskIds = new Map<boolean, number>();

  constructor(initialId = 0) {
    this.lastId = initialId;
  }

  private createSimple(
    type: 'ol' | 'ul',
    marker?: NumberingObject['marker']
  ): number {
    this.lastId += 1;
    this.objects.push({ marker, numberingId: this.lastId, type });

    return this.lastId;
  }

  private createPlateList(
    type: 'ol' | 'ul',
    levels: unknown
  ): PlateListNumbering {
    this.lastId += 1;
    const definition: PlateListDefinition = {
      explicitStyles: new Map(),
      firstKindByLevel: new Map(),
      rules: toWordLevelRules(levels),
      styles: new Map(),
    };

    this.objects.push({
      numberingId: this.lastId,
      plateList: definition,
      type,
    });

    return { counters: [], definition, definitionId: this.lastId };
  }

  private taskNumberingId(checked: boolean): number {
    const existing = this.taskIds.get(checked);

    if (existing !== undefined) return existing;
    const id = this.createSimple('ul', {
      font: 'Segoe UI Symbol',
      text: checked ? '☑' : '☐',
    });

    this.taskIds.set(checked, id);

    return id;
  }

  allocate(
    item: DocxListItem
  ): Readonly<{ level: number; numberingId: number }> {
    const { level, levels, list, marker } = item;

    if (marker.kind === 'task') {
      return { level, numberingId: this.taskNumberingId(marker.checked) };
    }
    const type: 'ol' | 'ul' = marker.kind === 'numbered' ? 'ol' : 'ul';
    const listId = [list.story, list.root, list.id].join('\0');
    let listState = this.plateLists.get(listId);

    if (!listState) {
      listState = this.createPlateList(type, levels);
      this.plateLists.set(listId, listState);
    }
    if ((listState.definition.firstKindByLevel.get(level) ?? type) !== type) {
      const otherKey = `${type}:${listId}`;
      const other =
        this.plateListsOfOtherKind.get(otherKey) ??
        this.createPlateList(type, levels);

      this.plateListsOfOtherKind.set(otherKey, other);
      listState = other;
    }

    const { explicitStyles, firstKindByLevel, rules, styles } =
      listState.definition;

    if (!firstKindByLevel.has(level)) firstKindByLevel.set(level, type);
    if (!styles.has(level)) {
      styles.set(level, marker.style);
      if (marker.explicitStyle !== undefined) {
        explicitStyles.set(level, marker.explicitStyle);
      }
    }
    for (
      let deeper = level + 1;
      deeper < listState.counters.length;
      deeper += 1
    ) {
      if (level + 1 <= (rules.get(deeper)?.restartAfter ?? deeper)) {
        listState.counters[deeper] = undefined;
      }
    }

    const start = marker.kind === 'numbered' ? marker.number : 1;
    const restart = marker.kind === 'numbered' && marker.restart;
    const next =
      listState.counters[level]?.next ?? rules.get(level)?.start ?? 1;
    let numberingId =
      listState.counters[level]?.numberingId ?? listState.definitionId;

    if (type === 'ol' && (start !== next || restart)) {
      this.lastId += 1;
      numberingId = this.lastId;
      this.overrides.push({
        abstractId: listState.definitionId,
        level,
        numberingId,
        start,
      });
    }

    const counter: OpenCounter = { next: start + 1, numberingId };

    listState.counters[level] = counter;

    return { level, numberingId };
  }

  allocateStatic(
    item: DocxListItem
  ): Readonly<{ level: number; numberingId: number }> {
    const { level, levels, marker } = item;

    if (marker.kind === 'task') {
      return { level, numberingId: this.taskNumberingId(marker.checked) };
    }
    const type: 'ol' | 'ul' = marker.kind === 'numbered' ? 'ol' : 'ul';
    const listState = this.createPlateList(type, levels);

    listState.definition.firstKindByLevel.set(level, type);
    listState.definition.styles.set(level, marker.style);
    if (marker.explicitStyle !== undefined) {
      listState.definition.explicitStyles.set(level, marker.explicitStyle);
    }
    let numberingId = listState.definitionId;

    if (type === 'ol' && marker.kind === 'numbered' && marker.number !== 1) {
      this.lastId += 1;
      numberingId = this.lastId;
      this.overrides.push({
        abstractId: listState.definitionId,
        level,
        numberingId,
        start: marker.number,
      });
    }

    return { level, numberingId };
  }

  toXml(): string {
    const abstractNodes: XmlRaw[] = [];
    const numNodes: XmlRaw[] = [];

    for (const { marker, numberingId, plateList, type } of this.objects) {
      const levels: XmlRaw[] = [];

      for (let level = 0; level < 9; level += 1) {
        const levelType = plateList?.firstKindByLevel.get(level) ?? type;
        const listKind = levelType === 'ol' ? 'numbered' : 'bulleted';
        const rules = plateList?.rules.get(level);
        const explicitStyle = plateList?.explicitStyles.get(level);
        const observedStyle = plateList?.styles.get(level);
        const compatibleRuleStyle = isCompatibleLevelStyle(
          listKind,
          rules?.style
        )
          ? rules?.style
          : undefined;
        const compatibleRuleLabel = isCompatibleLevelLabel(
          listKind,
          rules?.label
        )
          ? rules?.label
          : undefined;
        const style = explicitStyle ?? compatibleRuleStyle ?? observedStyle;
        const bulletMarker =
          levelType === 'ul'
            ? (marker ??
              toWordBullet(
                style,
                explicitStyle !== undefined ? undefined : compatibleRuleLabel,
                level
              ))
            : undefined;
        const indent = listTextIndent(level);

        levels.push(
          el('w:lvl', { 'w:ilvl': level }, [
            el('w:start', { 'w:val': plateList ? (rules?.start ?? 1) : 1 }),
            el('w:numFmt', {
              'w:val': levelType === 'ol' ? toWordNumFmt(style) : 'bullet',
            }),
            rules?.restartAfter !== undefined
              ? el('w:lvlRestart', { 'w:val': rules.restartAfter })
              : null,
            el('w:lvlText', {
              'w:val':
                levelType === 'ol'
                  ? (compatibleRuleLabel ?? toWordLvlText(style, level))
                  : (bulletMarker?.text ?? getBulletChar(level)),
            }),
            el('w:lvlJc', { 'w:val': 'left' }),
            el('w:pPr', undefined, [
              el('w:tabs', undefined, [
                el('w:tab', { 'w:pos': indent, 'w:val': 'num' }),
              ]),
              el('w:ind', { 'w:hanging': '360', 'w:left': indent }),
            ]),
            levelType === 'ul'
              ? el('w:rPr', undefined, [
                  el('w:rFonts', {
                    'w:ascii': bulletMarker?.font ?? 'Symbol',
                    'w:hAnsi': bulletMarker?.font ?? 'Symbol',
                    'w:hint': 'default',
                  }),
                ])
              : null,
          ])
        );
      }

      abstractNodes.push(
        el('w:abstractNum', { 'w:abstractNumId': numberingId }, levels)
      );
      numNodes.push(
        el('w:num', { 'w:numId': numberingId }, [
          el('w:abstractNumId', { 'w:val': numberingId }),
        ])
      );
    }

    for (const { abstractId, level, numberingId, start } of this.overrides) {
      numNodes.push(
        el('w:num', { 'w:numId': numberingId }, [
          el('w:abstractNumId', { 'w:val': abstractId }),
          el('w:lvlOverride', { 'w:ilvl': level }, [
            el('w:startOverride', { 'w:val': start }),
          ]),
        ])
      );
    }

    return xmlDocument(
      el(
        'w:numbering',
        {
          'xmlns:o': NS.o,
          'xmlns:r': NS.r,
          'xmlns:v': NS.v,
          'xmlns:ve': NS.ve,
          'xmlns:w': NS.w,
          'xmlns:w10': NS.w10,
          'xmlns:wne': NS.wne,
          'xmlns:wp': NS.wp,
        },
        [...abstractNodes, ...numNodes]
      )
    );
  }
}

const LTR_ALIGNMENTS: ReadonlyMap<string, string> = new Map([
  ['center', 'center'],
  ['end', 'right'],
  ['justify', 'both'],
  ['left', 'left'],
  ['right', 'right'],
  ['start', 'left'],
]);

type RunPropSlot = Readonly<{
  key: string;
  xml: XmlRaw;
}>;

const RUN_PROP_RANK: Readonly<Record<string, number>> = {
  b: 3,
  color: 6,
  highlight: 8,
  i: 4,
  rFonts: 2,
  rStyle: 1,
  shd: 10,
  strike: 5,
  sz: 7,
  u: 9,
  vertAlign: 11,
};

const sortRunProps = (slots: RunPropSlot[]): XmlRaw[] =>
  slots
    .toSorted(
      (a, b) => (RUN_PROP_RANK[a.key] ?? 99) - (RUN_PROP_RANK[b.key] ?? 99)
    )
    .map((slot) => slot.xml);

type RelationshipEntry = Readonly<{
  id: string;
  target: string;
  targetMode?: 'External' | 'Internal';
  type: string;
}>;

type FontEntry = Readonly<{
  fontName: string;
  genericFontName: string;
}>;

type StoryRelTarget = 'comments' | 'document' | 'footnotes' | (string & {});

type ScopeContext = Readonly<{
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

type TableRowSpanState = {
  colSpan: number;
  rowSpan: number;
};

export type BuildOoxmlIdSeeds = Readonly<{
  abstractNumId?: number;
  bookmarkId?: number;
  docPrId?: number;
  mediaPaths?: ReadonlySet<string>;
  numId?: number;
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

export type BuiltOoxmlPackage = Readonly<{
  bodyChildMainBlockIndices: ReadonlyArray<number | null>;
  entries: Map<string, Uint8Array>;
  nextBookmarkId: number;
}>;

const buildFontTableXml = (customFonts: readonly FontEntry[]): string => {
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

const buildRelationshipsXml = (rels: readonly RelationshipEntry[]): string =>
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

const xmlTextEncoder = new TextEncoder();

/**
 * Emit OOXML package entries plus top-level body block provenance indices for
 * source-aware envelope patching.
 */
export const buildOoxmlPackage = (
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): BuiltOoxmlPackage => {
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
  const revisionAttrs = ({ at, author, id }: DocxRevision) => ({
    'w:author': author,
    ...(at > 0 ? { 'w:date': new Date(at).toISOString() } : {}),
    'w:id': id + revisionIdOffset,
  });

  throwIfDocxAborted(signal);

  const explicitMargins: ResolvedMargins | undefined = options.margins
    ? {
        bottom: parseTwipUnit(
          options.margins.bottom,
          DEFAULT_MARGINS.bottom,
          true
        ),
        footer: parseTwipUnit(
          options.margins.footer,
          DEFAULT_MARGINS.footer,
          true
        ),
        gutter: parseTwipUnit(
          options.margins.gutter,
          DEFAULT_MARGINS.gutter,
          true
        ),
        header: parseTwipUnit(
          options.margins.header,
          DEFAULT_MARGINS.header,
          true
        ),
        left: parseTwipUnit(options.margins.left, DEFAULT_MARGINS.left, true),
        right: parseTwipUnit(
          options.margins.right,
          DEFAULT_MARGINS.right,
          true
        ),
        top: parseTwipUnit(options.margins.top, DEFAULT_MARGINS.top, true),
      }
    : undefined;
  const resolvedSections: readonly ResolvedDocxSection[] | undefined =
    options.pageSettings
      ? resolveDocxSectionsFromPageSettings(
          options.pageSettings,
          {
            ...(explicitMargins ? { margins: explicitMargins } : {}),
            ...(options.orientation
              ? { orientation: options.orientation }
              : {}),
            ...(options.pageSize
              ? (() => {
                  const effOrient =
                    options.orientation ??
                    options.pageSettings.orientation ??
                    'portrait';
                  const rawW = parseTwipUnit(
                    options.pageSize.width,
                    LANDSCAPE_HEIGHT
                  );
                  const rawH = parseTwipUnit(
                    options.pageSize.height,
                    LANDSCAPE_WIDTH
                  );

                  return {
                    pageHeight: effOrient === 'portrait' ? rawH : rawW,
                    pageWidth: effOrient === 'portrait' ? rawW : rawH,
                  };
                })()
              : {}),
          },
          DEFAULT_MARGINS
        )
      : undefined;
  const firstSection = resolvedSections?.[0];
  const orientation =
    firstSection?.orientation ?? options.orientation ?? 'portrait';
  const isPortrait = orientation === 'portrait';
  const rawWidth = parseTwipUnit(options.pageSize?.width, LANDSCAPE_HEIGHT);
  const rawHeight = parseTwipUnit(options.pageSize?.height, LANDSCAPE_WIDTH);
  const pageWidth =
    firstSection?.pageWidth ?? (isPortrait ? rawWidth : rawHeight);
  const pageHeight =
    firstSection?.pageHeight ?? (isPortrait ? rawHeight : rawWidth);
  const margins: ResolvedMargins = firstSection?.margins ??
    explicitMargins ?? { ...DEFAULT_MARGINS };
  const availableDocumentSpace = Math.max(
    MIN_NARROWED_WIDTH,
    pageWidth - margins.left - margins.right
  );

  // Body font precedence: styles.body.run.fontFamily > options.fontFamily > 'Times New Roman'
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

  // Pre-register heading/summary and user-named bookmarks so forward links & REF fields resolve.
  let nextBookmarkId = Math.max(
    idSeeds?.bookmarkId !== undefined ? idSeeds.bookmarkId + 1 : 0,
    maxCompiledRevisionId > 0 ? maxRevisionIdUsed + 1 : 0
  );
  const namedBookmarksByLower = new Map<
    string,
    Readonly<{ id: number; name: string }>
  >();
  const opaqueBookmarks = new Map<
    string,
    Readonly<{ id: number; name: string }>
  >();
  const registerBookmarks = (blocks: readonly CompiledBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        let sameAsNamed = false;

        if (
          block.namedBookmark &&
          isValidUserBookmarkSlug(block.namedBookmark)
        ) {
          const lower = block.namedBookmark.toLowerCase();

          if (!namedBookmarksByLower.has(lower)) {
            const id = nextBookmarkId;

            nextBookmarkId += 1;
            namedBookmarksByLower.set(lower, {
              id,
              name: block.namedBookmark,
            });
          }
          sameAsNamed = block.bookmark === block.namedBookmark;
        }
        if (
          block.bookmark &&
          !sameAsNamed &&
          !opaqueBookmarks.has(block.bookmark)
        ) {
          const id = nextBookmarkId;

          nextBookmarkId += 1;
          opaqueBookmarks.set(block.bookmark, { id, name: `bookmark_${id}` });
        }
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        registerBookmarks(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            registerBookmarks(cell.children);
          }
        }
      }
    }
  };

  registerBookmarks(compiled.blocks);
  const emittedBookmarkIds = new Set<number>();
  const resolveBookmarkTarget = (target: string) =>
    namedBookmarksByLower.get(target.toLowerCase()) ??
    opaqueBookmarks.get(target);

  const resolveWordFieldInstruction = (instruction: string): string => {
    const match =
      /^(\s*(?:PAGE)?REF\s+)(?:"([^"]+)"|([^\s\\]+))([\s\S]*)$/i.exec(
        instruction
      );

    if (!match) return instruction;
    const [, prefix, quotedTarget, bareTarget, suffix] = match;
    const target = quotedTarget ?? bareTarget;

    if (!target) return instruction;
    const resolved = resolveBookmarkTarget(target);

    if (!resolved) return instruction;

    return `${prefix}${resolved.name}${suffix}`;
  };

  const reviewBookmarkIds = new Map<string, number>();
  const getReviewBookmarkId = (name: string): number => {
    let id = reviewBookmarkIds.get(name);

    if (id === undefined) {
      id = nextBookmarkId;
      nextBookmarkId += 1;
      reviewBookmarkIds.set(name, id);
    }

    return id;
  };

  // Document and comment relationships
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
  let nextCommentRelId = 1;
  const footnoteRels: RelationshipEntry[] = [];
  let nextFootnoteRelId = 1;
  const partRels = new Map<string, RelationshipEntry[]>();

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
      const id = `rId${list.length + 1}`;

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

  // Embedded media files
  const mediaFiles = new Map<string, Uint8Array>();
  let nextMediaId = idSeeds?.docPrId ?? 0;
  const embedImage = (
    image: ResolvedDocxImage,
    relTarget: StoryRelTarget
  ): Readonly<{ fileName: string; id: number; relId: string }> => {
    nextMediaId += 1;
    let fileName = `image-${nanoid()}.${image.extension}`;

    while (
      idSeeds?.mediaPaths?.has(`word/media/${fileName}`.toLowerCase()) ||
      mediaFiles.has(`word/media/${fileName}`)
    ) {
      fileName = `image-${nanoid()}.${image.extension}`;
    }

    mediaFiles.set(`word/media/${fileName}`, image.bytes);
    const relId = addRel(relTarget, NS.images, `media/${fileName}`, 'Internal');

    return { fileName, id: nextMediaId, relId };
  };

  const buildDrawingXml = (
    image: ResolvedDocxImage,
    relTarget: StoryRelTarget,
    maximumWidthTwips: number,
    widthPx: number | undefined,
    heightPx: number | undefined,
    alt: string | undefined
  ): XmlRaw => {
    const { fileName, id, relId } = embedImage(image, relTarget);
    const maxWidthEmu = twipToEmu(maximumWidthTwips);
    const aspectRatio = image.height > 0 ? image.width / image.height : 1;
    let origWidthEmu = pixelToEmu(image.width);
    let origHeightEmu = pixelToEmu(image.height);

    if (origWidthEmu > maxWidthEmu) {
      origWidthEmu = maxWidthEmu;
      origHeightEmu = Math.max(1, Math.round(origWidthEmu / aspectRatio));
    }

    let cx: number;
    let cy: number;

    if (widthPx !== undefined && heightPx !== undefined) {
      cx = pixelToEmu(widthPx);
      cy = pixelToEmu(heightPx);
    } else if (widthPx !== undefined) {
      cx = pixelToEmu(widthPx);
      cy = Math.max(1, Math.round(cx / aspectRatio));
    } else if (heightPx !== undefined) {
      cy = pixelToEmu(heightPx);
      cx = Math.max(1, Math.round(cy * aspectRatio));
    } else {
      cx = origWidthEmu;
      cy = origHeightEmu;
    }

    if (cx > maxWidthEmu) {
      cy = Math.max(1, Math.round((cy * maxWidthEmu) / cx));
      cx = maxWidthEmu;
    }

    return el('w:drawing', undefined, [
      el('wp:inline', { distB: '0', distL: '0', distR: '0', distT: '0' }, [
        el('wp:extent', { cx, cy }),
        el('wp:effectExtent', { b: '0', l: '0', r: '0', t: '0' }),
        el('wp:docPr', {
          ...(alt ? { descr: alt } : {}),
          id,
          name: fileName,
        }),
        el('a:graphic', undefined, [
          el('a:graphicData', { uri: NS.pic }, [
            el('pic:pic', undefined, [
              el('pic:nvPicPr', undefined, [
                el('pic:cNvPr', {
                  descr: alt ?? '',
                  id,
                  name: fileName,
                }),
                el('pic:cNvPicPr'),
              ]),
              el('pic:blipFill', undefined, [
                el('a:blip', { cstate: 'print', 'r:embed': relId }),
                el('a:srcRect', { b: '0', l: '0', r: '0', t: '0' }),
                el('a:stretch', undefined, [el('a:fillRect')]),
              ]),
              el('pic:spPr', undefined, [
                el('a:xfrm', undefined, [
                  el('a:off', { x: '0', y: '0' }),
                  el('a:ext', { cx, cy }),
                ]),
                el('a:prstGeom', { prst: 'rect' }),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);
  };

  const buildRunPropSlots = (
    runMarks: DocxRunMarks | undefined,
    look: ReturnType<typeof runStyleToStyleRun>,
    hyperlink: boolean,
    paragraphStyle: string | undefined
  ): RunPropSlot[] => {
    const semantic = runMarks?.code
      ? runMarks.kbd
        ? 'codeKeyboard'
        : 'code'
      : runMarks?.kbd
        ? 'keyboard'
        : undefined;
    const styleId = wordStyles.runStyle({
      hyperlink,
      look,
      paragraphStyle,
      semantic,
    });
    const slots: RunPropSlot[] = [];

    if (styleId) {
      slots.push({ key: 'rStyle', xml: el('w:rStyle', { 'w:val': styleId }) });
    }

    const authorFont = runMarks?.fontFamily
      ? registerFont(runMarks.fontFamily)
      : undefined;

    if (authorFont) {
      slots.push({
        key: 'rFonts',
        xml: el('w:rFonts', { 'w:ascii': authorFont, 'w:hAnsi': authorFont }),
      });
    }
    if (runMarks?.bold) {
      slots.push({ key: 'b', xml: el('w:b') });
    }
    if (runMarks?.italic) {
      slots.push({ key: 'i', xml: el('w:i') });
    }
    if (runMarks?.strikethrough) {
      slots.push({ key: 'strike', xml: el('w:strike', { 'w:val': 'true' }) });
    }
    const authorColor = parseCssColorToHex(runMarks?.color);

    if (authorColor) {
      slots.push({
        key: 'color',
        xml: el('w:color', { 'w:val': authorColor }),
      });
    }
    const authorSizeHalfPt =
      typeof runMarks?.fontSizePt === 'number' &&
      Number.isFinite(runMarks.fontSizePt) &&
      runMarks.fontSizePt > 0
        ? pointToHalfPt(runMarks.fontSizePt)
        : runMarks?.script && styles?.script?.fontSizePt
          ? pointToHalfPt(styles.script.fontSizePt)
          : undefined;

    if (authorSizeHalfPt !== undefined) {
      slots.push({
        key: 'sz',
        xml: el('w:sz', { 'w:val': authorSizeHalfPt }),
      });
    }
    const authorBg = parseCssColorToHex(runMarks?.backgroundColor);

    if (runMarks?.highlight && !authorBg) {
      const customBg = parseCssColorToHex(styles?.highlight?.backgroundColor);

      if (customBg) {
        slots.push({
          key: 'shd',
          xml: el('w:shd', { 'w:fill': customBg, 'w:val': 'clear' }),
        });
      } else {
        slots.push({
          key: 'highlight',
          xml: el('w:highlight', { 'w:val': 'yellow' }),
        });
      }
    }
    if (runMarks?.underline) {
      slots.push({ key: 'u', xml: el('w:u', { 'w:val': 'single' }) });
    }
    if (authorBg) {
      slots.push({
        key: 'shd',
        xml: el('w:shd', { 'w:fill': authorBg, 'w:val': 'clear' }),
      });
    }
    if (runMarks?.script === 'sub' || runMarks?.script === 'sup') {
      slots.push({
        key: 'vertAlign',
        xml: el('w:vertAlign', {
          'w:val': runMarks.script === 'sub' ? 'subscript' : 'superscript',
        }),
      });
    }

    return slots;
  };

  // Build w:rPr + wrap w:ins / w:del for a run
  const buildRunXml = (
    content: XmlRaw,
    marks: DocxRunMarks | undefined,
    lookStyle: DocxRunStyle | undefined,
    hyperlink: boolean,
    paragraphStyle: string | undefined,
    reviewRun: ReviewRun | undefined,
    previousMarks?: DocxRunMarks
  ): XmlRaw => {
    const look = runStyleToStyleRun(lookStyle, registerFont);
    const slots = buildRunPropSlots(marks, look, hyperlink, paragraphStyle);
    const rPrChildren: XmlChild[] = [...sortRunProps(slots)];

    if (reviewRun?.format) {
      const prevSlots = buildRunPropSlots(
        previousMarks,
        look,
        hyperlink,
        paragraphStyle
      );

      rPrChildren.push(
        el('w:rPrChange', revisionAttrs(reviewRun.format), [
          el('w:rPr', undefined, sortRunProps(prevSlots)),
        ])
      );
    }

    const runXml = el('w:r', undefined, [
      el('w:rPr', undefined, rPrChildren),
      content,
    ]);

    return wrapReviewRun(runXml, reviewRun);
  };

  const wrapReviewRun = (
    runXml: XmlRaw,
    reviewRun: ReviewRun | undefined
  ): XmlRaw => {
    if (!reviewRun) return runXml;
    let outer = runXml;

    if (reviewRun.deletion) {
      if (reviewRun.deletion.move !== undefined) {
        const rangeId = nextBookmarkId;

        nextBookmarkId += 1;
        outer = raw(
          el('w:moveFromRangeStart', {
            ...revisionAttrs(reviewRun.deletion),
            'w:id': rangeId,
            'w:name': reviewRun.deletion.move,
          }).xml +
            el('w:moveFrom', revisionAttrs(reviewRun.deletion), [outer]).xml +
            el('w:moveFromRangeEnd', { 'w:id': rangeId }).xml
        );
      } else {
        outer = el('w:del', revisionAttrs(reviewRun.deletion), [outer]);
      }
    }
    for (const insertion of reviewRun.insertionsOuterFirst.toReversed()) {
      if (insertion.move !== undefined) {
        const rangeId = nextBookmarkId;

        nextBookmarkId += 1;
        outer = raw(
          el('w:moveToRangeStart', {
            ...revisionAttrs(insertion),
            'w:id': rangeId,
            'w:name': insertion.move,
          }).xml +
            el('w:moveTo', revisionAttrs(insertion), [outer]).xml +
            el('w:moveToRangeEnd', { 'w:id': rangeId }).xml
        );
      } else {
        outer = el('w:ins', revisionAttrs(insertion), [outer]);
      }
    }

    return outer;
  };

  const resolvePlaceholderLook = (
    placeholder: 'equation' | 'toc' | true | undefined
  ): DocxRunStyle | undefined => {
    if (!placeholder || !styles?.placeholder) return undefined;
    const base: DocxRunStyle = {
      backgroundColor: styles.placeholder.backgroundColor,
      bold: styles.placeholder.bold,
      color: styles.placeholder.color,
      fontFamily: styles.placeholder.fontFamily,
      fontSizePt: styles.placeholder.fontSizePt,
      italic: styles.placeholder.italic,
      underline: styles.placeholder.underline,
    };

    if (placeholder === 'equation' && styles.placeholder.equation) {
      return { ...base, ...styles.placeholder.equation };
    }
    if (placeholder === 'toc' && styles.placeholder.toc) {
      return { ...base, ...styles.placeholder.toc };
    }

    return base;
  };

  const mergeRunStyles = (
    a: DocxRunStyle | undefined,
    b: DocxRunStyle | undefined
  ): DocxRunStyle | undefined => {
    if (!a) return b;
    if (!b) return a;

    return { ...a, ...b };
  };

  const buildInlinesXml = (
    inlines: readonly CompiledInline[],
    scope: ScopeContext,
    paragraphStyle: string | undefined,
    preserveWhitespace: boolean,
    hyperlink: boolean,
    inDeletion = false
  ): XmlRaw[] => {
    const out: XmlRaw[] = [];

    for (const inline of inlines) {
      switch (inline.kind) {
        case 'text': {
          const isInsideDeletion =
            Boolean(inline.reviewRun?.deletion) ||
            (inDeletion &&
              (inline.reviewRun?.insertionsOuterFirst.length ?? 0) === 0);
          const textTag = isInsideDeletion ? 'w:delText' : 'w:t';
          const textValue = preserveWhitespace
            ? inline.text.replaceAll(' ', '\u00A0')
            : inline.text;
          const look = mergeRunStyles(
            mergeRunStyles(
              scope.runLook,
              resolvePlaceholderLook(inline.placeholder)
            ),
            inline.lookMarks
          );

          out.push(
            buildRunXml(
              el(textTag, { 'xml:space': 'preserve' }, textValue),
              inline.marks,
              look,
              hyperlink,
              paragraphStyle,
              inline.reviewRun,
              inline.previousMarks
            )
          );
          break;
        }
        case 'lineBreak': {
          out.push(
            buildRunXml(
              el('w:br'),
              undefined,
              scope.runLook,
              hyperlink,
              paragraphStyle,
              inline.reviewRun
            )
          );
          break;
        }
        case 'inlineEquation': {
          if (
            inline.previousOmml &&
            inline.reviewRun?.format &&
            !inline.reviewRun.deletion &&
            inline.reviewRun.insertionsOuterFirst.length === 0
          ) {
            out.push(
              el('w:del', revisionAttrs(inline.reviewRun.format), [
                raw(inline.previousOmml),
              ]),
              el('w:ins', revisionAttrs(inline.reviewRun.format), [
                raw(inline.omml),
              ])
            );
            break;
          }
          const omml = raw(inline.omml);

          out.push(wrapReviewRun(omml, inline.reviewRun));
          break;
        }
        case 'inlineImage': {
          const drawing = buildDrawingXml(
            inline.image,
            scope.relTarget,
            scope.maximumWidth,
            inline.widthPx,
            inline.heightPx,
            inline.alt
          );

          out.push(
            buildRunXml(
              drawing,
              undefined,
              undefined,
              hyperlink,
              paragraphStyle,
              inline.reviewRun
            )
          );
          break;
        }
        case 'link': {
          const makeHyperlink = (
            targetKind: 'bookmark' | 'external',
            target: string,
            linkChildren: readonly XmlChild[]
          ): XmlRaw => {
            if (targetKind === 'bookmark') {
              const anchor = resolveBookmarkTarget(target)?.name ?? target;

              return el('w:hyperlink', { 'w:anchor': anchor }, linkChildren);
            }
            const relId = addRel(
              scope.relTarget,
              NS.hyperlinks,
              target,
              'External'
            );

            return el('w:hyperlink', { 'r:id': relId }, linkChildren);
          };

          if (inline.linkRevision) {
            const linkRev = inline.linkRevision;
            const nonCommentChildren = inline.children.filter(
              (c) =>
                c.kind !== 'commentRangeStart' && c.kind !== 'commentRangeEnd'
            );
            const revAttrs = revisionAttrs(linkRev.revision);

            if (linkRev.kind === 'wrap') {
              const delPlain = buildInlinesXml(
                nonCommentChildren,
                scope,
                paragraphStyle,
                preserveWhitespace,
                false,
                true
              );
              const insChildren = buildInlinesXml(
                inline.children,
                scope,
                paragraphStyle,
                preserveWhitespace,
                true,
                inDeletion
              );

              out.push(
                el('w:del', revAttrs, delPlain),
                el('w:ins', revAttrs, [
                  makeHyperlink(inline.targetKind, inline.target, insChildren),
                ])
              );
              break;
            }
            if (linkRev.kind === 'unwrap') {
              const delChildren = buildInlinesXml(
                nonCommentChildren,
                scope,
                paragraphStyle,
                preserveWhitespace,
                true,
                true
              );
              const insPlain = buildInlinesXml(
                inline.children,
                scope,
                paragraphStyle,
                preserveWhitespace,
                false,
                inDeletion
              );

              out.push(
                el('w:del', revAttrs, [
                  makeHyperlink(inline.targetKind, inline.target, delChildren),
                ]),
                el('w:ins', revAttrs, insPlain)
              );
              break;
            }
            if (linkRev.kind === 'urlChange') {
              const delChildren = buildInlinesXml(
                nonCommentChildren,
                scope,
                paragraphStyle,
                preserveWhitespace,
                true,
                true
              );
              const insChildren = buildInlinesXml(
                inline.children,
                scope,
                paragraphStyle,
                preserveWhitespace,
                true,
                inDeletion
              );

              out.push(
                el('w:del', revAttrs, [
                  makeHyperlink(
                    linkRev.previousTargetKind,
                    linkRev.previousTarget,
                    delChildren
                  ),
                ]),
                el('w:ins', revAttrs, [
                  makeHyperlink(inline.targetKind, inline.target, insChildren),
                ])
              );
            }
            break;
          }

          const children = buildInlinesXml(
            inline.children,
            scope,
            paragraphStyle,
            preserveWhitespace,
            true,
            inDeletion
          );

          out.push(makeHyperlink(inline.targetKind, inline.target, children));
          break;
        }
        case 'footnoteReference': {
          const refRun = el('w:r', undefined, [
            el('w:rPr', undefined, [
              el('w:rStyle', { 'w:val': 'FootnoteReference' }),
            ]),
            el('w:footnoteReference', { 'w:id': inline.id }),
          ]);

          out.push(wrapReviewRun(refRun, inline.reviewRun));
          break;
        }
        case 'wordField': {
          const isDeletedField = Boolean(
            inDeletion || inline.reviewRun?.deletion
          );
          const textTag = isDeletedField ? 'w:delText' : 'w:t';
          const textNode =
            inline.text.length > 0
              ? el('w:r', undefined, [
                  el(
                    textTag,
                    inline.text.startsWith(' ') || inline.text.endsWith(' ')
                      ? { 'xml:space': 'preserve' }
                      : undefined,
                    [inline.text]
                  ),
                ])
              : null;

          const resolvedInstruction = resolveWordFieldInstruction(
            inline.instruction
          );

          if (isAllowedDynamicWordFieldInstruction(resolvedInstruction)) {
            if (isDeletedField) {
              const complexDeletedField = raw(
                [
                  el('w:r', undefined, [
                    el('w:fldChar', { 'w:fldCharType': 'begin' }),
                  ]),
                  el('w:r', undefined, [
                    el('w:delInstrText', { 'xml:space': 'preserve' }, [
                      ` ${resolvedInstruction} `,
                    ]),
                  ]),
                  el('w:r', undefined, [
                    el('w:fldChar', { 'w:fldCharType': 'separate' }),
                  ]),
                  ...(textNode ? [textNode] : []),
                  el('w:r', undefined, [
                    el('w:fldChar', { 'w:fldCharType': 'end' }),
                  ]),
                ]
                  .map((part) => part.xml)
                  .join('')
              );

              out.push(wrapReviewRun(complexDeletedField, inline.reviewRun));
            } else {
              const fieldXml = el(
                'w:fldSimple',
                { 'w:instr': ` ${resolvedInstruction} ` },
                [textNode]
              );

              out.push(wrapReviewRun(fieldXml, inline.reviewRun));
            }
          } else {
            out.push(wrapReviewRun(textNode ?? el('w:r'), inline.reviewRun));
          }
          break;
        }
        case 'mention': {
          const isDeletedMention = Boolean(
            inDeletion || inline.reviewRun?.deletion
          );
          const mentionText = `@${inline.label ?? inline.ref}`;
          const mentionRun = el('w:r', undefined, [
            el(
              isDeletedMention ? 'w:delText' : 'w:t',
              mentionText.startsWith(' ') || mentionText.endsWith(' ')
                ? { 'xml:space': 'preserve' }
                : undefined,
              [mentionText]
            ),
          ]);

          if (scope.relTarget === 'comments') {
            const atIdx = inline.ref.indexOf('@');
            const encodedRef =
              atIdx > 0 &&
              atIdx < inline.ref.length - 1 &&
              !inline.ref.includes('@', atIdx + 1)
                ? `${encodeURIComponent(inline.ref.slice(0, atIdx))}@${encodeURIComponent(inline.ref.slice(atIdx + 1))}`
                : encodeURIComponent(inline.ref);
            const relId = addRel(
              'comments',
              NS.hyperlinks,
              `mailto:${encodedRef}`,
              'External'
            );

            out.push(
              el('w:hyperlink', { 'r:id': relId }, [
                wrapReviewRun(mentionRun, inline.reviewRun),
              ])
            );
            break;
          }

          const mentionSdt = el('w:sdt', undefined, [
            el('w:sdtPr', undefined, [
              el('w:tag', {
                'w:val': `editor:mention:${encodeURIComponent(inline.ref)}`,
              }),
            ]),
            el('w:sdtContent', undefined, [
              wrapReviewRun(mentionRun, inline.reviewRun),
            ]),
          ]);

          out.push(mentionSdt);
          break;
        }
        case 'commentRangeStart': {
          out.push(el('w:commentRangeStart', { 'w:id': inline.id }));
          break;
        }
        case 'commentRangeEnd': {
          out.push(
            el('w:commentRangeEnd', { 'w:id': inline.id }),
            el('w:r', undefined, [
              el('w:rPr', undefined, [
                el('w:rStyle', { 'w:val': 'CommentReference' }),
              ]),
              el('w:commentReference', { 'w:id': inline.id }),
            ])
          );
          break;
        }
        case 'bookmarkStart': {
          out.push(
            el('w:bookmarkStart', {
              'w:id': getReviewBookmarkId(inline.name),
              'w:name': inline.name,
            })
          );
          break;
        }
        case 'bookmarkEnd': {
          out.push(
            el('w:bookmarkEnd', { 'w:id': getReviewBookmarkId(inline.name) })
          );
          break;
        }
      }
    }

    return out;
  };

  const paragraphStylePresetOf = (
    block: CompiledParagraph,
    isTaskChecked: boolean
  ): DocxParagraphStyle | undefined => {
    if (block.isCodeBlock) return styles?.codeBlock;
    if (block.style === 'Quote') return styles?.blockquote;
    if (block.style?.startsWith('Heading')) {
      const level = Number(block.style.slice(7)) as 1 | 2 | 3 | 4 | 5 | 6;
      const headingPreset = styles?.headings?.[level];

      if (isTaskChecked && styles?.taskChecked) {
        return {
          ...headingPreset,
          ...styles.taskChecked,
          run: { ...headingPreset?.run, ...styles.taskChecked.run },
        };
      }

      return headingPreset;
    }
    if (isTaskChecked && styles?.taskChecked) {
      return { ...styles.body, ...styles.taskChecked };
    }

    return styles?.body;
  };

  const buildParagraphXml = (
    block: CompiledParagraph,
    scope: ScopeContext,
    listPlacement?: Readonly<{ level: number; numberingId: number }>,
    extraReviewStarts?: readonly string[],
    extraReviewEnds?: readonly string[],
    leadingRuns?: readonly XmlRaw[],
    paragraphMarkReviewRun?: ReviewRun,
    trailingRuns?: readonly XmlRaw[]
  ): XmlRaw => {
    const isTaskChecked =
      block.isCheckedTaskContinuation === true ||
      (block.listItem?.marker.kind === 'task' && block.listItem.marker.checked);
    const preset = paragraphStylePresetOf(block, isTaskChecked);
    const effectiveStyle =
      block.style ??
      (block.isCodeBlock ? 'HTMLPreformatted' : scope.paragraphStyle);
    const effectiveAlign = block.align ?? scope.align ?? preset?.align;
    const effectiveLineHeight =
      block.lineHeight ??
      scope.lineHeight ??
      (preset === styles?.body ? undefined : preset?.lineHeight);
    const wordAlign = effectiveAlign
      ? LTR_ALIGNMENTS.get(effectiveAlign)
      : undefined;

    const pPrChildren: XmlChild[] = [];

    if (effectiveStyle && effectiveStyle !== 'Normal') {
      pPrChildren.push(el('w:pStyle', { 'w:val': effectiveStyle }));
    }
    if (block.keepNext === true) {
      pPrChildren.push(el('w:keepNext'));
    } else if (block.keepNext === false) {
      pPrChildren.push(el('w:keepNext', { 'w:val': '0' }));
    }
    if (block.keepLines === true) {
      pPrChildren.push(el('w:keepLines'));
    } else if (block.keepLines === false) {
      pPrChildren.push(el('w:keepLines', { 'w:val': '0' }));
    }
    if (block.pageBreakBefore) {
      pPrChildren.push(el('w:pageBreakBefore'));
    }
    if (block.widowControl === true) {
      pPrChildren.push(el('w:widowControl'));
    } else if (block.widowControl === false) {
      pPrChildren.push(el('w:widowControl', { 'w:val': '0' }));
    }
    if (listPlacement) {
      pPrChildren.push(
        el('w:numPr', undefined, [
          el('w:ilvl', { 'w:val': listPlacement.level }),
          el('w:numId', { 'w:val': listPlacement.numberingId }),
        ])
      );
    }

    const codeBg = block.isCodeBlock
      ? parseCssColorToHex(styles?.codeBlock?.backgroundColor)
      : undefined;

    if (codeBg) {
      pPrChildren.push(
        el('w:pBdr', undefined, [
          el('w:top', {
            'w:color': 'FFFFFF',
            'w:space': '3',
            'w:sz': '0',
            'w:val': 'single',
          }),
          el('w:left', {
            'w:color': 'FFFFFF',
            'w:space': '3',
            'w:sz': '0',
            'w:val': 'single',
          }),
          el('w:bottom', {
            'w:color': 'FFFFFF',
            'w:space': '3',
            'w:sz': '0',
            'w:val': 'single',
          }),
          el('w:right', {
            'w:color': 'FFFFFF',
            'w:space': '3',
            'w:sz': '0',
            'w:val': 'single',
          }),
        ]),
        el('w:shd', { 'w:fill': codeBg, 'w:val': 'clear' })
      );
    }
    if (block.tabStops && block.tabStops.length > 0) {
      pPrChildren.push(
        el(
          'w:tabs',
          undefined,
          block.tabStops.map((stop) =>
            el('w:tab', {
              'w:val': stop.alignment,
              'w:pos': pixelToTwip(stop.positionPx),
            })
          )
        )
      );
    }

    const beforeSpacing =
      typeof block.spaceBeforePx === 'number' &&
      Number.isFinite(block.spaceBeforePx) &&
      block.spaceBeforePx >= 0
        ? pixelToTwip(block.spaceBeforePx)
        : preset !== styles?.body &&
            preset?.marginTopPt !== undefined &&
            preset.marginTopPt >= 0 &&
            effectiveStyle !== 'Quote' &&
            !effectiveStyle?.startsWith('Heading')
          ? pointToTwip(preset.marginTopPt)
          : undefined;
    const afterSpacing =
      typeof block.spaceAfterPx === 'number' &&
      Number.isFinite(block.spaceAfterPx) &&
      block.spaceAfterPx >= 0
        ? pixelToTwip(block.spaceAfterPx)
        : preset !== styles?.body &&
            preset?.marginBottomPt !== undefined &&
            preset.marginBottomPt >= 0 &&
            effectiveStyle !== 'Quote' &&
            !effectiveStyle?.startsWith('Heading')
          ? pointToTwip(preset.marginBottomPt)
          : undefined;
    const lineSpacing =
      typeof effectiveLineHeight === 'number' &&
      Number.isFinite(effectiveLineHeight) &&
      effectiveLineHeight > 0
        ? Math.round(effectiveLineHeight * 240)
        : undefined;

    if (
      lineSpacing !== undefined ||
      beforeSpacing !== undefined ||
      afterSpacing !== undefined
    ) {
      pPrChildren.push(
        el('w:spacing', {
          ...(beforeSpacing !== undefined ? { 'w:before': beforeSpacing } : {}),
          ...(afterSpacing !== undefined ? { 'w:after': afterSpacing } : {}),
          ...(lineSpacing !== undefined ? { 'w:line': lineSpacing } : {}),
          'w:lineRule': 'auto',
        })
      );
    }

    const leftIndent =
      !listPlacement &&
      typeof block.indentPx === 'number' &&
      Number.isFinite(block.indentPx) &&
      block.indentPx > 0
        ? pixelToTwip(block.indentPx)
        : undefined;
    const rightIndent =
      typeof block.indentEndPx === 'number' &&
      Number.isFinite(block.indentEndPx) &&
      block.indentEndPx > 0
        ? pixelToTwip(block.indentEndPx)
        : typeof preset?.marginRightPt === 'number' &&
            Number.isFinite(preset.marginRightPt) &&
            preset.marginRightPt > 0
          ? pointToTwip(preset.marginRightPt)
          : undefined;
    const rawTextIndent = preset?.textIndentPt ?? styles?.body?.textIndentPt;
    const firstLineIndent = !listPlacement
      ? typeof block.firstLineIndentPx === 'number' &&
        Number.isFinite(block.firstLineIndentPx) &&
        block.firstLineIndentPx !== 0
        ? pixelToTwip(block.firstLineIndentPx)
        : typeof rawTextIndent === 'number' &&
            Number.isFinite(rawTextIndent) &&
            rawTextIndent !== 0
          ? pointToTwip(rawTextIndent)
          : undefined
      : undefined;

    if (
      leftIndent !== undefined ||
      rightIndent !== undefined ||
      firstLineIndent !== undefined
    ) {
      pPrChildren.push(
        el('w:ind', {
          ...(firstLineIndent !== undefined && firstLineIndent > 0
            ? { 'w:firstLine': firstLineIndent }
            : {}),
          ...(firstLineIndent !== undefined && firstLineIndent < 0
            ? { 'w:hanging': Math.abs(firstLineIndent) }
            : {}),
          ...(leftIndent !== undefined ? { 'w:left': leftIndent } : {}),
          ...(rightIndent !== undefined ? { 'w:right': rightIndent } : {}),
        })
      );
    }

    if (wordAlign) {
      pPrChildren.push(el('w:jc', { 'w:val': wordAlign }));
    }

    const paraMarkRun = paragraphMarkReviewRun ?? block.reviewRun;

    if (block.paragraphBreakRevision) {
      pPrChildren.push(
        el('w:rPr', undefined, [
          el(
            block.paragraphBreakRevision.kind === 'del' ? 'w:del' : 'w:ins',
            revisionAttrs(block.paragraphBreakRevision.revision)
          ),
        ])
      );
    } else if (
      paraMarkRun &&
      (paraMarkRun.insertionsOuterFirst.length > 0 || paraMarkRun.deletion)
    ) {
      const paraIns = paraMarkRun.insertionsOuterFirst.at(-1);

      pPrChildren.push(
        el('w:rPr', undefined, [
          ...(paraIns ? [el('w:ins', revisionAttrs(paraIns))] : []),
          ...(paraMarkRun.deletion
            ? [el('w:del', revisionAttrs(paraMarkRun.deletion))]
            : []),
        ])
      );
    }

    if (block.structureRevision) {
      const prevListPlacement = block.previousListItem
        ? block.listItem && dequal(block.previousListItem, block.listItem)
          ? listPlacement
          : numbering.allocateStatic(block.previousListItem)
        : undefined;
      const prevLineSpacing =
        typeof block.previousLineHeight === 'number' &&
        Number.isFinite(block.previousLineHeight) &&
        block.previousLineHeight > 0
          ? Math.round(block.previousLineHeight * 240)
          : undefined;
      const prevLeftIndent =
        !prevListPlacement &&
        typeof block.previousIndentPx === 'number' &&
        Number.isFinite(block.previousIndentPx) &&
        block.previousIndentPx > 0
          ? pixelToTwip(block.previousIndentPx)
          : undefined;
      const prevWordAlign = block.previousAlign
        ? LTR_ALIGNMENTS.get(block.previousAlign)
        : undefined;

      const prevBeforeSpacing =
        typeof block.previousSpaceBeforePx === 'number' &&
        Number.isFinite(block.previousSpaceBeforePx) &&
        block.previousSpaceBeforePx >= 0
          ? pixelToTwip(block.previousSpaceBeforePx)
          : undefined;
      const prevAfterSpacing =
        typeof block.previousSpaceAfterPx === 'number' &&
        Number.isFinite(block.previousSpaceAfterPx) &&
        block.previousSpaceAfterPx >= 0
          ? pixelToTwip(block.previousSpaceAfterPx)
          : undefined;
      const prevRightIndent =
        typeof block.previousIndentEndPx === 'number' &&
        Number.isFinite(block.previousIndentEndPx) &&
        block.previousIndentEndPx > 0
          ? pixelToTwip(block.previousIndentEndPx)
          : undefined;
      const prevFirstLineIndent =
        !prevListPlacement &&
        typeof block.previousFirstLineIndentPx === 'number' &&
        Number.isFinite(block.previousFirstLineIndentPx) &&
        block.previousFirstLineIndentPx !== 0
          ? pixelToTwip(block.previousFirstLineIndentPx)
          : undefined;

      pPrChildren.push(
        el('w:pPrChange', revisionAttrs(block.structureRevision), [
          el('w:pPr', undefined, [
            block.previousStyle && block.previousStyle !== 'Normal'
              ? el('w:pStyle', { 'w:val': block.previousStyle })
              : null,
            prevListPlacement
              ? el('w:numPr', undefined, [
                  el('w:ilvl', { 'w:val': prevListPlacement.level }),
                  el('w:numId', { 'w:val': prevListPlacement.numberingId }),
                ])
              : null,
            prevLineSpacing !== undefined ||
            prevBeforeSpacing !== undefined ||
            prevAfterSpacing !== undefined
              ? el('w:spacing', {
                  ...(prevBeforeSpacing !== undefined
                    ? { 'w:before': prevBeforeSpacing }
                    : {}),
                  ...(prevAfterSpacing !== undefined
                    ? { 'w:after': prevAfterSpacing }
                    : {}),
                  ...(prevLineSpacing !== undefined
                    ? { 'w:line': prevLineSpacing }
                    : {}),
                  'w:lineRule': 'auto',
                })
              : null,
            prevLeftIndent !== undefined ||
            prevRightIndent !== undefined ||
            prevFirstLineIndent !== undefined
              ? el('w:ind', {
                  ...(prevFirstLineIndent !== undefined &&
                  prevFirstLineIndent > 0
                    ? { 'w:firstLine': prevFirstLineIndent }
                    : {}),
                  ...(prevFirstLineIndent !== undefined &&
                  prevFirstLineIndent < 0
                    ? { 'w:hanging': Math.abs(prevFirstLineIndent) }
                    : {}),
                  ...(prevLeftIndent !== undefined
                    ? { 'w:left': prevLeftIndent }
                    : {}),
                  ...(prevRightIndent !== undefined
                    ? { 'w:right': prevRightIndent }
                    : {}),
                })
              : null,
            prevWordAlign ? el('w:jc', { 'w:val': prevWordAlign }) : null,
          ]),
        ])
      );
    }

    const presetRunLook: DocxRunStyle | undefined =
      effectiveStyle === 'Quote' || effectiveStyle?.startsWith('Heading')
        ? undefined
        : preset === styles?.body && preset?.run
          ? (() => {
              const {
                fontFamily: _bodyFont,
                fontSizePt: _bodySize,
                ...rest
              } = preset.run;

              return Object.keys(rest).length > 0 ? rest : undefined;
            })()
          : preset?.run;
    const effectiveRunLook = mergeRunStyles(scope.runLook, presetRunLook);
    const runScope: ScopeContext = {
      ...scope,
      runLook: effectiveRunLook,
    };

    const candidateHeadingBookmark = block.bookmark
      ? opaqueBookmarks.get(block.bookmark)
      : undefined;
    const headingBookmark =
      candidateHeadingBookmark &&
      !emittedBookmarkIds.has(candidateHeadingBookmark.id)
        ? candidateHeadingBookmark
        : undefined;

    if (headingBookmark) {
      emittedBookmarkIds.add(headingBookmark.id);
    }

    const candidateUserBookmark = block.namedBookmark
      ? namedBookmarksByLower.get(block.namedBookmark.toLowerCase())
      : undefined;
    const userBookmark =
      candidateUserBookmark &&
      candidateUserBookmark.name === block.namedBookmark &&
      !emittedBookmarkIds.has(candidateUserBookmark.id)
        ? candidateUserBookmark
        : undefined;

    if (userBookmark) {
      emittedBookmarkIds.add(userBookmark.id);
    }
    const reviewStarts = [
      ...(extraReviewStarts ?? []),
      ...(block.reviewBlockStart ?? []),
    ];
    const reviewEnds = [
      ...(block.reviewBlockEnd ?? []),
      ...(extraReviewEnds ?? []),
    ];

    const children: XmlChild[] = [
      pPrChildren.length > 0 ? el('w:pPr', undefined, pPrChildren) : null,
      ...reviewStarts.map((name) =>
        el('w:bookmarkStart', {
          'w:id': getReviewBookmarkId(name),
          'w:name': name,
        })
      ),
      headingBookmark
        ? el('w:bookmarkStart', {
            'w:id': headingBookmark.id,
            'w:name': headingBookmark.name,
          })
        : null,
      userBookmark
        ? el('w:bookmarkStart', {
            'w:id': userBookmark.id,
            'w:name': userBookmark.name,
          })
        : null,
      ...(leadingRuns ?? []),
      ...buildInlinesXml(
        block.children,
        runScope,
        effectiveStyle,
        block.preserveWhitespace === true,
        false
      ),
      ...(trailingRuns ?? []),
      userBookmark ? el('w:bookmarkEnd', { 'w:id': userBookmark.id }) : null,
      headingBookmark
        ? el('w:bookmarkEnd', { 'w:id': headingBookmark.id })
        : null,
      ...reviewEnds.map((name) =>
        el('w:bookmarkEnd', { 'w:id': getReviewBookmarkId(name) })
      ),
    ];

    return el('w:p', undefined, children);
  };

  const buildBorderEdgeXml = (
    side: string,
    border: DocxBorder | undefined,
    fallbackColor: string,
    fallbackSizeEighths: number
  ): XmlRaw | null => {
    if (!border) return null;
    if (border.style === 'none' || border.sizePt === 0) {
      return el(`w:${side}`, { 'w:val': 'nil' });
    }
    const size =
      border.sizePt !== undefined
        ? Math.max(2, pointToEighthPt(border.sizePt))
        : fallbackSizeEighths;

    if (size <= 0) return el(`w:${side}`, { 'w:val': 'nil' });
    const color = parseCssColorToHex(border.color) ?? fallbackColor;
    const style = border.style ?? 'single';

    return el(`w:${side}`, {
      'w:color': color,
      'w:space': '0',
      'w:sz': size,
      'w:val': style,
    });
  };

  const scaleColumnWidthsTwips = (
    rawTwips: readonly number[],
    maximumWidth: number
  ): number[] => {
    const count = rawTwips.length;

    if (count === 0) return [];
    const floor = Math.min(
      MIN_NARROWED_WIDTH,
      Math.max(1, Math.floor(maximumWidth / count))
    );
    const result = new Array<number>(count).fill(0);
    const locked = new Array<boolean>(count).fill(false);
    let remainingBudget = maximumWidth;

    while (true) {
      let unlockedRawSum = 0;

      for (let i = 0; i < count; i += 1) {
        if (!locked[i]) unlockedRawSum += rawTwips[i];
      }
      if (unlockedRawSum <= 0) break;

      const passBudget = remainingBudget;
      let newlyLockedCount = 0;

      for (let i = 0; i < count; i += 1) {
        if (locked[i]) continue;
        const share = (rawTwips[i] / unlockedRawSum) * passBudget;

        if (share <= floor) {
          result[i] = floor;
          locked[i] = true;
          newlyLockedCount += 1;
        }
      }

      if (newlyLockedCount > 0) {
        remainingBudget -= newlyLockedCount * floor;
        continue;
      }

      {
        let allocated = 0;
        let largestUnlocked = -1;

        for (let i = 0; i < count; i += 1) {
          if (locked[i]) continue;
          const exact = (rawTwips[i] / unlockedRawSum) * remainingBudget;
          const floored = Math.max(floor, Math.floor(exact));

          result[i] = floored;
          allocated += floored;
          if (
            largestUnlocked === -1 ||
            rawTwips[i] > rawTwips[largestUnlocked]
          ) {
            largestUnlocked = i;
          }
        }
        let excess = allocated - remainingBudget;

        if (excess > 0 && largestUnlocked >= 0) {
          result[largestUnlocked] = Math.max(
            floor,
            result[largestUnlocked] - excess
          );
          excess = result.reduce((sum, w) => sum + w, 0) - maximumWidth;
        }
        if (excess > 0) {
          for (let i = 0; i < count && excess > 0; i += 1) {
            const reducible = Math.max(0, result[i] - floor);
            const delta = Math.min(reducible, excess);

            result[i] -= delta;
            excess -= delta;
          }
        }
        break;
      }
    }

    return result;
  };

  const buildTableXml = (
    table: CompiledTable,
    scope: ScopeContext,
    reviewStarts?: readonly string[],
    reviewEnds?: readonly string[]
  ): XmlRaw => {
    const borderless = table.borders === 'none';
    const calloutVariantStyle =
      table.isCallout &&
      table.calloutVariant &&
      styles?.callout?.variants &&
      Object.hasOwn(styles.callout.variants, table.calloutVariant)
        ? styles.callout.variants[table.calloutVariant]
        : undefined;
    const calloutVariantBorderHex = parseCssColorToHex(
      calloutVariantStyle?.borderColor
    );
    const defaultBorderColor =
      parseCssColorToHex(styles?.table?.borderColor) ?? '000000';
    const cellMargin =
      typeof styles?.table?.cellPaddingPt === 'number' &&
      Number.isFinite(styles.table.cellPaddingPt) &&
      styles.table.cellPaddingPt >= 0
        ? pointToTwip(styles.table.cellPaddingPt)
        : TABLE_CELL_MARGIN;

    // Determine column count and grid widths
    let numCols = table.columnWidthsPx?.length ?? 0;

    for (const row of table.rows) {
      let rowCols = 0;

      for (const cell of row.cells) {
        rowCols += Math.max(1, cell.colSpan ?? 1);
      }
      if (rowCols > numCols) numCols = rowCols;
    }
    numCols = Math.max(1, numCols);

    let colWidthsTwips: number[];
    let widthScale = 1;

    if (
      table.columnWidthsPx &&
      table.columnWidthsPx.length === numCols &&
      table.columnWidthsPx.every((w) => Number.isFinite(w) && w > 0)
    ) {
      const rawTwips = table.columnWidthsPx.map(pixelToTwip);
      const totalRaw = rawTwips.reduce((sum, w) => sum + w, 0);

      if (totalRaw > scope.maximumWidth || table.isCallout) {
        colWidthsTwips = scaleColumnWidthsTwips(rawTwips, scope.maximumWidth);
        widthScale =
          totalRaw > 0
            ? colWidthsTwips.reduce((sum, w) => sum + w, 0) / totalRaw
            : 1;
      } else {
        colWidthsTwips = rawTwips;
      }
    } else {
      const equal = Math.max(1, Math.floor(scope.maximumWidth / numCols));

      colWidthsTwips = Array.from({ length: numCols }, () => equal);
    }

    const totalTableWidth = colWidthsTwips.reduce((sum, w) => sum + w, 0);
    const styleHeaderBgHex = table.isCallout
      ? undefined
      : parseCssColorToHex(styles?.table?.header?.backgroundColor);
    const tableHeaderStyleId =
      styleHeaderBgHex !== undefined &&
      table.rows[0]?.header === true &&
      table.rows[0].cells.some(
        (cell) => !parseCssColorToHex(cell.backgroundColor)
      )
        ? wordStyles.tableHeaderStyle(styleHeaderBgHex)
        : undefined;
    const buildTblPrBase = (
      tblWidth: number,
      marginLeftPx: number | undefined
    ): XmlChild[] => [
      tableHeaderStyleId
        ? el('w:tblStyle', { 'w:val': tableHeaderStyleId })
        : null,
      el('w:tblW', { 'w:w': tblWidth, 'w:type': 'dxa' }),
      el('w:jc', { 'w:val': 'center' }),
      el('w:tblCellSpacing', { 'w:type': 'dxa', 'w:w': '0' }),
      marginLeftPx !== undefined && marginLeftPx > 0
        ? el('w:tblInd', {
            'w:w': pixelToTwip(marginLeftPx),
            'w:type': 'dxa',
          })
        : null,
      borderless
        ? el('w:tblBorders', undefined, [
            el('w:top', {
              'w:color': 'auto',
              'w:space': '0',
              'w:sz': '0',
              'w:val': 'none',
            }),
            el('w:left', {
              'w:color': 'auto',
              'w:space': '0',
              'w:sz': '0',
              'w:val': 'none',
            }),
            el('w:bottom', {
              'w:color': 'auto',
              'w:space': '0',
              'w:sz': '0',
              'w:val': 'none',
            }),
            el('w:right', {
              'w:color': 'auto',
              'w:space': '0',
              'w:sz': '0',
              'w:val': 'none',
            }),
            el('w:insideH', {
              'w:color': 'auto',
              'w:space': '0',
              'w:sz': '0',
              'w:val': 'none',
            }),
            el('w:insideV', {
              'w:color': 'auto',
              'w:space': '0',
              'w:sz': '0',
              'w:val': 'none',
            }),
          ])
        : el('w:tblBorders', undefined, [
            el('w:top', {
              'w:color': defaultBorderColor,
              'w:space': '0',
              'w:sz': '2',
              'w:val': 'single',
            }),
            el('w:left', {
              'w:color': defaultBorderColor,
              'w:space': '0',
              'w:sz': '2',
              'w:val': 'single',
            }),
            el('w:bottom', {
              'w:color': defaultBorderColor,
              'w:space': '0',
              'w:sz': '2',
              'w:val': 'single',
            }),
            el('w:right', {
              'w:color': defaultBorderColor,
              'w:space': '0',
              'w:sz': '2',
              'w:val': 'single',
            }),
            el('w:insideH', {
              'w:color': defaultBorderColor,
              'w:space': '0',
              'w:sz': '2',
              'w:val': 'single',
            }),
            el('w:insideV', {
              'w:color': defaultBorderColor,
              'w:space': '0',
              'w:sz': '2',
              'w:val': 'single',
            }),
          ]),
      el('w:tblCellMar', undefined, [
        el('w:top', { 'w:type': 'dxa', 'w:w': Math.round(cellMargin / 2) }),
        el('w:left', { 'w:type': 'dxa', 'w:w': cellMargin }),
        el('w:bottom', { 'w:type': 'dxa', 'w:w': Math.round(cellMargin / 2) }),
        el('w:right', { 'w:type': 'dxa', 'w:w': cellMargin }),
      ]),
      tableHeaderStyleId
        ? el('w:tblLook', {
            'w:firstColumn': '0',
            'w:firstRow': '1',
            'w:lastColumn': '0',
            'w:lastRow': '0',
            'w:noHBand': '1',
            'w:noVBand': '1',
          })
        : null,
    ];

    const firstRowCellRevisions = table.rows[0]?.cells ?? [];
    const firstColumnRevision = firstRowCellRevisions.find(
      (cell) => cell.cellRevision !== undefined
    )?.cellRevision?.revision;

    let tblPrChangeEl: XmlChild = null;

    if (table.propertyRevision) {
      let prevTotalWidth = totalTableWidth;

      if (
        table.propertyRevision.acceptedWidthsPx &&
        table.propertyRevision.acceptedWidthsPx.length > 0
      ) {
        const rawPrevTwips =
          table.propertyRevision.acceptedWidthsPx.map(pixelToTwip);
        const rawPrevTotal = rawPrevTwips.reduce((sum, w) => sum + w, 0);
        const scaledPrevTwips =
          rawPrevTotal > scope.maximumWidth || table.isCallout
            ? scaleColumnWidthsTwips(rawPrevTwips, scope.maximumWidth)
            : rawPrevTwips;

        prevTotalWidth = scaledPrevTwips.reduce((sum, w) => sum + w, 0);
      } else if (table.gridRevision && !firstColumnRevision) {
        prevTotalWidth =
          Math.max(1, Math.floor(scope.maximumWidth / numCols)) * numCols;
      }
      tblPrChangeEl = el(
        'w:tblPrChange',
        revisionAttrs(table.propertyRevision.revision),
        [
          el(
            'w:tblPr',
            undefined,
            buildTblPrBase(
              prevTotalWidth,
              table.propertyRevision.acceptedMarginLeftPx
            )
          ),
        ]
      );
    }

    const tblPrChildren: XmlChild[] = [
      ...buildTblPrBase(totalTableWidth, table.marginLeftPx),
      tblPrChangeEl,
    ];

    const gridChangeRevision =
      table.gridRevision?.revision ?? firstColumnRevision;
    let tblGridChangeEl: XmlChild = null;

    if (gridChangeRevision) {
      const equalColWidth = Math.max(
        1,
        Math.floor(scope.maximumWidth / numCols)
      );
      const acceptedColWidthsTwips =
        table.gridRevision?.acceptedWidthsPx &&
        table.gridRevision.acceptedWidthsPx.length > 0
          ? table.gridRevision.acceptedWidthsPx.map((w) =>
              Math.max(1, Math.round(pixelToTwip(w) * widthScale))
            )
          : firstColumnRevision
            ? colWidthsTwips.filter(
                (_w, idx) =>
                  firstRowCellRevisions[idx]?.cellRevision?.kind !== 'ins'
              )
            : Array.from({ length: numCols }, () => equalColWidth);

      if (acceptedColWidthsTwips.length > 0) {
        // ECMA-376 CT_TblGridChange extends CT_Markup (only w:id, no w:author/w:date).
        tblGridChangeEl = el(
          'w:tblGridChange',
          { 'w:id': gridChangeRevision.id + revisionIdOffset },
          [
            el(
              'w:tblGrid',
              undefined,
              acceptedColWidthsTwips.map((w) => el('w:gridCol', { 'w:w': w }))
            ),
          ]
        );
      }
    }

    const tblGrid = el('w:tblGrid', undefined, [
      ...colWidthsTwips.map((w) => el('w:gridCol', { 'w:w': w })),
      tblGridChangeEl,
    ]);

    const rowSpanMap = new Map<number, TableRowSpanState>();
    const emitEmptyCell = (
      colSpan: number,
      vMergeContinue: boolean,
      widthTwips: number | undefined
    ): XmlRaw =>
      el('w:tc', undefined, [
        el('w:tcPr', undefined, [
          widthTwips !== undefined
            ? el('w:tcW', { 'w:w': widthTwips, 'w:type': 'dxa' })
            : null,
          colSpan > 1 ? el('w:gridSpan', { 'w:val': colSpan }) : null,
          vMergeContinue ? el('w:vMerge', { 'w:val': 'continue' }) : null,
        ]),
        el('w:p'),
      ]);

    const drainRowSpans = (
      colIdx: { index: number },
      targetCells: XmlRaw[]
    ) => {
      let span = rowSpanMap.get(colIdx.index);

      while (span && span.rowSpan > 0) {
        const spanCols = span.colSpan > 1 ? span.colSpan : 1;
        const width = colWidthsTwips
          .slice(colIdx.index, colIdx.index + spanCols)
          .reduce((sum, w) => sum + w, 0);

        targetCells.push(emitEmptyCell(span.colSpan, true, width || undefined));
        if (span.rowSpan - 1 === 0) {
          rowSpanMap.delete(colIdx.index);
        } else {
          rowSpanMap.set(colIdx.index, {
            colSpan: span.colSpan,
            rowSpan: span.rowSpan - 1,
          });
        }
        colIdx.index += spanCols;
        span = rowSpanMap.get(colIdx.index);
      }
    };

    const firstNonEmptyRowIndex = table.rows.findIndex(
      (r) => r.cells.length > 0
    );
    let lastNonEmptyRowIndex = -1;

    for (let i = table.rows.length - 1; i >= 0; i -= 1) {
      if (table.rows[i].cells.length > 0) {
        lastNonEmptyRowIndex = i;
        break;
      }
    }

    const rowXmls: XmlRaw[] = table.rows.map(
      (row: CompiledTableRow, rowIndex) => {
        const colIdx = { index: 0 };
        const cellXmls: XmlRaw[] = [];
        const isFirstRow = rowIndex === firstNonEmptyRowIndex;
        const isLastRow = rowIndex === lastNonEmptyRowIndex;

        row.cells.forEach((cell, cellIndex) => {
          drainRowSpans(colIdx, cellXmls);
          const startCol = colIdx.index;
          const colSpan = Math.max(1, cell.colSpan ?? 1);
          const rowSpan = Math.max(1, cell.rowSpan ?? 1);

          if (rowSpan > 1) {
            rowSpanMap.set(startCol, {
              colSpan: colSpan > 1 ? colSpan : 0,
              rowSpan: rowSpan - 1,
            });
          }

          const spannedGridTwips = colWidthsTwips
            .slice(startCol, startCol + colSpan)
            .reduce((sum, w) => sum + w, 0);
          const cellWidthTwips =
            cell.widthPx !== undefined
              ? widthScale < 1 && spannedGridTwips > 0
                ? Math.min(
                    spannedGridTwips,
                    Math.max(
                      1,
                      Math.round(pixelToTwip(cell.widthPx) * widthScale)
                    )
                  )
                : pixelToTwip(cell.widthPx)
              : spannedGridTwips || Math.round(scope.maximumWidth / numCols);

          const bgHex =
            parseCssColorToHex(cell.backgroundColor) ??
            (table.isCallout
              ? (parseCssColorToHex(calloutVariantStyle?.backgroundColor) ??
                parseCssColorToHex(styles?.callout?.backgroundColor))
              : cell.header && !(isFirstRow && tableHeaderStyleId)
                ? styleHeaderBgHex
                : undefined);

          const cellBorders =
            table.isCallout &&
            calloutVariantBorderHex &&
            cellIndex === 0 &&
            !cell.borders?.left
              ? {
                  ...cell.borders,
                  left: {
                    color: `#${calloutVariantBorderHex}`,
                    sizePt: 3,
                    style: 'single' as const,
                  },
                }
              : cell.borders;

          const borderEdges: XmlChild[] = [];

          if (cellBorders) {
            for (const side of ['top', 'left', 'bottom', 'right'] as const) {
              const edge = buildBorderEdgeXml(
                side,
                cellBorders[side],
                defaultBorderColor,
                6
              );

              if (edge) borderEdges.push(edge);
            }
          }

          const tcWNode =
            cell.widthPct !== undefined &&
            Number.isFinite(cell.widthPct) &&
            cell.widthPct > 0
              ? el('w:tcW', {
                  'w:w': Math.round(cell.widthPct * 50),
                  'w:type': 'pct',
                })
              : el('w:tcW', { 'w:w': cellWidthTwips, 'w:type': 'dxa' });

          let tcPrChangeEl: XmlChild = null;

          if (cell.propertyRevision) {
            const prevBorderEdges: XmlChild[] = [];

            if (cell.propertyRevision.acceptedBorders) {
              for (const side of ['top', 'left', 'bottom', 'right'] as const) {
                const edge = buildBorderEdgeXml(
                  side,
                  cell.propertyRevision.acceptedBorders[side],
                  defaultBorderColor,
                  6
                );

                if (edge) prevBorderEdges.push(edge);
              }
            }
            const prevBgHex =
              parseCssColorToHex(
                cell.propertyRevision.acceptedBackgroundColor
              ) ??
              (cell.header && !(isFirstRow && tableHeaderStyleId)
                ? styleHeaderBgHex
                : undefined);

            tcPrChangeEl = el(
              'w:tcPrChange',
              revisionAttrs(cell.propertyRevision.revision),
              [
                el('w:tcPr', undefined, [
                  tcWNode,
                  colSpan > 1 ? el('w:gridSpan', { 'w:val': colSpan }) : null,
                  rowSpan > 1 ? el('w:vMerge', { 'w:val': 'restart' }) : null,
                  prevBorderEdges.length > 0
                    ? el('w:tcBorders', undefined, prevBorderEdges)
                    : null,
                  prevBgHex
                    ? el('w:shd', { 'w:fill': prevBgHex, 'w:val': 'clear' })
                    : null,
                  cell.propertyRevision.acceptedVerticalAlign
                    ? el('w:vAlign', {
                        'w:val': cell.propertyRevision.acceptedVerticalAlign,
                      })
                    : null,
                ]),
              ]
            );
          }

          const tcPrChildren: XmlChild[] = [
            tcWNode,
            colSpan > 1 ? el('w:gridSpan', { 'w:val': colSpan }) : null,
            rowSpan > 1 ? el('w:vMerge', { 'w:val': 'restart' }) : null,
            borderEdges.length > 0
              ? el('w:tcBorders', undefined, borderEdges)
              : null,
            bgHex ? el('w:shd', { 'w:fill': bgHex, 'w:val': 'clear' }) : null,
            cell.verticalAlign
              ? el('w:vAlign', { 'w:val': cell.verticalAlign })
              : null,
            cell.cellRevision?.kind === 'ins'
              ? el('w:cellIns', revisionAttrs(cell.cellRevision.revision))
              : null,
            cell.cellRevision?.kind === 'del'
              ? el('w:cellDel', revisionAttrs(cell.cellRevision.revision))
              : null,
            tcPrChangeEl,
          ];

          const cellRunLook: DocxRunStyle | undefined = cell.isCalloutIcon
            ? {
                ...(styles?.callout?.iconFontFamily
                  ? { fontFamily: styles.callout.iconFontFamily }
                  : {}),
                ...(styles?.callout?.iconFontSizePt !== undefined
                  ? { fontSizePt: styles.callout.iconFontSizePt }
                  : {}),
              }
            : cell.header
              ? mergeRunStyles(styles?.table?.cell?.run, {
                  bold: true,
                  ...styles?.table?.header,
                })
              : styles?.table?.cell?.run;

          const cellScope: ScopeContext = {
            align: styles?.table?.cell?.align,
            inQuote: false,
            lineHeight: styles?.table?.cell?.lineHeight,
            maximumWidth: narrowedWidth(cellWidthTwips, 2 * cellMargin),
            relTarget: scope.relTarget,
            runLook: cellRunLook,
          };

          const attachStarts =
            isFirstRow && cellIndex === 0 && reviewStarts?.length
              ? reviewStarts
              : undefined;
          const attachEnds =
            isLastRow &&
            cellIndex === row.cells.length - 1 &&
            reviewEnds?.length
              ? reviewEnds
              : undefined;

          let cellBlocks = cell.children;

          if ((attachStarts || attachEnds) && cellBlocks.length > 0) {
            cellBlocks = cellBlocks.map((child, idx) => {
              const addStart = idx === 0 ? attachStarts : undefined;
              const addEnd =
                idx === cellBlocks.length - 1 ? attachEnds : undefined;

              if (!addStart && !addEnd) return child;

              return {
                ...child,
                ...(addStart
                  ? {
                      reviewBlockStart: [
                        ...addStart,
                        ...(child.reviewBlockStart ?? []),
                      ],
                    }
                  : {}),
                ...(addEnd
                  ? {
                      reviewBlockEnd: [
                        ...(child.reviewBlockEnd ?? []),
                        ...addEnd,
                      ],
                    }
                  : {}),
              };
            });
          }

          const renderedChildren = buildBlocksXml(cellBlocks, cellScope);
          const lastRenderedChild = renderedChildren.at(-1);
          const endsWithParagraph =
            lastRenderedChild !== undefined &&
            lastRenderedChild.xml.startsWith('<w:p');

          if (!endsWithParagraph) {
            renderedChildren.push(
              el('w:p', undefined, [
                ...(cellBlocks.length === 0 && attachStarts
                  ? attachStarts.map((name) =>
                      el('w:bookmarkStart', {
                        'w:id': getReviewBookmarkId(name),
                        'w:name': name,
                      })
                    )
                  : []),
                ...(cellBlocks.length === 0 && attachEnds
                  ? attachEnds.map((name) =>
                      el('w:bookmarkEnd', {
                        'w:id': getReviewBookmarkId(name),
                      })
                    )
                  : []),
              ])
            );
          }

          cellXmls.push(
            el('w:tc', undefined, [
              el('w:tcPr', undefined, tcPrChildren),
              ...renderedChildren,
            ])
          );

          colIdx.index += colSpan;
        });

        // Emit trailing continuation cells for pending rowSpans past this row's cells.
        let lastPendingCol = -1;

        for (const [col, state] of rowSpanMap) {
          if (state.rowSpan > 0 && col > lastPendingCol) lastPendingCol = col;
        }
        while (colIdx.index <= lastPendingCol) {
          const before = cellXmls.length;

          drainRowSpans(colIdx, cellXmls);
          if (cellXmls.length === before) {
            cellXmls.push(
              emitEmptyCell(1, false, colWidthsTwips[colIdx.index])
            );
            colIdx.index += 1;
          }
        }

        const trPrChildren: XmlChild[] = [
          row.minHeightPx !== undefined
            ? el('w:trHeight', {
                'w:hRule': 'atLeast',
                'w:val': pixelToTwip(row.minHeightPx),
              })
            : null,
          row.header ? el('w:tblHeader') : null,
          row.rowRevision?.kind === 'ins'
            ? el('w:ins', revisionAttrs(row.rowRevision.revision))
            : null,
          row.rowRevision?.kind === 'del'
            ? el('w:del', revisionAttrs(row.rowRevision.revision))
            : null,
          row.propertyRevision
            ? el('w:trPrChange', revisionAttrs(row.propertyRevision.revision), [
                el('w:trPr', undefined, [
                  row.propertyRevision.acceptedMinHeightPx !== undefined
                    ? el('w:trHeight', {
                        'w:hRule': 'atLeast',
                        'w:val': pixelToTwip(
                          row.propertyRevision.acceptedMinHeightPx
                        ),
                      })
                    : null,
                  row.header ? el('w:tblHeader') : null,
                ]),
              ])
            : null,
        ];

        return el('w:tr', undefined, [
          trPrChildren.some(Boolean)
            ? el('w:trPr', undefined, trPrChildren)
            : null,
          ...cellXmls,
        ]);
      }
    );

    return el('w:tbl', undefined, [
      el('w:tblPr', undefined, tblPrChildren),
      tblGrid,
      ...rowXmls,
    ]);
  };

  const buildBlockCommentMarkers = (
    markers: CompiledBlock['commentMarkers']
  ): Readonly<{ ends: XmlChild[]; starts: XmlChild[] }> => {
    const starts: XmlChild[] = [];
    const ends: XmlChild[] = [];

    for (const marker of markers ?? []) {
      if (marker.kind === 'commentRangeStart') {
        starts.push(el('w:commentRangeStart', { 'w:id': marker.id }));
      } else {
        ends.push(
          el('w:commentRangeEnd', { 'w:id': marker.id }),
          el('w:r', undefined, [
            el('w:rPr', undefined, [
              el('w:rStyle', { 'w:val': 'CommentReference' }),
            ]),
            el('w:commentReference', { 'w:id': marker.id }),
          ])
        );
      }
    }

    return { ends, starts };
  };

  const buildHorizontalRuleXml = ({
    commentMarkers,
    listPlacement,
    reviewBlockEnd,
    reviewBlockStart,
    reviewRun,
  }: Readonly<{
    commentMarkers?: CompiledBlock['commentMarkers'];
    listPlacement?: Readonly<{ level: number; numberingId: number }>;
    reviewBlockEnd?: readonly string[];
    reviewBlockStart?: readonly string[];
    reviewRun?: ReviewRun;
  }>): XmlRaw => {
    const hrColor = parseCssColorToHex(styles?.hr?.borderColor) ?? 'auto';
    const hrBefore =
      styles?.hr?.marginTopPt !== undefined && styles.hr.marginTopPt >= 0
        ? pointToTwip(styles.hr.marginTopPt)
        : undefined;
    const hrAfter =
      styles?.hr?.marginBottomPt !== undefined && styles.hr.marginBottomPt >= 0
        ? pointToTwip(styles.hr.marginBottomPt)
        : undefined;
    const markers = buildBlockCommentMarkers(commentMarkers);

    const hrBorder = el('w:pBdr', undefined, [
      el('w:bottom', {
        'w:color': hrColor,
        'w:space': '1',
        'w:sz': '6',
        'w:val': 'single',
      }),
    ]);
    const isInsertedAndDeletedHr =
      Boolean(reviewRun?.deletion) &&
      (reviewRun?.insertionsOuterFirst.length ?? 0) > 0;
    const isDeletedHr = Boolean(reviewRun?.deletion) && !isInsertedAndDeletedHr;
    const hrLastIns = reviewRun?.insertionsOuterFirst.at(-1);
    const hrRevision =
      reviewRun?.deletion ??
      reviewRun?.insertionsOuterFirst[0] ??
      reviewRun?.format;

    const hrEl = el('w:p', undefined, [
      el('w:pPr', undefined, [
        listPlacement
          ? el('w:numPr', undefined, [
              el('w:ilvl', { 'w:val': listPlacement.level }),
              el('w:numId', { 'w:val': listPlacement.numberingId }),
            ])
          : null,
        isDeletedHr || isInsertedAndDeletedHr ? null : hrBorder,
        hrBefore !== undefined || hrAfter !== undefined
          ? el('w:spacing', {
              ...(hrAfter !== undefined ? { 'w:after': hrAfter } : {}),
              ...(hrBefore !== undefined ? { 'w:before': hrBefore } : {}),
            })
          : null,
        isInsertedAndDeletedHr && reviewRun
          ? el('w:rPr', undefined, [
              ...(hrLastIns ? [el('w:ins', revisionAttrs(hrLastIns))] : []),
              ...(reviewRun.deletion
                ? [el('w:del', revisionAttrs(reviewRun.deletion))]
                : []),
            ])
          : null,
        hrRevision
          ? el('w:pPrChange', revisionAttrs(hrRevision), [
              el(
                'w:pPr',
                undefined,
                isDeletedHr || isInsertedAndDeletedHr ? [hrBorder] : []
              ),
            ])
          : null,
      ]),
      ...(reviewBlockStart ?? []).map((name) =>
        el('w:bookmarkStart', {
          'w:id': getReviewBookmarkId(name),
          'w:name': name,
        })
      ),
      ...markers.starts,
      ...markers.ends,
      ...(reviewBlockEnd ?? []).map((name) =>
        el('w:bookmarkEnd', { 'w:id': getReviewBookmarkId(name) })
      ),
    ]);

    return hrEl;
  };

  const attachReviewRunToCompiledInlines = (
    inlines: readonly CompiledInline[],
    run: ReviewRun | undefined
  ): readonly CompiledInline[] => {
    if (!run) return inlines;

    return inlines.map((inline) => {
      if (inline.kind === 'link') {
        return {
          ...inline,
          children: attachReviewRunToCompiledInlines(inline.children, run),
        };
      }
      if (
        inline.kind === 'text' ||
        inline.kind === 'lineBreak' ||
        inline.kind === 'inlineEquation' ||
        inline.kind === 'inlineImage' ||
        inline.kind === 'footnoteReference' ||
        inline.kind === 'wordField' ||
        inline.kind === 'mention'
      ) {
        return inline.reviewRun ? inline : { ...inline, reviewRun: run };
      }

      return inline;
    });
  };

  const buildBlocksXml = (
    blocks: readonly CompiledBlock[],
    scope: ScopeContext,
    onEmitted?: (block: CompiledBlock, count: number) => void
  ): XmlRaw[] => {
    const out: XmlRaw[] = [];

    for (const block of blocks) {
      const beforeCount = out.length;
      const listPlacement = block.listItem
        ? numbering.allocate(block.listItem)
        : undefined;
      const listOutsideWidth = scope.outsideListWidth ?? scope.maximumWidth;
      const effectiveScope: ScopeContext = listPlacement
        ? {
            ...scope,
            maximumWidth: narrowedWidth(
              listOutsideWidth,
              listTextIndent(listPlacement.level)
            ),
            outsideListWidth: listOutsideWidth,
          }
        : scope;

      switch (block.kind) {
        case 'paragraph': {
          out.push(buildParagraphXml(block, effectiveScope, listPlacement));
          break;
        }
        case 'horizontalRule': {
          out.push(
            buildHorizontalRuleXml({
              commentMarkers: block.commentMarkers,
              listPlacement,
              reviewBlockEnd: block.reviewBlockEnd,
              reviewBlockStart: block.reviewBlockStart,
              reviewRun: block.reviewRun,
            })
          );
          break;
        }
        case 'pageBreak': {
          const markers = buildBlockCommentMarkers(block.commentMarkers);

          out.push(
            el('w:p', undefined, [
              listPlacement
                ? el('w:pPr', undefined, [
                    el('w:numPr', undefined, [
                      el('w:ilvl', { 'w:val': listPlacement.level }),
                      el('w:numId', { 'w:val': listPlacement.numberingId }),
                    ]),
                  ])
                : null,
              ...(block.reviewBlockStart ?? []).map((name) =>
                el('w:bookmarkStart', {
                  'w:id': getReviewBookmarkId(name),
                  'w:name': name,
                })
              ),
              ...markers.starts,
              wrapReviewRun(
                el('w:r', undefined, [el('w:br', { 'w:type': 'page' })]),
                block.reviewRun
              ),
              ...markers.ends,
              ...(block.reviewBlockEnd ?? []).map((name) =>
                el('w:bookmarkEnd', { 'w:id': getReviewBookmarkId(name) })
              ),
            ])
          );
          break;
        }
        case 'blockEquation': {
          const markers = buildBlockCommentMarkers(block.commentMarkers);
          const listPPr = listPlacement
            ? el('w:pPr', undefined, [
                el('w:numPr', undefined, [
                  el('w:ilvl', { 'w:val': listPlacement.level }),
                  el('w:numId', { 'w:val': listPlacement.numberingId }),
                ]),
              ])
            : null;

          if (
            block.previousOmml &&
            block.structureRevision &&
            !block.reviewRun
          ) {
            const eqDelPPr = el('w:pPr', undefined, [
              ...(listPlacement
                ? [
                    el('w:numPr', undefined, [
                      el('w:ilvl', { 'w:val': listPlacement.level }),
                      el('w:numId', { 'w:val': listPlacement.numberingId }),
                    ]),
                  ]
                : []),
              el('w:rPr', undefined, [
                el('w:del', revisionAttrs(block.structureRevision)),
              ]),
            ]);
            const eqInsPPr = el('w:pPr', undefined, [
              ...(listPlacement
                ? [
                    el('w:numPr', undefined, [
                      el('w:ilvl', { 'w:val': listPlacement.level }),
                      el('w:numId', { 'w:val': listPlacement.numberingId }),
                    ]),
                  ]
                : []),
              el('w:rPr', undefined, [
                el('w:ins', revisionAttrs(block.structureRevision)),
              ]),
            ]);

            out.push(
              el('w:p', undefined, [
                eqDelPPr,
                ...(block.reviewBlockStart ?? []).map((name) =>
                  el('w:bookmarkStart', {
                    'w:id': getReviewBookmarkId(name),
                    'w:name': name,
                  })
                ),
                el('w:del', revisionAttrs(block.structureRevision), [
                  raw(block.previousOmml),
                ]),
              ]),
              el('w:p', undefined, [
                eqInsPPr,
                ...markers.starts,
                el('w:ins', revisionAttrs(block.structureRevision), [
                  raw(block.omml),
                ]),
                ...markers.ends,
                ...(block.reviewBlockEnd ?? []).map((name) =>
                  el('w:bookmarkEnd', { 'w:id': getReviewBookmarkId(name) })
                ),
              ])
            );
            break;
          }

          out.push(
            el('w:p', undefined, [
              listPPr,
              ...(block.reviewBlockStart ?? []).map((name) =>
                el('w:bookmarkStart', {
                  'w:id': getReviewBookmarkId(name),
                  'w:name': name,
                })
              ),
              ...markers.starts,
              wrapReviewRun(raw(block.omml), block.reviewRun),
              ...markers.ends,
              ...(block.reviewBlockEnd ?? []).map((name) =>
                el('w:bookmarkEnd', { 'w:id': getReviewBookmarkId(name) })
              ),
            ])
          );
          break;
        }
        case 'blockImage': {
          const drawing = buildDrawingXml(
            block.image,
            effectiveScope.relTarget,
            effectiveScope.maximumWidth,
            block.widthPx,
            block.heightPx,
            block.alt
          );
          const hasCaption = Boolean(block.caption && block.caption.length > 0);
          const markers = buildBlockCommentMarkers(block.commentMarkers);
          const hasImageSwap = Boolean(
            block.structureRevision &&
            !block.reviewRun &&
            (block.previousImage !== undefined ||
              block.previousWidthPx !== undefined ||
              block.previousHeightPx !== undefined)
          );
          const imgPPrChildren = [
            listPlacement
              ? el('w:numPr', undefined, [
                  el('w:ilvl', { 'w:val': listPlacement.level }),
                  el('w:numId', { 'w:val': listPlacement.numberingId }),
                ])
              : null,
            block.structureRevision && !hasImageSwap
              ? el('w:pPrChange', revisionAttrs(block.structureRevision), [
                  el('w:pPr'),
                ])
              : null,
          ].filter((child): child is XmlRaw => child !== null);
          const imageContent: XmlChild[] =
            hasImageSwap && block.structureRevision
              ? [
                  el('w:del', revisionAttrs(block.structureRevision), [
                    el('w:r', undefined, [
                      buildDrawingXml(
                        block.previousImage ?? block.image,
                        effectiveScope.relTarget,
                        effectiveScope.maximumWidth,
                        block.previousWidthPx ?? block.widthPx,
                        block.previousHeightPx ?? block.heightPx,
                        block.alt
                      ),
                    ]),
                  ]),
                  el('w:ins', revisionAttrs(block.structureRevision), [
                    el('w:r', undefined, [drawing]),
                  ]),
                ]
              : [
                  wrapReviewRun(
                    el('w:r', undefined, [drawing]),
                    block.reviewRun
                  ),
                ];

          out.push(
            el('w:p', undefined, [
              imgPPrChildren.length > 0
                ? el('w:pPr', undefined, imgPPrChildren)
                : null,
              ...(block.reviewBlockStart ?? []).map((name) =>
                el('w:bookmarkStart', {
                  'w:id': getReviewBookmarkId(name),
                  'w:name': name,
                })
              ),
              ...markers.starts,
              ...imageContent,
              ...markers.ends,
              ...(!hasCaption ? (block.reviewBlockEnd ?? []) : []).map((name) =>
                el('w:bookmarkEnd', { 'w:id': getReviewBookmarkId(name) })
              ),
            ])
          );
          if (hasCaption && block.caption) {
            const isCheckedImageTask =
              block.isCheckedTaskContinuation === true ||
              (block.listItem?.marker.kind === 'task' &&
                block.listItem.marker.checked);

            const captionXml = buildParagraphXml(
              {
                children: attachReviewRunToCompiledInlines(
                  block.caption,
                  block.reviewRun
                ),
                ...(listPlacement
                  ? { indentPx: (listPlacement.level + 1) * 24 }
                  : {}),
                ...(isCheckedImageTask
                  ? { isCheckedTaskContinuation: true }
                  : {}),
                kind: 'paragraph',
                ...(block.reviewBlockEnd
                  ? { reviewBlockEnd: block.reviewBlockEnd }
                  : {}),
              },
              effectiveScope,
              undefined,
              undefined,
              undefined,
              undefined,
              block.reviewRun
            );

            out.push(captionXml);
          }
          break;
        }
        case 'blockquote': {
          const quoteScope: ScopeContext = {
            ...effectiveScope,
            inQuote: true,
            paragraphStyle: 'Quote',
          };
          const flattenQuoteBlocks = (
            items: readonly CompiledBlock[]
          ): CompiledBlock[] =>
            items.flatMap((item) =>
              item.kind === 'blockquote'
                ? flattenQuoteBlocks(item.children)
                : [item]
            );
          const quoteBlocks = flattenQuoteBlocks(block.children);

          if (quoteBlocks.length === 0) {
            out.push(
              buildParagraphXml(
                {
                  children: [],
                  kind: 'paragraph',
                  reviewBlockEnd: block.reviewBlockEnd,
                  reviewBlockStart: block.reviewBlockStart,
                  style: 'Quote',
                },
                quoteScope,
                listPlacement
              )
            );
            break;
          }
          // Attach list placement and review bookmarks to first/last children.
          const firstChild = quoteBlocks[0];
          const isFirstPlainPara =
            firstChild.kind === 'paragraph' &&
            !firstChild.listItem &&
            !firstChild.isCodeBlock &&
            !firstChild.style;
          const firstTakesListMarker =
            isFirstPlainPara ||
            (firstChild.kind === 'horizontalRule' && !firstChild.listItem);

          if (listPlacement && !firstTakesListMarker) {
            // Flush list marker on an empty numbered paragraph before non-paragraph.
            out.push(
              el('w:p', undefined, [
                el('w:pPr', undefined, [
                  el('w:numPr', undefined, [
                    el('w:ilvl', { 'w:val': listPlacement.level }),
                    el('w:numId', { 'w:val': listPlacement.numberingId }),
                  ]),
                ]),
                ...(block.reviewBlockStart ?? []).map((name) =>
                  el('w:bookmarkStart', {
                    'w:id': getReviewBookmarkId(name),
                    'w:name': name,
                  })
                ),
              ])
            );
          }
          quoteBlocks.forEach((child, index) => {
            const isFirst = index === 0;
            const isLast = index === quoteBlocks.length - 1;

            if (isQuoteParagraphBlock(child)) {
              out.push(
                buildParagraphXml(
                  {
                    ...child,
                    style: 'Quote',
                    ...(listPlacement &&
                    !isFirst &&
                    child.indentPx === undefined
                      ? { indentPx: (listPlacement.level + 1) * 24 }
                      : {}),
                  },
                  quoteScope,
                  isFirst && isFirstPlainPara ? listPlacement : undefined,
                  isFirst && (!listPlacement || isFirstPlainPara)
                    ? block.reviewBlockStart
                    : undefined,
                  isLast ? block.reviewBlockEnd : undefined
                )
              );
            } else if (
              isFirst &&
              listPlacement &&
              child.kind === 'horizontalRule' &&
              !child.listItem
            ) {
              out.push(
                buildHorizontalRuleXml({
                  commentMarkers: child.commentMarkers,
                  listPlacement,
                  reviewBlockEnd: isLast ? block.reviewBlockEnd : undefined,
                  reviewBlockStart: block.reviewBlockStart,
                  reviewRun: child.reviewRun,
                })
              );
            } else {
              // Non-paragraph or listed child leaves Quote style (matches quoteDiagnostics).
              const childWithBookmarks: CompiledBlock = {
                ...child,
                ...(isFirst &&
                block.reviewBlockStart &&
                (!listPlacement || firstTakesListMarker)
                  ? {
                      reviewBlockStart: [
                        ...block.reviewBlockStart,
                        ...(child.reviewBlockStart ?? []),
                      ],
                    }
                  : {}),
                ...(isLast && block.reviewBlockEnd
                  ? {
                      reviewBlockEnd: [
                        ...(child.reviewBlockEnd ?? []),
                        ...block.reviewBlockEnd,
                      ],
                    }
                  : {}),
              };

              out.push(
                ...buildBlocksXml([childWithBookmarks], {
                  ...effectiveScope,
                  continuationIndentTwips: listPlacement
                    ? listTextIndent(listPlacement.level)
                    : effectiveScope.continuationIndentTwips,
                  inQuote: false,
                  paragraphStyle: undefined,
                })
              );
            }
          });
          break;
        }
        case 'table': {
          const hasTableCells = block.rows.some((r) => r.cells.length > 0);
          const inlineStarts =
            !listPlacement && hasTableCells
              ? block.reviewBlockStart
              : undefined;
          const inlineEnds = hasTableCells ? block.reviewBlockEnd : undefined;

          if (listPlacement) {
            out.push(
              el('w:p', undefined, [
                el('w:pPr', undefined, [
                  el('w:numPr', undefined, [
                    el('w:ilvl', { 'w:val': listPlacement.level }),
                    el('w:numId', { 'w:val': listPlacement.numberingId }),
                  ]),
                ]),
                ...(block.reviewBlockStart ?? []).map((name) =>
                  el('w:bookmarkStart', {
                    'w:id': getReviewBookmarkId(name),
                    'w:name': name,
                  })
                ),
              ])
            );
          } else if (!hasTableCells && block.reviewBlockStart?.length) {
            for (const name of block.reviewBlockStart) {
              out.push(
                el('w:bookmarkStart', {
                  'w:id': getReviewBookmarkId(name),
                  'w:name': name,
                })
              );
            }
          }
          out.push(
            buildTableXml(block, effectiveScope, inlineStarts, inlineEnds)
          );
          if (!hasTableCells && block.reviewBlockEnd?.length) {
            for (const name of block.reviewBlockEnd) {
              out.push(
                el('w:bookmarkEnd', { 'w:id': getReviewBookmarkId(name) })
              );
            }
          }
          // Separating empty paragraph after every table prevents Word from merging adjacent tables.
          const sepIndent = listPlacement
            ? listTextIndent(listPlacement.level)
            : effectiveScope.continuationIndentTwips;

          out.push(
            el(
              'w:p',
              undefined,
              sepIndent !== undefined
                ? [
                    el('w:pPr', undefined, [
                      el('w:ind', { 'w:left': sepIndent }),
                    ]),
                  ]
                : undefined
            )
          );
          break;
        }
        case 'toc': {
          const tocStartMarkers = block.commentMarkers?.filter(
            (marker) => marker.kind === 'commentRangeStart'
          );
          const tocEndMarkers = block.commentMarkers?.filter(
            (marker) => marker.kind === 'commentRangeEnd'
          );
          const tocChildren: CompiledBlock[] =
            block.children.length > 0
              ? block.children.map((child, idx) => {
                  const isFirst = idx === 0;
                  const isLast = idx === block.children.length - 1;
                  const addStarts = isFirst && Boolean(tocStartMarkers?.length);
                  const addEnds = isLast && Boolean(tocEndMarkers?.length);

                  if (
                    !(isFirst && block.reviewBlockStart?.length) &&
                    !(isLast && block.reviewBlockEnd?.length) &&
                    !addStarts &&
                    !addEnds
                  ) {
                    return child;
                  }

                  const withMarkers =
                    child.kind === 'paragraph' && (addStarts || addEnds)
                      ? {
                          ...child,
                          children: [
                            ...(addStarts && tocStartMarkers
                              ? tocStartMarkers
                              : []),
                            ...child.children,
                            ...(addEnds && tocEndMarkers ? tocEndMarkers : []),
                          ],
                        }
                      : child;

                  return {
                    ...withMarkers,
                    ...(isFirst && block.reviewBlockStart?.length
                      ? {
                          reviewBlockStart: [
                            ...block.reviewBlockStart,
                            ...(child.reviewBlockStart ?? []),
                          ],
                        }
                      : {}),
                    ...(isLast && block.reviewBlockEnd?.length
                      ? {
                          reviewBlockEnd: [
                            ...(child.reviewBlockEnd ?? []),
                            ...block.reviewBlockEnd,
                          ],
                        }
                      : {}),
                  };
                })
              : [
                  {
                    children: [
                      ...(tocStartMarkers ?? []),
                      ...(tocEndMarkers ?? []),
                    ],
                    kind: 'paragraph',
                    ...(block.reviewBlockStart?.length
                      ? { reviewBlockStart: block.reviewBlockStart }
                      : {}),
                    ...(block.reviewBlockEnd?.length
                      ? { reviewBlockEnd: block.reviewBlockEnd }
                      : {}),
                  },
                ];
          const validCaptionCategory = isValidCaptionCategory(
            block.captionCategory
          )
            ? block.captionCategory
            : undefined;
          const wrapTocFieldRun = (node: XmlRaw) =>
            block.reviewRun ? wrapReviewRun(node, block.reviewRun) : node;
          const isDeletedTocField = Boolean(block.reviewRun?.deletion);
          const captionFieldBeginRuns: XmlRaw[] | undefined =
            validCaptionCategory
              ? [
                  wrapTocFieldRun(
                    el('w:r', undefined, [
                      el('w:fldChar', { 'w:fldCharType': 'begin' }),
                    ])
                  ),
                  wrapTocFieldRun(
                    el('w:r', undefined, [
                      el(
                        isDeletedTocField ? 'w:delInstrText' : 'w:instrText',
                        { 'xml:space': 'preserve' },
                        [` TOC \\h \\z \\c "${validCaptionCategory}" `]
                      ),
                    ])
                  ),
                  wrapTocFieldRun(
                    el('w:r', undefined, [
                      el('w:fldChar', { 'w:fldCharType': 'separate' }),
                    ])
                  ),
                ]
              : undefined;
          const captionFieldEndRuns: XmlRaw[] | undefined = validCaptionCategory
            ? [
                wrapTocFieldRun(
                  el('w:r', undefined, [
                    el('w:fldChar', { 'w:fldCharType': 'end' }),
                  ])
                ),
              ]
            : undefined;
          const sdtContentXml: XmlRaw[] = [];

          if (captionFieldBeginRuns && tocChildren[0]?.kind !== 'paragraph') {
            sdtContentXml.push(el('w:p', undefined, captionFieldBeginRuns));
          }
          tocChildren.forEach((tocChild, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === tocChildren.length - 1;

            if (tocChild.kind === 'paragraph') {
              sdtContentXml.push(
                buildParagraphXml(
                  block.reviewRun
                    ? {
                        ...tocChild,
                        children: attachReviewRunToCompiledInlines(
                          tocChild.children,
                          block.reviewRun
                        ),
                      }
                    : tocChild,
                  effectiveScope,
                  undefined,
                  undefined,
                  undefined,
                  isFirst ? captionFieldBeginRuns : undefined,
                  block.reviewRun,
                  isLast ? captionFieldEndRuns : undefined
                )
              );
            } else {
              sdtContentXml.push(...buildBlocksXml([tocChild], effectiveScope));
            }
          });
          if (captionFieldEndRuns && tocChildren.at(-1)?.kind !== 'paragraph') {
            sdtContentXml.push(el('w:p', undefined, captionFieldEndRuns));
          }

          const sdtEl = el('w:sdt', undefined, [
            el('w:sdtPr', undefined, [
              el('w:tag', {
                'w:val': validCaptionCategory
                  ? `editor:toc:${validCaptionCategory}`
                  : 'editor:toc',
              }),
              el('w:docPartObj', undefined, [
                el('w:docPartGallery', {
                  'w:val': validCaptionCategory
                    ? 'Table of Figures'
                    : 'Table of Contents',
                }),
              ]),
            ]),
            el('w:sdtContent', undefined, sdtContentXml),
          ]);

          out.push(sdtEl);
          break;
        }
      }
      if (onEmitted) {
        onEmitted(block, out.length - beforeCount);
      }
    }

    return out;
  };

  const bodyChildMainBlockIndices: Array<number | null> = [];
  const bodyBlocksXml = buildBlocksXml(
    compiled.blocks,
    {
      inQuote: false,
      maximumWidth: availableDocumentSpace,
      relTarget: 'document',
    },
    (block, count) => {
      for (let i = 0; i < count; i += 1) {
        bodyChildMainBlockIndices.push(block.mainBlockIndex ?? null);
      }
    }
  );
  const bodyContent = bodyBlocksXml.length > 0 ? bodyBlocksXml : [el('w:p')];
  if (bodyBlocksXml.length === 0) {
    bodyChildMainBlockIndices.push(null);
  }

  const extraOverrides: Array<
    Readonly<{ contentType: string; partName: string }>
  > = [];
  const headerFooterParts = new Map<string, string>();
  const storyPartRelByKey = new Map<string, string>();
  let nextHeaderIndex = 1;
  let nextFooterIndex = options.pageNumber ? 2 : 1;
  const hasEvenHeaderOrFooter = Boolean(options.pageSettings?.differentOddEven);

  const activeWatermark = isActiveWatermark(options.watermark)
    ? options.watermark
    : undefined;
  let watermarkShapeCount = 0;
  const buildHeaderFooterXml = (
    rootTag: 'w:ftr' | 'w:hdr',
    partFileName: string,
    blocks: readonly CompiledBlock[],
    sectionWidthTwips: number
  ): string => {
    const storyBlocksXml = buildBlocksXml(blocks, {
      inQuote: false,
      maximumWidth: sectionWidthTwips,
      relTarget: partFileName,
    });

    // Word draws a watermark from every header part, so each one carries it.
    if (rootTag === 'w:hdr' && activeWatermark) {
      watermarkShapeCount += 1;
      storyBlocksXml.unshift(
        buildWatermarkParagraphXml(activeWatermark, watermarkShapeCount)
      );
    }

    return xmlDocument(
      el(
        rootTag,
        {
          'xmlns:a': NS.a,
          'xmlns:m': NS.m,
          'xmlns:o': NS.o,
          'xmlns:pic': NS.pic,
          'xmlns:r': NS.r,
          'xmlns:v': NS.v,
          'xmlns:ve': NS.ve,
          'xmlns:w': NS.w,
          'xmlns:w10': NS.w10,
          'xmlns:wp': NS.wp,
        },
        storyBlocksXml.length > 0 ? storyBlocksXml : [el('w:p')]
      )
    );
  };

  const ensureStoryHeaderFooterRel = (
    kind: 'footer' | 'header',
    rootKey: string,
    sectionWidthTwips: number
  ): string | undefined => {
    const blocks = compiled.storyBlocks?.get(rootKey);

    if (!blocks) return undefined;
    const cacheKey = `${kind}:${rootKey}`;
    const existing = storyPartRelByKey.get(cacheKey);

    if (existing) return existing;
    let partFileName: string;

    if (kind === 'header') {
      partFileName = `header${nextHeaderIndex}.xml`;
      nextHeaderIndex += 1;
    } else {
      partFileName = `footer${nextFooterIndex}.xml`;
      nextFooterIndex += 1;
    }
    const xml = buildHeaderFooterXml(
      kind === 'header' ? 'w:hdr' : 'w:ftr',
      partFileName,
      blocks,
      sectionWidthTwips
    );

    headerFooterParts.set(`word/${partFileName}`, xml);
    const relId = addRel(
      'document',
      kind === 'header' ? NS.headers : NS.footers,
      partFileName,
      'Internal'
    );

    extraOverrides.push({
      contentType:
        kind === 'header'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
      partName: `/word/${partFileName}`,
    });
    storyPartRelByKey.set(cacheKey, relId);

    return relId;
  };

  let watermarkHeaderRelId: string | undefined;
  const ensureWatermarkHeaderRelId = (
    sectionWidthTwips: number
  ): string | undefined => {
    if (!activeWatermark) return undefined;
    if (watermarkHeaderRelId) return watermarkHeaderRelId;
    const partFileName = 'headerWatermark.xml';

    headerFooterParts.set(
      `word/${partFileName}`,
      buildHeaderFooterXml('w:hdr', partFileName, [], sectionWidthTwips)
    );
    watermarkHeaderRelId = addRel(
      'document',
      NS.headers,
      partFileName,
      'Internal'
    );
    extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
      partName: `/word/${partFileName}`,
    });

    return watermarkHeaderRelId;
  };

  const buildSectionPrXml = (section: ResolvedDocxSection): XmlRaw => {
    const sectionContentWidth = Math.max(
      MIN_NARROWED_WIDTH,
      section.pageWidth - section.margins.left - section.margins.right
    );
    const headerRefs: Array<XmlRaw | null> = [];
    const footerRefs: Array<XmlRaw | null> = [];

    for (const slot of ['default', 'first', 'even'] as const) {
      const hRoot = section.headerRoots?.[slot];

      const slotShown =
        slot === 'default' ||
        (slot === 'first' && section.differentFirstPage) ||
        (slot === 'even' && hasEvenHeaderOrFooter);
      const relId = hRoot
        ? ensureStoryHeaderFooterRel('header', hRoot, sectionContentWidth)
        : slotShown
          ? ensureWatermarkHeaderRelId(sectionContentWidth)
          : undefined;

      if (relId) {
        headerRefs.push(
          el('w:headerReference', { 'r:id': relId, 'w:type': slot })
        );
      }
      const fRoot = section.footerRoots?.[slot];

      if (fRoot) {
        const storyFooterRelId = ensureStoryHeaderFooterRel(
          'footer',
          fRoot,
          sectionContentWidth
        );

        if (storyFooterRelId) {
          footerRefs.push(
            el('w:footerReference', {
              'r:id': storyFooterRelId,
              'w:type': slot,
            })
          );
        }
      }
    }
    if (!section.footerRoots?.default) {
      const genFooterRelId = ensureGeneratedFooterRelId();

      if (genFooterRelId) {
        footerRefs.push(
          el('w:footerReference', {
            'r:id': genFooterRelId,
            'w:type': 'default',
          })
        );
      }
    }

    const hasTitlePg = Boolean(section.differentFirstPage);

    return el('w:sectPr', undefined, [
      ...headerRefs,
      ...footerRefs,
      section.breakType ? el('w:type', { 'w:val': section.breakType }) : null,
      el('w:pgSz', {
        'w:h': section.pageHeight,
        'w:orient': section.orientation,
        'w:w': section.pageWidth,
      }),
      el('w:pgMar', {
        'w:bottom': section.margins.bottom,
        'w:footer': section.margins.footer,
        'w:gutter': section.margins.gutter,
        'w:header': section.margins.header,
        'w:left': section.margins.left,
        'w:right': section.margins.right,
        'w:top': section.margins.top,
      }),
      buildLineNumbersXml(options.lineNumbers),
      section.pageNumbering?.startAt !== undefined
        ? el('w:pgNumType', { 'w:start': section.pageNumbering.startAt })
        : null,
      section.columns && section.columns.count >= 2
        ? el('w:cols', {
            'w:num': section.columns.count,
            ...(section.columns.separator ? { 'w:sep': '1' } : {}),
            ...(section.columns.spacePx !== undefined
              ? { 'w:space': Math.round(section.columns.spacePx * PX_TO_TWIPS) }
              : {}),
          })
        : null,
      hasTitlePg ? el('w:titlePg') : null,
    ]);
  };

  const injectSectPrIntoParagraph = (
    paragraphXml: XmlRaw,
    sectionPr: XmlRaw
  ): XmlRaw | null => {
    const xmlStr = paragraphXml.xml;

    if (
      (!xmlStr.startsWith('<w:p>') && !xmlStr.startsWith('<w:p ')) ||
      !xmlStr.endsWith('</w:p>')
    ) {
      return null;
    }
    const openEnd = xmlStr.indexOf('>');

    if (openEnd === -1) return null;
    const afterOpen = xmlStr.slice(openEnd + 1);

    if (afterOpen.startsWith('<w:pPr>') || afterOpen.startsWith('<w:pPr ')) {
      let depth = 0;
      let cursor = openEnd + 1;

      while (cursor < xmlStr.length) {
        const nextOpen = xmlStr.indexOf('<w:pPr', cursor);
        const nextClose = xmlStr.indexOf('</w:pPr>', cursor);

        if (nextClose === -1) return null;
        if (nextOpen !== -1 && nextOpen < nextClose) {
          const ch = xmlStr[nextOpen + 6];

          if (ch === '>' || ch === ' ') {
            const selfEnd = xmlStr.indexOf('>', nextOpen);

            if (selfEnd !== -1 && xmlStr[selfEnd - 1] !== '/') {
              depth += 1;
            }
          }
          cursor = nextOpen + 6;
        } else {
          depth -= 1;
          if (depth === 0) {
            const pPrBody = xmlStr.slice(openEnd + 1, nextClose);

            // Never inject a second <w:sectPr> into one <w:pPr>; caller emits a carrier <w:p>.
            if (pPrBody.includes('<w:sectPr')) return null;

            // ECMA-376 CT_PPr requires <w:sectPr> strictly before <w:pPrChange>.
            const pPrChangeIdx = pPrBody.indexOf('<w:pPrChange');
            const insertAt =
              pPrChangeIdx !== -1 ? openEnd + 1 + pPrChangeIdx : nextClose;

            return raw(
              `${xmlStr.slice(0, insertAt)}${sectionPr.xml}${xmlStr.slice(insertAt)}`
            );
          }
          cursor = nextClose + 8;
        }
      }

      return null;
    }

    return raw(
      `${xmlStr.slice(0, openEnd + 1)}<w:pPr>${sectionPr.xml}</w:pPr>${afterOpen}`
    );
  };

  let finalBodyContent: XmlRaw[] = bodyContent;
  let sectPr: XmlRaw;

  const lastResolvedSection = resolvedSections?.at(-1);

  if (resolvedSections && lastResolvedSection) {
    const nonFinalSections = resolvedSections.slice(0, -1);

    sectPr = buildSectionPrXml(lastResolvedSection);

    if (nonFinalSections.length > 0) {
      finalBodyContent = [...bodyContent];
      const nextMainBlockIndices = [...bodyChildMainBlockIndices];
      let insertedOffset = 0;

      for (const section of nonFinalSections) {
        const targetBlockIdx = section.afterBlockIndex ?? 0;
        let lastChildIdx = -1;

        for (let i = 0; i < nextMainBlockIndices.length; i += 1) {
          const blockIdx = nextMainBlockIndices[i];

          if (blockIdx !== null && blockIdx <= targetBlockIdx) {
            lastChildIdx = i;
          }
        }
        const sectionPrXml = buildSectionPrXml(section);
        const targetBodyChild =
          lastChildIdx >= 0 ? finalBodyContent[lastChildIdx] : undefined;

        if (targetBodyChild) {
          const patched = injectSectPrIntoParagraph(
            targetBodyChild,
            sectionPrXml
          );

          if (patched) {
            finalBodyContent[lastChildIdx] = patched;
          } else {
            const hostP = el('w:p', undefined, [
              el('w:pPr', undefined, [sectionPrXml]),
            ]);
            let insertPos = lastChildIdx + 1;

            while (
              insertPos < nextMainBlockIndices.length &&
              nextMainBlockIndices[insertPos] === null
            ) {
              insertPos += 1;
            }
            finalBodyContent.splice(insertPos, 0, hostP);
            nextMainBlockIndices.splice(insertPos, 0, null);
            insertedOffset += 1;
          }
        } else {
          const hostP = el('w:p', undefined, [
            el('w:pPr', undefined, [sectionPrXml]),
          ]);

          finalBodyContent.splice(insertedOffset, 0, hostP);
          nextMainBlockIndices.splice(insertedOffset, 0, null);
          insertedOffset += 1;
        }
      }
      bodyChildMainBlockIndices.length = 0;
      bodyChildMainBlockIndices.push(...nextMainBlockIndices);
    }
  } else {
    const watermarkRelId = ensureWatermarkHeaderRelId(
      pageWidth - margins.left - margins.right
    );

    sectPr = el('w:sectPr', undefined, [
      watermarkRelId
        ? el('w:headerReference', {
            'r:id': watermarkRelId,
            'w:type': 'default',
          })
        : null,
      ensureGeneratedFooterRelId()
        ? el('w:footerReference', {
            'r:id': ensureGeneratedFooterRelId(),
            'w:type': 'default',
          })
        : null,
      el('w:pgSz', {
        'w:h': pageHeight,
        'w:orient': orientation,
        'w:w': pageWidth,
      }),
      el('w:pgMar', {
        'w:bottom': margins.bottom,
        'w:footer': margins.footer,
        'w:gutter': margins.gutter,
        'w:header': margins.header,
        'w:left': margins.left,
        'w:right': margins.right,
        'w:top': margins.top,
      }),
      buildLineNumbersXml(options.lineNumbers),
    ]);
  }

  const documentXml = xmlDocument(
    el(
      'w:document',
      {
        'xmlns:a': NS.a,
        'xmlns:cdr': NS.cdr,
        'xmlns:m': NS.m,
        'xmlns:o': NS.o,
        'xmlns:pic': NS.pic,
        'xmlns:r': NS.r,
        'xmlns:v': NS.v,
        'xmlns:ve': NS.ve,
        'xmlns:vt': NS.vt,
        'xmlns:w': NS.w,
        'xmlns:w10': NS.w10,
        'xmlns:wne': NS.wne,
        'xmlns:wp': NS.wp,
      },
      [el('w:body', undefined, [...finalBodyContent, sectPr])]
    )
  );
  let commentsXml: string | undefined;
  let commentsExtendedXml: string | undefined;
  let commentsIdsXml: string | undefined;
  let commentsExtensibleXml: string | undefined;
  let peopleXml: string | undefined;

  const peopleAuthors = new Set<string>();

  collectReviewAuthorsFromBlocks(compiled.blocks, peopleAuthors);
  if (compiled.storyBlocks) {
    for (const blocks of compiled.storyBlocks.values()) {
      collectReviewAuthorsFromBlocks(blocks, peopleAuthors);
    }
  }
  for (const footnote of compiled.footnotes) {
    collectReviewAuthorsFromBlocks(footnote.blocks, peopleAuthors);
  }
  for (const { comment } of compiled.comments) {
    if (comment.author?.name) peopleAuthors.add(comment.author.name);
  }

  if (compiled.comments.length > 0) {
    const commentScope: ScopeContext = {
      inQuote: false,
      maximumWidth: availableDocumentSpace,
      paragraphStyle: 'CommentText',
      relTarget: 'comments',
    };
    const annotationRefRun = el('w:r', undefined, [
      el('w:rPr', undefined, [el('w:rStyle', { 'w:val': 'CommentReference' })]),
      el('w:annotationRef'),
    ]);
    const commentNodes = compiled.comments.map((item: CompiledComment) => {
      const [first, ...rest] = item.blocks;
      const rawBlocks =
        first?.kind === 'paragraph' && !first.listItem
          ? [
              buildParagraphXml(
                first,
                commentScope,
                undefined,
                undefined,
                undefined,
                [annotationRefRun]
              ),
              ...buildBlocksXml(rest, commentScope),
            ]
          : buildBlocksXml(item.blocks, commentScope);
      const blocks = stampCommentLastParagraphId(rawBlocks, item.paragraphId);

      return el(
        'w:comment',
        {
          ...(item.comment.author
            ? {
                'w:author': item.comment.author.name,
                ...(item.comment.author.initials
                  ? { 'w:initials': item.comment.author.initials }
                  : {}),
              }
            : {}),
          ...(item.comment.createdAt
            ? { 'w:date': item.comment.createdAt }
            : {}),
          'w:id': item.id,
        },
        blocks
      );
    });

    commentsXml = xmlDocument(
      el(
        'w:comments',
        {
          'xmlns:a': NS.a,
          'xmlns:m': NS.m,
          'xmlns:pic': NS.pic,
          'xmlns:r': NS.r,
          'xmlns:w': NS.w,
          'xmlns:w14': NS.w14,
          'xmlns:wp': NS.wp,
        },
        commentNodes
      )
    );
    documentRels.push({
      id: 'rIdComments',
      target: 'comments.xml',
      type: `${NS.r}/comments`,
    });
    extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
      partName: '/word/comments.xml',
    });

    const paraByCommentId = new Map(
      compiled.comments.map((item) => [item.comment.id, item.paragraphId])
    );

    commentsExtendedXml = xmlDocument(
      el(
        'w15:commentsEx',
        { 'xmlns:w15': NS.w15 },
        compiled.comments.map(({ comment, paragraphId }) => {
          const parent = comment.parentId
            ? paraByCommentId.get(comment.parentId)
            : undefined;

          return el('w15:commentEx', {
            ...(comment.resolved !== null
              ? { 'w15:done': comment.resolved ? '1' : '0' }
              : {}),
            'w15:paraId': paragraphId,
            ...(parent ? { 'w15:paraIdParent': parent } : {}),
          });
        })
      )
    );
    documentRels.push({
      id: 'rIdCommentsExtended',
      target: 'commentsExtended.xml',
      type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
    });
    extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml',
      partName: '/word/commentsExtended.xml',
    });

    const usedDurableIds = new Set<string>();

    for (const { comment } of compiled.comments) {
      if (comment.durableId) {
        usedDurableIds.add(comment.durableId.toUpperCase());
      }
    }
    let nextDurableSeq = 0x10_00_00_01;
    const resolvedCommentsWithDurable = compiled.comments.map((item) => {
      if (item.comment.durableId) {
        return { ...item, resolvedDurableId: item.comment.durableId };
      }
      let candidate = nextDurableSeq
        .toString(16)
        .toUpperCase()
        .padStart(8, '0');

      while (usedDurableIds.has(candidate)) {
        nextDurableSeq += 1;
        candidate = nextDurableSeq.toString(16).toUpperCase().padStart(8, '0');
      }
      usedDurableIds.add(candidate);
      nextDurableSeq += 1;

      return { ...item, resolvedDurableId: candidate };
    });

    commentsIdsXml = xmlDocument(
      el(
        'w16cid:commentsIds',
        { 'xmlns:w16cid': NS.w16cid },
        resolvedCommentsWithDurable.map(({ paragraphId, resolvedDurableId }) =>
          el('w16cid:commentId', {
            'w16cid:durableId': resolvedDurableId,
            'w16cid:paraId': paragraphId,
          })
        )
      )
    );
    documentRels.push({
      id: 'rIdCommentsIds',
      target: 'commentsIds.xml',
      type: 'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds',
    });
    extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml',
      partName: '/word/commentsIds.xml',
    });

    const extensibleNodes = resolvedCommentsWithDurable.map(
      ({ comment, resolvedDurableId }) => {
        const parsedDate = comment.createdAt
          ? Date.parse(comment.createdAt)
          : Number.NaN;
        const reactionNodes =
          comment.reactions && comment.reactions.length > 0
            ? [
                el('w16cex:extLst', undefined, [
                  el(
                    'w16cex:ext',
                    {
                      uri: 'http://schemas.microsoft.com/office/word/2020/wordml/cex/reactions',
                    },
                    [
                      el(
                        'w16cex:reactions',
                        undefined,
                        comment.reactions.map((reaction) => {
                          const parsedReactionDate = reaction.createdAt
                            ? Date.parse(reaction.createdAt)
                            : Number.NaN;

                          return el('w16cex:reaction', {
                            ...(reaction.author?.name
                              ? { 'w16cex:author': reaction.author.name }
                              : {}),
                            ...(Number.isFinite(parsedReactionDate)
                              ? {
                                  'w16cex:dateUtc': new Date(
                                    parsedReactionDate
                                  ).toISOString(),
                                }
                              : {}),
                            'w16cex:emoji': reaction.emoji,
                            ...(reaction.author?.initials
                              ? { 'w16cex:initials': reaction.author.initials }
                              : {}),
                            ...(reaction.userId
                              ? { 'w16cex:userId': reaction.userId }
                              : {}),
                          });
                        })
                      ),
                    ]
                  ),
                ]),
              ]
            : undefined;

        return el(
          'w16cex:commentExtensible',
          {
            ...(Number.isFinite(parsedDate)
              ? { 'w16cex:dateUtc': new Date(parsedDate).toISOString() }
              : {}),
            'w16cex:durableId': resolvedDurableId,
          },
          reactionNodes
        );
      }
    );

    commentsExtensibleXml = xmlDocument(
      el(
        'w16cex:commentsExtensible',
        { 'xmlns:w16cex': NS.w16cex },
        extensibleNodes
      )
    );
    documentRels.push({
      id: 'rIdCommentsExtensible',
      target: 'commentsExtensible.xml',
      type: 'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible',
    });
    extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml',
      partName: '/word/commentsExtensible.xml',
    });
  }

  if (peopleAuthors.size > 0) {
    peopleXml = xmlDocument(
      el(
        'w15:people',
        { 'xmlns:w15': NS.w15 },
        [...peopleAuthors].map((author) =>
          el('w15:person', { 'w15:author': author }, [
            el('w15:presenceInfo', {
              'w15:providerId': 'None',
              'w15:userId': author,
            }),
          ])
        )
      )
    );
    documentRels.push({
      id: 'rIdPeople',
      target: 'people.xml',
      type: 'http://schemas.microsoft.com/office/2011/relationships/people',
    });
    extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml',
      partName: '/word/people.xml',
    });
  }

  let footnotesXml: string | undefined;

  if (compiled.footnotes.length > 0) {
    const footnoteScope: ScopeContext = {
      inQuote: false,
      maximumWidth: availableDocumentSpace,
      paragraphStyle: 'FootnoteText',
      relTarget: 'footnotes',
    };
    const footnoteRefRun = el('w:r', undefined, [
      el('w:rPr', undefined, [
        el('w:rStyle', { 'w:val': 'FootnoteReference' }),
      ]),
      el('w:footnoteRef'),
    ]);
    const footnoteNodes: XmlRaw[] = [
      el('w:footnote', { 'w:id': '-1', 'w:type': 'separator' }, [
        el('w:p', undefined, [
          el('w:pPr', undefined, [
            el('w:spacing', {
              'w:after': '0',
              'w:line': '240',
              'w:lineRule': 'auto',
            }),
          ]),
          el('w:r', undefined, [el('w:separator')]),
        ]),
      ]),
      el('w:footnote', { 'w:id': '0', 'w:type': 'continuationSeparator' }, [
        el('w:p', undefined, [
          el('w:pPr', undefined, [
            el('w:spacing', {
              'w:after': '0',
              'w:line': '240',
              'w:lineRule': 'auto',
            }),
          ]),
          el('w:r', undefined, [el('w:continuationSeparator')]),
        ]),
      ]),
      ...compiled.footnotes.map((item: CompiledFootnote) => {
        const [first, ...rest] = item.blocks;
        let blocks: XmlRaw[];

        if (first?.kind === 'paragraph' && !first.listItem) {
          const leading =
            first.children.length > 0
              ? [
                  footnoteRefRun,
                  el('w:r', undefined, [
                    el('w:t', { 'xml:space': 'preserve' }, ' '),
                  ]),
                ]
              : [footnoteRefRun];

          blocks = [
            buildParagraphXml(
              first,
              footnoteScope,
              undefined,
              undefined,
              undefined,
              leading
            ),
            ...buildBlocksXml(rest, footnoteScope),
          ];
        } else {
          blocks = [
            el('w:p', undefined, [
              el('w:pPr', undefined, [
                el('w:pStyle', { 'w:val': 'FootnoteText' }),
              ]),
              footnoteRefRun,
            ]),
            ...buildBlocksXml(item.blocks, footnoteScope),
          ];
        }

        return el('w:footnote', { 'w:id': item.id }, blocks);
      }),
    ];

    footnotesXml = xmlDocument(
      el(
        'w:footnotes',
        {
          'xmlns:a': NS.a,
          'xmlns:m': NS.m,
          'xmlns:pic': NS.pic,
          'xmlns:r': NS.r,
          'xmlns:w': NS.w,
          'xmlns:wp': NS.wp,
        },
        footnoteNodes
      )
    );
    documentRels.push({
      id: 'rIdFootnotes',
      target: 'footnotes.xml',
      type: NS.footnotes,
    });
    extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
      partName: '/word/footnotes.xml',
    });
  }

  const stylesXml = wordStyles.buildStylesXml({
    bodyFont,
    bodyFontSizeHalfPt,
    bodyLineHeight: styles?.body?.lineHeight,
    bodyMarginBottomPt: styles?.body?.marginBottomPt,
    bodyMarginTopPt: styles?.body?.marginTopPt,
    includeCommentStyles: compiled.comments.length > 0,
    includeFootnoteStyles: compiled.footnotes.length > 0,
    lang: DEFAULT_LANG,
  });
  const numberingXml = numbering.toXml();
  const settingsXml = buildSettingsXml(hasEvenHeaderOrFooter);
  const webSettingsXml = buildWebSettingsXml();
  const fontTableXml = buildFontTableXml(customFonts);
  const themeXml = buildThemeXml(bodyFont);
  const now = new Date();
  const coreXml = buildCoreXml(options.title ?? '', now);
  const footerXml = footerRelId ? buildFooterPageNumberXml() : undefined;

  if (footerXml) {
    extraOverrides.push({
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
    const documentRelsXmlForFp = buildRelationshipsXml(documentRels);
    const xmlDoc = parseXmlTree(documentXml);
    const xmlStyles = parseXmlTree(stylesXml);
    const xmlNumbering = parseXmlTree(numberingXml);
    const xmlRels = parseXmlTree(documentRelsXmlForFp);
    const fingerprints = reviewBindingFingerprints(
      reviewBindingBookmarks(
        xmlDoc,
        new Set(compiled.reviewBindings.map(({ name }) => name))
      ),
      reviewPackageKeys(
        xmlDoc,
        {
          numbering: xmlNumbering,
          relationships: xmlRels,
          styles: xmlStyles,
        },
        (path) => mediaFiles.get(path)
      )
    );
    const filteredBindings = compiled.reviewBindings.flatMap(
      ({ name, nodes }) => {
        const fingerprint = fingerprints.get(name);

        return fingerprint === undefined ? [] : [{ fingerprint, name, nodes }];
      }
    );

    if (filteredBindings.length > 0 || compiled.reviewRecords !== undefined) {
      documentRels.push({
        id: 'rIdReview',
        target: '../customXml/item1.xml',
        type: `${NS.r}/customXml`,
      });
      extraOverrides.push({
        contentType:
          'application/vnd.openxmlformats-officedocument.customXmlProperties+xml',
        partName: '/customXml/itemProps1.xml',
      });

      const reviewPart: ReviewPart = {
        bindings: filteredBindings,
        ...(compiled.reviewRecords === undefined
          ? {}
          : { records: compiled.reviewRecords }),
        version: 1,
      };

      reviewItemXml = xmlDocument(
        el(
          'review',
          { xmlns: REVIEW_PART_NAMESPACE },
          JSON.stringify(reviewPart)
        )
      );
      reviewItemPropsXml = xmlDocument(
        el(
          'ds:datastoreItem',
          { 'ds:itemID': REVIEW_ITEM_ID, 'xmlns:ds': NS.customXml },
          [
            el('ds:schemaRefs', undefined, [
              el('ds:schemaRef', { 'ds:uri': REVIEW_PART_NAMESPACE }),
            ]),
          ]
        )
      );
      reviewItemRelsXml = buildRelationshipsXml([
        {
          id: 'rId1',
          target: 'itemProps1.xml',
          type: `${NS.r}/customXmlProps`,
        },
      ]);
    }
  }

  const documentRelsXml = buildRelationshipsXml(documentRels);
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
      ...extraOverrides.map(({ contentType, partName }) =>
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
  for (const [partFileName, rels] of partRels) {
    if (rels.length > 0) {
      addXml(`word/_rels/${partFileName}.rels`, buildRelationshipsXml(rels));
    }
  }
  if (footnotesXml) {
    addXml('word/footnotes.xml', footnotesXml);
    if (footnoteRels.length > 0) {
      addXml(
        'word/_rels/footnotes.xml.rels',
        buildRelationshipsXml(footnoteRels)
      );
    }
  }
  if (commentsXml) {
    addXml('word/comments.xml', commentsXml);
    if (commentRels.length > 0) {
      addXml(
        'word/_rels/comments.xml.rels',
        buildRelationshipsXml(commentRels)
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
  for (const [path, bytes] of mediaFiles) {
    entries.set(path, bytes);
  }

  throwIfDocxAborted(signal);

  return Object.freeze({
    bodyChildMainBlockIndices: Object.freeze(bodyChildMainBlockIndices),
    entries,
    nextBookmarkId,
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
