import { parseCssColorToHex } from '../../internal/colors';
import { buildNumPrXml, listTextIndent } from '../../internal/numbering';
import { pointToTwip } from '../../internal/units';
import {
  bookmarkStart,
  bookmarkEnd,
  commentStart,
  commentEnd,
  isValidCaptionCategory,
} from '../../internal/wordFields';
import { el, raw, type XmlChild, type XmlRaw } from '../../internal/xmlTree';
import { type CompiledBlock, isQuoteParagraphBlock } from './compileAst';
import { attachReviewRunToInlines } from './compileStoryHelpers';
import type {
  ListPlacement,
  OoxmlBuildContext,
  ScopeContext,
} from './ooxmlContext.internal';
import { buildDrawingXml, wrapReviewRun } from './ooxmlInlineRuns.internal';
import { narrowedWidth } from './ooxmlPageContext.internal';
import { buildParagraphXml } from './ooxmlParagraphs.internal';
import { buildTableXml } from './ooxmlTables.internal';
import type { ReviewRun } from './reviewProjection';

export const buildReviewBookmarkStarts = (
  ctx: OoxmlBuildContext,
  names: readonly string[] | undefined
): XmlRaw[] =>
  (names ?? []).map((name) =>
    bookmarkStart(ctx.getReviewBookmarkId(name), name)
  );

export const buildReviewBookmarkEnds = (
  ctx: OoxmlBuildContext,
  names: readonly string[] | undefined
): XmlRaw[] =>
  (names ?? []).map((name) => bookmarkEnd(ctx.getReviewBookmarkId(name)));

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
      starts.push(commentStart(marker.id));
    } else {
      ends.push(...commentEnd(marker.id));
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

const buildHorizontalRuleXml = (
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

const buildPageBreakXml = (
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

const buildBlockEquationXml = (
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

const buildBlockImageXml = (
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

const buildListCarrierParagraph = (
  ctx: OoxmlBuildContext,
  listPlacement: ListPlacement,
  reviewBlockStart?: readonly string[]
): XmlRaw =>
  el('w:p', undefined, [
    el('w:pPr', undefined, [buildNumPrXml(listPlacement)]),
    ...buildReviewBookmarkStarts(ctx, reviewBlockStart),
  ]);

export const buildBlocksXml = (
  ctx: OoxmlBuildContext,
  blocks: readonly CompiledBlock[],
  scope: ScopeContext,
  onEmitted?: (block: CompiledBlock, count: number) => void
): XmlRaw[] => {
  const out: XmlRaw[] = [];

  for (const block of blocks) {
    const beforeCount = out.length;
    const listPlacement = block.listItem
      ? ctx.numbering.allocate(block.listItem)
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
        out.push(buildParagraphXml(ctx, block, effectiveScope, listPlacement));
        break;
      }
      case 'horizontalRule': {
        out.push(
          buildHorizontalRuleXml(ctx, {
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
        out.push(buildPageBreakXml(ctx, block, listPlacement));
        break;
      }
      case 'blockEquation': {
        out.push(...buildBlockEquationXml(ctx, block, listPlacement));
        break;
      }
      case 'blockImage': {
        out.push(
          ...buildBlockImageXml(ctx, block, effectiveScope, listPlacement)
        );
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
              ctx,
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
          out.push(
            buildListCarrierParagraph(
              ctx,
              listPlacement,
              block.reviewBlockStart
            )
          );
        }
        quoteBlocks.forEach((child, index) => {
          const isFirst = index === 0;
          const isLast = index === quoteBlocks.length - 1;

          if (isQuoteParagraphBlock(child)) {
            out.push(
              buildParagraphXml(
                ctx,
                {
                  ...child,
                  style: 'Quote',
                  ...(listPlacement && !isFirst && child.indentPx === undefined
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
              buildHorizontalRuleXml(ctx, {
                commentMarkers: child.commentMarkers,
                listPlacement,
                reviewBlockEnd: isLast ? block.reviewBlockEnd : undefined,
                reviewBlockStart: block.reviewBlockStart,
                reviewRun: child.reviewRun,
              })
            );
          } else {
            const childWithBookmarks = mergeBlockReviewBookmarks(
              child,
              isFirst && (!listPlacement || firstTakesListMarker)
                ? block.reviewBlockStart
                : undefined,
              isLast ? block.reviewBlockEnd : undefined
            );

            out.push(
              ...buildBlocksXml(ctx, [childWithBookmarks], {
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
          !listPlacement && hasTableCells ? block.reviewBlockStart : undefined;
        const inlineEnds = hasTableCells ? block.reviewBlockEnd : undefined;

        if (listPlacement) {
          out.push(
            buildListCarrierParagraph(
              ctx,
              listPlacement,
              block.reviewBlockStart
            )
          );
        } else if (!hasTableCells && block.reviewBlockStart?.length) {
          out.push(...buildReviewBookmarkStarts(ctx, block.reviewBlockStart));
        }
        out.push(
          buildTableXml(
            ctx,
            block,
            effectiveScope,
            (cellBlocks, cellScope) =>
              buildBlocksXml(ctx, cellBlocks, cellScope),
            inlineStarts,
            inlineEnds
          )
        );
        if (!hasTableCells && block.reviewBlockEnd?.length) {
          out.push(...buildReviewBookmarkEnds(ctx, block.reviewBlockEnd));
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
              ? [el('w:pPr', undefined, [el('w:ind', { 'w:left': sepIndent })])]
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

                return mergeBlockReviewBookmarks(
                  withMarkers,
                  isFirst ? block.reviewBlockStart : undefined,
                  isLast ? block.reviewBlockEnd : undefined
                );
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
        const fieldRun = (inner: XmlRaw) =>
          wrapReviewRun(ctx, el('w:r', undefined, [inner]), block.reviewRun);
        const captionFieldBeginRuns = validCaptionCategory
          ? [
              fieldRun(el('w:fldChar', { 'w:fldCharType': 'begin' })),
              fieldRun(
                el(
                  block.reviewRun?.deletion ? 'w:delInstrText' : 'w:instrText',
                  { 'xml:space': 'preserve' },
                  [` TOC \\h \\z \\c "${validCaptionCategory}" `]
                )
              ),
              fieldRun(el('w:fldChar', { 'w:fldCharType': 'separate' })),
            ]
          : undefined;
        const captionFieldEndRuns = validCaptionCategory
          ? [fieldRun(el('w:fldChar', { 'w:fldCharType': 'end' }))]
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
                ctx,
                block.reviewRun
                  ? {
                      ...tocChild,
                      children: attachReviewRunToInlines(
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
            sdtContentXml.push(
              ...buildBlocksXml(ctx, [tocChild], effectiveScope)
            );
          }
        });
        if (captionFieldEndRuns && tocChildren.at(-1)?.kind !== 'paragraph') {
          sdtContentXml.push(el('w:p', undefined, captionFieldEndRuns));
        }

        out.push(
          el('w:sdt', undefined, [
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
          ])
        );
        break;
      }
    }
    if (onEmitted) onEmitted(block, out.length - beforeCount);
  }

  return out;
};
