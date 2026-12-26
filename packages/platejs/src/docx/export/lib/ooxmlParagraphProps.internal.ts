import { parseCssColorToHex } from '../../internal/colors';
import { dequal } from '../../internal/plateAdapter.internal';
import { pixelToTwip, pointToTwip } from '../../internal/units';
import { el, type XmlChild } from '../../internal/xmlWriter';
import type { CompiledParagraph } from './compileAst';
import type {
  ListPlacement,
  OoxmlBuildContext,
  ScopeContext,
} from './ooxmlContext.internal';
import type { ReviewRun } from './reviewProjection';
import type { DocxExportStyles, DocxParagraphStyle } from './styles';

const LTR_ALIGNMENTS: ReadonlyMap<string, string> = new Map([
  ['center', 'center'],
  ['end', 'right'],
  ['justify', 'both'],
  ['left', 'left'],
  ['right', 'right'],
  ['start', 'left'],
]);

const validNum = (
  value: number | undefined,
  mode: 'gt0' | 'gte0' | 'nz'
): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  (mode === 'gt0' ? value > 0 : mode === 'gte0' ? value >= 0 : value !== 0);

const twipPx = (value: number | undefined, mode: 'gt0' | 'gte0' | 'nz') =>
  validNum(value, mode) ? pixelToTwip(value) : undefined;

const twipPt = (value: number | undefined, mode: 'gt0' | 'gte0' | 'nz') =>
  validNum(value, mode) ? pointToTwip(value) : undefined;

const lineTwips = (value: number | undefined) =>
  validNum(value, 'gt0') ? Math.round(value * 240) : undefined;

const toggleEl = (tag: string, value: boolean | undefined): XmlChild =>
  value === true ? el(tag) : value === false ? el(tag, { 'w:val': '0' }) : null;

const numPrEl = (placement: ListPlacement | undefined): XmlChild =>
  placement
    ? el('w:numPr', undefined, [
        el('w:ilvl', { 'w:val': placement.level }),
        el('w:numId', { 'w:val': placement.numberingId }),
      ])
    : null;

export const paragraphStylePresetOf = (
  styles: DocxExportStyles | undefined,
  block: CompiledParagraph,
  isTaskChecked: boolean
): DocxParagraphStyle | undefined => {
  if (block.isCodeBlock) return styles?.codeBlock;
  if (block.style === 'Quote') return styles?.blockquote;
  const basePreset = block.style?.startsWith('Heading')
    ? styles?.headings?.[Number(block.style.slice(7)) as 1 | 2 | 3 | 4 | 5 | 6]
    : styles?.body;

  if (isTaskChecked && styles?.taskChecked) {
    return {
      ...basePreset,
      ...styles.taskChecked,
      run: { ...basePreset?.run, ...styles.taskChecked.run },
    };
  }

  return basePreset;
};

const buildSpacingXml = (
  before: number | undefined,
  after: number | undefined,
  line: number | undefined
): XmlChild =>
  before !== undefined || after !== undefined || line !== undefined
    ? el('w:spacing', {
        ...(before !== undefined ? { 'w:before': before } : {}),
        ...(after !== undefined ? { 'w:after': after } : {}),
        ...(line !== undefined ? { 'w:line': line } : {}),
        'w:lineRule': 'auto',
      })
    : null;

const buildIndentXml = (
  left: number | undefined,
  right: number | undefined,
  firstLine: number | undefined
): XmlChild =>
  left !== undefined || right !== undefined || firstLine !== undefined
    ? el('w:ind', {
        ...(firstLine !== undefined && firstLine > 0
          ? { 'w:firstLine': firstLine }
          : {}),
        ...(firstLine !== undefined && firstLine < 0
          ? { 'w:hanging': Math.abs(firstLine) }
          : {}),
        ...(left !== undefined ? { 'w:left': left } : {}),
        ...(right !== undefined ? { 'w:right': right } : {}),
      })
    : null;

const buildStructureRevisionPPrChange = (
  ctx: OoxmlBuildContext,
  block: CompiledParagraph,
  listPlacement: ListPlacement | undefined
): XmlChild => {
  if (!block.structureRevision) return null;
  const prevListPlacement = block.previousListItem
    ? block.listItem && dequal(block.previousListItem, block.listItem)
      ? listPlacement
      : ctx.numbering.allocateStatic(block.previousListItem)
    : undefined;
  const prevWordAlign = block.previousAlign
    ? LTR_ALIGNMENTS.get(block.previousAlign)
    : undefined;

  return el('w:pPrChange', ctx.revisionAttrs(block.structureRevision), [
    el('w:pPr', undefined, [
      block.previousStyle && block.previousStyle !== 'Normal'
        ? el('w:pStyle', { 'w:val': block.previousStyle })
        : null,
      numPrEl(prevListPlacement),
      buildSpacingXml(
        twipPx(block.previousSpaceBeforePx, 'gte0'),
        twipPx(block.previousSpaceAfterPx, 'gte0'),
        lineTwips(block.previousLineHeight)
      ),
      buildIndentXml(
        prevListPlacement ? undefined : twipPx(block.previousIndentPx, 'gt0'),
        twipPx(block.previousIndentEndPx, 'gt0'),
        prevListPlacement
          ? undefined
          : twipPx(block.previousFirstLineIndentPx, 'nz')
      ),
      prevWordAlign ? el('w:jc', { 'w:val': prevWordAlign }) : null,
    ]),
  ]);
};

export const buildParagraphPropertiesXml = (
  ctx: OoxmlBuildContext,
  block: CompiledParagraph,
  scope: ScopeContext,
  preset: DocxParagraphStyle | undefined,
  effectiveStyle: string | undefined,
  listPlacement: ListPlacement | undefined,
  paragraphMarkReviewRun: ReviewRun | undefined
): XmlChild[] => {
  const { styles } = ctx;
  const effectiveAlign = block.align ?? scope.align ?? preset?.align;
  const effectiveLineHeight =
    block.lineHeight ??
    scope.lineHeight ??
    (preset === styles?.body ? undefined : preset?.lineHeight);
  const wordAlign = effectiveAlign
    ? LTR_ALIGNMENTS.get(effectiveAlign)
    : undefined;
  const pPrChildren: XmlChild[] = [
    effectiveStyle && effectiveStyle !== 'Normal'
      ? el('w:pStyle', { 'w:val': effectiveStyle })
      : null,
    toggleEl('w:keepNext', block.keepNext),
    toggleEl('w:keepLines', block.keepLines),
    block.pageBreakBefore ? el('w:pageBreakBefore') : null,
    toggleEl('w:widowControl', block.widowControl),
    numPrEl(listPlacement),
  ].filter((child) => child !== null);

  const codeBg = block.isCodeBlock
    ? parseCssColorToHex(styles?.codeBlock?.backgroundColor)
    : undefined;

  if (codeBg) {
    const edgeAttrs = {
      'w:color': 'FFFFFF',
      'w:space': '3',
      'w:sz': '0',
      'w:val': 'single',
    };

    pPrChildren.push(
      el(
        'w:pBdr',
        undefined,
        ['top', 'left', 'bottom', 'right'].map((side) =>
          el(`w:${side}`, edgeAttrs)
        )
      ),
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

  const presetOwnsMargins =
    preset !== styles?.body &&
    effectiveStyle !== 'Quote' &&
    !effectiveStyle?.startsWith('Heading');
  const spacingXml = buildSpacingXml(
    twipPx(block.spaceBeforePx, 'gte0') ??
      (presetOwnsMargins ? twipPt(preset?.marginTopPt, 'gte0') : undefined),
    twipPx(block.spaceAfterPx, 'gte0') ??
      (presetOwnsMargins ? twipPt(preset?.marginBottomPt, 'gte0') : undefined),
    lineTwips(effectiveLineHeight)
  );

  if (spacingXml) pPrChildren.push(spacingXml);

  const inheritsBodyTextIndent =
    !block.isCodeBlock &&
    !block.style?.startsWith('Heading') &&
    scope.paragraphStyle !== 'CommentText' &&
    scope.paragraphStyle !== 'FootnoteText';
  const rawTextIndent =
    preset?.textIndentPt ??
    (inheritsBodyTextIndent ? styles?.body?.textIndentPt : undefined);
  const indentXml = buildIndentXml(
    listPlacement ? undefined : twipPx(block.indentPx, 'gt0'),
    twipPx(block.indentEndPx, 'gt0') ?? twipPt(preset?.marginRightPt, 'gt0'),
    listPlacement
      ? undefined
      : (twipPx(block.firstLineIndentPx, 'nz') ?? twipPt(rawTextIndent, 'nz'))
  );

  if (indentXml) pPrChildren.push(indentXml);
  if (wordAlign) pPrChildren.push(el('w:jc', { 'w:val': wordAlign }));

  const paraMarkRun = paragraphMarkReviewRun ?? block.reviewRun;

  if (block.paragraphBreakRevision) {
    pPrChildren.push(
      el('w:rPr', undefined, [
        el(
          block.paragraphBreakRevision.kind === 'del' ? 'w:del' : 'w:ins',
          ctx.revisionAttrs(block.paragraphBreakRevision.revision)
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
        ...(paraIns ? [el('w:ins', ctx.revisionAttrs(paraIns))] : []),
        ...(paraMarkRun.deletion
          ? [el('w:del', ctx.revisionAttrs(paraMarkRun.deletion))]
          : []),
      ])
    );
  }

  const pPrChangeXml = buildStructureRevisionPPrChange(
    ctx,
    block,
    listPlacement
  );

  if (pPrChangeXml) pPrChildren.push(pPrChangeXml);

  return pPrChildren;
};
