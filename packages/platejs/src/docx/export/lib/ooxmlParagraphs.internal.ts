import { el, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type { CompiledParagraph } from './compileAst';
import {
  mergeRunStyles,
  type ListPlacement,
  type OoxmlBuildContext,
  type ScopeContext,
} from './ooxmlContext.internal';
import { buildInlinesXml } from './ooxmlInlineRuns.internal';
import {
  buildParagraphPropertiesXml,
  paragraphStylePresetOf,
} from './ooxmlParagraphProps.internal';
import type { ReviewRun } from './reviewProjection';
import type { DocxRunStyle } from './styles';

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
