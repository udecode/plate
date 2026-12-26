import { parseCssColorToHex } from '../../internal/colors';
import type { DocxRunMarks } from '../../internal/docxMappingTypes.internal';
import { pixelToEmu } from '../../internal/units';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import { el, raw, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type { CompiledInline } from './compileAst';
import {
  mergeRunStyles,
  type OoxmlBuildContext,
  type ScopeContext,
  type StoryRelTarget,
} from './ooxmlContext.internal';
import { NS, twipToEmu } from './ooxmlStaticParts';
import type { ResolvedDocxImage } from './outputSafety';
import type { ReviewRun } from './reviewProjection';
import type { DocxExportStyles, DocxRunStyle } from './styles';
import { pointToHalfPt, runStyleToStyleRun } from './wordStyles';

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

export const wrapReviewRun = (
  ctx: OoxmlBuildContext,
  runXml: XmlRaw,
  reviewRun: ReviewRun | undefined
): XmlRaw => {
  if (!reviewRun) return runXml;
  let outer = runXml;

  if (reviewRun.deletion) {
    if (reviewRun.deletion.move !== undefined) {
      const rangeId = ctx.allocateBookmarkId();

      outer = raw(
        el('w:moveFromRangeStart', {
          ...ctx.revisionAttrs(reviewRun.deletion),
          'w:id': rangeId,
          'w:name': reviewRun.deletion.move,
        }).xml +
          el('w:moveFrom', ctx.revisionAttrs(reviewRun.deletion), [outer]).xml +
          el('w:moveFromRangeEnd', { 'w:id': rangeId }).xml
      );
    } else {
      outer = el('w:del', ctx.revisionAttrs(reviewRun.deletion), [outer]);
    }
  }
  for (const insertion of reviewRun.insertionsOuterFirst.toReversed()) {
    if (insertion.move !== undefined) {
      const rangeId = ctx.allocateBookmarkId();

      outer = raw(
        el('w:moveToRangeStart', {
          ...ctx.revisionAttrs(insertion),
          'w:id': rangeId,
          'w:name': insertion.move,
        }).xml +
          el('w:moveTo', ctx.revisionAttrs(insertion), [outer]).xml +
          el('w:moveToRangeEnd', { 'w:id': rangeId }).xml
      );
    } else {
      outer = el('w:ins', ctx.revisionAttrs(insertion), [outer]);
    }
  }

  return outer;
};

// Build w:rPr + wrap w:ins / w:del for a run
const buildRunXml = (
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
  const slots = buildRunPropSlots(ctx, marks, look, hyperlink, paragraphStyle);
  const rPrChildren: XmlChild[] = [...sortRunProps(slots)];

  if (reviewRun?.format) {
    const prevSlots = buildRunPropSlots(
      ctx,
      previousMarks,
      look,
      hyperlink,
      paragraphStyle
    );

    rPrChildren.push(
      el('w:rPrChange', ctx.revisionAttrs(reviewRun.format), [
        el('w:rPr', undefined, sortRunProps(prevSlots)),
      ])
    );
  }

  const runXml = el('w:r', undefined, [
    el('w:rPr', undefined, rPrChildren),
    content,
  ]);

  return wrapReviewRun(ctx, runXml, reviewRun);
};

const resolvePlaceholderLook = (
  styles: DocxExportStyles | undefined,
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

export const attachReviewRunToCompiledInlines = (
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

export const buildInlinesXml = (
  ctx: OoxmlBuildContext,
  inlines: readonly CompiledInline[],
  scope: ScopeContext,
  paragraphStyle: string | undefined,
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
        const look = mergeRunStyles(
          mergeRunStyles(
            scope.runLook,
            resolvePlaceholderLook(ctx.styles, inline.placeholder)
          ),
          inline.lookMarks
        );

        out.push(
          buildRunXml(
            ctx,
            el(textTag, { 'xml:space': 'preserve' }, inline.text),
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
            ctx,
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
            el('w:del', ctx.revisionAttrs(inline.reviewRun.format), [
              raw(inline.previousOmml),
            ]),
            el('w:ins', ctx.revisionAttrs(inline.reviewRun.format), [
              raw(inline.omml),
            ])
          );
          break;
        }
        const omml = raw(inline.omml);

        out.push(wrapReviewRun(ctx, omml, inline.reviewRun));
        break;
      }
      case 'inlineImage': {
        const drawing = buildDrawingXml(
          ctx,
          inline.image,
          scope.relTarget,
          scope.maximumWidth,
          inline.widthPx,
          inline.heightPx,
          inline.alt
        );

        out.push(
          buildRunXml(
            ctx,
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
            const anchor = ctx.resolveBookmarkTarget(target)?.name ?? target;

            return el('w:hyperlink', { 'w:anchor': anchor }, linkChildren);
          }
          const relId = ctx.addRel(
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
          const revAttrs = ctx.revisionAttrs(linkRev.revision);

          if (linkRev.kind === 'wrap') {
            const delPlain = buildInlinesXml(
              ctx,
              nonCommentChildren,
              scope,
              paragraphStyle,
              false,
              true
            );
            const insChildren = buildInlinesXml(
              ctx,
              inline.children,
              scope,
              paragraphStyle,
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
              ctx,
              nonCommentChildren,
              scope,
              paragraphStyle,
              true,
              true
            );
            const insPlain = buildInlinesXml(
              ctx,
              inline.children,
              scope,
              paragraphStyle,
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
              ctx,
              nonCommentChildren,
              scope,
              paragraphStyle,
              true,
              true
            );
            const insChildren = buildInlinesXml(
              ctx,
              inline.children,
              scope,
              paragraphStyle,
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
          ctx,
          inline.children,
          scope,
          paragraphStyle,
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
          el('w:footnoteReference', {
            'w:id': inline.id + ctx.footnoteIdOffset,
          }),
        ]);

        out.push(wrapReviewRun(ctx, refRun, inline.reviewRun));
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

        const resolvedInstruction = ctx.resolveWordFieldInstruction(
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

            out.push(wrapReviewRun(ctx, complexDeletedField, inline.reviewRun));
          } else {
            const fieldXml = el(
              'w:fldSimple',
              { 'w:instr': ` ${resolvedInstruction} ` },
              [textNode]
            );

            out.push(wrapReviewRun(ctx, fieldXml, inline.reviewRun));
          }
        } else {
          out.push(wrapReviewRun(ctx, textNode ?? el('w:r'), inline.reviewRun));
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
          const relId = ctx.addRel(
            'comments',
            NS.hyperlinks,
            `mailto:${encodedRef}`,
            'External'
          );

          out.push(
            el('w:hyperlink', { 'r:id': relId }, [
              wrapReviewRun(ctx, mentionRun, inline.reviewRun),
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
            wrapReviewRun(ctx, mentionRun, inline.reviewRun),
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
            'w:id': ctx.getReviewBookmarkId(inline.name),
            'w:name': inline.name,
          })
        );
        break;
      }
      case 'bookmarkEnd': {
        out.push(
          el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(inline.name) })
        );
        break;
      }
    }
  }

  return out;
};
