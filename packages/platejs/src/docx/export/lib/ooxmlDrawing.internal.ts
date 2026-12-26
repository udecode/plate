import { parseCssColorToHex } from '../../internal/colors';
import type { DocxRunMarks } from '../../internal/docxMappingTypes.internal';
import { pixelToEmu, pointToHalfPt, twipToEmu } from '../../internal/units';
import { el, raw, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type {
  OoxmlBuildContext,
  StoryRelTarget,
} from './ooxmlContext.internal';
import { NS } from './ooxmlPageContext.internal';
import type { ResolvedDocxImage } from './outputSafety';
import type { DocxRevision, ReviewRun } from './reviewProjection';
import type { DocxExportStyles, DocxRunStyle } from './styles';
import { runStyleToStyleRun } from './wordStyles';

type RunPropSlot = Readonly<{ key: string; xml: XmlRaw }>;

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

export const buildDrawingXml = (
  ctx: OoxmlBuildContext,
  image: ResolvedDocxImage,
  relTarget: StoryRelTarget,
  maximumWidthTwips: number,
  widthPx: number | undefined,
  heightPx: number | undefined,
  alt: string | undefined
): XmlRaw => {
  const { fileName, id, relId } = ctx.embedImage(image, relTarget);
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
      el('wp:docPr', { ...(alt ? { descr: alt } : {}), id, name: fileName }),
      el('a:graphic', undefined, [
        el('a:graphicData', { uri: NS.pic }, [
          el('pic:pic', undefined, [
            el('pic:nvPicPr', undefined, [
              el('pic:cNvPr', { descr: alt ?? '', id, name: fileName }),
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
  ctx: OoxmlBuildContext,
  runMarks: DocxRunMarks | undefined,
  look: ReturnType<typeof runStyleToStyleRun>,
  hyperlink: boolean,
  paragraphStyle: string | undefined
): RunPropSlot[] => {
  const { styles } = ctx;
  const semantic = runMarks?.code
    ? runMarks.kbd
      ? 'codeKeyboard'
      : 'code'
    : runMarks?.kbd
      ? 'keyboard'
      : undefined;
  const styleId = ctx.wordStyles.runStyle({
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
    ? ctx.registerFont(runMarks.fontFamily)
    : undefined;

  if (authorFont) {
    slots.push({
      key: 'rFonts',
      xml: el('w:rFonts', { 'w:ascii': authorFont, 'w:hAnsi': authorFont }),
    });
  }
  if (runMarks?.bold) slots.push({ key: 'b', xml: el('w:b') });
  if (runMarks?.italic) slots.push({ key: 'i', xml: el('w:i') });
  if (runMarks?.strikethrough) {
    slots.push({ key: 'strike', xml: el('w:strike', { 'w:val': 'true' }) });
  }
  const authorColor = parseCssColorToHex(runMarks?.color);

  if (authorColor) {
    slots.push({ key: 'color', xml: el('w:color', { 'w:val': authorColor }) });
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
    slots.push({ key: 'sz', xml: el('w:sz', { 'w:val': authorSizeHalfPt }) });
  }
  const authorBg = parseCssColorToHex(runMarks?.backgroundColor);

  if (runMarks?.highlight && !authorBg) {
    const customBg = parseCssColorToHex(styles?.highlight?.backgroundColor);

    slots.push(
      customBg
        ? {
            key: 'shd',
            xml: el('w:shd', { 'w:fill': customBg, 'w:val': 'clear' }),
          }
        : { key: 'highlight', xml: el('w:highlight', { 'w:val': 'yellow' }) }
    );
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

const wrapSingleRevision = (
  ctx: OoxmlBuildContext,
  inner: XmlRaw,
  rev: DocxRevision,
  plainTag: 'w:del' | 'w:ins',
  moveTag: 'w:moveFrom' | 'w:moveTo'
): XmlRaw => {
  if (rev.move === undefined) {
    return el(plainTag, ctx.revisionAttrs(rev), [inner]);
  }
  const rangeId = ctx.allocateBookmarkId();

  return raw(
    el(`${moveTag}RangeStart`, {
      ...ctx.revisionAttrs(rev),
      'w:id': rangeId,
      'w:name': rev.move,
    }).xml +
      el(moveTag, ctx.revisionAttrs(rev), [inner]).xml +
      el(`${moveTag}RangeEnd`, { 'w:id': rangeId }).xml
  );
};

export const wrapReviewRun = (
  ctx: OoxmlBuildContext,
  runXml: XmlRaw,
  reviewRun: ReviewRun | undefined
): XmlRaw => {
  if (!reviewRun) return runXml;
  let outer = reviewRun.deletion
    ? wrapSingleRevision(ctx, runXml, reviewRun.deletion, 'w:del', 'w:moveFrom')
    : runXml;

  for (const insertion of reviewRun.insertionsOuterFirst.toReversed()) {
    outer = wrapSingleRevision(ctx, outer, insertion, 'w:ins', 'w:moveTo');
  }

  return outer;
};

export const buildRunXml = (
  ctx: OoxmlBuildContext,
  content: XmlRaw,
  marks: DocxRunMarks | undefined,
  lookStyle: DocxRunStyle | undefined,
  hyperlink: boolean,
  paragraphStyle: string | undefined,
  reviewRun: ReviewRun | undefined,
  previousMarks?: DocxRunMarks
): XmlRaw => {
  const look = runStyleToStyleRun(lookStyle, ctx.registerFont);
  const rPrChildren: XmlChild[] = [
    ...sortRunProps(
      buildRunPropSlots(ctx, marks, look, hyperlink, paragraphStyle)
    ),
  ];

  if (reviewRun?.format) {
    rPrChildren.push(
      el('w:rPrChange', ctx.revisionAttrs(reviewRun.format), [
        el(
          'w:rPr',
          undefined,
          sortRunProps(
            buildRunPropSlots(
              ctx,
              previousMarks,
              look,
              hyperlink,
              paragraphStyle
            )
          )
        ),
      ])
    );
  }

  return wrapReviewRun(
    ctx,
    el('w:r', undefined, [el('w:rPr', undefined, rPrChildren), content]),
    reviewRun
  );
};

export const resolvePlaceholderLook = (
  styles: DocxExportStyles | undefined,
  placeholder: 'equation' | 'toc' | true | undefined
): DocxRunStyle | undefined => {
  if (!placeholder || !styles?.placeholder) return undefined;
  const { equation, toc, ...base } = styles.placeholder;

  if (placeholder === 'equation' && equation) return { ...base, ...equation };
  if (placeholder === 'toc' && toc) return { ...base, ...toc };

  return base;
};
