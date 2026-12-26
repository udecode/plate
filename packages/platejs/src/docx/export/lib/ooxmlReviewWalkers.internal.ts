import { parseCssColorToHex } from '../../internal/colors';
import type {
  PageLineNumbersConfig,
  PageWatermarkConfig,
} from '../../internal/pageLayout';
import { el, escapeXml, raw, type XmlRaw } from '../../internal/xmlWriter';
import type { CompiledBlock, CompiledInline } from './compileAst';
import type { DocxRevision, ReviewRun } from './reviewProjection';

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
      if (inline.kind === 'link') {
        addRev(inline.linkRevision?.revision);
        walkInlines(inline.children);
      } else if ('reviewRun' in inline) {
        addRun(inline.reviewRun);
      }
    }
  };

  for (const block of blocks) {
    if ('reviewRun' in block) addRun(block.reviewRun);
    if ('structureRevision' in block) addRev(block.structureRevision);
    if (block.kind === 'paragraph') {
      addRev(block.paragraphBreakRevision?.revision);
      walkInlines(block.children);
    } else if (block.kind === 'blockquote' || block.kind === 'toc') {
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
    } else if (block.kind === 'blockImage' && block.caption) {
      walkInlines(block.caption);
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
