import { parseCssColorToHex } from '../../internal/colors';
import { isValidCaptionCategory } from '../../internal/wordFields';
import { el, raw, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import { isQuoteParagraphBlock, type CompiledBlock } from './compileAst';
import type {
  ListPlacement,
  OoxmlBuildContext,
  ScopeContext,
} from './ooxmlContext.internal';
import {
  attachReviewRunToCompiledInlines,
  buildDrawingXml,
  wrapReviewRun,
} from './ooxmlInlineRuns.internal';
import { listTextIndent } from './ooxmlNumbering';
import { buildParagraphXml } from './ooxmlParagraphs.internal';
import { narrowedWidth } from './ooxmlStaticParts';
import { buildTableXml } from './ooxmlTables.internal';
import type { ReviewRun } from './reviewProjection';
import { pointToTwip } from './wordStyles';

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

  return el('w:p', undefined, [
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
    ...(reviewBlockStart ?? []).map((name) =>
      el('w:bookmarkStart', {
        'w:id': ctx.getReviewBookmarkId(name),
        'w:name': name,
      })
    ),
    ...markers.starts,
    ...markers.ends,
    ...(reviewBlockEnd ?? []).map((name) =>
      el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(name) })
    ),
  ]);
};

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
                'w:id': ctx.getReviewBookmarkId(name),
                'w:name': name,
              })
            ),
            ...markers.starts,
            wrapReviewRun(
              ctx,
              el('w:r', undefined, [el('w:br', { 'w:type': 'page' })]),
              block.reviewRun
            ),
            ...markers.ends,
            ...(block.reviewBlockEnd ?? []).map((name) =>
              el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(name) })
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

        if (block.previousOmml && block.structureRevision && !block.reviewRun) {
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
              el('w:del', ctx.revisionAttrs(block.structureRevision)),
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
              el('w:ins', ctx.revisionAttrs(block.structureRevision)),
            ]),
          ]);

          out.push(
            el('w:p', undefined, [
              eqDelPPr,
              ...(block.reviewBlockStart ?? []).map((name) =>
                el('w:bookmarkStart', {
                  'w:id': ctx.getReviewBookmarkId(name),
                  'w:name': name,
                })
              ),
              el('w:del', ctx.revisionAttrs(block.structureRevision), [
                raw(block.previousOmml),
              ]),
            ]),
            el('w:p', undefined, [
              eqInsPPr,
              ...markers.starts,
              el('w:ins', ctx.revisionAttrs(block.structureRevision), [
                raw(block.omml),
              ]),
              ...markers.ends,
              ...(block.reviewBlockEnd ?? []).map((name) =>
                el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(name) })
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
                'w:id': ctx.getReviewBookmarkId(name),
                'w:name': name,
              })
            ),
            ...markers.starts,
            wrapReviewRun(ctx, raw(block.omml), block.reviewRun),
            ...markers.ends,
            ...(block.reviewBlockEnd ?? []).map((name) =>
              el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(name) })
            ),
          ])
        );
        break;
      }
      case 'blockImage': {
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
            : [
                wrapReviewRun(
                  ctx,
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
                'w:id': ctx.getReviewBookmarkId(name),
                'w:name': name,
              })
            ),
            ...markers.starts,
            ...imageContent,
            ...markers.ends,
            ...(!hasCaption ? (block.reviewBlockEnd ?? []) : []).map((name) =>
              el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(name) })
            ),
          ])
        );
        if (hasCaption && block.caption) {
          const isCheckedImageTask =
            block.isCheckedTaskContinuation === true ||
            (block.listItem?.marker.kind === 'task' &&
              block.listItem.marker.checked &&
              block.listItem.marker.strikethrough);

          const captionXml = buildParagraphXml(
            ctx,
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
                  'w:id': ctx.getReviewBookmarkId(name),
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
            el('w:p', undefined, [
              el('w:pPr', undefined, [
                el('w:numPr', undefined, [
                  el('w:ilvl', { 'w:val': listPlacement.level }),
                  el('w:numId', { 'w:val': listPlacement.numberingId }),
                ]),
              ]),
              ...(block.reviewBlockStart ?? []).map((name) =>
                el('w:bookmarkStart', {
                  'w:id': ctx.getReviewBookmarkId(name),
                  'w:name': name,
                })
              ),
            ])
          );
        } else if (!hasTableCells && block.reviewBlockStart?.length) {
          for (const name of block.reviewBlockStart) {
            out.push(
              el('w:bookmarkStart', {
                'w:id': ctx.getReviewBookmarkId(name),
                'w:name': name,
              })
            );
          }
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
          for (const name of block.reviewBlockEnd) {
            out.push(
              el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(name) })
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
          block.reviewRun ? wrapReviewRun(ctx, node, block.reviewRun) : node;
        const isDeletedTocField = Boolean(block.reviewRun?.deletion);
        const captionFieldBeginRuns: XmlRaw[] | undefined = validCaptionCategory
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
                ctx,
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
            sdtContentXml.push(
              ...buildBlocksXml(ctx, [tocChild], effectiveScope)
            );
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
