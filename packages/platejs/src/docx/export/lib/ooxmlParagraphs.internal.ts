import { parseCssColorToHex } from '../../internal/colors';
import { buildNumPrXml } from '../../internal/numbering';
import { dequal } from '../../internal/plateAdapter.internal';
import { pixelToTwip, pointToTwip } from '../../internal/units';
import { bookmarkStart, bookmarkEnd } from '../../internal/wordFields';
import {
  writeParagraphLayout,
  writeParagraphFlow,
  writeTabStops,
} from '../../internal/wordProperties';
import {
  wordVal,
  el,
  type XmlChild,
  type XmlRaw,
} from '../../internal/xmlTree';
import type { CompiledParagraph } from './compileAst';
import {
  type ListPlacement,
  type OoxmlBuildContext,
  type ScopeContext,
  mergeRunStyles,
} from './ooxmlContext.internal';
import { buildInlinesXml } from './ooxmlInlineRuns.internal';
import type { ReviewRun } from './reviewProjection';
import type {
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './styles';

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

const paragraphStylePresetOf = (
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
  return el('w:pPrChange', ctx.revisionAttrs(block.structureRevision), [
    el('w:pPr', undefined, [
      block.previousStyle && block.previousStyle !== 'Normal'
        ? wordVal('pStyle', block.previousStyle)
        : null,
      prevListPlacement ? buildNumPrXml(prevListPlacement) : null,
      ...writeParagraphLayout({
        before: twipPx(block.previousSpaceBeforePx, 'gte0'),
        after: twipPx(block.previousSpaceAfterPx, 'gte0'),
        line: lineTwips(block.previousLineHeight),
        left: prevListPlacement
          ? undefined
          : twipPx(block.previousIndentPx, 'gt0'),
        right: twipPx(block.previousIndentEndPx, 'gt0'),
        firstLine: prevListPlacement
          ? undefined
          : twipPx(block.previousFirstLineIndentPx, 'nz'),
        align: block.previousAlign,
      }),
    ]),
  ]);
};

const buildParagraphPropertiesXml = (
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
  const pPrChildren: XmlChild[] = [
    effectiveStyle && effectiveStyle !== 'Normal'
      ? wordVal('pStyle', effectiveStyle)
      : null,
    ...writeParagraphFlow(block),
    listPlacement ? buildNumPrXml(listPlacement) : null,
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
    pPrChildren.push(writeTabStops(block.tabStops));
  }

  const presetOwnsMargins =
    preset !== styles?.body &&
    effectiveStyle !== 'Quote' &&
    !effectiveStyle?.startsWith('Heading');
  const inheritsBodyTextIndent =
    !block.isCodeBlock &&
    !block.style?.startsWith('Heading') &&
    scope.paragraphStyle !== 'CommentText' &&
    scope.paragraphStyle !== 'FootnoteText';
  const rawTextIndent =
    preset?.textIndentPt ??
    (inheritsBodyTextIndent ? styles?.body?.textIndentPt : undefined);
  pPrChildren.push(
    ...writeParagraphLayout({
      before:
        twipPx(block.spaceBeforePx, 'gte0') ??
        (presetOwnsMargins ? twipPt(preset?.marginTopPt, 'gte0') : undefined),
      after:
        twipPx(block.spaceAfterPx, 'gte0') ??
        (presetOwnsMargins
          ? twipPt(preset?.marginBottomPt, 'gte0')
          : undefined),
      line: lineTwips(effectiveLineHeight),
      left: listPlacement ? undefined : twipPx(block.indentPx, 'gt0'),
      right:
        twipPx(block.indentEndPx, 'gt0') ??
        twipPt(preset?.marginRightPt, 'gt0'),
      firstLine: listPlacement
        ? undefined
        : (twipPx(block.firstLineIndentPx, 'nz') ??
          twipPt(rawTextIndent, 'nz')),
      align: effectiveAlign,
    })
  );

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

export const buildParagraphXml = (
  ctx: OoxmlBuildContext,
  block: CompiledParagraph,
  scope: ScopeContext,
  listPlacement?: ListPlacement,
  extraReviewStarts?: readonly string[],
  extraReviewEnds?: readonly string[],
  leadingRuns?: readonly XmlRaw[],
  paragraphMarkReviewRun?: ReviewRun,
  trailingRuns?: readonly XmlRaw[]
): XmlRaw => {
  const { styles } = ctx;
  const isTaskChecked =
    block.isCheckedTaskContinuation === true ||
    (block.listItem?.marker.kind === 'task' &&
      block.listItem.marker.checked &&
      block.listItem.marker.strikethrough);
  const preset = paragraphStylePresetOf(styles, block, isTaskChecked);
  const effectiveStyle =
    block.style ??
    (block.isCodeBlock ? 'HTMLPreformatted' : scope.paragraphStyle);

  const pPrChildren = buildParagraphPropertiesXml(
    ctx,
    block,
    scope,
    preset,
    effectiveStyle,
    listPlacement,
    paragraphMarkReviewRun
  );

  const presetRunLook: DocxRunStyle | undefined =
    effectiveStyle === 'Quote'
      ? undefined
      : effectiveStyle?.startsWith('Heading')
        ? isTaskChecked
          ? styles?.taskChecked?.run
          : undefined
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
  const runScope: ScopeContext = {
    ...scope,
    runLook: mergeRunStyles(scope.runLook, presetRunLook),
  };

  const primaryOpaqueKey =
    (block.bookmark && block.bookmark !== block.namedBookmark
      ? block.bookmark
      : undefined) ??
    block.bookmarkAliases?.find(
      (alias) => alias && alias !== block.namedBookmark
    );
  const candidateHeadingBookmark = primaryOpaqueKey
    ? ctx.opaqueBookmarks.get(primaryOpaqueKey)
    : undefined;
  const headingBookmark =
    candidateHeadingBookmark &&
    !ctx.emittedBookmarkIds.has(candidateHeadingBookmark.id)
      ? candidateHeadingBookmark
      : undefined;

  if (headingBookmark) {
    ctx.emittedBookmarkIds.add(headingBookmark.id);
  }

  const candidateUserBookmark = block.namedBookmark
    ? ctx.namedBookmarksByLower.get(block.namedBookmark.toLowerCase())
    : undefined;
  const userBookmark =
    candidateUserBookmark &&
    candidateUserBookmark.name === block.namedBookmark &&
    !ctx.emittedBookmarkIds.has(candidateUserBookmark.id)
      ? candidateUserBookmark
      : undefined;

  if (userBookmark) {
    ctx.emittedBookmarkIds.add(userBookmark.id);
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
      bookmarkStart(ctx.getReviewBookmarkId(name), name)
    ),
    headingBookmark
      ? bookmarkStart(headingBookmark.id, headingBookmark.name)
      : null,
    userBookmark ? bookmarkStart(userBookmark.id, userBookmark.name) : null,
    ...(leadingRuns ?? []),
    ...buildInlinesXml(ctx, block.children, runScope, effectiveStyle, false),
    ...(trailingRuns ?? []),
    block.pageBreakAfter
      ? el('w:r', undefined, [el('w:br', { 'w:type': 'page' })])
      : null,
    userBookmark ? bookmarkEnd(userBookmark.id) : null,
    headingBookmark ? bookmarkEnd(headingBookmark.id) : null,
    ...reviewEnds.map((name) => bookmarkEnd(ctx.getReviewBookmarkId(name))),
  ];

  return el('w:p', undefined, children);
};
