import { parseCssColorToHex } from '../../internal/colors';
import type { DocxRunMarks } from '../../internal/docxMappingTypes.internal';
import { pixelToEmu, pointToHalfPt, twipToEmu } from '../../internal/units';
import {
  bookmarkStart,
  bookmarkEnd,
  commentStart,
  commentEnd,
  referenceRun,
  hyperlink as wordHyperlink,
  isAllowedDynamicWordFieldInstruction,
} from '../../internal/wordFields';
import { writeRunPr } from '../../internal/wordProperties';
import {
  revisionTags,
  el,
  raw,
  type XmlRaw,
  type XmlChild,
} from '../../internal/xmlTree';
import type { CompiledInline } from './compileAst';
import {
  type OoxmlBuildContext,
  type StoryRelTarget,
  mergeRunStyles,
  type ScopeContext,
} from './ooxmlContext.internal';
import { NS } from './ooxmlPageContext.internal';
import type { ResolvedDocxImage } from './outputSafety';
import type { DocxRevision, ReviewRun } from './reviewProjection';
import type { DocxExportStyles, DocxRunStyle } from './styles';
import { runStyleToStyleRun } from './wordStyles';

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

const runProperties = (
  ctx: OoxmlBuildContext,
  runMarks: DocxRunMarks | undefined,
  look: ReturnType<typeof runStyleToStyleRun>,
  hyperlink: boolean,
  paragraphStyle: string | undefined
): XmlRaw[] => {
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

  const background =
    parseCssColorToHex(runMarks?.backgroundColor) ??
    (runMarks?.highlight
      ? parseCssColorToHex(styles?.highlight?.backgroundColor)
      : undefined);
  const fontSize = runMarks?.fontSizePt;
  return writeRunPr({
    ...runMarks,
    backgroundColor: background,
    color: parseCssColorToHex(runMarks?.color),
    font: runMarks?.fontFamily
      ? ctx.registerFont(runMarks.fontFamily)
      : undefined,
    fontSize:
      typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize > 0
        ? pointToHalfPt(fontSize)
        : runMarks?.script && styles?.script?.fontSizePt
          ? pointToHalfPt(styles.script.fontSizePt)
          : undefined,
    highlight: runMarks?.highlight && !background ? 'yellow' : undefined,
    style: styleId || undefined,
  });
};

const wrapSingleRevision = (
  ctx: OoxmlBuildContext,
  inner: XmlRaw,
  rev: DocxRevision,
  mode: keyof typeof revisionTags
): XmlRaw => {
  const [plain, move] = revisionTags[mode];
  const moveTag = `w:${move}`;
  if (rev.move === undefined) {
    return el(`w:${plain}`, ctx.revisionAttrs(rev), [inner]);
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
    ? wrapSingleRevision(ctx, runXml, reviewRun.deletion, 'delete')
    : runXml;

  for (const insertion of reviewRun.insertionsOuterFirst.toReversed()) {
    outer = wrapSingleRevision(ctx, outer, insertion, 'insert');
  }

  return outer;
};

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
  const rPrChildren = runProperties(
    ctx,
    marks,
    look,
    hyperlink,
    paragraphStyle
  );

  if (reviewRun?.format) {
    rPrChildren.push(
      el('w:rPrChange', ctx.revisionAttrs(reviewRun.format), [
        el(
          'w:rPr',
          undefined,
          runProperties(ctx, previousMarks, look, hyperlink, paragraphStyle)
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

const resolvePlaceholderLook = (
  styles: DocxExportStyles | undefined,
  placeholder: 'equation' | 'toc' | true | undefined
): DocxRunStyle | undefined => {
  if (!placeholder || !styles?.placeholder) return undefined;
  const { equation, toc, ...base } = styles.placeholder;

  if (placeholder === 'equation' && equation) return { ...base, ...equation };
  if (placeholder === 'toc' && toc) return { ...base, ...toc };

  return base;
};

const buildPlainTextRun = (text: string, deleted: boolean): XmlRaw =>
  el('w:r', undefined, [
    el(
      deleted ? 'w:delText' : 'w:t',
      text.startsWith(' ') || text.endsWith(' ')
        ? { 'xml:space': 'preserve' }
        : undefined,
      [text]
    ),
  ]);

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
            el(
              isInsideDeletion ? 'w:delText' : 'w:t',
              { 'xml:space': 'preserve' },
              inline.text
            ),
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
          const revAttrs = ctx.revisionAttrs(inline.reviewRun.format);

          out.push(
            el('w:del', revAttrs, [raw(inline.previousOmml)]),
            el('w:ins', revAttrs, [raw(inline.omml)])
          );
          break;
        }
        out.push(wrapReviewRun(ctx, raw(inline.omml), inline.reviewRun));
        break;
      }
      case 'inlineImage': {
        out.push(
          buildRunXml(
            ctx,
            buildDrawingXml(
              ctx,
              inline.image,
              scope.relTarget,
              scope.maximumWidth,
              inline.widthPx,
              inline.heightPx,
              inline.alt
            ),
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
        ): XmlRaw =>
          wordHyperlink(
            targetKind,
            targetKind === 'bookmark'
              ? (ctx.resolveBookmarkTarget(target)?.name ?? target)
              : ctx.addRel(scope.relTarget, NS.hyperlinks, target, 'External'),
            linkChildren
          );

        if (inline.linkRevision) {
          const linkRev = inline.linkRevision;
          const nonCommentChildren = inline.children.filter(
            (c) =>
              c.kind !== 'commentRangeStart' && c.kind !== 'commentRangeEnd'
          );
          const revAttrs = ctx.revisionAttrs(linkRev.revision);
          const delIsLink = linkRev.kind !== 'wrap';
          const insIsLink = linkRev.kind !== 'unwrap';
          const delItems = buildInlinesXml(
            ctx,
            nonCommentChildren,
            scope,
            paragraphStyle,
            delIsLink,
            true
          );
          const insItems = buildInlinesXml(
            ctx,
            inline.children,
            scope,
            paragraphStyle,
            insIsLink,
            inDeletion
          );
          const delKind =
            linkRev.kind === 'urlChange'
              ? linkRev.previousTargetKind
              : inline.targetKind;
          const delTarget =
            linkRev.kind === 'urlChange'
              ? linkRev.previousTarget
              : inline.target;

          out.push(
            el(
              'w:del',
              revAttrs,
              delIsLink
                ? [makeHyperlink(delKind, delTarget, delItems)]
                : delItems
            ),
            el(
              'w:ins',
              revAttrs,
              insIsLink
                ? [makeHyperlink(inline.targetKind, inline.target, insItems)]
                : insItems
            )
          );
          break;
        }

        out.push(
          makeHyperlink(
            inline.targetKind,
            inline.target,
            buildInlinesXml(
              ctx,
              inline.children,
              scope,
              paragraphStyle,
              true,
              inDeletion
            )
          )
        );
        break;
      }
      case 'footnoteReference': {
        out.push(
          wrapReviewRun(
            ctx,
            referenceRun('footnoteReference', inline.id + ctx.footnoteIdOffset),
            inline.reviewRun
          )
        );
        break;
      }
      case 'wordField': {
        const isDeletedField = Boolean(
          inDeletion || inline.reviewRun?.deletion
        );
        const textNode =
          inline.text.length > 0
            ? buildPlainTextRun(inline.text, isDeletedField)
            : null;
        const resolvedInstruction = ctx.resolveWordFieldInstruction(
          inline.instruction
        );

        if (isAllowedDynamicWordFieldInstruction(resolvedInstruction)) {
          const fieldXml = isDeletedField
            ? raw(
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
              )
            : el('w:fldSimple', { 'w:instr': ` ${resolvedInstruction} ` }, [
                textNode,
              ]);

          out.push(wrapReviewRun(ctx, fieldXml, inline.reviewRun));
        } else {
          out.push(wrapReviewRun(ctx, textNode ?? el('w:r'), inline.reviewRun));
        }
        break;
      }
      case 'mention': {
        const mentionRun = buildPlainTextRun(
          `@${inline.label ?? inline.ref}`,
          Boolean(inDeletion || inline.reviewRun?.deletion)
        );
        const wrappedMention = wrapReviewRun(ctx, mentionRun, inline.reviewRun);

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

          out.push(wordHyperlink('external', relId, [wrappedMention]));
          break;
        }

        out.push(
          el('w:sdt', undefined, [
            el('w:sdtPr', undefined, [
              el('w:tag', {
                'w:val': `editor:mention:${encodeURIComponent(inline.ref)}`,
              }),
            ]),
            el('w:sdtContent', undefined, [wrappedMention]),
          ])
        );
        break;
      }
      case 'commentRangeStart': {
        out.push(commentStart(inline.id));
        break;
      }
      case 'commentRangeEnd': {
        out.push(...commentEnd(inline.id));
        break;
      }
      case 'bookmarkStart': {
        out.push(
          bookmarkStart(ctx.getReviewBookmarkId(inline.name), inline.name)
        );
        break;
      }
      case 'bookmarkEnd': {
        out.push(bookmarkEnd(ctx.getReviewBookmarkId(inline.name)));
        break;
      }
    }
  }

  return out;
};
