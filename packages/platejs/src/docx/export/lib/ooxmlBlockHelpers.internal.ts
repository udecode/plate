import { parseCssColorToHex } from '../../internal/colors';
import { pointToTwip } from '../../internal/units';
import { el, raw, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type { CompiledBlock } from './compileAst';
import { attachReviewRunToInlines } from './compileStoryHelpers';
import type {
  ListPlacement,
  OoxmlBuildContext,
  ScopeContext,
} from './ooxmlContext.internal';
import { buildDrawingXml, wrapReviewRun } from './ooxmlDrawing.internal';
import { buildParagraphXml } from './ooxmlParagraphs.internal';
import type { ReviewRun } from './reviewProjection';

export const buildNumPrXml = (listPlacement: ListPlacement): XmlRaw =>
  el('w:numPr', undefined, [
    el('w:ilvl', { 'w:val': listPlacement.level }),
    el('w:numId', { 'w:val': listPlacement.numberingId }),
  ]);

export const buildReviewBookmarkStarts = (
  ctx: OoxmlBuildContext,
  names: readonly string[] | undefined
): XmlRaw[] =>
  (names ?? []).map((name) =>
    el('w:bookmarkStart', {
      'w:id': ctx.getReviewBookmarkId(name),
      'w:name': name,
    })
  );

export const buildReviewBookmarkEnds = (
  ctx: OoxmlBuildContext,
  names: readonly string[] | undefined
): XmlRaw[] =>
  (names ?? []).map((name) =>
    el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(name) })
  );

export const mergeBlockReviewBookmarks = (
  child: CompiledBlock,
  starts: readonly string[] | undefined,
  ends: readonly string[] | undefined
): CompiledBlock => ({
  ...child,
  ...(starts?.length
    ? { reviewBlockStart: [...starts, ...(child.reviewBlockStart ?? [])] }
    : {}),
  ...(ends?.length
    ? { reviewBlockEnd: [...(child.reviewBlockEnd ?? []), ...ends] }
    : {}),
});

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

const buildAnnotatedParagraphXml = (
  ctx: OoxmlBuildContext,
  pPr: XmlChild,
  content: readonly XmlChild[],
  commentMarkers?: CompiledBlock['commentMarkers'],
  reviewBlockStart?: readonly string[],
  reviewBlockEnd?: readonly string[]
): XmlRaw => {
  const markers = buildBlockCommentMarkers(commentMarkers);

  return el('w:p', undefined, [
    pPr,
    ...buildReviewBookmarkStarts(ctx, reviewBlockStart),
    ...markers.starts,
    ...content,
    ...markers.ends,
    ...buildReviewBookmarkEnds(ctx, reviewBlockEnd),
  ]);
};

export const buildHorizontalRuleXml = (
  ctx: OoxmlBuildContext,
  {
    commentMarkers,
    listPlacement,
    reviewBlockEnd,
    reviewBlockStart,
    reviewRun,
  }: Readonly<{
    commentMarkers?: CompiledBlock['commentMarkers'];
    listPlacement?: ListPlacement;
    reviewBlockEnd?: readonly string[];
    reviewBlockStart?: readonly string[];
    reviewRun?: ReviewRun;
  }>
): XmlRaw => {
  const { styles } = ctx;
  const hrColor = parseCssColorToHex(styles?.hr?.borderColor) ?? 'auto';
  const hrBefore =
    styles?.hr?.marginTopPt !== undefined && styles.hr.marginTopPt >= 0
      ? pointToTwip(styles.hr.marginTopPt)
      : undefined;
  const hrAfter =
    styles?.hr?.marginBottomPt !== undefined && styles.hr.marginBottomPt >= 0
      ? pointToTwip(styles.hr.marginBottomPt)
      : undefined;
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

  return buildAnnotatedParagraphXml(
    ctx,
    el('w:pPr', undefined, [
      listPlacement ? buildNumPrXml(listPlacement) : null,
      isDeletedHr || isInsertedAndDeletedHr ? null : hrBorder,
      hrBefore !== undefined || hrAfter !== undefined
        ? el('w:spacing', {
            ...(hrAfter !== undefined ? { 'w:after': hrAfter } : {}),
            ...(hrBefore !== undefined ? { 'w:before': hrBefore } : {}),
          })
        : null,
      isInsertedAndDeletedHr && reviewRun
        ? el('w:rPr', undefined, [
            ...(hrLastIns ? [el('w:ins', ctx.revisionAttrs(hrLastIns))] : []),
            ...(reviewRun.deletion
              ? [el('w:del', ctx.revisionAttrs(reviewRun.deletion))]
              : []),
          ])
        : null,
      hrRevision
        ? el('w:pPrChange', ctx.revisionAttrs(hrRevision), [
            el(
              'w:pPr',
              undefined,
              isDeletedHr || isInsertedAndDeletedHr ? [hrBorder] : []
            ),
          ])
        : null,
    ]),
    [],
    commentMarkers,
    reviewBlockStart,
    reviewBlockEnd
  );
};

export const buildPageBreakXml = (
  ctx: OoxmlBuildContext,
  block: Extract<CompiledBlock, { kind: 'pageBreak' }>,
  listPlacement: ListPlacement | undefined
): XmlRaw =>
  buildAnnotatedParagraphXml(
    ctx,
    listPlacement
      ? el('w:pPr', undefined, [buildNumPrXml(listPlacement)])
      : null,
    [
      wrapReviewRun(
        ctx,
        el('w:r', undefined, [el('w:br', { 'w:type': 'page' })]),
        block.reviewRun
      ),
    ],
    block.commentMarkers,
    block.reviewBlockStart,
    block.reviewBlockEnd
  );

export const buildBlockEquationXml = (
  ctx: OoxmlBuildContext,
  block: Extract<CompiledBlock, { kind: 'blockEquation' }>,
  listPlacement: ListPlacement | undefined
): XmlRaw[] => {
  const numPr = listPlacement ? [buildNumPrXml(listPlacement)] : [];

  if (block.previousOmml && block.structureRevision && !block.reviewRun) {
    const revAttrs = ctx.revisionAttrs(block.structureRevision);

    return [
      buildAnnotatedParagraphXml(
        ctx,
        el('w:pPr', undefined, [
          ...numPr,
          el('w:rPr', undefined, [el('w:del', revAttrs)]),
        ]),
        [el('w:del', revAttrs, [raw(block.previousOmml)])],
        undefined,
        block.reviewBlockStart
      ),
      buildAnnotatedParagraphXml(
        ctx,
        el('w:pPr', undefined, [
          ...numPr,
          el('w:rPr', undefined, [el('w:ins', revAttrs)]),
        ]),
        [el('w:ins', revAttrs, [raw(block.omml)])],
        block.commentMarkers,
        undefined,
        block.reviewBlockEnd
      ),
    ];
  }

  return [
    buildAnnotatedParagraphXml(
      ctx,
      numPr.length > 0 ? el('w:pPr', undefined, numPr) : null,
      [wrapReviewRun(ctx, raw(block.omml), block.reviewRun)],
      block.commentMarkers,
      block.reviewBlockStart,
      block.reviewBlockEnd
    ),
  ];
};

export const buildBlockImageXml = (
  ctx: OoxmlBuildContext,
  block: Extract<CompiledBlock, { kind: 'blockImage' }>,
  effectiveScope: ScopeContext,
  listPlacement: ListPlacement | undefined
): XmlRaw[] => {
  const drawing = buildDrawingXml(
    ctx,
    block.image,
    effectiveScope.relTarget,
    effectiveScope.maximumWidth,
    block.widthPx,
    block.heightPx,
    block.alt
  );
  const hasCaption = Boolean(block.caption && block.caption.length > 0);
  const hasImageSwap = Boolean(
    block.structureRevision &&
    !block.reviewRun &&
    (block.previousImage !== undefined ||
      block.previousWidthPx !== undefined ||
      block.previousHeightPx !== undefined)
  );
  const imgPPrChildren = [
    listPlacement ? buildNumPrXml(listPlacement) : null,
    block.structureRevision && !hasImageSwap
      ? el('w:pPrChange', ctx.revisionAttrs(block.structureRevision), [
          el('w:pPr'),
        ])
      : null,
  ].filter((child): child is XmlRaw => child !== null);
  const imageContent: XmlChild[] =
    hasImageSwap && block.structureRevision
      ? [
          el('w:del', ctx.revisionAttrs(block.structureRevision), [
            el('w:r', undefined, [
              buildDrawingXml(
                ctx,
                block.previousImage ?? block.image,
                effectiveScope.relTarget,
                effectiveScope.maximumWidth,
                block.previousWidthPx ?? block.widthPx,
                block.previousHeightPx ?? block.heightPx,
                block.alt
              ),
            ]),
          ]),
          el('w:ins', ctx.revisionAttrs(block.structureRevision), [
            el('w:r', undefined, [drawing]),
          ]),
        ]
      : [wrapReviewRun(ctx, el('w:r', undefined, [drawing]), block.reviewRun)];

  const result: XmlRaw[] = [
    buildAnnotatedParagraphXml(
      ctx,
      imgPPrChildren.length > 0 ? el('w:pPr', undefined, imgPPrChildren) : null,
      imageContent,
      block.commentMarkers,
      block.reviewBlockStart,
      hasCaption ? undefined : block.reviewBlockEnd
    ),
  ];

  if (hasCaption && block.caption) {
    const isCheckedImageTask =
      block.isCheckedTaskContinuation === true ||
      (block.listItem?.marker.kind === 'task' &&
        block.listItem.marker.checked &&
        block.listItem.marker.strikethrough);

    result.push(
      buildParagraphXml(
        ctx,
        {
          children: attachReviewRunToInlines(block.caption, block.reviewRun),
          ...(listPlacement
            ? { indentPx: (listPlacement.level + 1) * 24 }
            : {}),
          ...(isCheckedImageTask ? { isCheckedTaskContinuation: true } : {}),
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
      )
    );
  }

  return result;
};
