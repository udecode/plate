import { parseCssColorToHex } from '../../internal/colors';
import { dequal } from '../../internal/plateAdapter.internal';
import { el, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type { CompiledParagraph } from './compileAst';
import {
  mergeRunStyles,
  type ListPlacement,
  type OoxmlBuildContext,
  type ScopeContext,
} from './ooxmlContext.internal';
import { buildInlinesXml } from './ooxmlInlineRuns.internal';
import { pixelToTwip } from './ooxmlStaticParts';
import type { ReviewRun } from './reviewProjection';
import type {
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './styles';
import { pointToTwip } from './wordStyles';

const LTR_ALIGNMENTS: ReadonlyMap<string, string> = new Map([
  ['center', 'center'],
  ['end', 'right'],
  ['justify', 'both'],
  ['left', 'left'],
  ['right', 'right'],
  ['start', 'left'],
]);

const paragraphStylePresetOf = (
  styles: DocxExportStyles | undefined,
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
    return {
      ...styles.body,
      ...styles.taskChecked,
      run: { ...styles.body?.run, ...styles.taskChecked.run },
    };
  }

  return styles?.body;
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
  const inheritsBodyTextIndent =
    !block.isCodeBlock &&
    !block.style?.startsWith('Heading') &&
    scope.paragraphStyle !== 'CommentText' &&
    scope.paragraphStyle !== 'FootnoteText';
  const rawTextIndent =
    preset?.textIndentPt ??
    (inheritsBodyTextIndent ? styles?.body?.textIndentPt : undefined);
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

  if (block.structureRevision) {
    const prevListPlacement = block.previousListItem
      ? block.listItem && dequal(block.previousListItem, block.listItem)
        ? listPlacement
        : ctx.numbering.allocateStatic(block.previousListItem)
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
      el('w:pPrChange', ctx.revisionAttrs(block.structureRevision), [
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
                ...(prevFirstLineIndent !== undefined && prevFirstLineIndent > 0
                  ? { 'w:firstLine': prevFirstLineIndent }
                  : {}),
                ...(prevFirstLineIndent !== undefined && prevFirstLineIndent < 0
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
  const effectiveRunLook = mergeRunStyles(scope.runLook, presetRunLook);
  const runScope: ScopeContext = {
    ...scope,
    runLook: effectiveRunLook,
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
      el('w:bookmarkStart', {
        'w:id': ctx.getReviewBookmarkId(name),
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
    ...buildInlinesXml(ctx, block.children, runScope, effectiveStyle, false),
    ...(trailingRuns ?? []),
    block.pageBreakAfter
      ? el('w:r', undefined, [el('w:br', { 'w:type': 'page' })])
      : null,
    userBookmark ? el('w:bookmarkEnd', { 'w:id': userBookmark.id }) : null,
    headingBookmark
      ? el('w:bookmarkEnd', { 'w:id': headingBookmark.id })
      : null,
    ...reviewEnds.map((name) =>
      el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(name) })
    ),
  ];

  return el('w:p', undefined, children);
};
